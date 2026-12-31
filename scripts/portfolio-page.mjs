// The normal Agent panel and session protocol, without the desktop shell or account setup.
import {initAgent} from '/agent.js';
import {MODELS} from '/models.js';
import {SCENARIOS} from '/scenarios.js';

const byId = id => document.getElementById(id);
document.title = 'Sidelook · Refund demo';
document.body.dataset.surface = 'companion';
document.querySelector('.companion-header').replaceChildren('Sidelook · Scripted model · Fake providers and DashClaw');
byId('agent-back').hidden = true;
byId('agent-goal').value = SCENARIOS.find(s => s.id === 13).goal;
byId('agent-goal').readOnly = true;
byId('agent-model-line').hidden = true;
const {token,remaining} = await (await fetch('/api/local-session')).json();
const state = {token,remaining,configured:true,model:MODELS[0].id,effort:'low',agentHotkey:false};
async function api(path,data) {
  const response = await fetch(path,{
    method:'POST', headers:{'Content-Type':'application/json','X-Sidelook-Session':token},
    body:JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
const screen = initAgent({
  api,getSelection:() => state,getState:() => state,
  // Each process owns one payment. Keep the spent fixture out of "Start another run".
  onState:() => { if (!byId('agent-run').hidden) byId('agent-start').hidden = true; }
});
await screen.open();
