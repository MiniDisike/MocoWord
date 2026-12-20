'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const iconv = require('iconv-lite');
const importer = require('../main/importer');
const { createProject, VaultWorkspace } = require('../main/workspace');
const backupService = require('../main/backup');
const vaultCrypto = require('../main/crypto');
const { countCharacters, naturalCompare } = require('../main/util');

function tmpDir(name) {
  return path.join(
    os.tmpdir(),
    `inkwell-importer-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`
  );
}

async function walkFiles(root) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  await walk(root);
  return out;
}

async function hashTree(root) {
  const lines = [];
  for (const file of await walkFiles(root)) {
    const data = await fsp.readFile(file);
    lines.push(`${path.relative(root, file)}:${data.length}:${crypto.createHash('sha256').update(data).digest('hex')}`);
  }
  return lines.sort().join('\n');
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function utf16be(text) {
  const le = Buffer.from(text, 'utf16le');
  const out = Buffer.alloc(le.length + 2);
  out[0] = 0xfe;
  out[1] = 0xff;
  for (let i = 0; i + 1 < le.length; i += 2) {
    out[2 + i] = le[i + 1];
    out[3 + i] = le[i];
  }
  return out;
}

async function readDiskVaultManifest(ws) {
  const header = JSON.parse(await fsp.readFile(path.join(ws.root, '.inkwell', 'vault.json'), 'utf8'));
  const env = JSON.parse(await fsp.readFile(path.join(ws.root, '.inkwell', 'manifest.enc'), 'utf8'));
  const manifest = await ws.broker.decryptJson(ws.keyHandle, env, `manifest:${header.vaultId || ws.root}`);
  return { header, raw: env, manifest };
}

async function removeDirWithRetry(dir) {
  for (let i = 0; i < 8; i += 1) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch (_) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}



function testPureRules() {
  console.log('--- pure rules: filename / H1 / frontmatter ---');
  
  assert.strictEqual(importer.prepareImportFileName('序章 雨夜.md').fileName, '序章 雨夜.md');
  assert.strictEqual(importer.prepareImportFileName('章节.MARKDOWN').fileName, '章节.md');
  assert.strictEqual(importer.prepareImportFileName('笔记.txt').fileName, '笔记.txt');
  assert.strictEqual(importer.prepareImportFileName('a*b?c.md').fileName, 'abc.md');
  assert.strictEqual(importer.prepareImportFileName('a:b*c?.md').fileName, 'bc.md'); 
  assert.strictEqual(importer.prepareImportFileName('CON.txt').fileName, '_CON.txt');
  assert.strictEqual(importer.prepareImportFileName('.hidden.md').fileName, 'hidden.md');
  assert.strictEqual(importer.prepareImportFileName('  spaced .md').fileName, 'spaced.md');
  const longName = `${'很'.repeat(120)}.md`;
  const longPrepared = importer.prepareImportFileName(longName);
  assert([...longPrepared.fileName].length <= 80, 'long name trimmed to <= 80');
  assert(longPrepared.fileName.endsWith('.md'));
  assert.throws(() => importer.prepareImportFileName('book.docx'), /暂不支持，当前支持 Markdown \/ TXT/);

  
  const fmDoc = '---\ntitle: demo\n# yaml 注释\n---\n\n正文\n';
  const split = importer.splitFrontmatter(fmDoc);
  assert.strictEqual(split.hasFrontmatter, true);
  assert.strictEqual(split.frontmatter, '---\ntitle: demo\n# yaml 注释\n---');
  assert.strictEqual(split.rest, '\n正文\n');
  assert.strictEqual(importer.splitFrontmatter('---\nnot closed\n正文').hasFrontmatter, false);
  assert.strictEqual(importer.splitFrontmatter('正文\n---\n').hasFrontmatter, false);

  
  const noH1 = importer.applyImportHeading('第一段。\r\n第二段。\r\n', { stem: '雨夜', addH1: true });
  assert.strictEqual(noH1.addedH1, true);
  assert.strictEqual(noH1.content, '# 雨夜\n\n第一段。\n第二段。\n');
  const hasH1 = importer.applyImportHeading('# 已有\n\n正文\n', { stem: '雨夜', addH1: true });
  assert.strictEqual(hasH1.addedH1, false);
  assert.strictEqual(hasH1.content, '# 已有\n\n正文\n');
  const leadingBlankH1 = importer.applyImportHeading('\n\n# 已有\n\n正文\n', { stem: '雨夜', addH1: true });
  assert.strictEqual(leadingBlankH1.addedH1, false, 'leading blank lines before H1 still count');
  const h2Only = importer.applyImportHeading('## 二级\n\n正文\n', { stem: '雨夜', addH1: true });
  assert.strictEqual(h2Only.addedH1, true, 'H2 is not H1');
  assert(h2Only.content.startsWith('# 雨夜\n\n## 二级'));
  const noSpace = importer.applyImportHeading('#标题\n\n正文\n', { stem: '雨夜', addH1: true });
  assert.strictEqual(noSpace.addedH1, true, '#标题 without space is not ATX H1');
  const laterH1 = importer.applyImportHeading('前言\n\n# 后置标题\n', { stem: '雨夜', addH1: true });
  assert.strictEqual(laterH1.addedH1, true);
  assert(laterH1.content.startsWith('# 雨夜\n\n前言'));
  const fmAdded = importer.applyImportHeading('---\ntitle: t\n# yaml 注释\n---\n\n正文段落。\n', { stem: '雨夜', addH1: true });
  assert.strictEqual(fmAdded.addedH1, true);
  assert.strictEqual(fmAdded.content, '---\ntitle: t\n# yaml 注释\n---\n\n# 雨夜\n\n正文段落。\n');
  assert.strictEqual(importer.deriveImportTitle(fmAdded.content, '雨夜.md'), '雨夜', 'YAML comment not treated as title');
  const fmExisting = importer.applyImportHeading('---\ntitle: t\n---\n\n# 原题\n\n正文\n', { stem: '雨夜', addH1: true });
  assert.strictEqual(fmExisting.addedH1, false);
  assert.strictEqual(fmExisting.content, '---\ntitle: t\n---\n\n# 原题\n\n正文\n');
  assert.strictEqual(importer.deriveImportTitle(fmExisting.content, '雨夜.md'), '原题');
  const off = importer.applyImportHeading('第一段。\r\n', { stem: '雨夜', addH1: false });
  assert.strictEqual(off.addedH1, false);
  assert.strictEqual(off.content, '第一段。\n');
  assert.strictEqual(importer.deriveImportTitle(off.content, '雨夜.md'), '雨夜');
  const emptyFile = importer.applyImportHeading('', { stem: '空文件', addH1: true });
  assert.strictEqual(emptyFile.content, '# 空文件\n\n');

  
  assert.strictEqual(importer.isPathInside('C:\\Vault', 'C:\\Vault\\a.md'), true);
  assert.strictEqual(importer.isPathInside('C:\\Vault', 'C:\\VaultOther\\a.md'), false);
  assert.strictEqual(importer.isPathInside('C:\\Vault', 'D:\\Vault\\a.md'), false);
  assert.strictEqual(importer.mapDirError({ code: 'ENOENT' }), '文件夹不存在');
  assert.strictEqual(importer.mapDirError({ code: 'EACCES' }), '没有权限访问');
  assert.strictEqual(importer.mapDirError({ code: 'EPERM' }), '没有权限访问');
  assert.strictEqual(importer.mapDirError({ code: 'ENOTDIR' }), '这不是文件夹');
}



async function testLocationsAndDrives() {
  console.log('--- locations / drives ---');
  const base = tmpDir('locations');
  const desktop = path.join(base, '桌面 目录');
  const documents = path.join(base, '文档');
  const home = path.join(base, '主目录');
  await fsp.mkdir(desktop, { recursive: true });
  await fsp.mkdir(documents, { recursive: true });
  await fsp.mkdir(home, { recursive: true });
  const notDir = path.join(base, 'not-a-dir.txt');
  await fsp.writeFile(notDir, 'x');
  const fakeGetPath = (name) => {
    if (name === 'desktop') return desktop;
    if (name === 'documents') return `"${documents}"`; 
    if (name === 'downloads') throw new Error('OneDrive 路径不可用'); 
    if (name === 'home') return home;
    return '';
  };
  const quick = importer.getQuickLocations(fakeGetPath);
  assert.deepStrictEqual(quick.map((item) => item.id), ['desktop', 'documents', 'home']);
  assert.strictEqual(quick[0].label, '桌面');
  assert.strictEqual(quick[1].path, documents);
  
  const dedup = importer.getQuickLocations((name) => (name === 'desktop' ? home : name === 'documents' ? home : name === 'downloads' ? notDir : ''));
  assert.deepStrictEqual(dedup.map((item) => item.id), ['desktop']);
  assert.deepStrictEqual(importer.getQuickLocations(null), []);

  const winDrives = importer.listDrives({
    platform: 'win32',
    exists: (p) => p === 'C:\\' || p === 'D:\\',
  });
  assert.strictEqual(winDrives.length, 2);
  assert.strictEqual(winDrives[0].label, '本地磁盘 (C:)');
  assert.strictEqual(winDrives[0].path, 'C:\\');
  assert.strictEqual(winDrives[1].label, '本地磁盘 (D:)');
  const posixDrives = importer.listDrives({ platform: 'linux' });
  assert.strictEqual(posixDrives.length, 1);
  assert.strictEqual(posixDrives[0].path, '/');

  const locations = importer.getImportLocations(fakeGetPath, { platform: 'linux' });
  assert.strictEqual(locations.drives[0].path, '/');
  assert.strictEqual(locations.quick.length, 3);
  await removeDirWithRetry(base);
}



async function testListDirectory() {
  console.log('--- listDirectory ---');
  const base = tmpDir('list');
  const src = path.join(base, '中文 空格 目录');
  await fsp.mkdir(path.join(src, '子文件夹 二'), { recursive: true });
  await fsp.mkdir(path.join(src, 'alpha'), { recursive: true });
  await fsp.mkdir(path.join(src, '.hidden-dir'), { recursive: true });
  await fsp.mkdir(path.join(src, '$RECYCLE.BIN'), { recursive: true });
  await fsp.mkdir(path.join(src, 'System Volume Information'), { recursive: true });
  await fsp.writeFile(path.join(src, '第2章.md'), '# 二\n\n内容二\n');
  await fsp.writeFile(path.join(src, '第10章.md'), '# 十\n\n内容十\n');
  await fsp.writeFile(path.join(src, '笔记.TXT'), '笔记内容');
  await fsp.writeFile(path.join(src, 'book.docx'), Buffer.from('PK\x03\x04dummy'));
  await fsp.writeFile(path.join(src, 'page.html'), '<html></html>');
  await fsp.writeFile(path.join(src, 'manual.pdf'), '%PDF-1.4 dummy');
  await fsp.writeFile(path.join(src, '.hidden.md'), '# 隐藏');
  await fsp.writeFile(path.join(src, 'Thumbs.db'), 'x');
  
  let junctionOk = false;
  try {
    fs.symlinkSync(base, path.join(src, 'loop-link'), 'junction');
    junctionOk = true;
  } catch (_) {
    junctionOk = false;
  }
  const before = await hashTree(src);

  const res = await importer.listDirectory(src);
  assert.strictEqual(res.path, path.resolve(src));
  assert.strictEqual(res.parent, path.resolve(base));
  assert.strictEqual(res.truncated, false);
  const names = res.entries.map((e) => e.name);
  assert(!names.includes('.hidden-dir'), 'hidden dir filtered');
  assert(!names.includes('.hidden.md'), 'dot file filtered');
  assert(!names.includes('$RECYCLE.BIN'), '$RECYCLE.BIN filtered');
  assert(!names.includes('System Volume Information'), 'System Volume Information filtered');
  assert(!names.includes('Thumbs.db'), 'Thumbs.db filtered');
  assert(names.includes('book.docx') && names.includes('page.html') && names.includes('manual.pdf'), 'unsupported docs still listed');
  assert(names.includes('笔记.TXT'), 'uppercase ext listed');
  const dirs = res.entries.filter((e) => e.isDirectory).map((e) => e.name);
  const files = res.entries.filter((e) => !e.isDirectory).map((e) => e.name);
  
  const firstFileIndex = res.entries.findIndex((e) => e.isFile);
  assert(res.entries.slice(0, firstFileIndex).every((e) => e.isDirectory), 'folders first');
  assert(dirs.includes('子文件夹 二') && dirs.includes('alpha'));
  if (junctionOk) {
    const link = res.entries.find((e) => e.name === 'loop-link');
    assert(link && link.isDirectory && link.isSymbolicLink, 'junction listed as directory, not followed recursively');
  }
  
  const expectDirs = [...dirs].sort(naturalCompare);
  assert.deepStrictEqual(dirs, expectDirs, 'directories natural sorted');
  assert(names.indexOf('第2章.md') < names.indexOf('第10章.md'), 'natural order 2 before 10');
  const supportedNames = res.entries.filter((e) => e.supported).map((e) => e.name).sort();
  assert.deepStrictEqual(supportedNames, ['第10章.md', '第2章.md', '笔记.TXT'].sort(), 'supported flag');
  const docx = res.entries.find((e) => e.name === 'book.docx');
  assert.strictEqual(docx.supported, false);
  assert.strictEqual(docx.reason, '暂不支持，当前支持 Markdown / TXT');
  assert.strictEqual(docx.ext, '.docx');
  assert(docx.size > 0 && docx.mtimeMs > 0);
  const md = res.entries.find((e) => e.name === '第2章.md');
  assert.strictEqual(md.supported, true);
  assert.strictEqual(md.ext, '.md');
  assert.strictEqual(md.path, path.join(path.resolve(src), '第2章.md'));
  for (const dirEntry of res.entries.filter((e) => e.isDirectory)) {
    assert.strictEqual(dirEntry.size, 0);
    assert.strictEqual(dirEntry.reason, undefined);
  }
  const txt = res.entries.find((e) => e.name === '笔记.TXT');
  assert.strictEqual(txt.ext, '.txt');
  assert.strictEqual(txt.supported, true);

  
  assert.strictEqual(await hashTree(src), before, 'listDirectory leaves disk untouched');

  
  const limited = await importer.listDirectory(src, { limit: 2 });
  assert.strictEqual(limited.entries.length, 2);
  assert.strictEqual(limited.truncated, true);
  assert.strictEqual(limited.total, res.total);
  assert(limited.entries.every((e) => e.isDirectory), 'limit keeps folders first');

  
  const all = await importer.listDirectory(src, { includeHidden: true });
  assert(all.entries.some((e) => e.name === '.hidden.md'));
  assert(all.entries.some((e) => e.name === '$RECYCLE.BIN'));

  
  await assert.rejects(() => importer.listDirectory(path.join(base, 'nope')), /文件夹不存在/);
  await assert.rejects(() => importer.listDirectory(path.join(src, '第2章.md')), /这不是文件夹/);
  await assert.rejects(() => importer.listDirectory(''), /请输入文件夹路径/);
  await assert.rejects(() => importer.listDirectory('relative\\folder'), /请输入完整路径/);
  const quoted = await importer.listDirectory(`"${src}"`);
  assert.strictEqual(quoted.path, path.resolve(src));
  
  const rootPath = path.parse(path.resolve(src)).root;
  const rootListing = await importer.listDirectory(rootPath);
  assert.strictEqual(rootListing.parent, null);

  
  let deep = path.join(base, '深层 目录 with space');
  for (let i = 0; i < 6; i += 1) deep = path.join(deep, `很长的子目录名称_${i}_abcdefghijklmnopqrstuvwxyz0123456789`);
  await fsp.mkdir(deep, { recursive: true });
  await fsp.writeFile(path.join(deep, '深层文档.md'), '# 深层\n\n内容', 'utf8');
  assert(deep.length > 260, `deep path length ${deep.length}`);
  const deepRes = await importer.listDirectory(deep);
  assert(deepRes.entries.some((e) => e.name === '深层文档.md' && e.supported), 'long path listing works');
  const deepPreview = await importer.previewImportFile(path.join(deep, '深层文档.md'));
  assert.strictEqual(deepPreview.ok, true, 'long path preview works');

  await removeDirWithRetry(base);
}



async function testPreview() {
  console.log('--- preview / encodings / limits ---');
  const base = tmpDir('preview');
  const src = path.join(base, '源 目录');
  await fsp.mkdir(src, { recursive: true });
  const write = async (name, data) => {
    const file = path.join(src, name);
    await fsp.writeFile(file, data);
    return file;
  };
  const utf8Md = await write('雨夜.md', Buffer.from('第一段。\r\n\r\n第二段。\r\n', 'utf8'));
  const bomMd = await write('bom.markdown', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# BOM 标题\r\n\r\n正文', 'utf8')]));
  const gbkTxt = await write('设定.txt', iconv.encode('雾港设定：北境多雾。\r\n第二行。', 'gb18030'));
  const utf16leFile = await write('utf16le.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('# LE 标题\r\n\r\n正文LE', 'utf16le')]));
  const utf16beFile = await write('utf16be.txt', utf16be('# BE 标题\n\n正文BE'));
  const binaryTxt = await write('二进制.txt', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x00, 0x00, 0x61]));
  const bigMd = await write('超大.md', Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));
  const docx = await write('资料.docx', Buffer.from('PK\x03\x04docx'));
  const html = await write('网页.html', Buffer.from('<html></html>'));
  const pdf = await write('手册.pdf', Buffer.from('%PDF-1.4'));
  const longMd = await write('长文.md', Buffer.from(`# 长文\n\n${'字'.repeat(2000)}\n`));
  const fmMd = await write('前置.md', Buffer.from('---\ntitle: t\n# 注释\n---\n\n正文段落。\n'));
  const beforeHash = await hashTree(src);

  
  const p1 = await importer.previewImportFile(utf8Md);
  assert.strictEqual(p1.ok, true);
  assert.strictEqual(p1.name, '雨夜.md');
  assert.strictEqual(p1.encoding, 'UTF-8');
  assert.strictEqual(p1.willAddH1, true);
  assert.strictEqual(p1.title, '雨夜');
  assert.strictEqual(p1.targetFileName, '雨夜.md');
  assert.strictEqual(p1.snippet, '# 雨夜\n\n第一段。\n\n第二段。\n');
  assert.strictEqual(p1.snippetTruncated, false);
  assert.strictEqual(p1.chars, p1.snippet.length);
  assert.strictEqual(p1.size, fs.statSync(utf8Md).size);
  assert(p1.mtimeMs > 0);
  assert.strictEqual(p1.lines, 5);
  
  const p1b = await importer.previewImportFile(utf8Md, { addH1: false });
  assert.strictEqual(p1b.willAddH1, false);
  assert.strictEqual(p1b.snippet, '第一段。\n\n第二段。\n');
  assert.strictEqual(p1b.title, '雨夜');

  
  const p2 = await importer.previewImportFile(bomMd);
  assert.strictEqual(p2.ok, true);
  assert.strictEqual(p2.encoding, 'UTF-8 BOM');
  assert.strictEqual(p2.willAddH1, false);
  assert.strictEqual(p2.title, 'BOM 标题');
  assert.strictEqual(p2.targetFileName, 'bom.md');
  assert(!p2.snippet.startsWith('\ufeff'));

  
  const p3 = await importer.previewImportFile(gbkTxt);
  assert.strictEqual(p3.ok, true);
  assert.strictEqual(p3.encoding, 'GB18030');
  assert.strictEqual(p3.willAddH1, true);
  assert.strictEqual(p3.title, '设定');
  assert.strictEqual(p3.snippet, '# 设定\n\n雾港设定：北境多雾。\n第二行。');
  assert.strictEqual(p3.targetFileName, '设定.txt');

  
  const p4 = await importer.previewImportFile(utf16leFile);
  assert.strictEqual(p4.ok, true);
  assert.strictEqual(p4.encoding, 'UTF-16LE');
  assert.strictEqual(p4.willAddH1, false);
  assert.strictEqual(p4.title, 'LE 标题');
  assert.strictEqual(p4.snippet, '# LE 标题\n\n正文LE');
  const p5 = await importer.previewImportFile(utf16beFile);
  assert.strictEqual(p5.ok, true);
  assert.strictEqual(p5.encoding, 'UTF-16BE');
  assert.strictEqual(p5.willAddH1, false);
  assert.strictEqual(p5.title, 'BE 标题');
  assert.strictEqual(p5.snippet, '# BE 标题\n\n正文BE');

  
  const p6 = await importer.previewImportFile(binaryTxt);
  assert.strictEqual(p6.ok, false);
  assert(/二进制/.test(p6.error));
  assert(!p6.snippet);
  
  const p7 = await importer.previewImportFile(bigMd);
  assert.strictEqual(p7.ok, true, `>10MB markdown should preview by default: ${p7.error || ''}`);
  assert(p7.size > 10 * 1024 * 1024);
  
  assert.strictEqual((await importer.inspectTextFile(bigMd, { maxFileBytes: 10 * 1024 * 1024 })).ok, false);
  assert.strictEqual((await importer.previewImportFile(bigMd, { maxFileBytes: 10 * 1024 * 1024 })).ok, false);
  
  const p8 = await importer.previewImportFile(utf8Md, { maxChars: 5 });
  assert.strictEqual(p8.ok, false);
  assert(/内容超过/.test(p8.error));
  assert.strictEqual((await importer.inspectTextFile(utf8Md, { maxFileBytes: 4 })).ok, false);
  
  for (const file of [docx, html, pdf]) {
    const p = await importer.previewImportFile(file);
    assert.strictEqual(p.ok, false);
    assert.strictEqual(p.error, '暂不支持，当前支持 Markdown / TXT');
  }
  
  assert.strictEqual((await importer.previewImportFile(src)).error, '不能导入文件夹');
  assert.strictEqual((await importer.previewImportFile(path.join(src, 'nope.md'))).error, '文件不存在');
  assert.strictEqual((await importer.previewImportFile('relative.md')).error, '必须使用完整绝对路径');
  assert.strictEqual((await importer.previewImportFile('')).error, '路径为空');
  
  const pLong = await importer.previewImportFile(longMd);
  assert.strictEqual(pLong.ok, true);
  assert.strictEqual(pLong.snippet.length, importer.SNIPPET_CHARS);
  assert.strictEqual(pLong.snippetTruncated, true);
  assert(pLong.chars > importer.SNIPPET_CHARS);
  
  const pFm = await importer.previewImportFile(fmMd);
  assert.strictEqual(pFm.ok, true);
  assert.strictEqual(pFm.willAddH1, true);
  assert.strictEqual(pFm.title, '前置');
  assert(pFm.snippet.startsWith('---\ntitle: t\n# 注释\n---\n\n# 前置\n\n正文段落。'));
  
  const pInside = await importer.previewImportFile(utf8Md, { vaultRoot: base });
  assert.strictEqual(pInside.ok, false);
  assert.strictEqual(pInside.error, '不能导入当前保险箱目录内的文件');
  
  assert.strictEqual(await hashTree(src), beforeHash, 'preview leaves source untouched');
  await removeDirWithRetry(base);
}



async function testVaultImport() {
  console.log('--- vault import ---');
  const base = tmpDir('vault');
  const src = path.join(base, '导入 源 目录');
  const sub = path.join(src, '子目录');
  await fsp.mkdir(sub, { recursive: true });
  const file = async (dir, name, data) => {
    const full = path.join(dir, name);
    await fsp.writeFile(full, data);
    return full;
  };
  const fPrologue = await file(src, '序章 雨夜.md', Buffer.from('雾港的雨从傍晚开始。\r\n\r\n第一段秘密正文。\r\n', 'utf8'));
  const fGbk = await file(src, '设定笔记.txt', iconv.encode('北境设定：雾港终年多雾。\r\n第二行设定内容。', 'gb18030'));
  const fExisting = await file(
    src,
    '已有标题.markdown',
    Buffer.from('---\ntitle: demo\n# yaml 注释\n---\n\n# 原文标题\n\n保持不变的正文。\n', 'utf8')
  );
  const fResearch = await file(src, '研究资料.md', Buffer.from('这是一份资料文档。\r\n没有标题。', 'utf8'));
  const fNoHeadingTxt = await file(src, '无标题设定.txt', Buffer.from('资料正文没有任何标题。', 'utf8'));
  const fSame1 = await file(src, '同名.md', Buffer.from('第一份同名。', 'utf8'));
  const fSame2 = await file(sub, '同名.md', Buffer.from('第二份同名。', 'utf8'));
  const fSub = await file(sub, '子目录文档.md', Buffer.from('# 子目录文档\n\n来自子目录。\n', 'utf8'));
  const fDocx = await file(src, '坏文件.docx', Buffer.from('PK\x03\x04dummy'));
  const fBinary = await file(src, '二进制.txt', Buffer.from([0x00, 0x01, 0x02, 0x41, 0x00, 0x00]));
  const fBig = await file(src, '超大.md', Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));

  const password = 'correct horse battery';
  const ws = await createProject({ mode: 'vault', parentPath: base, name: '导入测试保险箱', password });
  const vol1 = ws.manifest.volumes[0];
  const vol2 = (await ws.createVolume({ name: '第二卷' })).volume;
  const srcBefore = await hashTree(src);
  const mtimeBefore = fs.statSync(fPrologue).mtimeMs;

  const docsDir = path.join(ws.root, '.inkwell', 'docs');
  const beforeManifest = await readDiskVaultManifest(ws);
  const beforeDocs = (await fsp.readdir(docsDir)).sort();

  
  const rejectCase = async (payload, check) => {
    let caught = null;
    try {
      await ws.importExternalDocs(payload);
    } catch (err) {
      caught = err;
    }
    assert(caught, `expected rejection: ${JSON.stringify(check)}`);
    check(caught);
    const disk = await readDiskVaultManifest(ws);
    assert.deepStrictEqual(disk.manifest, beforeManifest.manifest, 'manifest unchanged after rejection');
    assert.deepStrictEqual((await fsp.readdir(docsDir)).sort(), beforeDocs, 'docs dir unchanged after rejection');
  };

  await rejectCase({ paths: [], targetType: 'chapter', volumeId: vol2.id }, (e) => {
    assert.strictEqual(e.code, 'invalid-paths');
    assert(/请选择要导入的文档/.test(e.message));
  });
  await rejectCase(
    { paths: Array.from({ length: importer.MAX_BATCH + 1 }, (_, i) => path.join(src, `不存在${i}.md`)), targetType: 'chapter', volumeId: vol2.id },
    (e) => {
      assert.strictEqual(e.code, 'too-many');
      assert(e.message.includes(String(importer.MAX_BATCH)));
    }
  );
  await rejectCase({ paths: [fPrologue], targetType: 'chapter', volumeId: 'vol_missing' }, (e) => {
    assert.strictEqual(e.code, 'volume-not-found');
  });
  await rejectCase({ paths: [fPrologue], targetType: 'chapter' }, (e) => {
    assert.strictEqual(e.code, 'volume-required');
  });
  await rejectCase({ paths: [fPrologue], targetType: 'note', volumeId: vol2.id }, (e) => {
    assert.strictEqual(e.code, 'invalid-target');
  });
  await rejectCase({ paths: ['relative\\file.md', fPrologue], targetType: 'chapter', volumeId: vol2.id }, (e) => {
    assert.strictEqual(e.code, 'import-invalid');
    assert(e.details.some((line) => line.includes('必须使用完整绝对路径')), 'relative path rejected');
  });
  await rejectCase({ paths: [sub, fPrologue], targetType: 'chapter', volumeId: vol2.id }, (e) => {
    assert.strictEqual(e.code, 'import-invalid');
    assert(e.details.some((line) => line.includes('不能导入文件夹')), 'directory rejected');
  });
  await rejectCase({ paths: [fPrologue, fDocx], targetType: 'chapter', volumeId: vol2.id }, (e) => {
    assert.strictEqual(e.code, 'import-invalid');
    assert(e.details.includes('坏文件.docx：暂不支持，当前支持 Markdown / TXT'));
    
    assert(e.details.every((line) => !line.includes(base) && !line.includes(src)));
  });
  await rejectCase({ paths: [fPrologue, fBinary], targetType: 'chapter', volumeId: vol2.id }, (e) => {
    assert.strictEqual(e.code, 'import-invalid');
    assert(e.details.some((line) => line.includes('二进制.txt') && line.includes('二进制')));
  });
  await rejectCase({ paths: [fPrologue, fBig], targetType: 'chapter', volumeId: vol2.id, limits: { maxFileBytes: 1024 * 1024 } }, (e) => {
    assert.strictEqual(e.code, 'import-invalid');
    assert(e.details.some((line) => line.includes('超大.md') && line.includes('1MB')));
  });
  
  const insideDecoy = path.join(ws.root, '内部诱饵.md');
  await fsp.writeFile(insideDecoy, '# 内部\n\n诱饵内容', 'utf8');
  await rejectCase({ paths: [fPrologue, insideDecoy], targetType: 'chapter', volumeId: vol2.id }, (e) => {
    assert.strictEqual(e.code, 'import-invalid');
    assert(e.details.some((line) => line.includes('内部诱饵.md') && line.includes('不能导入当前保险箱目录内的文件')));
  });
  await rejectCase({ paths: [path.join(ws.root, '.inkwell', 'vault.json')], targetType: 'chapter', volumeId: vol2.id }, (e) => {
    assert.strictEqual(e.code, 'import-invalid');
    assert(e.details.some((line) => line.includes('不能导入当前保险箱目录内的文件')));
  });
  await fsp.unlink(insideDecoy);
  const beforeAfterRejects = await hashTree(src);
  assert.strictEqual(beforeAfterRejects, srcBefore, 'source unchanged after rejected batches');

  
  const progress = [];
  const res1 = await ws.importExternalDocs({
    paths: [fPrologue, fGbk],
    targetType: 'chapter',
    volumeId: vol2.id,
    addH1: true,
    onProgress: (info) => progress.push(info),
  });
  assert.strictEqual(res1.created.length, 2);
  assert.deepStrictEqual(progress.map((p) => `${p.phase}:${p.done}/${p.total}`), ['writing:0/2', 'writing:1/2', 'saving:2/2']);
  const cPro = res1.created[0];
  const cGbk = res1.created[1];
  assert.strictEqual(cPro.sourceName, '序章 雨夜.md');
  assert.strictEqual(cPro.path, '正文/第二卷/序章 雨夜.md');
  assert.strictEqual(cPro.title, '序章 雨夜');
  assert.strictEqual(cPro.size, fs.statSync(fPrologue).size);
  assert(cPro.chars > 0 && cPro.docId);
  assert.strictEqual(cGbk.sourceName, '设定笔记.txt');
  assert.strictEqual(cGbk.path, '正文/第二卷/设定笔记.txt');
  assert.strictEqual(cGbk.title, '设定笔记');

  const expectedPro = '# 序章 雨夜\n\n雾港的雨从傍晚开始。\n\n第一段秘密正文。\n';
  const expectedGbk = '# 设定笔记\n\n北境设定：雾港终年多雾。\n第二行设定内容。';
  const readPro = await ws.readDoc(cPro.docId);
  assert.strictEqual(readPro.content, expectedPro);
  assert.strictEqual(readPro.encoding, 'utf8');
  assert.strictEqual(readPro.eol, '\n');
  assert.strictEqual(readPro.bom, false);
  const readGbk = await ws.readDoc(cGbk.docId);
  assert.strictEqual(readGbk.content, expectedGbk);
  assert.strictEqual(ws.manifest.docs[cPro.docId].volumeId, vol2.id);
  assert.strictEqual(ws.manifest.docs[cGbk.docId].volumeId, vol2.id);
  assert.strictEqual(ws.manifest.docs[cPro.docId].wordCount, countCharacters(expectedPro));
  assert.strictEqual(ws.manifest.docs[cGbk.docId].wordCount, countCharacters(expectedGbk));
  assert.strictEqual(res1.state.docs[cPro.docId].path, '正文/第二卷/序章 雨夜.md');
  assert(ws.manifest.folders.includes('正文/第二卷'));
  
  ws.invalidate(cPro.docId);
  ws.invalidate(cGbk.docId);
  assert.strictEqual((await ws.readDoc(cPro.docId)).content, expectedPro);
  assert.strictEqual((await ws.readDoc(cGbk.docId)).content, expectedGbk);
  
  assert.notStrictEqual(ws.manifest.docs[cPro.docId].order, ws.manifest.docs[cGbk.docId].order);

  
  const orderBefore = ws.chapterListSorted().map((doc) => doc.id);
  await ws.setManualOrder(orderBefore);
  assert.strictEqual(ws.manifest.orderMode, 'manual');
  const vol2Before = ws.volumeChapterList(vol2.id).map((doc) => doc.id);
  const res2 = await ws.importExternalDocs({
    paths: [fSame1, fSame2, fExisting],
    targetType: 'chapter',
    volumeId: vol2.id,
    addH1: true,
  });
  assert.strictEqual(res2.created.length, 3);
  const [cSame1, cSame2, cExisting] = res2.created;
  assert.strictEqual(cSame1.path, '正文/第二卷/同名.md');
  assert.strictEqual(cSame2.path, '正文/第二卷/同名 (2).md');
  assert.strictEqual(cExisting.path, '正文/第二卷/已有标题.md');
  assert.strictEqual(cExisting.title, '原文标题');
  assert.strictEqual(cExisting.sourceName, '已有标题.markdown');
  assert.strictEqual((await ws.readDoc(cSame1.docId)).content, '# 同名\n\n第一份同名。');
  assert.strictEqual((await ws.readDoc(cSame2.docId)).content, '# 同名\n\n第二份同名。');
  const existingContent = '---\ntitle: demo\n# yaml 注释\n---\n\n# 原文标题\n\n保持不变的正文。\n';
  assert.strictEqual((await ws.readDoc(cExisting.docId)).content, existingContent);
  assert.strictEqual(ws.manifest.docs[cExisting.docId].wordCount, countCharacters(existingContent));
  
  const vol2After = ws.volumeChapterList(vol2.id).map((doc) => doc.id);
  assert.deepStrictEqual(vol2After.slice(0, vol2Before.length), vol2Before);
  assert.deepStrictEqual(vol2After.slice(vol2Before.length), [cSame1.docId, cSame2.docId, cExisting.docId]);
  assert.strictEqual(ws.manifest.orderMode, 'manual');
  
  const allOrder = ws.chapterListSorted().map((d) => d.id);
  const vol2Set = new Set(vol2After);
  assert.deepStrictEqual(allOrder.filter((id) => !vol2Set.has(id)), orderBefore.filter((id) => !vol2Before.includes(id)));

  
  const res3 = await ws.importExternalDocs({
    paths: [fNoHeadingTxt],
    targetType: 'chapter',
    volumeId: vol1.id,
    addH1: false,
  });
  assert.strictEqual(res3.created.length, 1);
  const cNoH1 = res3.created[0];
  assert.strictEqual(cNoH1.path, '正文/第一卷/无标题设定.txt');
  assert.strictEqual(cNoH1.title, '无标题设定');
  assert.strictEqual((await ws.readDoc(cNoH1.docId)).content, '资料正文没有任何标题。');
  
  const vol1Ids = ws.volumeChapterList(vol1.id).map((d) => d.id);
  assert.strictEqual(vol1Ids[vol1Ids.length - 1], cNoH1.docId);

  
  const defaultResearchBefore = ws.manifest.defaultResearchDocId;
  const res4 = await ws.importExternalDocs({ paths: [fResearch], targetType: 'research', addH1: true });
  assert.strictEqual(res4.created.length, 1);
  const r1 = res4.created[0];
  assert.strictEqual(r1.path, '资料/研究资料.md');
  assert.strictEqual(r1.title, '研究资料');
  assert.strictEqual((await ws.readDoc(r1.docId)).content, '# 研究资料\n\n这是一份资料文档。\n没有标题。');
  assert(ws.manifest.researchDocs.includes(r1.docId));
  assert.strictEqual(ws.manifest.defaultResearchDocId, defaultResearchBefore);
  assert.strictEqual(ws.manifest.docs[r1.docId].type, 'research');
  assert(res4.state.researchDocs.some((doc) => doc.docId === r1.docId && doc.path === '资料/研究资料.md'));
  const res5 = await ws.importExternalDocs({ paths: [fNoHeadingTxt, fSub], targetType: 'research', addH1: true });
  const [r2, r3] = res5.created;
  assert.strictEqual(r2.path, '资料/无标题设定.txt');
  assert.strictEqual((await ws.readDoc(r2.docId)).content, '# 无标题设定\n\n资料正文没有任何标题。');
  assert.strictEqual(r3.path, '资料/子目录文档.md');
  assert.strictEqual((await ws.readDoc(r3.docId)).content, '# 子目录文档\n\n来自子目录。\n');
  assert(ws.manifest.researchDocs.includes(r2.docId) && ws.manifest.researchDocs.includes(r3.docId));
  assert(ws.manifest.folders.includes('资料'));

  
  assert.strictEqual(await hashTree(src), srcBefore, 'source files untouched (copy semantics)');
  assert.strictEqual(fs.statSync(fPrologue).mtimeMs, mtimeBefore);

  
  const vaultFiles = await walkFiles(ws.root);
  const markers = [
    '雾港的雨从傍晚开始',
    '第一段秘密正文',
    '北境设定',
    '保持不变的正文',
    '第一份同名',
    '来自子目录',
    '资料正文没有任何标题',
    '这是二进制文件',
    '研究资料',
    '序章 雨夜',
    '设定笔记',
    '已有标题',
    '同名 (2)',
    '导入 源 目录',
    os.userInfo().username,
  ];
  for (const abs of vaultFiles) {
    const rel = path.relative(ws.root, abs).replace(/\\/g, '/');
    assert(rel.startsWith('.inkwell/'), `vault top-level only .inkwell: ${rel}`);
    assert(!/\.(md|markdown|txt|tmp)$/i.test(rel), `no plaintext/temp files in vault: ${rel}`);
    assert(rel === '.inkwell/vault.json' || rel.endsWith('.enc'), `unexpected plaintext file in vault: ${rel}`);
    const bytes = await fsp.readFile(abs);
    for (const marker of markers) {
      assert(!bytes.includes(Buffer.from(marker, 'utf8')), `plaintext marker leaked (${marker}) in ${rel}`);
      assert(!bytes.includes(iconv.encode(marker, 'gb18030')), `gb18030 marker leaked in ${rel}`);
    }
  }
  
  const diskManifest = await readDiskVaultManifest(ws);
  const manifestJson = JSON.stringify(diskManifest.manifest);
  assert(!manifestJson.includes(src) && !manifestJson.includes(base), 'manifest has no source path');
  assert(!JSON.stringify(diskManifest.raw).includes('导入 源 目录'), 'manifest.enc envelope clean');
  for (const doc of Object.values(diskManifest.manifest.docs)) {
    assert(!('sourcePath' in doc) && !('sourceName' in doc), 'manifest doc has no source path/name fields');
  }
  
  for (const created of [...res1.created, ...res2.created, ...res3.created, ...res4.created, ...res5.created]) {
    assert(diskManifest.manifest.docs[created.docId], `doc persisted: ${created.docId}`);
    assert.strictEqual(diskManifest.manifest.docs[created.docId].path, created.path);
  }

  
  const searchRes = await ws.search({ query: '第一段秘密正文' });
  assert(searchRes.hits.some((hit) => hit.docId === cPro.docId && hit.type === 'text'), 'search finds imported doc');
  const searchResearch = await ws.search({ query: '没有标题' });
  assert(searchResearch.hits.some((hit) => hit.docId === r1.docId), 'search finds imported research doc');

  const moved = await ws.moveChapter({ docId: cSame2.docId, targetVolumeId: vol1.id, targetIndex: 0 });
  assert.strictEqual(ws.manifest.docs[cSame2.docId].volumeId, vol1.id);
  assert(ws.manifest.docs[cSame2.docId].path.startsWith('正文/第一卷/'), 'moved to vol1 folder');
  assert.strictEqual((await ws.readDoc(cSame2.docId)).content, '# 同名\n\n第二份同名。');
  assert(moved.doc && moved.doc.id === cSame2.docId);

  
  const termResult = await ws.archiveTerm({
    text: '雾港',
    sourceDocId: cPro.docId,
    sourceLine: 3,
    sourceQuote: '雾港的雨从傍晚开始',
  });
  assert(termResult && termResult.mention && termResult.mention.docId === cPro.docId, 'archiveTerm on imported chapter');
  assert.strictEqual(termResult.entity.canonical, '雾港');
  const occurrence = await ws.getOccurrences({ entityId: termResult.entity.id });
  assert(JSON.stringify(occurrence).includes(cPro.docId), 'term occurrence references imported doc');

  await ws.deleteEntry({ docId: cSame1.docId });
  assert(!ws.manifest.docs[cSame1.docId], 'deleted doc removed from manifest');
  const trash = await ws.listTrash();
  const trashItem = trash.items.find((item) => item.entries.some((entry) => entry.docId === cSame1.docId));
  assert(trashItem, 'deleted imported doc in trash');
  await ws.restoreTrash({ id: trashItem.id });
  assert(ws.manifest.docs[cSame1.docId], 'restored imported doc');
  assert.strictEqual((await ws.readDoc(cSame1.docId)).content, '# 同名\n\n第一份同名。');

  const backupDir = path.join(base, 'backups');
  const backup = await ws.backupTo(backupDir, { keepGenerations: 3 });
  assert(fs.existsSync(backup.path));
  const verify = await backupService.verifyBackup(backup.path, { password });
  assert.strictEqual(verify.ok, true, `vault backup verify: ${verify.errors.join('; ')}`);
  assert.strictEqual(verify.manifest.docCount, Object.keys(ws.manifest.docs).length);
  const verifyNoPass = await backupService.verifyBackup(backup.path, {});
  assert.strictEqual(verifyNoPass.status, 'password-required');
  for (const abs of await walkFiles(backup.path)) {
    const bytes = await fsp.readFile(abs);
    for (const marker of ['第一段秘密正文', '序章 雨夜', '设定笔记', '保持不变的正文']) {
      assert(!bytes.includes(Buffer.from(marker, 'utf8')), `backup plaintext leak (${marker})`);
    }
  }

  
  const ro = new VaultWorkspace(ws.root, null);
  await ro.unlock(password, { readOnly: true });
  const roBefore = await hashTree(ws.root);
  await assert.rejects(
    () => ro.importExternalDocs({ paths: [fPrologue], targetType: 'chapter', volumeId: vol2.id }),
    (err) => err.code === 'read-only'
  );
  ro.lock();
  assert.strictEqual(await hashTree(ws.root), roBefore, 'read-only import attempt leaves vault untouched');

  
  const locked = new VaultWorkspace(ws.root, null);
  await locked.unlock(password);
  locked.lock();
  await assert.rejects(
    () => locked.importExternalDocs({ paths: [fPrologue], targetType: 'chapter', volumeId: vol2.id }),
    (err) => err.code === 'vault-locked'
  );

  
  const reopened = new VaultWorkspace(ws.root, null);
  await reopened.unlock(password);
  for (const created of [...res1.created, ...res2.created, ...res3.created, ...res4.created, ...res5.created]) {
    assert(reopened.manifest.docs[created.docId], `reopened doc exists: ${created.path}`);
    
    assert.strictEqual(reopened.manifest.docs[created.docId].path, ws.manifest.docs[created.docId].path);
  }
  reopened.invalidate(cPro.docId);
  assert.strictEqual((await reopened.readDoc(cPro.docId)).content, expectedPro);
  reopened.invalidate(cGbk.docId);
  assert.strictEqual((await reopened.readDoc(cGbk.docId)).content, expectedGbk);
  assert.strictEqual(reopened.manifest.orderMode, 'manual');
  reopened.lock();

  await removeDirWithRetry(base);
}



async function testVaultRollback() {
  console.log('--- vault rollback ---');
  const base = tmpDir('rollback');
  const src = path.join(base, 'src');
  await fsp.mkdir(src, { recursive: true });
  const r1 = path.join(src, '回滚一.md');
  const r2 = path.join(src, '回滚二.md');
  const r3 = path.join(src, '回滚三.txt');
  await fsp.writeFile(r1, '回滚一的第一段秘密内容。', 'utf8');
  await fsp.writeFile(r2, '回滚二的秘密内容。', 'utf8');
  await fsp.writeFile(r3, '回滚三的秘密内容。', 'utf8');
  const srcBefore = await hashTree(src);
  const password = 'rollback password';
  const ws = await createProject({ mode: 'vault', parentPath: base, name: '回滚保险箱', password });
  const vol2 = (await ws.createVolume({ name: '第二卷' })).volume;
  const diskBefore = await readDiskVaultManifest(ws);
  const filesBefore = (await walkFiles(ws.root)).map((f) => path.relative(ws.root, f)).sort();
  const docsBefore = (await fsp.readdir(path.join(ws.root, '.inkwell', 'docs'))).sort();
  const stateBefore = ws.getPublicState();

  const origWrite = ws.writeDocFile.bind(ws);
  let calls = 0;
  ws.writeDocFile = async (doc, content, opts) => {
    calls += 1;
    if (calls === 2) {
      const err = new Error('模拟磁盘写入失败');
      err.code = 'EIO';
      throw err;
    }
    return origWrite(doc, content, opts);
  };
  let caught = null;
  try {
    await ws.importExternalDocs({ paths: [r1, r2, r3], targetType: 'chapter', volumeId: vol2.id, addH1: true });
  } catch (err) {
    caught = err;
  }
  ws.writeDocFile = origWrite;
  assert(caught, 'rollback error thrown');
  assert.strictEqual(caught.code, 'import-write-failed');
  assert(/回滚/.test(caught.message));
  assert.strictEqual(calls, 2, 'second doc write attempted and failed');
  assert(!/秘密内容/.test(caught.message), 'error message must not contain content');

  const diskAfter = await readDiskVaultManifest(ws);
  assert.deepStrictEqual(diskAfter.manifest, diskBefore.manifest, 'manifest restored on disk');
  assert.deepStrictEqual(Object.keys(ws.manifest.docs).sort(), Object.keys(stateBefore.docs).sort(), 'in-memory manifest restored');
  assert.strictEqual(ws.manifest.orderMode, stateBefore.orderMode);
  assert.strictEqual(ws.manifest.defaultResearchDocId, stateBefore.defaultResearchDocId);
  const filesAfter = (await walkFiles(ws.root)).map((f) => path.relative(ws.root, f)).sort();
  assert.deepStrictEqual(filesAfter, filesBefore, 'no new physical files after rollback');
  assert.deepStrictEqual((await fsp.readdir(path.join(ws.root, '.inkwell', 'docs'))).sort(), docsBefore, 'docs dir restored');
  assert.strictEqual(ws._cache.size, 0, 'cache cleared after rollback');
  assert.strictEqual((await ws.search({ query: '秘密内容' })).hits.filter((h) => h.type === 'text').length, 0, 'no content leaked after rollback');
  assert.strictEqual(await hashTree(src), srcBefore, 'source untouched by failed batch');

  
  const ok = await ws.importExternalDocs({ paths: [r1, r2], targetType: 'chapter', volumeId: vol2.id, addH1: true });
  assert.strictEqual(ok.created.length, 2);
  assert.strictEqual((await ws.readDoc(ok.created[0].docId)).content, '# 回滚一\n\n回滚一的第一段秘密内容。');
  assert.strictEqual((await ws.readDoc(ok.created[1].docId)).content, '# 回滚二\n\n回滚二的秘密内容。');
  await removeDirWithRetry(base);
}

async function testVaultRollbackOnManifestFailure() {
  console.log('--- vault rollback when manifest save fails mid-batch ---');
  const base = tmpDir('rollback-manifest');
  const src = path.join(base, 'src');
  await fsp.mkdir(src, { recursive: true });
  const f1 = path.join(src, '清单回滚一.md');
  const f2 = path.join(src, '清单回滚二.md');
  await fsp.writeFile(f1, '清单回滚一正文。', 'utf8');
  await fsp.writeFile(f2, '清单回滚二正文。', 'utf8');
  const password = 'rollback manifest password';
  const ws = await createProject({ mode: 'vault', parentPath: base, name: '清单回滚保险箱', password });
  const vol2 = (await ws.createVolume({ name: '第二卷' })).volume;
  const diskBefore = await readDiskVaultManifest(ws);
  const filesBefore = (await walkFiles(ws.root)).map((f) => path.relative(ws.root, f)).sort();

  
  const origSave = ws.saveManifest.bind(ws);
  let saveCalls = 0;
  ws.saveManifest = async () => {
    saveCalls += 1;
    if (saveCalls === 2) {
      const err = new Error('模拟清单保存失败');
      err.code = 'ENOSPC';
      throw err;
    }
    return origSave();
  };
  await assert.rejects(
    () => ws.importExternalDocs({ paths: [f1, f2], targetType: 'chapter', volumeId: vol2.id, addH1: true }),
    (err) => err.code === 'import-write-failed' && /回滚/.test(err.message)
  );
  ws.saveManifest = origSave;
  assert.strictEqual(saveCalls, 3, 'two createDoc saves + one rollback save');
  const diskAfter = await readDiskVaultManifest(ws);
  assert.deepStrictEqual(diskAfter.manifest, diskBefore.manifest, 'manifest restored after manifest-save failure');
  const filesAfter = (await walkFiles(ws.root)).map((f) => path.relative(ws.root, f)).sort();
  assert.deepStrictEqual(filesAfter, filesBefore, 'ciphertext of failed 2nd doc removed by rollback sweep');
  assert.strictEqual(ws._cache.size, 0);
  assert(!JSON.stringify(ws.manifest).includes('清单回滚一'));
  await removeDirWithRetry(base);
}



async function testNormalWorkspace() {
  console.log('--- normal workspace import + rollback ---');
  const base = tmpDir('normal');
  const src = path.join(base, 'src');
  await fsp.mkdir(src, { recursive: true });
  const n1 = path.join(src, '普通一.md');
  const n2 = path.join(src, '普通二.txt');
  const n3 = path.join(src, '普通三.md');
  await fsp.writeFile(n1, '普通工作区第一段。\r\n', 'utf8');
  await fsp.writeFile(n2, iconv.encode('普通工作区 GBK 文本。', 'gb18030'));
  await fsp.writeFile(n3, '普通工作区第三段。', 'utf8');
  const srcBefore = await hashTree(src);
  const ws = await createProject({ mode: 'normal', parentPath: base, name: '普通导入测试' });
  assert.strictEqual(ws.type, 'normal');
  const vol2 = (await ws.createVolume({ name: '第二卷' })).volume;

  const res = await ws.importExternalDocs({ paths: [n1, n2], targetType: 'chapter', volumeId: vol2.id, addH1: true });
  assert.strictEqual(res.created.length, 2);
  assert.strictEqual(res.created[0].path, '正文/第二卷/普通一.md');
  assert.strictEqual(res.created[1].path, '正文/第二卷/普通二.txt');
  assert.strictEqual(fs.readFileSync(path.join(ws.root, '正文', '第二卷', '普通一.md'), 'utf8'), '# 普通一\n\n普通工作区第一段。\n');
  assert.strictEqual(fs.readFileSync(path.join(ws.root, '正文', '第二卷', '普通二.txt'), 'utf8'), '# 普通二\n\n普通工作区 GBK 文本。');
  assert.strictEqual(ws.manifest.docs[res.created[0].docId].volumeId, vol2.id);
  const research = await ws.importExternalDocs({ paths: [n3], targetType: 'research', addH1: false });
  assert.strictEqual(research.created[0].path, '资料/普通三.md');
  assert.strictEqual(fs.readFileSync(path.join(ws.root, '资料', '普通三.md'), 'utf8'), '普通工作区第三段。');
  assert(ws.manifest.researchDocs.includes(research.created[0].docId));

  
  const r1 = path.join(src, '普通回滚一.md');
  const r2 = path.join(src, '普通回滚二.md');
  await fsp.writeFile(r1, '普通回滚一内容。', 'utf8');
  await fsp.writeFile(r2, '普通回滚二内容。', 'utf8');
  const srcBeforeAll = await hashTree(src);
  const manifestBefore = JSON.parse(await fsp.readFile(path.join(ws.root, '.inkwell', 'project.json'), 'utf8'));
  const dirBefore = (await fsp.readdir(path.join(ws.root, '正文', '第二卷'))).sort();
  const origWrite = ws.writeDocFile.bind(ws);
  let calls = 0;
  ws.writeDocFile = async (doc, content, opts) => {
    calls += 1;
    if (calls === 2) throw new Error('模拟普通磁盘写入失败');
    return origWrite(doc, content, opts);
  };
  await assert.rejects(
    () => ws.importExternalDocs({ paths: [r1, r2], targetType: 'chapter', volumeId: vol2.id }),
    (err) => err.code === 'import-write-failed' && /回滚/.test(err.message)
  );
  ws.writeDocFile = origWrite;
  assert.strictEqual(calls, 2);
  const manifestAfter = JSON.parse(await fsp.readFile(path.join(ws.root, '.inkwell', 'project.json'), 'utf8'));
  assert.deepStrictEqual(manifestAfter, manifestBefore);
  assert.deepStrictEqual((await fsp.readdir(path.join(ws.root, '正文', '第二卷'))).sort(), dirBefore);
  assert.strictEqual(ws._cache.size, 0);
  assert(!(await ws.pathExists('正文/第二卷/普通回滚一.md')));

  
  await ws.importExternalDocs({ paths: [r1], targetType: 'chapter', volumeId: vol2.id });
  const { NormalWorkspace } = require('../main/workspace');
  const reopened = new NormalWorkspace(ws.root, null);
  await reopened.open();
  assert(reopened.findDocByPath('正文/第二卷/普通一.md'), 'normal imported doc survives reopen');
  assert(reopened.findDocByPath('正文/第二卷/普通二.txt'), 'normal imported txt survives reopen');
  assert(reopened.findDocByPath('资料/普通三.md'), 'normal imported research survives reopen');
  assert.strictEqual(await hashTree(src), srcBeforeAll, 'normal import source untouched');
  assert(srcBefore.length > 0);

  await removeDirWithRetry(base);
}

async function testVaultRollbackWhenLockedMidBatch() {
  console.log('--- vault rollback when vault locks mid-batch ---');
  const base = tmpDir('rollback-locked');
  const src = path.join(base, 'src');
  await fsp.mkdir(src, { recursive: true });
  const f1 = path.join(src, '锁定回滚一.md');
  const f2 = path.join(src, '锁定回滚二.md');
  await fsp.writeFile(f1, '锁定回滚一正文。', 'utf8');
  await fsp.writeFile(f2, '锁定回滚二正文。', 'utf8');
  const password = 'lock rollback password';
  const ws = await createProject({ mode: 'vault', parentPath: base, name: '锁定回滚保险箱', password });
  const vol2 = (await ws.createVolume({ name: '第二卷' })).volume;
  const docsBefore = Object.keys(ws.manifest.docs).sort();
  const rawManifestBefore = await fsp.readFile(path.join(ws.root, '.inkwell', 'manifest.enc'), 'utf8');
  const filesBefore = (await walkFiles(ws.root)).map((f) => path.relative(ws.root, f)).sort();

  const origWrite = ws.writeDocFile.bind(ws);
  let calls = 0;
  ws.writeDocFile = async (doc, content, opts) => {
    calls += 1;
    if (calls === 2) {
      
      ws.lock();
      const err = new Error('模拟导入过程中被锁定');
      err.code = 'vault-locked';
      throw err;
    }
    return origWrite(doc, content, opts);
  };
  await assert.rejects(
    () => ws.importExternalDocs({ paths: [f1, f2], targetType: 'chapter', volumeId: vol2.id, addH1: true }),
    (err) => err.code === 'import-write-failed' && /回滚/.test(err.message)
  );
  ws.writeDocFile = origWrite;
  assert.strictEqual(calls, 2);
  assert.strictEqual(ws.keyHandle, null, 'vault remains locked after failure');
  const rawAfter = await fsp.readFile(path.join(ws.root, '.inkwell', 'manifest.enc'), 'utf8');
  assert.strictEqual(rawAfter, rawManifestBefore, 'original manifest ciphertext restored byte-for-byte');
  const filesAfter = (await walkFiles(ws.root)).map((f) => path.relative(ws.root, f)).sort();
  assert.deepStrictEqual(filesAfter, filesBefore, 'no leftover ciphertext after locked rollback');

  const reopened = new VaultWorkspace(ws.root, null);
  await reopened.unlock(password);
  assert.deepStrictEqual(Object.keys(reopened.manifest.docs).sort(), docsBefore, 'no partial docs after unlock');
  assert.strictEqual(reopened.manifest.volumes.length, 2, 'volumes intact after locked rollback');
  assert.strictEqual((await reopened.search({ query: '回滚一正文' })).hits.length, 0, 'no content persisted');
  assert.strictEqual((await reopened.search({ query: '回滚二正文' })).hits.length, 0, 'no content persisted (2)');
  reopened.lock();
  await removeDirWithRetry(base);
}

(async () => {
  await testPureRules();
  await testLocationsAndDrives();
  await testListDirectory();
  await testPreview();
  await testVaultImport();
  await testVaultRollback();
  await testVaultRollbackOnManifestFailure();
  await testVaultRollbackWhenLockedMidBatch();
  await testNormalWorkspace();
  console.log('IMPORTER BACKEND TESTS PASSED');
})().catch((err) => {
  console.error('IMPORTER BACKEND TESTS FAILED', err);
  process.exit(1);
});
