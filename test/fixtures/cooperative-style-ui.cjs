'use strict';
module.exports=async function({win,novel,out,save,shot}){
 const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
 const data=require('../../src/main/store/novelData'),profiles=require('../../src/main/import/styleProfile');
 const js=code=>win.webContents.executeJavaScript(code),sleep=ms=>new Promise(r=>setTimeout(r,ms));
 async function wait(code,label,timeout=30000){const start=Date.now();while(Date.now()-start<timeout){if(await js(code))return;const e=await js("document.querySelector('[data-testid=style-page] [role=status]')?.innerText||''");if(e.includes('失败'))throw Error(e);await sleep(200);}throw Error(label);}
 async function click(selector){await wait(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e&&!e.disabled;})()`,'button '+selector);await js(`document.querySelector(${JSON.stringify(selector)}).click()`);}
 assert.equal(win.isVisible(),false);assert.equal(win.webContents.isAudioMuted(),true);
 await click('button[title="在编辑器中打开文风"]');await click('[data-testid=style-regenerate]');await click('[data-testid=style-sampling-manual]');
 await wait("document.querySelector('[data-style-chapter=\"chapter-000.md\"]')",'sample catalog');
 await js(`document.querySelectorAll('[data-style-chapter]').forEach(e=>{if(e.dataset.styleChapter!=='chapter-000.md'&&e.checked)e.click();})`);
 await click('[data-testid=style-sampling-start]');await shot('full-style-progress');
 await wait("!!document.querySelector('[data-testid=fact-review] select')",'real style candidate',1800000);await shot('full-style-review');
 assert.equal(await data.readStyleMemory(novel.dir),'');
 const reviews=require('../../src/main/import/reviewStore'),review=(await reviews.list(novel.dir)).find(r=>r.kind==='style-regeneration');assert(review);await save('full-style-review.json',review);
 await js(`document.querySelectorAll('[data-testid=fact-review] select').forEach(e=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,'0');e.dispatchEvent(new Event('change',{bubbles:true}));})`);
 await wait("[...document.querySelectorAll('[data-testid=fact-review] button')].some(b=>b.innerText.includes('确认并保存')&&!b.disabled)",'saved decisions');
 await js("[...document.querySelectorAll('[data-testid=fact-review] button')].find(b=>b.innerText.includes('确认并保存')).click()");await wait("!document.querySelector('[data-testid=fact-review]')",'committed review');
 const raw=await data.readStyleMemory(novel.dir),profile=profiles.readProfile(raw);assert.equal(profile.status,'supported');assert(review.sampling.chapters.filter(c=>c.selectedCharacters>0).every(c=>c.name==='chapter-000.md'));
 await fs.writeFile(path.join(out,'full-style.md'),profile.body);await save('full-style-profile.json',profile.profile);
 await wait(`document.querySelector('[data-testid=style-page]')?.innerText.includes(${JSON.stringify(profile.body.slice(0,60))})`,'style readback');assert.ok(!(await js('document.body.innerText')).includes('mana-style-profile-v2:'));await shot('full-style-saved');
 win.webContents.reload();await wait("!!document.querySelector('[data-testid=codex-input]')&&!document.querySelector('[data-testid=codex-input]').disabled",'reload UI');assert.equal(await data.readStyleMemory(novel.dir),raw);
 return {reviewId:review.id,status:'passed',claims:profile.claims.length,sourceHash:profile.profile.sourceHash};
};
