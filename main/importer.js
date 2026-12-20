'use strict';



const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const {
  decodeBuffer,
  naturalCompare,
  sanitizeEntryName,
  normalizeEol,
} = require('./util');
const annotations = require('../shared/annotations');

const IMPORT_EXTS = new Set(['.md', '.markdown', '.txt']);

const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ANNOTATION_FILE_BYTES = MAX_FILE_BYTES;
const MAX_BATCH = 10000;
const MAX_CONTENT_CHARS = 512 * 1024 * 1024;
const MAX_DIR_ENTRIES = 10000;
const SNIPPET_CHARS = 1200;
const UNSUPPORTED_REASON = '暂不支持，当前支持 Markdown / TXT';

const SYSTEM_ENTRY_NAMES = new Set([
  '$recycle.bin',
  'system volume information',
  '$winreagent',
  '$sysreset',
  '$windows.~bt',
  '$windows.~ws',
  'config.msi',
  'pagefile.sys',
  'hiberfil.sys',
  'swapfile.sys',
  'dumpstack.log.tmp',
  'desktop.ini',
  'thumbs.db',
]);

const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

class ImportError extends Error {
  constructor(message, { code = 'import-error', details = null } = {}) {
    super(message);
    this.name = 'ImportError';
    this.code = code;
    if (details) this.details = details;
  }
}



function isSupportedExt(ext) {
  return IMPORT_EXTS.has(String(ext || '').toLowerCase());
}

function isSupportedImportName(name) {
  return isSupportedExt(path.extname(String(name || '')));
}


function effectiveMaxFileBytes(name, baseMax) {
  return Number.isFinite(baseMax) && baseMax > 0 ? baseMax : MAX_FILE_BYTES;
}

function normalizeUserPath(input) {
  if (typeof input !== 'string') return '';
  let s = input.trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function isHiddenEntryName(name) {
  const value = String(name || '');
  if (!value) return true;
  if (value.startsWith('.')) return true;
  return SYSTEM_ENTRY_NAMES.has(value.toLowerCase());
}

function comparablePath(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInside(parent, child) {
  if (!parent || !child) return false;
  let p;
  let c;
  try {
    p = path.resolve(parent);
    c = path.resolve(child);
  } catch (_) {
    return false;
  }
  const a = process.platform === 'win32' ? p.toLowerCase() : p;
  const b = process.platform === 'win32' ? c.toLowerCase() : c;
  const rel = path.relative(a, b);
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function realPathSafe(value) {
  try {
    if (typeof fs.realpathSync.native === 'function') return fs.realpathSync.native(value);
    return fs.realpathSync(value);
  } catch (_) {
    return null;
  }
}

function isPathInsideWithRealpath(parent, child) {
  if (isPathInside(parent, child)) return true;
  const rp = realPathSafe(parent);
  const rc = realPathSafe(child);
  if (!rp || !rc) return false;
  return isPathInside(rp, rc);
}

function formatLimitBytes(n) {
  const value = Number(n);
  if (value >= 1024 * 1024) return `${Math.round((value / (1024 * 1024)) * 10) / 10}MB`;
  if (value >= 1024) return `${Math.round((value / 1024) * 10) / 10}KB`;
  return `${value} 字节`;
}

function formatLimitChars(n) {
  const value = Number(n);
  if (value >= 1024 * 1024) return `${Math.round((value / (1024 * 1024)) * 10) / 10}MB（约 ${value} 字符）`;
  return `${value} 字符`;
}

function mapDirError(err) {
  const code = err && err.code;
  if (code === 'ENOENT') return '文件夹不存在';
  if (code === 'EACCES' || code === 'EPERM') return '没有权限访问';
  if (code === 'ENOTDIR') return '这不是文件夹';
  if (code === 'EINVAL' || code === 'ENAMETOOLONG') return '路径无效';
  if (code === 'EBUSY') return '文件夹正被其它程序占用';
  return '无法打开文件夹';
}

function mapFileError(err) {
  const code = err && err.code;
  if (code === 'ENOENT') return '文件不存在';
  if (code === 'EISDIR') return '不能导入文件夹';
  if (code === 'EACCES' || code === 'EPERM') return '没有权限访问';
  if (code === 'EBUSY') return '文件正被其它程序占用';
  if (code === 'ENOTDIR' || code === 'EINVAL' || code === 'ENAMETOOLONG') return '路径无效';
  return '无法读取文件';
}

function countLines(text) {
  const src = String(text || '');
  if (!src) return 0;
  return src.replace(/\n$/, '').split('\n').length;
}

function encodingLabel(buf, decoded) {
  if (buf && buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'UTF-8 BOM';
  if (buf && buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return 'UTF-16LE';
  if (buf && buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return 'UTF-16BE';
  if (decoded && decoded.encoding === 'gb18030') return 'GB18030';
  return 'UTF-8';
}



function getQuickLocations(getPath) {
  if (typeof getPath !== 'function') return [];
  const defs = [
    ['desktop', '桌面'],
    ['documents', '文档'],
    ['downloads', '下载'],
    ['home', '主目录'],
  ];
  const out = [];
  const seen = new Set();
  for (const [id, label] of defs) {
    let raw;
    try {
      raw = getPath(id);
    } catch (_) {
      
      continue;
    }
    const cleaned = normalizeUserPath(raw);
    if (!cleaned) continue;
    let resolved;
    try {
      resolved = path.resolve(cleaned);
    } catch (_) {
      continue;
    }
    const key = comparablePath(resolved);
    if (seen.has(key)) continue;
    try {
      if (!fs.statSync(resolved).isDirectory()) continue;
    } catch (_) {
      continue;
    }
    seen.add(key);
    out.push({ id, label, path: resolved });
  }
  return out;
}

function listDrives(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') {
    return [{ id: 'root', label: '根目录 (/)', path: '/', kind: 'drive' }];
  }
  const exists =
    typeof options.exists === 'function'
      ? options.exists
      : (p) => {
          try {
            return fs.existsSync(p);
          } catch (_) {
            return false;
          }
        };
  const sysDrive = String(process.env.SystemDrive || 'C:').replace(/[\\/]+$/g, '').toUpperCase();
  const drives = [];
  for (let i = 65; i <= 90; i += 1) {
    const letter = String.fromCharCode(i);
    const root = `${letter}:\\`;
    let ok = false;
    try {
      ok = Boolean(exists(root));
    } catch (_) {
      ok = false;
    }
    if (!ok) continue;
    drives.push({
      id: `drive-${letter}`,
      label: `本地磁盘 (${letter}:)`,
      path: root,
      kind: 'drive',
      system: sysDrive === `${letter}:`,
    });
  }
  return drives;
}

function getImportLocations(getPath, options = {}) {
  return {
    quick: getQuickLocations(getPath),
    drives: listDrives(options),
  };
}



async function mapWithConcurrency(list, concurrency, worker) {
  const results = new Array(list.length);
  let cursor = 0;
  const size = Math.max(1, Math.min(concurrency || 1, list.length || 1));
  const runners = Array.from({ length: size }, async () => {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(list[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function listDirectory(inputPath, options = {}) {
  const cleaned = normalizeUserPath(inputPath);
  if (!cleaned) throw new ImportError('请输入文件夹路径', { code: 'invalid-path' });
  if (!path.isAbsolute(cleaned)) {
    throw new ImportError('请输入完整路径（例如 C:\\Users\\你的名字\\Documents）', { code: 'invalid-path' });
  }
  let resolved;
  try {
    resolved = path.resolve(cleaned);
  } catch (_) {
    throw new ImportError('路径无效', { code: 'invalid-path' });
  }
  let stat;
  try {
    stat = await fsp.stat(resolved);
  } catch (err) {
    throw new ImportError(mapDirError(err), { code: 'dir-unavailable' });
  }
  if (!stat.isDirectory()) throw new ImportError('这不是文件夹', { code: 'not-directory' });
  let dirents;
  try {
    dirents = await fsp.readdir(resolved, { withFileTypes: true });
  } catch (err) {
    throw new ImportError(mapDirError(err), { code: 'dir-unavailable' });
  }
  const includeHidden = options.includeHidden === true;
  const rawLimit = Number(options.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(Math.floor(rawLimit), 100000) : MAX_DIR_ENTRIES;
  const visible = includeHidden ? dirents : dirents.filter((entry) => !isHiddenEntryName(entry.name));
  const total = visible.length;
  const truncated = total > limit;
  const prelim = visible
    .map((entry) => ({
      dirent: entry,
      name: entry.name,
      isDir: entry.isDirectory(),
      isLink: entry.isSymbolicLink() === true,
    }))
    .sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return naturalCompare(a.name, b.name);
    });
  const slice = prelim.slice(0, limit);
  const stats = await mapWithConcurrency(slice, 32, async (item) => {
    const full = path.join(resolved, item.name);
    try {
      const st = await fsp.stat(full);
      return { item, st };
    } catch (_) {
      
      return { item, st: null };
    }
  });
  const entries = [];
  for (const { item, st } of stats) {
    if (!st) continue;
    const isDirectory = st.isDirectory();
    const isFile = st.isFile();
    if (!isDirectory && !isFile) continue;
    const ext = isFile ? path.extname(item.name).toLowerCase() : '';
    const supported = isFile && isSupportedExt(ext);
    const entry = {
      name: item.name,
      path: path.join(resolved, item.name),
      isDirectory,
      isFile,
      ext,
      size: isFile ? st.size : 0,
      mtimeMs: st.mtimeMs,
      supported,
      isSymbolicLink: item.isLink,
    };
    if (isFile && !supported) entry.reason = UNSUPPORTED_REASON;
    entries.push(entry);
  }
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return naturalCompare(a.name, b.name);
  });
  const parentDir = path.dirname(resolved);
  return {
    path: resolved,
    parent: parentDir === resolved ? null : parentDir,
    entries,
    truncated,
    total,
    limit,
    hiddenFiltered: includeHidden ? 0 : dirents.length - visible.length,
  };
}




function prepareImportFileName(sourceName) {
  const base = path.basename(String(sourceName || '').replace(/\\/g, '/'));
  const rawExt = path.extname(base).toLowerCase();
  if (!isSupportedExt(rawExt)) throw new ImportError(UNSUPPORTED_REASON, { code: 'unsupported-type' });
  const ext = rawExt === '.markdown' ? '.md' : rawExt;
  let stem = base
    .slice(0, base.length - rawExt.length)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/^[. ]+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (!stem || stem === '.' || stem === '..') stem = '未命名';
  if (RESERVED_NAME.test(stem)) stem = `_${stem}`;
  const maxStem = Math.max(1, 80 - ext.length);
  const chars = [...stem];
  if (chars.length > maxStem) {
    stem = chars.slice(0, maxStem).join('').replace(/[. ]+$/, '') || '未命名';
  }
  if (RESERVED_NAME.test(stem)) stem = `_${stem}`.slice(0, maxStem);
  const fileName = sanitizeEntryName(`${stem}${ext}`, { isFile: true });
  return {
    fileName,
    stem,
    ext,
    sourceExt: rawExt,
    normalizedExt: rawExt === '.markdown',
    changed: fileName !== base,
  };
}


function splitFrontmatter(text) {
  const src = String(text || '');
  if (!/^---[ \t]*\n/.test(src)) return { frontmatter: '', rest: src, hasFrontmatter: false };
  const lines = src.split('\n');
  let close = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (/^(---|\.\.\.)[ \t]*$/.test(lines[i])) {
      close = i;
      break;
    }
  }
  if (close < 0) return { frontmatter: '', rest: src, hasFrontmatter: false };
  return {
    frontmatter: lines.slice(0, close + 1).join('\n'),
    rest: lines.slice(close + 1).join('\n'),
    hasFrontmatter: true,
  };
}


function applyImportHeading(text, { stem = '未命名', addH1 = true } = {}) {
  const raw = normalizeEol(String(text || ''));
  if (!addH1) return { content: raw, addedH1: false };
  const { frontmatter, rest, hasFrontmatter } = splitFrontmatter(raw);
  const body = rest.replace(/^\n+/, '');
  
  const cleanBody = annotations.stripAnnotations(body).replace(/^\s+/, '');
  if (/^#\s+\S/.test(cleanBody)) return { content: raw, addedH1: false };
  const heading = `# ${String(stem || '未命名').replace(/[\r\n]+/g, ' ').trim() || '未命名'}`;
  if (hasFrontmatter) {
    return { content: `${frontmatter}\n\n${heading}\n\n${body}`, addedH1: true };
  }
  return { content: `${heading}\n\n${raw}`, addedH1: true };
}

function deriveImportTitle(content, fallback) {
  const clean = annotations.stripAnnotations(normalizeEol(content || ''));
  const { rest } = splitFrontmatter(clean);
  for (const line of rest.split('\n')) {
    const m = line.match(/^#\s+(.+)$/);
    if (m) return m[1].trim().slice(0, 120);
  }
  return String(fallback || '未命名').replace(/\.[^.]+$/, '');
}



async function inspectTextFile(filePath, options = {}) {
  const maxFileBytes =
    Number.isFinite(options.maxFileBytes) && options.maxFileBytes > 0
      ? options.maxFileBytes
      : MAX_FILE_BYTES;
  const maxChars =
    Number.isFinite(options.maxChars) && options.maxChars > 0 ? options.maxChars : MAX_CONTENT_CHARS;
  const vaultRoot = options.vaultRoot || null;

  const cleaned = normalizeUserPath(filePath);
  if (!cleaned) return { ok: false, name: '', path: '', error: '路径为空' };
  const candidateName = path.basename(cleaned.replace(/\\/g, '/'));
  if (!path.isAbsolute(cleaned)) {
    return { ok: false, name: candidateName, path: '', error: '必须使用完整绝对路径' };
  }
  let abs;
  try {
    abs = path.resolve(cleaned);
  } catch (_) {
    return { ok: false, name: candidateName, path: '', error: '路径无效' };
  }
  const name = path.basename(abs);
  const base = { name, path: abs };
  if (vaultRoot && isPathInsideWithRealpath(vaultRoot, abs)) {
    return { ...base, ok: false, error: '不能导入当前保险箱目录内的文件' };
  }
  let stat;
  try {
    stat = await fsp.stat(abs);
  } catch (err) {
    return { ...base, ok: false, error: mapFileError(err) };
  }
  if (stat.isDirectory()) return { ...base, ok: false, error: '不能导入文件夹', size: stat.size, mtimeMs: stat.mtimeMs };
  if (!stat.isFile()) return { ...base, ok: false, error: '不是普通文件' };
  const extRaw = path.extname(name).toLowerCase();
  const meta = { ...base, size: stat.size, mtimeMs: stat.mtimeMs, ext: extRaw };
  if (!isSupportedExt(extRaw)) return { ...meta, ok: false, error: UNSUPPORTED_REASON };
  const fileMaxBytes = effectiveMaxFileBytes(name, maxFileBytes);
  if (stat.size > fileMaxBytes) {
    return { ...meta, ok: false, error: `文件超过 ${formatLimitBytes(fileMaxBytes)} 上限` };
  }
  let buf;
  try {
    buf = await fsp.readFile(abs);
  } catch (err) {
    return { ...meta, ok: false, error: mapFileError(err) };
  }
  if (buf.length > fileMaxBytes) {
    return { ...meta, ok: false, error: `文件超过 ${formatLimitBytes(fileMaxBytes)} 上限` };
  }
  const decoded = decodeBuffer(buf);
  if (decoded.binary || decoded.text.includes('\u0000')) {
    return { ...meta, ok: false, error: '这是二进制文件，不能作为文本导入' };
  }
  if (decoded.text.length > maxChars) {
    return { ...meta, ok: false, error: `内容超过 ${formatLimitChars(maxChars)} 上限` };
  }
  return {
    ...meta,
    ok: true,
    size: buf.length,
    encoding: encodingLabel(buf, decoded),
    encodingRaw: decoded.encoding,
    bom: decoded.bom === true,
    text: decoded.text,
    chars: decoded.text.length,
    lines: countLines(decoded.text),
    rawHash: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

async function previewImportFile(filePath, options = {}) {
  const addH1 = options.addH1 !== false;
  const info = await inspectTextFile(filePath, options);
  if (!info.ok) {
    return {
      ok: false,
      name: info.name || '',
      path: info.path || '',
      size: info.size,
      mtimeMs: info.mtimeMs,
      error: info.error,
    };
  }
  let prepared;
  try {
    prepared = prepareImportFileName(info.name);
  } catch (err) {
    return { ok: false, name: info.name, path: info.path, size: info.size, mtimeMs: info.mtimeMs, error: err.message };
  }
  const withHeading = applyImportHeading(info.text, { stem: prepared.stem, addH1: true });
  const built = addH1 ? withHeading : applyImportHeading(info.text, { stem: prepared.stem, addH1: false });
  const snippet = built.content.slice(0, SNIPPET_CHARS);
  const annotationClass = annotations.classifyAnnotationFile(info.name, info.text);
  const annotationFile = annotationClass.annotation;
  const annotationParsed = annotationFile ? annotations.parseAnnotationDocument(info.text) : null;
  const annotationCount = annotationParsed ? annotationParsed.count : 0;
  const annotationError = !annotationFile
    ? ''
    : annotationParsed && annotationParsed.overLimit
      ? `批注文件条目超过上限（最多 ${annotations.MAX_ANNOTATION_ENTRIES} 条）`
      : annotationClass.empty || !annotationCount
        ? '批注文件为空或损坏，无法解析'
        : annotationParsed && annotationParsed.damaged
          ? '批注文件损坏或不完整'
          : '';
  return {
    ok: true,
    name: info.name,
    path: info.path,
    size: info.size,
    mtimeMs: info.mtimeMs,
    encoding: info.encoding,
    chars: built.content.length,
    lines: countLines(built.content),
    rawChars: info.chars,
    rawLines: info.lines,
    snippet,
    snippetTruncated: built.content.length > SNIPPET_CHARS,
    title: deriveImportTitle(built.content, prepared.fileName),
    titleWithH1: deriveImportTitle(withHeading.content, prepared.fileName),
    titleWithoutH1: deriveImportTitle(info.text, prepared.fileName),
    willAddH1: built.addedH1,
    addH1,
    targetFileName: prepared.fileName,
    ext: prepared.ext,
    normalizedFromMarkdown: prepared.normalizedExt,
    annotationFile,
    annotationCount,
    annotationDamaged: Boolean(annotationError),
    annotationError,
  };
}



function normalizePathList(paths) {
  if (!Array.isArray(paths)) throw new ImportError('文件列表格式错误', { code: 'invalid-paths' });
  if (!paths.length) throw new ImportError('请选择要导入的文档', { code: 'invalid-paths' });
  if (paths.length > MAX_BATCH) {
    throw new ImportError(`单批最多导入 ${MAX_BATCH} 篇（当前 ${paths.length} 篇）`, { code: 'too-many' });
  }
  const unique = [];
  const seen = new Set();
  for (const item of paths) {
    if (typeof item !== 'string') throw new ImportError('文件列表中有无效路径', { code: 'invalid-paths' });
    const cleaned = normalizeUserPath(item);
    if (!cleaned) throw new ImportError('文件列表中有无效路径', { code: 'invalid-paths' });
    const abs = path.isAbsolute(cleaned) ? path.resolve(cleaned) : cleaned;
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(cleaned);
  }
  return unique;
}


async function validateImportBatch(paths, options = {}) {
  const maxFileBytes =
    Number.isFinite(options.maxFileBytes) && options.maxFileBytes > 0
      ? options.maxFileBytes
      : MAX_FILE_BYTES;
  const maxChars =
    Number.isFinite(options.maxChars) && options.maxChars > 0 ? options.maxChars : MAX_CONTENT_CHARS;
  const vaultRoot = options.vaultRoot || null;
  const keepTextBudget =
    Number.isFinite(options.keepTextBudget) && options.keepTextBudget >= 0
      ? options.keepTextBudget
      : 32 * 1024 * 1024;
  const list = normalizePathList(paths);
  const items = [];
  const errors = [];
  const textCache = new Map();
  let cachedChars = 0;
  for (const input of list) {
    const info = await inspectTextFile(input, { vaultRoot, maxFileBytes, maxChars });
    if (!info.ok) {
      errors.push(`${info.name || '文件'}：${info.error}`);
      continue;
    }
    let prepared;
    try {
      prepared = prepareImportFileName(info.name);
    } catch (err) {
      errors.push(`${info.name}：${err.message}`);
      continue;
    }
    items.push({
      sourcePath: info.path,
      sourceName: info.name,
      fileName: prepared.fileName,
      stem: prepared.stem,
      ext: prepared.ext,
      size: info.size,
      mtimeMs: info.mtimeMs,
      encoding: info.encoding,
      rawHash: info.rawHash,
      rawChars: info.chars,
      rawLines: info.lines,
    });
    if (keepTextBudget > 0 && cachedChars + info.text.length <= keepTextBudget) {
      textCache.set(info.path, info.text);
      cachedChars += info.text.length;
    }
  }
  if (errors.length) {
    const head = errors.slice(0, 3).join('；');
    const message =
      errors.length === 1
        ? `文件未通过校验：${head}`
        : `${errors.length} 篇文件未通过校验：${head}${errors.length > 3 ? ' 等' : ''}`;
    throw new ImportError(message, { code: 'import-invalid', details: errors });
  }
  return { items, textCache };
}


async function buildImportDocument(item, options = {}) {
  const addH1 = options.addH1 !== false;
  const maxFileBytes =
    Number.isFinite(options.maxFileBytes) && options.maxFileBytes > 0
      ? options.maxFileBytes
      : MAX_FILE_BYTES;
  const maxChars =
    Number.isFinite(options.maxChars) && options.maxChars > 0 ? options.maxChars : MAX_CONTENT_CHARS;
  let text = typeof options.cachedText === 'string' ? options.cachedText : null;
  if (text === null) {
    const fail = (reason) => new ImportError(`${item.sourceName}：${reason}`, { code: 'import-source-changed' });
    let stat;
    try {
      stat = await fsp.stat(item.sourcePath);
    } catch (err) {
      throw fail(mapFileError(err));
    }
    if (!stat.isFile()) throw fail('已不是普通文件');
    const fileMaxBytes = effectiveMaxFileBytes(item.sourceName, maxFileBytes);
    if (stat.size > fileMaxBytes) throw fail(`文件超过 ${formatLimitBytes(fileMaxBytes)} 上限`);
    let buf;
    try {
      buf = await fsp.readFile(item.sourcePath);
    } catch (err) {
      throw fail(mapFileError(err));
    }
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    if (hash !== item.rawHash) throw fail('文件在导入前发生了变化，请重试');
    const decoded = decodeBuffer(buf);
    if (decoded.binary || decoded.text.includes('\u0000')) throw fail('这是二进制文件，不能作为文本导入');
    if (decoded.text.length > maxChars) throw fail(`内容超过 ${formatLimitChars(maxChars)} 上限`);
    text = decoded.text;
  }
  const built = applyImportHeading(text, { stem: item.stem, addH1 });
  return {
    fileName: item.fileName,
    stem: item.stem,
    ext: item.ext,
    content: built.content,
    addedH1: built.addedH1,
    title: deriveImportTitle(built.content, item.fileName),
    chars: built.content.length,
    lines: countLines(built.content),
    size: item.size,
    sourceName: item.sourceName,
    encoding: item.encoding,
    rawChars: item.rawChars,
  };
}

module.exports = {
  IMPORT_EXTS,
  MAX_FILE_BYTES,
  MAX_ANNOTATION_FILE_BYTES,
  MAX_BATCH,
  MAX_CONTENT_CHARS,
  MAX_DIR_ENTRIES,
  SNIPPET_CHARS,
  UNSUPPORTED_REASON,
  ImportError,
  isSupportedExt,
  isSupportedImportName,
  normalizeUserPath,
  isHiddenEntryName,
  isPathInside,
  isPathInsideWithRealpath,
  mapDirError,
  mapFileError,
  encodingLabel,
  countLines,
  getQuickLocations,
  listDrives,
  getImportLocations,
  listDirectory,
  prepareImportFileName,
  splitFrontmatter,
  applyImportHeading,
  deriveImportTitle,
  inspectTextFile,
  previewImportFile,
  normalizePathList,
  validateImportBatch,
  buildImportDocument,
};
