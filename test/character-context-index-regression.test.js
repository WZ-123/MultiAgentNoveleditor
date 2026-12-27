'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('character index stays lightweight, writing gets full scoped cards and missing participants cannot become POV', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-character-context-'));
  const previous = process.env.MANA_USER_DATA_ROOT;
  process.env.MANA_USER_DATA_ROOT = path.join(root, 'data');
  t.after(async () => {
    if (previous === undefined) delete process.env.MANA_USER_DATA_ROOT;
    else process.env.MANA_USER_DATA_ROOT = previous;
    await fs.rm(root, { recursive: true, force: true });
  });

  const data = require('../src/main/store/novelData');
  const { getToolByName } = require('../src/main/mcp/tools');
  const novel = await require('../src/main/store/novels').createNovel({ title: '天台暗号', dir: path.join(root, 'book') });
  const np = require('../src/main/store/paths').novelPaths(novel.dir);
  const ctx = { novel, novelDir: novel.dir };
  const call = async (tool, args) => (await getToolByName(tool).handler(args, ctx)).structuredContent;
  const background = `完整背景开头：楚岚曾在旧案里失去线索。${'漫长背景。'.repeat(700)}完整背景结尾：他仍然记得阿宁的暗号。`;
  const skins = [{ name: '夜行衣', appearance: '黑色短外套，便于翻越天台。', story: '旧案追查时期常穿。' }];
  const relationships = { ally: '阿宁是他信任但不完全坦白的同伴。' };
  await data.writeCharacter(novel.dir, {
    id: 'hero', name: '楚岚', role: '主角', personality: '克制，先确认事实再行动。', background, relationships, skins,
  });
  await data.writeCharacter(novel.dir, { id: 'ally', name: '阿宁', role: '搭档' });

  const diskIndex = async () => JSON.parse(await fs.readFile(np.charactersIndex, 'utf8')).characters;
  const entries = await diskIndex();
  assert.equal(entries.length, 2);
  const summary = entries.find(row => row.id === 'hero');
  assert.match(summary.summary, /克制/u);
  assert.doesNotMatch(summary.summary, /完整背景结尾/u);
  assert.equal(Object.hasOwn(summary, 'background'), false);
  assert.equal(Object.hasOwn(summary, 'relationships'), false);

  const heroFile = path.join(np.characters, 'hero.json');
  const card = JSON.parse(await fs.readFile(heroFile, 'utf8'));
  card.personality = '手工改动后的克制，遇到旧案会更果断。';
  await fs.writeFile(heroFile, JSON.stringify(card));
  const rebuilt = await data.listCharacterIndex(novel.dir);
  assert.ok(rebuilt.find(row => row.id === 'hero').summary.includes(card.personality));

  const listed = await call('list_novel_resources', { kinds: ['character'] });
  const hero = listed.data.find(row => row.resourceRef === 'character:hero');
  assert.equal(hero.title, '楚岚');
  assert.doesNotMatch(JSON.stringify(listed), /完整背景开头|夜行衣|信任但不完全坦白/u);
  const full = await call('read_novel_resource', { resourceRef: hero.resourceRef });
  const restored = JSON.parse(full.content);
  assert.equal(restored.personality, card.personality);
  assert.equal(restored.background, background);
  assert.deepEqual(restored.relationships, relationships);
  assert.deepEqual(restored.skins, skins);

  const workspace = await require('../src/main/codex-runtime/nativeNovelWorkspace').syncNativeNovelWorkspace(novel, path.join(root, 'workspaces'));
  const missing = 'character:missing-support';
  const run = {
    runId: 'character-context', novelId: novel.id, status: 'running', version: 1, workspaceRoot: workspace.root,
    taskConstraints: { participantCharacterRefs: [hero.resourceRef, missing] },
  };
  await require('../src/main/store/chatRuns').save(run);
  const context = await call('read_writing_context', {});
  const { actors } = context;
  assert.deepEqual(actors.map(actor => actor.characterRef).sort(), [hero.resourceRef, missing]);
  const selected = actors.find(actor => actor.characterRef === hero.resourceRef);
  assert.equal(selected.card.resourceRef, hero.resourceRef);
  assert.equal(selected.card.content, full.content);
  assert.equal(selected.card.hash, full.hash);
  const absent = actors.find(actor => actor.characterRef === missing);
  assert.equal(absent.card.exists, false);
  assert.equal(absent.card.content, null);

  // A missing participant stays visible to the author but cannot become a focus choice.
  const input = require('../src/main/codex-runtime/ordinaryWriting').preparationInput({}, run, [], []);
  const schema = input.outputSchema(context).properties;
  assert.deepEqual(schema.participantCharacterRefs.items.enum, [hero.resourceRef]);
  const limited = schema.narrativePerspective.anyOf.find(option => option.properties?.mode.enum.includes('limited'));
  assert.deepEqual(limited.properties.focusCharacterRef.enum, [hero.resourceRef]);

  assert.equal((await data.deleteCharacter(novel.dir, 'ally')).id, 'ally');
  assert.deepEqual((await diskIndex()).map(item => item.id), ['hero']);
  assert.equal((await call('read_novel_resource', { resourceRef: 'character:ally' })).exists, false);
});
