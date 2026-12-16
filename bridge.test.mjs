import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { briefHash, dispatchState } from './dispatch-state.mjs';
import { adapterFor } from './bridge.mjs';
import * as blue from './blue/index.mjs';
import * as ark from './ark/index.mjs';

const companyId = '00000000-0000-4000-8000-000000000001';
const Blue = '00000000-0000-4000-8000-000000000002';
const Ark = '00000000-0000-4000-8000-000000000003';
const issueId = '00000000-0000-4000-8000-000000000004';
const runId = '00000000-0000-4000-8000-000000000005';
const fixtureKey = 'keep-on-paperclip';
const local = 'http://127.0.0.1:3100/api/issues/' + issueId;
function fixture(name, {state = 'completed', answer = 'Result: 42 @someone', issue = {}, prior = [], echo = false, foreignTask = false, rpcError = false, notAssigned = false, rejectPublish = false, approve = true, changed = false, changeWhileWorking = false, revokeWhileWorking = false, hang = false, noAnswer = false, deadlineMs = 300000} = {}) {
  const id = name === 'Blue' ? Blue : Ark;
  const context = { issueId, wakeReason: notAssigned ? 'issue_commented' : 'issue_assigned' };
  const controller = new AbortController();
  const ctx = {runId, agent: {id, companyId}, context, authToken: fixtureKey, signal:controller.signal,
    async onCancellationReady() {}, onDispatch() { calls.push('dispatch'); }};
  const brief = 'What is 29 + 13?';
  const record = {id: issueId, companyId, assigneeAgentId: id, status: 'todo', description: brief, title: 'Do not forward fixture title', ...issue};
  const calls = [];
  const remote = `http://127.0.0.1:${name === 'Blue' ? '18800' : '18802'}/`;
  const fetcher = async (url, opts) => {
    calls.push({url, opts});
    const data = opts.body ? JSON.parse(opts.body) : undefined;
    if (url === local) {
      const reads = calls.filter(c => c.url === local).length;
      return Response.json((changed && reads > 1) || (changeWhileWorking && reads > 2) ? {...record,description:'Unapproved replacement'} : record);
    }
    if (url === local + '/checkout') return Response.json({...record, status:'in_progress'});
    if (url === local + '/comments' && !data) return Response.json(prior);
    if (url === local + '/comments') return rejectPublish ? Response.json({}, {status: 409}) : Response.json({id:'c1', body:data.body});
    assert.equal(url, remote);
    if (hang) await new Promise((resolve, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason), {once:true}));
    assert.deepEqual(opts.headers, {'Content-Type':'application/json'});
    if (data.method === 'message/send') {
      assert.deepEqual(Object.keys(data.params.message).sort(), ['messageId','parts','role']);
      assert.equal(data.params.message.parts.length, 1);
      assert.match(opts.body, /What is 29 \+ 13\?/);
      assert.doesNotMatch(opts.body, /keep-on-paperclip|Do not forward fixture title/);
    }
    if (rpcError) return Response.json({id:data.id, error:{code:-32603}});
    if (noAnswer) return Response.json({id:data.id, result:{id:'t1', status:{state:'completed'}, metadata:{ouroboros:{delivery:{class:'no_answer'}}}}});
    if (state === 'working' && data.method === 'message/send') return Response.json({id:data.id, result:{id:'t1', status:{state}}});
    return Response.json({id:data.id, result:{id:foreignTask ? 'alien' : 't1', status:{state:state === 'working' ? 'completed' : state}, artifacts:[{parts:[{kind:'text',text:echo ? `Ark на связи. Приняла: ${brief}` : answer}]}]}});
  };
  let reserved = false;
  let approvals = 0;
  const gate = {approved:async ({text}) => approve && text === brief && !(++approvals > 2 && revokeWhileWorking), reserve:async () => {
    if (reserved) return null;
    reserved = true;
    return {record:async () => {}};
  }};
  const adapter = adapterFor(name, {fetcher, bindingLoader:async () => ({companyId, Blue, Ark}), gate, delay:async () => {}, deadlineMs});
  return {ctx, adapter, calls, controller};
}
const peers = f => f.calls.filter(c => typeof c !== 'string' && /:1880[02]\//.test(c.url));
const writes = f => f.calls.filter(c => typeof c !== 'string' && c.url.endsWith('/comments') && c.opts.method === 'POST');

test('package entrypoints match each local factory', () => {
  assert.equal(blue.createServerAdapter().type, 'continuum_blue');
  assert.equal(ark.createServerAdapter().type, 'continuum_ark');
});
for (const name of ['Blue','Ark']) test(`${name}: checkout, dispatch once, post answer as isolated plain text`, async () => {
  const f = fixture(name, {state:name === 'Blue' ? 'working' : 'completed'});
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(r.resultJson.commentId, 'c1');
  assert.equal(peers(f).filter(c => JSON.parse(c.opts.body).method === 'message/send').length, 1);
  assert.equal(writes(f).length, 1);
  assert.match(writes(f)[0].opts.body, /Result: 42 ＠someone/);
  assert.match(writes(f)[0].opts.body, /Brief SHA-256: [a-f0-9]{64}/);
  assert.equal(writes(f)[0].opts.headers.Authorization, 'Bearer ' + fixtureKey);
});
for (const [label, opts] of Object.entries({empty:{answer:''}, echo:{echo:true}, pong:{answer:'pong'}, badRpc:{rpcError:true}, foreign:{state:'working',foreignTask:true}, terminal:{state:'failed'}})) {
  test(`${label} is not successful and posts no comment`, async () => {
    const f = fixture('Ark', opts);
    assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
    assert.equal(writes(f).length, 0);
  });
}
for (const [label, change] of [['company', f=>f.ctx.agent.companyId = issueId], ['token', f=>delete f.ctx.authToken], ['unknown issue', f=>f.ctx.context.issueId = 'missing']]) {
  test(`${label} blocked before any network call`, async () => {
    const f = fixture('Ark'); change(f);
    assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
    assert.deepEqual(f.calls, []);
  });
}
test('foreign issue and terminal state cannot invoke peer', async () => {
  for (const issue of [{companyId:issueId}, {assigneeAgentId:Blue}, {status:'done'}, {description:'ping'}]) {
    const f = fixture('Ark', {issue});
    assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
    assert.equal(peers(f).length, 0);
  }
});
test('non-assignment is an explicit no-op, not an external result', async () => {
  const f = fixture('Ark', {notAssigned:true});
  assert.match((await f.adapter.execute(f.ctx)).summary,/No external work/);
  assert.deepEqual(f.calls, []);
});
test('known successful comment prevents replay of this run', async () => {
  const f = fixture('Ark', {prior:[{authorAgentId:Ark,body:`Continuum Ark · run ${runId}\n\n    prior`}]});
  assert.match((await f.adapter.execute(f.ctx)).summary,/already posted/);
  assert.equal(peers(f).length, 0);
});
test('after write conflict the peer is not replayed', async () => {
  const f = fixture('Ark', {rejectPublish:true});
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 1);
  assert.match(r.errorMessage,/reconcile before retry/);
  assert.equal(peers(f).length, 1);
  assert.equal(writes(f).length, 1);
});

for (const opts of [{approve:false}, {changed:true}]) test(`unapproved brief cannot leave Paperclip: ${JSON.stringify(opts)}`, async () => {
  const f = fixture('Blue', opts);
  assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
  assert.equal(peers(f).length, 0);
});
test('Paperclip Stop handler is awaited before I/O', async () => {
  const f = fixture('Blue');
  f.ctx.onCancellationReady = async () => f.controller.abort();
  assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
  assert.equal(f.calls.length, 0);
});
test('a new run after publication failure cannot resubmit the same issue', async () => {
  const f = fixture('Blue', {rejectPublish:true});
  assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
  f.ctx.runId = '00000000-0000-4000-8000-000000000099';
  const r = await f.adapter.execute(f.ctx);
  assert.match(r.errorMessage, /prior attempt/);
  assert.equal(peers(f).length, 1);
});

for (const opts of [{changeWhileWorking:true},{revokeWhileWorking:true}]) test(`do not attach an obsolete result: ${JSON.stringify(opts)}`, async () => {
  const f = fixture('Blue', {...opts,state:'working'});
  const r = await f.adapter.execute(f.ctx);
  assert.match(r.errorMessage, /retain peer receipt and reconcile/);
  assert.equal(peers(f).filter(c => JSON.parse(c.opts.body).method === 'message/send').length, 1);
  assert.equal(writes(f).length, 0);
});

test('filesystem approval and once-only reservation persist across fresh instances', async (t) => {
  const path = await mkdtemp(join(tmpdir(), 'continuum-state-'));
  t.after(() => rm(path, {recursive:true,force:true}));
  const dir = pathToFileURL(`${path}/`);
  const text = 'Approved work';
  const binding = {issueId, companyId, agentId:Blue};
  const approvedHash = briefHash(text);
  const args = {...binding,text};
  const gate = dispatchState(dir);
  assert.equal(await gate.approved(args), false);
  await writeFile(new URL(`${issueId}.approved.json`, dir), JSON.stringify({...binding,briefSha256:approvedHash}), {mode:0o600});
  assert.equal(await gate.approved(args), true);
  assert.equal(await gate.approved({...args,text:'Other work'}), false);
  assert.equal(await gate.approved({...args,agentId:Ark}), false);
  const receipt = await gate.reserve({...binding,runId,approvedHash});
  await receipt.record({peerTaskId:'synthetic-1'});
  assert.equal(await dispatchState(dir).reserve({...binding,agentId:Ark,runId,approvedHash}), null);
  const [submitted, peer] = (await readFile(new URL(`${issueId}.dispatch.json`, dir),'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(submitted.approvedHash, approvedHash);
  assert.equal(peer.peerTaskId, 'synthetic-1');
});

test('deadline is visible and does not retry or publish', async () => {
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const f = fixture('Blue', {hang:true, deadlineMs:20});
    const r = await f.adapter.execute(f.ctx);
    assert.equal(r.exitCode, 1);
    assert.match(r.errorMessage, /deadline exceeded/);
    assert.equal(peers(f).length, 1);
    assert.equal(writes(f).length, 0);
  } finally { clearTimeout(keepAlive); }
});

test('terminal no_answer is a visible failure without retry or comment', async () => {
  const f = fixture('Blue', {noAnswer:true});
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 1);
  assert.match(r.errorMessage, /did not return a bounded, nonempty completed answer/);
  assert.equal(peers(f).length, 1);
  assert.equal(writes(f).length, 0);
});
