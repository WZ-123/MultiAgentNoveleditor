'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
module.exports = async function ({ win, ui, shot, out, service }) {
  const dir = process.env.MANA_IMPORT_POST_DIR;
  assert.ok(dir.includes('mana-import-enrichment-live-ui-') && dir.includes('real-novel-projects'), 'only the real isolated import project');
  const novels = require('../src/main/store/novels'), data = require('../src/main/store/novelData');
  const entry = await novels.importExistingNovel(dir);
  await novels.openNovel(entry.id);
  await require('../src/main/store/appConfig').save({ lastNovelId: entry.id });
  win.setSize(1440, 960); win.webContents.setAudioMuted(true);
  assert.equal(win.isVisible(), false);
  await new Promise(resolve => { win.webContents.once('did-finish-load', resolve); win.webContents.reload(); });
  await ui(`await wait(()=>document.querySelector('[data-testid="codex-status"]')?.innerText.includes('deepseek-flash'),'actual DeepSeek ready',120000);await wait(()=>document.querySelector('button[title="在编辑器中打开角色卡"]'),'formal project ready');`);
  const world = await data.readWorld(dir);
  const originalWorldMeta = await data.readWorldMeta(dir);
  let cards = await data.listCharacters(dir);
  let before = cards.find(c => c.originalName === 'Alice'); assert.ok(before);
  if (process.env.MANA_IMPORT_CONTINUE_WEB === '1') {
    before = await require('./native-import-live-flow').enrichImportedCharacter({ui, shot, out, dir, initial:before});
    cards = await data.listCharacters(dir);
  }
  const reviews = require('../src/main/import/reviewStore');
  const enriched = await reviews.get(dir, before._factReviewId);
  assert.equal(enriched.kind, 'enrichment');
  assert.equal(enriched.state, 'committed');
  assert.ok(enriched.fields.every(field => enriched.decisions[field.id] === 0), 'no manual rejection or candidate repair');
  const candidate = enriched.candidates.find(card => card.id === before.id); assert.ok(candidate);
  const web = candidate._enrichmentEvidence;
  if (candidate._enrichmentSource.startsWith('codex-native-')) {
    assert.equal(web.routing.sphere, 'western-en');
    assert.ok(web.webEvidence.blocks.length);
  } else {
    assert.ok(candidate._enrichmentSource.startsWith('sphere=western-en '));
    assert.ok(web.pages.some(page => page.url && page.text && page.identityAssessment?.status === 'supported'));
  }
  const original = enriched.plan.changes.map(change => change.before && JSON.parse(change.before)).find(card => card?.id === before.id);
  assert.ok(original);
  assert.deepEqual(before._importAuthorConstraints, original._importAuthorConstraints);
  assert.deepEqual(before._importVerification, original._importVerification);
  assert.ok(before.background.includes(original.background));
  await fs.writeFile(path.join(out, 'enrichment-readback.json'), JSON.stringify({ initial: original, saved: before, audit: enriched }, null, 2));
  console.log('TEST_PASS imported-character-real-web-enrichment-independent-readback');
  const worldMeta = await data.readWorldMeta(dir);
  assert.deepEqual(worldMeta, originalWorldMeta, 'network enrichment must not alter world facts or their original evidence');
  for (const quote of before._importAuthorConstraints) assert.ok(worldMeta._importAuthorConstraints.join('\n').includes(quote), 'world retains the same author restriction even when its exact quotation includes the author label');
  const snapshot = { world, worldMeta, cards, timeline: await data.listTimeline(dir) };
  // Preserve the exact review owner recorded during promotion. macOS /var and
  // /private/var can name the same directory, but review ownership is exact.
  const registered = await novels.getNovelById(entry.id);
  const importDir = registered.importPromotionReceipt?.targetDir || dir;
  assert.equal(await fs.realpath(importDir), await fs.realpath(dir));
  const ledger = await reviews.get(importDir, worldMeta._factReviewId);
  assert.equal(ledger.state, 'committed');
  const evidenceEntities = [];
  function collect(value) {
    if (!value || typeof value !== 'object') return;
    if (value._analysisCandidates) evidenceEntities.push(value);
    for (const [key, child] of Object.entries(value)) if (!key.startsWith('_')) collect(child);
  }
  for (const change of ledger.plan.changes) if (change.after && /\.jsonl?$/u.test(change.relative)) {
    if (change.relative.endsWith('.jsonl')) change.after.split('\n').filter(Boolean).forEach(line=>collect(JSON.parse(line)));
    else collect(JSON.parse(change.after));
  }
  const sources = new Map(); let citationsChecked = 0;
  for (const entity of evidenceEntities) {
    for (const [field, candidates] of Object.entries(entity._analysisCandidates || {})) {
      if (field === 'id') continue;
      for (const candidate of candidates) for (const source of candidate.sources || []) {
        assert.equal(source.quoteExists, true, 'formal field must retain anchored evidence');
        assert.ok(source.sourceFile && !source.sourceFile.includes('..'));
        if (!sources.has(source.sourceFile)) sources.set(source.sourceFile, await fs.readFile(path.join(dir, source.sourceFile), 'utf8'));
        const text = sources.get(source.sourceFile);
        for (const citation of source.citations) {
          assert.equal(text.slice(citation.sourceStart, citation.sourceStart + citation.quote.length), citation.quote, 'source offset and full quotation survive promotion');
          citationsChecked++;
        }
      }
    }
  }
  assert.ok(citationsChecked > 0);
  await ui(`const b=await wait(()=>document.querySelector('button[title="在编辑器中打开世界观"]'),'world entry');b.click();await wait(()=>document.body.innerText.includes(${JSON.stringify(world.lore.slice(0, 80))}),'saved world visible');`);
  await shot('formal-world');
  await ui(`document.querySelector('button[title="在编辑器中打开角色卡"]').click();const card=await wait(()=>document.querySelector('[data-resource-id="${before.id}"]'),'Alice');card.scrollIntoView({block:'start'});await sleep(250);`);
  await shot('formal-imported-character');
  assert.deepEqual(await data.readWorld(dir), snapshot.world);
  assert.deepEqual(await data.readWorldMeta(dir), snapshot.worldMeta);
  const chat = await require('./character-fact-chat-live-flow')({ ui, shot, out, entry, data, service, before });
  await ui(`const card=await wait(()=>document.querySelector('[data-resource-id="${before.id}"]'),'edited Alice');card.scrollIntoView({block:'start'});await sleep(250);`);
  await shot('final-imported-character');
  assert.deepEqual(await data.readWorld(dir), snapshot.world);
  assert.deepEqual(await data.readWorldMeta(dir), snapshot.worldMeta);
  assert.deepEqual(await data.listTimeline(dir), snapshot.timeline);
  for (const card of snapshot.cards.filter(c=>c.id!==before.id)) assert.deepEqual(await data.readCharacter(dir,card.id),card);
  await fs.writeFile(path.join(out, 'post-readback.json'), JSON.stringify({ projectId: entry.id, characterId: before.id, chat, citationsChecked, sourceFilesChecked: [...sources.keys()], worldUnchanged: true, otherCharactersUnchanged: true, timelineUnchanged: true }, null, 2));
  console.log('TEST_PASS real-import-world-character-ui-chat-readback');
  console.log('TEST_SUMMARY 1/1 passed, 0 failed');
  return { failed: 0 };
};
