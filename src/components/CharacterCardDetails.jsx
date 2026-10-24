import React from 'react';

const text = value => value != null && typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value ?? '');
const present = value => value != null && value !== '';

function Detail({ field, label, value }) {
  if (!present(value)) return null;
  return (
    <section data-character-field={field} className="min-w-0 space-y-1">
      <h4 className="text-xs font-medium text-gray-300">{label}</h4>
      <p className="character-card-text text-xs leading-relaxed text-gray-400">{text(value)}</p>
    </section>
  );
}

export function CharacterCardDetails({ character: ch }) {
  const attributes = Object.entries(ch.attributes || {}).filter(([key, value]) => key && present(value));
  const relationships = Array.isArray(ch.relationships) ? ch.relationships
    : Object.entries(ch.relationships || {}).map(([name, value]) => value && typeof value === 'object'
      ? { ...value, with: value.with || name } : { with: name, type: value });
  const facts = [['性别', ch.gender], ['年龄', ch.age], ['发色', ch.hairColor], ['瞳色', ch.eyeColor], ['身高', ch.height], ['体型', ch.figure]].filter(([, value]) => present(value));
  return (
    <div className="mt-3 min-w-0 space-y-4">
      <Detail field="aliases" label="别名" value={Array.isArray(ch.aliases) ? ch.aliases.join('、') : ch.aliases} />
      <Detail field="role" label="故事定位" value={ch.role} />
      {facts.length > 0 && (
        <dl className="character-card-facts grid gap-x-4 gap-y-2 text-xs leading-relaxed">
          {facts.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-gray-500">{label}</dt><dd className="character-card-text text-gray-300">{text(value)}</dd></div>)}
        </dl>
      )}
      <Detail field="faction" label="阵营/组织" value={ch.faction} />
      <Detail field="sourceWork" label="原作" value={ch.sourceWork} />
      <Detail field="originalName" label="原作官方姓名" value={ch.originalName} />
      <Detail field="appearance" label="外貌" value={ch.appearance} />
      <Detail field="personality" label="性格" value={ch.personality} />
      <Detail field="background" label="背景" value={ch.background} />
      <Detail field="authorConstraints" label="作者限制（导入原文）" value={Array.isArray(ch._importAuthorConstraints) ? ch._importAuthorConstraints.join("\n") : undefined} />
      <Detail field="moeTraits" label="萌点/特征" value={ch.moeTraits} />
      <Detail field="quotes" label="代表台词" value={ch.quotes} />
      <Detail field="storyArc" label="剧情作用/角色弧" value={ch.storyArc} />
      {ch.bio !== ch.background && <Detail field="bio" label="完整档案/备注" value={ch.bio} />}
      {relationships.length > 0 && (
        <section data-character-field="relationships" className="min-w-0 space-y-2">
          <h4 className="text-xs font-medium text-gray-300">角色关系</h4>
          {relationships.map((relationship, index) => (
            <div key={index} className="min-w-0 space-y-1 rounded border border-vscode-panel-border p-3">
              <div className="character-card-text text-xs font-medium text-gray-300">{text(relationship.with)}</div>
              <p className="character-card-text text-xs leading-relaxed text-gray-400">{text(relationship.type || relationship.summary)}</p>
            </div>
          ))}
        </section>
      )}
      {Array.isArray(ch.skins) && ch.skins.length > 0 && (
        <section data-character-field="skins" className="min-w-0 space-y-2">
          <h4 className="text-xs font-medium text-gray-300">皮肤/形态</h4>
          {ch.skins.map((skin, index) => (
            <div key={index} className="min-w-0 space-y-3 rounded border border-vscode-panel-border p-3">
              <div className="character-card-text text-xs font-medium text-gray-200">{text(skin.name)}</div>
              <Detail label="服装/外观" value={skin.outfit} />
              <Detail label="适用场景" value={skin.scenario} />
              <Detail label="故事背景" value={skin.story} />
              <Detail label="代表台词" value={skin.quotes} />
            </div>
          ))}
        </section>
      )}
      {attributes.length > 0 && (
        <section data-character-field="attributes" className="min-w-0 space-y-2">
          <h4 className="text-xs font-medium text-gray-300">自定义细节</h4>
          {attributes.map(([key, value]) => (
            <div key={key} className="min-w-0 space-y-1 rounded border border-vscode-panel-border p-3">
              <div className="character-card-text text-xs font-medium text-gray-300">{key}</div>
              <p className="character-card-text text-xs leading-relaxed text-gray-400">{text(value)}</p>
            </div>
          ))}
        </section>
      )}
      {ch._enrichmentStatus && <Detail field="enrichmentStatus" label="补全状态" value={ch._enrichmentStatus === 'success' ? '已补全' : ch._enrichmentStatus === 'extract-empty' ? '页面无角色信息' : ch._enrichmentStatus} />}
    </div>
  );
}
