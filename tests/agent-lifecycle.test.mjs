// The effect lifecycle (lib/agent/lifecycle.mjs) and its one guard in updateEffect (lib/agent/run.mjs): every edge the engine
// takes is accepted, every other edge is refused with the contract fields and leaves the effect exactly as it was, a run never
// ends holding an unclaimed approved write, and every surface hands out each effect's label and allowedNext.
// Contract: docs/AGENT_MODE_IMPLEMENTATION.md section 3.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  EFFECT_STATES,EFFECT_TERMINAL,EFFECT_STATE_LABELS,IllegalEffectTransition,canEffectTransition,assertEffectTransition,nextEffectStates,effectLabel,
  EFFECT_STAMPS_FINISHED,EFFECT_PROVIDER_HOLDS,EFFECT_IN_FLIGHT,EFFECT_UNRESOLVED,EFFECT_ENDS_REFUSED,EFFECT_ENDS_KNOWN,EFFECT_NOT_REPEATED
} from '../lib/agent/lifecycle.mjs';
import * as lifecycle from '../lib/agent/lifecycle.mjs';
import {createRun,planEffect,updateEffect,transition,EFFECT_STATUSES,TERMINAL} from '../lib/agent/run.mjs';
import {executeWrite,summarizeEffect} from '../lib/agent/effects.mjs';
import {runLoop} from '../lib/agent/loop.mjs';
import {EMPTY_PLAN} from '../lib/agent/planner.mjs';
import {AgentRuntime} from '../lib/agent/index.mjs';
import {RunStore} from '../lib/agent/store.mjs';
import {createGoverned} from '../lib/agent/governed.mjs';
import {createHealth} from '../lib/agent/health.mjs';
import {createFakeProviders} from '../eval/fake-providers.mjs';
import {startFakeDashClaw} from '../eval/fake-dashclaw.mjs';
import {createScriptedModel} from '../eval/scripted-model.mjs';
import {createApp} from '../server.mjs';

const ROOT=new URL('../',import.meta.url);
// The 25 edges the engine takes, each with the write site that takes it (the plan's table, checked against a census of npm test and the eval).
const LEGAL=[
  ['planned','pending_approval'],['planned','claimed'],['planned','blocked'],['planned','verified'],['planned','failed'],['planned','uncertain'],['planned','executed'],
  ['pending_approval','claimed'],['pending_approval','rejected'],['pending_approval','expired'],['pending_approval','blocked'],['pending_approval','uncertain'],
  ['claimed','executing'],['claimed','uncertain'],
  ['executing','executing'],['executing','executed'],['executing','uncertain'],['executing','failed'],
  ['uncertain','uncertain'],['uncertain','executing'],['uncertain','executed'],['uncertain','failed'],['uncertain','verified'],
  ['executed','executed'],['executed','verified']
];
const LEGAL_SET=new Set(LEGAL.map(([from,to])=>`${from}->${to}`));
// The table keeps no export (lib/agent/lifecycle.mjs); every row is read the way production reads it, through nextEffectStates.
const ROWS=Object.fromEntries(EFFECT_STATES.map(state=>[state,nextEffectStates(state)]));
const ILLEGAL=EFFECT_STATES.flatMap(from=>EFFECT_STATES.filter(to=>!LEGAL_SET.has(`${from}->${to}`)).map(to=>[from,to]));
// Why the named refusals matter, carried into the test names.
const WHY={};
const because=(from,tos,why)=>{for(const to of tos) WHY[`${from}->${to}`]=why;};
because('verified',['uncertain','failed','executing','verified'],'a proven write is never demoted, resent or rewritten');
because('executed',['executing','failed','uncertain'],'an accepted write is only read back');
because('failed',['executing','executed'],'a proven-absent attempt is never resent; a fresh series is a new effect');
for(const from of ['blocked','rejected','expired']) because(from,['claimed','executing'],'a refusal is final');
because('planned',['executing','rejected','expired'],'skips the DashClaw record and claim');
because('pending_approval',['executing','executed','verified'],'skips the claim');
because('claimed',['verified','executed','failed','blocked'],'skips the request and receipt');
because('uncertain',['claimed','pending_approval'],'an unknown write never goes back for a fresh decision');

// The shortest legal path from planned to a state, found on the table itself, so a seed never writes an edge the guard refuses.
function pathTo(state){
  const queue=[['planned']],seen=new Set(['planned']);
  while(queue.length){
    const path=queue.shift(),last=path.at(-1);
    if(last===state) return path.slice(1);
    for(const next of nextEffectStates(last)) if(!seen.has(next)){seen.add(next);queue.push([...path,next]);}
  }
  throw new Error(`${state} is unreachable from planned.`);
}
function seed(state){
  const run=createRun({goal:'Lifecycle test.',model:'scripted',effort:'low'});
  const effect=planEffect(run,{tool:'stripe.refund_payment',app:'stripe',opKey:'refund:pi_1'});
  for(const step of pathTo(state)) updateEffect(run,effect.effectId,{status:step});
  assert.equal(effect.status,state,`seeded to ${state}`);
  return {run,effect};
}

// --- the table ---------------------------------------------------------------------------------------------------------
test('EFFECT_STATES equals the 11 statuses the contract lists and run.mjs EFFECT_STATUSES',()=>{
  const doc=readFileSync(new URL('docs/AGENT_MODE_IMPLEMENTATION.md',ROOT),'utf8');
  const line=doc.split(/\r?\n/).find(l=>/^\s*status: 'planned'\|/.test(l));
  assert.ok(line,'the Effect block in the contract names its statuses');
  assert.deepEqual([...line.matchAll(/'([a-z_]+)'/g)].map(m=>m[1]),[...EFFECT_STATES]);
  assert.equal(EFFECT_STATES.length,11);
  assert.deepEqual([...EFFECT_STATUSES],[...EFFECT_STATES]);
  assert.ok(Object.isFrozen(EFFECT_STATES),'the state list cannot be edited at runtime');
});

test('the transition table has a row for every state, only known targets, exactly the 25 engine edges, and cannot be edited',()=>{
  // An own row is one frozen array handed out on every call; a missing row falls back to a fresh unfrozen [] each call.
  for(const state of EFFECT_STATES) assert.equal(nextEffectStates(state),nextEffectStates(state),`${state} has its own row in the table`);
  for(const [from,tos] of Object.entries(ROWS)){
    for(const to of tos) assert.ok(EFFECT_STATES.includes(to),`${from} -> ${to} targets a known state`);
    assert.equal(new Set(tos).size,tos.length,`${from} lists each target once`);
    assert.ok(Object.isFrozen(tos),`${from}'s targets are frozen`);
  }
  assert.equal(Object.hasOwn(lifecycle,'EFFECT_TRANSITIONS'),false,'the table itself is module-private, so no caller can reach it to edit it');
  const edges=Object.entries(ROWS).flatMap(([from,tos])=>tos.map(to=>`${from}->${to}`)).sort();
  assert.deepEqual(edges,[...LEGAL_SET].sort());
  assert.equal(ILLEGAL.length,96,'121 pairs, 25 legal, 96 refused');
});

test('every state is reachable from planned',()=>{
  const seen=new Set(['planned']),queue=['planned'];
  while(queue.length) for(const next of nextEffectStates(queue.shift())) if(!seen.has(next)){seen.add(next);queue.push(next);}
  assert.deepEqual([...seen].sort(),[...EFFECT_STATES].sort());
});

test('EFFECT_TERMINAL is verified, failed, blocked, rejected and expired, and each has no outgoing edge',()=>{
  assert.deepEqual([...EFFECT_TERMINAL].sort(),['blocked','expired','failed','rejected','verified']);
  for(const state of EFFECT_TERMINAL) assert.deepEqual([...nextEffectStates(state)],[],`${state} is final`);
  for(const state of EFFECT_STATES.filter(s=>!EFFECT_TERMINAL.has(s))) assert.ok(nextEffectStates(state).length>0,`${state} can still move`);
});

test('EFFECT_STATE_LABELS names every state with the panel words, and effectLabel says verification unavailable for a failed read-back',()=>{
  assert.deepEqual(Object.keys(EFFECT_STATE_LABELS).sort(),[...EFFECT_STATES].sort());
  assert.deepEqual({...EFFECT_STATE_LABELS},{planned:'planned',blocked:'blocked',rejected:'rejected',pending_approval:'waiting for approval',claimed:'authorized, not sent',
    executing:'sending',executed:'executed, not verified',verified:'verified',failed:'failed',uncertain:'state uncertain',expired:'expired'});
  assert.equal(effectLabel({status:'executed',verification:{verified:false}}),'verification unavailable');
  assert.equal(effectLabel({status:'executed',verification:null}),'executed, not verified');
  assert.equal(effectLabel({status:'executed',verification:{verified:true}}),'executed, not verified');
  for(const status of EFFECT_STATES) assert.equal(summarizeEffect({status,verification:null}),effectLabel({status}),`summarizeEffect reads the table for ${status}`);
  assert.equal(summarizeEffect({status:'executed',verification:{verified:false}}),'verification unavailable');
});

test('each classifier set keeps the exact membership its readers had inline (behavior lock)',()=>{
  const sets={EFFECT_STAMPS_FINISHED,EFFECT_PROVIDER_HOLDS,EFFECT_IN_FLIGHT,EFFECT_UNRESOLVED,EFFECT_ENDS_REFUSED,EFFECT_ENDS_KNOWN,EFFECT_NOT_REPEATED};
  for(const [name,set] of Object.entries(sets)) for(const state of set) assert.ok(EFFECT_STATES.includes(state),`${name} holds only known states (${state})`);
  const sorted=set=>[...set].sort();
  assert.deepEqual(sorted(EFFECT_STAMPS_FINISHED),['blocked','executed','expired','failed','rejected','uncertain','verified']);
  assert.deepEqual(sorted(EFFECT_PROVIDER_HOLDS),['executed','uncertain','verified']);
  assert.deepEqual(sorted(EFFECT_IN_FLIGHT),['claimed','executing','uncertain']);
  assert.deepEqual(sorted(EFFECT_UNRESOLVED),['claimed','executing','pending_approval','uncertain']);
  assert.deepEqual(sorted(EFFECT_ENDS_REFUSED),['blocked','expired','pending_approval','rejected']);
  assert.deepEqual(sorted(EFFECT_ENDS_KNOWN),['blocked','expired','pending_approval','rejected','verified']);
  assert.deepEqual(sorted(EFFECT_NOT_REPEATED),['claimed','executed','executing','pending_approval','verified']);
});

test('the classifier sets agree with the table: unresolved never terminal, in flight is unresolved, refused is final but for pending_approval',()=>{
  for(const state of EFFECT_UNRESOLVED) assert.ok(!EFFECT_TERMINAL.has(state),`${state} is unresolved and not terminal`);
  for(const state of EFFECT_IN_FLIGHT) assert.ok(EFFECT_UNRESOLVED.has(state),`${state} in flight is unresolved`);
  for(const state of EFFECT_ENDS_REFUSED) if(state!=='pending_approval') assert.ok(EFFECT_TERMINAL.has(state),`${state} ends refused and is terminal`);
});

test('canEffectTransition matches the table for all 121 pairs, and an unknown status has no next state',()=>{
  let checked=0;
  for(const from of EFFECT_STATES) for(const to of EFFECT_STATES){checked++;assert.equal(canEffectTransition(from,to),LEGAL_SET.has(`${from}->${to}`),`${from} -> ${to}`);}
  assert.equal(checked,121);
  for(const unknown of ['nope','refused','constructor','__proto__',undefined,null]){
    assert.deepEqual([...nextEffectStates(unknown)],[],`${String(unknown)} has no next state`);
    assert.equal(canEffectTransition(unknown,'planned'),false);
  }
  assert.equal(assertEffectTransition('planned','claimed'),true);
});

// --- the guard: one case per refused pair ---------------------------------------------------------------------------------
for(const [from,to] of ILLEGAL){
  test(`illegal: ${from} -> ${to} is refused${WHY[`${from}->${to}`]?` (${WHY[`${from}->${to}`]})`:''} and leaves the effect as it was`,()=>{
    const {run,effect}=seed(from);
    const before=JSON.stringify(effect);
    assert.throws(()=>updateEffect(run,effect.effectId,{status:to,error:{code:'MUST_NOT_LAND',message:'A refused edge writes nothing.'}}),error=>{
      assert.ok(error instanceof IllegalEffectTransition,`${from} -> ${to}: an IllegalEffectTransition`);
      assert.equal(error.name,'IllegalEffectTransition',`${from} -> ${to}: name`);
      assert.equal(error.code,'ILLEGAL_EFFECT_TRANSITION',`${from} -> ${to}: code`);
      assert.equal(error.current,from,`${from} -> ${to}: current`);
      assert.equal(error.requested,to,`${from} -> ${to}: requested`);
      assert.equal(error.effectId,effect.effectId,`${from} -> ${to}: effectId`);
      assert.deepEqual(error.allowed,[...ROWS[from]],`${from} -> ${to}: allowed is the table row`);
      const allowed=ROWS[from].length?ROWS[from].join(', '):'none, it is final';
      assert.equal(error.message,`Illegal effect transition ${from} -> ${to} (${effect.effectId}); allowed: ${allowed}.`,`${from} -> ${to}: message`);
      return true;
    },`${from} -> ${to} must be refused`);
    assert.equal(JSON.stringify(effect),before,`${from} -> ${to}: the effect is exactly as it was`);
  });
}

// --- the guard: one case per accepted pair ----------------------------------------------------------------------------------
for(const [from,to] of LEGAL){
  test(`legal: ${from} -> ${to} is accepted and stamps finishedAt only on a settled status`,()=>{
    const {run,effect}=seed(from);
    const result=updateEffect(run,effect.effectId,{status:to});
    assert.equal(result.status,to);
    assert.equal(effect.finishedAt!==null,EFFECT_STAMPS_FINISHED.has(to),`${from} -> ${to}: finishedAt ${EFFECT_STAMPS_FINISHED.has(to)?'stamped':'cleared'}`);
  });
}

test('an unknown status string is still refused as unknown, not as an edge',()=>{
  const {run,effect}=seed('planned');
  assert.throws(()=>updateEffect(run,effect.effectId,{status:'refused'}),error=>!(error instanceof IllegalEffectTransition) && /^Unknown effect status refused\.$/.test(error.message));
  assert.equal(effect.status,'planned');
});

test('a patch with no status is accepted on every state, the final ones included (superseded, executions, ids)',()=>{
  for(const state of EFFECT_STATES){
    const {run,effect}=seed(state);
    updateEffect(run,effect.effectId,{superseded:true,executions:1,actionId:'act_1'});
    assert.equal(effect.status,state);assert.equal(effect.superseded,true);
  }
});

test('finishedAt is cleared on uncertain -> executing and stamped again on executed',()=>{
  const {run,effect}=seed('uncertain');
  assert.ok(effect.finishedAt,'uncertain is settled for now');
  updateEffect(run,effect.effectId,{status:'executing'});
  assert.equal(effect.finishedAt,null,'a write back in flight is not finished');
  updateEffect(run,effect.effectId,{status:'executed'},'2026-11-08T12:00:00.000Z');
  assert.equal(effect.finishedAt,'2026-11-08T12:00:00.000Z');
});

// --- the engine takes only table edges -------------------------------------------------------------------------------------
const CONFIG={dashclaw:{baseUrl:'http://127.0.0.1:1',apiKey:'k',approverApiKey:'k',agentId:'a',agentName:'A',configured:true},
  stripe:{secretKey:'sk_test_fake',mode:'test',allowLive:false,refundMaxCents:100000,configured:true},
  hubspot:{token:'t',property:'hs_lead_status',value:'UNQUALIFIED',allowedValues:['UNQUALIFIED'],configured:true},
  gmail:{clientId:'f',clientSecret:'f',refreshToken:'f',from:'demo@sidelook.local',configured:true},demo:{customer:'Acme',domain:'acme.com'},
  flags:{failHubspotOnce:false,allowUnverifiedEmail:false},dataDir:''};
const act=({method,url,body})=>({kind:'http',request:{method,url,body_excerpt:body}});
// A run that has read everything a refund and a CRM update need, with every status write it takes logged as an edge.
// `started` puts it in executing for a direct executeWrite; runLoop starts its own run from created.
function readyRun(edges,{started=true}={}){
  const run=createRun({goal:'Refund Acme.',model:'scripted',effort:'low'});
  run.sourceFacts.push({key:'request',value:'Please refund our most recent payment.',label:'request',source:'slack',ref:'C1/1.1'});
  run.entities.stripeCustomer={id:'cus_1',email:'dana@acme.com',name:'Acme'};
  run.entities.payment={id:'pi_1',customerId:'cus_1',amountCents:48500,amountRefundedCents:0,currency:'usd'};
  run.entities.hubspotContact={id:'123',email:'dana@acme.com'};
  const push=run.effects.push.bind(run.effects);
  run.effects.push=(...items)=>push(...items.map(e=>new Proxy(e,{set(target,key,value){if(key==='status') edges.push(`${target.status}->${value}`);target[key]=value;return true;}})));
  if(started){transition(run,'planning','Test setup.');transition(run,'executing','Test setup.');}
  return run;
}
const illegalErrors=run=>run.errors.filter(e=>e.code==='ILLEGAL_EFFECT_TRANSITION');

test('engine path: an approved refund whose claim answer is lost ends uncertain with no refusal (pending_approval -> uncertain)',async()=>{
  const edges=[];const run=readyRun(edges);
  const governed={async policyNames(){return ['sidelook-agent: refunds need a human'];},async approve(){return {ok:true};},async reject(){return {ok:true};},async outcome(){return {ok:true};},actForHttp:act,
    async record(){return {state:'pending',actionId:'act_lost',decisionId:'d',decision:'require_approval',reasons:['refunds need a human'],matchedPolicies:['gp_hold'],riskScore:65};},
    async poll(){return {approvedBy:'operator'};},
    async claim(){throw Object.assign(new Error('The claim answer was lost.'),{code:'CLAIM_UNCERTAIN'});}};
  const providers=createFakeProviders({});
  const handle={run,deps:{providers,governed,config:CONFIG},signal:new AbortController().signal,emit(){},persist:async()=>{},recordIncident(){},
    waitForDecision:()=>Promise.resolve({decision:'allow',done(){}}),clearDecision(){}};
  const result=await executeWrite(handle,'stripe.refund_payment',{paymentId:'pi_1'});
  assert.equal(result.status,'uncertain');
  assert.deepEqual(edges,['planned->pending_approval','pending_approval->uncertain']);
  assert.equal(run.effects[0].status,'uncertain');
  assert.deepEqual(illegalErrors(run),[]);
  assert.equal(providers.calls.filter(c=>c.method==='stripe.createRefund').length,0,'Stripe never saw a refund');
});

test('engine path: a HubSpot fault before the request left retries through executing -> executing and verifies with no refusal',async()=>{
  const edges=[];const run=readyRun(edges);
  const governed={async approve(){return {ok:true};},async reject(){return {ok:true};},async outcome(){return {ok:true};},actForHttp:act,async poll(){return null;},
    async record(){return {state:'allowed',actionId:'act_crm',decisionId:'d',decision:'allow',reasons:[],matchedPolicies:[]};},
    async claim(){return {attemptId:'att_abcdefghij'};}};
  const handle={run,deps:{providers:createFakeProviders({}),governed,config:{...CONFIG,flags:{...CONFIG.flags,failHubspotOnce:true}}},signal:new AbortController().signal,emit(){},persist:async()=>{},recordIncident(){},
    waitForDecision:()=>new Promise(()=>{}),clearDecision(){}};
  const result=await executeWrite(handle,'hubspot.update_customer',{contactId:'123'});
  assert.equal(result.status,'verified');
  assert.deepEqual(edges,['planned->claimed','claimed->executing','executing->executing','executing->executed','executed->verified']);
  assert.equal(run.effects[0].attempts,2);
  assert.deepEqual(illegalErrors(run),[]);
});

test('regression: a Stop that lands while DashClaw confirms an approval ends the write expired, not pending_approval on a finished run',async()=>{
  const controller=new AbortController();
  const claims=[];
  const governed={async policyNames(){return ['sidelook-agent: refunds need a human'];},async approve(){return {ok:true};},async reject(){return {ok:true};},async outcome(){return {ok:true};},actForHttp:act,
    async record(){return {state:'pending',actionId:'act_stop',decisionId:'d',decision:'require_approval',reasons:['refunds need a human'],matchedPolicies:['gp_hold'],riskScore:65};},
    // The confirmation read is in flight when the person presses Stop; DashClaw still answers approved.
    async poll(){controller.abort();return {approvedBy:'operator'};},
    async claim(actionId){claims.push(actionId);return {attemptId:'att_1234567890'};}};
  const run=readyRun([],{started:false});
  const providers=createFakeProviders({});
  const inference=async()=>({result:{...EMPTY_PLAN,kind:'tool',tool:'stripe.refund_payment',paymentId:'pi_1',reason:'Refund the observed payment.'}});
  const handle={run,deps:{inference,providers,governed,config:CONFIG},signal:controller.signal,emit(){},persist:async()=>{},recordIncident(){},
    isCancelled:()=>controller.signal.aborted,waitForUser:async()=>null,waitForDecision:()=>Promise.resolve({decision:'allow',done(){}}),clearDecision(){}};
  await runLoop(handle);
  const effect=run.effects[0];
  assert.equal(run.status,'cancelled');
  assert.equal(effect.status,'expired','nothing was claimed, so nothing ran');
  assert.equal(effect.error.code,'CANCELLED');
  assert.equal(run.summary.unresolved,0,'a finished run holds nothing unresolved');
  assert.equal(run.summary.writes.expired,1);
  assert.equal(claims.length,0,'no execution claim after the Stop');
  assert.equal(providers.calls.filter(c=>c.method==='stripe.createRefund').length,0,'Stripe never saw a refund');
  assert.ok(run.events.some(e=>e.kind==='approval' && e.label==='Run ended before the execution claim; nothing ran' && e.effectId===effect.effectId),'the timeline says why');
  assert.deepEqual(illegalErrors(run),[]);
});

test('a raw out-of-band status write is caught at the next guarded write: the model hears ILLEGAL_EFFECT_TRANSITION and the effect stays verified',async()=>{
  const prompts=[];
  const governed={async policyNames(){return ['sidelook-agent: refunds need a human'];},async approve(){return {ok:true};},async reject(){return {ok:true};},async outcome(){return {ok:true};},actForHttp:act,async poll(){return null;},
    // Something outside updateEffect stamps the write verified while DashClaw records it.
    async record(effect){effect.status='verified';return {state:'pending',actionId:'act_oob',decisionId:'d',decision:'require_approval',reasons:['refunds need a human'],matchedPolicies:['gp_hold'],riskScore:65};},
    async claim(){throw new Error('No claim may be made.');}};
  const run=readyRun([],{started:false});
  const inference=async request=>{
    prompts.push(JSON.parse(request.prompt));
    return {result:prompts.length===1?{...EMPTY_PLAN,kind:'tool',tool:'stripe.refund_payment',paymentId:'pi_1',reason:'Refund the observed payment.'}:{...EMPTY_PLAN,kind:'done',message:'Stopping here.'}};
  };
  const handle={run,deps:{inference,providers:createFakeProviders({}),governed,config:CONFIG},signal:new AbortController().signal,emit(){},persist:async()=>{},recordIncident(){},
    isCancelled:()=>false,waitForUser:async()=>null,waitForDecision:()=>Promise.resolve({cancelled:true}),clearDecision(){}};
  await runLoop(handle);
  assert.equal(prompts.length,2,'the model got a second turn');
  const observation=prompts[1].observations.at(-1).result;
  assert.equal(observation.status,'failed');
  assert.equal(observation.code,'ILLEGAL_EFFECT_TRANSITION');
  assert.equal(observation.current,'verified');
  assert.equal(observation.requested,'pending_approval');
  assert.deepEqual(observation.allowed,[]);
  assert.match(observation.detail,/^Illegal effect transition verified -> pending_approval \(fx_[a-f0-9]+\); allowed: none, it is final\.$/);
  const failed=run.events.find(e=>e.kind==='tool' && e.status==='failed' && e.label==='stripe.refund_payment failed');
  assert.deepEqual(failed.evidence,{code:'ILLEGAL_EFFECT_TRANSITION',current:'verified',requested:'pending_approval',allowed:[]});
  assert.equal(run.effects[0].status,'verified','the refused write left the effect as it was');
  assert.deepEqual(run.approvals,[],'no approval was opened for a write the guard refused');
});

// --- surfaces ----------------------------------------------------------------------------------------------------------------
const HACKATHON_POLICY={holdUrlPatterns:['/v1/refunds'],approvalRiskThreshold:90,blockRiskThreshold:100,nonFabrication:true,allowedActionTypes:['api','email'],requireEvidence:true};
const GOAL_REFUND='Acme cancellation: refund the last payment, mark the CRM lead unqualified, and email confirmation.';
// The same real runtime the runtime tests build: the dashclaw SDK against a fake DashClaw, fixture providers, a scripted model.
async function setupRuntime(t){
  const fakeDashClaw=await startFakeDashClaw({policy:HACKATHON_POLICY,keys:{agent:'sk_test_fake_agent',approver:'sk_test_fake_approver'}});
  const config={...CONFIG,dashclaw:{baseUrl:fakeDashClaw.baseUrl,apiKey:'sk_test_fake_agent',approverApiKey:'sk_test_fake_approver',agentId:'sidelook-agent',agentName:'Sidelook Agent Mode',configured:true}};
  const providers=createFakeProviders({clock:()=>Date.now()});
  const scripted=createScriptedModel({});
  const inference=(request,signal)=>scripted(request.system,[{text:request.prompt}],request.schema,signal,{model:request.model,effort:request.effort});
  const governed=createGoverned({config});
  const tmpRoot=await mkdtemp(join(tmpdir(),'sidelook-agent-lifecycle-'));
  const store=new RunStore({dir:tmpRoot});
  const runtime=new AgentRuntime({inference,store,governed,providers,config,health:createHealth({config,providers,governed})});
  t.after(async()=>{await runtime.stopAll().catch(()=>{});await fakeDashClaw.close().catch(()=>{});await rm(tmpRoot,{recursive:true,force:true}).catch(()=>{});});
  return {runtime,store,inference};
}
// Watches one run to its end, approving the held refund, and keeps every snapshot the watcher saw. The approve goes out on its
// own tick, as the page's would, and again a moment later if the engine has not armed its decision waiter yet.
async function runToEnd(runtime){
  const created=await runtime.create({goal:GOAL_REFUND,model:'astra',effort:'low'});
  const snapshots=[];
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('The run did not finish within 15 s.')),15000);
    let approved=false,off=null,done=false;
    off=runtime.watch(created.runId,snap=>{
      snapshots.push(snap);
      if(!approved && snap.status==='waiting_for_approval'){
        const pending=snap.approvals.find(a=>a.status==='pending');
        const approve=()=>runtime.approve(created.runId,pending.actionId,'Approved in the lifecycle test.').catch(error=>error.code==='NOT_WAITING'?setTimeout(approve,20):reject(error));
        if(pending){approved=true;setTimeout(approve,0);}
      }
      if(!done && TERMINAL.has(snap.status)){done=true;clearTimeout(timer);queueMicrotask(()=>off?.());resolve();}
    });
  });
  return {runId:created.runId,snapshots};
}
async function persisted(store,runId){
  for(let i=0;i<80;i++){const onDisk=await store.load(runId);if(onDisk && TERMINAL.has(onDisk.status)) return onDisk;await new Promise(r=>setTimeout(r,25));}
  throw new Error('The run file never reached its terminal status.');
}
const assertLabelled=(effects,where)=>{
  assert.ok(effects.length>0,`${where}: the run has effects`);
  for(const effect of effects){
    assert.equal(effect.label,effectLabel(effect),`${where}: ${effect.tool} label`);
    assert.deepEqual(effect.allowedNext,[...nextEffectStates(effect.status)],`${where}: ${effect.tool} allowedNext`);
  }
};

test('surface: get, watch and a stored run read after a restart give every effect its label and allowedNext',async t=>{
  const {runtime,store,inference}=await setupRuntime(t);
  const {runId,snapshots}=await runToEnd(runtime);
  const waiting=snapshots.find(s=>s.status==='waiting_for_approval');
  assert.ok(waiting,'the watch saw the refund held for a person');
  const held=waiting.effects.find(e=>e.status==='pending_approval');
  assert.equal(held.label,'waiting for approval');
  assert.deepEqual(held.allowedNext,['claimed','rejected','expired','blocked','uncertain']);
  for(const snap of snapshots) for(const effect of snap.effects){assert.equal(effect.label,effectLabel(effect));assert.deepEqual(effect.allowedNext,[...nextEffectStates(effect.status)]);}
  const live=await runtime.get(runId);
  assertLabelled(live.effects,'get (live)');
  const verified=live.effects.filter(e=>e.status==='verified');
  assert.equal(verified.length,3,'the refund, the CRM update and the email verified');
  assert.ok(verified.every(e=>e.label==='verified' && e.allowedNext.length===0),'a verified write reads verified with nothing next');
  await persisted(store,runId);
  const restarted=new AgentRuntime({inference,store});
  const stored=await restarted.get(runId);
  assertLabelled(stored.effects,'get (stored, after restart)');
});

test('surface: label and allowedNext are never persisted',async t=>{
  const {runtime,store}=await setupRuntime(t);
  const {runId}=await runToEnd(runtime);
  const onDisk=await persisted(store,runId);
  assert.ok(onDisk.effects.length>0);
  for(const effect of onDisk.effects){assert.equal('label' in effect,false,`${effect.tool} stored without label`);assert.equal('allowedNext' in effect,false,`${effect.tool} stored without allowedNext`);}
});

test('surface: no HTTP op writes effect status; approve for an approval that is not pending still answers 409 NO_PENDING_APPROVAL',async t=>{
  const {runtime}=await setupRuntime(t);
  const {runId}=await runToEnd(runtime);
  const before=(await runtime.get(runId)).effects.map(e=>e.status);
  const app=createApp({agent:runtime,vision:{status:async()=>({configured:true})},local:async()=>({runtimes:{},models:[]})});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>app.close(resolve)));
  const base=`http://127.0.0.1:${app.address().port}`;
  const {token}=await (await fetch(`${base}/api/local-session`)).json();
  const response=await fetch(`${base}/api/agent`,{method:'POST',headers:{'Content-Type':'application/json','X-Sidelook-Session':token,Origin:base},body:JSON.stringify({op:'approve',run:runId,actionId:'act_not_pending',consent:true,reason:'Late.'})});
  assert.equal(response.status,409);
  const body=await response.json();
  assert.equal(body.code,'NO_PENDING_APPROVAL');
  const after=await runtime.get(runId);
  assert.deepEqual(after.effects.map(e=>e.status),before,'the effects did not move');
});

test('surface: the panel draws each effect word from the snapshot label and keeps no copy of the words',()=>{
  const source=readFileSync(new URL('public/agent.js',ROOT),'utf8');
  assert.equal(source.includes('authorized, not sent'),false,'no copy of the claimed label');
  assert.equal(source.includes('waiting for approval'),false,'no copy of the pending_approval label');
  assert.equal(/\bVERDICT\b/.test(source),false,'no VERDICT map');
  assert.match(source,/function verdictWord\(effect\) \{\s*return effect\.label \|\| effect\.status;\s*\}/);
  assert.match(source,/li\.textContent=`\$\{verdictWord\(effect\)\} · /);
});
