'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const merge = require('../src/main/import/mergeEngine');

// Run the panel's actual handlers with controlled IPC replies and persistent
// hook slots. The UI suite exercises the rendered inputs and navigation.
function mountPanel(api) {
  const source = fs.readFileSync(path.join(__dirname, '../src/components/ImportMergePanel.jsx'), 'utf8');
  const ast = require('espree').parse(source, { ecmaVersion:'latest', sourceType:'module', ecmaFeatures:{jsx:true}, range:true });
  const functions = ast.body.filter(node => node.type === 'FunctionDeclaration');
  const panel = functions.find(node => node.id.name === 'MergeSession');
  const helpers = functions.filter(node => node !== panel).map(node => source.slice(...node.range)).join('\n');
  const logic = source.slice(panel.range[0], panel.body.body.find(node => node.type === 'IfStatement').range[0]);
  const slots = [];
  let cursor, unmount;
  const render = require('node:vm').runInNewContext(`${helpers}
    ${logic}return { items, activeItem, setActiveItemId, changeDraft, draft, note, pendingChoices,
      handleResolve, handleReset, handleAiMerge, handleSaveExit, handleCancel, error }; }
    MergeSession`, {
    ...require('../src/domain/mergeCharacter.mjs'), ...require('../src/domain/styleEnvelope.mjs'),
    window: { mana: { import:api } },
    useRef: current => slots[cursor++] ??= { current },
    useEffect(fn) { unmount ??= fn(); },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
  });
  const view = () => { cursor = 0; return render({ importId:'test', novelId:'target' }); };
  view();
  return { view, unmount: () => unmount() };
}

async function checkPanelOrder() {
  const initial = ['a','b'].map(id => ({ id, type:'character', identityCandidates:[{id}], status:'pending' }));
  const shared = [{id:'existing'}];
  const reset = Promise.withResolvers(), save = Promise.withResolvers(), ai = Promise.withResolvers();
  const calls = [];
  const { view, unmount } = mountPanel({
    createMerge: async () => ({sessionId:'s', items:initial}),
    resetMerge: async () => {},
    getMerge: () => reset.promise,
    aiMerge: () => ai.promise,
    async resolveConflict(sessionId, id, decision, opts) {
      calls.push([id, decision, opts.userNote]);
      if (decision === 'edited') await save.promise;
      return { id, status:'resolved', resolution:decision };
    },
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  assert.equal(view().items[1].identityCandidates[0].id, 'b', 'legacy offers must stay per item');
  const resetting = view().handleReset();
  await flush();
  view().changeDraft({note:'A',editText:'first'});
  const editing = view().handleResolve('edited','first');
  view().changeDraft({editText:'later'});
  view().setActiveItemId('b');
  const left = view().handleResolve('left');
  const right = view().handleResolve('right');
  await flush();
  assert.equal(view().pendingChoices, 4);
  assert.equal(calls.length, 0, 'writes overtook pending reset readback');
  reset.resolve({items:initial, identityCandidates:shared});
  await resetting;
  save.resolve();
  await Promise.all([editing, left, right]);
  assert.deepEqual(calls, [['a','edited','A'],['b','left',''],['b','right','']]);
  assert.equal(view().pendingChoices, 0);
  assert.equal(view().activeItem.resolution, 'right');
  assert.equal(view().activeItem.identityCandidates, shared);
  view().setActiveItemId('a');
  assert.equal(view().draft.editText, 'later', 'late save cleared subsequent typing');
  const pending = view().handleAiMerge();
  unmount();
  ai.resolve('stale result');
  await pending;
  assert.equal(calls.length, 3, 'closed session submitted stale AI output');
  const held = Promise.withResolvers(), submitted = [];
  const closing = mountPanel({
    createMerge: async () => ({sessionId:'prior', items:initial}),
    resolveConflict: async (_session, _id, decision) => { submitted.push(decision); return held.promise; },
  });
  await flush();
  const first = closing.view().handleResolve('left');
  const queued = closing.view().handleReset();
  const last = closing.view().handleResolve('right');
  await flush();
  closing.unmount();
  held.resolve({status:'resolved'});
  await Promise.all([first, queued, last]);
  assert.deepEqual(submitted, ['left'], 'a queued action started after closing the prior session');

  const commit = Promise.withResolvers();
  const cancel = mountPanel({
    createMerge: async () => ({sessionId:'session', items:initial}),
    finalizeMerge: () => commit.promise,
    cancel: async () => ({state:'cancelled'}),
    get: async () => { throw Error('receipt unavailable'); },
  });
  await flush();
  const saving = cancel.view().handleSaveExit();
  await cancel.view().handleCancel();
  commit.reject(Error('cancelled'));
  await saving;
  assert.equal(cancel.view().error, 'receipt unavailable');
  cancel.unmount();
  console.log('IMPORT-T10D passed: real panel preserves per-item scope, click order and later input across delayed replies.');
}

async function run() {
  await checkPanelOrder();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-import-merge-reset-'));
  const previousRoot = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'user-data');
  try {
    const createdStaging = await require('../src/main/import/stagingProject').createStagingProject({ chapters: [], metadata: { title: '兼容入口测试' } });
    const staging = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', createdStaging.importId);
    const targetNovel = await require('../src/main/store/novels').createNovel({ dir: path.join(root, 'novel'), title: '目标' });
    const novel = targetNovel.dir;
    fs.mkdirSync(path.join(staging, 'world'), { recursive: true });
    fs.mkdirSync(path.join(staging, 'style'), { recursive: true });
    fs.mkdirSync(path.join(staging, 'outlines'), { recursive: true });
    fs.mkdirSync(path.join(novel, 'world'), { recursive: true });
    fs.mkdirSync(path.join(novel, 'style'), { recursive: true });
    fs.mkdirSync(path.join(novel, 'outlines'), { recursive: true });
    fs.writeFileSync(path.join(staging, 'world', 'lore.md'), '导入 lore', 'utf8');
    fs.writeFileSync(path.join(staging, 'style', 'memory.md'), '导入文风', 'utf8');
    fs.writeFileSync(path.join(novel, 'world', 'lore.md'), '原小说 lore', 'utf8');
    fs.writeFileSync(path.join(novel, 'style', 'memory.md'), '原小说文风', 'utf8');

    const created = await merge.createMergeSession(staging, targetNovel.id, novel);
    assert.ok(created.items.length >= 2);
    const [target, retained] = created.items;
    await merge.resolveConflict(created.sessionId, target.id, 'left', { userNote: '重置这一条的批注' });
    await merge.resolveConflict(created.sessionId, retained.id, 'right', { userNote: '必须保留的批注' });
    assert.equal((await merge.getMergeSummary(created.sessionId)).resolved, 2);

    await merge.resetItem(created.sessionId, target.id);
    const itemReset = await merge.getMergeSession(created.sessionId);
    const resetTarget = itemReset.items.find((item) => item.id === target.id);
    const untouched = itemReset.items.find((item) => item.id === retained.id);
    assert.deepEqual(
      { resolution: resetTarget.resolution, resolvedContent: resetTarget.resolvedContent, userNote: resetTarget.userNote, status: resetTarget.status },
      { resolution: null, resolvedContent: null, userNote: '', status: 'pending' },
    );
    assert.equal(untouched.status, 'resolved');
    assert.equal(untouched.resolution, 'right');
    assert.equal(untouched.userNote, '必须保留的批注');
    assert.deepEqual(await merge.getMergeSummary(created.sessionId), { total: created.items.length, resolved: 1, disputed: 0, pending: created.items.length - 1 });
    console.log('IMPORT-T10A passed: resetItem clears only its reviewed item and preserves the other durable decision.');

    const beforeInvalid = await merge.getMergeSession(created.sessionId);
    for (const itemId of [null, '', 0, {}, [], 'item-from-another-session']) {
      await assert.rejects(merge.resetItem(created.sessionId, itemId), { code: 'invalid_merge_item' });
      assert.deepEqual(await merge.getMergeSession(created.sessionId), beforeInvalid);
    }
    console.log('IMPORT-T10B passed: malformed and unknown item identities are rejected without clearing any decision.');

    await merge.resetAll(created.sessionId);
    const reset = await merge.getMergeSession(created.sessionId);
    assert.ok(reset.items.every((item) => item.resolution === null && item.resolvedContent === null && item.userNote === '' && item.status === 'pending'));
    assert.deepEqual(await merge.getMergeSummary(created.sessionId), { total: created.items.length, resolved: 0, disputed: 0, pending: created.items.length });
    assert.equal(fs.readFileSync(path.join(novel, 'world', 'lore.md'), 'utf8'), '原小说 lore');
    console.log('IMPORT-T10C passed: resetAll remains the legacy no-itemId operation and leaves the target novel unchanged before finalization.');
  } finally {
    if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT; else process.env.MANA_USER_DATA_ROOT = previousRoot;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (require.main === module) run().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { run };
