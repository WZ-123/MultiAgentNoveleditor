'use strict';
const assert=require('node:assert/strict');
const compact=value=>value.replace(/\s+/gu,' ').trim();
module.exports=function assertSourceParagraphs(source,readback) {
  const paragraphs=source.replace(/\r\n/g,'\n').split(/\n[\t ]*\n(?:[\t ]*\n)*/u).map(compact).filter(Boolean);
  assert.ok(paragraphs.length,'source must contain complete paragraphs');
  const text=compact(readback);let cursor=0;
  for(const [index,paragraph]of paragraphs.entries()) {
    const offset=text.indexOf(paragraph,cursor);
    assert.ok(offset>=cursor,`original paragraph ${index+1}/${paragraphs.length} is missing, changed, split or reordered: ${paragraph.slice(0,120)}`);
    cursor=offset+paragraph.length;
  }
  return paragraphs.length;
};
