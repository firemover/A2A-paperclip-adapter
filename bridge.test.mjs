import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { briefHash, dispatchState, peerFingerprint } from './dispatch-state.mjs';
import { createPeerAdapter, normalizePeerProfile } from './bridge.mjs';

const companyId = '00000000-0000-4000-8000-000000000001';
const PeerOne = '00000000-0000-4000-8000-000000000002';
const PeerTwo = '00000000-0000-4000-8000-000000000003';
const issueId = '00000000-0000-4000-8000-000000000004';
const runId = '00000000-0000-4000-8000-000000000005';
const fixtureKey = 'keep-on-paperclip';
const local = 'http://127.0.0.1:3100/api/issues/' + issueId;
const peerProfiles = {
  PeerOne: {name:'Peer One', adapterType:'continuum_peer_one', endpoint:'http://127.0.0.1:18810/', expectedCardName:'Peer One', bindingKey:'PeerOne', protocolProfile:'a2a-0.3-jsonrpc-message-send-tasks-get'},
  PeerTwo: {name:'Peer Two', adapterType:'continuum_peer_two', endpoint:'http://127.0.0.1:18811/', expectedCardName:'Peer Two', bindingKey:'PeerTwo', protocolProfile:'a2a-0.3-jsonrpc-message-send-tasks-get', receiptTexts:['Task accepted.'], receiptPrefixes:['Task accepted:']},
};
function fixture(name, {state = 'completed', answer = 'Result: 42 @someone', historyAnswer = answer, staleAnswer = answer, historySeparator = '', artifactSeparator = '', historyParts = null, artifactPartsOverride = null, missingAgentHistory = false, staleMatchingAgent = false, artifactNonText = false, mixedNewlines = false, issue = {}, prior = [], echo = false, foreignTask = false, unlinkedTask = false, changeTaskIdOnGet = false, rpcError = false, notAssigned = false, rejectPublish = false, approve = true, changed = false, changeWhileWorking = false, revokeWhileWorking = false, hang = false, noAnswer = false, badCard = false, badCardUrl = false, badCardProtocol = false, foreverWorking = false, changedCommentBody = false, deadlineMs = 300000} = {}){
  const id = name === 'PeerOne' ? PeerOne : PeerTwo;
  const context = { issueId, wakeReason: notAssigned ? 'issue_commented' : 'issue_assigned' };
  const controller = new AbortController();
  const ctx = {runId, agent: {id, companyId}, context, authToken: fixtureKey, signal:controller.signal,
    async onCancellationReady() {}, onDispatch() { calls.push('dispatch'); }};
  const brief = 'What is 29 + 13?';
  const record = {id: issueId, companyId, assigneeAgentId: id, status: 'todo', description: brief, title: 'Do not forward fixture title', ...issue};
  const calls = [];
  const remote = peerProfiles[name].endpoint;
  let dispatchedMessage;
  const history = () => [
    unlinkedTask ? {...dispatchedMessage, messageId:'other-message'} : dispatchedMessage,
    ...(staleMatchingAgent ? [{role:'agent', messageId:'old-reply', parts:[{kind:'text', text:staleAnswer}]}] : []),
    ...(!noAnswer && !missingAgentHistory ? [{role:'agent', messageId:'reply-1', parts:historyParts ?? [{kind:'text', text:historyAnswer.replace('\n', historySeparator || '\n')}]}] : []),
  ];
  const artifactBase = mixedNewlines ? 'First line\nSecond line' : (echo ? brief : answer);
  const artifactText = artifactBase.replace('\n', mixedNewlines ? '\u2028' : (artifactSeparator || '\n'));
  const artifactParts = artifactPartsOverride ?? (artifactNonText ? [{kind:'text', text:artifactText}, {kind:'file', file:{name:'answer.txt'}}] : [{kind:'text', text:artifactText}]);
  const fetcher = async (url, opts) => {
    calls.push({url, opts});
    const data = opts.body ? JSON.parse(opts.body) : undefined;
    if (url === local) {
      const reads = calls.filter(c => c.url === local).length;
      return Response.json((changed && reads > 1) || (changeWhileWorking && reads > 2) ? {...record,description:'Unapproved replacement'} : record);
    }
    if (url === local + '/checkout') return Response.json({...record, status:'in_progress'});
    if (url === local + '/comments' && !data) return Response.json(prior);
    if (url === local + '/comments') return rejectPublish ? Response.json({}, {status: 409}) : Response.json({id:'c1', body:changedCommentBody ? data.body.replace(/\n/g, '\r\n') : data.body, createdAt:'2026-12-16T00:00:00Z'});
    if (url === new URL('.well-known/agent-card.json', remote).toString()) {
      assert.equal(opts.redirect, 'error');
      return Response.json({name:badCard ? 'UnexpectedPeer' : peerProfiles[name].expectedCardName, url:badCardUrl ? 'https://other.invalid/' : remote, preferredTransport:badCardProtocol ? 'GRPC' : 'JSONRPC', protocolVersion:'0.3'});
    }
    assert.equal(url, remote);
    assert.equal(opts.redirect, 'error');
    if (hang && opts.method === 'POST') await new Promise((resolve, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason), {once:true}));
    assert.deepEqual(opts.headers, {'Content-Type':'application/json'});
    if (data.method === 'message/send') {
      dispatchedMessage = data.params.message;
      assert.deepEqual(Object.keys(data.params.message).sort(), ['messageId','parts','role']);
      assert.equal(data.params.message.parts.length, 1);
      assert.match(opts.body, /What is 29 \+ 13\?/);
      assert.doesNotMatch(opts.body, /keep-on-paperclip|Do not forward fixture title/);
    }
    if (rpcError) return Response.json({jsonrpc:'2.0', id:data.id, error:{code:-32603}});
    if (noAnswer) return Response.json({jsonrpc:'2.0', id:data.id, result:{id:'t1', status:{state:'completed'}, history:history(), metadata:{ouroboros:{delivery:{class:'no_answer'}}}}});
    if (state === 'working' && data.method === 'message/send') return Response.json({jsonrpc:'2.0', id:data.id, result:{id:'t1', status:{state}}});
    if (foreverWorking && data.method === 'tasks/get') return Response.json({jsonrpc:'2.0', id:data.id, result:{id:'t1', status:{state:'working'}}});
    const responseTaskId = changeTaskIdOnGet && data.method === 'tasks/get' ? 'alien' : foreignTask ? 'alien' : 't1';
    return Response.json({jsonrpc:'2.0', id:data.id, result:{id:responseTaskId, status:{state:state === 'working' ? 'completed' : state}, history:history(), artifacts:[{parts:artifactParts}]}});
  };
  let reserved = false;
  let approvals = 0;
  const gate = {approved:async ({text}) => approve && text === brief && !(++approvals > 2 && revokeWhileWorking), reserve:async () => {
    if (reserved) return null;
    reserved = true;
    return {record:async () => {}};
  }};
  const adapter = createPeerAdapter(peerProfiles[name], {fetcher, bindingLoader:async () => ({companyId, PeerOne, PeerTwo}), gate, delay:async () => {}, deadlineMs});
  return {ctx, adapter, calls, controller};
}
const peers = f => f.calls.filter(c => typeof c !== 'string' && c.opts?.method === 'POST' && /:1881[01]\//.test(c.url));
const writes = f => f.calls.filter(c => typeof c !== 'string' && typeof c.url === 'string' && c.url.endsWith('/comments') && c.opts?.method === 'POST');

for (const name of ['PeerOne','PeerTwo']) test(`${name}: checkout, dispatch once, post answer as isolated plain text`, async () => {
  const f = fixture(name, {state:name === 'PeerOne' ? 'working' : 'completed'});
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(r.resultJson.commentId, 'c1');
  assert.equal(peers(f).filter(c => JSON.parse(c.opts.body).method === 'message/send').length, 1);
  assert.equal(writes(f).length, 1);
  assert.match(writes(f)[0].opts.body, /Result: 42 ＠someone/);
  assert.match(writes(f)[0].opts.body, /Brief SHA-256: [a-f0-9]{64}/);
  assert.equal(writes(f)[0].opts.headers.Authorization, 'Bearer ' + fixtureKey);
});
for (const [label, opts] of Object.entries({empty:{answer:''}, echo:{echo:true}, pong:{answer:'pong'}, exactReceipt:{answer:'Task accepted.'}, dynamicReceipt:{answer:'Task accepted: What is 29 + 13?'}, artifactHistoryMismatch:{historyAnswer:'Different output'}, whitespaceHistoryMismatch:{answer:'  Result: 42 @someone',historyAnswer:'Result: 42 @someone'}, missingAgentHistory:{missingAgentHistory:true}, nonTextArtifact:{artifactNonText:true}, staleMatchingAgent:{staleMatchingAgent:true, staleAnswer:'New result', historyAnswer:'Result: 42 @someone', answer:'New result'}, badRpc:{rpcError:true}, foreign:{state:'working',foreignTask:true}, unlinkedImmediateTask:{foreignTask:true,unlinkedTask:true}, immediateTaskIdChanges:{changeTaskIdOnGet:true}, failed:{state:'failed'}, canceled:{state:'canceled'}, inputRequired:{state:'input-required'}, unknownState:{state:'unknown'}})) {
  test(`${label} is not successful and posts no comment`, async () => {
    const f = fixture('PeerTwo', opts);
    assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
    assert.equal(writes(f).length, 0);
  });
}
for (const [label, change] of [['company', f=>f.ctx.agent.companyId = issueId], ['token', f=>delete f.ctx.authToken], ['unknown issue', f=>f.ctx.context.issueId = 'missing']]) {
  test(`${label} blocked before any network call`, async () => {
    const f = fixture('PeerTwo'); change(f);
    assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
    assert.deepEqual(f.calls, []);
  });
}
test('Agent Card name, endpoint and protocol mismatch block dispatch before A2A POST', async () => {
  for (const opts of [{badCard:true},{badCardUrl:true},{badCardProtocol:true}]) {
    const f = fixture('PeerTwo', opts);
    const r = await f.adapter.execute(f.ctx);
    assert.equal(r.exitCode, 1);
    assert.equal(peers(f).length, 0);
  }
});

test('foreign issue and terminal state cannot invoke peer', async () => {
  for (const issue of [{companyId:issueId}, {assigneeAgentId:PeerOne}, {status:'done'}, {description:'ping'}]) {
    const f = fixture('PeerTwo', {issue});
    assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
    assert.equal(peers(f).length, 0);
  }
});
test('non-assignment is an explicit no-op, not an external result', async () => {
  const f = fixture('PeerTwo', {notAssigned:true});
  assert.match((await f.adapter.execute(f.ctx)).summary,/No external work/);
  assert.deepEqual(f.calls, []);
});
test('known successful comment prevents replay of this run', async () => {
  const f = fixture('PeerTwo', {prior:[{authorAgentId:PeerTwo,body:`Continuum Peer Two · run ${runId}\n\n    prior`}]});
  assert.match((await f.adapter.execute(f.ctx)).summary,/already posted/);
  assert.equal(peers(f).length, 0);
});
test('after write conflict the peer is not replayed', async () => {
  const f = fixture('PeerTwo', {rejectPublish:true});
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 1);
  assert.match(r.errorMessage,/reconcile before retry/);
  assert.equal(peers(f).length, 2);
  assert.equal(writes(f).length, 1);
});

for (const opts of [{approve:false}, {changed:true}]) test(`unapproved brief cannot leave Paperclip: ${JSON.stringify(opts)}`, async () => {
  const f = fixture('PeerOne', opts);
  assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
  assert.equal(peers(f).length, 0);
});
test('Paperclip Stop handler is awaited before I/O', async () => {
  const f = fixture('PeerOne');
  f.ctx.onCancellationReady = async () => f.controller.abort();
  assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
  assert.equal(f.calls.length, 0);
});
test('a new run after publication failure cannot resubmit the same issue', async () => {
  const f = fixture('PeerOne', {rejectPublish:true});
  assert.equal((await f.adapter.execute(f.ctx)).exitCode, 1);
  f.ctx.runId = '00000000-0000-4000-8000-000000000099';
  const r = await f.adapter.execute(f.ctx);
  assert.match(r.errorMessage, /prior attempt/);
  assert.equal(peers(f).length, 2);
});

for (const opts of [{changeWhileWorking:true},{revokeWhileWorking:true}]) test(`do not attach an obsolete result: ${JSON.stringify(opts)}`, async () => {
  const f = fixture('PeerOne', {...opts,state:'working'});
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
  const binding = {issueId, companyId, agentId:PeerOne};
  const approvedHash = briefHash(text);
  const fp = peerFingerprint({name:'ExamplePeer', endpoint:'http://127.0.0.1:18810/', protocolProfile:'a2a-0.3-jsonrpc-message-send-tasks-get', expectedCardName:'ExamplePeer', bindingKey:'ExamplePeer', adapterType:'continuum_example'});
  const args = {...binding,text,peerFingerprint:fp};
  const gate = dispatchState(dir);
  assert.equal(await gate.approved(args), false);
  await writeFile(new URL(`${issueId}.approved.json`, dir), JSON.stringify({...binding,briefSha256:approvedHash,peerFingerprint:fp}), {mode:0o600});
  assert.equal(await gate.approved(args), true);
  assert.equal(await gate.approved({...args,peerFingerprint:'0'.repeat(64)}), false);
  assert.equal(await gate.approved({...args,text:'Other work'}), false);
  assert.equal(await gate.approved({...args,agentId:PeerTwo}), false);
  const receipt = await gate.reserve({...binding,runId,approvedHash});
  await receipt.record({peerTaskId:'synthetic-1'});
  assert.equal(await dispatchState(dir).reserve({...binding,agentId:PeerTwo,runId,approvedHash}), null);
  const [submitted, peer] = (await readFile(new URL(`${issueId}.dispatch.json`, dir),'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(submitted.approvedHash, approvedHash);
  assert.equal(peer.peerTaskId, 'synthetic-1');
});

test('deadline is visible and does not retry or publish', async () => {
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const f = fixture('PeerOne', {hang:true, deadlineMs:20});
    const r = await f.adapter.execute(f.ctx);
    assert.equal(r.exitCode, 1);
    assert.match(r.errorMessage, /deadline exceeded/);
    assert.equal(peers(f).length, 1);
    assert.equal(writes(f).length, 0);
  } finally { clearTimeout(keepAlive); }
});

test('an answer sharing a configured receipt phrase is not rejected by prefix', async () => {
  const f = fixture('PeerTwo', {answer:'Task accepted. Here is the full analysis.'});
  assert.equal((await f.adapter.execute(f.ctx)).exitCode, 0);
  assert.equal(writes(f).length, 1);
});

test('artifact and agent-history text may differ only in newline convention', async () => {
  const f = fixture('PeerTwo', {answer:'First line\nSecond line', historyAnswer:'First line\r\nSecond line'});
  assert.equal((await f.adapter.execute(f.ctx)).exitCode, 0);
  assert.equal(writes(f).length, 1);
});

test('artifact and history normalize Unicode line separators without accepting files', async () => {
  const f = fixture('PeerTwo', {answer:'First line\nSecond line', historyAnswer:'First line\nSecond line', mixedNewlines:true});
  assert.equal((await f.adapter.execute(f.ctx)).exitCode, 0);
  assert.equal(writes(f).length, 1);
});

for (const [label, separator] of [['CRLF', '\r\n'], ['CR', '\r'], ['NEL', '\u0085'], ['line separator', '\u2028'], ['paragraph separator', '\u2029']]) {
  test(`normalizes ${label} in history before artifact binding`, async () => {
    const normalized = 'First line\nSecond line';
    const f = fixture('PeerTwo', {answer:normalized, historyAnswer:normalized, historySeparator:separator});
    assert.equal((await f.adapter.execute(f.ctx)).exitCode, 0);
    assert.equal(writes(f).length, 1);
  });
  test(`normalizes ${label} in artifacts before history binding`, async () => {
    const normalized = 'First line\nSecond line';
    const f = fixture('PeerTwo', {answer:normalized, historyAnswer:normalized, artifactSeparator:separator});
    assert.equal((await f.adapter.execute(f.ctx)).exitCode, 0);
    assert.equal(writes(f).length, 1);
  });
}

test('terminal no_answer is a visible failure without retry or comment', async () => {
  const f = fixture('PeerOne', {noAnswer:true});
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 1);
  assert.match(r.errorMessage, /completed answer|exact transport receipt/);
  assert.equal(peers(f).length, 2);
  assert.equal(writes(f).length, 0);
});

const exampleProfile = {
  name: 'Example Peer',
  adapterType: 'continuum_example',
  endpoint: 'http://127.0.0.1:18810/',
  expectedCardName: 'ExamplePeer',
  bindingKey: 'ExamplePeer',
  protocolProfile: 'a2a-0.3-jsonrpc-message-send-tasks-get',
  receiptTexts: [],
  receiptPrefixes: [],
};

test('peer profile normalization enforces the fixed credential-free contract', () => {
  assert.deepEqual(normalizePeerProfile({...exampleProfile, endpoint: 'http://127.0.0.1:18810'}), {...exampleProfile, cardEndpoint: 'http://127.0.0.1:18810/'});
  assert.equal(normalizePeerProfile({...exampleProfile, endpoint: 'http://127.0.0.1:18810/', cardEndpoint: 'http://127.0.0.1:18811'}).cardEndpoint, 'http://127.0.0.1:18811/');
  assert.equal(normalizePeerProfile({...exampleProfile, name:'Партнёр'}).name, 'Партнёр');
  assert.equal(normalizePeerProfile({...exampleProfile, endpoint:'https://peer.example/a2a'}).endpoint, 'https://peer.example/a2a/');
  for (const bad of [
    {...exampleProfile, protocolProfile: 'a2a-dynamic-negotiation'},
    {...exampleProfile, endpoint: 'http://example.com/'},
    {...exampleProfile, endpoint: 'https://user:pass@example.com/'},
    {...exampleProfile, endpoint: 'https://example.com/?token=secret'},
    {...exampleProfile, endpoint: 'https://example.com/#fragment'},
    {...exampleProfile, endpoint: 'javascript:alert(1)'},

    {...exampleProfile, token: 'secret'},
    {...exampleProfile, headers: {Authorization: 'x'}},
    {...exampleProfile, auth: 'bearer'},
    {...exampleProfile, name: 'Example\nPeer'},
    {...exampleProfile, expectedCardName: 'Example\nPeer'},
    {...exampleProfile, receiptTexts: ['A\nB']},
  ]) assert.throws(() => normalizePeerProfile(bad));
});

test('remote Paperclip API must use HTTPS and is rejected before contacting the peer', async () => {
  const previous = process.env.CONTINUUM_PAPERCLIP_API_URL;
  process.env.CONTINUUM_PAPERCLIP_API_URL = 'http://paperclip.example/api';
  try {
    const f = fixture('PeerOne');
    const r = await f.adapter.execute(f.ctx);
    assert.equal(r.exitCode, 1);
    assert.match(r.errorMessage, /HTTPS remotely/);
    assert.deepEqual(f.calls, []);
  } finally {
    if (previous === undefined) delete process.env.CONTINUUM_PAPERCLIP_API_URL;
    else process.env.CONTINUUM_PAPERCLIP_API_URL = previous;
  }
});

test('peer template loads through its external-adapter package entrypoint', async t => {
  const profilePath = join(process.cwd(), 'peer-template', 'peer.json');
  await writeFile(profilePath, JSON.stringify(exampleProfile), {flag:'wx'});
  t.after(() => rm(profilePath, {force:true}));
  const packagePath = join(process.cwd(), 'peer-template');
  const pkg = JSON.parse(await readFile(join(packagePath, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['.'], './index.mjs');
  const moduleUrl = `${pathToFileURL(join(packagePath, 'index.mjs')).href}?test=${Date.now()}`;
  const plugin = await import(moduleUrl);
  assert.equal(plugin.type, 'continuum_example');
  assert.equal(plugin.createServerAdapter().type, 'continuum_example');
  const fingerprint = execFileSync(process.execPath, ['--input-type=module', '-e',
    "import { readFile } from 'node:fs/promises'; import { normalizePeerProfile } from '../bridge.mjs'; import { peerFingerprint } from '../dispatch-state.mjs'; const profile = normalizePeerProfile(JSON.parse(await readFile('./peer.json','utf8'))); console.log(peerFingerprint(profile));",
  ], {cwd:packagePath, encoding:'utf8'}).trim();
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
});

test('invalid peer profile returns a failing adapter instead of crashing module load', async t => {
  const profilePath = join(process.cwd(), 'peer-template', 'peer.json');
  await writeFile(profilePath, '{', {flag:'wx'});
  t.after(() => rm(profilePath, {force:true}));
  const moduleUrl = `${pathToFileURL(join(process.cwd(), 'peer-template', 'index.mjs')).href}?invalid=${Date.now()}`;
  const plugin = await import(moduleUrl);
  assert.equal(plugin.type, 'continuum_peer');
  const adapter = plugin.createServerAdapter();
  assert.equal(adapter.type, 'continuum_peer');
  const result = await adapter.execute({});
  assert.equal(result.exitCode, 1);
  assert.match(result.errorMessage, /profile is missing or invalid/);
});

test('configured generic peer completes via message/send and is bound in approval and dispatch', async () => {
  const Example = '00000000-0000-4000-8000-000000000006';
  const normalized = normalizePeerProfile(exampleProfile);
  const fp = peerFingerprint(normalized);
  const controller = new AbortController();
  const calls = [];
  let dispatchedMessage;
  const record = {id:issueId, companyId, assigneeAgentId:Example, status:'todo', description:'What is 29 + 13?'};
  const fetcher = async (url, opts = {}) => {
    calls.push({url, opts});
    if (url === local) return Response.json(record);
    if (url === local + '/checkout') return Response.json({...record, status:'in_progress'});
    if (url === local + '/comments' && !opts.body) return Response.json([]);
    if (url === local + '/comments') return Response.json({id:'c1', body:JSON.parse(opts.body).body});
    if (url === new URL('.well-known/agent-card.json', normalized.endpoint).toString()) return Response.json({name:'ExamplePeer', url:normalized.endpoint, preferredTransport:'JSONRPC', protocolVersion:'0.3'});
    assert.equal(url, normalized.endpoint);
    assert.deepEqual(opts.headers, {'Content-Type':'application/json'});
    const rpc = JSON.parse(opts.body);
    if (rpc.method === 'message/send') {
      dispatchedMessage = rpc.params.message;
      assert.equal(rpc.params.message.role, 'user');
      assert.equal(rpc.params.message.messageId, runId);
      assert.match(rpc.params.message.parts[0].text, /What is 29 \+ 13\?/);
      return Response.json({jsonrpc:'2.0', id:rpc.id, result:{id:'t1', status:{state:'working'}}});
    }
    if (rpc.method === 'tasks/get') {
      assert.deepEqual(rpc.params, {id:'t1'});
      return Response.json({jsonrpc:'2.0', id:rpc.id, result:{id:'t1', status:{state:'completed'}, history:[dispatchedMessage, {role:'agent', messageId:'reply-1', parts:[{kind:'text',text:'Result: 42'}]}], artifacts:[{parts:[{kind:'text',text:'Result: 42'}]}]}});
    }
    throw new Error('unexpected method');
  };
  const approvedArgs = [];
  let reservedArgs;
  const gate = {
    approved: async args => { approvedArgs.push(args); return true; },
    reserve: async args => { reservedArgs = args; return {record: async () => {}}; },
  };
  const adapter = createPeerAdapter(exampleProfile, {
    fetcher,
    bindingLoader: async () => ({companyId, ExamplePeer:Example}),
    gate,
    delay: async () => {},
    deadlineMs: 1000,
  });
  const ctx = {runId, agent:{id:Example, companyId}, context:{issueId, wakeReason:'issue_assigned'}, authToken:fixtureKey,
    signal:controller.signal, async onCancellationReady() {}, onDispatch() {}};
  const r = await adapter.execute(ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(adapter.type, 'continuum_example');
  assert.equal(approvedArgs.length, 3);
  assert.equal(approvedArgs.every(a => a.peerFingerprint === fp), true);
  assert.equal(reservedArgs.peerFingerprint, fp);
  assert.equal(r.resultJson.peerFingerprint, fp);
  const peerMethods = calls.filter(c => c.url === normalized.endpoint).map(c => JSON.parse(c.opts.body).method);
  assert.deepEqual(peerMethods, ['message/send', 'tasks/get']);
  const changedProfile = normalizePeerProfile({...exampleProfile, endpoint:'http://127.0.0.1:18811/'});
  assert.notEqual(peerFingerprint(changedProfile), fp);
  assert.notEqual(peerFingerprint(normalizePeerProfile({...exampleProfile, receiptTexts:['Task accepted.']})), fp);
  assert.notEqual(peerFingerprint(normalizePeerProfile({...exampleProfile, receiptPrefixes:['Task accepted:']})), fp);
  assert.notEqual(peerFingerprint(normalizePeerProfile({...exampleProfile, name:'Other Peer'})), fp);
  assert.notEqual(peerFingerprint(normalizePeerProfile({...exampleProfile, expectedCardName:'Other'})), fp);
});

test('bounded polling stops after MAX_POLLS and never publishes', async () => {
  const f = fixture('PeerOne', {state:'working', foreverWorking:true});
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 1);
  assert.match(r.errorMessage, /maximum polling attempts/);
  assert.equal(peers(f).filter(c => JSON.parse(c.opts.body).method === 'tasks/get').length, 250);
  assert.equal(writes(f).length, 0);
});

test('a confirmed comment ID is success even if Paperclip normalizes its body', async () => {
  const f = fixture('PeerOne', {changedCommentBody:true});
  const r = await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode, 0, r.errorMessage);
  assert.equal(r.resultJson.commentId, 'c1');
});

for (const [label, opts] of Object.entries({
 leadingHistory:{answer:'Result: 42', historyAnswer:'  Result: 42'},
 trailingHistory:{answer:'Result: 42', historyAnswer:'Result: 42  '},
 leadingArtifact:{answer:'  Result: 42', historyAnswer:'Result: 42'},
 trailingArtifact:{answer:'Result: 42  ', historyAnswer:'Result: 42'},
 blank:{answer:'   ',historyAnswer:'   '},
 crBoundaryHistory:{answer:'A\nB',historyParts:[{kind:'text',text:'A\r'},{kind:'text',text:'B'}]},
 crBoundaryArtifact:{historyAnswer:'A\nB',artifactPartsOverride:[{kind:'text',text:'A\r'},{kind:'text',text:'B'}]},
})) test(`inverse ${label} must not publish`, async () => {
 const f=fixture('PeerTwo',opts); const r=await f.adapter.execute(f.ctx);
 assert.equal(r.exitCode,1, r.errorMessage); assert.equal(writes(f).length,0);
});

for (const [label, opts] of Object.entries({
  crHistoryMatch:{answer:'A\n\nB',historyParts:[{kind:'text',text:'A\r'},{kind:'text',text:'B'}]},
  crArtifactMatch:{historyAnswer:'A\n\nB',artifactPartsOverride:[{kind:'text',text:'A\r'},{kind:'text',text:'B'}]},
  emptyPartMatch:{historyAnswer:'A\n\nB',artifactPartsOverride:[{kind:'text',text:'A'},{kind:'text',text:''},{kind:'text',text:'B'}]},
})) test(`part boundaries ${label} publish a matching answer`, async () => {
  const f=fixture('PeerTwo',opts); const r=await f.adapter.execute(f.ctx);
  assert.equal(r.exitCode,0, r.errorMessage); assert.equal(writes(f).length,1);
});
test('empty part separator cannot disappear', async () => {
  const f=fixture('PeerTwo',{historyAnswer:'A\nB',artifactPartsOverride:[{kind:'text',text:'A'},{kind:'text',text:''},{kind:'text',text:'B'}]});
  assert.equal((await f.adapter.execute(f.ctx)).exitCode,1); assert.equal(writes(f).length,0);
});
