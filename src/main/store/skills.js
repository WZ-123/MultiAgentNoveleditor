'use strict';

const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const transactions = require('./projectTransactions');
const { paths } = require('./paths');
const { readJson, writeJson, listJsonFiles } = require('./jsonStore');

const SCHEMA_VERSION = 2;
const BUILTIN_NAMES = Object.freeze([
  'mana-novel-workspace', 'mana-fiction-writing', 'mana-de-ai',
  'mana-consistency-review', 'mana-outline', 'mana-character-roleplay',
  'mana-import-enrichment',
]);

function root() { return path.join(paths().root, 'codex-home', 'skills'); }
function indexFile() { return path.join(root(), 'index.json'); }
function builtinRoot() {
  const packaged = process.resourcesPath && path.join(process.resourcesPath, 'codex-skills');
  if (packaged && fs.existsSync(packaged)) return packaged;
  return path.resolve(__dirname, '..', '..', '..', 'resources', 'codex-skills');
}
function skillRoots() {
  return [builtinRoot(), root()];
}
async function resolveEnabledSkillPath(name) {
  const skill = await getSkill(name);
  if (!skill || skill.enabled === false) throw new Error('Skill 不存在或未启用');
  const file = skillRoots().map(directory => path.join(directory, name, 'SKILL.md')).find(candidate => fs.existsSync(candidate));
  if (!file) throw new Error(`Skill 文件不存在：${name}`);
  return fs.realpathSync(file);
}
function safeName(value) {
  const raw = String(value || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '');
  if (!raw) throw new Error('Skill 名称无效');
  return raw.startsWith('mana-user-') ? raw : `mana-user-${raw}`;
}
function stripFrontMatter(content) {
  // Only remove a Skill header; ordinary Markdown separators belong to the body.
  const text = String(content ?? '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n(?:\r?\n)?/u.exec(text);
  return match && /^name:/mu.test(match[1]) && /^description:/mu.test(match[1]) ? text.slice(match[0].length) : text;
}
function frontMatter(name, description, content) {
  const metadata = { name, description: String(description || name) };
  const header = yaml.dump(metadata, { forceQuotes: true, quotingType: '"', lineWidth: -1, noRefs: true }).trimEnd();
  const parsed = yaml.load(header);
  if (parsed?.name !== name || parsed?.description !== metadata.description) throw new Error('Skill 元数据编码失败');
  return ['---', header, '---', '', stripFrontMatter(content)].join('\n');
}
function assertId(id) {
  if (typeof id !== 'string' || !/^mana-user-[a-z0-9._-]+$/u.test(id)) throw new Error('Skill 身份无效');
  return id;
}
async function loadIndex() { return readJson(indexFile(), { schemaVersion: SCHEMA_VERSION, skills: [] }); }
async function saveIndex(index) { await writeJson(indexFile(), { schemaVersion: SCHEMA_VERSION, skills: index.skills || [] }, { mode: 0o600 }); }
async function writeSkill(name, displayName, description, content, source) {
  const serialized = frontMatter(name, description, content);
  await transactions.writeFile(path.join(root(), assertId(name), 'SKILL.md'), serialized, { mode: 0o600 });
  return { name, displayName, description: String(description || name), enabled: true, builtIn: false, source };
}
async function writeMigratedSkill(name, description, content, source, occupied) {
  const base = safeName(name);
  let candidate = base, suffix = 2;
  while (occupied.has(candidate) || fs.existsSync(path.join(root(), candidate))) candidate = `${base}-${source}-${suffix++}`;
  occupied.add(candidate);
  return writeSkill(candidate, String(name), description, content, source);
}
async function unusedBackupTarget(directory, name) {
  for (let index = 0; index < 100; index += 1) {
    const candidate = path.join(directory, index === 0 ? name : `${name}-${index}`);
    try { await fsp.access(candidate); } catch { return candidate; }
  }
  throw new Error(`无法为 ${name} 创建迁移备份目录`);
}
async function makeTreeReadOnly(target) {
  const entries = await fsp.readdir(target, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const child = path.join(target, entry.name);
    if (entry.isDirectory()) await makeTreeReadOnly(child);
    else await fsp.chmod(child, 0o400).catch(() => {});
  }
  await fsp.chmod(target, 0o500).catch(() => {});
}
async function migrateLegacyNow() {
  const marker = path.join(paths().root, 'migrations', 'codex-native-v1.json');
  if (await readJson(marker, null)) return;
  await fsp.mkdir(root(), { recursive: true, mode: 0o700 });
  const existing = await loadIndex();
  const migrated = [...(existing.skills || [])];
  const occupied = new Set(migrated.map(item => item.name));
  const legacyIndex = await readJson(paths().skillsIndex, { skills: [] });
  for (const entry of legacyIndex.skills || []) {
    const file = path.join(paths().skills, `${entry.id}.md`);
    let content = '';
    try { content = await fsp.readFile(file, 'utf8'); } catch { continue; }
    migrated.push(await writeMigratedSkill(entry.id, entry.description || entry.name, content, 'skill', occupied));
  }
  for (const file of await listJsonFiles(paths().subagentsUser)) {
    const value = await readJson(file, null);
    if (!value?.id) continue;
    const content = ['# 原自定义 Subagent', '', value.systemPrompt || value.prompt || value.instructions || '', '', '## 允许工具提示', '', (value.allowedTools || []).map((tool) => `- ${tool}`).join('\n') || '- 仅使用当前 Codex 会话允许的 novel-tools。'].join('\n');
    migrated.push(await writeMigratedSkill(value.id, value.description || value.displayName || value.id, content, 'subagent', occupied));
  }
  for (const file of await listJsonFiles(paths().pipelinesUser)) {
    const value = await readJson(file, null);
    if (!value?.id) continue;
    const nodes = (value.nodes || []).map((node) => `- ${node.id || node.name}: ${node.description || node.instruction || ''}; dependsOn=${JSON.stringify(node.dependsOn || node.dependencies || [])}`).join('\n');
    migrated.push(await writeMigratedSkill(value.id, value.description || value.name || value.id, `# 原自定义工作流\n\n按以下节点与依赖关系执行；由 Codex 自主规划工具调用和原生 subagent。\n\n${nodes}`, 'dag', occupied));
  }
  await saveIndex({ skills: migrated });
  const backup = path.join(paths().root, 'migration-backups', 'codex-native-v1');
  await fsp.mkdir(backup, { recursive: true, mode: 0o700 });
  for (const [source, name] of [[paths().skills, 'legacy-skills'], [path.join(paths().root, 'subagents'), 'legacy-subagents'], [path.join(paths().root, 'pipelines'), 'legacy-pipelines']]) {
    try {
      const target = await unusedBackupTarget(backup, name);
      await fsp.rename(source, target);
      await makeTreeReadOnly(target);
    } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }
  await writeJson(marker, { schemaVersion: 1, marker: 'codex-native-v1', migratedAt: new Date().toISOString(), migrated: migrated.map((item) => ({ name: item.name, source: item.source })) }, { mode: 0o600 });
}
async function migrateLegacy() { return transactions.exclusive(root(), migrateLegacyNow); }
async function readBody(file, name) {
  try { return await fsp.readFile(file, 'utf8'); }
  catch (error) {
    const failure = new Error(`无法读取 Skill 正文：${name}（${error.message}）`, { cause: error });
    failure.code = error.code;
    throw failure;
  }
}
async function readRecord(record, file, tolerant = false) {
  try { return { ...record, content: await readBody(file, record.name) }; }
  catch (error) {
    if (!tolerant) throw error;
    return { ...record, contentError: error.message };
  }
}
function readBuiltin(name, tolerant = false) {
  return readRecord({ id: name, name, description: name, enabled: true, builtIn: true }, path.join(builtinRoot(), name, 'SKILL.md'), tolerant);
}
function readCustom(entry, tolerant = false) {
  return readRecord({ id: entry.name, ...entry }, path.join(root(), entry.name, 'SKILL.md'), tolerant);
}
async function listSkills() {
  await migrateLegacy();
  return transactions.exclusive(root(), async () => {
    const index = await loadIndex();
    const builtins = await Promise.all(BUILTIN_NAMES.map(name => readBuiltin(name, true)));
    const custom = await Promise.all((index.skills || []).map(entry => readCustom(entry, true)));
    return [...builtins, ...custom];
  });
}
async function getSkill(id) {
  await migrateLegacy();
  return transactions.exclusive(root(), async () => {
    if (BUILTIN_NAMES.includes(id)) return readBuiltin(id);
    const index = await loadIndex();
    const entry = (index.skills || []).find(item => item.name === id || item.id === id);
    return entry ? readCustom(entry) : null;
  });
}
async function saveSkill(skill) {
  await migrateLegacy();
  return transactions.transaction(root(), async () => {
    if (BUILTIN_NAMES.includes(skill?.id) || skill?.builtIn) throw new Error('内置 Skill 只读');
    const index = await loadIndex();
    const originalId = skill?.originalId;
    const previous = originalId ? index.skills.find(item => item.name === assertId(originalId)) : null;
    if (originalId && !previous) throw new Error('原 Skill 不存在，请重新加载');
    const displayName = String(skill?.displayName ?? skill?.id ?? skill?.name ?? '').trim();
    if (!displayName) throw new Error('Skill 名称不能为空');
    const name = previous?.name || safeName(skill?.id || skill?.name || displayName);
    const displayKey = value => String(value).trim().normalize('NFKC').toLowerCase();
    if (index.skills.some(item => item !== previous && (item.name === name || displayKey(item.displayName || item.name) === displayKey(displayName)))
      || (!previous && fs.existsSync(path.join(root(), name)))) throw new Error('Skill 名称冲突：已有同名或同存储名称的 Skill，请使用其他名称');
    const entry = await writeSkill(name, displayName, skill?.description, skill?.content, previous?.source || 'user');
    entry.enabled = skill?.enabled == null ? previous?.enabled !== false : skill.enabled !== false;
    index.skills = index.skills.filter(item => item !== previous);
    index.skills.push(entry);
    await saveIndex(index);
    return { id: name, ...entry, content: await fsp.readFile(path.join(root(), name, 'SKILL.md'), 'utf8') };
  });
}
async function deleteSkill(id) {
  await migrateLegacy();
  return transactions.transaction(root(), async () => {
    if (BUILTIN_NAMES.includes(id)) throw new Error('内置 Skill 不能删除');
    const name = assertId(id);
    const index = await loadIndex();
    if (!index.skills.some(item => item.name === name)) throw new Error('Skill 不存在');
    index.skills = index.skills.filter(item => item.name !== name);
    await transactions.writeFile(path.join(root(), name, 'SKILL.md'), null);
    await saveIndex(index);
  }).then(async () => { await fsp.rmdir(path.join(root(), id)).catch(error => { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; }); });
}
async function setSkillEnabled(id, enabled) {
  await migrateLegacy();
  return transactions.transaction(root(), async () => {
    if (BUILTIN_NAMES.includes(id)) throw new Error('内置 Skill 始终启用');
    const name = assertId(id);
    const index = await loadIndex();
    const entry = index.skills.find(item => item.name === name);
    if (!entry) throw new Error('Skill 不存在');
    entry.enabled = enabled === true;
    await saveIndex(index);
    return entry;
  });
}
async function exportSkill(id) { const skill = await getSkill(id); if (!skill) throw new Error('Skill 不存在'); return { schemaVersion: 2, type: 'codex-skill', name: skill.name, displayName: skill.displayName || skill.name, description: skill.description, content: skill.content }; }
async function importSkill(bundle) { if (!bundle || !['codex-skill', 'mana-skill'].includes(bundle.type)) throw new Error('无效 Skill 文件'); return saveSkill({ id: bundle.name || bundle.id, displayName: bundle.displayName || bundle.name || bundle.id, description: bundle.description, content: bundle.content, enabled: true }); }

module.exports = { BUILTIN_NAMES, SCHEMA_VERSION, deleteSkill, exportSkill, getSkill, importSkill, listSkills, migrateLegacy, saveSkill, setSkillEnabled, skillRoots, resolveEnabledSkillPath };
