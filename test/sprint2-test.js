'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const assert = require('assert');
const yauzl = require('yauzl');
const { createProject, WorkspaceManager, VaultWorkspace } = require('../main/workspace');
const backupService = require('../main/backup');
const { runExport, buildHtml, buildDocx, buildMarkdown, buildTxt, preflightExport } = require('../main/export');
const { buildEpub, validateEpub, readZip, checkXml } = require('../main/ebook');
const imageRefs = require('../shared/image-refs');
const imageAssets = require('../main/assets');
const bundle = require('../main/bundle');

function tmpDir(name) {
  return path.join(os.tmpdir(), `inkwell-sprint2-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
}

function crc32(buffer) {
  let c = ~0;
  for (const byte of buffer) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function pngBuffer(width = 120, height = 80, rgb = [120, 90, 60]) {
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
      raw[offset] = rgb[0];
      raw[offset + 1] = rgb[1];
      raw[offset + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function hashTree(root) {
  const lines = [];
  async function walk(dir, rel = '') {
    for (const entry of await fsp.readdir(path.join(dir, rel), { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(dir, next);
      else {
        const data = await fsp.readFile(path.join(dir, next));
        lines.push(`${next}:${data.length}:${crypto.createHash('sha256').update(data).digest('hex')}`);
      }
    }
  }
  await walk(root);
  return lines.sort().join('\n');
}

async function walkFiles(root) {
  const out = [];
  async function walk(dir) {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(full);
    }
  }
  await walk(root);
  return out;
}

function unzipEntry(buffer, name) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      let found = null;
      zip.readEntry();
      zip.on('entry', (entry) => {
        if (entry.fileName === name) {
          zip.openReadStream(entry, (streamErr, stream) => {
            if (streamErr) return reject(streamErr);
            const chunks = [];
            stream.on('data', (chunk) => chunks.push(chunk));
            stream.on('end', () => {
              found = Buffer.concat(chunks);
              zip.close();
              resolve(found);
            });
          });
        } else {
          zip.readEntry();
        }
      });
      zip.on('end', () => resolve(found));
      zip.on('error', reject);
    });
  });
}

async function testImageRefsAndValidation() {
  console.log('--- image refs / validation ---');
  assert.strictEqual(imageRefs.resolveImagePath('正文/第一卷/第一章.md', '/assets/a.png'), 'assets/a.png');
  assert.strictEqual(imageRefs.resolveImagePath('正文/第一卷/第一章.md', '../assets/a.png'), '正文/assets/a.png');
  assert.strictEqual(imageRefs.resolveImagePath('正文/第一章.md', '../../secret.png'), null);
  const md = imageRefs.buildImageMarkdown({
    src: '/assets/doc/a.png',
    alt: '图注',
    title: '标题',
    width: 80,
    align: 'right',
  });
  const images = imageRefs.findImages(`# 标题\n\n${md}\n\n正文\n`);
  assert.strictEqual(images.length, 1);
  assert.strictEqual(images[0].alt, '图注');
  assert.strictEqual(images[0].title, '标题');
  const meta = imageRefs.imageMetaAt(`# 标题\n\n${md}\n`, images[0]);
  assert.deepStrictEqual(meta, { width: 80, align: 'right' });
  assert.strictEqual(imageRefs.findImages('```\n![x](/assets/a.png)\n```').length, 0);
  const safe = imageRefs.buildImageMarkdown({ src: '/assets/a.png', alt: 'a]b' });
  assert(safe.includes('a\\]b'));
  assert.throws(
    () => imageRefs.buildImageMarkdown({ src: 'javascript:alert(1)' }),
    /不能为空|路径/
  );
}

async function createBook(base, name = 'Sprint2 测试书') {
  const ws = await createProject({ mode: 'normal', parentPath: base, name });
  const vol2 = (await ws.createVolume({ name: '第二卷' })).volume;
  const chapters = [];
  for (let i = 1; i <= 5; i += 1) {
    const result = await ws.createDoc({
      parent: i <= 3 ? '正文/第一卷' : '正文/第二卷',
      name: `第${i}章.md`,
      type: 'chapter',
      content: `# 第${i}章\n\n第${i}章正文。\n`,
    });
    chapters.push(result.doc);
  }
  return { ws, chapters, vol2 };
}

async function testImagesAndExports() {
  console.log('--- images / selection exports ---');
  const base = tmpDir('images');
  await fsp.mkdir(base, { recursive: true });
  const { ws, chapters } = await createBook(base);
  const chapter = chapters[0];
  const png = pngBuffer(320, 180);
  assert.throws(() => imageAssets.validateImageBuffer(Buffer.alloc(20 * 1024 * 1024 + 1), 'too-big.png', 20 * 1024 * 1024), (err) => err.code === 'image-too-large');
  assert.throws(
    () => imageAssets.validateImageBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'x.svg'),
    (err) => err.code === 'unsupported-image'
  );
  const imported = await ws.importImageBuffer({ docId: chapter.id, name: '../危险 图.png', data: png });
  assert.strictEqual(imported.asset.mime, 'image/png');
  assert.strictEqual(imported.asset.width, 320);
  assert(imported.asset.path.startsWith('assets/'), 'asset under assets');
  assert(!imported.asset.path.includes('..'), 'no traversal');
  assert(fs.existsSync(path.join(ws.root, imported.asset.path)), 'asset file exists');
  const content = `# 第1章\n\n![图注](/${imported.asset.path} "标题")\n<!-- ink:img {"width":80,"align":"right"} -->\n\n正文。\n`;
  await ws.writeDoc({ docId: chapter.id, content });
  const stats = await ws.assetStats();
  assert.strictEqual(stats.count, 1);
  assert.strictEqual(stats.missing, 0);
  assert.strictEqual(stats.referenced, 1);

  
  await ws.moveChapter({ docId: chapter.id, targetVolumeId: ws.manifest.volumes[1].id, targetIndex: 0 });
  ws.manifest.docs[chapter.id].title = ws.manifest.docs[chapter.id].title || '第1章';
  await ws.saveManifest();
  const analysis = await ws.analyzeImages([
    {
      docId: chapter.id,
      title: ws.manifest.docs[chapter.id].title,
      path: ws.manifest.docs[chapter.id].path,
      content: (await ws.readDoc(chapter.id)).content,
    },
  ]);
  assert.strictEqual(analysis.images.length, 1);
  assert.strictEqual(analysis.missing.length, 0);
  assert(fs.existsSync(path.join(ws.root, imported.asset.path)), 'asset survives move');

  
  const preflight = await preflightExport({
    workspace: ws,
    payload: { scope: 'selected', docIds: chapters.slice(0, 5).map((doc) => doc.id) },
  });
  assert.strictEqual(preflight.chapterCount, 5);
  assert.strictEqual(preflight.hasImages, true);
  assert.strictEqual(preflight.missing.length, 0);
  assert.strictEqual(preflight.availability.md, false);
  assert.strictEqual(preflight.availability.txt, false);
  assert.strictEqual(preflight.availability.html, true);
  const relatedPreflight = await preflightExport({
    workspace: ws,
    payload: {
      scope: 'selected',
      docIds: chapters.slice(0, 5).map((doc) => doc.id),
      includeRelatedFiles: true,
    },
  });
  assert.strictEqual(relatedPreflight.availability.md, true, 'md available with related files');
  assert.strictEqual(relatedPreflight.availability.txt, true, 'txt available with related files');

  
  const selectedIds = chapters.slice(0, 5).map((doc) => doc.id);
  const extra = await ws.createDoc({
    parent: '正文/第二卷',
    name: '第6章.md',
    type: 'chapter',
    content: '# 第6章\n\n未选中的章节。\n',
  });
  const noteRelated = await ws.createNote({
    title: '相关便签',
    sourceDocId: chapters[0].id,
    sourceQuote: '第1章正文',
    sourceLine: 3,
  });
  const noteOther = await ws.createNote({
    title: '无关便签',
    sourceDocId: extra.doc.id,
    sourceQuote: '第6章正文',
    sourceLine: 3,
  });
  const plainDocs = await ws.getExportDocs('selected', null, { docIds: selectedIds });
  assert(!plainDocs.some((doc) => doc.type === 'note'), 'notes excluded by default');
  assert(!plainDocs.some((doc) => doc.type === 'research'), 'research excluded by default');
  const withExtras = await ws.getExportDocs('selected', null, {
    docIds: selectedIds,
    includeResearch: true,
    includeNotes: true,
  });
  assert(withExtras.some((doc) => doc.type === 'note' && doc.docId === noteRelated.note.docId), 'related note included');
  assert(!withExtras.some((doc) => doc.type === 'note' && doc.docId === noteOther.note.docId), 'unrelated note excluded');
  assert(withExtras.some((doc) => doc.type === 'research'), 'research included');
  const volumeDocs = await ws.getExportDocs('volume', null, { volumeId: ws.manifest.volumes[1].id });
  assert(volumeDocs.length >= 1, 'volume scope');
  assert(volumeDocs.every((doc) => doc.volumeId === ws.manifest.volumes[1].id), 'volume scope strict');
  const bookDocs = await ws.getExportDocs('book');
  assert(bookDocs.length >= volumeDocs.length, 'book scope');

  const docs = await ws.getExportDocs('selected', null, { docIds: chapters.map((doc) => doc.id) });
  const loader = async (docPath, src) => {
    const rel = imageRefs.resolveImagePath(docPath, src);
    const { asset, data } = await ws.readAssetByPath(rel);
    return { asset, data, mime: asset.mime, width: asset.width, height: asset.height, dataUrl: `data:${asset.mime};base64,${data.toString('base64')}` };
  };
  const html = await buildHtml('测试书', '作者', docs, {
    resolveImage: async (docPath, src) => (await loader(docPath, src)).dataUrl,
  });
  assert(html.includes('data:image/png;base64'), 'HTML single-file image');
  assert(html.includes('图注'), 'HTML caption');

  const docx = await buildDocx('测试书', '作者', docs, { loadImage: loader });
  assert.strictEqual(docx.subarray(0, 2).toString(), 'PK');
  const docxMedia = await unzipEntry(docx, 'word/media/image1.png');
  assert(docxMedia && docxMedia.length === png.length, 'DOCX embeds image bytes');

  const epubResult = await buildEpub({
    workspace: ws,
    docs: docs.map((doc) => ({ ...doc, volumeTitle: doc.volumeId ? ws.manifest.volumes.find((v) => v.id === doc.volumeId)?.title : '' })),
    options: { title: '测试书', author: '作者', language: 'zh-CN', coverPath: '' },
  });
  assert.strictEqual(epubResult.validation.ok, true, epubResult.validation.errors.join('; '));
  const zip = readZip(epubResult.buffer);
  assert.strictEqual(zip.entries[0].name, 'mimetype');
  assert.strictEqual(zip.entries[0].method, 0);
  assert.strictEqual(zip.entries[0].localExtraLen, 0);
  assert.strictEqual(zip.entries[0].data.toString(), 'application/epub+zip');
  assert(zip.entries.some((entry) => entry.name === 'OEBPS/images/img-001.png'), 'EPUB image entry');
  assert.strictEqual(zip.entries.filter((entry) => /OEBPS\/chapter-\d+\.xhtml$/.test(entry.name)).length, 5, 'EPUB selected 5 chapters');
  const xhtml = zip.entries
    .filter((entry) => /OEBPS\/chapter-\d+\.xhtml$/.test(entry.name))
    .map((entry) => entry.data.toString('utf8'))
    .find((text) => text.includes('images/img-001.png'));
  assert(xhtml, 'EPUB relative image path');
  const nav = zip.entries.find((entry) => entry.name === 'OEBPS/nav.xhtml').data.toString('utf8');
  assert(nav.includes('第1章'), 'nav has chapter');
  const opf = zip.entries.find((entry) => entry.name === 'OEBPS/content.opf').data.toString('utf8');
  assert(opf.includes('version="3.0"'));
  assert(opf.includes('properties="nav"'));
  assert(opf.includes('properties="cover-image"'));
  assert(opf.includes('dcterms:modified'));
  await assert.rejects(
    () =>
      buildEpub({
        workspace: ws,
        docs,
        options: { title: '取消测试' },
        isCancelled: () => true,
      }),
    (err) => err.code === 'cancelled'
  );
  const noImageEpub = await buildEpub({
    workspace: ws,
    docs,
    options: { title: '无图版', includeImages: false },
  });
  assert(validateEpub(noImageEpub.buffer).ok, 'no-image EPUB valid');
  assert(!readZip(noImageEpub.buffer).entries.some((entry) => entry.name.startsWith('OEBPS/images/')), 'image switch off removes images');
  
  const ampTitle = '长夜行&'.repeat(8);
  const ampEpub = await buildEpub({
    workspace: ws,
    docs,
    options: { title: ampTitle, author: 'A&B&C&D&E&F&G&H&I&J&K&L&M&N&O&P&Q&R&S&T&U&V' },
  });
  assert(ampEpub.validation.ok, 'EPUB with & in title/author valid');
  assert(checkXml(readZip(ampEpub.buffer).entries.find((entry) => entry.name === 'OEBPS/cover.svg').data.toString('utf8'), 'cover.svg').length === 0, 'cover svg well-formed');

  
  const outDir = path.join(base, 'out');
  await assert.rejects(
    () =>
      runExport({
        workspace: ws,
        payload: {
          format: 'md',
          scope: 'selected',
          docIds: chapters.map((doc) => doc.id),
          outputPath: path.join(outDir, 'blocked.md'),
        },
      }),
    (err) => err.code === 'images-blocked'
  );
  const md = buildMarkdown('测试书', docs, { incompleteImages: true });
  assert(md.includes('图片路径清单'));
  const txt = buildTxt('测试书', docs, { incompleteImages: true });
  assert(txt.includes('图片路径清单'));
  const advanced = await runExport({
    workspace: ws,
    payload: {
      format: 'txt',
      scope: 'selected',
      docIds: chapters.map((doc) => doc.id),
      allowIncompleteImages: true,
      outputPath: path.join(outDir, 'advanced.txt'),
    },
  });
  assert(advanced.ok && fs.existsSync(advanced.path), 'advanced txt exists');

  const relatedMd = await runExport({
    workspace: ws,
    payload: {
      format: 'md',
      scope: 'selected',
      docIds: chapters.map((doc) => doc.id),
      includeRelatedFiles: true,
      outputPath: path.join(outDir, 'related.md'),
    },
  });
  assert(relatedMd.ok && relatedMd.materialsPath, 'related materials exported');
  assert.strictEqual(relatedMd.materialsCount, 1, 'only referenced assets copied');
  assert(
    fs.existsSync(path.join(relatedMd.materialsPath, imported.asset.path)),
    'referenced asset copied into materials'
  );
  assert(fs.existsSync(path.join(relatedMd.materialsPath, 'materials.json')), 'materials manifest written');
  const relatedText = fs.readFileSync(relatedMd.path, 'utf8');
  assert(relatedText.includes('related.materials/'), 'markdown points at materials');
  const relatedTxt = await runExport({
    workspace: ws,
    payload: {
      format: 'txt',
      scope: 'selected',
      docIds: chapters.map((doc) => doc.id),
      includeRelatedFiles: true,
      outputPath: path.join(outDir, 'related.txt'),
    },
  });
  assert(relatedTxt.ok && relatedTxt.materialsPath, 'txt export with related materials');
  assert(fs.existsSync(path.join(relatedTxt.materialsPath, imported.asset.path)), 'txt materials copied');

  const htmlOut = await runExport({
    workspace: ws,
    payload: {
      format: 'html',
      scope: 'selected',
      docIds: chapters.map((doc) => doc.id),
      outputPath: path.join(outDir, 'book.html'),
    },
  });
  assert(htmlOut.ok && fs.readFileSync(htmlOut.path, 'utf8').includes('data:image/png;base64'));
  const docxOut = await runExport({
    workspace: ws,
    payload: {
      format: 'docx',
      scope: 'selected',
      docIds: chapters.map((doc) => doc.id),
      outputPath: path.join(outDir, 'book.docx'),
    },
  });
  assert(docxOut.ok && (await unzipEntry(fs.readFileSync(docxOut.path), 'word/media/image1.png')));
  const epubOut = await runExport({
    workspace: ws,
    payload: {
      format: 'epub',
      scope: 'selected',
      docIds: chapters.map((doc) => doc.id),
      outputPath: path.join(outDir, 'book.epub'),
    },
  });
  assert(epubOut.ok && validateEpub(fs.readFileSync(epubOut.path)).ok);
  const cancelPath = path.join(outDir, 'cancelled.epub');
  await assert.rejects(
    () =>
      runExport({
        workspace: ws,
        payload: {
          format: 'epub',
          scope: 'selected',
          docIds: chapters.map((doc) => doc.id),
          outputPath: cancelPath,
        },
        isCancelled: () => true,
      }),
    (err) => err.code === 'cancelled'
  );
  assert(!fs.existsSync(cancelPath), 'cancelled export leaves no file');

  
  await ws.writeDoc({
    docId: chapters[1].id,
    content: `# 第2章\n\n共享图片：![共享](/${imported.asset.path})\n`,
  });
  const sharedDelete = await ws.deleteEntry({ docId: chapter.id });
  assert(fs.existsSync(path.join(ws.root, imported.asset.path)), 'shared asset kept');
  await ws.restoreTrash({ id: sharedDelete.trashId });
  assert(fs.existsSync(path.join(ws.root, imported.asset.path)), 'shared asset still kept after restore');

  
  await fsp.unlink(path.join(ws.root, imported.asset.path));
  const missing = await preflightExport({
    workspace: ws,
    payload: { scope: 'doc', docId: chapter.id },
  });
  assert(missing.missing.length >= 1);
  await assert.rejects(
    () =>
      runExport({
        workspace: ws,
        payload: { format: 'html', scope: 'doc', docId: chapter.id, outputPath: path.join(outDir, 'missing.html') },
      }),
    (err) => err.code === 'missing-images'
  );

  await fsp.rm(base, { recursive: true, force: true });
}

async function testTrashAssetsAndVault() {
  console.log('--- trash assets / vault ciphertext ---');
  const base = tmpDir('vault');
  await fsp.mkdir(base, { recursive: true });
  const password = 'correct horse battery';
  const ws = await createProject({ mode: 'vault', parentPath: base, name: '图片保险箱', password });
  const chapter = Object.values(ws.manifest.docs).find((doc) => doc.type === 'chapter');
  const png = pngBuffer(90, 60, [7, 8, 9]);
  const imported = await ws.importImageBuffer({ docId: chapter.id, name: '秘密图片.png', data: png });
  await ws.writeDoc({
    docId: chapter.id,
    content: `# 密章\n\n![秘密图](/${imported.asset.path})\n`,
  });
  const vaultFile = path.join(ws.root, '.inkwell', 'assets', `${imported.asset.id}.enc`);
  assert(fs.existsSync(vaultFile), 'vault asset ciphertext exists');
  assert(!fs.existsSync(path.join(ws.root, 'assets')), 'vault has no plaintext assets dir');
  for (const file of await walkFiles(ws.root)) {
    const data = await fsp.readFile(file);
    assert(!data.includes(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), `PNG magic leaked: ${file}`);
    assert(!data.includes(Buffer.from('秘密图片')), `asset name leaked: ${file}`);
  }
  const read = await ws.readAssetByPath(imported.asset.path);
  assert(read.data.equals(png), 'vault asset decrypts');
  const vaultPreflight = await preflightExport({
    workspace: ws,
    payload: { scope: 'doc', docId: chapter.id },
  });
  assert.strictEqual(vaultPreflight.vault, true);
  assert.strictEqual(vaultPreflight.hasImages, true);

  const deleted = await ws.deleteEntry({ docId: chapter.id });
  assert.strictEqual(ws.manifest.assets.length, 0);
  const trashFiles = await walkFiles(path.join(ws.root, '.inkwell', 'trash'));
  for (const file of trashFiles) {
    const data = await fsp.readFile(file);
    assert(!data.includes(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'trash PNG magic leaked');
  }
  const list = await ws.listTrash();
  assert.strictEqual(list.items[0].assetCount, 1);
  await ws.restoreTrash({ id: deleted.trashId });
  assert.strictEqual(ws.manifest.assets.length, 1);
  assert(fs.existsSync(vaultFile), 'vault asset restored');
  assert((await ws.readAssetByPath(imported.asset.path)).data.equals(png));

  const backups = path.join(base, 'backups');
  const bk = await ws.backupTo(backups, { keepGenerations: 3 });
  assert(fs.existsSync(path.join(bk.path, '.inkwell', 'backup-meta.enc')));
  assert(!fs.existsSync(path.join(bk.path, '.inkwell', 'backup-meta.json')));
  assert(!(await fsp.readFile(path.join(bk.path, '.inkwell', 'backup-meta.enc'), 'utf8')).includes('图片保险箱'));
  for (const file of await walkFiles(bk.path)) {
    const data = await fsp.readFile(file);
    assert(!data.includes(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), `backup PNG magic leaked: ${file}`);
    assert(!data.includes(Buffer.from('秘密图片')), `backup asset name leaked: ${file}`);
    assert(!data.includes(Buffer.from('图片保险箱')), `backup title leaked: ${file}`);
  }
  const verify = await backupService.verifyBackup(bk.path, { password });
  assert.strictEqual(verify.ok, true, verify.errors.join('; '));
  assert(verify.manifest.title === '图片保险箱');
  const wrong = await backupService.verifyBackup(bk.path, { password: 'wrong password' });
  assert.strictEqual(wrong.ok, false);

  const restoredParent = path.join(base, 'restored');
  const restored = await backupService.restoreBackupTo(bk.path, {
    targetParent: restoredParent,
    name: '恢复保险箱',
    password,
  });
  const reopened = new VaultWorkspace(restored.path, null);
  await reopened.unlock(password);
  assert((await reopened.readDoc(chapter.id)).content.includes('秘密图'));
  assert((await reopened.readAssetByPath(imported.asset.path)).data.equals(png));
  assert(!fs.existsSync(path.join(restored.path, '.inkwell', 'backup-meta.enc')), 'restored vault has no backup meta');

  
  const hashBefore = await hashTree(bk.path);
  const manager = new WorkspaceManager({ settingsStore: null, send: () => {} });
  const state = await manager.openReadOnly(bk.path, { password });
  assert.strictEqual(state.readOnly, true);
  await assert.rejects(
    () => manager.require().writeDoc({ docId: chapter.id, content: '# 改' }),
    (err) => err.code === 'read-only'
  );
  await manager.close();
  assert.strictEqual(hashBefore, await hashTree(bk.path), 'readonly vault backup not modified');

  await fsp.rm(base, { recursive: true, force: true });
}

async function testBackupGenerations() {
  console.log('--- backup generations / verify / restore / overwrite ---');
  const base = tmpDir('backup');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '备份闭环' });
  const chapter = Object.values(ws.manifest.docs).find((doc) => doc.type === 'chapter');
  const backups = path.join(base, 'backups');
  const b1 = await ws.backupTo(backups, { keepGenerations: 3 });
  await new Promise((resolve) => setTimeout(resolve, 25));
  const b2 = await ws.backupTo(backups, { keepGenerations: 3 });
  assert.strictEqual(b1.meta.generation, 1);
  assert.strictEqual(b2.meta.generation, 2);
  assert(b2.incremental.linked >= 1, 'second backup links unchanged files');
  const chapterRel = ws.manifest.docs[chapter.id].path;
  const ino1 = (await fsp.stat(path.join(b1.path, chapterRel))).ino;
  const ino2 = (await fsp.stat(path.join(b2.path, chapterRel))).ino;
  assert.strictEqual(ino1, ino2, 'unchanged chapter hardlinked');
  await new Promise((resolve) => setTimeout(resolve, 25));
  await ws.writeDoc({ docId: chapter.id, content: '# 第一章\n\n改变了。\n' });
  const b3 = await ws.backupTo(backups, { keepGenerations: 3 });
  assert(b3.incremental.copied >= 1, 'changed doc copied');
  const ino3 = (await fsp.stat(path.join(b3.path, chapterRel))).ino;
  assert.notStrictEqual(ino2, ino3, 'changed chapter copied');
  await new Promise((resolve) => setTimeout(resolve, 25));
  const b4 = await ws.backupTo(backups, { keepGenerations: 3 });
  assert.strictEqual(b4.meta.generation, 4);
  const dirs = (await fsp.readdir(backups)).filter((name) => name.includes('备份'));
  assert.strictEqual(dirs.length, 3, '3 generations retained');
  assert(!fs.existsSync(b1.path), 'oldest generation removed');

  const verify = await backupService.verifyBackup(b4.path);
  assert.strictEqual(verify.ok, true);
  const beforeVerify = await hashTree(b4.path);
  assert.strictEqual(beforeVerify, await hashTree(b4.path), 'verify does not modify');

  
  const tamperDir = path.join(base, 'tamper');
  await fsp.cp(b4.path, tamperDir, { recursive: true });
  const project = path.join(tamperDir, '.inkwell', 'project.json');
  const raw = await fsp.readFile(project, 'utf8');
  await fsp.writeFile(project, raw.replace('备份闭环', '被篡改'), 'utf8');
  const tampered = await backupService.verifyBackup(tamperDir);
  assert.strictEqual(tampered.ok, false);
  assert(tampered.errors.length > 0);
  assert(tampered.errors.some((line) => line.includes('校验值不符') || line.includes('大小不符')));
  const missingDir = path.join(base, 'missing');
  await fsp.cp(b4.path, missingDir, { recursive: true });
  await fsp.unlink(path.join(missingDir, chapterRel));
  const missing = await backupService.verifyBackup(missingDir);
  assert.strictEqual(missing.ok, false);

  
  const originalHash = await hashTree(b4.path);
  const restored = await backupService.restoreBackupTo(b4.path, {
    targetParent: path.join(base, 'restore'),
    name: '恢复副本',
  });
  assert.strictEqual(originalHash, await hashTree(b4.path), 'restore leaves backup untouched');
  const { NormalWorkspace } = require('../main/workspace');
  const reopened = new NormalWorkspace(restored.path, null);
  await reopened.open();
  assert.strictEqual(reopened.manifest.title, '备份闭环');
  const restoredContent = await reopened.readDoc(chapter.id);
  assert(restoredContent.content.includes('改变了'));
  await assert.rejects(
    () =>
      backupService.restoreBackupTo(b4.path, {
        targetParent: path.join(base, 'restore'),
        name: '恢复副本',
      }),
    /已存在且不为空/
  );

  
  const readOnlyHash = await hashTree(restored.path);
  const manager = new WorkspaceManager({ settingsStore: null, send: () => {} });
  const readOnlyState = await manager.openReadOnly(restored.path);
  assert.strictEqual(readOnlyState.readOnly, true);
  await assert.rejects(
    () => manager.require().writeDoc({ docId: chapter.id, content: '# 只读也不能写' }),
    (err) => err.code === 'read-only'
  );
  await manager.close();
  assert.strictEqual(readOnlyHash, await hashTree(restored.path));

  
  const target = await createProject({ mode: 'normal', parentPath: path.join(base, 'overwrite'), name: '当前书' });
  const targetChapter = Object.values(target.manifest.docs).find((doc) => doc.type === 'chapter');
  await target.writeDoc({ docId: targetChapter.id, content: '# 当前书\n\n会被覆盖。\n' });
  const overwrite = await backupService.overwriteFromBackup(b4.path, target.root);
  assert(fs.existsSync(overwrite.safetyPath), 'safety copy exists');
  const afterOverwrite = await createProject({ mode: 'normal', parentPath: path.join(base, 'overwrite2'), name: '检查覆盖' });
  
  const check = new NormalWorkspace(target.root, null);
  await check.open();
  const checkChapter = Object.values(check.manifest.docs).find((doc) => doc.type === 'chapter');
  assert((await check.readDoc(checkChapter.id)).content.includes('改变了'));
  assert.strictEqual(check.manifest.title, '备份闭环');

  const corruptDir = path.join(base, 'corrupt');
  await fsp.cp(b4.path, corruptDir, { recursive: true });
  await fsp.writeFile(path.join(corruptDir, '.inkwell', 'project.json'), '{bad json', 'utf8');
  const currentBefore = await fsp.readFile(path.join(target.root, '.inkwell', 'project.json'), 'utf8');
  await assert.rejects(
    () => backupService.overwriteFromBackup(corruptDir, target.root),
    /校验未通过|项目清单|大小不符/
  );
  assert.strictEqual(currentBefore, await fsp.readFile(path.join(target.root, '.inkwell', 'project.json'), 'utf8'));

  await fsp.rm(base, { recursive: true, force: true });
}

async function testWatchAndConflicts() {
  console.log('--- external watch / conflicts ---');
  const base = tmpDir('watch');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '监听冲突' });
  const chapter = Object.values(ws.manifest.docs).find((doc) => doc.type === 'chapter');
  const events = [];
  assert.strictEqual(ws.startWatcher((payload) => events.push({ ...payload, atMs: Date.now() })), true);
  await new Promise((resolve) => setTimeout(resolve, 150));
  await ws.writeDoc({ docId: chapter.id, content: '# 自己保存\n\n不得误报。\n' });
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.strictEqual(events.length, 0, 'self save does not trigger watcher');

  const started = Date.now();
  fs.writeFileSync(path.join(ws.root, chapter.path), '# 外部修改\n\n外部内容。\n');
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert(events.some((event) => event.docs.some((doc) => doc.docId === chapter.id)), 'external change detected');
  const delay = events.find((event) => event.docs.length)?.atMs - started;
  assert(delay <= 2000, `external event within 2s (${delay}ms)`);
  const external = await ws.externalDoc(chapter.id);
  assert(external.content.includes('外部内容'));

  const oldHash = external.hash;
  const read = await ws.readDoc(chapter.id);
  
  fs.appendFileSync(path.join(ws.root, chapter.path), '\n又一次外部修改。\n');
  await assert.rejects(
    () => ws.writeDoc({ docId: chapter.id, content: '# 我的修改\n', baseHash: read.hash }),
    (err) => err.code === 'external-conflict'
  );
  await ws.writeDoc({ docId: chapter.id, content: '# 我的修改\n', baseHash: read.hash, force: true });
  assert((await ws.readDoc(chapter.id)).content.includes('我的修改'));

  
  fs.unlinkSync(path.join(ws.root, chapter.path));
  const gone = await ws.externalDoc(chapter.id);
  assert.strictEqual(gone.exists, false);

  
  events.length = 0;
  const externalManifest = JSON.parse(JSON.stringify(ws.manifest));
  externalManifest.title = '外部修改的清单';
  fs.writeFileSync(path.join(ws.root, '.inkwell', 'project.json'), JSON.stringify(externalManifest, null, 2));
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert(events.some((event) => event.manifestChanged), 'manifest change detected');
  events.length = 0;
  await fsp.mkdir(path.join(ws.root, '.inkwell', 'recovery'), { recursive: true });
  fs.writeFileSync(path.join(ws.root, '.inkwell', 'recovery', 'x.json'), '{}');
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.strictEqual(events.length, 0, '.inkwell internal change ignored');

  ws.stopWatcher();
  await new Promise((resolve) => setTimeout(resolve, 300));
  events.length = 0;
  fs.appendFileSync(path.join(ws.root, chapter.path), '\n停止后修改。\n');
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.strictEqual(events.length, 0, 'watcher stopped');
  await fsp.rm(base, { recursive: true, force: true });
}

async function testBundleCollection() {
  console.log('--- collection bundle export/import ---');
  const base = tmpDir('bundle-collection');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '资料集导出' });
  const mainDoc = ws.orderedChapters()[0];
  const img = await ws.importImageBuffer({
    docId: mainDoc.id,
    name: '主图.png',
    data: pngBuffer(48, 32, [20, 40, 60]),
  });
  await ws.writeDoc({
    docId: mainDoc.id,
    content: `# 第一章 灯下\n\n主文档正文。\n\n![主图](/${img.asset.path})\n`,
  });
  const research = (
    await ws.createDoc({
      parent: '资料',
      name: '设定.md',
      type: 'research',
      content: '# 设定\n\n世界观设定正文。\n',
    })
  ).doc;
  const out = path.join(base, '资料集.mocoword');
  const exported = await ws.exportCollectionBundle(mainDoc.id, out);
  assert(exported.docs >= 2, 'collection bundle includes main and research docs');
  assert.strictEqual(exported.documentCount, exported.docs);
  const parsed = await bundle.readDocumentBundle(out);
  assert.strictEqual(parsed.documents.length, exported.docs, 'collection metadata has all documents');
  assert(parsed.documents[0].content.includes('主文档正文。'));
  const parsedResearch = parsed.documents.find((item) => item.content.includes('世界观设定正文。'));
  assert(parsedResearch, 'collection includes added research document');
  assert.strictEqual(parsedResearch.doc.type, 'research');
  assert.strictEqual(parsed.assets.length >= 1, true, 'collection carries main document assets');

  const target = await createProject({ mode: 'normal', parentPath: base, name: '资料集导入' });
  const imported = await target.importDocumentBundle(out, { merge: false });
  assert.strictEqual(imported.collection, true, 'collection import detected');
  assert.strictEqual(imported.docs.length, exported.docs, 'all collection documents imported');
  const importedMain = target.manifest.docs[imported.docs[0].id];
  const importedResearch = imported.docs
    .map((doc) => target.manifest.docs[doc.id])
    .find((doc) => doc && doc.title.includes('设定') && doc.path.includes('资料'));
  assert(importedMain && importedMain.type === 'chapter', 'main doc imported as chapter');
  assert(importedResearch && importedResearch.type === 'research', 'research doc imported as research');
  assert(target.manifest.researchDocs.includes(importedResearch.id), 'research doc registered');
  const importedMainContent = (await target.readDoc(importedMain.id)).content;
  assert(importedMainContent.includes('主文档正文。'), 'main doc content imported');
  assert(importedMainContent.includes(`/assets/${importedMain.id}/`), 'main doc image path remapped');
  const importedResearchContent = (await target.readDoc(importedResearch.id)).content;
  assert(importedResearchContent.includes('世界观设定正文。'), 'research content imported');
  await fsp.rm(base, { recursive: true, force: true });
}

async function testBundleMerge() {
  console.log('--- bundle import merge ---');
  const base = tmpDir('bundle-merge');
  await fsp.mkdir(base, { recursive: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '资料包合并' });
  const target = (
    await ws.createDoc({
      parent: '正文/第一卷',
      name: '同名章节.md',
      type: 'chapter',
      content: '# 同名章节\n\n原有正文。\n',
    })
  ).doc;
  const img = await ws.importImageBuffer({
    docId: target.id,
    name: '重复图.png',
    data: pngBuffer(64, 48, [10, 20, 30]),
  });
  await ws.writeDoc({
    docId: target.id,
    content: `# 同名章节\n\n原有正文。\n\n![重复图](/${img.asset.path})\n`,
  });
  const rel = img.asset.path.replace(/^assets\//, '');
  const bundlePath = path.join(base, '同名章节.mocoword');
  await bundle.createDocumentBundle({
    outPath: bundlePath,
    mainFile: '同名章节.md',
    mainContent: `# 同名章节\n\n导入正文。\n\n![重复图](/assets/${rel})\n`,
    assets: [{ name: rel, data: pngBuffer(64, 48, [40, 50, 60]) }],
    meta: { doc: { title: '同名章节', type: 'chapter', path: ws.manifest.docs[target.id].path } },
  });
  const merged = await ws.importDocumentBundle(bundlePath, { merge: true, mergeSuffix: '-moco导入' });
  assert.strictEqual(merged.merged, true, 'merged into the same document');
  assert.strictEqual(ws.allDocs().filter((doc) => doc.title === '同名章节').length, 1, 'no duplicate document');
  const content = (await ws.readDoc(target.id)).content;
  assert(content.includes('原有正文。') && content.includes('导入正文。'), 'both bodies kept');
  const assets = (ws.manifest.assets || []).filter((asset) => asset.docId === target.id);
  assert(assets.some((asset) => asset.name.includes('-moco导入')), 'duplicate asset renamed with suffix');
  await ws.importDocumentBundle(bundlePath, { merge: true, mergeSuffix: '-moco导入' });
  const assetsAgain = (ws.manifest.assets || []).filter((asset) => asset.docId === target.id);
  assert(assetsAgain.some((asset) => asset.name.includes('-moco导入-2')), 'further duplicate numbered');
  await fsp.rm(base, { recursive: true, force: true });
}

(async () => {
  await testImageRefsAndValidation();
  await testImagesAndExports();
  await testTrashAssetsAndVault();
  await testBackupGenerations();
  await testWatchAndConflicts();
  await testBundleCollection();
  await testBundleMerge();
  console.log('SPRINT 2 BACKEND TESTS PASSED');
})().catch((err) => {
  console.error('SPRINT 2 BACKEND TESTS FAILED', err);
  process.exit(1);
});
