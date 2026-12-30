'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createProject, NormalWorkspace, VaultWorkspace } = require('../main/workspace');
const { runTextJob } = require('../main/text-service');

function tmpDir(name) {
  return path.join(
    os.tmpdir(),
    `inkwell-sprint1-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`
  );
}

async function walkFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkFiles(full)));
    else out.push(full);
  }
  return out;
}

async function assertNoPlaintext(root, secrets) {
  for (const file of await walkFiles(root)) {
    let text = '';
    try {
      text = await fsp.readFile(file, 'utf8');
    } catch (_) {
      continue;
    }
    for (const secret of secrets) {
      assert(!text.includes(secret), `plaintext leaked in ${file}: ${secret}`);
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function testChapterOrderAndMove() {
  console.log('--- U-02 章节顺序 / 跨卷移动 ---');
  const base = tmpDir('chapter');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '排序测试' });
  const root = ws.root;
  const vol1 = Object.values(ws.manifest.docs).find((doc) => doc.type === 'chapter').volumeId;
  const vol2 = (await ws.createVolume({ name: '第二卷' })).volume.id;
  const vol3 = (await ws.createVolume({ name: '第三卷' })).volume.id;
  const first = ws.chapterListSorted()[0];
  const a = (await ws.createDoc({ parent: '正文/第一卷', name: 'A.md', type: 'chapter', content: '# A\n\n甲章 沈砚。\n' })).doc;
  const b = (await ws.createDoc({ parent: '正文/第一卷', name: 'B.md', type: 'chapter', content: '# B\n\n乙章。\n' })).doc;
  const c = (await ws.createDoc({ parent: '正文/第二卷', name: 'C.md', type: 'chapter', content: '# C\n\n丙章。\n' })).doc;
  const d = (await ws.createDoc({ parent: '正文/第二卷', name: 'D.md', type: 'chapter', content: '# D\n\n丁章。\n' })).doc;

  assert.strictEqual(ws.manifest.orderMode, 'auto', 'starts auto');
  const initial = ws.chapterListSorted().map((doc) => doc.id);
  assert(initial.includes(first.id) && initial.includes(a.id), 'all chapters present');

  
  const reordered = [b.id, a.id, ...initial.filter((id) => id !== a.id && id !== b.id)];
  await ws.setManualOrder(reordered);
  assert.strictEqual(ws.manifest.orderMode, 'manual', 'manual mode after reorder');
  assert.deepStrictEqual(ws.chapterListSorted().map((doc) => doc.id), reordered, 'order in memory');

  
  const reopened = new NormalWorkspace(root, null);
  await reopened.open();
  assert.strictEqual(reopened.manifest.orderMode, 'manual', 'manual survives reopen');
  assert.deepStrictEqual(reopened.chapterListSorted().map((doc) => doc.id), reordered, 'order survives reopen');

  
  const newVolumeChapter = (
    await reopened.createDoc({
      parent: '正文/第一卷',
      name: '新章.md',
      type: 'chapter',
      content: '# 新章\n\n新内容。\n',
    })
  ).doc;
  const vol1List = reopened.volumeChapterList(vol1);
  assert.strictEqual(vol1List[vol1List.length - 1].id, newVolumeChapter.id, 'new chapter at volume end');
  assert.notStrictEqual(
    reopened.chapterListSorted().filter((doc) => doc.volumeId === vol1).pop().id,
    first.id,
    'new chapter did not go to global end'
  );

  
  const orderBeforeRename = newVolumeChapter.order;
  await reopened.renameEntry({ docId: newVolumeChapter.id, newName: '新章改名.md' });
  assert.strictEqual(reopened.manifest.docs[newVolumeChapter.id].order, orderBeforeRename, 'rename keeps order');
  assert.strictEqual(reopened.manifest.orderMode, 'manual', 'rename keeps manual mode');
  await reopened.reorderStructure();
  assert.strictEqual(reopened.manifest.orderMode, 'manual', 'auto reorder does not override manual');

  
  await assert.rejects(
    () => reopened.setManualOrder(reordered.slice(1)),
    /章节顺序不完整/,
    'missing id rejected'
  );
  await assert.rejects(
    () => reopened.setManualOrder([...reordered, reordered[0]]),
    /重复/,
    'duplicate id rejected'
  );
  await assert.rejects(() => reopened.setManualOrder([1, 2, 3]), /格式错误/, 'non-string id rejected');

  
  const research = Object.values(reopened.manifest.docs).find((doc) => doc.type === 'research');
  const archived = await reopened.archiveTerm({
    text: '沈砚',
    sourceDocId: a.id,
    sourceLine: 3,
    sourceQuote: '沈砚',
    researchDocId: research.id,
  });
  assert(!archived.error, 'archive term');
  const version = await reopened.createVersion(a.id, { label: '移动前版本' });
  const note = await reopened.createNote({
    title: '移动便签',
    sourceDocId: a.id,
    sourceQuote: '甲章 沈砚。',
    sourceLine: 3,
  });
  const moved = await reopened.moveChapter({ docId: a.id, targetVolumeId: vol2, targetIndex: 0 });
  assert(!moved.error, 'move chapter');
  assert.strictEqual(reopened.manifest.docs[a.id].id, a.id, 'docId survives move');
  assert(reopened.manifest.docs[a.id].path.startsWith('正文/第二卷/'), 'path moved to volume folder');
  assert.strictEqual(reopened.manifest.docs[a.id].volumeId, vol2, 'volumeId updated');
  assert.strictEqual(reopened.volumeChapterList(vol2)[0].id, a.id, 'inserted at target index 0');
  const researchAfter = (await reopened.readDoc(research.id)).content;
  assert(researchAfter.includes('## A'), 'research heading kept');
  const chapterBlock = researchAfter.match(/<!-- ink:chapter (\{.*?\}) -->/g) || [];
  assert(
    chapterBlock.some((line) => {
      try {
        return JSON.parse(line.replace(/^<!-- ink:chapter /, '').replace(/ -->$/, '')).volumeId === vol2;
      } catch (_) {
        return false;
      }
    }),
    'research volumeId updated'
  );
  assert(
    (await reopened.listVersions(a.id)).some((item) => item.label === '移动前版本'),
    'versions survive move'
  );
  assert.strictEqual(
    reopened.manifest.notes.find((item) => item.id === note.note.id).sourceDocId,
    a.id,
    'note source survives move'
  );
  const search = await reopened.search({ query: '甲章 沈砚', options: { scope: 'all' }, offset: 0, limit: 20 });
  assert(search.total >= 1, 'search finds moved chapter');
  const occurrences = await reopened.getOccurrences({ entityId: archived.entity.id, offset: 0, limit: 20 });
  assert(occurrences.total >= 1, 'occurrences find moved chapter');

  
  const undone = await reopened.moveChapter(moved.undo);
  assert(!undone.error, 'undo move');
  assert(reopened.manifest.docs[a.id].path.startsWith('正文/第一卷/'), 'undo restores path');
  assert.strictEqual(reopened.manifest.docs[a.id].volumeId, vol1, 'undo restores volume');

  
  const conflictSource = (
    await reopened.createDoc({ parent: '正文/第一卷', name: '冲突章.md', type: 'chapter', content: '# 冲突章\n\n来源。\n' })
  ).doc;
  const conflictTarget = (
    await reopened.createDoc({ parent: '正文/第三卷', name: '冲突章.md', type: 'chapter', content: '# 冲突章\n\n目标。\n' })
  ).doc;
  const conflictMove = await reopened.moveChapter({
    docId: conflictSource.id,
    targetVolumeId: vol3,
    targetIndex: null,
  });
  assert(!conflictMove.error, 'conflict move');
  assert(conflictMove.renamedTo, 'conflict auto-renamed');
  assert.notStrictEqual(reopened.manifest.docs[conflictSource.id].path, reopened.manifest.docs[conflictTarget.id].path);
  assert.strictEqual(reopened.manifest.docs[conflictTarget.id].path, '正文/第三卷/冲突章.md', 'existing not overwritten');

  
  const renameVolume = (await reopened.createVolume({ name: '改名卷' })).volume;
  const renameChapter = (await reopened.createDoc({
    parent: '正文/改名卷',
    name: '改名章.md',
    type: 'chapter',
    content: '# 改名章\n\n内容。\n',
  })).doc;
  await reopened.renameEntry({ folderPath: '正文/改名卷', newName: '改名卷新' });
  const renamedVolume = reopened.manifest.volumes.find((volume) => volume.id === renameVolume.id);
  assert(renamedVolume, 'volume survives folder rename');
  assert.strictEqual(renamedVolume.title, '改名卷新', 'volume title follows folder rename');
  assert.strictEqual(renamedVolume.folder, '正文/改名卷新', 'volume folder follows rename');
  assert.strictEqual(reopened.manifest.docs[renameChapter.id].volumeId, renameVolume.id, 'chapter keeps volumeId');

  
  assert.strictEqual(reopened.chapterListSorted().length, 9, 'all chapters accounted');
  console.log('U-02 normal OK', { chapters: reopened.chapterListSorted().length });

  
  const vaultBase = tmpDir('vault-move');
  await fsp.mkdir(vaultBase, { recursive: true });
  const vault = await createProject({
    mode: 'vault',
    parentPath: vaultBase,
    name: '移动保险箱',
    password: 'correct horse battery',
  });
  const vaultRoot = vault.root;
  const vaultChapter = Object.values(vault.manifest.docs).find((doc) => doc.type === 'chapter');
  const vaultVol2 = (await vault.createVolume({ name: '第二卷' })).volume.id;
  await vault.writeDoc({ docId: vaultChapter.id, content: '# 第一章\n\n保险箱移动内容。\n' });
  const vaultMoved = await vault.moveChapter({
    docId: vaultChapter.id,
    targetVolumeId: vaultVol2,
    targetIndex: null,
  });
  assert(!vaultMoved.error, 'vault move');
  assert.strictEqual(vault.manifest.docs[vaultChapter.id].volumeId, vaultVol2, 'vault volume changed');
  assert(fs.existsSync(path.join(vaultRoot, '.inkwell', 'docs', `${vaultChapter.id}.enc`)), 'vault enc intact');
  vault.lock();
  const vaultReopened = new VaultWorkspace(vaultRoot, null);
  await vaultReopened.unlock('correct horse battery');
  assert.strictEqual(vaultReopened.manifest.docs[vaultChapter.id].volumeId, vaultVol2, 'vault move survives unlock');
  assert((await vaultReopened.readDoc(vaultChapter.id)).content.includes('保险箱移动内容'), 'vault content intact');
  console.log('U-02 vault OK');

  await fsp.rm(base, { recursive: true, force: true });
  await fsp.rm(vaultBase, { recursive: true, force: true });
}

async function testTrashNormal() {
  console.log('--- T-12 回收站（普通工作区） ---');
  const base = tmpDir('trash-normal');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '回收站测试' });
  const root = ws.root;
  const chapter = Object.values(ws.manifest.docs).find((doc) => doc.type === 'chapter');
  const research = Object.values(ws.manifest.docs).find((doc) => doc.type === 'research');
  const chapterContent = '# 第一章 回收\n\n“这段话会回来。”沈砚说。\n';
  await ws.writeDoc({ docId: chapter.id, content: chapterContent });
  const archived = await ws.archiveTerm({
    text: '沈砚',
    sourceDocId: chapter.id,
    sourceLine: 3,
    sourceQuote: '沈砚',
    researchDocId: research.id,
  });
  const version = await ws.createVersion(chapter.id, { label: '回收前版本' });
  const note = await ws.createNote({
    title: '回收便签',
    sourceDocId: chapter.id,
    sourceQuote: '这段话会回来。',
    sourceLine: 3,
    targetResearchDocId: research.id,
  });
  const researchBefore = (await ws.readDoc(research.id)).content;
  assert(researchBefore.includes(note.note.id), 'note link exists before delete');

  
  const deleted = await ws.deleteEntry({ docId: chapter.id });
  assert(deleted.trashId, 'delete returns trash id');
  assert(!ws.manifest.docs[chapter.id], 'doc removed from manifest');
  let items = (await ws.listTrash()).items;
  assert(items.length >= 1, 'trash list has item');
  const chapterItem = items.find((item) => item.entries.some((entry) => entry.docId === chapter.id));
  assert(chapterItem, 'chapter trash item');
  assert.strictEqual(chapterItem.entries[0].docId, chapter.id, 'docId recorded');
  assert.strictEqual(chapterItem.entries[0].title, chapter.title, 'title recorded');
  const searchDeleted = await ws.search({ query: '这段话会回来', options: { scope: 'all' }, offset: 0, limit: 20 });
  assert(!searchDeleted.hits.some((hit) => hit.docId === chapter.id), 'trash not searched');
  const exportsDeleted = await ws.getExportDocs('book');
  assert(!exportsDeleted.some((doc) => doc.docId === chapter.id), 'trash not exported');
  assert(!Object.values(ws.manifest.docs).some((doc) => doc.id === chapter.id), 'trash not counted');

  
  const restored = await ws.restoreTrash({ id: chapterItem.id });
  assert(!restored.error, 'restore chapter');
  assert.strictEqual(restored.restored.length, 1, 'one doc restored');
  assert(ws.manifest.docs[chapter.id], 'docId restored');
  assert.strictEqual(ws.manifest.docs[chapter.id].path, chapter.path, 'path restored');
  assert.strictEqual((await ws.readDoc(chapter.id)).content, chapterContent, 'content restored');
  assert((await ws.listVersions(chapter.id)).some((item) => item.id === version.version.id), 'versions survive');
  const searchRestored = await ws.search({ query: '这段话会回来', options: { scope: 'all' }, offset: 0, limit: 20 });
  assert(searchRestored.total >= 1, 'restored content searchable');
  const occurrences = await ws.getOccurrences({ entityId: archived.entity.id, offset: 0, limit: 20 });
  assert(occurrences.total >= 1, 'term occurrence restored');
  assert((await ws.listTrash()).items.length === 0, 'record removed after restore');

  
  const deletedNote = await ws.deleteNote(note.note.id);
  assert(deletedNote.trashId, 'note delete trash id');
  assert(!ws.manifest.notes.some((item) => item.id === note.note.id), 'note metadata removed');
  assert(!(await ws.readDoc(research.id)).content.includes(note.note.id), 'note link removed');
  const noteItem = (await ws.listTrash()).items.find((item) => item.kind === 'note');
  assert(noteItem, 'note trash item');
  assert.strictEqual(noteItem.entries[0].title, '回收便签', 'note title recorded');
  const restoreNote = await ws.restoreTrash({ id: noteItem.id });
  assert(!restoreNote.error, 'restore note');
  const restoredNoteMeta = ws.manifest.notes.find((item) => item.id === note.note.id);
  assert(restoredNoteMeta, 'note metadata restored');
  assert.strictEqual(restoredNoteMeta.title, '回收便签', 'note title restored');
  assert.strictEqual(restoredNoteMeta.status, note.note.status, 'note status restored');
  const researchAfterNote = (await ws.readDoc(research.id)).content;
  assert(researchAfterNote.includes(note.note.id), 'note link restored');
  assert(researchAfterNote.includes('【回收便签】'), 'note link label restored');
  const restoredNoteDoc = await ws.readDoc(note.note.docId);
  assert(restoredNoteDoc.content.includes('> 摘自：'), 'note quote content restored');
  assert(!restoredNoteDoc.content.includes('正文草稿'), 'note no longer writes fake draft placeholder');

  
  const research2 = await ws.createResearchDoc('第二资料');
  await ws.setDefaultResearch(research2.id);
  const delResearch = await ws.deleteEntry({ docId: research2.id });
  assert(!ws.manifest.researchDocs.includes(research2.id), 'research removed');
  assert.notStrictEqual(ws.manifest.defaultResearchDocId, research2.id, 'default moved');
  const restoreResearch = await ws.restoreTrash({ id: delResearch.trashId });
  assert(!restoreResearch.error, 'restore research');
  assert(ws.manifest.researchDocs.includes(research2.id), 'research id restored');
  assert.strictEqual(ws.manifest.defaultResearchDocId, research2.id, 'default restored');

  
  const tempVolume = (await ws.createVolume({ name: '临时卷' })).volume;
  const fa = (await ws.createDoc({
    parent: '正文/临时卷',
    name: '甲.md',
    type: 'chapter',
    content: '# 甲\n\n甲内容。\n',
  })).doc;
  const fb = (await ws.createDoc({
    parent: '正文/临时卷',
    name: '乙.md',
    type: 'chapter',
    content: '# 乙\n\n乙内容。\n',
  })).doc;
  const delFolder = await ws.deleteEntry({ folderPath: '正文/临时卷' });
  assert(delFolder.trashId, 'folder delete trash id');
  assert(!ws.manifest.docs[fa.id] && !ws.manifest.docs[fb.id], 'folder docs removed');
  assert(!ws.manifest.volumes.some((volume) => volume.id === tempVolume.id), 'volume removed');
  assert(!ws.manifest.folders.includes('正文/临时卷'), 'folder removed from manifest');
  const folderItem = (await ws.listTrash()).items.find((item) => item.kind === 'volume');
  assert(folderItem, 'volume trash item');
  const restoreFolder = await ws.restoreTrash({ id: folderItem.id });
  assert(!restoreFolder.error, 'restore folder');
  assert(ws.manifest.docs[fa.id] && ws.manifest.docs[fb.id], 'folder docs restored');
  assert(fs.existsSync(path.join(root, '正文', '临时卷', '甲.md')), 'folder file restored');
  assert(ws.manifest.volumes.some((volume) => volume.id === tempVolume.id), 'volume restored');
  assert(ws.manifest.folders.includes('正文/临时卷'), 'folder restored in manifest');
  assert(!(await ws.listTrash()).items.some((item) => item.id === folderItem.id), 'folder record removed');

  
  const conflictDoc = (await ws.createDoc({
    parent: '正文/第一卷',
    name: '冲突回收.md',
    type: 'chapter',
    content: '# 冲突回收\n\n旧内容。\n',
  })).doc;
  const conflictDelete = await ws.deleteEntry({ docId: conflictDoc.id });
  const replacement = (await ws.createDoc({
    parent: '正文/第一卷',
    name: '冲突回收.md',
    type: 'chapter',
    content: '# 冲突回收\n\n新内容。\n',
  })).doc;
  const conflictRestore = await ws.restoreTrash({ id: conflictDelete.trashId });
  assert(!conflictRestore.error, 'conflict restore');
  assert(conflictRestore.renamed.length === 1, 'conflict renamed');
  assert.notStrictEqual(ws.manifest.docs[conflictDoc.id].path, replacement.path, 'restored path differs');
  assert.strictEqual(ws.manifest.docs[replacement.id].path, replacement.path, 'existing path kept');
  assert((await ws.readDoc(conflictDoc.id)).content.includes('旧内容'), 'restored old content');
  assert((await ws.readDoc(replacement.id)).content.includes('新内容'), 'new content untouched');

  
  const purgeDoc = (await ws.createDoc({
    parent: '正文/第一卷',
    name: '待彻底删除.md',
    type: 'chapter',
    content: '# 待彻底删除\n\n内容。\n',
  })).doc;
  const purgeDelete = await ws.deleteEntry({ docId: purgeDoc.id });
  const trashFilesBefore = (await walkFiles(path.join(root, '.inkwell', 'trash'))).length;
  await ws.purgeTrash({ id: purgeDelete.trashId });
  const trashFilesAfter = (await walkFiles(path.join(root, '.inkwell', 'trash'))).length;
  assert(trashFilesAfter < trashFilesBefore, 'purge removes files');
  assert(!(await ws.listTrash()).items.some((item) => item.id === purgeDelete.trashId), 'purged record gone');

  const emptyA = (await ws.createDoc({
    parent: '正文/第一卷',
    name: '清空甲.md',
    type: 'chapter',
    content: '# 清空甲\n\n内容。\n',
  })).doc;
  const emptyB = (await ws.createDoc({
    parent: '正文/第一卷',
    name: '清空乙.md',
    type: 'chapter',
    content: '# 清空乙\n\n内容。\n',
  })).doc;
  await ws.deleteEntry({ docId: emptyA.id });
  await ws.deleteEntry({ docId: emptyB.id });
  await ws.emptyTrash();
  assert.strictEqual((await ws.listTrash()).items.length, 0, 'trash emptied');
  const remaining = await walkFiles(path.join(root, '.inkwell', 'trash'));
  assert(
    remaining.every((file) => path.basename(file) === 'index.json'),
    'only index remains after empty'
  );

  
  const researchWithMentions = Object.values(ws.manifest.docs).find((doc) => doc.type === 'research');
  assert(researchWithMentions, 'research exists');
  let blocked = false;
  try {
    await ws.deleteEntry({ docId: researchWithMentions.id });
  } catch (err) {
    blocked = /词条/.test(err.message);
  }
  assert(blocked, 'research with mentions blocked');

  
  ws.settingsStore = {
    load: async () => ({ trash: { retentionDays: 30, maxItems: 1 } }),
  };
  const limitA = (await ws.createDoc({
    parent: '正文/第一卷',
    name: '限额甲.md',
    type: 'chapter',
    content: '# 限额甲\n\n内容。\n',
  })).doc;
  const limitB = (await ws.createDoc({
    parent: '正文/第一卷',
    name: '限额乙.md',
    type: 'chapter',
    content: '# 限额乙\n\n内容。\n',
  })).doc;
  await ws.deleteEntry({ docId: limitA.id });
  await sleep(20);
  await ws.deleteEntry({ docId: limitB.id });
  const limited = await ws.listTrash();
  assert.strictEqual(limited.items.length, 1, 'maxItems limit applied');
  assert.strictEqual(limited.items[0].entries[0].docId, limitB.id, 'newest trash record kept');
  ws.settingsStore = null;
  console.log('T-12 normal OK', { items: (await ws.listTrash()).items.length });

  await fsp.rm(base, { recursive: true, force: true });
}

async function testTrashVault() {
  console.log('--- T-12 回收站（保险箱） ---');
  const base = tmpDir('trash-vault');
  await fsp.mkdir(base, { recursive: true });
  const password = 'correct horse battery';
  const ws = await createProject({ mode: 'vault', parentPath: base, name: '回收站保险箱', password });
  const root = ws.root;
  const chapter = Object.values(ws.manifest.docs).find((doc) => doc.type === 'chapter');
  const research = Object.values(ws.manifest.docs).find((doc) => doc.type === 'research');
  const secret = '“保险箱回收站里的秘密。”沈砚说。';
  await ws.writeDoc({ docId: chapter.id, content: `# 第一章 秘密\n\n${secret}\n` });
  await ws.archiveTerm({
    text: '沈砚',
    sourceDocId: chapter.id,
    sourceLine: 3,
    sourceQuote: '沈砚',
    researchDocId: research.id,
  });
  const note = await ws.createNote({
    title: '保险箱便签',
    sourceDocId: chapter.id,
    sourceQuote: '秘密',
    sourceLine: 3,
    targetResearchDocId: research.id,
  });
  const noteDelete = await ws.deleteNote(note.note.id);
  assert(noteDelete.trashId, 'vault note trash id');
  const items = (await ws.listTrash()).items;
  assert(items.length === 1 && items[0].kind === 'note', 'vault trash list');
  assert(fs.existsSync(path.join(root, '.inkwell', 'trash', 'index.enc')), 'encrypted trash index exists');
  const indexRaw = await fsp.readFile(path.join(root, '.inkwell', 'trash', 'index.enc'), 'utf8');
  assert(indexRaw.includes('"iv"') && indexRaw.includes('"tag"') && indexRaw.includes('"data"'), 'index is ciphertext envelope');
  await assertNoPlaintext(root, ['保险箱便签', '沈砚', '秘密', '第一章 秘密']);

  
  ws.lock();
  let lockedFailed = false;
  try {
    await ws.listTrash();
  } catch (err) {
    lockedFailed = /锁定/.test(err.message);
  }
  assert(lockedFailed, 'locked vault cannot list trash');

  const reopened = new VaultWorkspace(root, null);
  await reopened.unlock(password);
  const reopenedItems = (await reopened.listTrash()).items;
  assert(reopenedItems.length === 1, 'trash survives lock');
  const restoreNote = await reopened.restoreTrash({ id: reopenedItems[0].id });
  assert(!restoreNote.error, 'vault restore note');
  assert(reopened.manifest.notes.some((item) => item.id === note.note.id), 'vault note metadata restored');
  assert((await reopened.readDoc(research.id)).content.includes(note.note.id), 'vault note link restored');
  const reopenedNoteDoc = await reopened.readDoc(note.note.docId);
  assert(reopenedNoteDoc.content.includes('> 摘自：'), 'vault note quote content restored');
  assert(!reopenedNoteDoc.content.includes('正文草稿'), 'vault note no longer writes fake draft placeholder');

  
  const chapterDelete = await reopened.deleteEntry({ docId: chapter.id });
  assert(chapterDelete.trashId, 'vault chapter trash id');
  assert(!reopened.manifest.docs[chapter.id], 'vault chapter removed');
  await assertNoPlaintext(root, ['保险箱回收站里的秘密', '第一章 秘密']);
  const chapterItems = (await reopened.listTrash()).items;
  const chapterItem = chapterItems.find((item) => item.entries.some((entry) => entry.docId === chapter.id));
  assert(chapterItem, 'vault chapter trash item');
  const restoreChapter = await reopened.restoreTrash({ id: chapterItem.id });
  assert(!restoreChapter.error, 'vault restore chapter');
  assert(reopened.manifest.docs[chapter.id], 'vault chapter docId restored');
  assert((await reopened.readDoc(chapter.id)).content.includes('保险箱回收站里的秘密'), 'vault chapter content restored');
  const search = await reopened.search({ query: '保险箱回收站里的秘密', options: { scope: 'all' }, offset: 0, limit: 10 });
  assert(search.total >= 1, 'vault restored search');

  
  const stale = (await reopened.createDoc({
    parent: '正文/第一卷',
    name: '半删除.md',
    type: 'chapter',
    content: '# 半删除\n\n半删除的保险箱内容。\n',
  })).doc;
  await reopened.writeDoc({ docId: stale.id, content: '# 半删除\n\n半删除的保险箱内容。\n' });
  const staleDelete = await reopened.deleteEntry({ docId: stale.id });
  assert(staleDelete.trashId, 'stale delete trash id');
  
  reopened.manifest.docs[stale.id] = { ...stale };
  await reopened.saveManifest();
  reopened.lock();
  const recovered = new VaultWorkspace(root, null);
  await recovered.unlock(password);
  assert(!recovered.manifest.docs[stale.id], 'unlock removes half-deleted doc from manifest');
  const staleItems = (await recovered.listTrash()).items;
  const staleItem = staleItems.find((item) =>
    item.entries.some((entry) => entry.docId === stale.id)
  );
  assert(staleItem, 'half-deleted trash record survives unlock');
  const staleRestore = await recovered.restoreTrash({ id: staleItem.id });
  assert(!staleRestore.error, 'half-deleted doc can be restored');
  assert((await recovered.readDoc(stale.id)).content.includes('半删除的保险箱内容'), 'half-deleted content restored');
  console.log('T-12 vault crash-window OK', { files: (await walkFiles(root)).length });

  await fsp.rm(base, { recursive: true, force: true });
}

async function testRecovery() {
  console.log('--- T-11 崩溃恢复草稿 ---');
  const base = tmpDir('recovery-normal');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '恢复测试' });
  const root = ws.root;
  const chapter = Object.values(ws.manifest.docs).find((doc) => doc.type === 'chapter');
  const saved = '# 第一章\n\n正式稿内容。\n';
  await ws.writeDoc({ docId: chapter.id, content: saved });
  await sleep(20);
  const draftContent = '# 第一章\n\n正式稿内容。\n\n草稿新增的一句。\n';
  const write = await ws.writeRecoveryDraft({
    docId: chapter.id,
    content: draftContent,
    title: chapter.title,
    path: chapter.path,
    type: 'chapter',
    eol: '\n',
    encoding: 'utf8',
    bom: false,
  });
  assert(write.ok, 'normal draft written');
  assert(fs.existsSync(path.join(root, '.inkwell', 'recovery', `${chapter.id}.json`)), 'normal draft file');
  let drafts = (await ws.listRecovery()).drafts;
  assert.strictEqual(drafts.length, 1, 'normal draft listed');
  assert.strictEqual(drafts[0].docId, chapter.id, 'draft docId');
  assert(drafts[0].preview.includes('草稿新增的一句'), 'draft preview');
  assert(drafts[0].diffSummary, 'draft diff summary');
  const read = await ws.readRecovery(chapter.id);
  assert.strictEqual(read.content, draftContent, 'read draft content');
  await ws.clearRecovery(chapter.id);
  assert.strictEqual((await ws.listRecovery()).drafts.length, 0, 'draft cleared');

  
  await ws.writeRecoveryDraft({
    docId: chapter.id,
    content: draftContent,
    title: chapter.title,
    path: chapter.path,
    type: 'chapter',
  });
  await ws.writeDoc({ docId: chapter.id, content: `${saved}\n正式稿后来保存的新内容。\n` });
  assert.strictEqual((await ws.listRecovery()).drafts.length, 0, 'superseded draft removed');
  let missingDraft = false;
  try {
    await ws.readRecovery(chapter.id);
  } catch (_) {
    missingDraft = true;
  }
  assert(missingDraft, 'superseded draft file deleted');

  
  await sleep(20);
  const restartDraft = '# 第一章\n\n重启后要恢复的草稿。\n';
  await ws.writeRecoveryDraft({
    docId: chapter.id,
    content: restartDraft,
    title: chapter.title,
    path: chapter.path,
    type: 'chapter',
  });
  const reopened = new NormalWorkspace(root, null);
  await reopened.open();
  const restartDrafts = (await reopened.listRecovery()).drafts;
  assert.strictEqual(restartDrafts.length, 1, 'draft survives simulated restart');
  assert.strictEqual((await reopened.readRecovery(chapter.id)).content, restartDraft, 'draft content after restart');
  await reopened.clearRecovery(chapter.id);

  
  await sleep(20);
  const deletedDraft = '# 已删除章节\n\n删除后仍要救回的草稿。\n';
  await ws.writeRecoveryDraft({
    docId: chapter.id,
    content: deletedDraft,
    title: chapter.title,
    path: chapter.path,
    type: 'chapter',
  });
  await ws.deleteEntry({ docId: chapter.id });
  const missingDrafts = (await ws.listRecovery()).drafts;
  assert.strictEqual(missingDrafts.length, 1, 'draft for deleted doc listed');
  assert.strictEqual(missingDrafts[0].missing, true, 'draft marked missing');
  const restoredNew = await ws.restoreRecoveryAsNew(chapter.id);
  assert(restoredNew.newDocId && restoredNew.newDocId !== chapter.id, 'new docId created');
  assert(restoredNew.content.includes('删除后仍要救回的草稿'), 'draft content restored as new doc');
  assert.strictEqual((await ws.listRecovery()).drafts.length, 0, 'draft cleared after restore-as-new');

  
  const largeDraftContent = `# 大章\n\n${'x'.repeat(2 * 1024 * 1024 + 1)}`;
  const largeDraftWrite = await ws.writeRecoveryDraft({
    docId: restoredNew.newDocId,
    content: largeDraftContent,
    title: restoredNew.newDoc?.title || chapter.title,
    path: restoredNew.newDoc?.path || chapter.path,
    type: 'chapter',
  });
  assert(largeDraftWrite.ok, 'large recovery draft written');
  assert.strictEqual((await ws.readRecovery(restoredNew.newDocId)).content, largeDraftContent, 'large draft read back intact');
  await ws.clearRecovery(restoredNew.newDocId);
  console.log('T-11 normal OK');

  
  const vaultBase = tmpDir('recovery-vault');
  await fsp.mkdir(vaultBase, { recursive: true });
  const vault = await createProject({
    mode: 'vault',
    parentPath: vaultBase,
    name: '恢复保险箱',
    password: 'correct horse battery',
  });
  const vaultRoot = vault.root;
  const vaultChapter = Object.values(vault.manifest.docs).find((doc) => doc.type === 'chapter');
  await vault.writeDoc({ docId: vaultChapter.id, content: '# 第一章\n\n保险箱正式稿。\n' });
  await sleep(20);
  const vaultDraft = '# 第一章\n\n保险箱恢复草稿，不能被明文读到。\n';
  await vault.writeRecoveryDraft({
    docId: vaultChapter.id,
    content: vaultDraft,
    title: vaultChapter.title,
    path: vaultChapter.path,
    type: 'chapter',
    eol: '\n',
    encoding: 'utf8',
    bom: false,
  });
  assert(fs.existsSync(path.join(vaultRoot, '.inkwell', 'recovery', `${vaultChapter.id}.enc`)), 'vault draft enc');
  await assertNoPlaintext(vaultRoot, ['保险箱恢复草稿', '保险箱正式稿', '第一章']);
  const vaultDrafts = (await vault.listRecovery()).drafts;
  assert.strictEqual(vaultDrafts.length, 1, 'vault draft listed while unlocked');
  vault.lock();
  let vaultLockedFailed = false;
  try {
    await vault.listRecovery();
  } catch (err) {
    vaultLockedFailed = /锁定/.test(err.message);
  }
  assert(vaultLockedFailed, 'vault draft unreadable while locked');
  const vaultReopened = new VaultWorkspace(vaultRoot, null);
  await vaultReopened.unlock('correct horse battery');
  assert.strictEqual((await vaultReopened.listRecovery()).drafts.length, 1, 'vault draft survives lock');
  assert.strictEqual((await vaultReopened.readRecovery(vaultChapter.id)).content, vaultDraft, 'vault draft content');
  await vaultReopened.clearRecovery(vaultChapter.id);
  console.log('T-11 vault OK');

  await fsp.rm(base, { recursive: true, force: true });
  await fsp.rm(vaultBase, { recursive: true, force: true });
}

async function testTextService() {
  console.log('--- U-01 worker 正则保护 ---');
  const preview = await runTextJob({
    action: 'find',
    text: 'foo 1\nfoo 2',
    query: 'foo (\\d)',
    mode: 'regex',
    previewLimit: 5,
  });
  assert(preview.ok, 'worker preview ok');
  assert.strictEqual(preview.total, 2, 'worker total');
  assert.strictEqual(preview.matches[0].line, 1, 'worker line');
  const replaced = await runTextJob({
    action: 'replace',
    text: 'a1 b2',
    query: '(\\w)(\\d)',
    mode: 'regex',
    replacement: '$2$1',
  });
  assert(replaced.ok, 'worker replace ok');
  assert.strictEqual(replaced.text, '1a 2b', 'worker capture replacement');

  const bad = await runTextJob({ action: 'find', text: 'abc', query: '([', mode: 'regex' });
  assert.strictEqual(bad.error, 'bad-regex', 'worker invalid regex');
  const started = Date.now();
  const timeout = await runTextJob(
    {
      action: 'find',
      text: `${'a'.repeat(28)}b`,
      query: '^(a+)+$',
      mode: 'regex',
    },
    { timeoutMs: 400 }
  );
  const elapsed = Date.now() - started;
  assert.strictEqual(timeout.error, 'timeout', 'catastrophic regex terminated');
  assert(elapsed < 3000, `timeout returns promptly (${elapsed}ms)`);
  console.log('U-01 worker OK', { timeoutMs: elapsed });
}

(async () => {
  await testChapterOrderAndMove();
  await testTrashNormal();
  await testTrashVault();
  await testRecovery();
  await testTextService();
  console.log('ALL SPRINT 1 BACKEND TESTS PASSED');
})().catch((err) => {
  console.error('SPRINT 1 TEST FAILED', err);
  process.exit(1);
});
