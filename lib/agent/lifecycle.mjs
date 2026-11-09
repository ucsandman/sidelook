// The effect lifecycle: every status one governed write can hold and the only edges between them. Pure data and pure checks
// with no imports, so run.mjs, effects.mjs, resume.mjs and the tests read one table with no cycle. updateEffect (run.mjs) asks
// this table before it touches an effect, so a write never skips its DashClaw record, its claim or its receipt, and a settled
// write is never demoted, resent or rewritten. Contract: docs/AGENT_MODE_IMPLEMENTATION.md section 3.
export const EFFECT_STATES=Object.freeze(['planned','blocked','rejected','pending_approval','claimed','executing','executed','verified','failed','uncertain','expired']);
const frozen=table=>Object.freeze(Object.fromEntries(Object.entries(table).map(([from,to])=>[from,Object.freeze(to)])));
const EFFECT_TRANSITIONS=frozen({ // module-private: callers read it through nextEffectStates, canEffectTransition and assertEffectTransition
  // DashClaw holds it, allows and claims it, or blocks it; a precheck finds it already done; a replayed claim is read back.
  planned:['pending_approval','claimed','blocked','verified','failed','uncertain','executed'],
  // A person decides, the deadline passes or the run ends; an approved claim can still be refused or lose its answer.
  pending_approval:['claimed','rejected','expired','blocked','uncertain'],
  // The request is about to leave; a restart can only say it may have.
  claimed:['executing','uncertain'],
  // executing -> executing is a retry of a request that provably never left the process.
  executing:['executing','executed','uncertain','failed'],
  // uncertain -> executing only after the provider proved the write absent; uncertain -> uncertain is a stop after an unknown read.
  uncertain:['uncertain','executing','executed','failed','verified'],
  // An accepted write is only read back: verified, or executed again when the read is unavailable.
  executed:['executed','verified'],
  verified:[],failed:[],blocked:[],rejected:[],expired:[]
});
export const EFFECT_TERMINAL=new Set(EFFECT_STATES.filter(state=>EFFECT_TRANSITIONS[state].length===0));
// The words the panel and the timeline use for each status; the runtime hands them out on every snapshot as effect.label.
export const EFFECT_STATE_LABELS=Object.freeze({planned:'planned',blocked:'blocked',rejected:'rejected',pending_approval:'waiting for approval',claimed:'authorized, not sent',executing:'sending',executed:'executed, not verified',verified:'verified',failed:'failed',uncertain:'state uncertain',expired:'expired'});
export function effectLabel(effect){
  if(effect?.status==='executed' && effect.verification && effect.verification.verified===false) return 'verification unavailable';
  return EFFECT_STATE_LABELS[effect?.status] || effect?.status;
}

export const nextEffectStates=current=>Object.hasOwn(EFFECT_TRANSITIONS,current)?EFFECT_TRANSITIONS[current]:[];
export const canEffectTransition=(current,requested)=>nextEffectStates(current).includes(requested);
export class IllegalEffectTransition extends Error {
  constructor(current,requested,effectId=null){
    const allowed=[...nextEffectStates(current)];
    super(`Illegal effect transition ${current} -> ${requested}${effectId?` (${effectId})`:''}; allowed: ${allowed.length?allowed.join(', '):'none, it is final'}.`);
    this.name='IllegalEffectTransition';this.code='ILLEGAL_EFFECT_TRANSITION';this.effectId=effectId;this.current=current;this.requested=requested;this.allowed=allowed;
  }
}
export function assertEffectTransition(current,requested,effectId=null){
  if(!canEffectTransition(current,requested)) throw new IllegalEffectTransition(current,requested,effectId);
  return true;
}

// The groups the ledger readers share, each with the exact membership its readers had inline before this table existed.
export const EFFECT_STAMPS_FINISHED=new Set(['blocked','rejected','verified','failed','uncertain','expired','executed']); // updateEffect stamps finishedAt
export const EFFECT_PROVIDER_HOLDS=new Set(['executed','verified','uncertain']); // the provider may hold it: summary, sweep, lineage
export const EFFECT_IN_FLIGHT=new Set(['claimed','executing','uncertain']); // it may have reached the provider: the run ends uncertain, a restart reads it back
export const EFFECT_UNRESOLVED=new Set(['uncertain','executing','claimed','pending_approval']); // summary.unresolved
export const EFFECT_ENDS_REFUSED=new Set(['blocked','rejected','expired','pending_approval']); // finalStatus: refused
export const EFFECT_ENDS_KNOWN=new Set(['verified','blocked','rejected','expired','pending_approval']); // finalStatus: every other status is not verified
export const EFFECT_NOT_REPEATED=new Set(['verified','executed','claimed','executing','pending_approval']); // a prior effect a new call never repeats
