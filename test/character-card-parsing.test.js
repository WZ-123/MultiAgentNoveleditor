#!/usr/bin/env node
'use strict';

const fs = require('node:fs').promises;
const path = require('node:path');

const novelData = require('../src/main/store/novelData');
const { ensureNovelLayout } = require('../src/main/store/paths');

let total = 0;
let failed = 0;

function pass(name, detail) {
  total++;
  console.log(`TEST_PASS ${name}${detail ? ': ' + detail : ''}`);
}

function fail(name, reason) {
  total++;
  failed++;
  console.log(`TEST_FAIL ${name}: ${reason}`);
}

async function main() {
  const root = path.join(__dirname, '..', 'tmp-test-character-card-parsing');
  const novelDir = path.join(root, 'novel');
  await fs.rm(root, { recursive: true, force: true });
  ensureNovelLayout(novelDir);

  try {
    const legacyRaw = {
      schemaVersion: 1,
      id: 'char-mozhzdvn',
      __raw: JSON.stringify({
        id: 'wu-laogou',
        name: '吴老狗',
        role: '反派-厉鬼',
        aliases: ['仙公', '吴老狗', '老登'],
        attributes: {
          外貌: '右脸有烫伤疤，死后化为菌丝血肉鬼体',
          语言特点: '声音像老式收音机，夹杂乱码',
          死亡原因: '被困山庙溶洞一个月后饿死',
        },
        bio: '吴老狗误以为自己得道成仙，自称仙公。楚岚嘲讽他是老登。'
      }) + '}',
      aliases: ['吴老狗'],
      attributes: {
        自称: '仙公',
        现存形态: '寄居山庙菌丝体',
      },
      bio: '吴老狗被楚岚重创但未被彻底消灭。'
    };

    const normalizedLegacy = novelData.normalizeCharacter(legacyRaw);
    if (normalizedLegacy?.name === '吴老狗') {
      pass('legacy_name_from_raw', normalizedLegacy.name);
    } else {
      fail('legacy_name_from_raw', JSON.stringify(normalizedLegacy));
    }

    if (normalizedLegacy?.role === '反派-厉鬼') {
      pass('legacy_role_from_raw', normalizedLegacy.role);
    } else {
      fail('legacy_role_from_raw', JSON.stringify(normalizedLegacy));
    }

    const source = JSON.parse(legacyRaw.__raw.slice(0, -1));
    for (const field of ['appearance', 'personality', 'background', 'quotes']) {
      if (normalizedLegacy[field] === '') pass(`legacy_does_not_infer_${field}`);
      else fail(`legacy_does_not_infer_${field}`, JSON.stringify(normalizedLegacy));
    }
    if (normalizedLegacy.bio === legacyRaw.bio && normalizedLegacy.__raw === legacyRaw.__raw
      && source.attributes.外貌.includes('烫伤疤') && normalizedLegacy.aliases.join() === '吴老狗') pass('legacy_current_fields_and_source_retained');
    else fail('legacy_current_fields_and_source_retained', JSON.stringify(normalizedLegacy));

    await novelData.writeCharacter(novelDir, legacyRaw);
    await novelData.writeCharacter(novelDir, {
      id: 'chu-lan',
      name: '楚岚',
      role: '主角',
      faction: '崂山道门',
      attributes: {
        年龄: '30岁左右',
        职业: '道士 / 前程序员',
        籍贯: '山东青岛',
      },
      bio: '楚岚失业后回家翻出道门典籍，自学驱鬼，还开直播。'
    });

    const listed = await novelData.listCharacters(novelDir);
    const wu = listed.find((item) => item.id === 'char-mozhzdvn');
    const chu = listed.find((item) => item.id === 'chu-lan');

    if (wu?.role === '反派-厉鬼' && wu.bio === legacyRaw.bio && wu.background === '' && wu.__raw === legacyRaw.__raw) {
      pass('list_characters_preserves_current_and_legacy_source');
    } else fail('list_characters_preserves_current_and_legacy_source', JSON.stringify(wu));
    if (chu?.appearance === '' && chu?.background === '' && chu?.attributes.年龄 === '30岁左右' && chu.bio.includes('开直播')) {
      pass('list_characters_preserves_attributes_without_semantic_projection');
    } else fail('list_characters_preserves_attributes_without_semantic_projection', JSON.stringify(chu));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }

  console.log('');
  console.log(`TEST_SUMMARY ${total - failed}/${total} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
