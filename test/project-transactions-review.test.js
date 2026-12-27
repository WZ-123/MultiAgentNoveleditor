'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const data = require('../src/main/store/novelData');
const plans = require('../src/main/import/resourcePlan');
const updates = require('../src/main/import/characterUpdates');
const reviews = require('../src/main/import/reviewStore');
const identity = require('../src/main/store/entityIdentity');
const web = require('../src/main/import/characterEnricher');
const { ensureNovelLayout } = require('../src/main/store/paths');
const rootPromise = fs.mkdtemp(path.join(os.tmpdir(), 'mana-transaction-review-'));
let passed = 0;
async function test(name, fn) { await fn(); console.log('PASS ' + name); passed++; }
async function resolveAll(root, reviewId, overrides = {}) {
  const review = await reviews.get(root, reviewId);
  await reviews.decide(root, reviewId, Object.fromEntries(review.fields.map((f) => [f.id, overrides[f.id] ?? 0])));
  return reviews.finish(root, reviewId, true);
}
(async () => {
  const root = await rootPromise; process.env.MANA_USER_DATA_ROOT = path.join(root, 'user-data');
  try {
    await test('a write returning from project B joins project A and rolls back only with A', async () => {
      const storage = require('../src/main/store/projectTransactions');
      const real = path.join(root, 'nested-real'), alias = path.join(root, 'nested-alias');
      const a = path.join(real, 'A'), b = path.join(real, 'B');
      const fileA = path.join(a, 'value'), fileB = path.join(b, 'value');
      await fs.mkdir(a, { recursive: true });
      await fs.symlink(real, alias, 'dir');
      await fs.writeFile(fileA, 'old');
      const decision = { id: 'independent-B', fingerprint: 'other' };
      await assert.rejects(storage.transaction(path.join(alias, 'A'), async () => {
        await storage.transaction(b, async () => {
          await storage.writeFile(fileB, 'other');
          await storage.writeFile(fileA, 'leaked');
          await storage.appendFile(path.join(alias, 'A', 'value'), ' via alias');
          assert.equal(await storage.read(fileA), 'leaked via alias');
          return 'committed-B';
        }, decision);
        throw new Error('abort A');
      }), /abort A/);
      assert.equal(await storage.read(fileA), 'old');
      assert.equal(await storage.read(fileB), 'other');
      assert.equal(await storage.transaction(b, () => assert.fail('B must not replay'), decision), 'committed-B');
    });
    await test('exclusive permits independent project decisions after a nested transaction closes', async () => {
      const storage = require('../src/main/store/projectTransactions');
      const a = path.join(root, 'exclusive-A'), b = path.join(root, 'exclusive-B');
      const value = path.join(a, 'value');
      await storage.exclusive(a, async () => {
        await storage.transaction(a, () => storage.writeFile(value, 'first'));
        await assert.rejects(storage.transaction(a, async () => {
          await storage.transaction(b, () => storage.writeFile(value, 'second'));
          throw new Error('abort second');
        }), /abort second/);
        assert.equal(await storage.read(value), 'first');
      });
    });
    await test('registered aliases take precedence, then the closest real root owns the write', async () => {
      const storage = require('../src/main/store/projectTransactions');
      const canonical = await fs.realpath(root);
      const parent = path.join(canonical, 'priority'), alias = path.join(root, 'priority-alias');
      const child = path.join(parent, 'child');
      await fs.mkdir(child, { recursive: true });
      await fs.symlink(parent, alias, 'dir');
      storage.registerRoot(path.join(alias, 'child'));
      // The real child is known, but the original path matches the parent registration.
      await assert.rejects(storage.transaction(parent, async () => {
        await storage.writeFile(path.join(child, 'value'), 'parent-owned');
        throw new Error('abort parent');
      }), /abort parent/);
      assert.equal(await storage.read(path.join(child, 'value')), null);

      const real = path.join(canonical, 'canonical-only'), secondAlias = path.join(root, 'canonical-alias');
      await fs.mkdir(path.join(real, 'child'), { recursive: true });
      await fs.symlink(real, secondAlias, 'dir');
      storage.registerRoot(secondAlias);
      storage.registerRoot(path.join(secondAlias, 'child'));
      await storage.writeFile(path.join(real, 'child', 'value'), 'child-owned');
      await fs.access(path.join(real, 'child', '.mana', 'transactions'));
      await assert.rejects(fs.access(path.join(real, '.mana')), { code: 'ENOENT' });
    });
    await test('unrelated registered projects do not increase path comparisons on each write', async () => {
      const storage = require('../src/main/store/projectTransactions');
      const dir = path.join(root, 'indexed-root'), file = path.join(dir, 'value');
      await storage.exclusive(dir, async () => {
        await fs.writeFile(file, 'same');
        async function comparisons() {
          const relative = path.relative;
          let count = 0;
          path.relative = (...args) => { count++; return relative(...args); };
          try {
            await storage.writeFile(file, 'same');
            await storage.appendFile(file, '');
            return count;
          } finally { path.relative = relative; }
        }
        await storage.writeFile(file, 'same'); // Register the canonical spelling of temporary-directory aliases.
        const baseline = await comparisons();
        for (let i = 0; i < 100; i++) storage.registerRoot(path.join(root, 'history-' + i));
        assert.equal(await comparisons(), baseline);
      });
    });
    await test('ordinary file locks release completed and rejected writes across projects', async () => {
      const { ResourceLockService } = require('../src/main/store/resourceLockService');
      const lockOwners = new Set();
      const acquire = ResourceLockService.prototype.withLocks;
      ResourceLockService.prototype.withLocks = function (refs, operation) {
        lockOwners.add(this);
        return acquire.call(this, refs, operation);
      };
      try {
        for (const name of ['first', 'second']) {
          const dir = path.join(root, 'file-locks', name);
          await Promise.all(['a', 'b'].map(id => data.appendTimelineEvent(dir, { id, title: id })));
          await assert.rejects(data.appendTimelineEvent(dir, { id: 'a' }), /already exists/);
          await data.appendTimelineEvent(dir, { id: 'c' });
          assert.deepEqual((await data.listTimeline(dir)).map(event => event.id).sort(), ['a', 'b', 'c']);
        }
        assert.ok(lockOwners.size > 0);
        for (const owner of lockOwners) assert.equal(owner.tails.size, 0);
      } finally {
        ResourceLockService.prototype.withLocks = acquire;
      }
    });
    await test('legacy identity migration and CAS use one logical character and preserve memory', async () => {
      const dir = path.join(root, 'legacy'); ensureNovelLayout(dir);
      await fs.writeFile(path.join(dir, 'characters/a:b.json'), JSON.stringify({ id: 'a:b', name: '旧角色', background: '旧值' }));
      await fs.writeFile(path.join(dir, 'characters/a:b.memory.json'), 'kept');
      const initial = await data.readCharacter(dir, 'a:b');
      await data.writeCharacter(dir, { ...initial, background: '新值' }, { expectedCharacter: initial });
      assert.equal((await data.listCharacters(dir)).length, 1);
      assert.equal((await data.readCharacter(dir, 'a:b')).background, '新值');
      await assert.rejects(fs.access(path.join(dir, 'characters/a:b.json')));
      assert.equal(await fs.readFile(path.join(dir, 'characters/a:b.memory.json'), 'utf8'), 'kept');
      const current = await data.listCharacters(dir);
      const prepared = await updates.saveEnrichment(dir, current, [{ ...current[0], background: '待核对候选', _enrichmentStatus: 'success' }]);
      assert.equal(prepared.written, 0); assert.equal((await data.readCharacter(dir, 'a:b')).background, '新值');
      await resolveAll(dir, prepared.reviewId);
      assert.equal((await data.readCharacter(dir, 'a:b')).background, '待核对候选');
      assert.equal((await data.readCharacter(dir, 'a:b'))._proposedFacts, undefined);
      assert.equal((await data.listCharacters(dir)).length, 1);
      // Identity rejection also rejects a legacy migration as a unit.
      const other = path.join(root, 'reject-legacy'); ensureNovelLayout(other);
      await fs.writeFile(path.join(other, 'characters/a:b.json'), JSON.stringify(initial));
      const rejected = await updates.saveEnrichment(other, [initial], [{ ...initial, background: '禁止保存', _enrichmentStatus: 'success' }]);
      await resolveAll(other, rejected.reviewId, { 'a:b:identity': 'reject' });
      assert.equal((await data.readCharacter(other, 'a:b')).background, '旧值');
      assert.equal((await data.listCharacters(other)).length, 1);
      const wrongFile = path.join(other, 'characters', identity.entityFileName('claimed'));
      await fs.writeFile(wrongFile, JSON.stringify({ id: 'another', name: 'another' }));
      await assert.rejects(data.writeCharacter(other, { id: 'claimed', name: 'claimed' }), { code: 'resource_name_conflict' });
      assert.equal(JSON.parse(await fs.readFile(wrongFile, 'utf8')).id, 'another');
      const legacyEnrich = path.join(root, 'legacy-enrichment-approve'); ensureNovelLayout(legacyEnrich);
      await fs.writeFile(path.join(legacyEnrich, 'characters/a:b.json'), JSON.stringify(initial));
      const preparedLegacy = await updates.saveEnrichment(legacyEnrich, [initial], [{ ...initial, background: '旧路径审阅后提交', _enrichmentStatus: 'success' }]);
      await resolveAll(legacyEnrich, preparedLegacy.reviewId);
      assert.equal((await data.readCharacter(legacyEnrich, 'a:b')).background, '旧路径审阅后提交');
      assert.equal((await data.listCharacters(legacyEnrich)).length, 1);
      await assert.rejects(fs.access(path.join(legacyEnrich, 'characters/a:b.json')));
    });
    await test('copied transaction histories reject old identities without blocking fresh edits', async () => {
      const transactions = require('../src/main/store/projectTransactions');
      const source = path.join(root, 'history-source');
      const copy = path.join(root, 'history-copy');
      const committedId = 'reviewed-history';
      const rolledBackId = 'rolled-back-history';
      const rolledBackFingerprint = 'rolled-back-fingerprint';
      const document = path.join(source, 'document.txt');
      ensureNovelLayout(source);
      await fs.writeFile(document, 'before');
      const originalPlan = {
        id: committedId,
        changes: [{
          relative: 'document.txt',
          before: 'before',
          beforeHash: transactions.hash('before'),
          after: 'reviewed'
        }]
      };
      const originalReceipt = await transactions.commitPlan(source, originalPlan);
      await assert.rejects(transactions.transaction(source, async () => {
        await transactions.writeFile(path.join(source, 'rolled-back.txt'), 'discard');
        throw new Error('intentional rollback');
      }, { id: rolledBackId, fingerprint: rolledBackFingerprint }), /intentional rollback/);
      const journalFile = (directory, id) => path.join(directory, '.mana', 'transactions', transactions.hash(id) + '.json');
      const journalBytes = (directory) => Promise.all([committedId, rolledBackId].map((id) => fs.readFile(journalFile(directory, id))));
      const originals = await journalBytes(source);
      const committedFingerprint = JSON.parse(originals[0]).fingerprint;
      await fs.cp(source, copy, { recursive: true });
      await transactions.transaction(copy, async () => {
        await transactions.writeFile(path.join(copy, 'fresh.txt'), 'copy fresh');
      }, { id: 'copy-fresh' });
      assert.equal(await fs.readFile(path.join(copy, 'fresh.txt'), 'utf8'), 'copy fresh');
      assert.equal(await fs.readFile(document, 'utf8'), 'reviewed');
      assert.deepEqual(await journalBytes(copy), originals);
      assert.deepEqual(await journalBytes(source), originals);
      assert.deepEqual(await transactions.commitPlan(source, originalPlan), originalReceipt);
      await fs.writeFile(document, 'source changed');
      assert.deepEqual(await transactions.commitPlan(source, originalPlan), originalReceipt);
      await assert.rejects(transactions.commitPlan(source, {
        ...originalPlan,
        changes: [{ ...originalPlan.changes[0], after: 'different' }]
      }), /transaction id reused with different content/);
      assert.equal(await fs.readFile(document, 'utf8'), 'source changed');
      assert.deepEqual(await journalBytes(source), originals);
      const copyDocument = path.join(copy, 'document.txt');
      let calls = 0;
      const retryCommitted = () => transactions.transaction(copy, async () => {
        calls += 1;
        await transactions.writeFile(copyDocument, 'must not run');
      }, { id: committedId, fingerprint: committedFingerprint });
      await assert.rejects(retryCommitted(), /transaction identity mismatch/);
      assert.equal(calls, 0);
      await assert.rejects(transactions.committedReceipt(copy, originalPlan), (error) => {
        assert.equal(error.code, 'recovery_required');
        return true;
      });
      await assert.rejects(transactions.transaction(copy, async () => {
        calls += 1;
        await transactions.writeFile(copyDocument, 'must not run either');
      }, { id: rolledBackId, fingerprint: rolledBackFingerprint }), /transaction identity mismatch/);
      assert.equal(calls, 0);
      assert.equal(await fs.readFile(copyDocument, 'utf8'), 'reviewed');
      assert.deepEqual(await journalBytes(copy), originals);
      assert.deepEqual(await journalBytes(source), originals);
      const committedCopyJournal = journalFile(copy, committedId);
      const windowsJournal = JSON.parse(await fs.readFile(committedCopyJournal, 'utf8'));
      windowsJournal.root = 'C:\\history\\novel';
      await fs.writeFile(committedCopyJournal, JSON.stringify(windowsJournal, null, 2) + '\n');
      const windowsBytes = await fs.readFile(committedCopyJournal);
      await assert.rejects(retryCommitted(), /transaction identity mismatch/);
      await transactions.transaction(copy, async () => {
        await transactions.writeFile(path.join(copy, 'windows-fresh.txt'), 'written');
      }, { id: 'windows-fresh' });
      assert.equal(await fs.readFile(path.join(copy, 'windows-fresh.txt'), 'utf8'), 'written');
      assert.deepEqual(await fs.readFile(committedCopyJournal), windowsBytes);
      assert.equal(await fs.readFile(document, 'utf8'), 'source changed');
      assert.equal(await fs.readFile(copyDocument, 'utf8'), 'reviewed');
      assert.deepEqual(await journalBytes(source), originals);
      assert.deepEqual(await journalBytes(copy), [windowsBytes, originals[1]]);
    });

    await test('reviewed files reject cross-project hard links even when the bytes match; committed plans replay unchanged', async () => {
      const storage = require('../src/main/store/projectTransactions');
      const dir = path.join(root, 'review-owner'), other = path.join(root, 'review-other');
      ensureNovelLayout(dir); ensureNovelLayout(other);
      const relative = 'chapters/chapter-001.md';
      const file = path.join(dir, relative), foreign = path.join(other, relative);
      await fs.writeFile(file, 'old'); await fs.writeFile(foreign, 'old');
      const plan = { id: 'review-owner', changes: [{ ...await plans.snapshot(dir, relative), after: 'new' }] };
      await fs.unlink(file); await fs.link(foreign, file);
      await assert.rejects(plans.snapshot(dir, relative), { code: 'invalid_resource_name' });
      await assert.rejects(storage.commitPlan(dir, plan), { code: 'invalid_resource_name' });
      assert.equal(await storage.committedReceipt(dir, plan), null);
      assert.equal((await fs.stat(file)).nlink, 2);
      await fs.unlink(file); await fs.writeFile(file, 'old');
      const receipt = await storage.commitPlan(dir, plan);
      await fs.unlink(file); await fs.link(foreign, file);
      assert.deepEqual(await storage.commitPlan(dir, plan), receipt);
      assert.deepEqual(await storage.committedReceipt(dir, plan), receipt);
      assert.equal((await fs.stat(file)).nlink, 2);
      assert.equal(await fs.readFile(foreign, 'utf8'), 'old');
    });
    await test('one reviewed target cannot acquire two receipts through different path spellings', async () => {
      const storage = require('../src/main/store/projectTransactions');
      const dir = path.join(await fs.realpath(root), 'review-alias'); ensureNovelLayout(dir);
      const relative = 'chapters/chapter-001.md', file = path.join(dir, relative);
      await fs.writeFile(file, 'old');
      const baseline = await plans.snapshot(dir, relative);
      const aliases = [relative, file, 'chapters/./chapter-001.md', 'chapters/../' + relative];
      if (await storage.read(path.join(dir, relative.toUpperCase())) === 'old') aliases.push(relative.toUpperCase());
      if (path.sep === '\\') aliases.push(path.normalize(relative));
      for (const alias of aliases) {
        const plan = { id: 'review-alias-' + alias, changes: [
          { ...baseline, after: 'first' }, { ...baseline, relative: alias, after: 'second' },
        ] };
        await assert.rejects(storage.commitPlan(dir, plan), /duplicate plan resource/);
        assert.equal(await storage.read(file), 'old');
        assert.equal(await storage.committedReceipt(dir, plan), null);
      }
      const absent = ['future.md', 'FUTURE.md'].map(relative => ({ relative, before: null, beforeHash: 'missing', after: relative }));
      await assert.rejects(storage.commitPlan(dir, { id: 'missing-alias', changes: absent }), /duplicate plan resource/);
      assert.equal(await storage.read(path.join(dir, 'future.md')), null);
    });
    await test('a second reviewed target replaced during a nested commit leaves no earlier write behind', async () => {
      const storage = require('../src/main/store/projectTransactions');
      for (const linked of [true, false]) {
        const dir = path.join(await fs.realpath(root), 'late-change-' + linked); ensureNovelLayout(dir);
        const one = path.join(dir, 'one'), two = path.join(dir, 'two'), foreign = path.join(root, 'late-foreign');
        await fs.writeFile(one, 'one'); await fs.writeFile(two, 'two'); await fs.writeFile(foreign, 'two');
        const plan = { id: 'late-change', changes: [
          { ...await plans.snapshot(dir, 'one'), after: 'first' },
          { ...await plans.snapshot(dir, 'two'), after: 'second' },
        ] };
        const rename = fs.rename;
        let injected = false;
        fs.rename = async (from, to) => {
          await rename(from, to);
          if (to !== one || injected) return;
          injected = true;
          if (linked) { await fs.unlink(two); await fs.link(foreign, two); }
          else await fs.writeFile(two, 'outside');
        };
        try {
          await assert.rejects(storage.transaction(dir, () => storage.commitPlan(dir, plan)),
            { code: linked ? 'invalid_resource_name' : 'stale_import_review' });
        } finally { fs.rename = rename; }
        assert.ok(injected);
        assert.equal(await storage.read(one), 'one');
        assert.equal(await storage.read(two), linked ? 'two' : 'outside');
        assert.equal(await storage.read(foreign), 'two');
      }
    });
    await test('reviewed UTF-8 plans compare exact bytes and preserve replacement characters and BOMs', async () => {
      const dir = path.join(root, 'exact-before-bytes'); ensureNovelLayout(dir);
      const file = path.join(dir, 'replacement.txt');
      const bomFile = path.join(dir, 'bom.txt');
      const neighborFile = path.join(dir, 'neighbor.bin');
      const reviewedBytes = Buffer.from('审阅\uFFFD', 'utf8');
      const neighborBytes = Buffer.from([0x00, 0xff, 0xef, 0xbf, 0xbd]);
      await fs.writeFile(file, reviewedBytes);
      await fs.writeFile(neighborFile, neighborBytes);
      const incident = { id: 'exact-before-incident', changes: [{ ...await plans.snapshot(dir, 'replacement.txt'), after: '不应写入' }] };
      await fs.writeFile(file, Buffer.from([0xff]));
      await assert.rejects(plans.commitPlan(dir, incident, async () => {}), (error) => error.code === 'stale_import_review');
      assert.deepEqual(await fs.readFile(file), Buffer.from([0xff]));
      assert.deepEqual(await fs.readFile(neighborFile), neighborBytes);
      await assert.rejects(plans.snapshot(dir, 'replacement.txt'), (error) => {
        assert.equal(error.code, 'invalid_utf8_resource');
        assert.equal(error.relative, 'replacement.txt');
        assert.match(error.message, /UTF-8/);
        assert.match(error.message, /replacement\.txt/);
        return true;
      });

      await fs.writeFile(file, reviewedBytes);
      await fs.writeFile(bomFile, Buffer.from('\uFEFF原文', 'utf8'));
      const replacement = await plans.snapshot(dir, 'replacement.txt');
      const bom = await plans.snapshot(dir, 'bom.txt');
      assert.equal(replacement.before, '审阅\uFFFD');
      assert.equal(bom.before, '\uFEFF原文');
      const valid = { id: 'exact-before-valid', changes: [{ ...replacement, after: '提交\uFFFD' }, { ...bom, after: '\uFEFF提交' }] };
      const receipt = await plans.commitPlan(dir, valid, async () => {});
      assert.equal(receipt.written, 2);
      assert.deepEqual(await fs.readFile(file), Buffer.from('提交\uFFFD', 'utf8'));
      assert.deepEqual(await fs.readFile(bomFile), Buffer.from('\uFEFF提交', 'utf8'));
      assert.deepEqual(await fs.readFile(neighborFile), neighborBytes);
    });
    await test('ordinary save queues behind batch commit and the later user edit wins', async () => {
      const dir = path.join(root, 'race'); ensureNovelLayout(dir);
      await data.writeCharacter(dir, { id: 'alice', name: '甲', personality: '旧值' });
      const plan = { id: 'race', changes: [{ ...await plans.snapshot(dir, 'characters/alice.json'), after: JSON.stringify({ id: 'alice', name: '甲', personality: '导入值' }) }] };
      let entered, unblock;
      const ready = new Promise((r) => { entered = r; }); const pause = new Promise((r) => { unblock = r; });
      const originalOpen = fs.open; let once = true;
      fs.open = async (file, ...args) => {
        if (once && String(file).includes('/characters/.alice.json.tmp-')) { once = false; entered(); await pause; }
        return originalOpen(file, ...args);
      };
      let userFinished = false;
      const user = (async () => { await ready; await data.writeCharacter(dir, { id: 'alice', name: '甲', personality: '用户新编辑' }); userFinished = true; })();
      try {
        const committing = plans.commitPlan(dir, plan, async () => {});
        await ready; await new Promise((r) => setTimeout(r, 30)); assert.equal(userFinished, false);
        unblock(); await committing; await user;
        assert.equal((await data.readCharacter(dir, 'alice')).personality, '用户新编辑');
        await plans.commitPlan(dir, plan, async () => {});
        assert.equal((await data.readCharacter(dir, 'alice')).personality, '用户新编辑', 'receipt retry must never replay the old write');
      } finally { unblock(); fs.open = originalOpen; }
    });
    await test('rollback owns attempted writes only, even when an untouched file equals proposed bytes', async () => {
      const dir = path.join(root, 'rollback'); ensureNovelLayout(dir);
      await fs.writeFile(path.join(dir, 'a.txt'), 'old-a'); await fs.writeFile(path.join(dir, 'b.txt'), 'old-b');
      const plan = { id: 'failed-first', changes: [{ ...await plans.snapshot(dir, 'a.txt'), after: 'new-a' }, { ...await plans.snapshot(dir, 'b.txt'), after: 'new-b' }] };
      const originalOpen = fs.open; let once = true;
      fs.open = async (file, ...args) => {
        if (once && String(file).includes('/.a.txt.tmp-')) { once = false; await fs.writeFile(path.join(dir, 'b.txt'), 'new-b'); throw new Error('injected first-file failure'); }
        return originalOpen(file, ...args);
      };
      try { await assert.rejects(plans.commitPlan(dir, plan, async () => {}), /first-file failure/); } finally { fs.open = originalOpen; }
      assert.equal(await fs.readFile(path.join(dir, 'a.txt'), 'utf8'), 'old-a');
      assert.equal(await fs.readFile(path.join(dir, 'b.txt'), 'utf8'), 'new-b');
    });
    await test('quote contradiction and related-page mention cannot become accepted facts', async () => {
      const page = '目标角色来自目标作品。她一直保持蓝色短发，从未担任国王。';
      const candidate=require('./fixtures/native-web-candidate').candidate({name:'目标角色'},{appearance:{value:'她留着红色长发。',quotes:['她一直保持蓝色短发']},background:{value:'她是世袭国王。',quotes:['从未担任国王']}},page);
      assert.equal(candidate.appearance,undefined);assert.equal(candidate.background,undefined);
      assert.ok(Object.values(candidate._proposedFacts).every(proposals=>proposals[0].supportStatus==='unverified'));
      const reviewer=require('../src/main/import/nativeEvidenceReview').createEvidenceReview({name:'目标角色'});
      assert.ok(await reviewer.inspect({text:JSON.stringify({sources:[],sourceFacts:[{value:'她是世袭国王。',evidence:[{sourceId:'missing',quote:'从未担任国王'}]}]}),webEvidence:{blocks:[]}},0),'raw quotation presence is never a completed semantic review');
    });
    await test('review reads, decisions and completion reject a mismatched identity, state or damaged ledger', async () => {
      const dir = path.join(root, 'review-id'); ensureNovelLayout(dir);
      const relative = 'world/lore.md', lore = path.join(dir, relative);
      await fs.writeFile(lore, '作者原稿');
      const input = () => ({ kind: 'analysis', fields: [], plan: { changes: [] } });
      const change = { ...await plans.snapshot(dir, relative), after: '未授权覆盖' };
      const record = await reviews.create(dir, { ...input(), plan: { changes: [change] } });
      const file = path.join(dir, '.mana/reviews', record.id + '.json');
      const original = await fs.readFile(file);
      async function blocked() {
        const before = await fs.readFile(file);
        await assert.rejects(reviews.get(dir, record.id));
        await assert.rejects(reviews.list(dir));
        await assert.rejects(reviews.decide(dir, record.id, {}));
        await assert.rejects(reviews.finish(dir, record.id, true));
        assert.deepEqual(await fs.readFile(file), before);
        assert.equal(await fs.readFile(lore, 'utf8'), '作者原稿');
      }
      for (const patch of [
        { id: 'review-deadbeef' }, { plan: { ...record.plan, id: 'review-deadbeef' } }, { root },
        { state: 'commited' }, { state: 'committed' }, { state: 'superseded' },
      ]) {
        await fs.writeFile(file, JSON.stringify({ ...record, ...patch }));
        await blocked();
      }
      await fs.writeFile(file, Buffer.concat([Buffer.from('{"extra":"'), Buffer.from([255]), Buffer.from('",'), original.subarray(1)]));
      await blocked();
      await fs.writeFile(file, original);
      const foreign = path.join(root, 'other-ledger.json');
      await fs.link(file, foreign);
      await blocked();
      await assert.rejects(reviews.create(dir, input()));
      assert.deepEqual(await fs.readdir(path.dirname(file)), [path.basename(file)]);
      await fs.unlink(file);
      await fs.symlink(foreign, file);
      await blocked();
      assert.deepEqual(await fs.readFile(foreign), original);
    });
    await test('an analysis cannot finish through an invalid summary or skip its missing named review', async () => {
      const dir = path.join(root, 'review-summary'); ensureNovelLayout(dir);
      const relative = 'world/lore.md', lore = path.join(dir, relative);
      const summary = path.join(dir, '.mana/analysis-summary.json');
      const record = await reviews.create(dir, { kind: 'analysis', fields: [], plan: { changes: [
        { ...await plans.snapshot(dir, relative), after: '候选' },
      ] } });
      const file = path.join(dir, '.mana/reviews', record.id + '.json');
      const original = await fs.readFile(file);
      async function blocked() {
        const raw = await fs.readFile(summary);
        for (const approved of [true, false]) await assert.rejects(reviews.finish(dir, record.id, approved));
        assert.deepEqual(await fs.readFile(summary), raw);
        assert.deepEqual(await fs.readFile(file), original);
        await assert.rejects(fs.access(lore), { code: 'ENOENT' });
      }
      for (const raw of ['null', '[]', '{broken', '{"reviewId":"review-deadbeef"}', Buffer.from([255])]) {
        await fs.writeFile(summary, raw);
        await blocked();
      }
      await fs.writeFile(summary, JSON.stringify({ reviewId: record.id, reviewState: 'review' }));
      const other = path.join(root, 'foreign-summary');
      await fs.link(summary, other);
      await blocked();
      await fs.unlink(other);
      await fs.unlink(file);
      await assert.rejects(reviews.list(dir));
      await assert.rejects(reviews.get(dir, record.id));
      await fs.writeFile(file, original);
      assert.equal((await reviews.finish(dir, record.id, true)).state, 'committed');
      assert.deepEqual(await reviews.list(dir), []);
    });
    await test('review aliases share one owner, superseded and promoted histories stay closed', async () => {
      const dir = path.join(root, 'review-real'), alias = path.join(root, 'review-alias-dir');
      ensureNovelLayout(dir); await fs.symlink(dir, alias, 'dir');
      const input = () => ({ kind: 'analysis', fields: [], plan: { changes: [] } });
      const old = await reviews.create(alias, input());
      const next = await reviews.create(dir, input());
      assert.equal((await reviews.get(dir, old.id)).state, 'superseded');
      assert.deepEqual((await reviews.list(alias)).map(r => r.id), [next.id]);
      const saved = await reviews.finish(alias, next.id, true);
      assert.equal(saved.receipt.planId, next.id);
      const target = path.join(root, 'review-promoted'); ensureNovelLayout(target);
      const file = path.join(target, '.mana/reviews', next.id + '.json');
      await fs.mkdir(path.dirname(file), { recursive: true });
      const raw = JSON.stringify({ ...saved, schemaVersion: 1, root: target, sourceRoot: saved.root });
      await fs.writeFile(file, raw);
      assert.equal((await reviews.get(target, next.id)).sourceRoot, saved.root);
      assert.equal((await reviews.finish(target, next.id, true)).state, 'committed');
      assert.equal(await fs.readFile(file, 'utf8'), raw);
      await fs.writeFile(file, JSON.stringify({ ...saved, root: target, receipt: { ...saved.receipt, planId: old.id } }));
      await assert.rejects(reviews.get(target, next.id));
    });
    await test('analysis decisions cannot delete or replace chapter, author hints or other source baselines', async () => {
      const dir = path.join(root, 'analysis-sources'); ensureNovelLayout(dir);
      await fs.mkdir(path.join(dir, 'sources'), { recursive: true });
      const changes = [];
      for (const relative of ['chapters/chapter-001.md', 'sources/analysis-hints.md', 'sources/reference.json', 'world/lore.md']) {
        const text = relative.endsWith('.json') ? '{"name":"原始引用"}' : '作者原文';
        await fs.writeFile(path.join(dir, relative), text);
        changes.push({ ...await plans.snapshot(dir, relative), after: text });
      }
      const input = { kind: 'analysis', fields: [], plan: { changes } };
      const review = await reviews.create(dir, input);
      const file = path.join(dir, '.mana/reviews', review.id + '.json');
      const original = await fs.readFile(file, 'utf8');
      async function blocked(record) {
        const serialized = JSON.stringify(record);
        await fs.writeFile(file, serialized);
        await assert.rejects(reviews.finish(dir, review.id, true), { code: 'stale_import_review' });
        assert.equal(await fs.readFile(file, 'utf8'), serialized);
        for (const change of changes) assert.equal(await fs.readFile(path.join(dir, change.relative), 'utf8'), change.before);
      }
      for (const [i, change] of changes.entries()) {
        const record = JSON.parse(original);
        for (const after of (change.relative === 'world/lore.md' ? [null] : [null, '{"name":"错误覆盖"}'])) {
          record.plan.changes[i].after = after;
          await blocked(record);
          await assert.rejects(reviews.create(dir, { ...input, plan: record.plan }), { code: 'stale_import_review' });
        }
      }
      const edited = JSON.parse(original);
      edited.fields = [{ id: 'name', relative: 'sources/reference.json', keys: ['name'], candidates: [{ value: '越权修改' }] }];
      edited.decisions.name = 0;
      await blocked(edited);
      await fs.writeFile(file, original);
      assert.equal((await reviews.finish(dir, review.id, true)).receipt.written, 0);
    });
    await test('analysis output cards must match their registered file identities', async () => {
      const dir = path.join(root, 'analysis-ids'); ensureNovelLayout(dir);
      const changes = [];
      for (const [type, fileName] of [['characters', identity.characterFileName], ['factions', identity.entityFileName]]) {
        const id = '测试:实体';
        const change = { ...await plans.snapshot(dir, type + '/' + fileName(id)), after: JSON.stringify({ id, name: '甲' }) };
        changes.push(change);
        await assert.rejects(reviews.create(dir, { kind: 'analysis', fields: [], plan: { changes: [{ ...change, after: '{"id":"another"}' }] } }), { code: 'stale_import_review' });
      }
      const review = await reviews.create(dir, { kind: 'analysis', fields: [], plan: { changes } });
      assert.equal((await reviews.finish(dir, review.id, true)).receipt.written, 2);
    });
    await test('persisted decisions survive a fresh process; unresolved and stale reviews cannot commit', async () => {
      const dir = path.join(root, 'review'); ensureNovelLayout(dir);
      const relative = 'characters/a.json';
      await data.writeCharacter(dir, { id: 'a', name: '甲', age: '18' });
      const review = await reviews.create(dir, { kind: 'analysis', fields: [{ id: 'age', relative, keys: ['age'], candidates: [{ value: '20', sources: [{ quote: '甲二十岁', chunkIndex: 1 }] }, { value: '200' }] }], plan: { changes: [{ ...await plans.snapshot(dir, relative), after: JSON.stringify({ id: 'a', name: '甲', age: null }) }] } });
      await assert.rejects(reviews.finish(dir, review.id, true), { code: 'unresolved_facts' });
      await reviews.decide(dir, review.id, { age: 0 });
      const child = spawn(process.execPath, ['-e', 'const r=require(process.argv[1]);r.get(process.argv[2],process.argv[3]).then(x=>{if(x.decisions.age!==0)process.exit(2);console.log("restored")})', path.resolve('src/main/import/reviewStore.js'), dir, review.id], { stdio: ['ignore', 'pipe', 'pipe'] });
      let output = ''; child.stdout.on('data', (b) => { output += b; });
      assert.equal(await new Promise((resolve) => child.on('exit', resolve)), 0); assert.match(output, /restored/);
      await data.writeCharacter(dir, { id: 'a', name: '甲', age: '21' });
      await assert.rejects(reviews.finish(dir, review.id, true), { code: 'stale_import_review' });
      assert.equal((await data.readCharacter(dir, 'a')).age, '21');
    });
    const makeInvalidJournalSource = async (transactions, name) => {
      const directory = path.join(root, name); ensureNovelLayout(directory);
      const document = path.join(directory, 'document.txt');
      const options = { id: name + '-id', fingerprint: name + '-fingerprint' };
      await fs.writeFile(document, 'before');
      await transactions.transaction(directory, () => transactions.writeFile(document, 'after'), options);
      const journalFile = path.join(directory, '.mana', 'transactions', transactions.hash(options.id) + '.json');
      return { directory, document, options, journalFile };
    };

    await test('recovery rejects damaged intents and linked files without touching any bytes', async () => {
      const storage = require('../src/main/store/projectTransactions');
      const { directory, document, journalFile } = await makeInvalidJournalSource(storage, 'invalid-intents');
      const original = JSON.parse(await fs.readFile(journalFile));
      original.state = 'writing';
      const mutations = [
        tx => { tx.state = 'commited'; },
        tx => { tx.entries[0].state = 'unknown'; },
        tx => { tx.entries[0].state = 'restored'; },
        tx => { tx.entries[0].encoding = 'hex'; },
        tx => { tx.entries[0].before = '@' + tx.entries[0].before.slice(1); },
        tx => { tx.entries[0].after += ' '; },
        tx => { tx.entries[0].before = {}; },
        tx => { delete tx.entries[0].after; },
        tx => { tx.entries[0].relative = path.resolve(tx.root, 'document.txt'); },
        tx => { tx.entries[0].relative = 'C:\\foreign\\document.txt'; },
        tx => { tx.entries[0].relative = './document.txt'; },
        tx => { tx.entries[0].relative = '../outside.txt'; },
        tx => { tx.entries[0].relative = path.relative(directory, journalFile); },
      ];
      async function blocked() {
        const bytes = await fs.readFile(journalFile);
        await assert.rejects(storage.exclusive(directory, () => assert.fail('must not enter')), { code: 'recovery_required' });
        assert.deepEqual(await fs.readFile(journalFile), bytes);
        assert.equal(await storage.read(document), 'after');
      }
      for (const mutate of mutations) {
        const tx = structuredClone(original);
        mutate(tx);
        await fs.writeFile(journalFile, JSON.stringify(tx));
        await blocked();
      }
      await fs.writeFile(journalFile, JSON.stringify(original));
      for (const file of [journalFile, document]) {
        const other = path.join(root, 'linked-' + path.basename(file));
        await fs.link(file, other);
        await blocked();
        assert.equal((await fs.stat(file)).nlink, 2);
        await fs.unlink(other);
      }
    });
    await test('a conflict in the earliest entry or a later journal stops the whole recovery before writes', async () => {
      const storage = require('../src/main/store/projectTransactions');
      const dir = path.join(root, 'preflight'); ensureNovelLayout(dir);
      const a = path.join(dir, 'a'), b = path.join(dir, 'b');
      await storage.transaction(dir, async () => {
        await storage.writeFile(a, 'first');
        await storage.writeFile(b, 'second');
      }, { id: 'preflight' });
      const journal = path.join(dir, '.mana', 'transactions', storage.hash('preflight') + '.json');
      const tx = JSON.parse(await fs.readFile(journal)); tx.state = 'writing';
      const raw = JSON.stringify(tx);
      await fs.writeFile(journal, raw);
      await fs.writeFile(a, 'author edit');
      await assert.rejects(storage.recover(tx.root), { code: 'recovery_required' });
      assert.equal(await storage.read(a), 'author edit');
      assert.equal(await storage.read(b), 'second');
      assert.equal(await storage.read(journal), raw);
      await fs.writeFile(a, 'first');
      const later = path.join(path.dirname(journal), 'z.json');
      await fs.writeFile(later, Buffer.from([0xff]));
      await assert.rejects(storage.recover(tx.root), { code: 'recovery_required' });
      assert.equal(await storage.read(journal), raw);
      assert.equal(await storage.read(b), 'second');
    });
    await test('legacy text, repeated writes, binary deletion and interrupted undo recover idempotently', async () => {
      const storage = require('../src/main/store/projectTransactions');
      const parent = path.join(root, 'undo-alias');
      await fs.symlink(await fs.realpath(root), parent, 'dir');
      const dir = path.join(parent, 'repeat-recovery'); ensureNovelLayout(dir);
      const a = path.join(dir, 'a'), b = path.join(dir, 'b');
      const binary = Buffer.from([0, 255, 128]);
      await fs.writeFile(a, '原稿'); await fs.writeFile(b, binary);
      await storage.transaction(dir, async () => {
        await storage.writeFile(a, '中稿');
        await storage.writeFile(a, '新稿');
        await storage.writeFile(b, null);
      }, { id: 'repeat' });
      const journal = path.join(dir, '.mana', 'transactions', storage.hash('repeat') + '.json');
      const tx = JSON.parse(await fs.readFile(journal)); tx.state = 'writing';
      tx.entries[0] = { relative: 'a', before: '原稿', after: '中稿', state: 'applied' };
      tx.entries[2].state = 'intent';
      const broken = structuredClone(tx);
      broken.entries[0].after = '别的版本';
      await fs.writeFile(journal, JSON.stringify(broken));
      await assert.rejects(storage.recover(dir), { code: 'recovery_required' });
      assert.equal(await storage.read(a), '新稿');
      assert.equal(await storage.read(b), null);
      const canonicalA = await fs.realpath(a);
      for (const deleted of [false, true]) {
        if (!deleted) await fs.writeFile(b, binary);
        else await fs.unlink(b);
        await fs.writeFile(a, '新稿'); await fs.writeFile(journal, JSON.stringify(tx));
        const rename = fs.rename;
        fs.rename = async (from, to) => {
          await rename(from, to);
          if (to === canonicalA) throw new Error('undo interrupted after rename');
        };
        try { await assert.rejects(storage.recover(dir), /undo interrupted/); }
        finally { fs.rename = rename; }
        assert.equal(await storage.read(a), '中稿');
        assert.deepEqual(await fs.readFile(b), binary);
        await storage.recover(dir);
        assert.equal(await storage.read(a), '原稿');
        const closed = await storage.read(journal);
        assert.equal(JSON.parse(closed).state, 'rolled_back');
        await storage.recover(dir);
        assert.equal(await storage.read(journal), closed);
      }
    });
    await test('prepared and writing journals reject a fresh identity without recovering either root', async () => {
      const transactions = require('../src/main/store/projectTransactions');
      const source = await makeInvalidJournalSource(transactions, 'invalid-state-source');
      const sourceJournal = await fs.readFile(source.journalFile);
      for (const state of ['prepared', 'writing']) {
        const directory = path.join(root, 'invalid-' + state);
        await fs.cp(source.directory, directory, { recursive: true });
        const document = path.join(directory, 'document.txt');
        const journalFile = path.join(directory, '.mana', 'transactions', transactions.hash(source.options.id) + '.json');
        const journal = JSON.parse(await fs.readFile(journalFile, 'utf8'));
        journal.state = state;
        journal.entries[0].state = state === 'prepared' ? 'intent' : 'applied';
        await fs.writeFile(journalFile, JSON.stringify(journal));
        const journalBytes = await fs.readFile(journalFile);
        let called = false;
        await assert.rejects(transactions.transaction(directory, async () => {
          called = true;
          await transactions.writeFile(document, 'unexpected');
        }, { id: 'fresh-' + state, fingerprint: 'fresh-' + state }), /transaction identity mismatch/);
        assert.equal(called, false);
        assert.deepEqual(await fs.readFile(journalFile), journalBytes);
        assert.equal(await fs.readFile(document, 'utf8'), 'after');
        assert.equal(await fs.readFile(source.document, 'utf8'), 'after');
        assert.deepEqual(await fs.readFile(source.journalFile), sourceJournal);
      }
    });

    await test('committed journal with a malformed stored id rejects the same-id transaction unchanged', async () => {
      const transactions = require('../src/main/store/projectTransactions');
      const source = await makeInvalidJournalSource(transactions, 'malformed-id-source');
      const directory = path.join(root, 'malformed-id-copy');
      await fs.cp(source.directory, directory, { recursive: true });
      const document = path.join(directory, 'document.txt');
      const journalFile = path.join(directory, '.mana', 'transactions', transactions.hash(source.options.id) + '.json');
      const journal = JSON.parse(await fs.readFile(journalFile, 'utf8'));
      journal.root = await fs.realpath(directory);
      journal.id = 'matches-neither-filename-nor-caller';
      journal.state = 'committed';
      await fs.writeFile(journalFile, JSON.stringify(journal));
      const journalBytes = await fs.readFile(journalFile);
      let called = false;
      await assert.rejects(transactions.transaction(directory, async () => {
        called = true;
        await transactions.writeFile(document, 'unexpected');
      }, source.options), /transaction identity mismatch/);
      assert.equal(called, false);
      assert.deepEqual(await fs.readFile(journalFile), journalBytes);
      assert.equal(await fs.readFile(document, 'utf8'), 'after');
    });

    await test('real process death after rename recovers before any ordinary save and exact-plan retry is idempotent', async () => {
      const dir = path.join(root, 'crash'); ensureNovelLayout(dir);
      await fs.writeFile(path.join(dir, 'a.txt'), 'old-a'); await fs.writeFile(path.join(dir, 'b.txt'), 'old-b');
      const plan = { id: 'crash-plan', changes: [{ ...await plans.snapshot(dir, 'a.txt'), after: 'new-a' }, { ...await plans.snapshot(dir, 'b.txt'), after: 'new-b' }] };
      const child = spawn(process.execPath, ['-e', 'const fs=require("node:fs/promises");const p=require(process.argv[1]);const rename=fs.rename;fs.rename=async(a,b)=>{await rename(a,b);if(require("node:path").basename(b)==="a.txt")process.exit(73)};p.commitPlan(process.argv[2],JSON.parse(process.argv[3]),async()=>{})', path.resolve('src/main/import/resourcePlan.js'), dir, JSON.stringify(plan)], { stdio: 'inherit' });
      assert.equal(await new Promise((resolve) => child.on('exit', resolve)), 73);
      await data.writeCharacter(dir, { id: 'after-crash', name: '恢复后保存' });
      assert.equal(await fs.readFile(path.join(dir, 'a.txt'), 'utf8'), 'old-a'); assert.equal(await fs.readFile(path.join(dir, 'b.txt'), 'utf8'), 'old-b');
      const receipt = await plans.commitPlan(dir, plan, async () => {});
      assert.equal(receipt.written, 2); assert.deepEqual(await plans.commitPlan(dir, plan, async () => {}), receipt);
    });
    await test('binary resources roll back byte-for-byte and concurrent processes serialize domain updates', async () => {
      const dir = path.join(root, 'binary-process'); ensureNovelLayout(dir);
      const storage = require('../src/main/store/projectTransactions');
      const binary = Buffer.from([0, 255, 254, 123, 0, 128]);
      await storage.writeFile(path.join(dir, 'assets/blob.bin'), binary);
      await assert.rejects(storage.transaction(dir, async () => {
        await storage.writeFile(path.join(dir, 'assets/blob.bin'), Buffer.from([1, 2, 3]));
        throw new Error('rollback binary');
      }), /rollback binary/);
      assert.deepEqual(await fs.readFile(path.join(dir, 'assets/blob.bin')), binary);
      const children = Array.from({ length: 3 }, (_, i) => spawn(process.execPath, ['-e', 'const d=require(process.argv[1]);d.appendTimelineEvent(process.argv[2],{id:process.argv[3],title:process.argv[3],event:"event"}).catch(e=>{console.error(e);process.exitCode=1})', path.resolve('src/main/store/novelData.js'), dir, `event-${i}`], { stdio: 'inherit' }));
      assert.deepEqual(await Promise.all(children.map((child) => new Promise((resolve) => child.on('exit', resolve)))), [0, 0, 0]);
      assert.equal((await data.listTimeline(dir)).length, 3);
    });
    await test('rejecting a new entity does not create an unnamed authoritative card; timeline rejections preserve positions', async () => {
      const dir = path.join(root, 'entity-reject'); ensureNovelLayout(dir);
      const changes = [{ ...await plans.snapshot(dir, 'characters/new.json'), after: JSON.stringify({ id: 'new', name: '新角色', _analysisCandidates: { name: [{ value: '新角色' }], age: [{ value: '18' }] } }) },
        { ...await plans.snapshot(dir, 'timeline/events.jsonl'), after: [{ id: 'a', title: 'a' }, { id: 'b', title: 'b' }, { id: 'c', title: 'c' }].map((v) => JSON.stringify(v)).join('\n') }];
      const r = await reviews.create(dir, { kind: 'analysis', fields: reviews.fieldsForChanges(changes), plan: { changes } });
      await resolveAll(dir, r.id, { 'characters/new.json:name': 'reject', 'timeline/events.jsonl:0': 'reject', 'timeline/events.jsonl:1': 'reject' });
      assert.equal((await data.listCharacters(dir)).length, 0);
      assert.deepEqual((await data.listTimeline(dir)).map((e) => e.id), ['c']);
    });
    await test('event reviews expose checked field citations and old committed ledger reads never rewrite saved data', async () => {
      const dir = path.join(root, 'event-evidence'); ensureNovelLayout(dir);
      const source = '第一行完整来源。\n她核对了档案。';
      const event = require('../src/main/import/nativeAnalysis').attachEvidence({ id: 'evidence-event', title: '核对档案', event: '她核对了档案。', evidence: { title: { ranges: [[2, 2]] }, event: { ranges: [[2, 2]] } } }, source, '.mana/analysis-source.txt');
      const changes = [{ ...await plans.snapshot(dir, 'timeline/events.jsonl'), after: JSON.stringify(event) + '\n' }];
      const fields = reviews.fieldsForChanges(changes);
      assert.ok(fields[0].candidates[0].sources.some(s => s?.quoteExists && s.sourceFile === '.mana/analysis-source.txt' && s.citations[0].quote === '她核对了档案。'));
      assert.deepEqual(fields[0].candidates[0].sources[0], event.evidence);
      assert.ok(fields[0].candidates[0].sources.slice(1).every(s => s?.quoteExists), 'storage id does not add a fact citation');
      const review = await reviews.create(dir, { kind: 'analysis', fields, plan: { changes } });
      await resolveAll(dir, review.id);
      const ledgerFile = path.join(dir, '.mana/reviews', review.id + '.json');
      const ledger = JSON.parse(await fs.readFile(ledgerFile, 'utf8'));
      ledger.fields[0].candidates[0].sources = [event.evidence];
      await fs.writeFile(ledgerFile, JSON.stringify(ledger));
      const ledgerBefore = await fs.readFile(ledgerFile, 'utf8'), eventBefore = await fs.readFile(path.join(dir, 'timeline/events.jsonl'), 'utf8');
      const presented = await reviews.get(dir, review.id);
      assert.equal(presented.state, 'committed'); assert.deepEqual(presented.decisions, ledger.decisions);
      assert.ok(presented.fields[0].candidates[0].sources.some(s => s?.quoteExists && s.sourceFile === '.mana/analysis-source.txt' && s.citations[0].sourceStart === source.indexOf('她核对了档案。')));
      assert.deepEqual(presented.fields[0].candidates[0].value, ledger.fields[0].candidates[0].value);
      assert.equal(await fs.readFile(ledgerFile, 'utf8'), ledgerBefore);
      assert.equal(await fs.readFile(path.join(dir, 'timeline/events.jsonl'), 'utf8'), eventBefore);
    });
    await test('analysis Markdown choices preserve exact bytes, missing files and captured versions without changing other review kinds', async () => {
      const dir = path.join(root, 'markdown-review'); ensureNovelLayout(dir);
      await fs.writeFile(path.join(dir, 'outlines/main.md'), '  原总纲\n\n');
      const changes = [{ ...await plans.snapshot(dir, 'outlines/main.md'), after: '新总纲\n' }, { ...await plans.snapshot(dir, 'style/memory.md'), after: '新文风\n' }];
      assert.deepEqual(reviews.fieldsForChanges(changes), [], 'other callers do not opt into Markdown analysis review');
      const options = { analysisMarkdown: { 'outlines/main.md': { quote: '完整原文' }, 'style/memory.md': { quote: '完整原文' } } };
      const fields = reviews.fieldsForChanges(changes, options);
      assert.equal(fields.length, 2);
      const review = await reviews.create(dir, { kind: 'analysis', fields, plan: { changes } });
      await assert.rejects(reviews.finish(dir, review.id, true), { code: 'unresolved_facts' });
      await resolveAll(dir, review.id, { 'outlines/main.md:content': 'reject' });
      assert.equal(await fs.readFile(path.join(dir, 'outlines/main.md'), 'utf8'), '  原总纲\n\n');
      assert.equal(await fs.readFile(path.join(dir, 'style/memory.md'), 'utf8'), '新文风\n');
      const fresh = [{ ...await plans.snapshot(dir, 'outlines/main.md'), after: '过期总纲' }];
      const stale = await reviews.create(dir, { kind: 'analysis', fields: reviews.fieldsForChanges(fresh, options), plan: { changes: fresh } });
      await fs.writeFile(path.join(dir, 'outlines/main.md'), '作者并发修改');
      await assert.rejects(resolveAll(dir, stale.id), { code: 'stale_import_review' });
      assert.equal(await fs.readFile(path.join(dir, 'outlines/main.md'), 'utf8'), '作者并发修改');
      await fs.rm(path.join(dir, 'style/memory.md'));
      const absent = [{ ...await plans.snapshot(dir, 'style/memory.md'), after: '不应新建' }];
      const rejected = await reviews.create(dir, { kind: 'analysis', fields: reviews.fieldsForChanges(absent, options), plan: { changes: absent } });
      await resolveAll(dir, rejected.id, { 'style/memory.md:content': 'reject' });
      await assert.rejects(fs.access(path.join(dir, 'style/memory.md')));
    });
    await test('recovery stops at third-party bytes and never overwrites them or accepts a later save', async () => {
      const dir = path.join(root, 'external-recovery'); ensureNovelLayout(dir);
      await fs.writeFile(path.join(dir, 'a.txt'), 'before');
      const plan = { id: 'external-crash', changes: [{ ...await plans.snapshot(dir, 'a.txt'), after: 'after' }] };
      const child = spawn(process.execPath, ['-e', 'const fs=require("node:fs/promises");const p=require(process.argv[1]);const rename=fs.rename;fs.rename=async(a,b)=>{await rename(a,b);if(require("node:path").basename(b)==="a.txt")process.exit(73)};p.commitPlan(process.argv[2],JSON.parse(process.argv[3]),async()=>{})', path.resolve('src/main/import/resourcePlan.js'), dir, JSON.stringify(plan)], { stdio: 'inherit' });
      assert.equal(await new Promise((resolve) => child.on('exit', resolve)), 73);
      await fs.writeFile(path.join(dir, 'a.txt'), 'external edit');
      await assert.rejects(data.writeCharacter(dir, { id: 'blocked', name: 'blocked' }), { code: 'recovery_required' });
      assert.equal(await fs.readFile(path.join(dir, 'a.txt'), 'utf8'), 'external edit');
      await assert.rejects(fs.access(path.join(dir, 'characters/blocked.json')));
    });
    console.log(`PROJECT_TRANSACTION_REVIEW ${passed}/${passed} passed`);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
