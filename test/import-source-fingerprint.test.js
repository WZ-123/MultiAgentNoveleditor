'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mana-source-fingerprint-'));
const previousRoot = process.env.MANA_USER_DATA_ROOT;
process.env.MANA_USER_DATA_ROOT = path.join(root, 'user-data');
const parser = require('../src/main/import/fileParser');
const staging = require('../src/main/import/stagingStorage');
const { ImportSagaService } = require('../src/main/import/importSaga');

test.after(() => {
  fs.rmSync(root, { recursive: true, force: true });
  if (previousRoot === undefined) delete process.env.MANA_USER_DATA_ROOT;
  else process.env.MANA_USER_DATA_ROOT = previousRoot;
});

const HEADER = 'Stable header 稳定的导入预览内容。\n'.repeat(16);
const novel = mark => `${HEADER}The previewed body remains unchanged.\nENDING-${mark}\n`;
const source = name => path.join(root, name);
const write = (file, contents) => fs.promises.writeFile(file, contents);
const contents = project => project.chapters.map(chapter => chapter.content).join('\n');

async function duplicate(file) {
  return (await staging.checkDuplicateImport([file])).isDuplicate;
}

test('real parser staging distinguishes identical bytes from a same-size revised ending', async () => {
  const file = source('real-parser.txt');
  await write(file, novel('A'));
  const parsed = await parser.parseNovelFile(file);
  const result = await new ImportSagaService().start({ filePaths: [file], parsed });
  assert.equal(result.state, 'staged');
  assert.equal(await duplicate(file), true);
  const opened = await staging.getStagingProject(result.importId);
  assert.match(contents(opened), /ENDING-A/);
  await write(file, novel('B'));
  assert.equal(fs.statSync(file).size, Buffer.byteLength(novel('A')));
  assert.ok(Buffer.byteLength(HEADER) > 192);
  assert.equal(await duplicate(file), false);
  assert.match(contents(await staging.getStagingProject(result.importId)), /ENDING-A/);
});

test('parse-preview-start-resume freezes content across mutation and one staging failure', async () => {
  const file = source('frozen-preview.txt');
  await write(file, novel('A'));
  const parsed = await parser.parseNovelFile(file);
  await write(file, novel('B'));
  const failingSaga = new ImportSagaService({
    staging: {
      ...staging,
      createStagingProject: async () => {
        throw Object.assign(new Error('one-time staging failure'), { code: 'EIO' });
      }
    }
  });
  const started = await failingSaga.start({ filePaths: [file], parsed });
  assert.equal(started.state, 'failed');
  assert.equal(started.error.phase, 'parsed');
  const resumed = await new ImportSagaService().resume(started.runId);
  assert.equal(resumed.state, 'staged');
  assert.match(contents(await staging.getStagingProject(resumed.importId)), /ENDING-A/);
  assert.equal(await duplicate(file), false);
  await write(file, novel('A'));
  assert.equal(await duplicate(file), true);
});

test('direct compatibility staging handles unreadable sources and historical weak digests', async () => {
  const missing = source('removed-source.txt');
  await write(missing, novel('A'));
  const parsedMissing = await parser.parseNovelFile(missing);
  await staging.createStagingProject({ sourceFiles: [missing], chapters: parsedMissing.chapters, metadata: parsedMissing.metadata });
  assert.equal(await duplicate(missing), true);
  await fs.promises.unlink(missing);
  assert.equal(await duplicate(missing), false);

  const historical = source('historical-source.txt');
  const bytes = Buffer.from(novel('H'));
  await write(historical, bytes);
  const parsed = await parser.parseNovelFile(historical);
  const staged = await staging.createStagingProject({ sourceFiles: [historical], chapters: parsed.chapters, metadata: parsed.metadata });
  const weak = crypto.createHash('sha256').update(`${historical}:${bytes.length}:${bytes.toString('base64').slice(0, 256)}`).digest('hex');
  const registryPath = path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', 'staging-registry.json');
  const registry = JSON.parse(await fs.promises.readFile(registryPath, 'utf8'));
  registry.projects.find(project => project.id === staged.importId).sourceFingerprint = weak;
  await fs.promises.writeFile(registryPath, JSON.stringify(registry, null, 2));
  const damaged = await staging.createStagingProject({ chapters: [{ title: '', content: novel('D') }] });
  await fs.promises.writeFile(
    path.join(process.env.MANA_USER_DATA_ROOT, 'import-staging', damaged.importId, 'novel.json'),
    '{invalid json'
  );
  const recoverable = await staging.listStagingProjects();
  assert.ok(recoverable.some(project => project.id === staged.importId && project.unclaimed === true));
  assert.ok(recoverable.some(project => project.id === damaged.importId && project.unclaimed !== true));
  const store = new (require('../src/main/import/importRunStore').ImportRunStore)();
  assert.equal(await store.findByImportId(staged.importId), null);
  assert.match(contents(await staging.getStagingProject(staged.importId)), /ENDING-H/);
  await new ImportSagaService().get(staged.importId);
  assert.ok(await store.findByImportId(staged.importId));
  assert.equal((await store.listActive()).filter(run => run.importId === staged.importId).length, 1);
  assert.match(contents(await staging.getStagingProject(staged.importId)), /ENDING-H/);
  assert.equal((await staging.listStagingProjects()).some(project => project.id === staged.importId && project.unclaimed === true), false);
  assert.equal(await duplicate(historical), false);
});

async function epubBuffer(marker) {
  const JSZip = createRequire(require.resolve('epub'))('jszip');
  const zip = new JSZip();
  const date = new Date('2020-01-01T00:00:00Z');
  const add = (name, data) => zip.file(name, data, { date, createFolders: false });
  const chapter = (name, text) => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${name}</title></head><body><p>${text.repeat(5)}</p></body></html>`;
  add('mimetype', 'application/epub+zip');
  add('META-INF/container.xml', '<?xml version="1.0"?><container><rootfiles><rootfile media-type="application/oebps-package+xml" full-path="OEBPS/content.opf"/></rootfiles></container>');
  add('OEBPS/content.opf', `<?xml version="1.0"?>
    <package xmlns="http://www.idpf.org/2007/opf" version="2.0">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:title>Fingerprint EPUB</dc:title><dc:creator>Test</dc:creator>
      </metadata>
      <manifest>
        <item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
        <item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
      </manifest>
      <spine><itemref idref="one"/><itemref idref="two"/></spine>
    </package>`);
  add('OEBPS/one.xhtml', chapter('One', 'Spine chapter one has enough meaningful text for extraction. '));
  add('OEBPS/two.xhtml', chapter('Two', 'Spine chapter two also has enough meaningful text for extraction. '));
  add('OEBPS/unused-metadata.txt', marker);
  for (const [name, entry] of Object.entries(zip.files)) {
    assert.equal(entry.date.getTime(), date.getTime(), `unexpected timestamp for ${name}`);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
}

test('valid EPUB preserves title and spine order while full bytes govern identity', async () => {
  const file = source('spine.epub');
  const original = await epubBuffer('A');
  await write(file, original);
  const parsed = await parser.parseNovelFile(file);
  assert.equal(parsed.metadata.title, 'Fingerprint EPUB');
  const text = parsed.chapters.map(chapter => chapter.content).join('\n');
  assert.ok(text.indexOf('Spine chapter one') >= 0);
  assert.ok(text.indexOf('Spine chapter one') < text.indexOf('Spine chapter two'));
  const started = await new ImportSagaService().start({ filePaths: [file], parsed });
  assert.equal(started.state, 'staged');
  assert.equal(await duplicate(file), true);
  const changed = await epubBuffer('B');
  assert.equal(changed.length, original.length);
  assert.ok(changed.subarray(0, 256).equals(original.subarray(0, 256)));
  assert.equal(changed.equals(original), false);
  await write(file, changed);
  assert.equal(await duplicate(file), false);
});

test('older injected callers without paths or metadata can still stage', async () => {
  const chapters = [{ title: 'Injected', content: 'Preview content supplied by an older caller.' }];
  const direct = await staging.createStagingProject({ chapters });
  assert.match(contents(await staging.getStagingProject(direct.importId)), /Preview content/);
  const result = await new ImportSagaService().start({ parsed: { chapters } });
  assert.equal(result.state, 'staged');
});

test('zero-byte text preserves empty content and changes duplicate identity on one new byte', async () => {
  const file = source('empty-selected.txt');
  await write(file, '');
  const parsed = await parser.parseNovelFile(file);
  assert.equal(parsed.chapters[0].content, '');
  const result = await staging.createStagingProject({
    sourceFiles: [file],
    chapters: parsed.chapters,
    metadata: parsed.metadata,
  });
  const project = await staging.getStagingProject(result.importId);
  assert.equal(project.chapters[0].content, '');
  assert.equal(await duplicate(file), true);
  await write(file, 'x');
  assert.equal(await duplicate(file), false);
});

test('multi-file previews sort content but duplicate identity retains selection order and bytes', async () => {
  const z = source('z-file.txt');
  const a = source('a-file.txt');
  await write(z, 'Z body');
  await write(a, 'A body');
  const parsed = await parser.parseNovelFiles([z, a]);
  assert.deepEqual(parsed.chapters.map(ch => ch.content), ['A body', 'Z body']);
  const reversed = await parser.parseNovelFiles([a, z]);
  assert.deepEqual(reversed.chapters.map(ch => ch.content), ['A body', 'Z body']);
  const result = await new ImportSagaService().start({ filePaths: [z, a], parsed });
  assert.equal(result.state, 'staged');
  assert.equal((await staging.checkDuplicateImport([z, a])).isDuplicate, true);
  assert.equal((await staging.checkDuplicateImport([a, z])).isDuplicate, false);
  await write(z, 'Z bodY');
  assert.equal((await staging.checkDuplicateImport([z, a])).isDuplicate, false);
});

test('edited preview content stages without binding duplicate identity to original bytes', async () => {
  const file = source('edited-preview.txt');
  await write(file, novel('EDITED-PREVIEW'));
  const parsed = await parser.parseNovelFile(file);
  const edited = {
    ...parsed,
    chapters: parsed.chapters.map((chapter, index) => index === 0
      ? { ...chapter, content: `${chapter.content}Edited after preview.` }
      : chapter),
  };
  const result = await new ImportSagaService().start({ filePaths: [file], parsed: edited });
  assert.equal(result.state, 'staged');
  const project = await staging.getStagingProject(result.importId);
  assert.match(contents(project), /Edited after preview\./);
  assert.equal(await duplicate(file), false);
});
test('a caller can edit analysis hints without changing the parsed chapters', async () => {
  const file = source('edited-hints.txt');
  await write(file, novel('hint ending.'));

  const parsed = await parser.parseNovelFile(file);
  const chaptersBeforeMetadataEdit = structuredClone(parsed.chapters);
  const hint = 'Keep the unresolved lighthouse mystery in the analysis.';
  const metadata = { ...parsed.metadata, analysisHints: hint };

  assert.deepEqual(parsed.chapters, chaptersBeforeMetadataEdit);

  const result = await staging.createStagingProject({
    sourceFiles: [file],
    chapters: parsed.chapters,
    metadata,
  });
  const project = await staging.getStagingProject(result.importId);
  assert.ok(project);

  const hintsPath = path.join(
    process.env.MANA_USER_DATA_ROOT,
    'import-staging',
    result.importId,
    'sources',
    'analysis-hints.md',
  );
  const analysisHints = await fs.promises.readFile(hintsPath, 'utf8');

  assert.ok(analysisHints.includes(hint));
  assert.deepEqual(parsed.chapters, chaptersBeforeMetadataEdit);
  assert.equal(await duplicate(file), false);
});
