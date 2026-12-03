'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const store = require('../src/main/store/skills');
const { CodexSessionService } = require('../src/main/codex-runtime/codexSessionService');
const { CodexProcessManager } = require('../src/main/codex-runtime/processManager');
const { developmentCacheRoot } = require('../src/main/codex-runtime/runtimeManifest');

test('existing clients sync changed configuration, retry failures and preserve resident threads', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-skill-sync-'));
  process.env.MANA_USER_DATA_ROOT = root;
  const service = new CodexSessionService();
  let nativeSkills = [], calls = [], fail = false;
  const client = { closed: false, async request(method, params) {
    calls.push(method);
    if (fail) throw new Error('injected sync failure');
    if (method === 'skills/extraRoots/set') return {};
    if (method === 'skills/list') {
      const current = await store.listSkills();
      nativeSkills = current.map(s => ({ name: s.name, enabled: nativeSkills.find(n => n.name === s.name)?.enabled ?? true }));
      return { data: [{ skills: nativeSkills.map(s => ({ ...s })) }] };
    }
    if (method === 'skills/config/write') { nativeSkills.find(s => s.name === params.name).enabled = params.enabled; return {}; }
    throw new Error(method);
  } };
  service.processManager = { client, runDirectory: root, start: async () => client, stop: async () => {} };
  try {
    const skill = await store.saveSkill({ id: 'sync', content: 'original' });
    await service._initializeProcessClient();
    service.knownThreads.add('resident');
    calls = [];
    await store.setSkillEnabled(skill.id, false);
    await service._initializeProcessClient();
    assert.equal(nativeSkills.find(s => s.name === skill.id).enabled, false);
    assert.equal(calls.includes('skills/config/write'), true);
    assert.equal(service.knownThreads.has('resident'), true);
    await store.setSkillEnabled(skill.id, true);
    fail = true;
    await assert.rejects(service._initializeProcessClient(), /injected sync failure/);
    fail = false;
    await service._initializeProcessClient();
    assert.equal(nativeSkills.find(s => s.name === skill.id).enabled, true);
    calls = [];
    await service._initializeProcessClient();
    assert.deepEqual(calls, []);
    await store.saveSkill({ ...skill, originalId: skill.id, content: 'edited' });
    await service._initializeProcessClient();
    assert.equal(calls.includes('skills/list'), true);
    const file = path.join(root, 'codex-home/skills', skill.id, 'SKILL.md');
    const valid = await fs.readFile(file, 'utf8');
    await fs.rm(file);
    await assert.rejects(service._initializeProcessClient(), /正文.*mana-user-sync|mana-user-sync.*正文/u);
    await store.setSkillEnabled(skill.id, false);
    await service._initializeProcessClient();
    assert.equal(nativeSkills.find(s => s.name === skill.id).enabled, false);
    await fs.writeFile(file, valid);
    await store.setSkillEnabled(skill.id, true);
    await service._initializeProcessClient();
    assert.equal(nativeSkills.find(s => s.name === skill.id).enabled, true);
    calls = [];
    await store.deleteSkill(skill.id);
    await service._initializeProcessClient();
    assert.equal(nativeSkills.some(s => s.name === skill.id), false);
  } finally { await service.dispose(); await fs.rm(root, { recursive: true, force: true }); }
});

test('real App Server discovers valid YAML, updates existing client, removes deleted Skills and reloads after restart', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mana-skills-native-'));
  process.env.MANA_USER_DATA_ROOT = root;
  const service = new CodexSessionService();
  const manager = new CodexProcessManager({ runtimeRoot: path.join(developmentCacheRoot(), 'staging') });
  service.processManager = manager;
  const list = async () => (await manager.client.request('skills/list', { cwds: [manager.runDirectory], forceReload: true })).data.flatMap(group => group.skills || []);
  try {
    const skill = await store.saveSkill({ id: 'native-yaml', description: '用途: 检查 "大纲" # 说明\n第二行 🌊', content: '正文保真\n' });
    await service._initializeProcessClient();
    assert.equal((await list()).find(s => s.name === skill.id).enabled, true);
    await store.setSkillEnabled(skill.id, false);
    await service._initializeProcessClient();
    assert.equal((await list()).find(s => s.name === skill.id).enabled, false);
    await store.saveSkill({ ...skill, originalId: skill.id, description: '新版: 说明', enabled: true });
    await service._initializeProcessClient();
    const updated = (await list()).find(s => s.name === skill.id);
    assert.equal(updated.enabled, true);
    assert.equal(updated.description, '新版: 说明');
    await manager.stop();
    await service._initializeProcessClient();
    assert.equal((await list()).find(s => s.name === skill.id).enabled, true);
    // A corrupt external file must fail startup synchronization, with a retry after repair.
    const file = path.join(root, 'codex-home/skills', skill.id, 'SKILL.md');
    const valid = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, '---\nname: broken\ndescription: 用途: 检查\n---\n正文');
    await assert.rejects(service._initializeProcessClient(), /Skill 原生/);
    await fs.writeFile(file, valid);
    await service._initializeProcessClient();
    await store.setSkillEnabled(skill.id, false);
    await fs.rm(file);
    await service._initializeProcessClient();
    assert.equal((await store.listSkills()).find(s => s.name === skill.id).enabled, false);
    await fs.writeFile(file, valid);
    await service._initializeProcessClient();
    assert.equal((await list()).find(s => s.name === skill.id).enabled, false);
    await store.deleteSkill(skill.id);
    await service._initializeProcessClient();
    assert.equal((await list()).some(s => s.name === skill.id), false);
    console.log('real App Server Skill discovery/enable/disable/edit/restart/error/retry/disabled-missing/delete: passed');
  } finally { await service.dispose(); await fs.rm(root, { recursive: true, force: true }); }
});
