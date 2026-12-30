'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createProject, VaultWorkspace } = require('../main/workspace');

function tmpDir(name) {
  return path.join(os.tmpdir(), `inkwell-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
}

async function walkFiles(dir) {
  const out = [];
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkFiles(full)));
    else out.push(full);
  }
  return out;
}

async function testNormal() {
  console.log('--- normal workspace ---');
  const base = tmpDir('normal');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '长夜行测试' });
  assert(ws.manifest.docs && Object.keys(ws.manifest.docs).length === 2, 'initial docs');
  const chapter = Object.values(ws.manifest.docs).find((d) => d.type === 'chapter');
  const research = Object.values(ws.manifest.docs).find((d) => d.type === 'research');
  assert(chapter && research, 'chapter and research exist');

  const content1 = '# 第一章 灯下\n\n“你迟到了。”顾青梧说。\n\n沈砚把瞳中环按进掌心。\n';
  await ws.writeDoc({ docId: chapter.id, content: content1 });
  const arch1 = await ws.archiveTerm({
    text: '沈砚',
    sourceDocId: chapter.id,
    sourceLine: 5,
    sourceQuote: '沈砚',
    type: '人物',
    tags: ['主角'],
    description: '主角，瞳中环持有者。',
    researchDocId: research.id,
  });
  assert(!arch1.error && arch1.entity && arch1.mention, 'archive 1');
  assert.strictEqual(arch1.entity.canonical, '沈砚');
  const resContent1 = (await ws.readDoc(research.id)).content;
  assert(resContent1.includes('## 第一章 灯下'), 'chapter heading in research');
  assert(resContent1.includes('<!-- ink:term'), 'term metadata in research');
  assert(resContent1.includes('主角，瞳中环持有者。'), 'description in metadata');

  
  const dup = await ws.archiveTerm({
    text: '沈砚',
    sourceDocId: chapter.id,
    sourceLine: 5,
    sourceQuote: '沈砚',
    researchDocId: research.id,
  });
  assert.strictEqual(dup.duplicate, true, 'duplicate detection');

  
  const ch2 = await ws.createDoc({ parent: '正文/第一卷 雾港', name: '第二章 渡口.md', type: 'chapter', content: '# 第二章 渡口\n\n沈砚在渡口等船。\n' });
  const arch2 = await ws.archiveTerm({
    text: '沈砚',
    sourceDocId: ch2.doc.id,
    sourceLine: 3,
    sourceQuote: '沈砚',
    type: '人物',
    researchDocId: research.id,
  });
  assert.strictEqual(arch2.entity.id, arch1.entity.id, 'same entity across chapters');
  const lib = ws.getLibrary();
  const shen = lib.entities.find((e) => e.id === arch1.entity.id);
  assert.strictEqual(shen.mentionCount, 2, 'mentionCount 2');
  const researchAfter = (await ws.readDoc(research.id)).content;
  assert.strictEqual((researchAfter.match(/^## 第二章 渡口$/gm) || []).length, 1, 'second chapter heading once');
  assert.strictEqual(
    ws.getLibrary().entities.find((e) => e.id === arch1.entity.id).scope,
    'document',
    'archived term defaults to document scope'
  );

  
  const scopedTerm = await ws.archiveTerm({
    text: '渡口',
    sourceDocId: ch2.doc.id,
    sourceLine: 3,
    sourceQuote: '渡口',
    type: '地点',
    researchDocId: research.id,
    scope: 'document',
    scopeOwnerId: ch2.doc.id,
  });
  assert.strictEqual(scopedTerm.entity.scope, 'document', 'scoped archive stored');
  const scopedId = scopedTerm.entity.id;
  let scopedLib = ws.getLibrary().entities.find((e) => e.id === scopedId);
  assert.strictEqual(scopedLib.scope, 'document');
  assert.strictEqual(scopedLib.scopeOwnerId, ch2.doc.id);
  assert.strictEqual(scopedLib.scopeName, '第二章 渡口');
  assert(
    (await ws.readDoc(research.id)).content.includes('"scope":"document"'),
    'scope in term metadata'
  );
  const volumeTitle = ws.manifest.volumes.find((v) => v.id === ch2.doc.volumeId).title;
  const toVolume = await ws.updateEntity({
    id: scopedId,
    scope: 'volume',
    scopeOwnerId: ch2.doc.volumeId,
  });
  assert.strictEqual(toVolume.entity.scope, 'volume');
  scopedLib = ws.getLibrary().entities.find((e) => e.id === scopedId);
  assert.strictEqual(scopedLib.scopeName, volumeTitle, 'volume scope name resolved');
  assert(
    (await ws.readDoc(research.id)).content.includes('"scope":"volume"'),
    'updated scope in term metadata'
  );
  const toWorkspace = await ws.updateEntity({ id: scopedId, scope: 'workspace' });
  assert.strictEqual(toWorkspace.entity.scope, 'workspace');
  assert.strictEqual(toWorkspace.entity.scopeOwnerId, null);
  scopedLib = ws.getLibrary().entities.find((e) => e.id === scopedId);
  assert.strictEqual(scopedLib.scopeName, '长夜行测试', 'workspace scope name resolved');

  
  const legacy = {
    id: 'ent_legacy_scope',
    canonical: '旧词条',
    type: '术语',
    aliases: [],
    description: '',
    tags: [],
    status: 'active',
    redirectId: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  ws.manifest.library.entities.push(legacy);
  const legacyLib = ws.getLibrary().entities.find((e) => e.id === legacy.id);
  assert.strictEqual(legacyLib.scope, 'workspace', 'legacy entity resolves to workspace scope');
  assert.strictEqual(legacyLib.scopeName, '长夜行测试');
  assert.strictEqual(legacy.scope, undefined, 'legacy entity not mutated by getLibrary');
  await assert.rejects(
    () => ws.updateEntity({ id: legacy.id, scope: 'volume', scopeOwnerId: 'vol_missing' }),
    /分卷不存在/,
    'invalid scope owner rejected'
  );
  ws.manifest.library.entities = ws.manifest.library.entities.filter((e) => e.id !== legacy.id);

  
  const e1 = await ws.createEntity({ canonical: '雾港', type: '地点' });
  const e2 = await ws.createEntity({ canonical: '雾港城', type: '地点' });
  assert.strictEqual(e1.entity.scope, 'workspace', 'manual entity defaults to workspace scope');
  await ws.archiveTerm({ text: '雾港城', sourceDocId: chapter.id, sourceLine: 5, sourceQuote: '雾港城', researchDocId: research.id });
  const merged = await ws.mergeEntities({ targetId: e1.entity.id, sourceIds: [e2.entity.id] });
  assert(merged.entity.aliases.includes('雾港城'), 'merged alias');
  assert(merged.merged.includes(e2.entity.id), 'merged source');

  
  const noteRes = await ws.createNote({
    title: '',
    sourceDocId: chapter.id,
    sourceQuote: '沈砚把瞳中环按进掌心。',
    sourceLine: 5,
    targetResearchDocId: research.id,
  });
  assert(noteRes.note && noteRes.note.title === '便签 1', 'note title');
  const researchWithNote = (await ws.readDoc(research.id)).content;
  assert(researchWithNote.includes('## 便签'), 'notes section');
  assert(researchWithNote.includes('【便签 1】'), 'note link');
  const noteDoc = await ws.readDoc(noteRes.note.docId);
  assert(noteDoc.content.includes('沈砚把瞳中环按进掌心'), 'note quote');
  assert(!noteDoc.content.includes('正文草稿'), 'new note body should stay empty for placeholder');
  const blankNote = await ws.createNote({ title: '' });
  const blankNoteDoc = await ws.readDoc(blankNote.note.docId);
  assert.strictEqual(blankNoteDoc.content, `# ${blankNote.note.title}\n\n`, 'blank note only contains title');
  await ws.writeDoc({ docId: noteRes.note.docId, content: '# 镜子里的第七个人\n\n正文草稿\n' });
  const updatedNote = await ws.updateNote({ noteId: noteRes.note.id, title: '镜子里的第七个人', status: 'used', tags: ['伏笔', '卷三'] });
  assert.strictEqual(updatedNote.note.title, '镜子里的第七个人');
  const researchWithRenamed = (await ws.readDoc(research.id)).content;
  assert(researchWithRenamed.includes('【镜子里的第七个人】'), 'note link label updated');

  
  const search = await ws.search({ query: '沈砚', options: { scope: 'all' }, offset: 0, limit: 100 });
  assert(search.total >= 3, 'search total');
  assert(search.hits.some((h) => h.type === 'entity'), 'search entity hit');
  assert(search.hits.some((h) => h.type === 'text' && h.docId === chapter.id), 'search text hit');

  
  const v1 = await ws.createVersion(chapter.id, { label: '投稿版', note: '已发编辑' });
  assert(v1.versions.length >= 1 && v1.versions.some((v) => v.label === '投稿版'), 'version saved');
  await ws.writeDoc({ docId: chapter.id, content: content1 + '\n新增一句。\n' });
  const versions = await ws.listVersions(chapter.id);
  assert(versions.length >= 1, 'version list');
  const restored = await ws.restoreVersion(chapter.id, v1.version.id);
  assert.strictEqual(restored.content, content1, 'restore content');
  const afterRestore = await ws.listVersions(chapter.id);
  assert(afterRestore.some((v) => v.label.startsWith('恢复前自动保存')), 'auto backup before restore');

  
  const originalId = chapter.id;
  const renamed = await ws.renameEntry({ docId: chapter.id, newName: '第一章 灯影.md' });
  assert(ws.manifest.docs[originalId], 'docId survives rename');
  assert(ws.manifest.docs[originalId].path.includes('第一章 灯影.md'), 'path updated');
  const researchAfterRename = (await ws.readDoc(research.id)).content;
  assert(researchAfterRename.includes('## 第一章 灯影'), 'research heading updated after rename');
  const shenAfterRename = ws.getLibrary().entities.find((e) => e.id === arch1.entity.id);
  assert.strictEqual(shenAfterRename.scope, 'document', 'renamed doc keeps document scope');
  assert.strictEqual(shenAfterRename.scopeName, '第一章 灯影', 'scopeName follows doc rename');
  await ws.moveDoc({ docId: chapter.id, targetFolder: '正文/第二卷' });
  assert(ws.manifest.docs[originalId], 'docId survives move');
  assert(ws.manifest.docs[originalId].path.startsWith('正文/第二卷/'), 'path moved');
  const occ = await ws.getOccurrences({ entityId: arch1.entity.id, offset: 0, limit: 50 });
  assert(occ.total >= 2, 'occurrences');

  
  const backupBase = tmpDir('backup');
  await fsp.mkdir(backupBase, { recursive: true });
  const backup = await ws.backupTo(backupBase);
  assert(fs.existsSync(path.join(backup.path, '.inkwell', 'project.json')), 'backup manifest');
  console.log('normal OK', { entities: ws.getLibrary().entities.length, backup: backup.path });

  
  await fsp.rm(base, { recursive: true, force: true });
  await fsp.rm(backupBase, { recursive: true, force: true });
}

async function testVault() {
  console.log('--- vault workspace ---');
  const base = tmpDir('vault');
  await fsp.mkdir(base, { recursive: true });
  const password = 'correct horse battery';
  const ws = await createProject({ mode: 'vault', parentPath: base, name: '瞳中环保险箱', password });
  const root = ws.root;
  const chapter = Object.values(ws.manifest.docs).find((d) => d.type === 'chapter');
  const research = Object.values(ws.manifest.docs).find((d) => d.type === 'research');
  const secret = '“这是只有保险箱才知道的秘密。”沈砚说。';
  await ws.writeDoc({ docId: chapter.id, content: `# 第一章 秘密\n\n${secret}\n` });
  await ws.archiveTerm({
    text: '沈砚',
    sourceDocId: chapter.id,
    sourceLine: 3,
    sourceQuote: '沈砚',
    type: '人物',
    researchDocId: research.id,
  });
  await ws.createNote({ sourceDocId: chapter.id, sourceQuote: '秘密', sourceLine: 3 });
  await ws.createVersion(chapter.id, { label: '初稿', note: '保险箱版本' });
  await ws.saveManifest();

  const diskFiles = await walkFiles(root);
  assert(diskFiles.every((f) => /\.(enc|json)$/.test(f) || f.endsWith('vault.json')), 'only enc/json files');
  let plainFound = false;
  for (const file of diskFiles) {
    const text = await fsp.readFile(file, 'utf8');
    if (text.includes('只有保险箱才知道的秘密') || text.includes('第一章 秘密') || text.includes('沈砚')) {
      plainFound = true;
      console.log('PLAINTEXT FOUND', file);
    }
  }
  assert(!plainFound, 'no plaintext content/title on disk');
  console.log('vault disk files', diskFiles.length, 'all ciphertext');

  const backupBase = tmpDir('vault-backup');
  await fsp.mkdir(backupBase, { recursive: true });
  const backup = await ws.backupTo(backupBase);
  assert(backup.verified === true, 'backup verified');
  assert(fs.existsSync(path.join(backup.path, '.inkwell', 'manifest.enc')), 'backup manifest');

  ws.lock();
  assert.strictEqual(ws.keyHandle, null, 'key cleared');
  const wrong = new VaultWorkspace(root, null);
  let wrongFailed = false;
  try {
    await wrong.unlock('wrong-password');
  } catch (err) {
    wrongFailed = true;
  }
  assert(wrongFailed, 'wrong password rejected');
  const reopened = new VaultWorkspace(root, null);
  await reopened.unlock(password);
  const read = await reopened.readDoc(chapter.id);
  assert(read.content.includes('这是只有保险箱才知道的秘密'), 'vault content intact');
  assert(reopened.getLibrary().entities.some((e) => e.canonical === '沈砚'), 'vault library intact');
  const search = await reopened.search({ query: '秘密', options: { scope: 'all' }, offset: 0, limit: 50 });
  assert(search.total >= 1, 'vault search');
  const versions = await reopened.listVersions(chapter.id);
  assert(versions.some((v) => v.label === '初稿'), 'vault version metadata');
  const version = await reopened.getVersion(chapter.id, versions.find((v) => v.label === '初稿').id);
  assert(version.content.includes('秘密'), 'vault version content');
  console.log('vault OK', { backup: backup.path });

  await fsp.rm(base, { recursive: true, force: true });
  await fsp.rm(backupBase, { recursive: true, force: true });
}

(async () => {
  await testNormal();
  await testVault();
  console.log('ALL BACKEND TESTS PASSED');
})().catch((err) => {
  console.error('TEST FAILED', err);
  process.exit(1);
});
