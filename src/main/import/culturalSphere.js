'use strict';

/**
 * Cultural Sphere Detection — determines which cultural region(s) an
 * original work is most popular in, based on web search results and
 * known IP databases.
 */

const { SOURCES } = require('./searchEngine');

// Known IP → sphere mapping (baked-in for speed, updated via search results)
const KNOWN_IPS = new Map([
  // 碧蓝航线 / Azur Lane — Chinese-developed, popular in CN/JP/KR
  ['azur lane', 'east-asian-cn'],
  ['碧蓝航线', 'east-asian-cn'],
  // 明日方舟 / Arknights
  ['arknights', 'east-asian-cn'],
  ['明日方舟', 'east-asian-cn'],
  // 原神 / Genshin Impact
  ['genshin impact', 'east-asian-cn'],
  ['原神', 'east-asian-cn'],
  // 蔚蓝档案 / Blue Archive — 中文百科以萌娘为主，路由 JP 圈优先萌娘
  ['blue archive', 'east-asian-jp'],
  ['蔚蓝档案', 'east-asian-jp'],
  ['ブルーアーカイブ', 'east-asian-jp'],
  // 绝区零 / 鸣潮
  ['绝区零', 'east-asian-cn'],
  ['zenless zone zero', 'east-asian-cn'],
  ['鸣潮', 'east-asian-cn'],
  ['wuthering waves', 'east-asian-cn'],
  ['崩坏：星穹铁道', 'east-asian-cn'],
  ['崩坏星穹铁道', 'east-asian-cn'],
  // Fate series
  ['fate', 'east-asian-jp'],
  ['fate/stay night', 'east-asian-jp'],
  ['命运之夜', 'east-asian-jp'],
  ['fate/grand order', 'east-asian-jp'],
  // 东方Project / Touhou
  ['touhou', 'east-asian-jp'],
  ['東方', 'east-asian-jp'],
  ['东方project', 'east-asian-jp'],
  ['东方 project', 'east-asian-jp'],
  ['东方幻想乡', 'east-asian-jp'],
  // 舰娘 / Kantai Collection
  ['kantai collection', 'east-asian-jp'],
  ['艦隊これくしょん', 'east-asian-jp'],
  ['舰队collection', 'east-asian-jp'],
  ['舰队收藏', 'east-asian-jp'],
  ['舰队これくしょん', 'east-asian-jp'],
  // 崩坏系列 / Honkai
  ['honkai', 'east-asian-cn'],
  ['崩坏', 'east-asian-cn'],
  // 鬼灭之刃 / Demon Slayer
  ['demon slayer', 'east-asian-jp'],
  ['鬼滅の刃', 'east-asian-jp'],
  ['鬼灭之刃', 'east-asian-jp'],
  // 魔法禁书目录 / A Certain Magical Index
  ['a certain magical index', 'east-asian-jp'],
  ['toaru majutsu no index', 'east-asian-jp'],
  ['魔法禁书目录', 'east-asian-jp'],
  // 葬送的芙莉莲 / Frieren
  ['frieren', 'east-asian-jp'],
  ['frieren: beyond journey\'s end', 'east-asian-jp'],
  ['葬送的芙莉莲', 'east-asian-jp'],
  // 原神 / Genshin
  ['genshin', 'east-asian-cn'],
  // 赛马娘 / Uma Musume
  ['uma musume', 'east-asian-jp'],
  ['ウマ娘', 'east-asian-jp'],
  // 崩坏星穹铁道 / Honkai Star Rail
  ['star rail', 'east-asian-cn'],
  ['星穹铁道', 'east-asian-cn'],
  // 进击的巨人 / Attack on Titan
  ['attack on titan', 'east-asian-jp'],
  ['進撃の巨人', 'east-asian-jp'],
  // 最终幻想 / Final Fantasy
  ['final fantasy', 'east-asian-jp'],
  // 塞尔达 / Zelda
  ['zelda', 'east-asian-jp'],
  ['塞尔达', 'east-asian-jp'],
  // 宝可梦 / Pokemon
  ['pokemon', 'east-asian-jp'],
  ['宝可梦', 'east-asian-jp'],
  // LOL / League of Legends
  ['league of legends', 'global'],
  ['英雄联盟', 'global'],
  // 魔兽世界 / World of Warcraft
  ['world of warcraft', 'western-en'],
  ['魔兽世界', 'western-en'],
  // 哈利波特 / Harry Potter
  ['harry potter', 'western-en'],
  ['哈利波特', 'western-en'],
  // 漫威 / Marvel
  ['marvel', 'western-en'],
  ['漫威', 'western-en'],
  ['marvel comics', 'western-en'],
  ['漫威电影宇宙', 'western-en'],
  // DC
  ['dc comics', 'western-en'],
  ['dc', 'western-en'],
  ['dc宇宙', 'western-en'],
  ['dc漫画', 'western-en'],
  // 黑袍纠察队 / The Boys
  ['the boys', 'western-en'],
  ['黑袍纠察队', 'western-en'],
  // 魔戒 / The Lord of the Rings
  ['the lord of the rings', 'western-en'],
  ['lord of the rings', 'western-en'],
  ['魔戒', 'western-en'],
  ['指环王', 'western-en'],
  // RWBY
  ['rwby', 'western-en'],
  // 星球大战 / Star Wars
  ['star wars', 'western-en'],
  // 巫师 / The Witcher
  ['witcher', 'western-en'],
  ['巫师', 'western-en'],
  // 黑神话悟空 / Black Myth Wukong
  ['black myth', 'east-asian-cn'],
  ['黑神话', 'east-asian-cn'],
]);

// Sphere metadata
const SPHERE_INFO = {
  'east-asian-cn': { label: '东亚（中国）', regions: ['zh-CN', 'zh-TW'] },
  'east-asian-jp': { label: '东亚（日本）', regions: ['ja-JP'] },
  'east-asian-kr': { label: '东亚（韩国）', regions: ['ko-KR'] },
  'western-en': { label: '欧美', regions: ['en-US'] },
  'global': { label: '全球', regions: ['en-US', 'zh-CN', 'ja-JP'] },
};

/**
 * Check known IP database first.
 * @returns {string|null} sphere id or null
 */
function lookupKnown(fanworkName) {
  if (!fanworkName) return null;
  const lower = fanworkName.toLowerCase().trim();
  return KNOWN_IPS.get(lower) || null;
}

async function detectFromWeb(fanworkName, options = {}) {
  const evidence = [];
  try {
    const results = await SOURCES.wikipedia.search(fanworkName, 'en');
    for (const result of results.slice(0, 3)) {
      const text = await SOURCES.wikipedia.fetchPage(result.title, 'en');
      const assessment = await require('./semanticEvidence').assess('识别目标作品的创作来源文化圈，不以改编地/流行地区替代。value限east-asian-cn/east-asian-jp/east-asian-kr/western-en/global', { work: fanworkName }, text, options);
      evidence.push({ title: result.title, url: result.url, assessment });
      if (assessment.status === 'supported' && SPHERE_INFO[assessment.value]) return { sphere: assessment.value, source: 'model-opinion', evidence };
    }
  } catch (error) { evidence.push({ error: error.message }); }
  return { sphere: 'unknown', source: 'unknown', routingPreference: 'global', evidence };
}

/**
 * Determine the cultural sphere of a fanwork.
 * Checks known IP database first, then falls back to web detection.
 *
 * @param {string} fanworkName - the identified original work name
 * @returns {{ sphere: string, source: 'known'|'detected', label: string }}
 */
async function detectSphere(fanworkName, options = {}) {
  // 1. Check known database
  const known = lookupKnown(fanworkName);
  if (known) {
    return { sphere: known, source: 'registry', originStatus: 'unverified', routingPreference: known, label: SPHERE_INFO[known]?.label || known };
  }

  // 2. Try web detection
  const detected = await detectFromWeb(fanworkName, options);
  return { ...detected, label: SPHERE_INFO[detected.sphere]?.label || '未知' };
}

/**
 * Get the recommended search language for a character based on cultural
 * routing. If the work's cultural sphere overlaps with the user's region,
 * use user's language. Otherwise use the sphere's primary language.
 */
function searchLanguage(userLang, sphere) {
  const info = SPHERE_INFO[sphere];
  if (!info) return userLang || 'zh-CN';
  const ur = userLang || 'zh-CN';
  if (info.regions.some((r) => ur.startsWith(r.split('-')[0]))) {
    return ur;
  }
  return info.regions[0] || 'en-US';
}

module.exports = { detectSphere, searchLanguage, lookupKnown, SPHERE_INFO };
