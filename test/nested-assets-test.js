'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');
const { createProject, NormalWorkspace } = require('../main/workspace');
const { preflightExport, createAssetLoader } = require('../main/export');
const bundle = require('../main/bundle');

const tmp = () => path.join(os.tmpdir(), `moco-nested-assets-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);

async function removeDir(dir) {
  for (let i = 0; i < 12; i += 1) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch (_) {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

function crc32(buffer) {
  let c = ~0;
  for (const byte of buffer) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function pngBuffer(width = 120, height = 80) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      raw[offset] = 30;
      raw[offset + 1] = 120;
      raw[offset + 2] = 210;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

(async () => {
  const base = tmp();
  await fsp.mkdir(base, { recursive: true });
  try {
    const nested = await createProject({ mode: 'normal', parentPath: base, name: '子工作区' });
    const created = await nested.createDoc({
      parent: '',
      name: '要修改的.txt',
      type: 'chapter',
      content: '初始正文\n',
    });
    const png = pngBuffer(320, 180);
    const imported = await nested.importImageBuffer({
      docId: created.doc.id,
      name: '图.png',
      data: png,
    });
    const content = `# 图片\n\n![图注](/${imported.asset.path})\n`;
    await nested.writeDoc({ docId: created.doc.id, content });

    // Open the ancestor workspace. The parent indexes the same file with a
    // different docId, and its manifest has no asset entry for the nested image.
    const parent = new NormalWorkspace(base, null);
    await parent.open();
    const parentDoc = Object.values(parent.allDocs()).find((doc) => doc.path === '子工作区/要修改的.txt');
    assert(parentDoc, 'parent workspace should index nested document');
    assert.notStrictEqual(parentDoc.id, created.doc.id, 'parent docId differs from nested docId');
    assert(!(parent.manifest.assets || []).some((asset) => asset.path === imported.asset.path), 'parent manifest does not own nested asset');

    // Display / protocol path.
    const read = await parent.readAssetByPath(imported.asset.path);
    assert(read.data.equals(png), 'nested asset bytes readable through parent workspace');
    assert.strictEqual(read.asset.mime, 'image/png');
    assert.strictEqual(read.asset.width, 320);
    assert.strictEqual(read.asset.height, 180);
    assert.strictEqual(
      await parent.readAssetDataUrl(imported.asset.path),
      `data:image/png;base64,${png.toString('base64')}`
    );

    // Export preflight and loader path.
    const analysis = await parent.analyzeImages([
      {
        docId: parentDoc.id,
        title: parentDoc.title,
        path: parentDoc.path,
        content: await parent.readDocContent(parentDoc.id),
      },
    ]);
    assert.strictEqual(analysis.missing.length, 0, 'nested image should not be reported missing');
    assert.strictEqual(analysis.images.length, 1);
    assert.strictEqual(analysis.images[0].rel, imported.asset.path);
    assert.strictEqual(analysis.images[0].width, 320);
    const preflight = await preflightExport({
      workspace: parent,
      payload: { scope: 'doc', docId: parentDoc.id },
    });
    assert.strictEqual(preflight.missing.length, 0);
    assert.strictEqual(preflight.hasImages, true);
    assert.strictEqual(preflight.availability.html, true);
    const loader = createAssetLoader(parent);
    const loaded = await loader(parentDoc.path, `/${imported.asset.path}`);
    assert(loaded && loaded.data.equals(png), 'export asset loader resolves nested asset');

    // Document bundle export from the parent workspace should carry the nested image.
    const bundlePath = path.join(base, '嵌套图片.moco');
    await parent.exportDocumentBundle(parentDoc.id, bundlePath);
    const parsedBundle = await bundle.readDocumentBundle(bundlePath);
    assert.strictEqual(parsedBundle.assets.length, 1, 'document bundle includes nested asset');
    assert(parsedBundle.assets[0].data.equals(png), 'document bundle stores nested asset bytes');

    // A parent workspace must not delete an asset owned by the nested workspace.
    await assert.rejects(
      () => parent.removeImageAsset({ assetPath: imported.asset.path }),
      /子工作区/
    );
    assert(fs.existsSync(path.join(nested.root, ...imported.asset.path.split('/'))), 'nested asset file kept');

    // Missing nested assets still fail cleanly.
    await assert.rejects(() => parent.readAssetByPath('assets/doc_missing/nope.png'), /图片资产不存在/);

    console.log('NESTED ASSETS TEST PASSED');
  } finally {
    await removeDir(base);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
