'use strict';



const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const vaultCrypto = require('./crypto');
const { getKeyBroker } = require('./key-broker');
const { atomicWriteFile } = require('./util');

const storeLocks = new Map();


function withStoreLock(root, fn) {
  const key = path.resolve(String(root || ''));
  const previous = storeLocks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const tail = previous.catch(() => {}).then(() => gate);
  storeLocks.set(key, tail);
  return previous
    .catch(() => {})
    .then(() => fn())
    .finally(() => {
      release();
      if (storeLocks.get(key) === tail) storeLocks.delete(key);
    });
}

const FILES_REL = path.join('.inkwell', 'files');
const INDEX_REL = path.join(FILES_REL, 'index.enc');
const BLOB_PREFIX = 'vf_';
const MAGIC = Buffer.from('COMO-VAULT-FILE1', 'ascii');
const INDEX_VERSION = 1;
const FILE_VERSION = 1;
const DEFAULT_CHUNK_SIZE = 256 * 1024;
const MIN_CHUNK_SIZE = 1024;
const MAX_CHUNK_SIZE = 4 * 1024 * 1024;


const MAX_FILE_BYTES = 0;
const MAX_BATCH = 10000;
const MAX_NAME_CHARS = 240;
const ID_RE = /^vf_[a-f0-9]{24}$/;

const CATEGORY_EXTS = {
  text: new Set(['.md', '.markdown', '.txt', '.json', '.xml', '.csv', '.yaml', '.yml', '.log', '.ini', '.conf']),
  image: new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.tif', '.tiff', '.heic', '.avif']),
  audio: new Set(['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma', '.opus', '.mid', '.midi']),
  video: new Set(['.mp4', '.mkv', '.mov', '.avi', '.wmv', '.webm', '.flv', '.m4v', '.mpg', '.mpeg', '.3gp']),
  archive: new Set(['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.tgz', '.zst']),
  pdf: new Set(['.pdf']),
  office: new Set(['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp', '.rtf', '.epub']),
};

function vfError(code, message, extra = {}) {
  const err = new Error(message || code || '保险箱文件操作失败');
  err.code = code || 'vault-files-error';
  Object.assign(err, extra);
  return err;
}

function filesDir(root) {
  return path.join(root, FILES_REL);
}

function indexFile(root) {
  return path.join(root, INDEX_REL);
}

function blobFile(root, id) {
  return path.join(root, FILES_REL, `${id}.enc`);
}

function indexAad(vaultId) {
  return `vault-files-index:${vaultId || ''}`;
}

function fileKeyAad(vaultId, id, chunkSize) {
  return `vault-file-key:v1:${vaultId || ''}:${id || ''}:${Number(chunkSize) || 0}`;
}

const FS_SOURCE_ERRORS = {
  ENOENT: '源文件不存在',
  EACCES: '没有权限读取源文件',
  EPERM: '没有权限读取源文件',
  EISDIR: '只能存入普通文件（不支持文件夹）',
  EBUSY: '源文件正被其它程序占用',
  ENOTDIR: '源文件路径无效',
  EINVAL: '源文件路径无效',
  ENAMETOOLONG: '源文件路径过长',
};

function sourceErrorMessage(err) {
  if (err && FS_SOURCE_ERRORS[err.code]) return FS_SOURCE_ERRORS[err.code];
  return (err && err.message) || String(err);
}

function chunkAad(vaultId, id, index, final) {
  return Buffer.from(
    `como-vault-file:${vaultId || ''}:${id || ''}:${index}:${final ? '1' : '0'}`,
    'utf8'
  );
}

function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function formatLimit(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(n % (1024 * 1024 * 1024) === 0 ? 0 : 1)} GB`;
  if (n >= 1024 * 1024) return `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;
  if (n >= 1024) return `${Math.round((n / 1024) * 10) / 10} KB`;
  return `${n} B`;
}

function categorize(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  if (ext === '.md' || ext === '.markdown' || ext === '.txt') return 'text';
  for (const [category, set] of Object.entries(CATEGORY_EXTS)) {
    if (set.has(ext)) return category;
  }
  return 'other';
}

function safeDisplayName(rawName) {
  let base = path.basename(String(rawName || ''));
  
  base = base
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c\ufeff]/g, '_')
    .trim();
  base = base.replace(/[. ]+$/g, '');
  if (!base || base === '.' || base === '..') base = '未命名文件';
  if ([...base].length > MAX_NAME_CHARS) {
    const ext = path.extname(base).slice(0, 24);
    const stem = path.basename(base, path.extname(base));
    const keep = Math.max(1, MAX_NAME_CHARS - [...ext].length);
    base = [...stem].slice(0, keep).join('') + ext;
  }
  return base;
}

function fitName(name) {
  if ([...name].length <= MAX_NAME_CHARS) return name;
  const ext = path.extname(name).slice(0, 24);
  const stem = ext ? name.slice(0, -ext.length) : name;
  const keep = Math.max(1, MAX_NAME_CHARS - [...ext].length);
  return [...stem].slice(0, keep).join('') + ext;
}


function sanitizeRelPath(rawPath) {
  const src = String(rawPath || '').replace(/\\/g, '/');
  if (src.startsWith('/') || /^[A-Za-z]:\//.test(src)) return '';
  const rawParts = src.split('/');
  const parts = [];
  for (const part of rawParts) {
    const piece = String(part || '').trim();
    if (!piece || piece === '.') continue;
    if (piece === '..') return '';
    const safe = safeDisplayName(piece);
    if (!safe || safe === '.' || safe === '..') return '';
    parts.push(safe);
  }
  return parts.join('/');
}

function pathBaseName(relPath) {
  const s = String(relPath || '');
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}


function uniquePath(existing, wantedPath) {
  const wanted = sanitizeRelPath(wantedPath);
  if (!wanted) return '';
  const used = new Set(existing.map((entry) => String(entry.path || entry.name || '').toLowerCase()));
  if (!used.has(wanted.toLowerCase())) return wanted;
  const slash = wanted.lastIndexOf('/');
  const dir = slash >= 0 ? wanted.slice(0, slash + 1) : '';
  const base = slash >= 0 ? wanted.slice(slash + 1) : wanted;
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  for (let n = 2; n < 100000; n += 1) {
    const suffix = ` (${n})`;
    const keep = Math.max(1, MAX_NAME_CHARS - [...ext].length - [...suffix].length);
    const candidate = `${dir}${[...stem].slice(0, keep).join('')}${suffix}${ext}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${dir}${fitName(`${stem} (${Date.now()})${ext}`)}`;
}

function uniqueName(existing, wanted) {
  const used = new Set(existing.map((entry) => String(entry.name || '').toLowerCase()));
  const base = fitName(wanted);
  if (!used.has(base.toLowerCase())) return base;
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  for (let n = 2; n < 100000; n += 1) {
    const suffix = ` (${n})`;
    const keep = Math.max(1, MAX_NAME_CHARS - [...ext].length - [...suffix].length);
    const candidate = `${[...stem].slice(0, keep).join('')}${suffix}${ext}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return fitName(`${stem} (${Date.now()})${ext}`);
}

function publicEntry(entry) {
  const relPath = entry.path || entry.name;
  return {
    id: entry.id,
    name: entry.name,
    path: relPath,
    ext: entry.ext || path.extname(relPath || '').toLowerCase(),
    category: entry.category || categorize(relPath),
    size: Number(entry.size) || 0,
    sha256: entry.sha256 || '',
    addedAt: entry.addedAt || '',
  };
}

function normalizeIndex(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== INDEX_VERSION || !Array.isArray(raw.files)) {
    throw vfError('vault-files-corrupt', '保险箱文件索引已损坏，无法读取');
  }
  const seen = new Set();
  const files = [];
  for (const entry of raw.files) {
    if (!entry || typeof entry !== 'object') {
      throw vfError('vault-files-corrupt', '保险箱文件索引已损坏，无法读取');
    }
    if (typeof entry.id !== 'string' || !ID_RE.test(entry.id) || seen.has(entry.id)) {
      throw vfError('vault-files-corrupt', '保险箱文件索引已损坏，无法读取');
    }
    if (typeof entry.name !== 'string' || !entry.name) {
      throw vfError('vault-files-corrupt', '保险箱文件索引已损坏，无法读取');
    }
    const size = Number(entry.size);
    if (!Number.isInteger(size) || size < 0) {
      throw vfError('vault-files-corrupt', '保险箱文件索引已损坏，无法读取');
    }
    if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw vfError('vault-files-corrupt', '保险箱文件索引已损坏，无法读取');
    }
    const fallbackName = safeDisplayName(entry.name);
    const rawPath = typeof entry.path === 'string' && entry.path ? entry.path : fallbackName;
    const relPath = sanitizeRelPath(rawPath) || sanitizeRelPath(fallbackName);
    if (!relPath) {
      throw vfError('vault-files-corrupt', '保险箱文件索引已损坏，无法读取');
    }
    const name = pathBaseName(relPath);
    seen.add(entry.id);
    files.push({
      id: entry.id,
      name,
      path: relPath,
      ext: path.extname(relPath).toLowerCase().slice(0, 24),
      category: categorize(relPath),
      size,
      sha256: entry.sha256,
      addedAt: typeof entry.addedAt === 'string' ? entry.addedAt : '',
    });
  }
  return { version: INDEX_VERSION, updatedAt: raw.updatedAt || '', files };
}

async function loadIndex({ root, vaultId, broker, keyHandle }) {
  const file = indexFile(root);
  let rawText;
  try {
    rawText = await fsp.readFile(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      
      try {
        const leftovers = await fsp.readdir(filesDir(root));
        if (leftovers.some((name) => /^vf_[a-f0-9]{24}\.enc$/.test(name))) {
          throw vfError('vault-files-corrupt', '保险箱文件索引缺失但仍有密文文件，已拒绝自动重置');
        }
      } catch (scanErr) {
        if (scanErr && scanErr.code === 'vault-files-corrupt') throw scanErr;
        
      }
      return { version: INDEX_VERSION, updatedAt: '', files: [] };
    }
    throw vfError('vault-files-corrupt', '保险箱文件索引无法读取');
  }
  let envelope;
  try {
    envelope = JSON.parse(rawText);
  } catch (_) {
    throw vfError('vault-files-corrupt', '保险箱文件索引已损坏，无法读取');
  }
  let decrypted;
  try {
    decrypted = await broker.decryptJson(keyHandle, envelope, indexAad(vaultId));
  } catch (err) {
    if (err && (err.code === 'key-broker-unavailable' || err.code === 'key-unavailable')) throw err;
    throw vfError('vault-files-corrupt', '保险箱文件索引已损坏或与本保险箱不匹配');
  }
  return normalizeIndex(decrypted);
}

async function saveIndex({ root, vaultId, broker, keyHandle, index }) {
  const payload = {
    version: INDEX_VERSION,
    updatedAt: new Date().toISOString(),
    files: index.files.map((entry) => ({
      ...entry,
      path: entry.path || sanitizeRelPath(entry.name) || entry.name,
    })),
  };
  const envelope = await broker.encryptJson(keyHandle, payload, indexAad(vaultId));
  await fsp.mkdir(filesDir(root), { recursive: true });
  await atomicWriteFile(indexFile(root), JSON.stringify(envelope));
}

function writeU32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(value >>> 0, 0);
  return b;
}

async function writeAll(stream, buffer) {
  if (!buffer || !buffer.length) return;
  if (!stream.write(buffer)) {
    await new Promise((resolve, reject) => {
      const onDrain = () => {
        stream.off('error', onError);
        resolve();
      };
      const onError = (err) => {
        stream.off('drain', onDrain);
        reject(err);
      };
      stream.once('drain', onDrain);
      stream.once('error', onError);
    });
  }
}

function chunkNonce(ivPrefix, index) {
  const iv = Buffer.alloc(12);
  ivPrefix.copy(iv, 0, 0, 4);
  iv.writeBigUInt64BE(BigInt(index), 4);
  return iv;
}

function encryptChunk(fileKey, ivPrefix, vaultId, id, index, plain, final) {
  const iv = chunkNonce(ivPrefix, index);
  const cipher = crypto.createCipheriv('aes-256-gcm', fileKey, iv);
  cipher.setAAD(chunkAad(vaultId, id, index, final));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { ciphertext, tag };
}

function decryptChunk(fileKey, ivPrefix, vaultId, id, index, plainLen, ciphertext, tag, final) {
  if (!Number.isInteger(plainLen) || plainLen < 0 || plainLen > MAX_CHUNK_SIZE) {
    throw vfError('vault-file-corrupt', '保险箱文件密文已损坏');
  }
  if (tag.length !== 16 || ciphertext.length !== plainLen) {
    throw vfError('vault-file-corrupt', '保险箱文件密文已损坏');
  }
  const iv = chunkNonce(ivPrefix, index);
  let decipher;
  try {
    decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, iv);
    decipher.setAAD(chunkAad(vaultId, id, index, final));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (_) {
    throw vfError('vault-file-corrupt', '保险箱文件密文校验失败，文件可能已损坏或被篡改');
  }
}

async function encryptStream({
  srcPath,
  tmpPath,
  headerBuf,
  fileKey,
  ivPrefix,
  vaultId,
  id,
  chunkSize,
  sha256,
  onSize,
  onProgress,
  isCancelled,
}) {
  const rs = fs.createReadStream(srcPath, { highWaterMark: chunkSize });
  const ws = fs.createWriteStream(tmpPath, { flags: 'wx' });
  const closed = new Promise((resolve, reject) => {
    ws.on('close', resolve);
    ws.on('error', reject);
  });
  closed.catch(() => {});
  const checkCancel = () => {
    if (isCancelled && isCancelled()) throw vfError('cancelled', '操作已取消');
  };
  try {
    await writeAll(ws, MAGIC);
    await writeAll(ws, writeU32(headerBuf.length));
    await writeAll(ws, headerBuf);
    let buffer = Buffer.alloc(0);
    let index = 0;
    let total = 0;
    const encryptAndWrite = async (plain, final) => {
      checkCancel();
      const record = encryptChunk(fileKey, ivPrefix, vaultId, id, index, plain, final);
      await writeAll(ws, writeU32(plain.length));
      await writeAll(ws, record.ciphertext);
      await writeAll(ws, record.tag);
      index += 1;
    };
    for await (const data of rs) {
      checkCancel();
      sha256.update(data);
      total += data.length;
      buffer = buffer.length ? Buffer.concat([buffer, data]) : data;
      while (buffer.length >= chunkSize) {
        const piece = buffer.subarray(0, chunkSize);
        buffer = buffer.subarray(chunkSize);
        await encryptAndWrite(piece, false);
      }
      if (onProgress) {
        try { onProgress(total); } catch (_) {  }
      }
    }
    await encryptAndWrite(buffer, true);
    onSize(total);
    ws.end();
    await closed;
    return { size: total, sha256: sha256.digest('hex') };
  } catch (err) {
    try {
      rs.destroy();
    } catch (_) {
      
    }
    try {
      ws.destroy();
    } catch (_) {
      
    }
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function readExact(handle, buffer, position, length, allowEofAtStart = false) {
  let got = 0;
  while (got < length) {
    const { bytesRead } = await handle.read(buffer, got, length - got, position + got);
    if (bytesRead <= 0) {
      if (got === 0 && allowEofAtStart) return 0;
      throw vfError('vault-file-corrupt', '保险箱文件密文不完整');
    }
    got += bytesRead;
  }
  return got;
}

async function decryptStreamToFile({
  blobPath,
  tmpPath,
  fileKey,
  ivPrefix,
  vaultId,
  id,
  chunkSize,
  headerEnd,
  onProgress,
  isCancelled,
}) {
  const handle = await fsp.open(blobPath, 'r');
  const ws = fs.createWriteStream(tmpPath, { flags: 'wx' });
  const closed = new Promise((resolve, reject) => {
    ws.on('close', resolve);
    ws.on('error', reject);
  });
  closed.catch(() => {});
  let index = 0;
  let size = 0;
  const sha256 = crypto.createHash('sha256');
  let prev = null;
  const checkCancel = () => {
    if (isCancelled && isCancelled()) throw vfError('cancelled', '操作已取消');
  };
  try {
    const flushPrev = async (final) => {
      if (!prev) return;
      checkCancel();
      const plain = decryptChunk(
        fileKey,
        ivPrefix,
        vaultId,
        id,
        index,
        prev.plainLen,
        prev.ciphertext,
        prev.tag,
        final
      );
      index += 1;
      sha256.update(plain);
      size += plain.length;
      await writeAll(ws, plain);
      if (onProgress) {
        try { onProgress(size); } catch (_) {  }
      }
    };
    let position = Number(headerEnd) || 0;
    let sawAny = false;
    for (;;) {
      checkCancel();
      let plainLen = -1;
      {
        const b = Buffer.alloc(4);
        const got = await readLenAt(handle, b, position);
        if (got === 0) {
          if (!sawAny) throw vfError('vault-file-corrupt', '保险箱文件密文为空');
          await flushPrev(true);
          break;
        }
        plainLen = b.readUInt32BE(0);
        position += 4;
      }
      if (!Number.isInteger(plainLen) || plainLen < 0 || plainLen > chunkSize) {
        throw vfError('vault-file-corrupt', '保险箱文件密文已损坏');
      }
      const ciphertext = Buffer.alloc(plainLen);
      const tag = Buffer.alloc(16);
      if (plainLen > 0) {
        await readExact(handle, ciphertext, position, plainLen);
        position += plainLen;
      }
      await readExact(handle, tag, position, 16);
      position += 16;
      if (prev) await flushPrev(false);
      prev = { plainLen, ciphertext, tag };
      sawAny = true;
    }
    if (!sawAny) throw vfError('vault-file-corrupt', '保险箱文件密文为空');
    ws.end();
    await closed;
    return { size, sha256: sha256.digest('hex') };
  } catch (err) {
    try {
      ws.destroy();
    } catch (_) {
      
    }
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  } finally {
    await handle.close().catch(() => {});
  }
}

async function readLenAt(handle, buffer, position) {
  const { bytesRead } = await handle.read(buffer, 0, 4, position);
  if (bytesRead === 0) return 0;
  if (bytesRead !== 4) {
    let got = bytesRead;
    while (got < 4) {
      const more = await handle.read(buffer, got, 4 - got, position + got);
      if (more.bytesRead <= 0) throw vfError('vault-file-corrupt', '保险箱文件密文不完整');
      got += more.bytesRead;
    }
  }
  return 4;
}

async function listFiles(context) {
  const { root, vaultId, broker, keyHandle } = context;
  const index = await loadIndex({ root, vaultId, broker, keyHandle });
  return index.files
    .slice()
    .sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)))
    .map((entry) => ({ ...publicEntry(entry), missing: !fs.existsSync(blobFile(root, entry.id)) }));
}

async function collectFolderFiles(folderPath, root, errors) {
  const src = path.resolve(String(folderPath));
  const rootName = safeDisplayName(path.basename(src) || '文件夹');
  const out = [];
  if (isInside(root, src)) {
    errors.push({ name: rootName, code: 'inside-vault', message: '不能从当前保险箱内部选择文件' });
    return out;
  }
  let stat;
  try {
    stat = await fsp.stat(src);
  } catch (err) {
    errors.push({ name: rootName, code: (err && err.code) || 'error', message: sourceErrorMessage(err) });
    return out;
  }
  if (!stat.isDirectory()) {
    errors.push({ name: rootName, code: 'not-folder', message: '只能选择文件夹' });
    return out;
  }
  const walk = async (dir, relParts) => {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      errors.push({
        name: sanitizeRelPath([rootName, ...relParts].join('/')) || rootName,
        code: (err && err.code) || 'error',
        message: sourceErrorMessage(err),
      });
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const nextParts = [...relParts, entry.name];
      const relLabel = sanitizeRelPath([rootName, ...nextParts].join('/')) || safeDisplayName(entry.name);
      if (entry.isSymbolicLink()) {
        errors.push({ name: relLabel, code: 'symlink-skipped', message: '不支持符号链接，已跳过' });
        continue;
      }
      if (isInside(root, full)) {
        errors.push({ name: relLabel, code: 'inside-vault', message: '不能从当前保险箱内部选择文件' });
        continue;
      }
      if (entry.isDirectory()) {
        await walk(full, nextParts);
        continue;
      }
      if (!entry.isFile()) continue;
      let fileStat;
      try {
        fileStat = await fsp.stat(full);
      } catch (err) {
        errors.push({ name: relLabel, code: (err && err.code) || 'error', message: sourceErrorMessage(err) });
        continue;
      }
      const relPath = sanitizeRelPath([rootName, ...nextParts].join('/'));
      if (!relPath) {
        errors.push({ name: relLabel, code: 'invalid-name', message: '文件路径无效' });
        continue;
      }
      out.push({ srcPath: full, relPath, preStat: fileStat });
    }
  };
  await walk(src, []);
  return out;
}

async function importFilesUnlocked({
  root,
  vaultId,
  broker,
  keyHandle,
  paths,
  folders = [],
  chunkSize = DEFAULT_CHUNK_SIZE,
  maxFileBytes = MAX_FILE_BYTES,
  maxBatch = MAX_BATCH,
  onProgress = null,
  isCancelled = null,
}) {
  if (!root || !vaultId || !broker || !keyHandle) {
    throw vfError('vault-files-error', '保险箱文件服务不可用');
  }
  const fileList = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p.trim()) : [];
  const folderList = Array.isArray(folders) ? folders.filter((p) => typeof p === 'string' && p.trim()) : [];
  if (!fileList.length && !folderList.length) throw vfError('no-files', '请选择要存入保险箱的文件或文件夹');
  if (fileList.length + folderList.length > maxBatch) {
    throw vfError('too-many-files', `单批最多选择 ${maxBatch} 个文件或文件夹`);
  }
  const cs = Math.max(MIN_CHUNK_SIZE, Math.min(MAX_CHUNK_SIZE, Number(chunkSize) || DEFAULT_CHUNK_SIZE));
  const index = await loadIndex({ root, vaultId, broker, keyHandle });
  await fsp.mkdir(filesDir(root), { recursive: true });
  const imported = [];
  const errors = [];
  const tasks = [];
  const seenPaths = new Set();
  const maxBytesLimit = Number(maxFileBytes);
  for (const rawPath of fileList) {
    const displaySource = path.basename(String(rawPath || '')) || String(rawPath || '');
    try {
      const src = path.resolve(String(rawPath));
      const dedupeKey = process.platform === 'win32' ? src.toLowerCase() : src;
      if (seenPaths.has(dedupeKey)) {
        throw vfError('duplicate-path', '同一文件在本批中重复选择');
      }
      seenPaths.add(dedupeKey);
      if (isInside(root, src)) {
        throw vfError('inside-vault', '不能从当前保险箱内部选择文件');
      }
      const stat = await fsp.stat(src);
      if (!stat.isFile()) throw vfError('not-file', '只能存入普通文件（不支持文件夹）');
      tasks.push({
        srcPath: src,
        relPath: safeDisplayName(displaySource),
        preStat: stat,
      });
    } catch (err) {
      errors.push({
        name: safeDisplayName(displaySource),
        code: (err && err.code) || 'vault-files-error',
        message: sourceErrorMessage(err),
      });
    }
  }
  for (const folder of folderList) {
    const collected = await collectFolderFiles(folder, root, errors);
    for (const item of collected) {
      const dedupeKey = process.platform === 'win32' ? item.srcPath.toLowerCase() : item.srcPath;
      if (seenPaths.has(dedupeKey)) continue;
      seenPaths.add(dedupeKey);
      tasks.push(item);
    }
  }
  const totalBytes = tasks.reduce((sum, task) => sum + (Number(task.preStat && task.preStat.size) || 0), 0);
  let bytesDone = 0;
  const emitProgress = (fileIndex, task, fileDone, extra = {}) => {
    if (!onProgress) return;
    try {
      onProgress({
        phase: 'import',
        fileIndex,
        fileCount: tasks.length,
        name: task ? task.relPath : '',
        fileDone: fileDone || 0,
        fileTotal: task ? Number(task.preStat && task.preStat.size) || 0 : 0,
        processedBytes: bytesDone + (fileDone || 0),
        totalBytes,
        ...extra,
      });
    } catch (_) {
      
    }
  };
  emitProgress(0, null, 0);
  let cancelled = false;
  const addedEntries = [];
  for (let i = 0; i < tasks.length; i += 1) {
    if (isCancelled && isCancelled()) {
      cancelled = true;
      break;
    }
    const task = tasks[i];
    const displayName = task.relPath || path.basename(task.srcPath);
    try {
      const stat = task.preStat;
      if (!stat || !stat.isFile()) throw vfError('not-file', '只能存入普通文件（不支持文件夹）');
      if (maxBytesLimit > 0 && stat.size > maxBytesLimit) {
        throw vfError('file-too-large', `文件超过单文件上限（${formatLimit(maxBytesLimit)}）`);
      }
      const id = `${BLOB_PREFIX}${crypto.randomBytes(12).toString('hex')}`;
      const relPath = uniquePath(index.files, task.relPath);
      if (!relPath) throw vfError('invalid-name', '文件路径无效');
      const name = pathBaseName(relPath);
      const fileKey = crypto.randomBytes(32);
      const ivPrefix = crypto.randomBytes(4);
      const tmpPath = path.join(filesDir(root), `.tmp-${id}-${crypto.randomBytes(4).toString('hex')}`);
      const blobPath = blobFile(root, id);
      try {
        const keyWrap = await broker.encryptBuffer(keyHandle, fileKey, fileKeyAad(vaultId, id, cs));
        const header = {
          v: FILE_VERSION,
          alg: 'aes-256-gcm-chunked',
          chunk: cs,
          iv: ivPrefix.toString('base64'),
          keyWrap,
        };
        const headerBuf = Buffer.from(JSON.stringify(header), 'utf8');
        const sha256 = crypto.createHash('sha256');
        let finalSize = 0;
        const meta = await encryptStream({
          srcPath: task.srcPath,
          tmpPath,
          headerBuf,
          fileKey,
          ivPrefix,
          vaultId,
          id,
          chunkSize: cs,
          sha256,
          onSize: (n) => {
            finalSize = n;
          },
          onProgress: (done) => emitProgress(i + 1, task, done),
          isCancelled,
        });
        const afterStat = await fsp.stat(task.srcPath);
        if (
          meta.size !== Number(stat.size) ||
          finalSize !== meta.size ||
          afterStat.size !== stat.size ||
          afterStat.mtimeMs !== stat.mtimeMs ||
          afterStat.ctimeMs !== stat.ctimeMs
        ) {
          
          throw vfError('source-changed', '源文件在读取过程中发生变化，请重试');
        }
        await fsp.rename(tmpPath, blobPath);
        const entry = {
          id,
          name,
          path: relPath,
          ext: path.extname(relPath).toLowerCase().slice(0, 24),
          category: categorize(relPath),
          size: meta.size,
          sha256: meta.sha256,
          addedAt: new Date().toISOString(),
        };
        index.files.push(entry);
        addedEntries.push(entry);
        imported.push(publicEntry(entry));
        bytesDone += meta.size;
        emitProgress(i + 1, task, 0);
      } catch (err) {
        await fsp.unlink(tmpPath).catch(() => {});
        throw err;
      } finally {
        vaultCrypto.wipe(fileKey);
      }
    } catch (err) {
      if (err && err.code === 'cancelled') {
        cancelled = true;
        break;
      }
      errors.push({
        name: safeDisplayName(displayName),
        code: (err && err.code) || 'vault-files-error',
        message: sourceErrorMessage(err),
      });
    }
  }
  if (addedEntries.length) {
    try {
      await saveIndex({ root, vaultId, broker, keyHandle, index });
    } catch (err) {
      for (const entry of addedEntries) {
        index.files = index.files.filter((f) => f.id !== entry.id);
        await fsp.unlink(blobFile(root, entry.id)).catch(() => {});
      }
      imported.length = 0;
      throw err;
    }
  }
  return { imported, errors, cancelled };
}

async function parseBlobHeader(handle) {
  const head = Buffer.alloc(MAGIC.length + 4);
  await readExact(handle, head, 0, head.length);
  if (head.length < MAGIC.length + 4 || !head.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw vfError('vault-file-corrupt', '保险箱文件格式无效或已损坏');
  }
  const headerLen = head.readUInt32BE(MAGIC.length);
  if (!headerLen || headerLen > 1024 * 1024) {
    throw vfError('vault-file-corrupt', '保险箱文件头已损坏');
  }
  const headerBuf = Buffer.alloc(headerLen);
  await readExact(handle, headerBuf, MAGIC.length + 4, headerLen);
  let header;
  try {
    header = JSON.parse(headerBuf.toString('utf8'));
  } catch (_) {
    throw vfError('vault-file-corrupt', '保险箱文件头已损坏');
  }
  if (
    !header ||
    header.v !== FILE_VERSION ||
    header.alg !== 'aes-256-gcm-chunked' ||
    !Number.isInteger(header.chunk) ||
    header.chunk < MIN_CHUNK_SIZE ||
    header.chunk > MAX_CHUNK_SIZE ||
    typeof header.iv !== 'string' ||
    Buffer.from(header.iv, 'base64').length !== 4 ||
    !header.keyWrap ||
    typeof header.keyWrap !== 'object'
  ) {
    throw vfError('vault-file-corrupt', '保险箱文件头已损坏');
  }
  return {
    header,
    headerEnd: MAGIC.length + 4 + headerLen,
    chunkSize: header.chunk,
    ivPrefix: Buffer.from(header.iv, 'base64'),
  };
}

async function readBlobHeaderOnly(blobPath) {
  const handle = await fsp.open(blobPath, 'r');
  try {
    return await parseBlobHeader(handle);
  } finally {
    await handle.close().catch(() => {});
  }
}

async function assertExportTarget(root, out) {
  if (isInside(root, out)) {
    throw vfError('target-inside-vault', '不能把明文文件导出到保险箱目录内部，请选择保险箱外的位置');
  }
  
  try {
    const realRoot = await fsp.realpath(root);
    const realParent = await fsp.realpath(path.dirname(out));
    if (isInside(realRoot, path.join(realParent, path.basename(out)))) {
      throw vfError('target-inside-vault', '不能把明文文件导出到保险箱目录内部，请选择保险箱外的位置');
    }
  } catch (err) {
    if (err && err.code === 'target-inside-vault') throw err;
    throw vfError('invalid-target', '导出目录不存在或无法访问');
  }
}

async function exportEntryUnlocked({
  root,
  vaultId,
  broker,
  keyHandle,
  entry,
  targetPath,
  overwrite = false,
  chunkSize,
  onProgress = null,
  isCancelled = null,
}) {
  const id = entry.id;
  if (typeof targetPath !== 'string' || !targetPath.trim()) throw vfError('invalid-target', '请选择导出位置');
  const out = path.resolve(targetPath);
  await fsp.mkdir(path.dirname(out), { recursive: true });
  await assertExportTarget(root, out);
  const blobPath = blobFile(root, id);
  if (!fs.existsSync(blobPath)) throw vfError('missing-blob', '保险箱文件密文缺失，无法导出');
  if (fs.existsSync(out) && overwrite !== true) throw vfError('exists', '目标位置已有同名文件');
  const tmpPath = path.join(
    path.dirname(out),
    `.como-export-${process.pid}-${crypto.randomBytes(5).toString('hex')}.tmp`
  );
  let fileKey = null;
  try {
    if (isCancelled && isCancelled()) throw vfError('cancelled', '操作已取消');
    const parsed = await readBlobHeaderOnly(blobPath);
    let wrapKey;
    try {
      wrapKey = await broker.decryptBuffer(
        keyHandle,
        parsed.header.keyWrap,
        fileKeyAad(vaultId, id, parsed.chunkSize)
      );
    } catch (err) {
      if (err && (err.code === 'key-broker-unavailable' || err.code === 'key-unavailable')) throw err;
      throw vfError('vault-file-corrupt', '保险箱文件密文校验失败，文件可能已损坏或被篡改');
    }
    fileKey = wrapKey;
    if (!fileKey || fileKey.length !== 32) throw vfError('vault-file-corrupt', '保险箱文件密钥无效');
    const result = await decryptStreamToFile({
      blobPath,
      tmpPath,
      fileKey,
      ivPrefix: parsed.ivPrefix,
      vaultId,
      id,
      chunkSize: chunkSize || parsed.chunkSize || DEFAULT_CHUNK_SIZE,
      headerEnd: parsed.headerEnd,
      onProgress,
      isCancelled,
    });
    if (
      result.size !== entry.size ||
      (entry.sha256 && result.sha256 !== entry.sha256) ||
      !entry.sha256
    ) {
      await fsp.unlink(tmpPath).catch(() => {});
      throw vfError('vault-file-corrupt', '保险箱文件校验失败（大小或摘要不符），可能已损坏或被篡改');
    }
    if (fs.existsSync(out) && overwrite !== true) {
      await fsp.unlink(tmpPath).catch(() => {});
      throw vfError('exists', '目标位置已有同名文件');
    }
    
    try {
      await fsp.rename(tmpPath, out);
    } catch (renameErr) {
      if (!fs.existsSync(out) || overwrite !== true) throw renameErr;
      const backup = path.join(
        path.dirname(out),
        `.como-old-${process.pid}-${crypto.randomBytes(5).toString('hex')}.tmp`
      );
      let movedOld = false;
      try {
        await fsp.rename(out, backup);
        movedOld = true;
        await fsp.rename(tmpPath, out);
        await fsp.unlink(backup).catch(() => {});
      } catch (err) {
        if (movedOld) await fsp.rename(backup, out).catch(() => {});
        throw err;
      }
    }
    return {
      ok: true,
      id,
      name: entry.name,
      relPath: entry.path || entry.name,
      path: out,
      size: result.size,
      sha256: result.sha256,
    };
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  } finally {
    if (fileKey) vaultCrypto.wipe(fileKey);
  }
}

async function exportFile({
  root,
  vaultId,
  broker,
  keyHandle,
  id,
  targetPath,
  overwrite = false,
  chunkSize,
  onProgress = null,
  isCancelled = null,
}) {
  if (!root || !vaultId || !broker || !keyHandle) {
    throw vfError('vault-files-error', '保险箱文件服务不可用');
  }
  if (typeof id !== 'string' || !ID_RE.test(id)) throw vfError('invalid-id', '保险箱文件标识无效');
  const index = await loadIndex({ root, vaultId, broker, keyHandle });
  const entry = index.files.find((item) => item.id === id);
  if (!entry) throw vfError('not-found', '保险箱文件不存在或已被移除');
  const totalBytes = Number(entry.size) || 0;
  const emit = (done) => {
    if (!onProgress) return;
    try {
      onProgress({ phase: 'export', fileIndex: 1, fileCount: 1, name: entry.path || entry.name, fileDone: done, fileTotal: totalBytes, processedBytes: done, totalBytes });
    } catch (_) {  }
  };
  emit(0);
  return exportEntryUnlocked({
    root,
    vaultId,
    broker,
    keyHandle,
    entry,
    targetPath,
    overwrite,
    chunkSize,
    onProgress: (done) => emit(done),
    isCancelled,
  });
}

async function exportAllFiles({
  root,
  vaultId,
  broker,
  keyHandle,
  targetDir,
  overwrite = false,
  chunkSize,
  onProgress = null,
  isCancelled = null,
}) {
  if (!root || !vaultId || !broker || !keyHandle) {
    throw vfError('vault-files-error', '保险箱文件服务不可用');
  }
  if (typeof targetDir !== 'string' || !targetDir.trim()) throw vfError('invalid-target', '请选择导出目录');
  const outDir = path.resolve(targetDir);
  if (isInside(root, outDir)) {
    throw vfError('target-inside-vault', '不能把明文文件导出到保险箱目录内部，请选择保险箱外的位置');
  }
  try {
    const realRoot = await fsp.realpath(root);
    const realOut = await fsp.realpath(outDir);
    if (isInside(realRoot, realOut)) {
      throw vfError('target-inside-vault', '不能把明文文件导出到保险箱目录内部，请选择保险箱外的位置');
    }
  } catch (err) {
    if (err && err.code === 'target-inside-vault') throw err;
    throw vfError('invalid-target', '导出目录不存在或无法访问');
  }
  const index = await loadIndex({ root, vaultId, broker, keyHandle });
  const entries = index.files.slice().sort((a, b) => String(a.path || a.name).localeCompare(String(b.path || b.name)));
  const totalBytes = entries.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0);
  let bytesDone = 0;
  const emit = (fileIndex, entry, fileDone, extra = {}) => {
    if (!onProgress) return;
    try {
      onProgress({
        phase: 'export',
        fileIndex,
        fileCount: entries.length,
        name: entry ? entry.path || entry.name : '',
        fileDone: fileDone || 0,
        fileTotal: entry ? Number(entry.size) || 0 : 0,
        processedBytes: bytesDone + (fileDone || 0),
        totalBytes,
        ...extra,
      });
    } catch (_) {  }
  };
  emit(0, null, 0);
  const exported = [];
  const errors = [];
  let cancelled = false;
  for (let i = 0; i < entries.length; i += 1) {
    if (isCancelled && isCancelled()) {
      cancelled = true;
      break;
    }
    const entry = entries[i];
    const relPath = sanitizeRelPath(entry.path || entry.name || '');
    if (!relPath) {
      errors.push({ name: entry.name || '', code: 'invalid-name', message: '文件路径无效' });
      continue;
    }
    const targetPath = path.join(outDir, ...relPath.split('/'));
    try {
      const res = await exportEntryUnlocked({
        root,
        vaultId,
        broker,
        keyHandle,
        entry,
        targetPath,
        overwrite,
        chunkSize,
        onProgress: (done) => emit(i + 1, entry, done),
        isCancelled,
      });
      exported.push({ id: entry.id, name: entry.name, path: relPath, savedPath: res.path, size: res.size });
      bytesDone += Number(entry.size) || 0;
      emit(i + 1, entry, 0);
    } catch (err) {
      if (err && err.code === 'cancelled') {
        cancelled = true;
        break;
      }
      errors.push({
        name: relPath,
        code: (err && err.code) || 'vault-files-error',
        message: sourceErrorMessage(err),
      });
    }
  }
  return { exported, errors, cancelled, targetDir: outDir };
}

async function removeFileUnlocked({ root, vaultId, broker, keyHandle, id }) {
  if (!root || !vaultId || !broker || !keyHandle) {
    throw vfError('vault-files-error', '保险箱文件服务不可用');
  }
  if (typeof id !== 'string' || !ID_RE.test(id)) throw vfError('invalid-id', '保险箱文件标识无效');
  const index = await loadIndex({ root, vaultId, broker, keyHandle });
  const entry = index.files.find((item) => item.id === id);
  if (!entry) throw vfError('not-found', '保险箱文件不存在或已被移除');
  index.files = index.files.filter((item) => item.id !== id);
  await saveIndex({ root, vaultId, broker, keyHandle, index });
  await fsp.unlink(blobFile(root, id)).catch(() => {});
  return { ok: true, id, name: entry.name };
}

async function pruneOrphansUnlocked({ root, vaultId, broker, keyHandle, tmpAgeMs = 10 * 60 * 1000 }) {
  const index = await loadIndex({ root, vaultId, broker, keyHandle });
  const keep = new Set(index.files.map((entry) => `${entry.id}.enc`));
  let entries = [];
  try {
    entries = await fsp.readdir(filesDir(root), { withFileTypes: true });
  } catch (_) {
    return { removed: 0 };
  }
  let removed = 0;
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(filesDir(root), entry.name);
    try {
      if (/^vf_[a-f0-9]{24}\.enc$/.test(entry.name) && !keep.has(entry.name)) {
        await fsp.unlink(full);
        removed += 1;
      } else if (entry.name.startsWith('.tmp-')) {
        const stat = await fsp.stat(full);
        if (now - stat.mtimeMs > tmpAgeMs) {
          await fsp.unlink(full);
          removed += 1;
        }
      }
    } catch (_) {
      
    }
  }
  return { removed };
}

function importFiles(args = {}) {
  return withStoreLock(args.root, () => importFilesUnlocked(args));
}

function removeFile(args = {}) {
  return withStoreLock(args.root, () => removeFileUnlocked(args));
}

function pruneOrphans(args = {}) {
  return withStoreLock(args.root, () => pruneOrphansUnlocked(args));
}

module.exports = {
  FILES_REL,
  INDEX_REL,
  MAGIC,
  DEFAULT_CHUNK_SIZE,
  MAX_FILE_BYTES,
  MAX_BATCH,
  listFiles,
  importFiles,
  exportFile,
  exportAllFiles,
  removeFile,
  pruneOrphans,
  loadIndex,
  saveIndex,
  categorize,
  safeDisplayName,
  __test: {
    indexFile,
    blobFile,
    readBlobHeaderOnly,
    parseBlobHeader,
    indexAad,
    fileKeyAad,
    ID_RE,
  },
};
