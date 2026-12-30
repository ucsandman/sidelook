// Scenario 13, with the person at the browser taking the place of the eval driver's approval script.
import {mkdir, mkdtemp} from 'node:fs/promises';
import {assets, createApp} from '../server.mjs';
import {AgentRuntime} from '../lib/agent/index.mjs';
import {CircuitBreakers} from '../lib/agent/breakers.mjs';
import {createGoverned} from '../lib/agent/governed.mjs';
import {createHealth} from '../lib/agent/health.mjs';
import {RunStore} from '../lib/agent/store.mjs';
import {buildConfig, wrapScriptedModel} from '../eval/run.mjs';
import {startFakeDashClaw} from '../eval/fake-dashclaw.mjs';
import {createFakeProviders} from '../eval/fake-providers.mjs';
import {createScriptedModel} from '../eval/scripted-model.mjs';
import {SCENARIOS} from '../eval/scenarios.mjs';

const scenario = SCENARIOS.find(s => s.id === 13);
await mkdir('.artifacts',{recursive:true});
const dir = await mkdtemp('.artifacts/portfolio-');
const fake = await startFakeDashClaw({policy:{holdUrlPatterns:['/v1/refunds']}});
const config = buildConfig(fake.baseUrl);
config.slack = {configured:true};
const governed = createGoverned({config});
const providers = createFakeProviders(scenario);
const agent = new AgentRuntime({
  config, governed, providers, store:new RunStore({dir}), breakers:new CircuitBreakers({}),
  health:createHealth({config,providers,governed}),
  inference:wrapScriptedModel(createScriptedModel(scenario.model))
});

// This process serves only the Agent screen. Keep the app's host, origin, session and consent checks.
assets.set('/app.js',['../scripts/portfolio-page.mjs','text/javascript']);
assets.set('/scenarios.js',['../eval/scenarios.mjs','text/javascript']);
const app = createApp({agent,local:async () => ({runtimes:{},models:[]})});
const [handle] = app.listeners('request');
app.off('request',handle);
app.on('request',(req,res) => {
  const allowed = req.method === 'GET' ? assets.has(req.url) || req.url === '/api/local-session'
    : req.method === 'POST' && req.url === '/api/agent';
  if (!allowed) return res.writeHead(404).end();
  return handle(req,res);
});
app.listen(0,'127.0.0.1',() => {
  console.log('Scripted model, fake providers and fake DashClaw. No accounts needed.');
  console.log(`Open http://127.0.0.1:${app.address().port}/ and press Start.`);
  console.log('Press Ctrl+C and restart the demo for fresh fixtures.');
});
app.on('close',() => fake.close());
process.once('SIGINT',() => app.close());
