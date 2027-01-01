'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { createProject, NormalWorkspace } = require('../main/workspace');
const metaStorage = require('../main/meta-storage');

function tmpDir(name) {
  return path.join(os.tmpdir(), `ink-external-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
}

function rawHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function textHash(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 24);
}

async function main() {
  console.log('--- external change false positives ---');
  const base = tmpDir('self-write');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '自身写入测试' });
  const chapter = Object.values(ws.manifest.docs).find((doc) => doc.type === 'chapter');
  assert(chapter, 'default chapter exists');
  const abs = path.join(ws.root, chapter.path);

  // Drive flushWatch deterministically instead of depending on fs.watch timing.
  const events = [];
  ws._watchCallback = (payload) => events.push(payload);
  const flush = async (...paths) => {
    for (const rel of paths) ws._watchPaths.add(rel);
    await ws.flushWatch();
  };

  const initial = await ws.readDoc(chapter.id);

  // Rapid saves from the renderer can arrive with a stale baseHash because the
  // response of the previous save has not been observed yet. The disk contains
  // our own previous write, so this must never be reported as external.
  const contentA = '# 第一次保存\n\nA\n';
  const first = await ws.writeDoc({ docId: chapter.id, content: contentA, baseHash: initial.hash });
  assert.strictEqual(first.content, contentA, 'first save succeeds');
  const contentB = '# 第二次保存\n\nB\n';
  const second = await ws.writeDoc({ docId: chapter.id, content: contentB, baseHash: initial.hash });
  assert.strictEqual(second.content, contentB, 'stale baseHash against own write is accepted');

  await flush(chapter.path);
  assert.strictEqual(events.length, 0, 'finished own write is not reported as external');

  // An in-flight atomic write (target temporarily missing or half replaced) is
  // still our own write and must not produce a notification.
  const contentC = '# 第三次保存\n\nC\n';
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const inFlight = ws.writeSelfTracked(
    chapter.path,
    rawHash(Buffer.from(contentC, 'utf8')),
    async () => {
      await gate;
      await fsp.writeFile(abs, contentC, 'utf8');
    },
    textHash(contentC)
  );
  await flush(chapter.path);
  assert.strictEqual(events.length, 0, 'in-flight own write is not reported as external');
  release();
  await inFlight;
  await flush(chapter.path);
  assert.strictEqual(events.length, 0, 'late watcher event for own write is suppressed');

  // A failed own write must not erase the previous self-write marker.
  await assert.rejects(
    () =>
      ws.writeSelfTracked(chapter.path, 'f'.repeat(64), async () => {
        throw new Error('simulated disk error');
      }),
    /simulated disk error/
  );
  await flush(chapter.path);
  assert.strictEqual(events.length, 0, 'failed write keeps previous self-write marker');

  // Styled copies written next to the workspace are also our own files.
  const copy = await ws.saveStyledCopy(chapter.id, {
    content: contentC,
    styles: [{ id: 's1', from: 0, to: 4, style: { color: '#c8402f' } }],
  });
  await flush(
    ...copy.written.map((file) => path.relative(ws.root, file).replace(/\\/g, '/'))
  );
  assert.strictEqual(events.length, 0, 'styled copy writes are not reported as external');

  // Saving the manifest must not look like an external manifest edit either.
  await ws.saveManifest();
  ws._watchManifest = true;
  await ws.flushWatch();
  assert.strictEqual(events.length, 0, 'own manifest write is not reported as external');

  // A genuine external edit still produces a conflict and a watcher event.
  events.length = 0;
  const externalContent = '# 外部版本\n\n来自其他程序。\n';
  await fsp.writeFile(abs, externalContent, 'utf8');
  await flush(chapter.path);
  assert(
    events.some((event) => (event.docs || []).some((doc) => doc.docId === chapter.id)),
    'genuine external edit is detected'
  );
  await assert.rejects(
    () => ws.writeDoc({ docId: chapter.id, content: '# 我的版本\n', baseHash: second.hash }),
    (err) => err.code === 'external-conflict'
  );

  // Editing the manifest externally is still detected.
  events.length = 0;
  const externalManifest = JSON.parse(await fsp.readFile(path.join(ws.root, '.inkwell', 'project.json'), 'utf8'));
  externalManifest.title = '外部修改清单';
  await fsp.writeFile(path.join(ws.root, '.inkwell', 'project.json'), JSON.stringify(externalManifest, null, 2));
  ws._watchManifest = true;
  await ws.flushWatch();
  assert(events.some((event) => event.manifestChanged), 'genuine external manifest edit is detected');

  // Renderer side: even forced watcher notifications must skip when disk content
  // matches the editor buffer or the last saved content.
  const rendererSource = await fsp.readFile(path.join(__dirname, '..', 'src', 'renderer.js'), 'utf8');
  assert(
    !rendererSource.includes('if (!item.info.force && item.info.reason !=='),
    'renderer no longer bypasses content equality for forced watcher events'
  );
  assert(
    rendererSource.includes('external.content === tab.content'),
    'renderer adopts disk content that already matches the editor buffer'
  );

  ws.stopWatcher();
  await fsp.rm(base, { recursive: true, force: true });

  console.log('--- external rename/move keeps docId, sidecar, assets and versions ---');
  const renameBase = tmpDir('rename');
  await fsp.mkdir(renameBase, { recursive: true });
  const renamedWs = await createProject({ mode: 'normal', parentPath: renameBase, name: '改名保留资料' });
  const renamedDoc = renamedWs.orderedChapters()[0];
  const image = await renamedWs.importImageBuffer({
    docId: renamedDoc.id,
    name: '插图.png',
    data: Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.alloc(32, 7),
    ]),
  });
  await renamedWs.writeDoc({
    docId: renamedDoc.id,
    content: `# 第一章 灯下\n\n保留资料正文。\n\n![插图](/${image.asset.path})\n`,
  });
  await renamedWs.createVersion(renamedDoc.id, { label: '改名前的版本' });
  const oldPath = renamedDoc.path;
  const newPath = '归档/改名后的章节.md';
  await fsp.mkdir(path.join(renamedWs.root, '归档'), { recursive: true });
  await fsp.rename(
    path.join(renamedWs.root, ...oldPath.split('/')),
    path.join(renamedWs.root, ...newPath.split('/'))
  );
  await renamedWs.reconcile();
  await renamedWs.saveManifest();
  const kept = renamedWs.manifest.docs[renamedDoc.id];
  assert(kept, 'docId survives external rename/move');
  assert.strictEqual(kept.path, newPath, 'path follows renamed file');
  assert.strictEqual(kept.title, '第一章 灯下', 'heading title preserved');
  assert(renamedWs.manifest.assets.some((asset) => asset.docId === renamedDoc.id), 'asset record preserved');
  assert(
    (await renamedWs.listVersions(renamedDoc.id)).some((item) => item.label === '改名前的版本'),
    'versions preserved'
  );
  const keptContent = await renamedWs.readDoc(renamedDoc.id);
  assert(keptContent.content.includes('保留资料正文。'), 'content readable through same docId');
  assert(keptContent.content.includes(`/assets/${renamedDoc.id}/`), 'image reference preserved');
  renamedWs.stopWatcher();
  await fsp.rm(renameBase, { recursive: true, force: true });

  console.log('--- moving a directly-opened file to another folder keeps its metadata ---');
  const moveBase = tmpDir('move-across-folders');
  const metaRoot = path.join(moveBase, 'workspace-meta');
  const desktopRoot = path.join(moveBase, 'Desktop');
  const docsRoot = path.join(moveBase, 'Documents');
  await fsp.mkdir(desktopRoot, { recursive: true });
  await fsp.mkdir(docsRoot, { recursive: true });
  const settingsStore = {
    load: async () => ({ recents: [{ path: desktopRoot, type: 'normal' }] }),
    save: async () => {},
    addRecent: async () => {},
  };
  const desktopWs = new NormalWorkspace(desktopRoot, settingsStore, undefined, {
    metaDir: metaStorage.metaDirForFolder(desktopRoot, metaRoot),
  });
  await desktopWs.open();
  const moveDoc = (
    await desktopWs.createDoc({
      parent: '正文/第一卷',
      name: '待移动章节.md',
      type: 'chapter',
      content: '# 待移动章节\n\n正文内容。\n',
    })
  ).doc;
  const moveImage = await desktopWs.importImageBuffer({
    docId: moveDoc.id,
    name: '移动图.png',
    data: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(24, 3)]),
  });
  await desktopWs.writeDoc({
    docId: moveDoc.id,
    content: `# 待移动章节\n\n正文内容。\n\n![移动图](/${moveImage.asset.path})\n`,
  });
  await desktopWs.createVersion(moveDoc.id, { label: '移动前版本' });
  await desktopWs.saveManifest();
  const movedRel = '被移动章节.md';
  await fsp.rename(
    path.join(desktopRoot, ...moveDoc.path.split('/')),
    path.join(docsRoot, ...movedRel.split('/'))
  );
  const docsWs = new NormalWorkspace(docsRoot, settingsStore, undefined, {
    metaDir: metaStorage.metaDirForFolder(docsRoot, metaRoot),
  });
  await docsWs.open({ quickFile: path.join(docsRoot, ...movedRel.split('/')) });
  const adoptedDoc = docsWs.manifest.docs[moveDoc.id];
  assert(adoptedDoc, 'moved file adopts original docId from sibling metadata');
  assert.strictEqual(adoptedDoc.path, movedRel, 'adopted path points at new folder');
  assert(docsWs.manifest.assets.some((asset) => asset.docId === moveDoc.id), 'moved asset record preserved');
  assert(
    fs.existsSync(path.join(docsWs.root, ...moveImage.asset.path.split('/'))),
    'moved asset file copied into new workspace'
  );
  assert(
    (await docsWs.listVersions(moveDoc.id)).some((item) => item.label === '移动前版本'),
    'moved document versions preserved'
  );
  const movedContent = await docsWs.readDoc(moveDoc.id);
  assert(movedContent.content.includes('正文内容。'), 'moved document readable through original docId');
  await docsWs.saveManifest();
  desktopWs.stopWatcher();
  docsWs.stopWatcher();
  await fsp.rm(moveBase, { recursive: true, force: true });
  console.log('external change tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
