'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { WorkspaceManager, NormalWorkspace } = require('../main/workspace');

const tmp = () =>
  path.join(os.tmpdir(), `moco-quick-open-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);

async function removeDir(dir) {
  for (let i = 0; i < 12; i += 1) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch (_) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
}

function settingsStub() {
  return {
    load: async () => ({}),
    addRecent: async () => {},
    getRecents: async () => [],
  };
}

(async () => {
  const base = tmp();
  const root = path.join(base, 'Desktop');
  await fsp.mkdir(path.join(root, '资料'), { recursive: true });
  await fsp.mkdir(path.join(root, '正文', '第一卷'), { recursive: true });
  const fileCount = 400;
  await Promise.all(
    Array.from({ length: fileCount }, (_, i) =>
      fsp.writeFile(
        path.join(root, '正文', '第一卷', `章${String(i).padStart(3, '0')}.txt`),
        `正文 ${i}`,
        'utf8'
      )
    )
  );
  await fsp.writeFile(path.join(root, '资料', '设定.md'), '# 设定\n', 'utf8');
  const target = path.join(root, '无标题.txt');
  const targetContent = '大逃杀一样的地图。\n但是又';
  await fsp.writeFile(target, targetContent, 'utf8');
  await fsp.writeFile(path.join(root, 'not-text.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const manager = new WorkspaceManager({ settingsStore: settingsStub(), send: () => {} });
  let ws = null;
  try {
    // 1. 单文件打开：首屏状态只包含目标文档，不等待整目录扫描。
    const started = Date.now();
    const quick = await manager.open(root, { quickFile: target });
    const quickMs = Date.now() - started;
    assert.strictEqual(quick.quick, true, '快速打开应标记 quick');
    const quickDocs = Object.values(quick.docs || {});
    assert.strictEqual(quickDocs.length, 1, '快速状态只应包含目标文档');
    assert.strictEqual(quickDocs[0].path, '无标题.txt');
    assert.strictEqual(quickDocs[0].indexed, false, '快速打开的新文档应先标记为未索引');
    assert.strictEqual(quick.tree.length, 1, '快速状态的文件树只包含目标文件');
    assert.strictEqual(quick.tree[0].type, 'file');
    assert(quickMs < 2000, `快速打开不应等待全目录扫描：${quickMs}ms`);

    // boot 竞态：即使后台补扫已经开始，启动状态仍应保持轻量。
    const bootQuick = manager.getBootState();
    assert.strictEqual(bootQuick.quick, true, '启动状态应保持快速状态');
    assert.strictEqual(Object.keys(bootQuick.docs).length, 1, '启动状态不应包含整目录文档');

    ws = manager.current;
    const quickId = quickDocs[0].id;
    const read = await ws.readDoc(quickId);
    assert.strictEqual(read.content, targetContent, '快速打开的目标文档应立即能读取正文');

    await manager.waitForHydration();
    const full = manager.getState();
    assert.notStrictEqual(full.quick, true, '后台补扫完成后应回到完整状态');
    const fullDocs = Object.values(full.docs || {});
    assert.strictEqual(fullDocs.length, fileCount + 2, '完整状态应包含目录里的全部文本文档');
    assert(full.docs[quickId], '目标文档在补扫后应保留同一个 docId');
    assert.strictEqual(full.docs[quickId].path, '无标题.txt');
    assert(full.tree.some((node) => node.type === 'folder' && node.name === '正文'), '完整树应包含目录结构');
    const manifest = JSON.parse(
      await fsp.readFile(path.join(root, '.inkwell', 'project.json'), 'utf8')
    );
    assert(manifest.docs[quickId], '后台补扫应把目标文档写入清单');

    // 2. 再次快速打开清单里已有的文档：同一个 docId，不重复建索引。
    const quickAgain = await manager.open(root, { quickFile: target });
    assert.strictEqual(quickAgain.quick, true);
    assert(quickAgain.docs[quickId], '已索引文档应复用原 docId');
    await manager.waitForHydration();
    assert.strictEqual(Object.keys(manager.getState().docs).length, fileCount + 2);

    // 3. 非文本/隐藏文件不应进入快速工作区，仍走完整扫描的既有判定。
    const pngQuick = await manager.open(root, { quickFile: path.join(root, 'not-text.png') });
    assert.notStrictEqual(pngQuick.quick, true, '图片文件不应作为快速文档打开');
    assert.strictEqual(Object.keys(pngQuick.docs).length, fileCount + 2);
    await manager.waitForHydration();

    // 4. 没有图片资产时统计直接返回，不逐篇读取正文。
    ws = manager.current;
    let reads = 0;
    ws.readDocContent = async () => {
      reads += 1;
      return '';
    };
    const stats = await ws.assetStats();
    assert.strictEqual(reads, 0, '无图片资产时不应读取文档正文');
    assert.strictEqual(stats.count, 0);
    assert.strictEqual(stats.totalBytes, 0);
    assert.strictEqual(stats.referenced, 0);
    assert.strictEqual(stats.unused, 0);
    assert.strictEqual(stats.missing, 0);
    assert(stats.limitBytes > 0);

    // 5. 直接使用 NormalWorkspace 快速打开也不会丢掉新建目标文件。
    const directRoot = path.join(base, 'Plain');
    await fsp.mkdir(directRoot, { recursive: true });
    await fsp.writeFile(path.join(directRoot, 'a.txt'), 'a', 'utf8');
    await fsp.writeFile(path.join(directRoot, 'b.txt'), 'b', 'utf8');
    const direct = new NormalWorkspace(directRoot, null);
    await direct.open({ quickFile: path.join(directRoot, 'b.txt') });
    assert.strictEqual(direct.quickRel, 'b.txt');
    const directQuickState = direct.getPublicState({ onlyPaths: ['b.txt'], quick: true });
    assert.strictEqual(Object.keys(directQuickState.docs).length, 1);
    await direct.reconcile();
    assert.strictEqual(Object.values(direct.manifest.docs).length, 2);
    assert.strictEqual(direct.getPublicState().docs[Object.values(direct.manifest.docs).find((d) => d.path === 'b.txt').id].path, 'b.txt');

    console.log(`QUICK OPEN TEST PASSED · quick open ${quickMs}ms`);
  } finally {
    try {
      await manager.close();
    } catch (_) {
      
    }
    await removeDir(base);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
