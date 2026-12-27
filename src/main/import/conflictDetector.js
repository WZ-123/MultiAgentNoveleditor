'use strict';

/**
 * Conflict Detector — compares staging (imported) project data with
 * an existing novel project and grades conflicts by severity.
 *
 * Severity levels:
 *   - critical:   Same named entity with contradictory core attributes
 *   - normal:     Same named entity with supplementary differences
 *   - minor:      Similar named entities or style differences
 *
 * detectConflicts(staging, existingNovelDir) -> { conflicts: [...], summary: {...} }
 */

const path = require('node:path');
const fs = require('node:fs').promises;
const { novelPaths } = require('../store/paths');
const { listCharacterFiles } = require('../store/entityIdentity');
const { readJson } = require('../store/jsonStore');

function editDistance(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

function similarity(a, b) {
  const d = editDistance(a, b);
  const maxLen = Math.max(a.length, b.length);
  return maxLen === 0 ? 1 : 1 - d / maxLen;
}

// ---------- Character conflict detection ----------

function byteDifference(local, imported, label) {
  if (!local || !imported || JSON.stringify(local) === JSON.stringify(imported)) return null;
  return { severity: 'minor', classification: 'byte-difference', semanticStatus: 'unverified', reason: `${label}内容字节不同，尚未判断等义或矛盾，请审阅完整内容` };
}
function gradeCharacterConflict(localChar, importedChar) {
  if (localChar.id && importedChar.id && localChar.id === importedChar.id) return byteDifference(localChar, importedChar, '同 ID 角色');
  if (_name(localChar.name) === _name(importedChar.name)) return { severity: 'minor', classification: 'identity-candidate', semanticStatus: 'unverified', reason: '同名仅是身份匹配线索，默认保留为不同角色，请确认身份' };
  return null;
}
function _name(value) { return String(value || '').normalize('NFKC').trim().toLowerCase(); }
function gradeWorldConflict(local, imported) { return byteDifference(local, imported, '世界观'); }
function gradePlacesConflict(local = [], imported = []) {
  const differences = [];
  for (const lp of local) for (const ip of imported) {
    if ((lp.id && lp.id === ip.id) || (_name(lp.name) && _name(lp.name) === _name(ip.name))) {
      const difference = byteDifference(lp, ip, `地点「${ip.name}」`);
      if (difference) differences.push({ ...difference, localContent: JSON.stringify(lp), importedContent: JSON.stringify(ip) });
    }
  }
  return differences;
}
function gradeOutlineConflict(local, imported) { const difference = byteDifference(local, imported, '大纲'); return difference ? [difference] : []; }
function gradeStyleConflict(local, imported) { const difference = byteDifference(local, imported, '文风'); return difference ? [difference] : []; }

// ---------- Load existing novel data ----------

async function loadLocalChapterOutline(novelDir) {
  const np = novelPaths(novelDir);
  let outlineText = '';
  try {
    const files = await fs.readdir(np.outlines);
    for (const f of files.sort()) {
      if (f.endsWith('.md')) {
        outlineText += await fs.readFile(path.join(np.outlines, f), 'utf8') + '\n';
      }
    }
  } catch { /* ignore */ }
  return outlineText;
}

async function loadLocalCharacters(novelDir) {
  const np = novelPaths(novelDir);
  const files = await listCharacterFiles(novelDir);
  try {
    const cards = [];
    for (const name of files) {
      const card = await readJson(path.join(np.characters, name), null);
      if (card && typeof card === 'object' && !Array.isArray(card)) cards.push(card);
    }
    return cards;
  } catch { return []; }
}

async function loadLocalWorld(novelDir) {
  const np = novelPaths(novelDir);
  let lore = '';
  let places = [];
  try {
    lore = await fs.readFile(path.join(np.world, 'lore.md'), 'utf8');
  } catch { /* ignore */ }
  try {
    const placesData = await readJson(path.join(np.world, 'places.json'), { places: [] });
    places = placesData.places || [];
  } catch { /* ignore */ }
  return { lore, places };
}

async function loadLocalStyle(novelDir) {
  const np = novelPaths(novelDir);
  try {
    return await fs.readFile(path.join(np.style, 'memory.md'), 'utf8');
  } catch { return ''; }
}

// ---------- Main detection function ----------

async function detectConflicts(stagingProject, novelDir) {
  const conflicts = [];

  // 1. Character conflicts
  if (stagingProject.characters?.length > 0) {
    const localChars = await loadLocalCharacters(novelDir);
    for (const importedChar of stagingProject.characters) {
      for (const localChar of localChars) {
        const conflict = gradeCharacterConflict(localChar, importedChar);
        if (conflict) {
          conflicts.push({
            type: 'character',
            ...conflict,
            reason: conflict.reason,
            importedTarget: importedChar.name || importedChar.id,
            localTarget: localChar.name || localChar.id,
            importedContent: JSON.stringify(importedChar, null, 2),
            localContent: JSON.stringify(localChar, null, 2),
          });
        }
      }
    }
  }

  // 2. World conflicts
  const localWorld = await loadLocalWorld(novelDir);
  if (stagingProject.world?.lore || stagingProject.world?.places?.length > 0) {
    const loreConflict = gradeWorldConflict(localWorld.lore, stagingProject.world.lore);
    if (loreConflict) {
      conflicts.push({
        type: 'world',
        ...loreConflict,
        reason: loreConflict.reason,
        importedTarget: '世界观设定',
        localTarget: '世界观设定',
        importedContent: stagingProject.world.lore || '',
        localContent: localWorld.lore,
      });
    }

    const placeConflicts = gradePlacesConflict(localWorld.places, stagingProject.world.places || []);
    for (const pc of placeConflicts) {
      conflicts.push({
        type: 'world',
        ...pc,
        reason: pc.reason,
        detail: pc.detail,
        importedTarget: '地点',
        localTarget: '地点',
        importedContent: pc.importedContent,
        localContent: pc.localContent,
      });
    }
  }

  // 3. Outline conflicts
  const localOutline = await loadLocalChapterOutline(novelDir);
  if (stagingProject.outline) {
    const outlineConflicts = gradeOutlineConflict(localOutline, stagingProject.outline);
    for (const oc of outlineConflicts) {
      conflicts.push({
        type: 'outline',
        ...oc,
        reason: oc.reason,
        importedTarget: '大纲',
        localTarget: '大纲',
        importedContent: stagingProject.outline,
        localContent: localOutline,
      });
    }
  }

  // 4. Style conflicts
  const localStyle = await loadLocalStyle(novelDir);
  if (stagingProject.styleMemory) {
    const styleConflicts = gradeStyleConflict(localStyle, stagingProject.styleMemory);
    for (const sc of styleConflicts) {
      conflicts.push({
        type: 'style',
        ...sc,
        reason: sc.reason,
        importedTarget: '文风',
        localTarget: '文风',
        importedContent: stagingProject.styleMemory,
        localContent: localStyle,
      });
    }
  }

  // Structural differences are review tasks. A separate model opinion may
  // describe equivalence or contradiction, without becoming a save decision.
  let assessed = 0;
  for (const conflict of conflicts) {
    if (assessed >= 8) { conflict.semanticStatus ||= 'unverified'; continue; }
    if (conflict.classification !== 'byte-difference') continue;
    assessed++;
    const source = `现有版本：\n${conflict.localContent}\n导入版本：\n${conflict.importedContent}`;
    const assessment = await require('./semanticEvidence').assess('比较同一资源两个版本的语义。等义用equivalent，明确互斥用contradicted，补充差异用different，不能确定用unknown。', { resource: conflict.type }, source);
    conflict.semanticAssessment = assessment;
    conflict.semanticStatus = assessment.status;
    if (assessment.status === 'contradicted') { conflict.classification = 'model-reported-contradiction'; conflict.severity = 'normal'; }
    if (assessment.status === 'equivalent') conflict.classification = 'model-reported-equivalence';
  }

  // Summary
  const summary = { critical: 0, normal: 0, minor: 0, total: 0 };
  for (const c of conflicts) {
    if (c.severity === 'critical') summary.critical++;
    else if (c.severity === 'normal') summary.normal++;
    else summary.minor++;
  }
  summary.total = conflicts.length;

  return { conflicts, summary };
}

module.exports = { detectConflicts, gradeCharacterConflict, gradeWorldConflict, gradePlacesConflict, gradeOutlineConflict, gradeStyleConflict };
