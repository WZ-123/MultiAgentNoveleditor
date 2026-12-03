'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const yaml = require('js-yaml');
const store = require('../src/main/store/skills');
async function isolated(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-skills-regression-'));
  process.env.MANA_USER_DATA_ROOT = root;
  try { await fn(root); } finally { const writable = async dir => { await fs.chmod(dir, 0o700); for (const entry of await fs.readdir(dir, { withFileTypes: true })) if (entry.isDirectory()) await writable(path.join(dir, entry.name)); }; await writable(root); await fs.rm(root, { recursive: true, force: true }); }
}
test('create/import conflicts never replace an existing Skill; edits bind original identity', () => isolated(async root => {
  const first = await store.saveSkill({ id: 'plot review', description: 'first', content: '只审查不改写' });
  await assert.rejects(store.saveSkill({ id: 'plot-review', description: 'second', content: '自动改写全部章节' }), /冲突|存在/);
  await assert.rejects(store.importSkill(await store.exportSkill(first.id)), /冲突|存在/);
  assert.match((await store.getSkill(first.id)).content, /只审查不改写/);
  const renamed = await store.saveSkill({ ...first, originalId: first.id, displayName: '剧情复核', content: '保留身份' });
  assert.equal(renamed.id, first.id);
  assert.equal(renamed.displayName, '剧情复核');
  const second = await store.saveSkill({ id: 'second', content: '另一个' });
  await assert.rejects(store.saveSkill({ ...renamed, originalId: first.id, displayName: second.displayName }), /冲突|存在/);
  await assert.rejects(store.saveSkill({ id: 'new', originalId: 'mana-user-missing' }), /不存在/);
  const concurrent = await Promise.allSettled(Array.from({ length: 4 }, () => store.saveSkill({ id: 'parallel', content: '并发' })));
  assert.equal(concurrent.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal((await store.listSkills()).filter(s => s.id === 'mana-user-parallel').length, 1);
}));
test('front matter strings round trip and the body is preserved', () => isolated(async () => {
  for (const [i, description] of ['用途: 检查大纲', '双"单\' # 注释', '第一行\n第二行\r\n末行', '中文 🌊 \\ 路径', 'true', '[列表]', '换行\u2028保留\u2029Unicode'].entries()) {
    const body = '  检查大纲\n\n---\n保留尾空格  \n\n';
    const skill = await store.saveSkill({ id: `yaml-${i}`, description, content: body });
    const match = /^---\n([\s\S]*?)\n---\n(?:\n)?([\s\S]*)$/.exec(skill.content);
    const metadata = yaml.load(match[1]);
    assert.equal(metadata.name, skill.id);
    assert.equal(metadata.description, description);
    assert.equal(match[2], body);
  }
}));
test('legacy same-id sources survive migration without overwriting each other or native index', () => isolated(async root => {
  await fs.mkdir(path.join(root, 'skills'), { recursive: true });
  await fs.mkdir(path.join(root, 'subagents/user'), { recursive: true });
  await fs.writeFile(path.join(root, 'skills/index.json'), JSON.stringify({ skills: [{ id: 'same' }] }));
  await fs.writeFile(path.join(root, 'skills/same.md'), '原技能');
  await fs.writeFile(path.join(root, 'subagents/user/same.json'), JSON.stringify({ id: 'same', prompt: '原角色' }));
  const custom = (await store.listSkills()).filter(s => !s.builtIn);
  assert.equal(custom.length, 2);
  assert.equal(new Set(custom.map(s => s.id)).size, 2);
  assert.equal(custom.some(s => s.content.includes('原技能')), true);
  assert.equal(custom.some(s => s.content.includes('原角色')), true);
  assert.equal((await store.listSkills()).filter(s => !s.builtIn).length, 2);
}));

test('migration preserves native entries when its marker is missing', () => isolated(async root => {
  const dir = path.join(root, 'codex-home/skills/mana-user-existing');
  await fs.mkdir(dir, { recursive: true });
  const content = '---\nname: mana-user-existing\ndescription: existing\n---\n原生已有技能';
  await fs.writeFile(path.join(dir, 'SKILL.md'), content);
  await fs.writeFile(path.join(root, 'codex-home/skills/index.json'), JSON.stringify({ schemaVersion: 2, skills: [{ name: 'mana-user-existing', enabled: false }] }));
  const existing = await store.getSkill('mana-user-existing');
  assert.ok(existing); assert.equal(existing.content, content); assert.equal(existing.enabled, false);
}));

test('listSkills preserves healthy records and isolates an unreadable custom body', () => isolated(async root => {
  const healthy = await store.saveSkill({ id: 'healthy-list', description: '健康条目', content: '正常正文' });
  const broken = await store.saveSkill({ id: 'broken-list', content: '不能静默丢失' });
  await fs.rm(path.join(root, 'codex-home/skills', broken.id, 'SKILL.md'));
  const listed = await store.listSkills();
  const healthyRecord = listed.find(skill => skill.id === healthy.id);
  assert.equal(healthyRecord.description, '健康条目');
  assert.match(healthyRecord.content, /正常正文/u);
  assert.equal(healthyRecord.contentError, undefined);
  const brokenRecord = listed.find(skill => skill.id === broken.id);
  assert.equal(brokenRecord.enabled, true);
  assert.equal(brokenRecord.content, undefined);
  assert.match(brokenRecord.contentError, /正文/u);
  assert.match(brokenRecord.contentError, /mana-user-broken-list/u);
  await store.setSkillEnabled(broken.id, false);
  assert.equal((await store.listSkills()).find(skill => skill.id === broken.id).enabled, false);
  await store.deleteSkill(broken.id);
  assert.equal((await store.listSkills()).some(skill => skill.id === broken.id), false);
  assert.match((await store.getSkill(healthy.id)).content, /正常正文/u);
}));

test('targeted reads isolate unrelated damage and never export an unreadable body as empty', () => isolated(async root => {
  const good = await store.saveSkill({ id: 'good', content: '正常正文' });
  const empty = await store.saveSkill({ id: 'empty', content: '合法空正文将被外部清空' });
  const broken = await store.saveSkill({ id: 'broken-single', content: '损坏正文' });
  await fs.writeFile(path.join(root, 'codex-home/skills', empty.id, 'SKILL.md'), '');
  await fs.rm(path.join(root, 'codex-home/skills', broken.id, 'SKILL.md'));

  assert.match((await store.getSkill(good.id)).content, /正常正文/u);
  assert.equal((await store.getSkill(empty.id)).content, '');
  assert.ok((await store.getSkill(store.BUILTIN_NAMES[0])).content.length > 0);
  assert.equal(await store.resolveEnabledSkillPath(good.id), await fs.realpath(path.join(root, 'codex-home/skills', good.id, 'SKILL.md')));
  assert.equal(await store.resolveEnabledSkillPath(store.BUILTIN_NAMES[0]), await fs.realpath(await store.resolveEnabledSkillPath(store.BUILTIN_NAMES[0])));
  await assert.rejects(store.getSkill(broken.id), /正文.*mana-user-broken-single|mana-user-broken-single.*正文/u);
  await assert.rejects(store.exportSkill(broken.id), /正文.*mana-user-broken-single|mana-user-broken-single.*正文/u);
  await assert.rejects(store.resolveEnabledSkillPath(broken.id), /正文.*mana-user-broken-single|mana-user-broken-single.*正文/u);
}));

test('listSkills reads metadata and bodies from one write-side snapshot', () => isolated(async root => {
  const skill = await store.saveSkill({ id: 'snapshot', description: '旧说明', content: '旧正文' });
  const file = path.join(root, 'codex-home/skills', skill.id, 'SKILL.md');
  const originalRead = fs.readFile;
  let pauseBody = true;
  let notifyBodyRead;
  const bodyRead = new Promise(resolve => { notifyBodyRead = resolve; });
  let releaseBodyRead;
  const bodyGate = new Promise(resolve => { releaseBodyRead = resolve; });
  fs.readFile = async function (target, ...args) {
    if (pauseBody && path.resolve(String(target)) === file) {
      notifyBodyRead();
      await bodyGate;
    }
    return originalRead.call(this, target, ...args);
  };
  try {
    const listing = store.listSkills();
    await bodyRead;
    const saving = store.saveSkill({ ...skill, originalId: skill.id, description: '新说明', content: '新正文' });
    await Promise.race([saving.catch(() => {}), new Promise(resolve => setTimeout(resolve, 100))]);
    pauseBody = false;
    releaseBodyRead();
    const [listed] = await Promise.all([listing, saving]);
    const snapshot = listed.find(item => item.id === skill.id);
    assert.equal(snapshot.description, '旧说明');
    assert.match(snapshot.content, /旧正文/u);
    assert.doesNotMatch(snapshot.content, /新正文/u);
  } finally {
    pauseBody = false;
    releaseBodyRead();
    fs.readFile = originalRead;
  }
}));
