const DEFAULT_RULE = '第{n}章';
const DEFAULT_SEPARATOR = '：';

export function createChapterNaming(rule, separator) {
  return { rule, separator: separator || DEFAULT_SEPARATOR };
}

// The registry preserves an empty string but discards a malformed config.
export function resolveChapterNaming(config) {
  return typeof config?.rule === 'string'
    ? createChapterNaming(config.rule, config.separator)
    : createChapterNaming(DEFAULT_RULE);
}

// Directory-based display and search default only the missing or empty rule,
// retaining a custom separator even if the template was omitted.
export function resolveDirectoryChapterNaming(config) {
  return createChapterNaming(config?.rule || DEFAULT_RULE, config?.separator);
}

const CN_NUMS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

/**
 * 数字转中文数字（支持 1~99）
 * @param {number} n
 * @returns {string}
 */
export function toChineseNum(n) {
  if (n <= 10) return CN_NUMS[n];
  if (n < 20) return '十' + (n % 10 > 0 ? CN_NUMS[n % 10] : '');
  const tens = Math.floor(n / 10);
  const rem = n % 10;
  return CN_NUMS[tens] + '十' + (rem > 0 ? CN_NUMS[rem] : '');
}

/**
 * 根据命名规则和序号、标题计算章节显示名。
 * @param {string} rule - 如 "第{n}章"、"Chapter {n}"、"第{cn}章"
 * @param {number} seq - 序号（从1开始）
 * @param {string} [separator] - 分隔符，默认 "："
 * @param {string} [title] - 章节标题
 * @returns {string}
 */
export function computeChapterDisplayName(rule, seq, separator, title) {
  const sep = separator || DEFAULT_SEPARATOR;
  let name = rule
    .replace(/\{cn\}/g, toChineseNum(seq))
    .replace(/\{n\}/g, String(seq));
  if (title) name += sep + title;
  return name;
}
