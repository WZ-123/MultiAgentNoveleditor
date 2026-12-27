'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const helper = fs.readFileSync(path.join(__dirname, '../src/components/modelSetupId.mjs'), 'utf8');
const panel = fs.readFileSync(path.join(__dirname, '../src/components/ProviderSettingsPanel.jsx'), 'utf8');
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function loadId(globals = {}) {
  const context = vm.createContext(globals);
  vm.runInContext(helper.replace('export function ', 'function '), context);
  return context;
}
function lanCrypto() {
  const api = { getRandomValues(bytes) { assert.equal(this, api); return webcrypto.getRandomValues(bytes); } };
  return api;
}

const native = { randomUUID() { assert.equal(this, native); return 'native-uuid'; }, getRandomValues() { assert.fail('native UUID should be preferred'); } };
assert.equal(loadId({ crypto: native }).createModelSetupId(), 'native-uuid');

const lan = loadId({ crypto: lanCrypto(), isSecureContext: false });
const ids = Array.from({ length: 10000 }, () => lan.createModelSetupId());
assert.equal(new Set(ids).size, ids.length);
ids.forEach((id) => assert.match(id, uuidPattern));
const zeros = loadId({ crypto: { getRandomValues(bytes) { return bytes.fill(0); } } });
assert.equal(zeros.createModelSetupId(), '00000000-0000-4000-8000-000000000000');

for (const crypto of [undefined, {}]) {
  // With frozen time and random, the per-renderer counter must still separate attempts.
  const context = loadId({ crypto, Date: { now: () => 42 }, Math: { random: () => 0.5 } });
  const fallbackIds = Array.from({ length: 10000 }, () => context.createModelSetupId());
  assert.equal(new Set(fallbackIds).size, fallbackIds.length);
  fallbackIds.forEach((id) => assert.match(id, /^setup-[a-z0-9-]+$/));
}

// Run all hook and handler declarations from the component, stopping at JSX.
// Re-render against persistent hook slots and flush requests in a chosen order.
const { parse } = require('espree');
const ast = parse(panel, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true }, range: true });
const body = ast.body.find(node => node.declaration?.id?.name === 'ProviderSettingsPanel').declaration.body;
const declarations = body.body.filter(node => node.type === 'VariableDeclaration').flatMap(node => node.declarations);
const bindings = declarations.flatMap(({ id }) => id.elements || [id]).map(node => node.name);
const component = panel.slice(body.range[0], body.body.find(node => node.type === 'ReturnStatement').range[0]);
const globals = ast.body.filter(node => node.type === 'VariableDeclaration').map(node => panel.slice(...node.range)).join('\n');
const flush = () => new Promise(resolve => setImmediate(resolve));
const config = (revision) => ({ revision, credentials: [], connections: [], templates: [{ id: 'deepseek', baseUrl: 'https://provider.invalid/v1' }] });
function mount({ crypto, modelConfig, codex } = {}) {
  const hooks = [], listeners = {}, effects = [];
  let cursor, writes = 0;
  const subscribe = name => fn => { listeners[name] = fn; return () => { delete listeners[name]; }; };
  const context = loadId({
    crypto, URL, isSecureContext: false, highestReasoningEffort: model => model?.capabilities?.reasoningEfforts?.[0],
    window: { mana: {
      modelConfig: { snapshot: async () => config(7), querySetup: async id => id ? {id} : [],
        onChanged: subscribe('changed'), onSetupProgress: subscribe('progress'), ...modelConfig },
      codex: { accountStatus: async () => ({account: null}), onEvent: subscribe('account'), ...codex }
    }},
    useRef: current => hooks[cursor++] ??= { current },
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = initial;
      return [hooks[i], value => { writes++; hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!hooks[i] || deps.some((dep, k) => dep !== hooks[i].deps[k])) {
        effects.push(() => { hooks[i]?.cleanup?.(); hooks[i] = {deps, cleanup:fn()}; });
      }
    },
    setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {},
  });
  vm.runInContext(`${globals}\nfunction render() ${component}return { ${bindings.join(',')} }; }`, context);
  function view() {
    cursor = 0;
    const values = context.render();
    effects.splice(0).forEach(fn => fn());
    return values;
  }
  view();
  return { view, listeners, writes: () => writes, unmount: () => hooks.forEach(slot => slot?.cleanup?.()) };
}
assert.match(panel, /import \{ createModelSetupId \} from '\.\/modelSetupId\.mjs'/);
assert.doesNotMatch(panel, /crypto\.randomUUID/);
assert.match(panel, /onClick=\{\(\) => begin\(\)\}/);
assert.match(panel, /connection\.kind === 'api' \? begin\(connection\)/);
assert.match(panel, /onClick=\{\(\) => resume\(item\)\}/);
assert.match(panel, /onClick=\{editAgain\}/);
assert.match(panel, /onClick=\{detect\}/);

async function testActions(crypto) {
  const started = [], retried = [];
  const { view } = mount({ crypto, modelConfig: {
    startSetup: async payload => { started.push(payload); return { id: payload.id, credentialId: 'saved-credential' }; },
    retrySetup: async payload => { retried.push(payload); return { id: payload.id }; },
  }});
  await flush();
  const actions = {
    begin: (...args) => view().begin(...args),
    editAgain: () => view().editAgain(),
    resume: item => view().resume(item),
    verify: () => view().verify(),
    snapshot: () => ({ ...view(), operationId: view().operation?.id }),
    setKey: apiKey => view().setDraft({ ...view().draft, apiKey }),
    detect() {
      view().setPreview({ _key: view().discoveryKey, candidates: [
        { origin: 'https://provider.invalid', modelsUrl: 'https://provider.invalid/v1/models' },
        { origin: 'https://other.invalid', modelsUrl: 'https://other.invalid/v1/models' },
      ] });
      return view().detect();
    },
  };
  const first = actions.begin();
  assert.ok(first.id);
  assert.equal(first.inputUrl, 'https://provider.invalid/v1');
  assert.equal(actions.snapshot().adding, true);
  const second = actions.begin();
  assert.notEqual(second.id, first.id);
  assert.equal(actions.snapshot().draft.id, second.id);
  actions.setKey('test-only-placeholder');
  await actions.detect();
  assert.equal(started[0].id, second.id);
  assert.equal(started[0].expectedRevision, 7);
  assert.equal(started[0].apiKey, 'test-only-placeholder');
  assert.deepEqual(Array.from(started[0].approvedCandidateUrls), ['https://provider.invalid/v1/models']);
  assert.equal(actions.snapshot().draft.id, second.id);
  assert.equal(actions.snapshot().draft.apiKey, '');
  assert.equal(actions.snapshot().draft.credentialId, 'saved-credential');
  actions.editAgain();
  assert.notEqual(actions.snapshot().draft.id, second.id);
  assert.equal(actions.snapshot().draft.credentialId, 'saved-credential');
  assert.equal(actions.snapshot().draft.apiKey, '');
  assert.equal(actions.snapshot().operation, null);
  const connection = { id: 'connection-existing', credentialId: 'credential-existing', name: 'Saved', baseUrl: 'https://provider.invalid/v1', queryParams: { version: '2' }, templateId: 'custom', auth: { mode: 'bearer' } };
  const edited = actions.begin(connection);
  assert.equal(edited.connectionId, connection.id);
  assert.equal(edited.credentialId, connection.credentialId);
  assert.equal(edited.inputUrl, 'https://provider.invalid/v1?version=2');
  assert.equal(edited.apiKey, '');
  const pending = { id: 'pending-original', credentialId: 'pending-credential', status: 'paused', connectionId: 'uncommitted-candidate-id', apiKey: 'must-not-restore' };
  actions.resume(pending);
  assert.equal(actions.snapshot().draft.id, pending.id);
  await actions.verify();
  assert.equal(retried[0].id, pending.id);
  assert.equal(retried[0].chatOnly, false);
  assert.equal(retried[0].interruptActive, false);
  assert.equal(actions.snapshot().draft.id, pending.id);
  assert.equal(actions.snapshot().draft.credentialId, pending.credentialId);
  assert.equal(actions.snapshot().draft.apiKey, '');
  assert.equal(actions.snapshot().operationId, pending.id);
  actions.resume(pending);
  assert.equal(actions.snapshot().draft.id, pending.id);
  assert.equal(actions.snapshot().draft.connectionId, '', 'a pending new candidate is not an existing saved connection');
  actions.editAgain();
  assert.equal(actions.snapshot().draft.connectionId, '');
  actions.resume({ ...pending, originalConnection: connection });
  actions.editAgain();
  assert.equal(actions.snapshot().draft.connectionId, connection.id, 'editing a saved connection retains its actual identity');
  assert.equal(actions.begin(null, 'reused-credential').credentialId, 'reused-credential');
}

async function refreshOrder() {
  const snapshot = Promise.withResolvers(), list = Promise.withResolvers(), account = Promise.withResolvers();
  const p = mount({ modelConfig: {snapshot: () => snapshot.promise, querySetup: () => list.promise}, codex: { accountStatus: () => account.promise } });
  const initial = [snapshot.resolve, list.resolve, account.resolve];
  for (const request of [snapshot, list, account]) Object.assign(request, Promise.withResolvers());
  p.listeners.changed();
  p.listeners.account({ type: 'account_updated' });
  snapshot.resolve(config(8)); list.resolve([]); account.resolve({account: {type:'chatgpt'}});
  await flush();
  initial[0](config(7)); initial[1]([{id:'discarded',status:'paused'}]); initial[2]({account:null});
  await flush();
  assert.equal(p.view().state.revision, 8);
  assert.equal(p.view().operations.length, 0);
  assert.equal(p.view().account.type, 'chatgpt');
  // Credential readability can change without changing the persisted revision.
  Object.assign(snapshot, Promise.withResolvers());
  p.listeners.changed();
  const earlier = snapshot.resolve;
  Object.assign(snapshot, Promise.withResolvers());
  p.listeners.changed();
  snapshot.resolve({...config(8), credentials:[{secretStatus:{readable:false}}]});
  await flush();
  earlier({...config(8), credentials:[{secretStatus:{readable:true}}]});
  await flush();
  assert.equal(p.view().state.credentials[0].secretStatus.readable, false);
  for (const request of [snapshot, list, account]) Object.assign(request, Promise.withResolvers());
  p.listeners.changed();
  p.listeners.account({ type: 'account_updated' });
  p.unmount();
  const count = p.writes();
  snapshot.resolve(config(9)); list.resolve([]); account.reject(Error('late'));
  await flush();
  assert.equal(p.writes(), count);
  assert.deepEqual(Object.keys(p.listeners), []);
}

async function progressOrder() {
  const read = Promise.withResolvers();
  const p = mount({modelConfig: {
    querySetup: id => id ? read.promise : Promise.resolve([]),
    retrySetup: async ({ id }) => ({ id, status:'running' }),
  }});
  await flush();
  p.view().resume({id:'one',status:'paused',modelId:'manual'});
  const save = p.view().verify();
  await flush();
  p.listeners.progress({id:'one',status:'complete'});
  read.resolve({id:'one',status:'running'});
  await save;
  assert.equal(p.view().operation.status, 'complete');
  assert.equal(p.view().selected, 'manual');
  assert.equal(p.view().locked, false);
  Object.assign(read, Promise.withResolvers());
  p.view().resume({id:'two',status:'paused'});
  const retry = p.view().verify();
  await flush();
  p.view().resume({id:'three',status:'awaiting_model',modelId:'new'});
  read.resolve({id:'two',status:'running'});
  await retry;
  p.listeners.progress({id:'two',status:'complete'});
  assert.equal(p.view().operation.id, 'three');
  assert.equal(p.view().selected, 'new');
}

async function editAndDiscard() {
  const first = Promise.withResolvers(), discard = Promise.withResolvers(), cancel = Promise.withResolvers();
  const item = {id:'old', status:'paused', name:'local'};
  let reads = 0;
  const p = mount({ modelConfig: {
    querySetup: async () => ++reads === 1 ? first.promise : [],
    discardSetup: () => discard.promise,
    cancelSetup: () => cancel.promise,
  }});
  p.view().resume(item);
  const deleting = p.view().discard(item);
  const other = {id:'current', status:'awaiting_model', modelId:'initial'};
  p.view().resume(other);
  p.view().selectModel('manual', 'high');
  p.listeners.progress({...other});
  discard.resolve(true);
  await deleting;
  first.resolve([item]);
  await flush();
  assert.equal(p.view().operations.length, 0);
  assert.equal(p.view().operation.id, other.id);
  assert.equal(p.view().selected, 'manual');
  assert.equal(p.view().effort, 'high');
  p.listeners.progress({...other, status:'running'});
  const cancelling = p.view().cancel();
  p.listeners.progress({...other, status:'cancelled'});
  p.view().editAgain();
  cancel.resolve({...other, status:'running'});
  await cancelling;
  assert.equal(p.view().operation, null);
  assert.notEqual(p.view().draft.id, other.id);
}

async function loginOrder() {
  const login = Promise.withResolvers(), models = Promise.withResolvers();
  const loggedIn = {account: {type:'chatgpt'}};
  let account = loggedIn, loads = 0;
  const p = mount({
    modelConfig: {snapshot: async () => ({ ...config(9), connections:[{id:'sub',kind:'codexSubscription', models:[{id:'default'},{id:'manual'}]}] })},
    codex: {accountLogin: () => login.promise, accountStatus: async () => account,
      refreshSubscriptionModels: () => { loads++; return models.promise; }, accountLogout: async () => {}},
  });
  const start = p.view().loginAccount('device');
  p.listeners.account({type:'account_login_completed'});
  await flush();
  login.resolve({loginId:'outdated'});
  await start;
  assert.equal(p.view().login, null);
  assert.equal(p.view().busy, true);
  p.view().selectModel('manual', 'high');
  models.resolve();
  await flush();
  assert.equal(loads, 1);
  assert.equal(p.view().selected, 'manual');
  assert.equal(p.view().effort, 'high');
  assert.equal(p.view().busy, false);
  const late = Promise.withResolvers();
  account = late.promise;
  p.listeners.account({type:'account_updated'});
  await p.view().logout();
  late.resolve(loggedIn);
  await flush();
  assert.equal(p.view().account, null);
}

async function errorsAndCleanup() {
  const oldConfig = Promise.withResolvers(), oldList = Promise.withResolvers(), late = Promise.withResolvers();
  let stale = true;
  const p = mount({modelConfig:{
    snapshot: () => stale ? oldConfig.promise : Promise.resolve(config(8)),
    querySetup: () => stale ? oldList.promise : Promise.resolve([]),
    startSetup: () => late.promise,
  }});
  stale = false;
  p.listeners.changed();
  await flush();
  oldConfig.reject(Error('obsolete snapshot')); oldList.reject(Error('obsolete list'));
  await flush();
  assert.equal(p.view().error, '');
  p.view().adopt(config(7));
  assert.equal(p.view().state.revision, 8);
  const draft = p.view().begin();
  const load = p.view().startAttempt(draft, {});
  p.unmount();
  const count = p.writes();
  late.resolve({id:draft.id, status:'running'});
  await load;
  assert.equal(p.writes(), count);
  const failure = mount({modelConfig:{querySetup: async () => { throw Error('read failed'); }}});
  await flush();
  assert.equal(failure.view().error, 'read failed');
}

(async () => {
  await testActions(lanCrypto());
  await testActions(undefined);
  await Promise.all([refreshOrder(), progressOrder(), editAndDiscard(), loginOrder(), errorsAndCleanup()]);
  console.log('model setup IDs: ok (native, insecure HTTP crypto, missing crypto, uniqueness, handler behavior, wiring, refresh ordering, login, progress, cleanup)');
})().catch((error) => { console.error(error); process.exitCode = 1; });
