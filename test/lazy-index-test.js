'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createProject, NormalWorkspace } = require('../main/workspace');

const tmp = () => path.join(os.tmpdir(), `inkwell-lazy-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);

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

(async () => {
  const base = tmp();
  let plain = null;
  await fsp.mkdir(base, { recursive: true });
  try {
    const ws = await createProject({ mode: 'normal', parentPath: base, name: 'Lazy Index' });
    await fsp.mkdir(path.join(ws.root, '正文/第一卷'), { recursive: true });
    for (let i = 0; i < 200; i += 1) {
      await fsp.writeFile(
        path.join(ws.root, '正文/第一卷', `章${String(i).padStart(3, '0')}.txt`),
        `这是一段测试正文 ${i} ` + 'x'.repeat(120),
        'utf8'
      );
    }

    await ws.open();
    const docs = Object.values(ws.manifest.docs);
    const newDocs = docs.filter((doc) => doc.indexed === false);
    const chapterTexts = newDocs.filter((doc) => /^正文\/第一卷\/章\d+\.txt$/.test(doc.path));
    assert.strictEqual(chapterTexts.length, 200, '新文件应进入索引但不读取正文');
    assert(newDocs.every((doc) => doc.wordCount === 0), '未读正文的字数应为 0');
    const target = chapterTexts.find((doc) => doc.path.endsWith('章007.txt'));
    assert(target, '目标文件应在索引中');
    assert.strictEqual(
      ws.getPublicState().docs[target.id].indexed,
      false,
      '公共状态应暴露未索引标记，供界面显示待统计'
    );

    const started = Date.now();
    const data = await ws.readDoc(target.id);
    const elapsed = Date.now() - started;
    assert.strictEqual(data.content, `这是一段测试正文 7 ` + 'x'.repeat(120));
    assert(elapsed < 5000, `读取单篇不应慢：${elapsed}ms`);

    const updated = await ws.touchDocMeta(target.id, data.content, {
      encoding: data.encoding,
      eol: data.eol,
      bom: data.bom === true,
    });
    assert(updated, '应返回更新后的文档元数据');
    assert.strictEqual(updated.wordCount > 0, true, '打开后应计算字数');
    assert.strictEqual(ws.manifest.docs[target.id].indexed, true, '打开后应标记已索引');
    assert.strictEqual(ws.getPublicState().docs[target.id].indexed, true, '打开后公共状态应标记已索引');
    assert.strictEqual(ws.manifest.docs[target.id].title, '章007');

    const created = await ws.createDoc({ parent: '', name: '无标题.txt', type: 'chapter' });
    assert.strictEqual(created.content, '', '新建 txt 应为空正文，不自动加 # 标题');
    assert.match(created.doc.path, /无标题\.txt$/, '新建 txt 应自动命名');
    assert.strictEqual(created.doc.indexed, true, '新建 txt 应标记已索引');

    const plain = tmp();
    await fsp.mkdir(plain, { recursive: true });
    for (let i = 0; i < 300; i += 1) {
      await fsp.writeFile(path.join(plain, `文件${String(i).padStart(3, '0')}.txt`), `内容 ${i}`, 'utf8');
    }
    const plainWs = new NormalWorkspace(plain, null);
    const plainStarted = Date.now();
    await plainWs.open();
    const plainDocs = Object.values(plainWs.manifest.docs);
    assert.strictEqual(plainDocs.length, 300, '应索引 300 个文件名');
    assert(plainDocs.every((doc) => doc.indexed === false), '裸文件夹打开时不应读取正文');
    console.log(`LAZY INDEX TEST PASSED · 300 files indexed in ${Date.now() - plainStarted}ms`);
  } finally {
    await removeDir(base);
    if (plain) await removeDir(plain);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});