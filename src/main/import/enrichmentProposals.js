'use strict';
const FIELDS = ['appearance', 'personality', 'background', 'hairColor', 'eyeColor', 'height', 'figure', 'moeTraits', 'quotes'];
const PROTECTED = new Set(['id', 'name', 'schemaVersion', 'sourceWork', 'originalName', 'authorNote', 'authorNotes', 'authorConstraints', '__proto__', 'constructor', 'prototype']);
function correctionField(character, field) {
  return typeof field === 'string' && !field.startsWith('_') && !PROTECTED.has(field) && Object.hasOwn(character, field) && typeof character[field] === 'string';
}
function materialize(character, parsed) {
  const groups = new Map();
  for (const fact of parsed.sourceFacts || []) {
    if (!fact || typeof fact.value !== 'string' || !fact.value.trim() || !Array.isArray(fact.evidence)) throw new Error('联网事实缺少有效内容或依据结构');
    const field = FIELDS.includes(fact.field) ? fact.field : 'background';
    groups.set(field, [...(groups.get(field) || []), fact.value.trim()]);
  }
  if (parsed.corrections !== undefined && !Array.isArray(parsed.corrections)) throw new Error('corrections必须是数组');
  const corrected = new Set();
  const values = {};
  for (const correction of parsed.corrections || []) {
    if (!correctionField(character, correction?.field)) throw new Error('纠正字段必须是原卡已有的普通文本字段，不能修改身份、元数据或作者限制');
    const { field, previousValue, value, evidence } = correction;
    if (previousValue !== character[field]) throw new Error(`纠正基线不匹配：${field}`);
    if (typeof value !== 'string' || !value.trim() || !Array.isArray(evidence) || !evidence.length) throw new Error(`纠正缺少新值或依据：${field}`);
    if (corrected.has(field) || groups.has(field)) throw new Error(`同一字段的补充与纠正有歧义：${field}`);
    corrected.add(field); values[field] = value;
  }
  for (const [field, facts] of groups) {
    const original = typeof character[field] === 'string' || Array.isArray(character[field]) ? character[field] : '';
    const items = [...new Map([...(Array.isArray(original) ? original : [original]), ...facts].filter(value => value !== '').map(value => [JSON.stringify(value), value])).values()];
    values[field] = Array.isArray(original) ? items : items.join('\n');
  }
  const profile = { ...character, ...values };
  if (Array.isArray(parsed.skins) && parsed.skins.length) profile.skins = [...(character.skins || []), ...parsed.skins];
  return { values, profile };
}
module.exports = { FIELDS, correctionField, materialize };
