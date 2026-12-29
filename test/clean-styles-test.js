'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createProject } = require('../main/workspace');
const layer = require('../shared/style-layer');

function tmpDir(name) {
  return path.join(os.tmpdir(), `ink-clean-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
}

async function readFile(ws, docPath) {
  return fsp.readFile(path.join(ws.root, ...docPath.split('/')), 'utf8');
}

async function main() {
  const base = tmpDir('clean');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '干净保存测试' });

  const created = await ws.createDoc({ parent: '', name: 'sample.txt', type: 'note', content: 'Hello world.\n' });
  assert(!created.error, `create txt: ${created.error || 'ok'}`);
  const doc = Object.values(ws.manifest.docs).find((item) => item.path === 'sample.txt');
  assert(doc, 'txt doc exists');

  const styles = [{ id: 's1', from: 0, to: 5, style: { color: '#6a6f7a' } }];
  const saved = await ws.writeDoc({ docId: doc.id, content: 'Hello world.\n', styles });
  assert(!saved.error, `save: ${saved.error || 'ok'}`);

  const raw = await readFile(ws, doc.path);
  assert(!raw.includes('<span'), `txt stayed clean, got: ${raw}`);
  assert(!raw.includes('ink:'), `txt has no inline markers, got: ${raw}`);

  const read = await ws.readDoc(doc.id);
  assert.strictEqual(read.content, 'Hello world.\n', 'read content is plain');
  assert(read.styles.length === 1, 'styles read back');
  assert.strictEqual(read.styles[0].style.color, '#6a6f7a', 'style color preserved');

  const edited = await ws.writeDoc({
    docId: doc.id,
    content: 'Hello brave world.\n',
    styles: [
      { id: 's1', from: 0, to: 5, style: { color: '#6a6f7a' } },
      { id: 's2', from: 6, to: 11, style: { 'font-weight': 'bold' } },
    ],
  });
  assert(!edited.error, `edit save: ${edited.error || 'ok'}`);
  const raw2 = await readFile(ws, doc.path);
  assert(!raw2.includes('<span') && !raw2.includes('ink:'), 'edited txt stayed clean');
  const read2 = await ws.readDoc(doc.id);
  assert.strictEqual(read2.content, 'Hello brave world.\n', 'edited content plain');
  assert(read2.styles.length === 2, 'edited styles preserved');

  // Cache writes must carry sidecar styles: a write without an explicit styles
  // array, or an internal content read, must not make the next readDoc forget them.
  const editedNoStyles = await ws.writeDoc({ docId: doc.id, content: 'Hello brave world!\n' });
  assert(!editedNoStyles.error, `edit save without styles: ${editedNoStyles.error || 'ok'}`);
  const readNoStyles = await ws.readDoc(doc.id);
  assert.strictEqual(readNoStyles.content, 'Hello brave world!\n', 'content updated');
  assert.strictEqual(readNoStyles.styles.length, 2, 'styles survive writeDoc without styles');
  const readContent = await ws.readDocContent(doc.id);
  assert.strictEqual(readContent, 'Hello brave world!\n', 'readDocContent returns plain text');
  const readAfterContent = await ws.readDoc(doc.id);
  assert.strictEqual(readAfterContent.styles.length, 2, 'styles survive cached readDocContent');

  await fsp.writeFile(path.join(ws.root, 'sample.txt'), 'Hello external world.\n', 'utf8');
  const external = await ws.externalDoc(doc.id);
  assert(external.exists, 'external change detected');
  assert.strictEqual(external.styles.length, 2, 'externalDoc carries sidecar styles');
  const adopted = await ws.adoptExternalDoc(doc.id);
  assert.strictEqual(adopted.styles.length, 2, 'adoptExternalDoc returns sidecar styles');
  const readAdopted = await ws.readDoc(doc.id);
  assert.strictEqual(readAdopted.content, 'Hello external world.\n', 'adopted external content');
  assert.strictEqual(readAdopted.styles.length, 2, 'styles survive adopting external content');

  const headingDoc = await ws.createDoc({
    parent: '',
    name: 'heading.md',
    type: 'chapter',
    content: '# Old\n\nbody text\n',
  });
  assert(!headingDoc.error, `create heading doc: ${headingDoc.error || 'ok'}`);
  const headingStyles = [{ id: 'h1', from: 0, to: 5, style: { color: '#c8402f' } }];
  await ws.writeDoc({ docId: headingDoc.doc.id, content: '# Old\n\nbody text\n', styles: headingStyles });
  await ws.renameEntry({ docId: headingDoc.doc.id, newName: 'Renamed.md' });
  const renamedRead = await ws.readDoc(headingDoc.doc.id);
  assert(renamedRead.content.startsWith('# Renamed'), 'rename updates heading');
  assert.strictEqual(renamedRead.styles.length, 1, 'styles survive rename heading rewrite');

  const legacy = layer.migrateRichToStyles('<span style="color:#6a6f7a">{Bad thing, inside it.} It was.</span>');
  assert(!legacy.content.includes('<span'), 'migration strips span tags');
  assert(layer.migrateRichToStyles(legacy.content).content === legacy.content, 'migration is stable');
  const migratedSave = await ws.writeDoc({ docId: doc.id, content: legacy.content, styles: legacy.styles });
  assert(!migratedSave.error, `migrated save: ${migratedSave.error || 'ok'}`);
  const raw3 = await readFile(ws, doc.path);
  assert(!raw3.includes('<span') && !raw3.includes('ink:'), 'migrated txt stayed clean');
  const read3 = await ws.readDoc(doc.id);
  assert(read3.styles.length === 1 && read3.styles[0].style.color === '#6a6f7a', 'migrated style restored');

  const mdCreated = await ws.createDoc({ parent: '', name: 'article.md', type: 'chapter', content: '# Title\n\n**bold** text.\n' });
  assert(!mdCreated.error, `create md: ${mdCreated.error || 'ok'}`);
  const mdDoc = Object.values(ws.manifest.docs).find((item) => item.path === 'article.md');
  const mdStyles = [{ id: 'm1', from: 0, to: 7, style: { color: '#c8402f' } }];
  await ws.writeDoc({ docId: mdDoc.id, content: '# Title\n\n**bold** text.\n', styles: mdStyles });
  const copy = await ws.saveStyledCopy(mdDoc.id, {
    content: '# Title\n\n**bold** text.\n',
    styles: mdStyles,
  });
  assert(!copy.error, `styled copy: ${copy.error || 'ok'}`);
  const cleanCopy = await fsp.readFile(copy.cleanPath, 'utf8');
  const styledCopy = await fsp.readFile(copy.styledPath, 'utf8');
  assert(!cleanCopy.includes('**'), 'clean md copy has no bold markers');
  assert(!styledCopy.includes('<span'), 'styled md copy has no html spans');
  assert(styledCopy.includes('**bold**'), 'styled md copy keeps markdown emphasis');
  assert(cleanCopy.includes('Title'), 'clean copy keeps text');

  const txtCopy = await ws.saveStyledCopy(doc.id, {
    content: 'Hello brave world.\n',
    styles: [
      { id: 's1', from: 0, to: 5, style: { color: '#6a6f7a' } },
      { id: 's2', from: 6, to: 11, style: { 'font-weight': 'bold' } },
    ],
  });
  assert(!txtCopy.error, `txt styled copy: ${txtCopy.error || 'ok'}`);
  assert(txtCopy.styledPath.endsWith('.md'), 'txt styled copy should be markdown');
  const txtMd = await fsp.readFile(txtCopy.styledPath, 'utf8');
  assert(!txtMd.includes('<span') && !txtMd.includes('<!doctype html>'), 'txt styled copy must not be html');
  assert(txtMd.includes('**brave**'), 'txt styled copy keeps bold markdown');
  assert(txtMd.includes('Hello ') && txtMd.includes('world.'), 'txt styled copy keeps text');

  await fsp.writeFile(path.join(ws.root, 'article.txt'), 'existing\n', 'utf8');
  const copy2 = await ws.saveStyledCopy(mdDoc.id, {
    content: '# Title\n\n**bold** text.\n',
    styles: mdStyles,
  });
  assert(copy2.cleanPath.endsWith('article (2).txt'), `clean copy avoids overwrite: ${copy2.cleanPath}`);
  const txtCopy2 = await ws.saveStyledCopy(doc.id, { content: 'Hello world.\n', styles });
  assert.strictEqual(txtCopy2.styledPath, txtCopy.styledPath, 'txt styled copy path is stable');

  console.log('CLEAN STYLE TESTS PASSED');
  console.log('  txt clean:', raw.trim());
  console.log('  md clean:', cleanCopy.trim().replace(/\n/g, ' / '));
  console.log('  md styled:', styledCopy.trim().replace(/\n/g, ' / '));
}

main().catch((err) => {
  console.error('CLEAN STYLE TEST FAILED:', err && err.stack ? err.stack : err);
  process.exit(1);
});