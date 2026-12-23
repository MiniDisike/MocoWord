'use strict';

const assert = require('assert');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');
const bundle = require('../main/bundle');
const { zipSync, strToU8 } = require('fflate');

(async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'inkwell-bundle-'));
  try {
    const out = path.join(base, 'story.mocoword');
    const sidecar = { version: 1, annotations: [{ id: 'anno_1', anchor: 'range', from: 0, to: 2, text: '批注' }] };
    const created = await bundle.createDocumentBundle({
      outPath: out,
      mainFile: 'story.txt',
      mainContent: '雨下得很慢，像有人在屋檐上写字。\n',
      sidecar,
      assets: [{ name: 'images/cover.txt', data: Buffer.from('asset-bytes') }],
    });
    assert.strictEqual(created.mainFile, 'story.txt');
    assert.strictEqual(created.assets, 1);
    assert(created.bytes > 0);

    const read = await bundle.readDocumentBundle(out);
    assert.strictEqual(read.mainFile, 'story.txt');
    assert.strictEqual(read.mainContent, '雨下得很慢，像有人在屋檐上写字。\n');
    assert.deepStrictEqual(read.sidecar, sidecar);
    assert.strictEqual(read.assets.length, 1);
    assert.strictEqual(read.assets[0].name, 'images/cover.txt');
    assert.strictEqual(read.assets[0].data.toString(), 'asset-bytes');

    assert(read.readme.includes('相关资料为主文档的资料集'), '中文说明');
    assert(read.readme.includes('download and install the open-source project MoCoWord'), '英文说明');
    assert(read.readme.includes('https://github.com/MiniDisike/MocoWord'), '项目地址');

    const legacyPath = path.join(base, 'legacy.mocoword');
    await fsp.writeFile(
      legacyPath,
      Buffer.from(
        zipSync({
          'story.md': strToU8('旧资料包正文'),
          'MocoWord/metadata.json': strToU8(JSON.stringify({ format: 'mocoword-bundle', mainFile: 'story.md' })),
          'MocoWord/assets/a/b.png': new Uint8Array([1, 2, 3]),
        })
      )
    );
    const legacy = await bundle.readDocumentBundle(legacyPath);
    assert.strictEqual(legacy.mainContent, '旧资料包正文', 'legacy bundle content');
    assert.strictEqual(legacy.assets.length, 1, 'legacy bundle assets');
    assert.strictEqual(legacy.assets[0].data.length, 3, 'legacy asset bytes');

    const readme = bundle.buildBundleReadme({ mainFile: 'a.md', assetCount: 0 });
    assert(readme.includes('Main document: a.md'));
    assert(readme.includes('主文档：a.md'));

    await assert.rejects(
      () => bundle.createDocumentBundle({ outPath: out, mainFile: '../evil.txt', mainContent: '' }),
      /主文档名不合法/
    );

    console.log('ALL BUNDLE TESTS PASSED');
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error('TEST FAILED', err);
  process.exit(1);
});
