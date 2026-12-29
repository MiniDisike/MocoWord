'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { createProject } = require('../main/workspace');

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
  console.log('external change tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
