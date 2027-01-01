'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const {
  normalizeRel,
  safeJoin,
  isTextFile,
  CODE_EXTS,
  isHiddenName,
  sanitizeEntryName,
  atomicWriteFile,
  decodeBuffer,
  encodeText,
  normalizeEol,
  escapeRegExp,
  countCharacters,
  stripExt,
  naturalCompare,
  safeFileStem,
  formatTimestamp,
} = require('./util');
const vaultCrypto = require('./crypto');
const sidecar = require('./sidecar');
const annotations = require('../shared/annotations');
const imageRefs = require('../shared/image-refs');
const imageAssets = require('./assets');
const backupService = require('./backup');
const bundle = require('./bundle');
const metaStorage = require('./meta-storage');
const importer = require('./importer');
const recovery = require('./recovery');
const { getKeyBroker } = require('./key-broker');
const vaultFiles = require('./vault-files');
const { splitFrontmatter } = importer;

const nowIso = () => new Date().toISOString();
const uid = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
const TERM_SCOPES = ['document', 'volume', 'workspace'];

function assetDisplayName(name) {
  return String(name || '').replace(/^[0-9a-f]{16}-/i, '');
}

function uniqueMergeAssetName(name, taken, suffix) {
  const ext = posixExtname(String(name || ''));
  let base = ext ? String(name).slice(0, -ext.length) : String(name || '');
  base = base.replace(/ -moco[^()]*?( \(\d+\))?$/i, '').trim() || 'image';
  const tail = suffix || '-moco导入';
  let candidate = `${base}${tail}${ext}`;
  let n = 2;
  while (taken.has(candidate)) {
    candidate = `${base}${tail} (${n})${ext}`;
    n += 1;
  }
  return candidate;
}

function rekeyMarkerRaw(raw, used) {
  const m = String(raw || '').match(/^(<!--\s*ink:[A-Za-z0-9_.-]+\s+)(\{[\s\S]*?\})(\s*-->)$/);
  if (!m) return raw;
  let json;
  try {
    json = JSON.parse(m[2]);
  } catch (_) {
    return raw;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return raw;
  let changed = false;
  for (const field of ['id', 'noteId', 'entityId', 'mentionId']) {
    if (!json[field]) continue;
    let value = String(json[field]);
    while (used.has(value)) {
      value = `${field.replace(/Id$/, '')}-${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
    }
    used.add(value);
    if (value !== json[field]) {
      json[field] = value;
      changed = true;
    }
  }
  return changed ? `${m[1]}${JSON.stringify(json)}${m[3]}` : raw;
}
function normalizeTermScope(scope) {
  return TERM_SCOPES.includes(scope) ? scope : null;
}


const META_README = `墨Co（MoCoWord） · .inkwell

中文
本文件夹由 墨Co 在打开工作区时自动创建，用来存放这个工作区的配套资料，而不是你的正文：
- project.json：工作区清单（文档列表、顺序、标题与工作区设置）
- versions/：文档的历史版本
- sidecar/：文档旁车资料（批注、图片样式等标记；正文文件保持干净）
- trash/：回收站
- recovery/：异常退出时留下的恢复草稿
- 如果这是加密保险箱，文档、图片和附件也会以密文形式保存在这里

请不要在软件运行时手动修改或删除这里的文件。确认不再需要这些配套资料后，可以整体删除本文件夹；删除前建议先备份工作区。

English
This folder is created automatically by MoCoWord when a workspace is opened. It stores supporting data for the workspace, not your documents themselves:
- project.json: the workspace manifest (document list, order, titles and workspace settings)
- versions/: document version history
- sidecar/: per-document sidecar data (annotation and image markers; document files stay clean)
- trash/: deleted items
- recovery/: crash-recovery drafts
- For an encrypted vault, documents, images and attachments are stored here as ciphertext as well

Please do not edit or delete files here while the app is running. If you no longer need this data, you can delete the whole folder; backing up the workspace first is recommended.
`;

const META_README_EXTERNAL = `墨Co（MoCoWord） · workspace-meta

中文
本文件夹是 墨Co 为“直接打开的文件”建立的集中资料目录，按原文件夹路径分级存放，避免在用户的每个文档文件夹里都生成 .inkwell。
其中保存：工作区清单、版本历史、回收站与恢复草稿等配套资料，不包含你的正文文件本身。
请在软件运行时不要手动修改。确认不需要后，可以整体删除本目录；下次打开同名文件夹时会重新建立。

English
This folder is MoCoWord's central metadata location for files opened directly. Entries are grouped by the original folder path so that a .inkwell folder does not appear in every document folder.
It stores the workspace manifest, version history, trash and recovery drafts, not your documents themselves.
Do not edit it while the app is running. If it is no longer needed, you can delete this directory; it will be recreated the next time the same folder is opened.
`;

async function ensureMetaReadme(dir, kind = 'workspace') {
  try {
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'README.txt');
    if (fs.existsSync(file)) return;
    await fsp.writeFile(file, kind === 'external' ? META_README_EXTERNAL : META_README, 'utf8');
  } catch (_) {
    
  }
}

function posixJoin(...parts) {
  return parts
    .filter((p) => p !== undefined && p !== null && p !== '')
    .join('/')
    .replace(/\/+/g, '/');
}
function posixDirname(p) {
  const i = String(p).lastIndexOf('/');
  return i < 0 ? '' : String(p).slice(0, i);
}
function posixBasename(p) {
  const i = String(p).lastIndexOf('/');
  return i < 0 ? String(p) : String(p).slice(i + 1);
}
function posixExtname(p) {
  const b = posixBasename(p);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i);
}
function posixRel(fromDir, target) {
  return path.posix.relative(fromDir || '.', target);
}
function safeCommentJson(obj) {
  return JSON.stringify(obj)
    .replace(/--/g, '\\u002d\\u002d')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');
}
function isAssetRelPath(rel) {
  const value = String(rel || '');
  if (!value) return false;
  return value === 'assets' || value.startsWith('assets/') || /(^|\/)assets(\/|$)/.test(value);
}
function stripInkComments(text) {
  
  return annotations
    .stripAnnotations(String(text || ''))
    .split('\n')
    .map((line) => (/^\s*<!--\s*ink:[\s\S]*?-->\s*$/.test(line) ? '' : line))
    .join('\n');
}
function deriveTitle(content, fallback) {
  
  const clean = annotations.stripAnnotations(normalizeEol(content || ''));
  
  const { rest } = splitFrontmatter(clean);
  const lines = rest.split('\n');
  for (const line of lines) {
    const m = line.match(/^#\s+(.+)$/);
    if (m) return m[1].trim().slice(0, 120);
  }
  return String(fallback || '未命名').replace(/\.[^.]+$/, '');
}


function renameTitleHeading(content, newTitle) {
  const src = normalizeEol(content || '');
  const lines = src.split('\n');
  let targetIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^#\s+.*$/.test(lines[i])) {
      targetIdx = i;
      break;
    }
  }
  if (targetIdx < 0) return src;
  const line = lines[targetIdx];
  const markers = annotations.parseLineMarkers(line);
  if (!markers.length) {
    lines[targetIdx] = line.replace(/^#\s+.*$/, `# ${newTitle}`);
    return lines.join('\n');
  }
  const newClean = `# ${newTitle}`;
  const items = markers.map((marker, seq) => ({
    data: { ...marker.data },
    cleanCol: annotations.stripLineMarkers(line.slice(0, marker.from)).length,
    seq,
  }));
  const positioned = [];
  for (const item of items) {
    const d = item.data;
    const col = item.cleanCol;
    if (d.anchor === 'range') {
      const len = (d.quote || '').length;
      const end = Math.min(col, newClean.length);
      const start = Math.max(0, end - len);
      const seg = newClean.slice(start, end);
      d.lineText = newClean;
      d.line = targetIdx + 1;
      if (seg) {
        d.anchor = 'range';
        d.quote = seg;
        delete d.column;
        positioned.push({ pos: end, data: d, seq: item.seq });
      } else {
        d.anchor = 'caret';
        d.quote = '';
        d.column = end;
        positioned.push({ pos: end, data: d, seq: item.seq });
      }
    } else if (d.anchor === 'line') {
      d.quote = newClean;
      d.lineText = newClean;
      d.line = targetIdx + 1;
      positioned.push({ pos: newClean.length, data: d, seq: item.seq });
    } else {
      const at = Math.min(col, newClean.length);
      d.anchor = 'caret';
      d.quote = '';
      d.lineText = newClean;
      d.line = targetIdx + 1;
      d.column = at;
      positioned.push({ pos: at, data: d, seq: item.seq });
    }
  }
  positioned.sort((a, b) => a.pos - b.pos || a.seq - b.seq);
  let rebuilt = '';
  let cursor = 0;
  for (const item of positioned) {
    if (item.pos > cursor) {
      rebuilt += newClean.slice(cursor, item.pos);
      cursor = item.pos;
    }
    rebuilt += annotations.serializeMarker(item.data);
  }
  rebuilt += newClean.slice(cursor);
  lines[targetIdx] = rebuilt;
  return lines.join('\n');
}
function hashText(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 24);
}
function countWords(text) {
  
  return countCharacters(annotations.stripAnnotations(stripInkComments(text)));
}
const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNITS = { 十: 10, 百: 100, 千: 1000 };

function parseNumberText(value) {
  const text = String(value || '').trim();
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0;
  let section = 0;
  let number = 0;
  for (const char of text) {
    if (CN_DIGITS[char] !== undefined) {
      number = CN_DIGITS[char];
    } else if (CN_UNITS[char]) {
      section += (number || 1) * CN_UNITS[char];
      number = 0;
    } else if (char === '万') {
      total += (section + number) * 10000;
      section = 0;
      number = 0;
    } else {
      return null;
    }
  }
  return total + section + number;
}

function titleOrderKey(title) {
  const text = String(title || '');
  const match = text.match(/第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[卷章节回部篇]/);
  if (match) {
    const n = parseNumberText(match[1]);
    if (Number.isFinite(n)) return n;
  }
  const arabic = text.match(/^(\d+)(?:[\s.、_-]|$)/);
  if (arabic) return Number(arabic[1]);
  const volume = text.match(/^卷\s*([0-9零〇一二两三四五六七八九十百千万]+)/);
  if (volume) {
    const n = parseNumberText(volume[1]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function compareTitles(a, b) {
  const na = titleOrderKey(a);
  const nb = titleOrderKey(b);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  if (na !== null && nb === null) return -1;
  if (na === null && nb !== null) return 1;
  return naturalCompare(a, b);
}

function sortDocs(a, b) {
  const ta = a.type === 'research' ? 1 : a.type === 'note' ? 2 : 0;
  const tb = b.type === 'research' ? 1 : b.type === 'note' ? 2 : 0;
  if (ta !== tb) return ta - tb;
  if (ta === 0) {
    return (a.order || 0) - (b.order || 0) || compareTitles(a.title, b.title);
  }
  return compareTitles(a.title, b.title);
}

function blankManifest(name = '未命名文档集') {
  return {
    schema: 2,
    id: uid('prj'),
    title: name,
    author: '',
    createdAt: nowIso(),
    updatedAt: nowIso(),
    docs: {},
    folders: [],
    volumes: [],
    researchDocs: [],
    defaultResearchDocId: null,
    notes: [],
    nextNoteNumber: 1,
    orderMode: 'auto',
    library: { entities: [], mentions: [] },
    versions: {},
    trash: [],
    assets: [],
    lastBackupAt: null,
    fileOnly: false,
  };
}

function normalizeManifest(raw, fallbackName) {
  const base = blankManifest(fallbackName);
  if (!raw || typeof raw !== 'object') return base;
  const manifest = { ...base, ...raw };
  manifest.docs = raw.docs && typeof raw.docs === 'object' ? raw.docs : {};
  manifest.folders = Array.isArray(raw.folders) ? [...new Set(raw.folders.map((x) => normalizeRel(x)))] : [];
  manifest.volumes = Array.isArray(raw.volumes) ? raw.volumes : [];
  manifest.researchDocs = Array.isArray(raw.researchDocs) ? [...new Set(raw.researchDocs)] : [];
  manifest.notes = Array.isArray(raw.notes) ? raw.notes : [];
  manifest.library =
    raw.library && typeof raw.library === 'object'
      ? {
          entities: Array.isArray(raw.library.entities) ? raw.library.entities : [],
          mentions: Array.isArray(raw.library.mentions) ? raw.library.mentions : [],
        }
      : { entities: [], mentions: [] };
  manifest.versions = raw.versions && typeof raw.versions === 'object' ? raw.versions : {};
  manifest.trash = Array.isArray(raw.trash) ? raw.trash : [];
  manifest.assets = Array.isArray(raw.assets)
    ? raw.assets
        .filter((asset) => asset && typeof asset === 'object' && asset.id && asset.path)
        .map((asset) => ({
          ...asset,
          id: String(asset.id),
          docId: asset.docId ? String(asset.docId) : null,
          path: normalizeRel(asset.path),
          name: String(asset.name || '').slice(0, 200),
          mime: String(asset.mime || '').slice(0, 80),
          size: Math.max(0, Number(asset.size) || 0),
          hash: String(asset.hash || '').slice(0, 80),
          width: Math.max(0, Number(asset.width) || 0),
          height: Math.max(0, Number(asset.height) || 0),
          createdAt: asset.createdAt || nowIso(),
        }))
        .filter((asset) => asset.path && !asset.path.split('/').includes('..'))
    : [];
  manifest.nextNoteNumber = Math.max(1, Number(raw.nextNoteNumber) || 1);
  manifest.orderMode = raw.orderMode === 'manual' ? 'manual' : 'auto';
  manifest.fileOnly = raw.fileOnly === true;
  if (raw.annotationMerges && typeof raw.annotationMerges === 'object' && !Array.isArray(raw.annotationMerges)) {
    const merges = {};
    for (const rel of Object.keys(raw.annotationMerges)) {
      if (!rel || rel === '__proto__' || rel === 'constructor' || rel === 'prototype') continue;
      const entry = raw.annotationMerges[rel];
      if (!entry || typeof entry !== 'object') continue;
      merges[normalizeRel(rel)] = {
        hash: String(entry.hash || ''),
        bodyRel: normalizeRel(entry.bodyRel || ''),
        ids: Array.isArray(entry.ids) ? entry.ids.filter((id) => typeof id === 'string') : [],
        updatedAt: entry.updatedAt || nowIso(),
      };
    }
    manifest.annotationMerges = merges;
  }
  return manifest;
}

class BaseWorkspace {
  constructor(root, settingsStore, manifest, options = {}) {
    this.root = root;
    this.type = 'normal';
    this.settingsStore = settingsStore;
    this.manifest = normalizeManifest(manifest, path.basename(root));
    this.name = this.manifest.title;
    this.metaDir = options.metaDir ? path.resolve(options.metaDir) : path.join(root, '.inkwell');
    this.externalMeta = path.resolve(this.metaDir) !== path.resolve(root, '.inkwell');
    this._cache = new Map();
    this._dirtyManifest = false;
    this._closed = false;
    this.readOnly = false;
    this._selfWrites = new Map();
    this._selfWritePrefixes = new Map();
    this._watcher = null;
    this._watchTimer = null;
    this._watchPaths = new Set();
    this._watchManifest = false;
    this._watchCallback = null;
    this._sidecarPending = new Map();
    this._nestedAssetMetaCache = new Map();
  }

  ensureWritable() {
    if (this.readOnly) {
      const err = new Error('只读备份不能修改内容');
      err.code = 'read-only';
      throw err;
    }
  }

  sidecarDir() {
    return path.join(this.metaDir, 'sidecar');
  }

  sidecarFile(doc) {
    const ext = this.type === 'vault' ? '.enc' : '.json';
    return path.join(this.sidecarDir(), `${doc.id}${ext}`);
  }

  async readSidecarRaw(doc) {
    try {
      return await fsp.readFile(this.sidecarFile(doc), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  async writeSidecarRaw(doc, text) {
    await fsp.mkdir(this.sidecarDir(), { recursive: true });
    await atomicWriteFile(this.sidecarFile(doc), text);
  }

  async removeSidecarRaw(doc) {
    try {
      await fsp.unlink(this.sidecarFile(doc));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async stageSidecarToTrash(doc, batchId) {
    const source = this.sidecarFile(doc);
    try {
      await fsp.stat(source);
    } catch (_) {
      return '';
    }
    const rel = posixJoin(batchId, '.sidecar', path.basename(source));
    const target = safeJoin(this.trashRoot(), rel);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(source, target);
    return rel;
  }

  async restoreSidecarFromTrash(entry) {
    if (!entry || !entry.sidecarRel || !entry.docId) return;
    const from = safeJoin(this.trashRoot(), entry.sidecarRel);
    const to = this.sidecarFile({ id: entry.docId });
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(from, to);
  }

  async decodeSidecar(raw) {
    return JSON.parse(raw);
  }

  async encodeSidecar(payload) {
    return JSON.stringify(payload, null, 2);
  }

  async readSidecarPayload(doc) {
    let raw = null;
    try {
      raw = await this.readSidecarRaw(doc);
    } catch (err) {
      return { payload: null, raw: null, error: err.message || String(err) };
    }
    if (raw === null) return { payload: null, raw: null, error: null };
    try {
      const payload = await this.decodeSidecar(raw, doc);
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.markers)) {
        return { payload: null, raw, error: '旁车资料格式不正确' };
      }
      return { payload, raw, error: null };
    } catch (err) {
      return { payload: null, raw, error: err.message || String(err) };
    }
  }

  async applySidecarOnRead(doc, content) {
    const old = await this.readSidecarPayload(doc);
    if (old.error && !old.payload) {
      return { content, warnings: [{ code: 'sidecar-corrupt', count: 0 }] };
    }
    if (!old.payload || !old.payload.markers.length) {
      this._sidecarPending.delete(doc.id);
      return { content, styles: old.payload?.styles || [], warnings: [] };
    }
    if (old.payload.docId && old.payload.docId !== doc.id) {
      const pending = new Map();
      for (const marker of old.payload.markers) {
        if (marker && marker.raw) pending.set(sidecar.markerKey(marker), marker);
      }
      this._sidecarPending.set(doc.id, pending);
      return {
        content,
        styles: old.payload.styles || [],
        warnings: [{ code: 'sidecar-foreign', count: old.payload.markers.length }],
      };
    }
    const result = sidecar.applyToText(content, old.payload, { docTitle: doc.title });
    const pending = new Map();
    for (const marker of result.unplaced) pending.set(sidecar.markerKey(marker), marker);
    this._sidecarPending.set(doc.id, pending);
    const warnings = [];
    if (result.unplaced.length) {
      warnings.push({
        code: 'sidecar-unplaced',
        count: result.unplaced.length,
        markers: sidecar.summarizeUnplaced(result.unplaced),
      });
    }
    return { content: result.content, styles: old.payload.styles || [], warnings };
  }

  async prepareSidecarForWrite(doc, content, styles) {
    const split = sidecar.splitContent(content);
    const old = await this.readSidecarPayload(doc);
    const nextStyles = Array.isArray(styles) ? styles : old.payload?.styles || [];
    const pending = this._sidecarPending.get(doc.id) || new Map();
    const nextPending = new Map();
    const keys = new Set(split.markers.map((marker) => sidecar.markerKey(marker)));
    const carried = [];
    for (const marker of old.payload?.markers || []) {
      if (!marker || typeof marker.raw !== 'string' || !marker.raw) continue;
      const key = sidecar.markerKey(marker);
      if (keys.has(key)) continue;
      if (!pending.has(key) && marker.unplaced !== true) continue;
      carried.push({ ...marker, unplaced: true });
      nextPending.set(key, marker);
    }
    this._sidecarPending.set(doc.id, nextPending);
    const payload = sidecar.buildPayload(doc.id, split.clean, [...split.markers, ...carried], nextStyles);
    return {
      content: split.clean,
      payload: payload.markers.length || payload.styles.length ? payload : null,
      previousRaw: old.raw,
      previousError: old.error,
    };
  }

  async readDocFile(doc) {
    const data = await this.readDocFileRaw(doc);
    const applied = await this.applySidecarOnRead(doc, data.content);
    return { ...data, content: applied.content, styles: applied.styles, sidecarWarnings: applied.warnings };
  }

  async writeDocFile(doc, content, options = {}) {
    this.ensureWritable();
    const prepared = await this.prepareSidecarForWrite(doc, content, options.styles);
    if (prepared.previousError && prepared.previousRaw !== null) {
      try {
        await fsp.mkdir(this.sidecarDir(), { recursive: true });
        await atomicWriteFile(
          path.join(this.sidecarDir(), `${doc.id}.corrupt-${Date.now()}.json`),
          prepared.previousRaw
        );
      } catch (_) {
        
      }
    }
    if (prepared.payload) {
      await this.writeSidecarRaw(doc, await this.encodeSidecar(prepared.payload, doc));
    } else if (prepared.previousRaw !== null) {
      await this.removeSidecarRaw(doc);
    }
    try {
      await this.writeDocFileRaw(doc, prepared.content, options);
    } catch (err) {
      try {
        if (prepared.previousRaw !== null) await this.writeSidecarRaw(doc, prepared.previousRaw);
        else await this.removeSidecarRaw(doc);
      } catch (_) {
        
      }
      throw err;
    }
    return prepared;
  }

  markSelfWrite(rel, hash = null, ms = 5000, textHash = null) {
    const value = normalizeRel(rel);
    if (value) {
      this._selfWrites.set(value, {
        expires: ms > 0 ? Date.now() + ms : Infinity,
        hash: typeof hash === 'string' ? hash : null,
        textHash: typeof textHash === 'string' ? textHash : null,
        pending: false,
      });
    }
  }

  markSelfWritePending(rel, hash = null, ms = 5 * 60 * 1000, textHash = null) {
    const value = normalizeRel(rel);
    if (value) {
      this._selfWrites.set(value, {
        expires: Date.now() + ms,
        hash: typeof hash === 'string' ? hash : null,
        textHash: typeof textHash === 'string' ? textHash : null,
        pending: true,
      });
    }
  }

  clearSelfWrite(rel) {
    const value = normalizeRel(rel);
    if (value) this._selfWrites.delete(value);
  }

  // True when the given on-disk hashes still describe our own latest write.
  // Once an external program changes the file, neither hash matches anymore.
  isOwnWriteHash(rel, rawHash = null, textHash = null) {
    const value = normalizeRel(rel);
    const entry = value ? this._selfWrites.get(value) : null;
    if (!entry || entry.pending || entry.expires < Date.now()) return false;
    if (rawHash && entry.hash && rawHash === entry.hash) return true;
    if (textHash && entry.textHash && textHash === entry.textHash) return true;
    return false;
  }

  // Watch events can arrive while an atomic write is between deleting the old
  // target and renaming the temp file into place. Mark the write as in-flight
  // before touching disk and keep the content hash afterwards, so late watcher
  // events for our own writes are never mistaken for external modifications.
  async writeSelfTracked(rel, hash, writer, textHash = null) {
    const value = normalizeRel(rel);
    const previous = value ? this._selfWrites.get(value) : null;
    this.markSelfWritePending(rel, hash, 5 * 60 * 1000, textHash);
    try {
      await writer();
    } catch (err) {
      if (value && previous && previous.expires >= Date.now()) this._selfWrites.set(value, previous);
      else this.clearSelfWrite(rel);
      throw err;
    }
    this.markSelfWrite(rel, hash, 0, textHash);
  }

  markSelfWritePrefix(rel, ms = 5000) {
    const value = normalizeRel(rel);
    if (value) this._selfWritePrefixes.set(value, Date.now() + ms);
  }

  isSelfWrite(rel) {
    const value = normalizeRel(rel);
    if (!value) return false;
    const now = Date.now();
    const entry = this._selfWrites.get(value);
    if (entry && entry.expires >= now) return true;
    if (entry) this._selfWrites.delete(value);
    for (const [prefix, expiry] of this._selfWritePrefixes) {
      if (expiry < now) {
        this._selfWritePrefixes.delete(prefix);
        continue;
      }
      if (value === prefix || value.startsWith(`${prefix}/`)) return true;
    }
    return false;
  }

  async isSelfWriteNow(rel) {
    const value = normalizeRel(rel);
    if (!value) return false;
    const entry = this._selfWrites.get(value);
    if (!entry || entry.expires < Date.now()) {
      if (entry) this._selfWrites.delete(value);
      return this.isSelfWrite(value);
    }
    if (entry.pending) return true;
    if (!entry.hash) return this.isSelfWrite(value);
    try {
      const buffer = await fsp.readFile(safeJoin(this.root, value));
      const hash = crypto.createHash('sha256').update(buffer).digest('hex');
      if (hash === entry.hash) return true;
      this._selfWrites.delete(value);
      return false;
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTFOUND')) {
        this._selfWrites.delete(value);
        return false;
      }
      // A transient sharing/lock error while reading our own file should not
      // turn our own write into an external-change notification.
      return true;
    }
  }

  startWatcher(callback) {
    if (this.readOnly || this.type !== 'normal' || this._watcher) return false;
    try {
      this._watchCallback = callback;
      this._watcher = fs.watch(this.root, { recursive: true }, (eventType, filename) => {
        if (!filename) {
          this._watchManifest = true;
        } else {
          const rel = normalizeRel(String(filename).replace(/\\/g, '/'));
          if (!rel) return;
          if (rel === '.inkwell/project.json') {
            this._watchManifest = true;
          } else {
            if (rel === '.inkwell' || rel.startsWith('.inkwell/')) return;
            if (rel.split('/').some((part) => part.startsWith('.') || part.endsWith('.tmp'))) return;
            this._watchPaths.add(rel);
          }
        }
        clearTimeout(this._watchTimer);
        this._watchTimer = setTimeout(() => {
          this.flushWatch().catch(() => {});
        }, 300);
      });
      this._watcher.on('error', () => {
        
      });
      return true;
    } catch (_) {
      this._watcher = null;
      return false;
    }
  }

  stopWatcher() {
    clearTimeout(this._watchTimer);
    this._watchTimer = null;
    this._watchPaths.clear();
    this._watchManifest = false;
    if (this._watcher) {
      try {
        this._watcher.close();
      } catch (_) {
        
      }
      this._watcher = null;
    }
  }

  flushWatch() {
    if (!this._watchCallback) return;
    const paths = [...this._watchPaths];
    let manifestChanged = this._watchManifest;
    this._watchPaths.clear();
    this._watchManifest = false;
    if (!paths.length && !manifestChanged) return;
    return (async () => {
      const changedPaths = [];
      for (const rel of paths) {
        if (await this.isSelfWriteNow(rel)) continue;
        try {
          const stat = await fsp.stat(safeJoin(this.root, rel));
          if (stat.isDirectory()) continue;
        } catch (_) {
          if (!this.findDocByPath(rel) && !isAssetRelPath(rel)) continue;
        }
        changedPaths.push(rel);
      }
      if (manifestChanged && (await this.isSelfWriteNow('.inkwell/project.json'))) manifestChanged = false;
      if (!changedPaths.length && !manifestChanged) return;
      const docs = [];
      for (const rel of changedPaths) {
        const doc = this.findDocByPath(rel);
        if (doc) {
          this.invalidate(doc.id);
          docs.push({
            docId: doc.id,
            path: doc.path,
            title: doc.title,
            exists: await this.fileExistsAt(rel),
          });
        }
      }
      let needsRescan = false;
      for (const rel of changedPaths) {
        if (needsRescan) break;
        const knownDoc = this.findDocByPath(rel);
        if (knownDoc) {
          // 已登记文档从原路径消失时补扫一次：如果是外部改名/移动，可按内容指纹
          // 把新路径接回原 docId；确实被删除时再由界面弹出外部删除提示。
          try {
            if (!fs.existsSync(safeJoin(this.root, rel))) needsRescan = true;
          } catch (_) {
            needsRescan = true;
          }
          continue;
        }
        if (isAssetRelPath(rel)) continue;
        try {
          const stat = await fsp.stat(safeJoin(this.root, rel));
          if (stat.isFile() && isTextFile(rel)) needsRescan = true;
          else if (stat.isDirectory() && !this.manifest.folders.includes(rel)) needsRescan = true;
        } catch (_) {
          
        }
      }
      if (!needsRescan) {
        for (const rel of changedPaths) {
          if (!isAssetRelPath(rel) || rel === 'assets' || rel.startsWith('assets/')) continue;
          const match = /^(.*\/assets)(?:\/|$)/.exec(rel);
          const base = match ? match[1] : '';
          if (base && !(this.manifest.folders || []).includes(base)) {
            needsRescan = true;
            break;
          }
        }
      }
      const assetChanged = changedPaths.some((rel) => isAssetRelPath(rel));
      if (assetChanged) this._nestedAssetMetaCache.clear();
      try {
        this._watchCallback({
          paths: changedPaths,
          docs,
          manifestChanged,
          assetChanged,
          needsRescan,
          at: nowIso(),
        });
      } catch (_) {
        
      }
    })();
  }

  async saveManifest() {
    throw new Error('not implemented');
  }

  invalidate(docId) {
    if (docId) this._cache.delete(docId);
    else this._cache.clear();
  }

  touchManifest() {
    this.manifest.updatedAt = nowIso();
    this._dirtyManifest = true;
  }

  volumeFolder(volume) {
    if (!volume) return '';
    if (volume.folder) return normalizeRel(volume.folder);
    if (volume.title && volume.title !== '未分卷') return normalizeRel(`正文/${volume.title}`);
    return '';
  }

  chapterListSorted() {
    return this.allDocs()
      .filter((doc) => doc.type === 'chapter')
      .sort((a, b) => (a.order || 0) - (b.order || 0) || compareTitles(a.title, b.title));
  }

  volumeChapterList(volumeId) {
    return this.chapterListSorted().filter((doc) => (doc.volumeId || null) === (volumeId || null));
  }

  positionForEmptyVolume(chapters, targetVolumeId) {
    const target = this.manifest.volumes.find((volume) => volume.id === targetVolumeId);
    const targetOrder = Number(target?.order) || 0;
    for (let i = 0; i < chapters.length; i += 1) {
      const volume = this.manifest.volumes.find((item) => item.id === chapters[i].volumeId);
      if ((Number(volume?.order) || 0) > targetOrder) return i;
    }
    return chapters.length;
  }

  
  insertChapterAt(doc, targetVolumeId, targetIndex = null) {
    const chapters = this.chapterListSorted().filter((item) => item.id !== doc.id);
    if (doc.volumeId !== targetVolumeId) doc.volumeId = targetVolumeId;
    const targetList = chapters.filter((item) => (item.volumeId || null) === (targetVolumeId || null));
    let position;
    const hasIndex = targetIndex !== null && targetIndex !== undefined && targetIndex !== '';
    if (hasIndex && Number.isFinite(Number(targetIndex))) {
      const index = Math.min(Math.max(0, Math.round(Number(targetIndex))), targetList.length);
      if (index < targetList.length) position = chapters.indexOf(targetList[index]);
      else if (targetList.length) position = chapters.indexOf(targetList[targetList.length - 1]) + 1;
      else position = this.positionForEmptyVolume(chapters, targetVolumeId);
    } else if (targetList.length) {
      position = chapters.indexOf(targetList[targetList.length - 1]) + 1;
    } else {
      position = this.positionForEmptyVolume(chapters, targetVolumeId);
    }
    chapters.splice(Math.max(0, position), 0, doc);
    chapters.forEach((item, index) => {
      item.order = index + 1;
    });
  }

  addFolder(folder) {
    const rel = normalizeRel(folder);
    if (!rel) return;
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i += 1) {
      const sub = parts.slice(0, i).join('/');
      if (!this.manifest.folders.includes(sub)) this.manifest.folders.push(sub);
    }
  }

  addFoldersForPath(filePath) {
    const dir = posixDirname(filePath);
    if (dir) this.addFolder(dir);
  }

  allDocs() {
    return Object.values(this.manifest.docs);
  }

  orderedChapters() {
    return this.allDocs()
      .filter((doc) => doc.type === 'chapter')
      .sort((a, b) => (a.order || 0) - (b.order || 0) || compareTitles(a.title, b.title));
  }

  orderedDocs() {
    return [...this.allDocs()].sort(sortDocs);
  }

  
  reorderStructure() {
    
    if (this.manifest.orderMode === 'manual') return;
    const volumeOrder = new Map();
    const volumes = [...this.manifest.volumes].sort((a, b) => compareTitles(a.title, b.title));
    volumes.forEach((volume, index) => {
      volume.order = index + 1;
      volumeOrder.set(volume.id, volume.order);
    });
    this.manifest.volumes = volumes;
    let counter = 1;
    const chapters = this.allDocs().filter((doc) => doc.type === 'chapter');
    const byVolume = new Map();
    for (const doc of chapters) {
      const key = doc.volumeId || '__orphan__';
      if (!byVolume.has(key)) byVolume.set(key, []);
      byVolume.get(key).push(doc);
    }
    const assign = (list) => {
      list.sort((a, b) => compareTitles(a.title || a.path, b.title || b.path));
      for (const doc of list) doc.order = counter++;
    };
    for (const volume of volumes) {
      const list = byVolume.get(volume.id);
      if (list) assign(list);
      byVolume.delete(volume.id);
    }
    for (const list of byVolume.values()) assign(list);
    this.manifest.orderMode = 'auto';
    this.touchManifest();
  }

  async setManualOrder(orderedDocIds) {
    if (!Array.isArray(orderedDocIds)) throw new Error('章节顺序格式错误');
    if (orderedDocIds.some((id) => typeof id !== 'string' || !id)) throw new Error('章节 ID 格式错误');
    const ids = [...new Set(orderedDocIds)];
    if (ids.length !== orderedDocIds.length) throw new Error('章节顺序里有重复 ID');
    const chapters = this.allDocs().filter((doc) => doc.type === 'chapter');
    if (ids.length !== chapters.length || chapters.some((doc) => !ids.includes(doc.id))) {
      throw new Error('章节顺序不完整，请刷新后重试');
    }
    ids.forEach((id, index) => {
      const doc = this.manifest.docs[id];
      if (doc) doc.order = index + 1;
    });
    
    this.manifest.orderMode = 'manual';
    this.touchManifest();
    await this.saveManifest();
    return this.getPublicState();
  }

  getDoc(docId) {
    return this.manifest.docs[docId] || null;
  }

  findDocByPath(docPath) {
    const rel = normalizeRel(docPath);
    return this.allDocs().find((doc) => doc.path === rel) || null;
  }

  getResearchDoc(volumeId) {
    const volume = this.manifest.volumes.find((v) => v.id === volumeId);
    if (volume && volume.researchDocId && this.manifest.docs[volume.researchDocId]) {
      return this.manifest.docs[volume.researchDocId];
    }
    if (this.manifest.defaultResearchDocId && this.manifest.docs[this.manifest.defaultResearchDocId]) {
      return this.manifest.docs[this.manifest.defaultResearchDocId];
    }
    const first = this.manifest.researchDocs.map((id) => this.manifest.docs[id]).find(Boolean);
    return first || null;
  }

  volumeForPath(docPath) {
    const parts = normalizeRel(docPath).split('/');
    if (parts.length >= 3 && parts[0] === '正文') return parts[1];
    if (parts.length >= 2 && !['资料', '便签'].includes(parts[0])) return parts[0];
    return '未分卷';
  }

  ensureVolumeForPath(docPath) {
    const title = this.volumeForPath(docPath);
    const dir = posixDirname(normalizeRel(docPath));
    let volume =
      this.manifest.volumes.find((v) => v.title === title) ||
      this.manifest.volumes.find((v) => this.volumeFolder(v) === dir && dir !== '') ||
      null;
    if (!volume) {
      volume = {
        id: uid('vol'),
        title,
        order: this.manifest.volumes.length + 1,
        folder: title === '未分卷' ? posixDirname(normalizeRel(docPath)) : normalizeRel(`正文/${title}`),
        researchDocId: null,
      };
      this.manifest.volumes.push(volume);
      this.touchManifest();
    }
    if (!volume.folder) {
      volume.folder =
        title === '未分卷'
          ? posixDirname(normalizeRel(docPath))
          : normalizeRel(`正文/${title}`);
    }
    return volume;
  }

  getTree(docs = null) {
    const docsList = docs || this.allDocs();
    const rootNode = { type: 'folder', name: this.manifest.title, path: '', children: [] };
    const folderMap = new Map([['', rootNode]]);
    const volumeByTitle = new Map(this.manifest.volumes.map((v) => [v.title, v]));
    const ensureFolder = (folderPath) => {
      const rel = normalizeRel(folderPath);
      if (!rel) return rootNode;
      if (folderMap.has(rel)) return folderMap.get(rel);
      const parent = ensureFolder(posixDirname(rel));
      const node = {
        type: 'folder',
        name: posixBasename(rel),
        path: rel,
        children: [],
      };
      parent.children.push(node);
      folderMap.set(rel, node);
      return node;
    };
    if (docs) {
      for (const doc of docsList) {
        let dir = posixDirname(doc.path);
        while (dir) {
          ensureFolder(dir);
          dir = posixDirname(dir);
        }
      }
    } else {
      for (const folder of this.manifest.folders) ensureFolder(folder);
    }
    for (const doc of docsList) {
      const parent = ensureFolder(posixDirname(doc.path));
      parent.children.push({
        type: 'file',
        name: posixBasename(doc.path),
        path: doc.path,
        docId: doc.id,
        docType: doc.type,
        title: doc.title,
        order: doc.order || 0,
        ext: posixExtname(doc.path),
      });
    }
    const folderRank = (node) => {
      if (node.path === '正文') return -1000;
      if (node.path.startsWith('正文/')) {
        const volume = volumeByTitle.get(node.path.slice(3));
        return volume ? volume.order || 0 : 5000;
      }
      if (node.path === '资料') return 500;
      if (node.path === '便签') return 600;
      return 100;
    };
    const sortNode = (node) => {
      node.children.sort((a, b) => {
        if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
        if (a.type === 'folder') {
          const ra = folderRank(a);
          const rb = folderRank(b);
          if (ra !== rb) return ra - rb;
          return compareTitles(a.name, b.name);
        }
        if (a.order || b.order) return (a.order || 0) - (b.order || 0);
        return compareTitles(a.name, b.name);
      });
      for (const child of node.children) if (child.type === 'folder') sortNode(child);
    };
    sortNode(rootNode);
    return rootNode.children;
  }

  getPublicState(options = {}) {
    const onlySet =
      Array.isArray(options.onlyPaths) && options.onlyPaths.length
        ? new Set(options.onlyPaths.map((item) => normalizeRel(item)))
        : null;
    const docsList = onlySet
      ? this.allDocs().filter((doc) => onlySet.has(doc.path))
      : this.allDocs();
    const keepIds = onlySet ? new Set(docsList.map((doc) => doc.id)) : null;
    const researchIds = onlySet
      ? this.manifest.researchDocs.filter((id) => keepIds.has(id))
      : this.manifest.researchDocs;
    const researchDocs = researchIds
      .map((id) => this.manifest.docs[id])
      .filter(Boolean)
      .sort((a, b) => naturalCompare(a.path, b.path))
      .map((doc) => ({
        docId: doc.id,
        title: doc.title,
        path: doc.path,
        default: doc.id === this.manifest.defaultResearchDocId,
      }));
    const docs = {};
    for (const doc of docsList) {
      docs[doc.id] = {
        id: doc.id,
        path: doc.path,
        title: doc.title,
        type: doc.type,
        volumeId: doc.volumeId || null,
        order: doc.order || 0,
        wordCount: doc.wordCount || 0,
        updatedAt: doc.updatedAt || doc.createdAt,
        indexed: doc.indexed !== false,
      };
    }
    const volumeIds = onlySet
      ? new Set(docsList.map((doc) => doc.volumeId).filter(Boolean))
      : null;
    const volumes = [...this.manifest.volumes]
      .filter((volume) => !volumeIds || volumeIds.has(volume.id))
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    const notes = onlySet
      ? this.manifest.notes.filter(
          (note) => keepIds.has(note.docId) || (note.sourceDocId && keepIds.has(note.sourceDocId))
        )
      : this.manifest.notes;
    const library = onlySet
      ? { entities: [], mentions: [] }
      : this.getLibrary();
    const defaultResearchDocId =
      onlySet && !keepIds.has(this.manifest.defaultResearchDocId)
        ? null
        : this.manifest.defaultResearchDocId;
    return {
      type: this.type,
      root: this.root,
      name: this.manifest.title,
      title: this.manifest.title,
      author: this.manifest.author || '',
      tree: this.getTree(onlySet ? docsList : null),
      docs,
      volumes,
      researchDocs,
      defaultResearchDocId,
      notes,
      library,
      orderMode: this.manifest.orderMode,
      lastBackupAt: this.manifest.lastBackupAt,
      fileOnly: this.manifest.fileOnly === true,
      readOnly: this.readOnly === true,
      assets: (this.manifest.assets || []).map((asset) => ({
        id: asset.id,
        docId: asset.docId || null,
        path: asset.path,
        name: asset.name || '',
        mime: asset.mime || '',
        size: asset.size || 0,
        width: asset.width || 0,
        height: asset.height || 0,
        createdAt: asset.createdAt,
      })),
      locked: false,
      ...(options.quick ? { quick: true } : {}),
    };
  }

  resolveEntityScope(entity) {
    const scope = normalizeTermScope(entity?.scope) || 'workspace';
    if (scope === 'document') {
      const doc =
        entity.scopeOwnerId && Object.prototype.hasOwnProperty.call(this.manifest.docs, entity.scopeOwnerId)
          ? this.manifest.docs[entity.scopeOwnerId]
          : null;
      return {
        scope,
        scopeOwnerId: doc ? doc.id : entity.scopeOwnerId || null,
        scopeName: doc ? doc.title || '' : '',
      };
    }
    if (scope === 'volume') {
      const volume = this.manifest.volumes.find((item) => item.id === entity.scopeOwnerId);
      return {
        scope,
        scopeOwnerId: volume ? volume.id : entity.scopeOwnerId || null,
        scopeName: volume ? volume.title || '' : '',
      };
    }
    return { scope: 'workspace', scopeOwnerId: null, scopeName: this.manifest.title || '' };
  }

  getLibrary() {
    const mentions = this.manifest.library.mentions;
    const byEntity = new Map();
    for (const mention of mentions) {
      const list = byEntity.get(mention.entityId) || [];
      list.push(mention);
      byEntity.set(mention.entityId, list);
    }
    const entities = this.manifest.library.entities.map((entity) => {
      const list = byEntity.get(entity.id) || [];
      const docTitles = [...new Set(list.map((m) => this.manifest.docs[m.docId]?.title).filter(Boolean))];
      const researchTitles = [
        ...new Set(list.map((m) => this.manifest.docs[m.researchDocId]?.title).filter(Boolean)),
      ];
      const scopeInfo = this.resolveEntityScope(entity);
      return {
        ...entity,
        scope: scopeInfo.scope,
        scopeOwnerId: scopeInfo.scopeOwnerId,
        scopeName: scopeInfo.scopeName,
        mentionCount: list.length,
        sourceTitles: docTitles.slice(0, 8),
        researchTitles: researchTitles.slice(0, 8),
        lastAt: list.reduce((acc, m) => (m.createdAt > acc ? m.createdAt : acc), ''),
      };
    });
    return { entities, mentions };
  }

  async createEntity({
    canonical,
    type = '术语',
    aliases = [],
    description = '',
    tags = [],
    scope = 'workspace',
    scopeOwnerId = null,
  } = {}) {
    const name = String(canonical || '').trim();
    if (!name) throw new Error('词条名称不能为空');
    const lower = name.toLocaleLowerCase();
    const conflict = this.manifest.library.entities.find(
      (e) =>
        e.status !== 'merged' &&
        (e.canonical.toLocaleLowerCase() === lower ||
          (e.aliases || []).some((a) => String(a).toLocaleLowerCase() === lower))
    );
    if (conflict) throw new Error('这个名称或别名已经存在');
    const scopeInfo =
      scope === undefined || scope === null || scope === 'workspace'
        ? { scope: 'workspace', scopeOwnerId: null }
        : scope === 'document'
          ? scopeOwnerId && Object.prototype.hasOwnProperty.call(this.manifest.docs, scopeOwnerId)
            ? { scope: 'document', scopeOwnerId }
            : null
          : scope === 'volume'
            ? this.manifest.volumes.some((item) => item.id === scopeOwnerId)
              ? { scope: 'volume', scopeOwnerId }
              : null
            : null;
    if (!scopeInfo) {
      if (scope === 'document' || scope === 'volume') throw new Error(scope === 'document' ? '文档不存在' : '分卷不存在');
      throw new Error('归属范围无效');
    }
    const entity = {
      id: uid('ent'),
      canonical: name.slice(0, 200),
      type: String(type || '术语').slice(0, 30),
      aliases: (Array.isArray(aliases) ? aliases : String(aliases).split(/[,，\n]+/))
        .map((a) => String(a).trim())
        .filter((a) => a && a !== name)
        .slice(0, 30),
      description: String(description || '').slice(0, 5000),
      tags: (Array.isArray(tags) ? tags : String(tags).split(/[,，\s]+/))
        .map((t) => String(t).trim())
        .filter(Boolean)
        .slice(0, 30),
      status: 'active',
      redirectId: null,
      scope: scopeInfo.scope,
      scopeOwnerId: scopeInfo.scopeOwnerId,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.manifest.library.entities.push(entity);
    await this.saveManifest();
    return { entity, state: this.getPublicState() };
  }

  async ensureResearchDoc() {
    const existing = this.manifest.researchDocs.map((id) => this.manifest.docs[id]).find(Boolean);
    if (existing) {
      if (!this.manifest.defaultResearchDocId) {
        this.manifest.defaultResearchDocId = existing.id;
        await this.saveManifest();
      }
      return existing;
    }
    const title = `${this.manifest.title} · 设定集`;
    const { doc } = await this.createDoc({
      parent: '资料',
      name: `${safeFileStem(title)}.md`,
      type: 'research',
      content: `# ${title}\n\n> 人物、地点、术语、常用词句与灵感回链。\n`,
    });
    this.manifest.researchDocs = [...new Set([...this.manifest.researchDocs, doc.id])];
    this.manifest.defaultResearchDocId = doc.id;
    await this.saveManifest();
    return doc;
  }

  async uniqueDocPath(basePath) {
    const ext = posixExtname(basePath);
    const stem = ext ? basePath.slice(0, -ext.length) : basePath;
    let candidate = basePath;
    let n = 2;
    while ((await this.pathExists(candidate)) || (await this.fileExistsAt(candidate))) {
      candidate = `${stem} (${n})${ext || '.md'}`;
      n += 1;
    }
    return normalizeRel(candidate);
  }

  async pathExists(docPath) {
    return this.allDocs().some((doc) => doc.path === normalizeRel(docPath));
  }

  async fileExistsAt() {
    return false;
  }

  async createDoc({ parent = '', name, type = 'chapter', content }) {
    const parentRel = normalizeRel(parent);
    let safeName = sanitizeEntryName(name, { isFile: true });
    if (!/\.(md|markdown|txt)$/i.test(safeName)) safeName += '.md';
    const basePath = posixJoin(parentRel, safeName);
    const docPath = await this.uniqueDocPath(basePath);
    const title = deriveTitle(content || '', posixBasename(docPath));
    const volume = type === 'chapter' ? this.ensureVolumeForPath(docPath) : null;
    const doc = {
      id: uid('doc'),
      path: docPath,
      title,
      type,
      volumeId: volume ? volume.id : null,
      order: this.allDocs().length + 1,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      wordCount: countWords(content || ''),
              indexed: true,
              lastAutoVersionAt: 0,
    };
    const initial =
      content === undefined || content === null
        ? /\.txt$/i.test(safeName)
          ? ''
          : `# ${stripExt(safeName)}\n\n`
        : content;
    await this.writeDocFile(doc, initial, { encoding: 'utf8', eol: '\n', bom: false });
    this.manifest.docs[doc.id] = doc;
    if (type === 'chapter' && this.manifest.orderMode === 'manual' && volume) {
      
      this.insertChapterAt(doc, volume.id, null);
    }
    if (type === 'research' && !this.manifest.researchDocs.includes(doc.id)) {
      this.manifest.researchDocs.push(doc.id);
    }
    if (type === 'research' && !this.manifest.defaultResearchDocId) {
      this.manifest.defaultResearchDocId = doc.id;
    }
    this.addFoldersForPath(docPath);
    this.reorderStructure();
    this.touchManifest();
    await this.saveManifest();
    this._cache.set(doc.id, { content: initial, encoding: 'utf8', eol: '\n', bom: false });
    return { doc, content: initial };
  }

  
  async importExternalDocs({
    paths,
    targetType = 'chapter',
    volumeId = null,
    addH1 = true,
    onProgress = null,
    limits = null,
  } = {}) {
    this.ensureWritable();
    if (this.type === 'vault' && (!this.keyHandle || !this.manifest)) {
      const err = new Error('保险箱已锁定');
      err.code = 'vault-locked';
      throw err;
    }
    if (targetType !== 'chapter' && targetType !== 'research') {
      const err = new Error('导入目标类型无效');
      err.code = 'invalid-target';
      throw err;
    }
    let parent = '资料';
    if (targetType === 'chapter') {
      if (typeof volumeId !== 'string' || !volumeId) {
        const err = new Error('请选择目标分卷');
        err.code = 'volume-required';
        throw err;
      }
      const volume = this.manifest.volumes.find((item) => item.id === volumeId);
      if (!volume) {
        const err = new Error('目标分卷不存在，请刷新后重试');
        err.code = 'volume-not-found';
        throw err;
      }
      parent = this.volumeFolder(volume);
      if (!parent && volume.title && volume.title !== '未分卷') {
        parent = normalizeRel(`正文/${volume.title}`);
      }
    }
    const opts = limits && typeof limits === 'object' ? limits : {};
    const maxFileBytes =
      Number.isFinite(opts.maxFileBytes) && opts.maxFileBytes > 0 ? opts.maxFileBytes : importer.MAX_FILE_BYTES;
    const maxChars =
      Number.isFinite(opts.maxChars) && opts.maxChars > 0 ? opts.maxChars : importer.MAX_CONTENT_CHARS;
    const keepTextBudget =
      Number.isFinite(opts.keepTextBudget) && opts.keepTextBudget >= 0 ? opts.keepTextBudget : 32 * 1024 * 1024;

    
    const batch = await importer.validateImportBatch(paths, {
      vaultRoot: this.root,
      maxFileBytes,
      maxChars,
      keepTextBudget,
    });

    
    const planFiles = [];
    for (const item of batch.items) {
      let text = batch.textCache.get(item.sourcePath);
      if (typeof text !== 'string') {
        const info = await importer.inspectTextFile(item.sourcePath, { vaultRoot: this.root, maxFileBytes, maxChars });
        if (!info.ok) {
          throw new importer.ImportError(`文件未通过校验：${item.sourceName}：${info.error}`, {
            code: 'import-invalid',
            details: [`${item.sourceName}：${info.error}`],
          });
        }
        text = info.text;
      }
      planFiles.push({
        key: item.sourcePath,
        name: item.sourceName,
        stem: item.stem,
        text: annotations.normalizeEol(text),
      });
    }
    const annotationPlan = annotations.planImportPairs(planFiles);
    if (annotationPlan.unmatched.length) {
      const details = annotationPlan.unmatched.map((entry) => `${entry.name}：${entry.reason}`);
      const onlyDamaged = annotationPlan.unmatched.every(
        (entry) => entry.parsed && (entry.parsed.damaged || entry.parsed.overLimit || !entry.parsed.count)
      );
      if (onlyDamaged) {
        throw new importer.ImportError(`批注文件为空或损坏，已取消导入：${details.join('；')}`, {
          code: 'annotation-invalid',
          details,
        });
      }
      throw new importer.ImportError(
        `批注文件未找到可配对的正文：${details.join('；')}。请把正文和对应的 .批注.md 文件一起选择后再导入。`,
        { code: 'annotation-unpaired', details }
      );
    }
    
    const pairIdOwners = new Map();
    const pairConflicts = [];
    for (const pair of annotationPlan.pairs) {
      const owners = pairIdOwners.get(pair.bodyKey) || new Map();
      for (const entry of pair.annotation.entries) {
        const key = entry.data.id;
        const fingerprint = JSON.stringify(entry.data);
        const prev = owners.get(key);
        if (prev && prev.fingerprint !== fingerprint) {
          pairConflicts.push(`${pair.annotationName || pair.key} 与 ${prev.name} 的批注 ${key} 内容冲突`);
        } else if (!prev) {
          owners.set(key, { name: pair.annotationName || pair.key, fingerprint });
        }
      }
      pairIdOwners.set(pair.bodyKey, owners);
    }
    if (pairConflicts.length) {
      throw new importer.ImportError(`同一正文配对了多个批注文件且内容冲突：${pairConflicts.join('；')}`, {
        code: 'annotation-conflict',
        details: pairConflicts,
      });
    }
    const knownDocs = this.allDocs().map((doc) => ({
      id: doc.id,
      title: doc.title,
      path: doc.path,
      type: doc.type,
    }));
    const mergedBySource = new Map();
    for (const pair of annotationPlan.pairs) {
      const bodyFile = planFiles.find((file) => file.key === pair.bodyKey);
      if (!bodyFile) continue;
      const baseText = mergedBySource.has(pair.bodyKey)
        ? mergedBySource.get(pair.bodyKey).content
        : bodyFile.text;
      const merged = annotations.mergeAnnotationsIntoBody(baseText, pair.annotation, { docs: knownDocs });
      const prev = mergedBySource.get(pair.bodyKey);
      mergedBySource.set(pair.bodyKey, {
        content: merged.content,
        added: (prev?.added || 0) + merged.added,
        updated: (prev?.updated || 0) + merged.updated,
        unresolved: (prev?.unresolved || 0) + merged.unresolved,
      });
    }
    const skippedKeys = annotationPlan.skipKeys;

    const snapshot = JSON.parse(JSON.stringify(this.manifest));
    
    
    let manifestRawBefore = null;
    if (this.type === 'vault') {
      try {
        manifestRawBefore = await fsp.readFile(path.join(this.root, '.inkwell', 'manifest.enc'), 'utf8');
      } catch (_) {
        manifestRawBefore = null;
      }
    }
    const candidatePatterns = batch.items.map((item) => {
      const stem = item.fileName.slice(0, -item.ext.length);
      return new RegExp(
        `^${escapeRegExp(stem)}( \\(\\d+\\))?${escapeRegExp(item.ext)}$`,
        process.platform === 'win32' ? 'i' : ''
      );
    });
    let targetDirBefore = null;
    let vaultDocsBefore = null;
    if (this.type === 'vault') {
      try {
        vaultDocsBefore = new Set(await fsp.readdir(path.join(this.root, '.inkwell', 'docs')));
      } catch (_) {
        vaultDocsBefore = new Set();
      }
    } else {
      try {
        targetDirBefore = new Set(await fsp.readdir(safeJoin(this.root, parent || '')));
      } catch (_) {
        targetDirBefore = new Set();
      }
    }
    const createdDocs = [];
    const created = [];
    const addHeading = addH1 !== false;
    const effectiveItems = batch.items.filter((item) => !skippedKeys.has(item.sourcePath));
    try {
      for (let i = 0; i < effectiveItems.length; i += 1) {
        const item = effectiveItems[i];
        if (typeof onProgress === 'function') {
          try {
            onProgress({ phase: 'writing', done: i, total: effectiveItems.length });
          } catch (_) {
            
          }
        }
        const merged = mergedBySource.get(item.sourcePath);
        const prepared = await importer.buildImportDocument(item, {
          addH1: addHeading,
          cachedText: merged ? merged.content : batch.textCache.get(item.sourcePath),
          maxFileBytes,
          maxChars,
        });
        const result = await this.createDoc({
          parent,
          name: prepared.fileName,
          type: targetType,
          content: prepared.content,
        });
        createdDocs.push(result.doc);
        const report = {
          docId: result.doc.id,
          title: result.doc.title,
          path: result.doc.path,
          sourceName: prepared.sourceName,
          size: prepared.size,
          chars: prepared.chars,
        };
        if (merged) {
          report.annotationsMerged = merged.added;
          report.annotationsUpdated = merged.updated;
          report.annotationsUnresolved = merged.unresolved;
        }
        created.push(report);
      }
      
      
      if (mergedBySource.size && createdDocs.length) {
        const remapDocs = knownDocs.concat(
          createdDocs.map((doc) => ({ id: doc.id, title: doc.title, path: doc.path, type: doc.type }))
        );
        let remappedAny = false;
        for (const doc of createdDocs) {
          let content;
          try {
            content = await this.readDocContent(doc.id);
          } catch (_) {
            continue;
          }
          if (!content || content.indexOf('ink:anno') < 0) continue;
          const remapped = annotations.remapAnnotationRefsInContent(content, remapDocs);
          if (!remapped.changed) continue;
          const encoding = 'utf8';
          const eol = '\n';
          const bom = false;
          const prepared = await this.writeDocFile(doc, remapped.content, { encoding, eol, bom });
          doc.wordCount = countWords(remapped.content);
          doc.updatedAt = nowIso();
          this._cache.set(doc.id, {
            content: remapped.content,
            encoding,
            eol,
            bom,
            styles: Array.isArray(prepared?.payload?.styles) ? prepared.payload.styles : [],
          });
          const report = created.find((item) => item.docId === doc.id);
          if (report) report.annotationsRefsRemapped = remapped.updated;
          remappedAny = true;
        }
        if (remappedAny) {
          this.touchManifest();
          await this.saveManifest();
        }
      }
      if (typeof onProgress === 'function') {
        try {
          onProgress({ phase: 'saving', done: effectiveItems.length, total: effectiveItems.length });
        } catch (_) {
          
        }
      }
    } catch (err) {
      await this._rollbackImport({
        snapshot,
        createdDocs,
        vaultDocsBefore,
        targetDirBefore,
        parent,
        candidatePatterns,
        manifestRawBefore,
      });
      if (err instanceof importer.ImportError) throw err;
      const failure = new Error(`导入失败，已回滚，未写入任何文档：${err && err.message ? err.message : '未知错误'}`);
      failure.code = err && err.code === 'read-only' ? 'read-only' : 'import-write-failed';
      throw failure;
    }
    return { created, state: this.getPublicState() };
  }

  async _rollbackImport({ snapshot, createdDocs, vaultDocsBefore, targetDirBefore, parent, candidatePatterns, manifestRawBefore = null }) {
    try {
      for (const doc of [...createdDocs].reverse()) {
        try {
          await this.removeDocOriginal(doc);
        } catch (_) {
          
        }
        this._cache.delete(doc.id);
      }
      if (this.type === 'vault') {
        
        const dir = path.join(this.root, '.inkwell', 'docs');
        try {
          for (const name of await fsp.readdir(dir)) {
            if (!name.endsWith('.enc')) continue;
            if (vaultDocsBefore && vaultDocsBefore.has(name)) continue;
            try {
              await fsp.unlink(path.join(dir, name));
            } catch (_) {
              
            }
          }
        } catch (_) {
          
        }
      } else {
        
        try {
          const dirAbs = safeJoin(this.root, parent || '');
          const names = await fsp.readdir(dirAbs);
          for (const name of names) {
            if (targetDirBefore && targetDirBefore.has(name)) continue;
            if (!candidatePatterns.some((re) => re.test(name))) continue;
            try {
              const st = await fsp.stat(path.join(dirAbs, name));
              if (st.isFile()) await fsp.unlink(path.join(dirAbs, name));
            } catch (_) {
              
            }
          }
        } catch (_) {
          
        }
        const dirs = new Set(createdDocs.map((doc) => posixDirname(doc.path)).filter(Boolean));
        for (const rel of dirs) {
          if (snapshot.folders.includes(rel)) continue;
          try {
            await fsp.rmdir(safeJoin(this.root, rel));
          } catch (_) {
            
          }
        }
      }
    } finally {
      this._cache.clear();
      this.manifest = snapshot;
      this.name = this.manifest.title;
      this._dirtyManifest = false;
      try {
        await this.saveManifest();
      } catch (_) {
        
        if (this.type === 'vault' && typeof manifestRawBefore === 'string') {
          try {
            await atomicWriteFile(path.join(this.root, '.inkwell', 'manifest.enc'), manifestRawBefore);
          } catch (_) {
            
          }
        }
      }
    }
  }

  async createFolder(parent = '', name) {
    const parentRel = normalizeRel(parent);
    const safeName = sanitizeEntryName(name, { isFile: false });
    const folderPath = normalizeRel(posixJoin(parentRel, safeName));
    if (this.manifest.folders.includes(folderPath)) throw new Error('同名文件夹已存在');
    await this.createFolderPhysical(folderPath);
    this.addFolder(folderPath);
    this.touchManifest();
    await this.saveManifest();
    return { path: folderPath };
  }

  async createVolume({ name, createResearch = false }) {
    const safeName = sanitizeEntryName(name, { isFile: false });
    const folder = `正文/${safeName}`;
    await this.createFolderPhysical(folder);
    this.addFolder(folder);
    let volume = this.manifest.volumes.find((v) => v.title === safeName);
    if (!volume) {
      volume = {
        id: uid('vol'),
        title: safeName,
        order: this.manifest.volumes.length + 1,
        folder,
        researchDocId: null,
      };
      this.manifest.volumes.push(volume);
    }
    if (!volume.folder) volume.folder = folder;
    let researchDoc = null;
    if (createResearch) {
      const title = `${safeName} · 资料`;
      const result = await this.createDoc({
        parent: '资料',
        name: `${safeFileStem(title)}.md`,
        type: 'research',
        content: `# ${title}\n\n> 本卷人物、地点与术语。\n`,
      });
      researchDoc = result.doc;
      volume.researchDocId = researchDoc.id;
      this.manifest.researchDocs = [...new Set([...this.manifest.researchDocs, researchDoc.id])];
      if (!this.manifest.defaultResearchDocId) this.manifest.defaultResearchDocId = researchDoc.id;
    }
    this.reorderStructure();
    this.touchManifest();
    await this.saveManifest();
    return { volume, researchDoc };
  }

  async createResearchDoc(title) {
    const safeTitle = String(title || '新资料文档').trim().slice(0, 80) || '新资料文档';
    const { doc } = await this.createDoc({
      parent: '资料',
      name: `${safeFileStem(safeTitle)}.md`,
      type: 'research',
      content: `# ${safeTitle}\n\n> 人物、地点、术语与常用词句。\n`,
    });
    this.manifest.researchDocs = [...new Set([...this.manifest.researchDocs, doc.id])];
    if (!this.manifest.defaultResearchDocId) this.manifest.defaultResearchDocId = doc.id;
    await this.saveManifest();
    return doc;
  }

  async setDefaultResearch(docId) {
    if (!this.manifest.researchDocs.includes(docId)) throw new Error('资料文档不存在');
    this.manifest.defaultResearchDocId = docId;
    await this.saveManifest();
    return this.getPublicState();
  }

  async setVolumeResearch(volumeId, docId) {
    const volume = this.manifest.volumes.find((v) => v.id === volumeId);
    if (!volume) throw new Error('分卷不存在');
    if (docId && !this.manifest.researchDocs.includes(docId)) throw new Error('资料文档不存在');
    volume.researchDocId = docId || null;
    await this.saveManifest();
    return this.getPublicState();
  }

  async readDoc(docId) {
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('文档不存在');
    const cached = this._cache.get(docId);
    if (cached) return { ...cached, hash: hashText(cached.content), doc: this.publicDoc(doc) };
    const data = await this.readDocFile(doc);
    const payload = {
      content: data.content,
      encoding: data.encoding || 'utf8',
      eol: data.eol || '\n',
      bom: data.bom === true,
      styles: Array.isArray(data.styles) ? data.styles : [],
    };
    this._cache.set(docId, payload);
    return {
      ...payload,
      hash: hashText(data.content),
      doc: this.publicDoc(doc),
      sidecarWarnings: Array.isArray(data.sidecarWarnings) ? data.sidecarWarnings : [],
    };
  }

  publicDoc(doc) {
    return {
      id: doc.id,
      path: doc.path,
      title: doc.title,
      type: doc.type,
      volumeId: doc.volumeId || null,
      wordCount: doc.wordCount || 0,
      updatedAt: doc.updatedAt,
      indexed: doc.indexed !== false,
    };
  }

  async touchDocMeta(docId, content, meta = {}) {
    const doc = this.manifest.docs[docId];
    if (!doc) return null;
    const title = deriveTitle(content, posixBasename(doc.path));
    if (title) doc.title = title;
    doc.wordCount = countWords(content);
    doc.updatedAt = nowIso();
    doc.indexed = true;
    if (meta.encoding) doc.encoding = meta.encoding;
    if (meta.eol) doc.eol = meta.eol;
    if (meta.bom !== undefined) doc.bom = meta.bom === true;
    if (doc.type === 'research' || doc.type === 'note') {
      const note = this.manifest.notes.find((item) => item.docId === doc.id);
      if (note && title) note.title = title;
    }
    this.touchManifest();
    await this.saveManifest();
    return this.publicDoc(doc);
  }

  async writeDoc({
    docId,
    content,
    encoding = 'utf8',
    eol = '\n',
    bom = false,
    baseHash = null,
    force = false,
    styles = null,
    recreatePath = '',
    recreateTitle = '',
    recreateType = 'chapter',
  }) {
    this.ensureWritable();
    let doc = this.manifest.docs[docId];
    if (!doc && recreatePath) {
      const rel = normalizeRel(recreatePath);
      if (!rel || !rel.split('/').length) throw new Error('文档不存在');
      const type = ['chapter', 'research', 'note'].includes(recreateType) ? recreateType : 'chapter';
      doc = {
        id: docId,
        path: rel,
        title: String(recreateTitle || '').trim() || deriveTitle(content || '', posixBasename(rel)),
        type,
        volumeId: null,
        order: Object.keys(this.manifest.docs).length + 1,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        wordCount: 0,
        indexed: true,
        lastAutoVersionAt: 0,
      };
      if (type === 'chapter') doc.volumeId = this.ensureVolumeForPath(rel).id;
      this.manifest.docs[docId] = doc;
      if (type === 'research' && !this.manifest.researchDocs.includes(docId)) {
        this.manifest.researchDocs.push(docId);
        if (!this.manifest.defaultResearchDocId) this.manifest.defaultResearchDocId = docId;
      }
      this.addFoldersForPath(rel);
      this.reorderStructure();
    }
    if (!doc) throw new Error('文档不存在');
    if (typeof content !== 'string') throw new Error('内容格式错误');
    if (this.type === 'normal') {
      let disk = null;
      try {
        disk = await this.readDocFile(doc);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      const diskHash = disk ? hashText(disk.content) : null;
      const contentHash = hashText(content);
      const ownWrite =
        disk && diskHash !== null && this.isOwnWriteHash(doc.path, disk.rawHash || null, diskHash);
      if (
        baseHash &&
        !force &&
        diskHash !== null &&
        diskHash !== baseHash &&
        diskHash !== contentHash &&
        !ownWrite
      ) {
        const err = new Error('磁盘上的文件已被外部修改，保存已暂停');
        err.code = 'external-conflict';
        err.diskContent = disk.content;
        err.diskHash = diskHash;
        throw err;
      }
    }
    const prepared = await this.writeDocFile(doc, content, { encoding, eol, bom, styles });
    const savedStyles = Array.isArray(prepared?.payload?.styles) ? prepared.payload.styles : [];
    doc.encoding = encoding;
    doc.eol = eol;
    doc.bom = bom;
    doc.wordCount = countWords(content);
    doc.updatedAt = nowIso();
    const nextTitle = deriveTitle(content, posixBasename(doc.path));
    if (nextTitle && nextTitle !== doc.title) {
      doc.title = nextTitle;
      if (doc.type === 'research' || doc.type === 'note') {
        const note = this.manifest.notes.find((n) => n.docId === doc.id);
        if (note) note.title = nextTitle;
      }
    }
    this._cache.set(docId, { content, encoding, eol, bom, styles: savedStyles });
    await this.maybeAutoVersion(doc, content);
    this.touchManifest();
    await this.saveManifest();
    return { doc: this.publicDoc(doc), content, hash: hashText(content) };
  }

  async saveStyledCopy(docId, payload = {}) {
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('文档不存在');
    const content = String(payload.content === undefined || payload.content === null ? '' : payload.content);
    const styles = Array.isArray(payload.styles) ? payload.styles : [];
    const layer = require('../shared/style-layer');
    const dir = path.join(this.root, ...path.posix.dirname(doc.path).split('/').filter(Boolean));
    const stem = path.basename(doc.path, path.extname(doc.path));
    const isTxt = /\.txt$/i.test(doc.path);
    const cleanPath = this.uniqueCopyPath(path.join(dir, `${stem}.txt`), doc.path);
    const styledPath = path.join(dir, `${stem}-styled.md`);
    const clean = isTxt ? content : layer.markdownToPlainText(content);
    const styled = layer.renderStyledMarkdown(content, styles);
    const written = [];
    const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
    const rootRel = (abs) => normalizeRel(path.relative(this.root, abs));
    if (path.resolve(cleanPath) !== path.resolve(this.absoluteDocPath(doc.path))) {
      const cleanBuffer = Buffer.from(clean, 'utf8');
      await this.writeSelfTracked(rootRel(cleanPath), sha(cleanBuffer), () =>
        atomicWriteFile(cleanPath, cleanBuffer), hashText(clean)
      );
      written.push(cleanPath);
    }
    const styledBuffer = Buffer.from(styled, 'utf8');
    await this.writeSelfTracked(rootRel(styledPath), sha(styledBuffer), () =>
      atomicWriteFile(styledPath, styledBuffer), hashText(styled)
    );
    written.push(styledPath);
    return { cleanPath, styledPath, written };
  }

  absoluteDocPath(relPath) {
    return path.join(this.root, ...String(relPath).split('/'));
  }

  uniqueCopyPath(target, excludePath) {
    if (!fs.existsSync(target)) return target;
    if (excludePath && path.resolve(target) === path.resolve(excludePath)) return target;
    const ext = path.extname(target);
    const base = path.basename(target, ext);
    let n = 2;
    let candidate = target;
    while (fs.existsSync(candidate)) {
      candidate = path.join(path.dirname(target), `${base} (${n})${ext}`);
      n += 1;
    }
    return candidate;
  }

  async maybeAutoVersion(doc, content) {
    if (!doc || doc.type !== 'chapter' || !content.trim()) return;
    const last = Number(doc.lastAutoVersionAt) || 0;
    if (Date.now() - last < 10 * 60 * 1000) return;
    doc.lastAutoVersionAt = Date.now();
    await this.createVersion(doc.id, {
      label: `自动检查点 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      note: '每 10 分钟自动保存的检查点',
      kind: 'auto',
      contentOverride: content,
    });
  }

  async renameEntry({ docId, folderPath, newName }) {
    if (docId) {
      const doc = this.manifest.docs[docId];
      if (!doc) throw new Error('文档不存在');
      let safeName = sanitizeEntryName(newName, { isFile: true });
      if (!posixExtname(safeName)) {
        safeName += posixExtname(doc.path) || '.md';
      }
      const newPath = normalizeRel(posixJoin(posixDirname(doc.path), safeName));
      if (newPath === doc.path) return this.getPublicState();
      if (await this.pathExists(newPath)) throw new Error('同名文件已存在');
      await this.renameDocFile(doc, newPath);
      doc.path = newPath;
      const newTitle = safeName.replace(/\.[^.]+$/, '');
      let content = await this.readDocContent(docId);
      if (/^#\s+\S/m.test(content)) {
        const nextContent = renameTitleHeading(content, newTitle);
        if (nextContent !== content) {
          const prepared = await this.writeDocFile(doc, nextContent, {
            encoding: doc.encoding || 'utf8',
            eol: doc.eol || '\n',
            bom: doc.bom === true,
          });
          this._cache.set(docId, {
            content: nextContent,
            encoding: doc.encoding || 'utf8',
            eol: doc.eol || '\n',
            bom: doc.bom === true,
            styles: Array.isArray(prepared?.payload?.styles) ? prepared.payload.styles : [],
          });
          content = nextContent;
        }
      }
      doc.title = deriveTitle(content, newTitle);
      doc.updatedAt = nowIso();
      if (doc.type === 'note') {
        const note = this.manifest.notes.find((n) => n.docId === doc.id);
        if (note) {
          note.title = doc.title;
          note.updatedAt = nowIso();
          await this.updateNoteLinkLabels(note);
        }
      }
      this.addFoldersForPath(newPath);
      this.reorderStructure();
      await this.updateResearchChapterMeta(doc);
      this.touchManifest();
      await this.saveManifest();
      return this.getPublicState();
    }
    const oldFolder = normalizeRel(folderPath);
    if (!oldFolder) throw new Error('不能重命名根目录');
    const safeName = sanitizeEntryName(newName, { isFile: false });
    const newFolder = normalizeRel(posixJoin(posixDirname(oldFolder), safeName));
    if (this.manifest.folders.includes(newFolder)) throw new Error('同名文件夹已存在');
    await this.renameFolderPhysical(oldFolder, newFolder);
    this.manifest.folders = this.manifest.folders.map((f) =>
      f === oldFolder || f.startsWith(`${oldFolder}/`) ? f.replace(oldFolder, newFolder) : f
    );
    for (const volume of this.manifest.volumes) {
      const currentFolder = this.volumeFolder(volume);
      if (currentFolder === oldFolder || currentFolder.startsWith(`${oldFolder}/`)) {
        volume.folder = currentFolder.replace(oldFolder, newFolder);
        if (currentFolder === oldFolder && volume.title === posixBasename(oldFolder)) {
          volume.title = posixBasename(newFolder);
        }
      }
    }
    for (const doc of this.allDocs()) {
      if (doc.path === oldFolder || doc.path.startsWith(`${oldFolder}/`)) {
        doc.path = doc.path.replace(oldFolder, newFolder);
        if (doc.type === 'chapter') doc.volumeId = this.ensureVolumeForPath(doc.path).id;
      }
    }
    this.addFolder(newFolder);
    this.reorderStructure();
    this.touchManifest();
    await this.saveManifest();
    return this.getPublicState();
  }

  async moveDoc({ docId, targetFolder }) {
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('文档不存在');
    const folder = normalizeRel(targetFolder);
    if (doc.type === 'chapter') {
      const volume = this.manifest.volumes.find((item) => this.volumeFolder(item) === folder);
      if (volume) {
        return this.moveChapter({ docId, targetVolumeId: volume.id, targetIndex: null });
      }
    }
    if (folder === '资料' && doc.type !== 'research') {
      
    }
    const newPath = normalizeRel(posixJoin(folder, posixBasename(doc.path)));
    if (newPath === doc.path) return this.getPublicState();
    if (await this.pathExists(newPath)) throw new Error('目标位置有同名文件');
    await this.renameDocFile(doc, newPath);
    doc.path = newPath;
    if (doc.type === 'chapter') doc.volumeId = this.ensureVolumeForPath(newPath).id;
    doc.updatedAt = nowIso();
    this.addFoldersForPath(newPath);
    this.reorderStructure();
    await this.updateResearchChapterMeta(doc);
    this.touchManifest();
    await this.saveManifest();
    return this.getPublicState();
  }

  
  async moveChapter({ docId, targetVolumeId, targetIndex = null } = {}) {
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('章节不存在');
    if (doc.type !== 'chapter') throw new Error('只有正文章节可以移动排序');
    const targetVolume = this.manifest.volumes.find((volume) => volume.id === targetVolumeId);
    if (!targetVolume) throw new Error('目标分卷不存在');
    const targetFolder = this.volumeFolder(targetVolume);
    if (targetFolder && !safeJoin(this.root, targetFolder)) throw new Error('目标路径不合法');
    const oldState = {
      path: doc.path,
      volumeId: doc.volumeId || null,
      order: doc.order,
      updatedAt: doc.updatedAt,
      orderMode: this.manifest.orderMode,
      orders: new Map(this.chapterListSorted().map((item) => [item.id, item.order])),
    };
    const oldVolumeIndex = this.volumeChapterList(doc.volumeId).findIndex((item) => item.id === doc.id);
    let nextPath = doc.path;
    let adjusted = false;
    const expectedPath = normalizeRel(posixJoin(targetFolder, posixBasename(doc.path)));
    if (expectedPath !== doc.path) {
      if ((await this.pathExists(expectedPath)) || (await this.fileExistsAt(expectedPath))) {
        nextPath = await this.uniqueDocPath(expectedPath);
        adjusted = true;
      } else {
        nextPath = expectedPath;
      }
    }
    try {
      if (nextPath !== doc.path) {
        if (targetFolder) {
          this.addFolder(targetFolder);
          await this.createFolderPhysical(targetFolder);
        }
        await this.renameDocFile(doc, nextPath);
      }
      doc.path = nextPath;
      doc.volumeId = targetVolume.id;
      doc.updatedAt = nowIso();
      this.addFoldersForPath(nextPath);
      this.insertChapterAt(doc, targetVolume.id, targetIndex);
      this.manifest.orderMode = 'manual';
      this.touchManifest();
      await this.updateResearchChapterMeta(doc);
      await this.saveManifest();
      return {
        ...this.getPublicState(),
        doc: this.publicDoc(doc),
        moved: nextPath !== oldState.path,
        renamedTo: adjusted ? nextPath : null,
        fromPath: oldState.path,
        undo: oldState.volumeId
          ? {
              docId: doc.id,
              targetVolumeId: oldState.volumeId,
              targetIndex: Math.max(0, oldVolumeIndex),
            }
          : null,
      };
    } catch (err) {
      try {
        if (nextPath !== oldState.path) {
          await this.renameDocFile({ ...doc, path: nextPath }, oldState.path);
        }
      } catch (_) {
        
      }
      doc.path = oldState.path;
      doc.volumeId = oldState.volumeId;
      doc.updatedAt = oldState.updatedAt;
      for (const item of this.allDocs()) {
        if (item.type === 'chapter' && oldState.orders.has(item.id)) {
          item.order = oldState.orders.get(item.id);
        }
      }
      this.manifest.orderMode = oldState.orderMode;
      try {
        await this.updateResearchChapterMeta(doc);
      } catch (_) {
        
      }
      throw err;
    }
  }

  async updateResearchChapterMeta(doc) {
    const researchDocs = this.manifest.researchDocs
      .map((id) => this.manifest.docs[id])
      .filter(Boolean);
    for (const research of researchDocs) {
      let content;
      try {
        content = await this.readDocContent(research.id);
      } catch (_) {
        continue;
      }
      let changed = false;
      const lines = normalizeEol(content).split('\n');
      for (let i = 0; i < lines.length - 1; i += 1) {
        if (!/^##\s+/.test(lines[i])) continue;
        const m = lines[i + 1].match(/^\s*<!--\s*ink:chapter\s+(\{.*\})\s*-->\s*$/);
        if (!m) continue;
        let meta;
        try {
          meta = JSON.parse(m[1]);
        } catch (_) {
          continue;
        }
        if (meta.docId !== doc.id) continue;
        const nextMeta = { ...meta, volumeId: doc.volumeId || null };
        lines[i] = `## ${doc.title}`;
        lines[i + 1] = `<!-- ink:chapter ${safeCommentJson(nextMeta)} -->`;
        changed = true;
      }
      if (changed) {
        await this.writeDocFile(research, lines.join('\n'), {
          encoding: research.encoding || 'utf8',
          eol: research.eol || '\n',
          bom: research.bom === true,
        });
        this._cache.delete(research.id);
      }
    }
  }

  async archiveTerm(payload) {
    const {
      text,
      sourceDocId,
      sourceLine,
      sourceQuote,
      type = '术语',
      tags = [],
      description = '',
      researchDocId,
      allowDuplicate = false,
      scope,
      scopeOwnerId,
    } = payload || {};
    const termText = String(text || '').trim();
    if (!termText) throw new Error('请先选中要存档的文字');
    const sourceDoc = this.manifest.docs[sourceDocId];
    if (!sourceDoc) throw new Error('来源文档不存在');
    let initialScope = { scope: 'document', scopeOwnerId: sourceDoc.id };
    if (scope !== undefined && scope !== null) {
      const requested = normalizeTermScope(scope);
      if (!requested) throw new Error('归属范围无效');
      if (requested === 'workspace') {
        initialScope = { scope: 'workspace', scopeOwnerId: null };
      } else if (requested === 'volume') {
        const ownerVolumeId = scopeOwnerId || sourceDoc.volumeId || null;
        if (ownerVolumeId) {
          const volume = this.manifest.volumes.find((item) => item.id === ownerVolumeId);
          if (!volume) throw new Error('分卷不存在');
          initialScope = { scope: 'volume', scopeOwnerId: volume.id };
        }
      } else {
        const ownerDocId = scopeOwnerId || sourceDocId;
        const doc =
          ownerDocId && Object.prototype.hasOwnProperty.call(this.manifest.docs, ownerDocId)
            ? this.manifest.docs[ownerDocId]
            : null;
        if (!doc) throw new Error('文档不存在');
        initialScope = { scope: 'document', scopeOwnerId: doc.id };
      }
    }
    const researchDoc = researchDocId
      ? this.manifest.docs[researchDocId]
      : await this.ensureResearchDoc();
    if (!researchDoc || researchDoc.type !== 'research') throw new Error('目标资料文档不存在');
    const normalizedTags = Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20)
      : String(tags || '')
          .split(/[,，\s]+/)
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 20);
    const lower = termText.toLocaleLowerCase();
    let entity = this.manifest.library.entities.find(
      (e) =>
        e.status !== 'merged' &&
        (e.canonical.toLocaleLowerCase() === lower ||
          (e.aliases || []).some((a) => String(a).toLocaleLowerCase() === lower))
    );
    if (!entity) {
      entity = {
        id: uid('ent'),
        canonical: termText,
        type: String(type || '术语').slice(0, 30),
        aliases: [],
        description: String(description || '').slice(0, 2000),
        tags: normalizedTags,
        status: 'active',
        redirectId: null,
        scope: initialScope.scope,
        scopeOwnerId: initialScope.scopeOwnerId,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      this.manifest.library.entities.push(entity);
    } else {
      if (entity.canonical !== termText && !entity.aliases.includes(termText)) {
        entity.aliases.push(termText);
      }
      if (description && !entity.description) entity.description = String(description).slice(0, 2000);
      entity.tags = [...new Set([...(entity.tags || []), ...normalizedTags])].slice(0, 30);
      if (!entity.type || entity.type === '术语') entity.type = String(type || entity.type);
      entity.updatedAt = nowIso();
    }
    const quote = String(sourceQuote || termText).slice(0, 2000);
    const existing = this.manifest.library.mentions.find(
      (m) =>
        m.entityId === entity.id &&
        m.docId === sourceDocId &&
        m.quote === quote &&
        m.researchDocId === researchDoc.id
    );
    if (existing && !allowDuplicate) {
      return {
        duplicate: true,
        entity,
        mention: existing,
        researchDocId: researchDoc.id,
        state: this.getPublicState(),
      };
    }
    const mention = {
      id: uid('men'),
      entityId: entity.id,
      docId: sourceDocId,
      researchDocId: researchDoc.id,
      text: termText,
      type: entity.type,
      tags: normalizedTags,
      description: String(description || '').slice(0, 2000),
      quote,
      source: {
        docId: sourceDocId,
        line: Number(sourceLine) || 0,
        quote,
        quoteHash: hashText(quote),
      },
      createdAt: nowIso(),
    };
    this.manifest.library.mentions.push(mention);
    const block = this.termBlock(mention, entity);
    const researchContent = await this.readDocContent(researchDoc.id);
    const nextContent = this.appendChapterBlock(researchContent, sourceDoc, block);
    const prepared = await this.writeDocFile(researchDoc, nextContent, {
      encoding: researchDoc.encoding || 'utf8',
      eol: researchDoc.eol || '\n',
      bom: researchDoc.bom === true,
    });
    researchDoc.wordCount = countWords(nextContent);
    researchDoc.updatedAt = nowIso();
    researchDoc.title = deriveTitle(nextContent, researchDoc.title);
    this._cache.set(researchDoc.id, {
      content: nextContent,
      encoding: researchDoc.encoding || 'utf8',
      eol: researchDoc.eol || '\n',
      bom: researchDoc.bom === true,
      styles: Array.isArray(prepared?.payload?.styles) ? prepared.payload.styles : [],
    });
    this.touchManifest();
    await this.saveManifest();
    return {
      duplicate: false,
      entity,
      mention,
      researchDocId: researchDoc.id,
      researchDocTitle: researchDoc.title,
      state: this.getPublicState(),
    };
  }

  termBlock(mention, entity) {
    const scopeInfo = this.resolveEntityScope(entity);
    const meta = {
      id: mention.id,
      entityId: entity.id,
      type: entity.type,
      aliases: entity.aliases || [],
      description: entity.description || '',
      tags: entity.tags || [],
      scope: scopeInfo.scope,
      ...(scopeInfo.scopeOwnerId ? { scopeOwnerId: scopeInfo.scopeOwnerId } : {}),
      source: mention.source,
      at: mention.createdAt,
    };
    return `- ${mention.text}\n  <!-- ink:term ${safeCommentJson(meta)} -->`;
  }

  appendChapterBlock(content, sourceDoc, block) {
    const lines = normalizeEol(content).split('\n');
    let sectionStart = -1;
    let sectionEnd = lines.length;
    for (let i = 0; i < lines.length - 1; i += 1) {
      if (!/^##\s+/.test(lines[i])) continue;
      const m = lines[i + 1].match(/^\s*<!--\s*ink:chapter\s+(\{.*\})\s*-->\s*$/);
      if (!m) continue;
      try {
        const meta = JSON.parse(m[1]);
        if (meta.docId === sourceDoc.id) {
          sectionStart = i;
          sectionEnd = lines.length;
          for (let j = i + 2; j < lines.length; j += 1) {
            if (/^##\s+/.test(lines[j])) {
              sectionEnd = j;
              break;
            }
          }
          break;
        }
      } catch (_) {
        
      }
    }
    if (sectionStart >= 0) {
      let insertAt = sectionEnd;
      while (insertAt > sectionStart + 2 && !lines[insertAt - 1].trim()) insertAt -= 1;
      lines.splice(insertAt, 0, '', block);
      return lines.join('\n');
    }
    const section = `## ${sourceDoc.title}\n<!-- ink:chapter ${safeCommentJson({
      docId: sourceDoc.id,
      volumeId: sourceDoc.volumeId || null,
    })} -->\n\n${block}\n`;
    let insertAt = lines.length;
    for (let i = 0; i < lines.length; i += 1) {
      if (/^##\s+(常用词句|便签)\s*$/.test(lines[i])) {
        insertAt = i;
        break;
      }
    }
    if (insertAt === lines.length) {
      lines.push('', section);
    } else {
      lines.splice(insertAt, 0, section, '');
    }
    return lines.join('\n');
  }

  async updateEntity(payload) {
    const entity = this.manifest.library.entities.find((e) => e.id === payload.id);
    if (!entity) throw new Error('词条不存在');
    const oldCanonical = entity.canonical;
    const oldScopeInfo = this.resolveEntityScope(entity);
    if (payload.canonical !== undefined) {
      const canonical = String(payload.canonical || '').trim();
      if (!canonical) throw new Error('词条名称不能为空');
      const conflict = this.manifest.library.entities.find(
        (e) =>
          e.id !== entity.id &&
          e.status !== 'merged' &&
          (e.canonical.toLocaleLowerCase() === canonical.toLocaleLowerCase() ||
            (e.aliases || []).some((a) => String(a).toLocaleLowerCase() === canonical.toLocaleLowerCase()))
      );
      if (conflict) throw new Error('这个名称已被另一个词条使用');
      entity.canonical = canonical.slice(0, 200);
    }
    if (payload.aliases !== undefined) {
      entity.aliases = [
        ...new Set(
          (Array.isArray(payload.aliases) ? payload.aliases : String(payload.aliases).split(/[,，\n]+/))
            .map((a) => String(a).trim())
            .filter((a) => a && a !== entity.canonical)
            .slice(0, 30)
        ),
      ];
    }
    if (payload.type !== undefined) entity.type = String(payload.type || '术语').slice(0, 30);
    if (payload.description !== undefined) entity.description = String(payload.description || '').slice(0, 5000);
    if (payload.tags !== undefined) {
      entity.tags = [
        ...new Set(
          (Array.isArray(payload.tags) ? payload.tags : String(payload.tags).split(/[,，\n]+/))
            .map((t) => String(t).trim())
            .filter(Boolean)
            .slice(0, 30)
        ),
      ];
    }
    if (payload.status !== undefined && ['active', 'deprecated', 'merged'].includes(payload.status)) {
      entity.status = payload.status;
    }
    if (payload.scope !== undefined || payload.scopeOwnerId !== undefined) {
      let nextScope;
      if (payload.scope !== undefined) {
        nextScope = normalizeTermScope(payload.scope);
        if (!nextScope) throw new Error('归属范围无效');
      } else {
        nextScope = normalizeTermScope(entity.scope) || 'workspace';
      }
      if (nextScope === 'workspace') {
        entity.scope = 'workspace';
        entity.scopeOwnerId = null;
      } else if (nextScope === 'document') {
        const ownerId =
          payload.scopeOwnerId !== undefined
            ? payload.scopeOwnerId
            : entity.scope === 'document'
              ? entity.scopeOwnerId
              : null;
        const doc =
          ownerId && Object.prototype.hasOwnProperty.call(this.manifest.docs, ownerId)
            ? this.manifest.docs[ownerId]
            : null;
        if (!doc) throw new Error('文档不存在');
        entity.scope = 'document';
        entity.scopeOwnerId = doc.id;
      } else {
        const ownerId =
          payload.scopeOwnerId !== undefined
            ? payload.scopeOwnerId
            : entity.scope === 'volume'
              ? entity.scopeOwnerId
              : null;
        const volume = this.manifest.volumes.find((item) => item.id === ownerId);
        if (!volume) throw new Error('分卷不存在');
        entity.scope = 'volume';
        entity.scopeOwnerId = volume.id;
      }
    }
    const newScopeInfo = this.resolveEntityScope(entity);
    const scopeChanged =
      oldScopeInfo.scope !== newScopeInfo.scope ||
      (oldScopeInfo.scopeOwnerId || null) !== (newScopeInfo.scopeOwnerId || null);
    entity.updatedAt = nowIso();
    if ((oldCanonical !== entity.canonical || scopeChanged) && payload.syncDocs !== false) {
      await this.rewriteEntityBlocks(entity);
    }
    await this.saveManifest();
    return { entity, state: this.getPublicState() };
  }

  async rewriteEntityBlocks(entity) {
    const mentionIds = new Set(
      this.manifest.library.mentions.filter((m) => m.entityId === entity.id).map((m) => m.id)
    );
    const researchDocs = [...new Set(
      this.manifest.library.mentions
        .filter((m) => m.entityId === entity.id)
        .map((m) => m.researchDocId)
    )]
      .map((id) => this.manifest.docs[id])
      .filter(Boolean);
    for (const research of researchDocs) {
      let content;
      try {
        content = await this.readDocContent(research.id);
      } catch (_) {
        continue;
      }
      const lines = normalizeEol(content).split('\n');
      let changed = false;
      for (let i = 0; i < lines.length - 1; i += 1) {
        if (!lines[i].startsWith('- ')) continue;
        const m = lines[i + 1].match(/^\s*<!--\s*ink:term\s+(\{.*\})\s*-->\s*$/);
        if (!m) continue;
        let meta;
        try {
          meta = JSON.parse(m[1]);
        } catch (_) {
          continue;
        }
        if (!mentionIds.has(meta.id)) continue;
        const scopeInfo = this.resolveEntityScope(entity);
        lines[i] = `- ${entity.canonical}`;
        lines[i + 1] = `<!-- ink:term ${safeCommentJson({
          ...meta,
          entityId: entity.id,
          type: entity.type,
          aliases: entity.aliases || [],
          description: entity.description || '',
          tags: entity.tags || [],
          scope: scopeInfo.scope,
          scopeOwnerId: scopeInfo.scopeOwnerId || undefined,
        })} -->`;
        changed = true;
      }
      if (changed) {
        await this.writeDocFile(research, lines.join('\n'), {
          encoding: research.encoding || 'utf8',
          eol: research.eol || '\n',
          bom: research.bom === true,
        });
        this._cache.delete(research.id);
      }
    }
  }

  async mergeEntities({ targetId, sourceIds }) {
    const target = this.manifest.library.entities.find((e) => e.id === targetId && e.status !== 'merged');
    if (!target) throw new Error('目标词条不存在');
    const sources = this.manifest.library.entities.filter(
      (e) => sourceIds.includes(e.id) && e.id !== targetId && e.status !== 'merged'
    );
    if (!sources.length) throw new Error('请选择要合并的词条');
    for (const source of sources) {
      target.aliases = [
        ...new Set([...(target.aliases || []), source.canonical, ...(source.aliases || [])]),
      ]
        .filter((a) => a !== target.canonical)
        .slice(0, 50);
      target.tags = [...new Set([...(target.tags || []), ...(source.tags || [])])].slice(0, 50);
      if (!target.description && source.description) target.description = source.description;
      target.updatedAt = nowIso();
      for (const mention of this.manifest.library.mentions) {
        if (mention.entityId === source.id) mention.entityId = target.id;
      }
      source.status = 'merged';
      source.redirectId = target.id;
      source.updatedAt = nowIso();
    }
    await this.rewriteEntityBlocks(target);
    await this.saveManifest();
    return { entity: target, merged: sources.map((s) => s.id), state: this.getPublicState() };
  }

  async getOccurrences({ entityId, offset = 0, limit = 50 }) {
    const entity = this.manifest.library.entities.find((e) => e.id === entityId);
    if (!entity) throw new Error('词条不存在');
    const surfaces = [entity.canonical, ...(entity.aliases || [])]
      .map((s) => String(s).trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    if (!surfaces.length) return { hits: [], total: 0, hasMore: false };
    const docs = this.allDocs().sort(sortDocs);
    const hits = [];
    const maxCollect = 20000;
    for (const doc of docs) {
      let content;
      try {
        content = await this.readDocContent(doc.id);
      } catch (_) {
        continue;
      }
      const clean = stripInkComments(content);
      const lines = clean.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        let best = null;
        for (const surface of surfaces) {
          const idx = line.toLocaleLowerCase().indexOf(surface.toLocaleLowerCase());
          if (idx >= 0 && (!best || idx < best.index)) best = { index: idx, surface };
        }
        if (!best) continue;
        const start = Math.max(0, best.index - 36);
        const end = Math.min(line.length, best.index + best.surface.length + 48);
        hits.push({
          docId: doc.id,
          docTitle: doc.title,
          docPath: doc.path,
          docType: doc.type,
          line: i + 1,
          column: best.index + 1,
          surface: best.surface,
          before: line.slice(start, best.index),
          match: line.slice(best.index, best.index + best.surface.length),
          after: line.slice(best.index + best.surface.length, end),
        });
        if (hits.length >= maxCollect) break;
      }
      if (hits.length >= maxCollect) break;
    }
    const total = hits.length;
    return {
      hits: hits.slice(offset, offset + limit),
      total,
      hasMore: offset + limit < total,
    };
  }

  async createNote({ title, sourceDocId, sourceQuote, sourceLine, targetResearchDocId }) {
    const sourceDoc = sourceDocId ? this.manifest.docs[sourceDocId] : null;
    const researchDoc = targetResearchDocId
      ? this.manifest.docs[targetResearchDocId]
      : sourceDoc
        ? this.getResearchDoc(sourceDoc.volumeId)
        : await this.ensureResearchDoc();
    const targetResearch = researchDoc || (await this.ensureResearchDoc());
    const n = this.manifest.nextNoteNumber || 1;
    this.manifest.nextNoteNumber = n + 1;
    const defaultTitle = String(title || '').trim() || `便签 ${n}`;
    const safeTitle = defaultTitle.slice(0, 80);
    let content = `# ${safeTitle}\n\n`;
    if (sourceQuote && String(sourceQuote).trim()) {
      content += `> 摘自：${sourceDoc ? sourceDoc.title : '正文'}\n> ${String(sourceQuote)
        .trim()
        .split('\n')
        .join('\n> ')}\n\n`;
    }
    const { doc } = await this.createDoc({
      parent: '便签',
      name: `便签-${String(n).padStart(3, '0')}.md`,
      type: 'note',
      content,
    });
    const note = {
      id: uid('note'),
      docId: doc.id,
      title: safeTitle,
      status: 'inbox',
      tags: [],
      sourceDocId: sourceDoc ? sourceDoc.id : null,
      sourceTitle: sourceDoc ? sourceDoc.title : '',
      sourceLine: Number(sourceLine) || 0,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.manifest.notes.unshift(note);
    const linkContent = await this.readDocContent(targetResearch.id);
    const next = this.appendNoteLink(linkContent, targetResearch, note, doc);
    const prepared = await this.writeDocFile(targetResearch, next, {
      encoding: targetResearch.encoding || 'utf8',
      eol: targetResearch.eol || '\n',
      bom: targetResearch.bom === true,
    });
    this._cache.set(targetResearch.id, {
      content: next,
      encoding: targetResearch.encoding || 'utf8',
      eol: targetResearch.eol || '\n',
      bom: targetResearch.bom === true,
      styles: Array.isArray(prepared?.payload?.styles) ? prepared.payload.styles : [],
    });
    targetResearch.wordCount = countWords(next);
    this.touchManifest();
    await this.saveManifest();
    return { note, doc: this.publicDoc(doc), researchDoc: this.publicDoc(targetResearch), state: this.getPublicState() };
  }

  appendNoteLink(content, researchDoc, note, noteDoc) {
    const lines = normalizeEol(content).split('\n');
    let sectionStart = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (/^##\s+便签\s*$/.test(lines[i])) {
        sectionStart = i;
        break;
      }
    }
    const rel = posixRel(posixDirname(researchDoc.path), noteDoc.path);
    const link = `- [【${note.title}】](${rel})\n  <!-- ink:note ${safeCommentJson({
      noteId: note.id,
      docId: note.docId,
      createdAt: note.createdAt,
      sourceDocId: note.sourceDocId || null,
    })} -->`;
    if (sectionStart < 0) {
      return `${content.replace(/\s+$/, '')}\n\n## 便签\n<!-- ink:notes -->\n\n${link}\n`;
    }
    let sectionEnd = lines.length;
    for (let i = sectionStart + 1; i < lines.length; i += 1) {
      if (/^##\s+/.test(lines[i])) {
        sectionEnd = i;
        break;
      }
    }
    let insertAt = sectionEnd;
    while (insertAt > sectionStart + 1 && !lines[insertAt - 1].trim()) insertAt -= 1;
    lines.splice(insertAt, 0, '', link);
    return lines.join('\n');
  }

  async updateNote({ noteId, title, status, tags }) {
    const note = this.manifest.notes.find((n) => n.id === noteId);
    if (!note) throw new Error('便签不存在');
    const oldTitle = note.title;
    if (title !== undefined) {
      const nextTitle = String(title || '').trim().slice(0, 80) || note.title;
      note.title = nextTitle;
      const doc = this.manifest.docs[note.docId];
      if (doc) {
        const content = await this.readDocContent(doc.id);
        const next = content.replace(/^#\s+.*$/m, `# ${nextTitle}`);
        if (next !== content) {
          const prepared = await this.writeDocFile(doc, next, {
            encoding: doc.encoding || 'utf8',
            eol: doc.eol || '\n',
            bom: doc.bom === true,
          });
          this._cache.set(doc.id, {
            content: next,
            encoding: doc.encoding || 'utf8',
            eol: doc.eol || '\n',
            bom: doc.bom === true,
            styles: Array.isArray(prepared?.payload?.styles) ? prepared.payload.styles : [],
          });
          doc.title = nextTitle;
        }
      }
      await this.updateNoteLinkLabels(note);
    }
    if (status !== undefined) note.status = String(status || 'inbox');
    if (tags !== undefined) {
      note.tags = (Array.isArray(tags) ? tags : String(tags).split(/[,，\s]+/))
        .map((t) => String(t).trim())
        .filter(Boolean)
        .slice(0, 20);
    }
    note.updatedAt = nowIso();
    await this.saveManifest();
    return { note, state: this.getPublicState() };
  }

  async updateNoteLinkLabels(note) {
    const researchIds = new Set(
      this.manifest.library.mentions
        .filter((m) => m.docId === note.docId || m.researchDocId)
        .map((m) => m.researchDocId)
    );
    
    for (const doc of this.allDocs().filter((d) => d.type === 'research')) researchIds.add(doc.id);
    for (const id of researchIds) {
      const doc = this.manifest.docs[id];
      if (!doc) continue;
      let content;
      try {
        content = await this.readDocContent(id);
      } catch (_) {
        continue;
      }
      if (!content.includes(note.id)) continue;
      const lines = normalizeEol(content).split('\n');
      let changed = false;
      for (let i = 0; i < lines.length - 1; i += 1) {
        if (!/^\s*-\s+\[【.*】\]\(.*\)\s*$/.test(lines[i])) continue;
        if (!lines[i + 1].includes('ink:note') || !lines[i + 1].includes(note.id)) continue;
        lines[i] = lines[i].replace(/\[【.*】\]/, `[【${note.title}】]`);
        changed = true;
      }
      if (changed) {
        await this.writeDocFile(doc, lines.join('\n'), {
          encoding: doc.encoding || 'utf8',
          eol: doc.eol || '\n',
          bom: doc.bom === true,
        });
        this._cache.delete(doc.id);
      }
    }
  }

  async deleteNote(noteId) {
    const note = this.manifest.notes.find((n) => n.id === noteId);
    if (!note) throw new Error('便签不存在');
    
    const researchDocIds = await this.findNoteResearchDocIds(note.id);
    await this.removeNoteLinkFromResearch(note.id);
    const doc = this.manifest.docs[note.docId];
    let result = null;
    if (doc) {
      result = await this.deleteEntry({
        docId: doc.id,
        skipNoteCleanup: true,
        noteResearchDocIds: researchDocIds,
      });
    }
    this.manifest.notes = this.manifest.notes.filter((n) => n.id !== noteId);
    this.touchManifest();
    await this.saveManifest();
    return {
      ...(result || this.getPublicState()),
      noteResearchDocIds: researchDocIds,
    };
  }

  async findNoteResearchDocIds(noteId) {
    const ids = [];
    for (const doc of this.allDocs().filter((d) => d.type === 'research')) {
      let content;
      try {
        content = await this.readDocContent(doc.id);
      } catch (_) {
        continue;
      }
      if (content.includes(noteId) && content.includes('ink:note')) ids.push(doc.id);
    }
    return ids;
  }

  async removeNoteLinkFromResearch(noteId) {
    const changedDocs = [];
    for (const doc of this.allDocs().filter((d) => d.type === 'research')) {
      let content;
      try {
        content = await this.readDocContent(doc.id);
      } catch (_) {
        continue;
      }
      if (!content.includes(noteId)) continue;
      const lines = normalizeEol(content).split('\n');
      const out = [];
      let changed = false;
      for (let i = 0; i < lines.length; i += 1) {
        if (
          /^\s*-\s+\[【.*】\]\(.*\)\s*$/.test(lines[i]) &&
          i + 1 < lines.length &&
          lines[i + 1].includes('ink:note') &&
          lines[i + 1].includes(noteId)
        ) {
          i += 1;
          changed = true;
          continue;
        }
        out.push(lines[i]);
      }
      if (changed) {
        await this.writeDocFile(doc, out.join('\n'), {
          encoding: doc.encoding || 'utf8',
          eol: doc.eol || '\n',
          bom: doc.bom === true,
        });
        doc.wordCount = countWords(out.join('\n'));
        doc.updatedAt = nowIso();
        this._cache.delete(doc.id);
        changedDocs.push(doc.id);
      }
    }
    return changedDocs;
  }

  

  trashRoot() {
    return path.join(this.metaDir, 'trash');
  }

  makeTrashId() {
    return `${formatTimestamp(new Date())}-${crypto.randomBytes(3).toString('hex')}`;
  }

  async readTrashRecords() {
    return [];
  }

  async persistTrashRecords() {
    
  }

  async pruneTrashSettings() {
    let settings = null;
    try {
      settings = await this.settingsStore?.load();
    } catch (_) {
      settings = null;
    }
    return {
      retentionDays: Math.max(1, Number(settings?.trash?.retentionDays) || 30),
      maxItems: Math.max(1, Number(settings?.trash?.maxItems) || 100),
    };
  }

  async trashItemStillPresent(item) {
    const entries = Array.isArray(item.entries) ? item.entries : [];
    if (!entries.length) return false;
    for (const entry of entries) {
      const doc = this.manifest.docs[entry.docId];
      if (!doc) return false;
      if (doc.path !== entry.path) return false;
      if (!(await this.docOriginalExists(doc))) return false;
    }
    return true;
  }

  async maintainTrash() {
    let records = await this.readTrashRecords();
    if (!Array.isArray(records)) records = [];
    const settings = await this.pruneTrashSettings();
    const cutoff = Date.now() - settings.retentionDays * 86400000;
    const kept = [];
    let changed = false;
    const sorted = [...records].sort(
      (a, b) => String(b.deletedAt || '').localeCompare(String(a.deletedAt || ''))
    );
    for (const item of sorted) {
      const deletedAt = Date.parse(item.deletedAt || '') || 0;
      const expired = deletedAt > 0 && deletedAt < cutoff;
      const overLimit = kept.length >= settings.maxItems;
      let duplicate = false;
      try {
        duplicate = await this.trashItemStillPresent(item);
      } catch (_) {
        duplicate = false;
      }
      if (expired || overLimit || duplicate) {
        changed = true;
        await this.purgeTrashFiles(item);
        continue;
      }
      kept.push(item);
    }
    if (changed || kept.length !== records.length) await this.persistTrashRecords(kept);
    return kept;
  }

  publicTrashItem(item) {
    const entries = Array.isArray(item.entries) ? item.entries : [];
    const totalWords = entries.reduce((sum, entry) => sum + (Number(entry.wordCount) || 0), 0);
    return {
      id: item.id,
      kind: item.kind || 'doc',
      source: item.source || item.kind || 'file',
      label: item.label || item.path || '已删除内容',
      path: item.path || '',
      createdAt: item.createdAt || item.deletedAt || '',
      deletedAt: item.deletedAt || '',
      volumeTitle: item.volumeTitle || '',
      docCount: entries.length,
      totalWords,
      assetCount: Array.isArray(item.assets) ? item.assets.length : 0,
      assetBytes: (Array.isArray(item.assets) ? item.assets : []).reduce(
        (sum, asset) => sum + (Number(asset.size) || 0),
        0
      ),
      folders: Array.isArray(item.folders) ? item.folders : [],
      volumes: (Array.isArray(item.volumes) ? item.volumes : []).map((volume) => ({
        id: volume.id,
        title: volume.title,
      })),
      entries: entries.map((entry) => ({
        docId: entry.docId,
        title: entry.title,
        type: entry.type,
        path: entry.path,
        wordCount: entry.wordCount || 0,
        volumeTitle: entry.volumeTitle || '',
        size: entry.size || 0,
      })),
    };
  }

  async listTrash() {
    const records = await this.maintainTrash();
    return {
      items: records.map((item) => this.publicTrashItem(item)),
      retentionDays: (await this.pruneTrashSettings()).retentionDays,
      maxItems: (await this.pruneTrashSettings()).maxItems,
    };
  }

  async purgeTrashFiles(item) {
    const entries = Array.isArray(item.entries) ? item.entries : [];
    for (const entry of entries) {
      if (!entry.trashRel) continue;
      try {
        await this.removeTrashFile(entry.trashRel);
      } catch (_) {
        
      }
    }
    for (const asset of Array.isArray(item.assets) ? item.assets : []) {
      if (!asset.trashRel) continue;
      try {
        await this.removeTrashAssetFile(asset);
      } catch (_) {
        
      }
    }
    if (item.id) {
      try {
        const dir = safeJoin(this.trashRoot(), item.id);
        if (path.basename(dir) === item.id) {
          await fsp.rm(dir, { recursive: true, force: true });
        }
      } catch (_) {
        
      }
    }
  }

  async purgeTrash({ id } = {}) {
    this.ensureWritable();
    if (!id) throw new Error('缺少回收站记录 ID');
    const records = await this.readTrashRecords();
    const item = records.find((entry) => entry.id === id);
    if (!item) throw new Error('回收站记录不存在或已被清理');
    await this.purgeTrashFiles(item);
    const kept = records.filter((entry) => entry.id !== id);
    await this.persistTrashRecords(kept);
    return { ...this.getPublicState(), purged: item.id };
  }

  async emptyTrash() {
    this.ensureWritable();
    const records = await this.readTrashRecords();
    for (const item of records) await this.purgeTrashFiles(item);
    try {
      const dir = this.trashRoot();
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === 'index.json' || entry.name === 'index.enc') continue;
        await fsp.rm(path.join(dir, entry.name), { recursive: true, force: true });
      }
    } catch (_) {
      
    }
    await this.persistTrashRecords([]);
    return { ...this.getPublicState(), emptied: records.length };
  }

  
  async deleteEntry({ docId, folderPath, skipNoteCleanup = false, noteResearchDocIds = null } = {}) {
    this.ensureWritable();
    let docs = [];
    let folder = '';
    let kind = 'doc';
    let volumes = [];
    let folders = [];
    if (docId) {
      const doc = this.manifest.docs[docId];
      if (!doc) throw new Error('文档不存在');
      docs = [doc];
      kind = doc.type === 'research' ? 'research' : doc.type === 'note' ? 'note' : 'doc';
    } else {
      folder = normalizeRel(folderPath);
      if (!folder) throw new Error('不能删除根目录');
      docs = this.allDocs().filter((d) => d.path === folder || d.path.startsWith(`${folder}/`));
      folders = this.manifest.folders.filter((f) => f === folder || f.startsWith(`${folder}/`));
      const volume = this.manifest.volumes.find((item) => this.volumeFolder(item) === folder);
      if (volume) {
        volumes = [volume];
        kind = 'volume';
      } else {
        kind = 'folder';
      }
    }
    for (const doc of docs) {
      if (doc.type === 'research' && this.manifest.library.mentions.some((m) => m.researchDocId === doc.id)) {
        throw new Error('这份资料文档里还有词条，请先迁移或合并词条后再删除');
      }
    }
    const batchId = this.makeTrashId();
    const deletedIds = new Set(docs.map((doc) => doc.id));
    const assetCandidates = new Map();
    for (const asset of this.manifest.assets || []) {
      if (deletedIds.has(asset.docId)) assetCandidates.set(asset.id, asset);
    }
    for (const doc of docs) {
      let content = '';
      try {
        content = await this.readDocContent(doc.id);
      } catch (_) {
        content = '';
      }
      for (const image of imageRefs.findImages(content)) {
        const rel = imageRefs.resolveImagePath(doc.path, image.src);
        if (!rel) continue;
        const asset = this.resolveAssetRecord(rel);
        if (asset && !asset._inherited) assetCandidates.set(asset.id, asset);
      }
    }
    for (const asset of [...assetCandidates.values()]) {
      if (await this.assetReferencedByOtherDocs(asset.path, deletedIds)) assetCandidates.delete(asset.id);
    }
    const item = {
      id: batchId,
      version: 1,
      kind,
      source: kind,
      label: folder || docs[0]?.title || '已删除内容',
      path: folder || docs[0]?.path || '',
      createdAt: nowIso(),
      deletedAt: nowIso(),
      volumeId: volumes[0]?.id || docs[0]?.volumeId || null,
      volumeTitle: volumes[0]?.title || '',
      folders,
      volumes: volumes.map((volume) => ({ ...volume })),
      volumeResearch: [],
      defaultResearchDocId: null,
      entries: [],
      assets: [],
    };
    for (const volume of volumes) {
      if (volume.researchDocId) {
        item.volumeResearch.push({ volumeId: volume.id, docId: volume.researchDocId });
      }
    }
    const staged = [];
    const stagedAssets = [];
    try {
      for (const doc of docs) {
        const note = doc.type === 'note' ? this.manifest.notes.find((n) => n.docId === doc.id) : null;
        let researchIds = [];
        if (note) {
          researchIds = Array.isArray(noteResearchDocIds)
            ? noteResearchDocIds
            : await this.findNoteResearchDocIds(note.id);
        }
        const researchBindings = [];
        if (doc.type === 'research') {
          if (this.manifest.defaultResearchDocId === doc.id) item.defaultResearchDocId = doc.id;
          for (const volume of this.manifest.volumes) {
            if (volume.researchDocId === doc.id) {
              researchBindings.push({ volumeId: volume.id, docId: doc.id });
              if (!item.volumeResearch.some((entry) => entry.volumeId === volume.id)) {
                item.volumeResearch.push({ volumeId: volume.id, docId: doc.id });
              }
            }
          }
        }
        const volume = this.manifest.volumes.find((entry) => entry.id === doc.volumeId);
        const copy = await this.stageDocToTrash(doc, batchId);
        staged.push({ doc, copy });
        item.entries.push({
          docId: doc.id,
          type: doc.type,
          path: doc.path,
          title: doc.title,
          volumeId: doc.volumeId || null,
          volumeTitle: volume?.title || '',
          volumeFolder: volume ? this.volumeFolder(volume) : '',
          wordCount: doc.wordCount || 0,
          encoding: doc.encoding || 'utf8',
          eol: doc.eol || '\n',
          bom: doc.bom === true,
          order: doc.order || 0,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
          size: copy.size,
          trashRel: copy.trashRel,
          sidecarRel: copy.sidecarRel || '',
          note: note
            ? {
                id: note.id,
                docId: note.docId,
                title: note.title,
                status: note.status,
                tags: note.tags || [],
                sourceDocId: note.sourceDocId || null,
                sourceTitle: note.sourceTitle || '',
                sourceLine: note.sourceLine || 0,
                createdAt: note.createdAt,
                updatedAt: note.updatedAt,
              }
            : null,
          researchDocIds: researchIds,
          research: doc.type === 'research'
            ? { isDefault: this.manifest.defaultResearchDocId === doc.id, bindings: researchBindings }
            : null,
        });
      }
      for (const asset of assetCandidates.values()) {
        const copy = await this.stageAssetToTrash(asset, batchId);
        stagedAssets.push({ asset, copy });
        item.assets.push({
          assetId: asset.id,
          docId: asset.docId || null,
          path: asset.path,
          name: asset.name || '',
          mime: asset.mime || '',
          size: asset.size || copy.size,
          hash: asset.hash || '',
          width: asset.width || 0,
          height: asset.height || 0,
          createdAt: asset.createdAt,
          trashRel: copy.trashRel,
        });
      }
    } catch (err) {
      for (const { copy } of staged) {
        try {
          await this.removeTrashFile(copy.trashRel);
        } catch (_) {
          
        }
        if (copy.sidecarRel) {
          try {
            await this.removeTrashFile(copy.sidecarRel);
          } catch (_) {
            
          }
        }
      }
      for (const { copy } of stagedAssets) {
        try {
          await this.removeTrashAssetFile(copy);
        } catch (_) {
          
        }
      }
      throw err;
    }

    const previousRecords = await this.readTrashRecords();
    const nextRecords = [item, ...previousRecords];
    const manifestSnapshot = JSON.parse(JSON.stringify(this.manifest));
    const noteLinkSnapshots = new Map();
    for (const entry of item.entries) {
      if (!entry.note || skipNoteCleanup) continue;
      for (const researchDocId of entry.researchDocIds || []) {
        if (noteLinkSnapshots.has(researchDocId)) continue;
        try {
          noteLinkSnapshots.set(researchDocId, await this.readDocContent(researchDocId));
        } catch (_) {
          
        }
      }
    }
    try {
      await this.persistTrashRecords(nextRecords);
    } catch (err) {
      for (const { copy } of staged) {
        try {
          await this.removeTrashFile(copy.trashRel);
        } catch (_) {
          
        }
        if (copy.sidecarRel) {
          try {
            await this.removeTrashFile(copy.sidecarRel);
          } catch (_) {
            
          }
        }
      }
      for (const { copy } of stagedAssets) {
        try {
          await this.removeTrashAssetFile(copy);
        } catch (_) {
          
        }
      }
      throw err;
    }
    try {
      for (const { doc } of staged) await this.removeDocOriginal(doc);
      
      for (const entry of item.entries) {
        if (entry.note && !skipNoteCleanup) await this.removeNoteLinkFromResearch(entry.note.id);
      }
      for (const entry of item.entries) {
        delete this.manifest.docs[entry.docId];
        this._cache.delete(entry.docId);
        if (entry.note) {
          this.manifest.notes = this.manifest.notes.filter((n) => n.id !== entry.note.id);
        }
        if (entry.type === 'research') {
          this.manifest.researchDocs = this.manifest.researchDocs.filter((id) => id !== entry.docId);
          if (this.manifest.defaultResearchDocId === entry.docId) {
            this.manifest.defaultResearchDocId = this.manifest.researchDocs[0] || null;
          }
          for (const volume of this.manifest.volumes) {
            if (volume.researchDocId === entry.docId) volume.researchDocId = null;
          }
        }
      }
      for (const { asset } of stagedAssets) {
        try {
          await this.removeAssetOriginal(asset);
        } catch (_) {
          
        }
        this.manifest.assets = this.manifest.assets.filter((entry) => entry.id !== asset.id);
      }
      for (const volume of volumes) {
        this.manifest.volumes = this.manifest.volumes.filter((entry) => entry.id !== volume.id);
      }
      if (folder) {
        this.manifest.folders = this.manifest.folders.filter(
          (f) => f !== folder && !f.startsWith(`${folder}/`)
        );
      }
      this.touchManifest();
      await this.saveManifest();
      for (const sub of [...folders].sort((a, b) => b.length - a.length)) {
        await this.removeFolderPhysical(sub);
      }
      return { ...this.getPublicState(), trashId: batchId, deletedCount: item.entries.length };
    } catch (err) {
      
      for (const { doc } of staged) {
        try {
          await this.restoreDocCopy(
            item.entries.find((entry) => entry.docId === doc.id),
            doc.path
          );
        } catch (_) {
          
        }
      }
      for (const { copy } of staged) {
        try {
          await this.removeTrashFile(copy.trashRel);
        } catch (_) {
          
        }
        if (copy.sidecarRel) {
          try {
            await this.removeTrashFile(copy.sidecarRel);
          } catch (_) {
            
          }
        }
      }
      for (const { asset, copy } of stagedAssets) {
        try {
          await this.restoreAssetCopy(copy, asset.path);
        } catch (_) {
          
        }
        try {
          await this.removeTrashAssetFile(copy);
        } catch (_) {
          
        }
      }
      try {
        await this.persistTrashRecords(previousRecords);
      } catch (_) {
        
      }
      this.manifest = manifestSnapshot;
      this._cache.clear();
      for (const [researchDocId, content] of noteLinkSnapshots) {
        const research = this.manifest.docs[researchDocId];
        if (!research) continue;
        try {
          await this.writeDocFile(research, content, {
            encoding: research.encoding || 'utf8',
            eol: research.eol || '\n',
            bom: research.bom === true,
          });
        } catch (_) {
          
        }
      }
      throw err;
    }
  }

  async restoreTrash({ id } = {}) {
    this.ensureWritable();
    if (!id) throw new Error('缺少回收站记录 ID');
    const records = await this.readTrashRecords();
    const item = records.find((entry) => entry.id === id);
    if (!item) throw new Error('回收站记录不存在或已被清理');
    const entries = Array.isArray(item.entries) ? item.entries : [];
    const snapshot = JSON.parse(JSON.stringify(this.manifest));
    const plan = [];
    const skipped = [];
    const renamed = [];
    const restoredAssetCopies = [];
    try {
      for (const entry of entries) {
        if (this.manifest.docs[entry.docId]) {
          skipped.push({ docId: entry.docId, title: entry.title, reason: '文档仍然存在' });
          continue;
        }
        let target = normalizeRel(entry.path);
        if ((await this.pathExists(target)) || (await this.fileExistsAt(target))) {
          target = await this.uniqueDocPath(target);
          renamed.push({ docId: entry.docId, from: entry.path, to: target });
        }
        await this.restoreDocCopy(entry, target);
        plan.push({ entry, target });
      }
      const restoredAssets = [];
      const assetRenames = [];
      for (const entry of Array.isArray(item.assets) ? item.assets : []) {
        let target = normalizeRel(entry.path || '');
        if (!target) continue;
        let existingMeta = (this.manifest.assets || []).find(
          (asset) => asset.path === target || (entry.assetId && asset.id === entry.assetId)
        );
        if (existingMeta) {
          if (!(await this.assetOriginalExists(existingMeta))) {
            await this.restoreAssetCopy(entry, existingMeta.path);
            restoredAssetCopies.push({ entry, target: existingMeta.path });
          }
          restoredAssets.push({ entry, asset: existingMeta });
          continue;
        }
        if (fs.existsSync(safeJoin(this.root, target))) {
          let same = true;
          if (entry.hash) {
            try {
              const buf = await fsp.readFile(safeJoin(this.root, target));
              same = crypto.createHash('sha256').update(buf).digest('hex') === entry.hash;
            } catch (_) {
              same = false;
            }
          }
          if (!same) {
            const next = await this.uniqueAssetPath(target);
            assetRenames.push({ from: target, to: next });
            target = next;
          }
        }
        await this.restoreAssetCopy(entry, target);
        restoredAssetCopies.push({ entry, target });
        const asset = {
          id: (this.manifest.assets || []).some((asset) => asset.id === entry.assetId)
            ? uid('ast')
            : entry.assetId || uid('ast'),
          docId: entry.docId || null,
          path: target,
          name: entry.name || posixBasename(target),
          mime: entry.mime || '',
          size: entry.size || 0,
          hash: entry.hash || '',
          width: entry.width || 0,
          height: entry.height || 0,
          createdAt: entry.createdAt || nowIso(),
        };
        (this.manifest.assets = this.manifest.assets || []).push(asset);
        restoredAssets.push({ entry, asset });
      }
      if (!plan.length && !restoredAssets.length) {
        if (!entries.length && Array.isArray(item.folders) && item.folders.length) {
          
          for (const folder of item.folders) this.addFolder(folder);
          this.touchManifest();
          await this.saveManifest();
          await this.persistTrashRecords(records.filter((entry) => entry.id !== id));
          await this.purgeTrashFiles(item);
          return {
            ...this.getPublicState(),
            restored: [],
            skipped,
            renamed,
            warning: '',
          };
        }
        return {
          ...this.getPublicState(),
          restored: [],
          skipped,
          renamed,
          warning: skipped.length ? '所有文档都仍然存在，没有需要恢复的内容。' : '回收站记录里没有文档。',
        };
      }
      
      const volumeIdMap = new Map();
      for (const volume of Array.isArray(item.volumes) ? item.volumes : []) {
        if (this.manifest.volumes.some((entry) => entry.id === volume.id)) {
          volumeIdMap.set(volume.id, volume.id);
          continue;
        }
        const existing = this.manifest.volumes.find(
          (entry) =>
            this.volumeFolder(entry) === this.volumeFolder(volume) &&
            (entry.title || '') === (volume.title || '')
        );
        if (existing) {
          volumeIdMap.set(volume.id, existing.id);
          continue;
        }
        this.manifest.volumes.push({ ...volume });
        volumeIdMap.set(volume.id, volume.id);
      }
      for (const folder of Array.isArray(item.folders) ? item.folders : []) {
        this.addFolder(folder);
      }
      for (const { entry, target } of plan) {
        let volumeId = entry.volumeId ? volumeIdMap.get(entry.volumeId) || entry.volumeId : null;
        if (volumeId && !this.manifest.volumes.some((volume) => volume.id === volumeId)) {
          const existing = this.manifest.volumes.find(
            (volume) => this.volumeFolder(volume) === normalizeRel(entry.volumeFolder || '')
          );
          if (existing) {
            volumeId = existing.id;
          } else if (entry.volumeFolder || entry.volumeTitle) {
            const volume = {
              id: entry.volumeId,
              title: entry.volumeTitle || posixBasename(entry.volumeFolder || ''),
              order: this.manifest.volumes.length + 1,
              folder: entry.volumeFolder || '',
              researchDocId: null,
            };
            this.manifest.volumes.push(volume);
          } else {
            volumeId = null;
          }
        }
        if (!volumeId && entry.type === 'chapter') {
          volumeId = this.ensureVolumeForPath(target).id;
        }
        const doc = {
          id: entry.docId,
          path: target,
          title: entry.title || posixBasename(target),
          type: entry.type || 'chapter',
          volumeId: entry.type === 'chapter' ? volumeId : null,
          order: entry.order || this.allDocs().length + 1,
          createdAt: entry.createdAt || nowIso(),
          updatedAt: nowIso(),
          wordCount: entry.wordCount || 0,
          encoding: entry.encoding || 'utf8',
          eol: entry.eol || '\n',
          bom: entry.bom === true,
          lastAutoVersionAt: 0,
        };
        this.manifest.docs[doc.id] = doc;
        this.addFoldersForPath(target);
        if (doc.type === 'research' && !this.manifest.researchDocs.includes(doc.id)) {
          this.manifest.researchDocs.push(doc.id);
        }
        if (doc.type === 'note' && entry.note) {
          if (!this.manifest.notes.some((note) => note.id === entry.note.id)) {
            this.manifest.notes.unshift({ ...entry.note });
          }
        }
      }
      for (const { entry, asset } of restoredAssets) {
        if (entry.docId && this.manifest.docs[entry.docId]) asset.docId = entry.docId;
      }
      if (assetRenames.length) {
        for (const { entry, target } of plan) {
          const doc = this.manifest.docs[entry.docId];
          if (!doc) continue;
          let content;
          try {
            content = await this.readDocContent(doc.id);
          } catch (_) {
            continue;
          }
          let next = content;
          for (const rename of assetRenames) {
            next = next.split(`/${rename.from}`).join(`/${rename.to}`).split(rename.from).join(rename.to);
          }
          if (next !== content) {
            const prepared = await this.writeDocFile(doc, next, {
              encoding: doc.encoding || 'utf8',
              eol: doc.eol || '\n',
              bom: doc.bom === true,
            });
            this._cache.set(doc.id, {
              content: next,
              encoding: doc.encoding || 'utf8',
              eol: doc.eol || '\n',
              bom: doc.bom === true,
              styles: Array.isArray(prepared?.payload?.styles) ? prepared.payload.styles : [],
            });
          }
        }
      }
      if (item.defaultResearchDocId && this.manifest.docs[item.defaultResearchDocId]) {
        this.manifest.defaultResearchDocId = item.defaultResearchDocId;
      }
      if (!this.manifest.defaultResearchDocId) {
        this.manifest.defaultResearchDocId =
          this.manifest.researchDocs.find((docId) => this.manifest.docs[docId]) || null;
      }
      for (const binding of Array.isArray(item.volumeResearch) ? item.volumeResearch : []) {
        const volume = this.manifest.volumes.find(
          (entry) => entry.id === (volumeIdMap.get(binding.volumeId) || binding.volumeId)
        );
        if (volume && this.manifest.docs[binding.docId]) volume.researchDocId = binding.docId;
      }
      this.reorderStructure();
      this.touchManifest();
      await this.saveManifest();
    } catch (err) {
      for (const { entry, target } of plan) {
        try {
          await this.removeRestoredDocCopy(entry, target);
        } catch (_) {
          
        }
      }
      for (const { entry, target } of restoredAssetCopies) {
        try {
          await this.removeRestoredAssetCopy(entry, target);
        } catch (_) {
          
        }
      }
      this.manifest = snapshot;
      this._cache.clear();
      throw err;
    }
    
    let warning = '';
    try {
      await this.persistTrashRecords(records.filter((entry) => entry.id !== id));
      await this.purgeTrashFiles(item);
    } catch (err) {
      warning = `文档已恢复，但回收站记录清理失败：${err.message}`;
    }
    const noteTargets = new Map();
    for (const entry of entries) {
      if (!entry.note) continue;
      if (!noteTargets.has(entry.note.id)) noteTargets.set(entry.note.id, new Set());
      for (const docId of entry.researchDocIds || []) noteTargets.get(entry.note.id).add(docId);
    }
    for (const [noteId, targets] of noteTargets) {
      const note = this.manifest.notes.find((entry) => entry.id === noteId);
      if (!note) continue;
      for (const docId of targets) {
        const research = this.manifest.docs[docId];
        if (!research || research.type !== 'research') continue;
        try {
          await this.restoreNoteBacklink(note, research.id);
        } catch (err) {
          warning = `${warning ? `${warning} ` : ''}便签回链恢复失败：${err.message}`;
        }
      }
    }
    return {
      ...this.getPublicState(),
      restored: plan.map(({ entry, target }) => ({
        docId: entry.docId,
        title: entry.title,
        path: target,
        type: entry.type,
      })),
      skipped,
      renamed,
      warning: warning || '',
    };
  }

  async restoreNoteBacklink(note, researchDocId) {
    const research = this.manifest.docs[researchDocId];
    const noteDoc = this.manifest.docs[note.docId];
    if (!research || research.type !== 'research' || !noteDoc) return;
    const content = await this.readDocContent(research.id);
    if (content.includes(note.id)) return;
    const next = this.appendNoteLink(content, research, note, noteDoc);
    const prepared = await this.writeDocFile(research, next, {
      encoding: research.encoding || 'utf8',
      eol: research.eol || '\n',
      bom: research.bom === true,
    });
    research.wordCount = countWords(next);
    research.updatedAt = nowIso();
    this._cache.set(research.id, {
      content: next,
      encoding: research.encoding || 'utf8',
      eol: research.eol || '\n',
      bom: research.bom === true,
      styles: Array.isArray(prepared?.payload?.styles) ? prepared.payload.styles : [],
    });
  }

  async stageDocToTrash() {
    throw new Error('not implemented');
  }

  async removeDocOriginal() {
    throw new Error('not implemented');
  }

  async restoreDocCopy() {
    throw new Error('not implemented');
  }

  async removeRestoredDocCopy() {
    throw new Error('not implemented');
  }

  async docOriginalExists() {
    return false;
  }

  async removeTrashFile() {
    throw new Error('not implemented');
  }

  

  recoveryDir() {
    return path.join(this.metaDir, 'recovery');
  }

  async writeRecoveryDraft() {
    throw new Error('not implemented');
  }

  async readRecoveryRecords() {
    return [];
  }

  async clearRecoveryRecord() {
    throw new Error('not implemented');
  }

  async docSavedAt(doc) {
    return Date.parse(doc.updatedAt || '') || 0;
  }

  async clearRecovery(docId) {
    if (!docId) return { ok: true };
    try {
      await this.clearRecoveryRecord(docId);
    } catch (_) {
      
    }
    return { ok: true };
  }

  async listRecovery() {
    const records = await this.readRecoveryRecords();
    const drafts = [];
    for (const record of records) {
      if (!record || typeof record.content !== 'string' || !record.docId) continue;
      const doc = this.manifest.docs[record.docId];
      if (!doc) {
        drafts.push(this.publicRecoveryDraft(record, null, true));
        continue;
      }
      let currentContent;
      try {
        currentContent = await this.readDocContent(doc.id);
      } catch (_) {
        continue;
      }
      const currentHash = hashText(currentContent);
      if (currentHash === record.contentHash) {
        await this.clearRecovery(record.docId);
        continue;
      }
      if (record.savedHash && currentHash !== record.savedHash) {
        
        await this.clearRecovery(record.docId);
        continue;
      }
      if (!record.savedHash) {
        const savedAt = await this.docSavedAt(doc);
        const createdAt = Date.parse(record.createdAt || '') || 0;
        if (createdAt + 1000 < savedAt) {
          await this.clearRecovery(record.docId);
          continue;
        }
      }
      drafts.push(this.publicRecoveryDraft(record, currentContent, false));
    }
    drafts.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return { drafts };
  }

  publicRecoveryDraft(record, currentContent, missing) {
    const content = String(record.content || '');
    const lines = content.split('\n');
    const preview = lines
      .filter((line) => line.trim())
      .slice(0, 3)
      .join('\n')
      .slice(0, 240);
    let diffSummary = '';
    if (typeof currentContent === 'string') {
      const currentLines = currentContent.split('\n');
      const delta = lines.length - currentLines.length;
      diffSummary =
        delta === 0
          ? '行数与正式稿相同'
          : delta > 0
            ? `草稿比正式稿多 ${delta} 行`
            : `草稿比正式稿少 ${-delta} 行`;
    }
    return {
      docId: record.docId,
      title: record.title || posixBasename(record.path || '') || '未命名草稿',
      path: record.path || '',
      type: record.type || 'chapter',
      createdAt: record.createdAt || '',
      lineCount: lines.length,
      charCount: content.length,
      preview,
      diffSummary,
      missing,
      savedAt: record.savedAt || '',
    };
  }

  async readRecovery(docId) {
    const records = await this.readRecoveryRecords();
    const record = records.find((entry) => entry.docId === docId);
    if (!record) throw new Error('恢复草稿不存在或已被清理');
    return {
      docId: record.docId,
      content: record.content,
      title: record.title || '',
      path: record.path || '',
      type: record.type || 'chapter',
      eol: record.eol || '\n',
      encoding: record.encoding || 'utf8',
      bom: record.bom === true,
      createdAt: record.createdAt || '',
      missing: !this.manifest.docs[record.docId],
    };
  }

  async restoreRecoveryAsNew(docId) {
    const draft = await this.readRecovery(docId);
    const type = draft.type === 'note' ? 'note' : draft.type === 'research' ? 'research' : 'chapter';
    let doc = null;
    if (type === 'note') {
      const created = await this.createNote({ title: draft.title || '恢复的便签' });
      doc = created.doc;
      await this.writeDoc({
        docId: doc.id,
        content: draft.content,
        encoding: 'utf8',
        eol: '\n',
        bom: false,
      });
      const note = this.manifest.notes.find((entry) => entry.docId === doc.id);
      if (note) await this.updateNote({ noteId: note.id, title: draft.title || note.title });
    } else if (type === 'research') {
      doc = await this.createResearchDoc(draft.title || '恢复的资料文档');
      await this.writeDoc({
        docId: doc.id,
        content: draft.content,
        encoding: 'utf8',
        eol: '\n',
        bom: false,
      });
    } else {
      const originalDir = posixDirname(normalizeRel(draft.path || ''));
      const parent = originalDir && this.manifest.folders.includes(originalDir) ? originalDir : '';
      const baseName = posixBasename(draft.path || '') || `${draft.title || '恢复草稿'}.md`;
      const name = /\.(md|markdown|txt)$/i.test(baseName)
        ? baseName.replace(/\.(md|markdown|txt)$/i, '（恢复草稿）$&')
        : `${baseName}（恢复草稿）.md`;
      const created = await this.createDoc({
        parent,
        name,
        type: 'chapter',
        content: draft.content,
      });
      doc = created.doc;
    }
    await this.clearRecovery(docId);
    const saved = await this.readDoc(doc.id);
    return {
      doc: saved.doc,
      content: saved.content,
      newDocId: doc.id,
      state: this.getPublicState(),
    };
  }

  async createVersion(docId, { label, note = '', kind = 'named', contentOverride } = {}) {
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('文档不存在');
    const content = contentOverride !== undefined ? contentOverride : await this.readDocContent(docId);
    const revId = uid('rev');
    const meta = {
      id: revId,
      docId,
      label: String(label || '').trim() || `版本 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      note: String(note || '').slice(0, 500),
      kind,
      createdAt: nowIso(),
      wordCount: countWords(content),
      parentId: null,
    };
    await this.writeVersionFile(docId, revId, {
      ...meta,
      content,
      encoding: doc.encoding || 'utf8',
      eol: doc.eol || '\n',
      bom: doc.bom === true,
    });
    const list = this.manifest.versions[docId] || [];
    list.unshift(meta);
    if (kind === 'auto') {
      const autos = list.filter((v) => v.kind === 'auto');
      for (const old of autos.slice(20)) {
        list.splice(list.indexOf(old), 1);
      }
    }
    this.manifest.versions[docId] = list;
    this.touchManifest();
    await this.saveManifest();
    return { version: meta, versions: list };
  }

  async listVersions(docId) {
    if (!this.manifest.docs[docId]) throw new Error('文档不存在');
    return this.manifest.versions[docId] || [];
  }

  async getVersion(docId, revId) {
    const list = this.manifest.versions[docId] || [];
    const meta = list.find((v) => v.id === revId);
    if (!meta) throw new Error('版本不存在');
    const payload = await this.readVersionFile(docId, revId);
    return { ...meta, content: payload.content, encoding: payload.encoding, eol: payload.eol, bom: payload.bom };
  }

  async restoreVersion(docId, revId) {
    const version = await this.getVersion(docId, revId);
    const current = await this.readDocContent(docId);
    await this.createVersion(docId, {
      label: `恢复前自动保存 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      note: `恢复 ${version.label} 前保存的当前稿（不会被自动版本清理）`,
      kind: 'named',
      contentOverride: current,
    });
    await this.writeDoc({
      docId,
      content: version.content,
      encoding: version.encoding || 'utf8',
      eol: version.eol || '\n',
      bom: version.bom === true,
    });
    return { content: version.content, doc: this.publicDoc(this.manifest.docs[docId]) };
  }

  async externalDoc(docId) {
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('文档不存在');
    let data = null;
    try {
      data = await this.readDocFile(doc);
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTFOUND') throw err;
    }
    this.invalidate(docId);
    if (!data) {
      return { exists: false, doc: this.publicDoc(doc), content: null, hash: null };
    }
    return {
      exists: true,
      doc: this.publicDoc(doc),
      content: data.content,
      hash: hashText(data.content),
      encoding: data.encoding || 'utf8',
      eol: data.eol || '\n',
      bom: data.bom === true,
      styles: Array.isArray(data.styles) ? data.styles : [],
      sidecarWarnings: Array.isArray(data.sidecarWarnings) ? data.sidecarWarnings : [],
    };
  }

  async adoptExternalDoc(docId) {
    this.ensureWritable();
    const external = await this.externalDoc(docId);
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('文档不存在');
    if (!external.exists) throw new Error('外部文件已经不存在');
    doc.wordCount = countWords(external.content);
    doc.updatedAt = nowIso();
    doc.title = deriveTitle(external.content, posixBasename(doc.path));
    doc.encoding = external.encoding;
    doc.eol = external.eol;
    doc.bom = external.bom;
    if (doc.type === 'note') {
      const note = this.manifest.notes.find((n) => n.docId === doc.id);
      if (note) note.title = doc.title;
    }
    this._cache.set(docId, {
      content: external.content,
      encoding: external.encoding,
      eol: external.eol,
      bom: external.bom,
      styles: Array.isArray(external.styles) ? external.styles : [],
    });
    this.touchManifest();
    await this.saveManifest();
    return {
      ...external,
      doc: this.publicDoc(doc),
      state: this.getPublicState(),
      content: external.content,
    };
  }

  async readDocContent(docId) {
    const cached = this._cache.get(docId);
    if (cached) return cached.content;
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('文档不存在');
    const data = await this.readDocFile(doc);
    this._cache.set(docId, {
      content: data.content,
      encoding: data.encoding || 'utf8',
      eol: data.eol || '\n',
      bom: data.bom === true,
      styles: Array.isArray(data.styles) ? data.styles : [],
    });
    return data.content;
  }

  

  assetRoot() {
    return path.join(this.root, 'assets');
  }

  assetPhysicalPath(asset) {
    const rel = asset && asset._physicalRel ? asset._physicalRel : asset.path;
    return path.join(this.root, ...String(rel).split('/'));
  }

  assetById(id) {
    return (this.manifest.assets || []).find((asset) => asset.id === id) || null;
  }

  assetByPath(assetPath) {
    const rel = normalizeRel(assetPath);
    if (!rel) return null;
    return (this.manifest.assets || []).find((asset) => asset.path === rel) || null;
  }

  // Image refs inside a document always use the logical form assets/<docId>/<file>.
  // When an ancestor workspace is opened, documents from a nested workspace keep
  // their original nested docId, while the image file still lives in that nested
  // workspace's own assets/ folder. Look those files up without modifying either
  // workspace's manifest.
  nestedAssetBases() {
    if (this.type !== 'normal') return [];
    const bases = [];
    for (const folder of this.manifest.folders || []) {
      const rel = String(folder || '');
      if (!rel || !rel.endsWith('/assets')) continue;
      const parts = rel.split('/');
      if (parts[parts.length - 1] !== 'assets') continue;
      if (parts.some((part) => isHiddenName(part))) continue;
      bases.push(rel);
    }
    bases.sort(naturalCompare);
    return bases;
  }

  nestedAssetPhysicalRel(assetPath) {
    if (this.type !== 'normal') return null;
    let rel;
    try {
      rel = normalizeRel(assetPath);
    } catch (_) {
      return null;
    }
    if (!rel || !rel.startsWith('assets/')) return null;
    const rest = rel.slice('assets/'.length);
    if (!rest) return null;
    for (const base of this.nestedAssetBases()) {
      let physicalRel;
      try {
        physicalRel = normalizeRel(`${base}/${rest}`);
        if (!physicalRel) continue;
        const stat = fs.statSync(safeJoin(this.root, physicalRel));
        if (stat.isFile()) return { rel, physicalRel, stat };
      } catch (_) {
        // Not present in this nested workspace; try the next one.
      }
    }
    return null;
  }

  inheritedAssetMeta(assetRel, physicalRel, stat) {
    const key = `${stat.mtimeMs}:${stat.size}`;
    const cached = this._nestedAssetMetaCache.get(physicalRel);
    if (cached && cached.key === key) return { ...cached.meta };
    let mime = imageAssets.assetMimeFromPath(physicalRel) || 'application/octet-stream';
    let width = 0;
    let height = 0;
    let hash = '';
    try {
      const data = fs.readFileSync(safeJoin(this.root, physicalRel));
      const info = imageAssets.sniffImage(data);
      if (info) {
        mime = info.mime || mime;
        width = info.width || 0;
        height = info.height || 0;
      }
      hash = crypto.createHash('sha256').update(data).digest('hex');
    } catch (_) {
      // Keep extension-based MIME and stat size; reading later will surface real errors.
    }
    const meta = { mime, size: Number(stat.size) || 0, width, height, hash };
    this._nestedAssetMetaCache.set(physicalRel, { key, meta });
    return { ...meta };
  }

  inheritedAssetByPath(assetPath) {
    const found = this.nestedAssetPhysicalRel(assetPath);
    if (!found) return null;
    const meta = this.inheritedAssetMeta(found.rel, found.physicalRel, found.stat);
    return {
      id: `inherited:${found.physicalRel}`,
      docId: null,
      path: found.rel,
      name: posixBasename(found.rel),
      mime: meta.mime,
      size: meta.size,
      hash: meta.hash,
      width: meta.width,
      height: meta.height,
      createdAt: found.stat.mtime ? found.stat.mtime.toISOString() : nowIso(),
      _inherited: true,
      _physicalRel: found.physicalRel,
    };
  }

  resolveAssetRecord(assetPath) {
    return this.assetByPath(assetPath) || this.inheritedAssetByPath(assetPath);
  }

  resolveAsset(docPath, src) {
    const rel = imageRefs.resolveImagePath(docPath, src);
    if (!rel || !imageRefs.isWorkspaceAssetPath(rel)) return null;
    return { rel, asset: this.resolveAssetRecord(rel) };
  }

  assetUrl(assetPath) {
    const rel = normalizeRel(assetPath);
    if (!rel) return '';
    return `inkasset://asset/?ref=${encodeURIComponent(rel)}`;
  }

  async importImageBuffer({ docId, name = 'image.png', data } = {}) {
    this.ensureWritable();
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('请先打开要插入图片的文档');
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
    const { info, hash, fileName } = imageAssets.assetFileName(buffer, name);
    const logicalPath = normalizeRel(`assets/${doc.id}/${fileName}`);
    let asset = this.assetByPath(logicalPath);
    if (!asset) {
      asset = {
        id: uid('ast'),
        docId: doc.id,
        path: logicalPath,
        name: fileName,
        mime: info.mime,
        size: buffer.length,
        hash,
        width: info.width || 0,
        height: info.height || 0,
        createdAt: nowIso(),
      };
      await this.writeAssetFile(asset, buffer);
      try {
        this.manifest.assets.push(asset);
        this.touchManifest();
        await this.saveManifest();
      } catch (err) {
        this.manifest.assets = this.manifest.assets.filter((item) => item.id !== asset.id);
        try {
          await this.removeAssetOriginal(asset);
        } catch (_) {
          
        }
        throw err;
      }
    }
    return {
      asset: { ...asset },
      path: logicalPath,
      src: `/${logicalPath}`,
      stats: await this.assetStats(),
    };
  }

  async importImageFromPath({ docId, filePath } = {}) {
    if (typeof filePath !== 'string' || !filePath) throw new Error('图片路径为空');
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch (_) {
      throw new Error(`图片文件不存在：${filePath}`);
    }
    if (!stat.isFile()) throw new Error('选择的路径不是文件');
    if (stat.size > imageAssets.MAX_IMAGE_BYTES) {
      throw new Error(`图片超过 ${Math.round((imageAssets.MAX_IMAGE_BYTES / 1024 / 1024) * 10) / 10}MB 上限（当前 ${(stat.size / 1024 / 1024).toFixed(1)}MB）`);
    }
    const buffer = await fsp.readFile(filePath);
    return this.importImageBuffer({ docId, name: path.basename(filePath), data: buffer });
  }

  async readAssetById(id) {
    const asset = this.assetById(id);
    if (!asset) throw new Error('图片资产不存在或已被清理');
    const data = await this.readAssetFile(asset);
    return { asset: { ...asset }, data };
  }

  async readAssetByPath(assetPath) {
    const asset = this.resolveAssetRecord(assetPath);
    if (!asset) throw new Error(`图片资产不存在：${assetPath}`);
    const data = await this.readAssetFile(asset);
    if (asset._inherited) {
      const info = imageAssets.sniffImage(data);
      asset.size = data.length;
      if (info) {
        asset.mime = info.mime || asset.mime;
        asset.width = info.width || asset.width;
        asset.height = info.height || asset.height;
      }
    }
    return { asset: { ...asset }, data };
  }

  async readAssetDataUrl(assetPath) {
    const { asset, data } = await this.readAssetByPath(assetPath);
    return imageAssets.dataUrl(data, asset.mime);
  }

  async writeAssetFile(asset, buffer) {
    this.ensureWritable();
    const target = this.assetPhysicalPath(asset);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    await this.writeSelfTracked(asset.path, hash, () => atomicWriteFile(target, buffer));
  }

  async readAssetFile(asset) {
    const target = this.assetPhysicalPath(asset);
    return fsp.readFile(target);
  }

  async removeAssetOriginal(asset) {
    try {
      await fsp.unlink(this.assetPhysicalPath(asset));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async assetOriginalExists(asset) {
    try {
      return fs.existsSync(this.assetPhysicalPath(asset));
    } catch (_) {
      return false;
    }
  }

  async stageAssetToTrash(asset, batchId) {
    const from = this.assetPhysicalPath(asset);
    const stat = await fsp.stat(from);
    const trashRel = posixJoin(batchId, asset.path);
    const target = safeJoin(this.trashRoot(), trashRel);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(from, target);
    return { trashRel, size: stat.size };
  }

  async restoreAssetCopy(entry, targetPath) {
    const from = safeJoin(this.trashRoot(), entry.trashRel);
    const to = safeJoin(this.root, targetPath || entry.path);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(from, to);
  }

  async removeRestoredAssetCopy(entry, targetPath) {
    try {
      await fsp.unlink(safeJoin(this.root, targetPath || entry.path));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async removeTrashAssetFile(entry) {
    await this.removeTrashFile(entry.trashRel);
  }

  async assetReferencedByOtherDocs(assetPath, excludedDocIds = new Set()) {
    const needle = `/${assetPath}`;
    const needle2 = assetPath;
    for (const doc of this.allDocs()) {
      if (excludedDocIds.has(doc.id)) continue;
      let content;
      try {
        content = await this.readDocContent(doc.id);
      } catch (_) {
        continue;
      }
      if (content.includes(needle) || content.includes(needle2)) return true;
    }
    return false;
  }

  async uniqueAssetPath(assetPath) {
    const ext = posixExtname(assetPath);
    const stem = ext ? assetPath.slice(0, -ext.length) : assetPath;
    let candidate = assetPath;
    let n = 2;
    while (fs.existsSync(safeJoin(this.root, candidate)) || this.resolveAssetRecord(candidate)) {
      candidate = `${stem} (${n})${ext}`;
      n += 1;
    }
    return candidate;
  }

  async assetStats() {
    const assets = this.manifest.assets || [];
    // 没有图片资产时无需读取全部文档正文；这一步在打开大文件夹时可能触发全量 I/O。
    if (!assets.length) {
      return {
        count: 0,
        totalBytes: 0,
        missing: 0,
        referenced: 0,
        unused: 0,
        limitBytes: imageAssets.MAX_IMAGE_BYTES,
      };
    }
    let totalBytes = 0;
    let missing = 0;
    for (const asset of assets) {
      totalBytes += Number(asset.size) || 0;
      if (!(await this.assetOriginalExists(asset))) missing += 1;
    }
    const referenced = new Set();
    for (const doc of this.allDocs()) {
      let content;
      try {
        content = await this.readDocContent(doc.id);
      } catch (_) {
        continue;
      }
      for (const image of imageRefs.findImages(content)) {
        const rel = imageRefs.resolveImagePath(doc.path, image.src);
        if (rel && imageRefs.isWorkspaceAssetPath(rel)) referenced.add(rel);
      }
    }
    const assetPaths = new Set(assets.map((asset) => asset.path));
    const referencedCount = [...referenced].filter((rel) => assetPaths.has(rel)).length;
    return {
      count: assets.length,
      totalBytes,
      missing,
      referenced: referencedCount,
      unused: Math.max(0, assets.length - referencedCount),
      limitBytes: imageAssets.MAX_IMAGE_BYTES,
    };
  }

  async analyzeImages(docs) {
    const images = [];
    const missing = [];
    const seen = new Set();
    for (const doc of docs || []) {
      const content = typeof doc.content === 'string' ? doc.content : await this.readDocContent(doc.docId);
      for (const image of imageRefs.findImages(content)) {
        const rel = imageRefs.resolveImagePath(doc.path, image.src);
        const base = {
          docId: doc.docId || doc.id || null,
          docTitle: doc.title || '',
          docPath: doc.path || '',
          line: image.line,
          src: image.src,
          alt: image.alt || '',
          title: image.title || '',
        };
        if (!rel || !imageRefs.isWorkspaceAssetPath(rel)) {
          missing.push({ ...base, reason: 'outside-assets', message: '图片不在工作区 assets/ 内' });
          continue;
        }
        const asset = this.resolveAssetRecord(rel);
        if (!asset) {
          missing.push({ ...base, rel, reason: 'missing-meta', message: '工作区清单里没有这张图片的元数据' });
          continue;
        }
        if (!(await this.assetOriginalExists(asset))) {
          missing.push({ ...base, rel, reason: 'missing-file', message: '图片文件缺失' });
          continue;
        }
        if (!seen.has(rel)) {
          seen.add(rel);
          images.push({
            ...base,
            rel,
            assetId: asset.id,
            mime: asset.mime,
            size: asset.size,
            width: asset.width,
            height: asset.height,
          });
        }
      }
    }
    return {
      images,
      missing,
      count: images.length,
      totalBytes: images.reduce((sum, item) => sum + (Number(item.size) || 0), 0),
    };
  }

  async removeImageAsset({ assetPath, docId, trash = true } = {}) {
    this.ensureWritable();
    const asset = this.resolveAssetRecord(assetPath);
    if (!asset) throw new Error('图片资产不存在');
    if (asset._inherited) {
      throw new Error('这张图片属于子工作区，不能从上级工作区删除；请打开它所在的工作区再管理。');
    }
    if (await this.assetReferencedByOtherDocs(asset.path, new Set(docId ? [docId] : []))) {
      throw new Error('这张图片仍被其它文档引用，不能删除资产');
    }
    if (!trash) return { kept: true, asset: { ...asset } };
    const batchId = this.makeTrashId();
    const item = {
      id: batchId,
      version: 1,
      kind: 'asset',
      source: 'asset',
      label: asset.name || asset.path,
      path: asset.path,
      createdAt: nowIso(),
      deletedAt: nowIso(),
      folders: [],
      volumes: [],
      entries: [],
      assets: [],
    };
    const copy = await this.stageAssetToTrash(asset, batchId);
    item.assets.push({
      assetId: asset.id,
      docId: asset.docId || null,
      path: asset.path,
      name: asset.name || '',
      mime: asset.mime || '',
      size: asset.size || copy.size,
      hash: asset.hash || '',
      width: asset.width || 0,
      height: asset.height || 0,
      createdAt: asset.createdAt,
      trashRel: copy.trashRel,
    });
    const records = await this.readTrashRecords();
    try {
      await this.persistTrashRecords([item, ...records]);
      await this.removeAssetOriginal(asset);
      this.manifest.assets = this.manifest.assets.filter((entry) => entry.id !== asset.id);
      this.touchManifest();
      await this.saveManifest();
    } catch (err) {
      try {
        await this.restoreAssetCopy(item.assets[0], asset.path);
      } catch (_) {
        
      }
      try {
        await this.persistTrashRecords(records);
        await this.removeTrashAssetFile(item.assets[0]);
      } catch (_) {
        
      }
      throw err;
    }
    return { trashed: true, trashId: batchId, asset: { ...asset } };
  }

  async getExportDocs(scope, docId, options = {}) {
    if (scope === 'doc') {
      const doc = this.manifest.docs[docId];
      if (!doc) throw new Error('文档不存在');
      return [
        {
          docId: doc.id,
          title: doc.title,
          path: doc.path,
          content: await this.readDocContent(doc.id),
          type: doc.type,
        },
      ];
    }
    const chapters = this.chapterListSorted();
    let selected = chapters;
    if (scope === 'selected') {
      const ids = Array.isArray(options.docIds) ? [...new Set(options.docIds)] : [];
      if (!ids.length) throw new Error('请选择要导出的章节');
      const byId = new Map(chapters.map((doc) => [doc.id, doc]));
      for (const id of ids) if (!byId.has(id)) throw new Error('所选章节里有不存在的章节');
      selected = chapters.filter((doc) => ids.includes(doc.id));
    } else if (scope === 'volume') {
      const volumeId = options.volumeId;
      if (!volumeId) throw new Error('请选择要导出的分卷');
      selected = chapters.filter((doc) => (doc.volumeId || null) === volumeId);
    } else if (scope === 'folder') {
      const folder = normalizeRel(options.folderPath || '');
      if (!folder) throw new Error('请选择要导出的文件夹');
      selected = chapters.filter((doc) => doc.path === folder || doc.path.startsWith(`${folder}/`));
    } else if (scope === 'all') {
      selected = chapters;
    }
    const result = [];
    for (const doc of selected) {
      result.push({
        docId: doc.id,
        title: doc.title,
        path: doc.path,
        content: await this.readDocContent(doc.id),
        type: doc.type,
        volumeId: doc.volumeId || null,
      });
    }
    if (options.includeResearch) {
      const volumeIds = new Set(result.map((doc) => doc.volumeId).filter(Boolean));
      const researchIds = new Set();
      for (const volumeId of volumeIds) {
        const volume = this.manifest.volumes.find((item) => item.id === volumeId);
        if (volume?.researchDocId && this.manifest.docs[volume.researchDocId]) {
          researchIds.add(volume.researchDocId);
        }
      }
      if (this.manifest.defaultResearchDocId) researchIds.add(this.manifest.defaultResearchDocId);
      if (scope === 'all' || scope === 'book') {
        for (const id of this.manifest.researchDocs) researchIds.add(id);
      }
      for (const id of researchIds) {
        const doc = this.manifest.docs[id];
        if (!doc || doc.type !== 'research') continue;
        result.push({
          docId: doc.id,
          title: doc.title,
          path: doc.path,
          content: await this.readDocContent(doc.id),
          type: doc.type,
          volumeId: null,
        });
      }
    }
    if (options.includeNotes) {
      const sourceIds = new Set(selected.map((doc) => doc.id));
      const noteDocIds = new Set();
      for (const note of this.manifest.notes) {
        if (note.sourceDocId && sourceIds.has(note.sourceDocId)) noteDocIds.add(note.docId);
      }
      for (const id of noteDocIds) {
        const doc = this.manifest.docs[id];
        if (!doc || doc.type !== 'note') continue;
        result.push({
          docId: doc.id,
          title: doc.title,
          path: doc.path,
          content: await this.readDocContent(doc.id),
          type: doc.type,
          volumeId: null,
        });
      }
    }
    return result;
  }

  async search({ query, options = {}, offset = 0, limit = 100 }) {
    const started = Date.now();
    const q = String(query || '').trim();
    if (!q) return { hits: [], total: 0, hasMore: false, elapsed: 0 };
    const caseSensitive = options.caseSensitive === true;
    const regexMode = options.regex === true;
    const wholeWord = options.wholeWord === true;
    const scope = options.scope || 'all';
    const includeMeta = options.includeMeta === true;
    const flags = caseSensitive ? 'g' : 'gi';
    let re;
    try {
      re = regexMode
        ? new RegExp(q, flags)
        : new RegExp(
            wholeWord
              ? `(?<![A-Za-z0-9_])${escapeRegExp(q)}(?![A-Za-z0-9_])`
              : escapeRegExp(q),
            flags
          );
    } catch (err) {
      throw new Error(`搜索表达式无效：${err.message}`);
    }
    const hits = [];
    const maxCollect = 20000;
    const docs = this.allDocs()
      .filter((doc) => {
        if (scope === 'chapters') return doc.type === 'chapter';
        if (scope === 'research') return doc.type === 'research';
        if (scope === 'notes') return doc.type === 'note';
        return true;
      })
      .sort(sortDocs);
    for (const doc of docs) {
      let content;
      try {
        content = await this.readDocContent(doc.id);
      } catch (_) {
        continue;
      }
      const haystack = includeMeta ? content : stripInkComments(content);
      const titleHit = q && doc.title.toLocaleLowerCase().includes(q.toLocaleLowerCase());
      if (titleHit) {
        hits.push({
          type: 'title',
          docId: doc.id,
          docTitle: doc.title,
          docPath: doc.path,
          docType: doc.type,
          line: 0,
          column: 0,
          before: '',
          match: doc.title,
          after: '',
        });
      }
      const lines = haystack.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (!line) continue;
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line))) {
          if (!m[0]) break;
          const start = Math.max(0, m.index - 40);
          const end = Math.min(line.length, m.index + m[0].length + 52);
          hits.push({
            type: 'text',
            docId: doc.id,
            docTitle: doc.title,
            docPath: doc.path,
            docType: doc.type,
            line: i + 1,
            column: m.index + 1,
            before: line.slice(start, m.index),
            match: m[0],
            after: line.slice(m.index + m[0].length, end),
          });
          if (hits.length >= maxCollect) break;
          if (re.lastIndex === m.index) re.lastIndex += 1;
        }
        if (hits.length >= maxCollect) break;
      }
      if (hits.length >= maxCollect) break;
    }
    const truncated = hits.length >= maxCollect;
    const qLower = q.toLocaleLowerCase();
    const includeEntities = scope === 'all' || scope === 'research';
    for (const entity of includeEntities ? this.manifest.library.entities : []) {
      if (entity.status === 'merged') continue;
      const surfaces = [entity.canonical, ...(entity.aliases || []), entity.description || ''];
      if (surfaces.some((s) => String(s).toLocaleLowerCase().includes(qLower))) {
        hits.unshift({
          type: 'entity',
          entityId: entity.id,
          docId: null,
          docTitle: entity.canonical,
          docPath: '资料词典',
          docType: 'entity',
          line: 0,
          column: 0,
          before: '',
          match: entity.canonical,
          after: entity.description || (entity.aliases || []).join(' / '),
        });
      }
    }
    const total = hits.length;
    return {
      hits: hits.slice(offset, offset + Math.min(200, Math.max(1, limit))),
      total,
      hasMore: offset + limit < total,
      truncated,
      elapsed: Date.now() - started,
    };
  }

  async buildDocumentBundlePayload(doc) {
    const data = await this.readDocFile(doc);
    const split = sidecar.splitContent(data.content);
    const old = await this.readSidecarPayload(doc);
    const keys = new Set(split.markers.map((marker) => sidecar.markerKey(marker)));
    const carried = (old.payload?.markers || []).filter(
      (marker) => marker && marker.raw && !keys.has(sidecar.markerKey(marker))
    );
    const payload = sidecar.buildPayload(doc.id, split.clean, [...split.markers, ...carried]);
    const assets = [];
    const seen = new Set();
    for (const image of imageRefs.findImages(data.content)) {
      const rel = imageRefs.resolveImagePath(doc.path, image.src);
      if (!rel) continue;
      const asset = this.resolveAssetRecord(rel);
      if (!asset || seen.has(asset.id)) continue;
      seen.add(asset.id);
      try {
        assets.push({
          name: String(asset.path).replace(/^assets\//, ''),
          data: await this.readAssetFile(asset),
        });
      } catch (_) {
        
      }
    }
    return {
      file: posixBasename(doc.path) || `${doc.title || 'document'}.md`,
      path: doc.path,
      content: split.clean,
      sidecar: payload.markers.length ? payload : null,
      assets,
      doc: { title: doc.title, type: doc.type, path: doc.path },
    };
  }

  async exportDocumentBundle(docId, outPath, options = {}) {
    const doc = this.manifest.docs[docId];
    if (!doc) throw new Error('文档不存在');
    const item = await this.buildDocumentBundlePayload(doc);
    const result = await bundle.createDocumentBundle({
      outPath,
      mainFile: item.file,
      mainContent: item.content,
      sidecar: item.sidecar,
      assets: item.assets,
      meta: {
        doc: item.doc,
        source: { app: 'MoCoWord', workspace: this.type },
      },
    });
    return { ...result, doc: this.publicDoc(doc) };
  }

  async exportCollectionBundle(docId, outPath, options = {}) {
    const mainDoc = this.manifest.docs[docId];
    if (!mainDoc) throw new Error('文档不存在');
    const mainItem = await this.buildDocumentBundlePayload(mainDoc);
    const researchDocs = this.manifest.researchDocs
      .map((id) => this.manifest.docs[id])
      .filter((doc) => doc && doc.id !== mainDoc.id)
      .sort((a, b) => naturalCompare(a.path || '', b.path || ''));
    const extraDocuments = [];
    for (const doc of researchDocs) {
      const item = await this.buildDocumentBundlePayload(doc);
      let file = normalizeRel(doc.path) || `资料/${item.file}`;
      if (!file || file.startsWith('/') || file.split('/').includes('..')) file = `资料/${item.file}`;
      extraDocuments.push({
        file,
        content: item.content,
        sidecar: item.sidecar,
        assets: item.assets,
        doc: item.doc,
      });
    }
    const result = await bundle.createDocumentBundle({
      outPath,
      mainFile: mainItem.file,
      mainContent: mainItem.content,
      sidecar: mainItem.sidecar,
      assets: mainItem.assets,
      extraDocuments,
      meta: {
        doc: mainItem.doc,
        collection: {
          title: this.manifest.title || mainDoc.title || '资料集',
          documentCount: extraDocuments.length + 1,
        },
        source: { app: 'MoCoWord', workspace: this.type },
      },
    });
    return { ...result, doc: this.publicDoc(mainDoc), documentCount: extraDocuments.length + 1 };
  }

  async importDocumentBundle(filePath, options = {}) {
    this.ensureWritable();
    const parsed = await bundle.readDocumentBundle(filePath);
    if (Array.isArray(parsed.documents) && parsed.documents.length > 1) {
      const results = [];
      for (const item of parsed.documents) {
        const docMeta = item.doc || {};
        const sub = {
          mainFile: posixBasename(item.file) || parsed.mainFile,
          mainContent: item.content || '',
          sidecar: item.sidecar || null,
          assets: item.assets || [],
          metadata: {
            ...parsed.metadata,
            doc: { ...(parsed.metadata?.doc || {}), ...docMeta },
          },
        };
        const opts = { ...options };
        if (item.isMain !== true && docMeta.type === 'research') {
          opts.parent = '资料';
          opts.type = 'research';
        }
        results.push(await this._importParsedDocumentBundle(sub, opts));
      }
      const warnings = [];
      for (const result of results) {
        for (const warning of result.warnings || []) {
          const found = warnings.find((entry) => entry.code === warning.code);
          if (found) found.count += Number(warning.count) || 0;
          else warnings.push({ ...warning });
        }
      }
      return {
        doc: results[0]?.doc || null,
        docs: results.map((result) => result.doc),
        state: this.getPublicState(),
        warnings,
        assets: results.reduce((sum, result) => sum + (Number(result.assets) || 0), 0),
        merged: results.every((result) => result.merged === true),
        collection: true,
      };
    }
    return this._importParsedDocumentBundle(parsed, options);
  }

  async _importParsedDocumentBundle(parsed, { parent = '', type = null, merge = false, mergeSuffix = '' } = {}) {
    const declaredType = parsed.metadata?.doc?.type;
    const docType = type || (declaredType === 'research' ? 'research' : declaredType === 'note' ? 'note' : 'chapter');
    const name = sanitizeEntryName(parsed.mainFile || '导入文档.md', { isFile: true }) || '导入文档.md';
    const targetParent =
      parent === null || parent === undefined
        ? docType === 'research'
          ? '资料'
          : docType === 'note'
            ? '便签'
            : this.manifest.volumes.length
              ? this.volumeFolder(this.manifest.volumes[0])
              : ''
        : parent;
    const appendUnplaced = async (doc, unplacedMarkers) => {
      if (!unplacedMarkers.length) return;
      const meta = this.manifest.docs[doc.id];
      const old = await this.readSidecarPayload(meta);
      const payload = old.payload || {
        version: sidecar.SIDECAR_VERSION,
        docId: doc.id,
        markers: [],
      };
      const known = new Set((payload.markers || []).map((marker) => sidecar.markerKey(marker)));
      for (const marker of unplacedMarkers) {
        if (known.has(sidecar.markerKey(marker))) continue;
        payload.markers.push({ ...marker, unplaced: true });
      }
      payload.updatedAt = new Date().toISOString();
      await this.writeSidecarRaw(meta, await this.encodeSidecar(payload, meta));
    };
    let mergeTarget = null;
    if (merge === true) {
      const wantedPath = String(parsed.metadata?.doc?.path || '').trim();
      const wantedTitle = String(parsed.metadata?.doc?.title || '').trim();
      const fallbackTitle = deriveTitle(parsed.mainContent || '', name);
      if (wantedPath) mergeTarget = this.findDocByPath(wantedPath) || null;
      if (!mergeTarget) {
        mergeTarget =
          this.allDocs().find(
            (doc) =>
              doc.type === docType &&
              ((wantedTitle && doc.title === wantedTitle) || (fallbackTitle && doc.title === fallbackTitle))
          ) || null;
      }
    }
    if (mergeTarget) {
      const doc = mergeTarget;
      const taken = new Set(
        (this.manifest.assets || [])
          .filter((asset) => asset.docId === doc.id)
          .map((asset) => assetDisplayName(asset.name || posixBasename(asset.path)))
      );
      const replacements = [];
      const failedAssets = [];
      let importedAssets = 0;
      for (const asset of parsed.assets) {
        const original = assetDisplayName(posixBasename(String(asset.name || 'image.png')));
        try {
          const unique = uniqueMergeAssetName(original, taken, mergeSuffix);
          taken.add(unique);
          const imported = await this.importImageBuffer({ docId: doc.id, name: unique, data: asset.data });
          importedAssets += 1;
          const rel = String(asset.name || '').replace(/^assets\//, '');
          if (!rel) continue;
          replacements.push([`/assets/${rel}`, `/${imported.path}`]);
          replacements.push([`assets/${rel}`, imported.path]);
        } catch (_) {
          failedAssets.push(original);
        }
      }
      replacements.sort((a, b) => b[0].length - a[0].length);
      let incoming = parsed.mainContent || '';
      for (const [from, to] of replacements) {
        if (!from) continue;
        incoming = incoming.split(from).join(to);
      }
      const existing = (await this.readDocFile(doc)).content;
      const oldSide = await this.readSidecarPayload(doc);
      const usedIds = new Set();
      for (const text of [existing, ...(oldSide.payload?.markers || []).map((marker) => marker.raw)]) {
        for (const m of String(text || '').matchAll(/"id"\s*:\s*"([^"]+)"/g)) usedIds.add(m[1]);
      }
      incoming = incoming.replace(
        /<!--\s*ink:[A-Za-z0-9_.-]+\s+\{[\s\S]*?\}\s*-->/g,
        (raw) => rekeyMarkerRaw(raw, usedIds)
      );
      let unplacedMarkers = [];
      if (parsed.sidecar && Array.isArray(parsed.sidecar.markers) && parsed.sidecar.markers.length) {
        const payload = {
          ...parsed.sidecar,
          markers: parsed.sidecar.markers.map((marker) => ({
            ...marker,
            raw: rekeyMarkerRaw(marker.raw, usedIds),
          })),
        };
        const applied = sidecar.applyToText(incoming, payload, { docTitle: doc.title });
        incoming = applied.content;
        unplacedMarkers = applied.unplaced;
      }
      const mergedContent = `${existing.replace(/\s+$/, '')}\n\n---\n\n${incoming.replace(/^\s+/, '')}\n`;
      const saved = await this.writeDoc({
        docId: doc.id,
        content: mergedContent,
        encoding: doc.encoding || 'utf8',
        eol: doc.eol || '\n',
        bom: doc.bom === true,
      });
      const warnings = [];
      if (failedAssets.length) warnings.push({ code: 'asset-failed', count: failedAssets.length });
      if (unplacedMarkers.length) warnings.push({ code: 'sidecar-unplaced', count: unplacedMarkers.length });
      await appendUnplaced(doc, unplacedMarkers);
      return {
        doc: saved.doc,
        state: this.getPublicState(),
        warnings,
        assets: importedAssets,
        merged: true,
      };
    }
    const created = await this.createDoc({
      parent: targetParent,
      name,
      type: docType,
      content: parsed.mainContent || '',
    });
    const doc = created.doc;
    const replacements = [];
    const failedAssets = [];
    let importedAssets = 0;
    for (const asset of parsed.assets) {
      try {
        const imported = await this.importImageBuffer({
          docId: doc.id,
          name: posixBasename(String(asset.name || 'image.png')),
          data: asset.data,
        });
        importedAssets += 1;
        const rel = String(asset.name || '').replace(/^assets\//, '');
        if (!rel) continue;
        replacements.push([`/assets/${rel}`, `/${imported.path}`]);
        replacements.push([`assets/${rel}`, imported.path]);
      } catch (_) {
        failedAssets.push(posixBasename(String(asset.name || 'image.png')));
      }
    }
    replacements.sort((a, b) => b[0].length - a[0].length);
    let content = parsed.mainContent || '';
    for (const [from, to] of replacements) {
      if (!from) continue;
      content = content.split(from).join(to);
    }
    let warnings = [];
    let unplacedMarkers = [];
    if (failedAssets.length) warnings.push({ code: 'asset-failed', count: failedAssets.length });
    if (parsed.sidecar && Array.isArray(parsed.sidecar.markers) && parsed.sidecar.markers.length) {
      const applied = sidecar.applyToText(content, parsed.sidecar, { docTitle: doc.title });
      content = applied.content;
      unplacedMarkers = applied.unplaced;
      if (applied.unplaced.length) {
        warnings.push({ code: 'sidecar-unplaced', count: applied.unplaced.length });
      }
    }
    const saved = await this.writeDoc({
      docId: doc.id,
      content,
      encoding: 'utf8',
      eol: '\n',
      bom: false,
    });
    await appendUnplaced(doc, unplacedMarkers);
    return {
      doc: saved.doc,
      state: this.getPublicState(),
      warnings,
      assets: importedAssets,
      merged: false,
    };
  }

  async copyDirectoryToBackup(targetRoot, sourceRoot, filter) {
    await fsp.mkdir(targetRoot, { recursive: true });
    await fsp.cp(sourceRoot, targetRoot, {
      recursive: true,
      force: true,
      filter: filter || (() => true),
    });
  }

  async backupTo(parentDir, options = {}) {
    let keep = Number(options.keepGenerations);
    if (!Number.isFinite(keep)) {
      try {
        const settings = await this.settingsStore?.load();
        keep = Number(settings?.backup?.keepGenerations) || 3;
      } catch (_) {
        keep = 3;
      }
    }
    const result = await backupService.createBackup(this, parentDir, {
      keepGenerations: keep,
    });
    return {
      ...result,
      plaintext: this.type === 'normal',
      verified: true,
    };
  }

  async listBackups(parentDirs = []) {
    const dirs = [...new Set([...(parentDirs || []), path.dirname(this.root)].filter(Boolean))];
    const out = [];
    for (const dir of dirs) {
      try {
        const currentBroker = this.broker || getKeyBroker();
        out.push(
          ...(await backupService.scanBackups(dir, {
            broker: currentBroker,
            keyHandle: this.type === 'vault' ? this.keyHandle : null,
            header: this.type === 'vault' ? this.header : null,
          }))
        );
      } catch (_) {
        
      }
    }
    const seen = new Set();
    return out
      .filter((item) => {
        if (path.resolve(item.path) === path.resolve(this.root)) return false;
        if (seen.has(item.path)) return false;
        seen.add(item.path);
        return true;
      })
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
}

class NormalWorkspace extends BaseWorkspace {
  constructor(root, settingsStore, manifest, options = {}) {
    super(root, settingsStore, manifest, options);
    this.type = 'normal';
  }

  static isVault(root) {
    return fs.existsSync(path.join(root, '.inkwell', 'vault.json'));
  }

  async saveManifest() {
    if (this.readOnly) {
      const err = new Error('只读备份不能写入项目清单');
      err.code = 'read-only';
      throw err;
    }
    await fsp.mkdir(this.metaDir, { recursive: true });
    await ensureMetaReadme(this.metaDir, this.externalMeta ? 'external' : 'workspace');
    if (this.externalMeta) this.manifest.sourceRoot = this.root;
    const text = JSON.stringify(this.manifest, null, 2);
    const manifestFile = path.join(this.metaDir, 'project.json');
    const manifestRel = path.relative(this.root, manifestFile);
    const trackedRel =
      manifestRel && !manifestRel.startsWith('..') && !path.isAbsolute(manifestRel)
        ? normalizeRel(manifestRel)
        : '';
    const hash = crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
    if (trackedRel) {
      await this.writeSelfTracked(trackedRel, hash, () => atomicWriteFile(manifestFile, text));
    } else {
      await atomicWriteFile(manifestFile, text);
    }
    this._dirtyManifest = false;
  }

  // 文件被外部移动到另一个文件夹后，资料目录会随文件夹变化。这里扫描同级的
  // 外部资料缓存目录以及最近工作区的 .inkwell，按内容指纹把原文档（旁车、版本、
  // 图片资产、资料库引用）一起接过来。
  async findMovedDocumentSource(hash) {
    if (!this.externalMeta || !hash) return null;
    const metaRoot = path.dirname(this.metaDir);
    const rootByMetaName = new Map();
    const recentRoots = [];
    try {
      const settings = await this.settingsStore?.load();
      for (const recent of settings?.recents || []) {
        if (!recent || !recent.path || (recent.type && recent.type !== 'normal')) continue;
        if (!recentRoots.includes(recent.path)) recentRoots.push(recent.path);
        const dir = metaStorage.metaDirForFolder(recent.path, metaRoot);
        rootByMetaName.set(path.basename(dir), recent.path);
      }
    } catch (_) {
      
    }
    const selfRoot = path.resolve(this.root).toLowerCase();
    const seenMetaDirs = new Set([path.resolve(this.metaDir)]);
    const candidates = [];
    const inspectMetaDir = async (metaDir, oldRootFallback = '') => {
      const resolved = path.resolve(metaDir);
      if (seenMetaDirs.has(resolved)) return;
      seenMetaDirs.add(resolved);
      let manifest = null;
      try {
        manifest = JSON.parse(await fsp.readFile(path.join(resolved, 'project.json'), 'utf8'));
      } catch (_) {
        return;
      }
      const oldRoot = String(manifest?.sourceRoot || oldRootFallback || '');
      if (!oldRoot || path.resolve(oldRoot).toLowerCase() === selfRoot) return;
      for (const item of Object.values(manifest?.docs && typeof manifest.docs === 'object' ? manifest.docs : {})) {
        if (!item || item.contentHash !== hash) continue;
        candidates.push({
          manifest,
          oldRoot,
          doc: item,
          metaDir: resolved,
          updatedAt: String(manifest.updatedAt || item.updatedAt || ''),
        });
      }
    };
    let entries = [];
    try {
      entries = await fsp.readdir(metaRoot, { withFileTypes: true });
    } catch (_) {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      await inspectMetaDir(path.join(metaRoot, entry.name), rootByMetaName.get(entry.name) || '');
    }
    for (const recentRoot of recentRoots) {
      await inspectMetaDir(path.join(recentRoot, '.inkwell'), recentRoot);
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const candidate of candidates) {
      try {
        const oldAbs = safeJoin(candidate.oldRoot, candidate.doc.path);
        if (fs.existsSync(oldAbs)) continue;
      } catch (_) {
        // 旧路径不可解析时不再作为已移动候选。
        continue;
      }
      return candidate;
    }
    return null;
  }

  async adoptMovedDocument(source, rel, hash) {
    const oldDoc = source?.doc;
    if (!oldDoc?.id || this.manifest.docs[oldDoc.id]) return false;
    const type = ['chapter', 'research', 'note'].includes(oldDoc.type) ? oldDoc.type : 'chapter';
    const doc = {
      ...oldDoc,
      id: oldDoc.id,
      path: rel,
      type,
      volumeId: null,
      updatedAt: nowIso(),
      indexed: false,
      contentHash: hash,
    };
    const oldStem = posixBasename(oldDoc.path || '').replace(/\.[^.]+$/, '');
    if (!doc.title || doc.title === oldStem) doc.title = deriveTitle('', posixBasename(rel));
    if (type === 'chapter') doc.volumeId = this.ensureVolumeForPath(rel).id;

    try {
      const sidecarRaw = await fsp.readFile(
        path.join(source.metaDir, 'sidecar', `${oldDoc.id}.json`),
        'utf8'
      );
      await fsp.mkdir(this.sidecarDir(), { recursive: true });
      await atomicWriteFile(path.join(this.sidecarDir(), `${oldDoc.id}.json`), sidecarRaw);
    } catch (_) {
      
    }

    const oldVersions = Array.isArray(source.manifest.versions?.[oldDoc.id])
      ? source.manifest.versions[oldDoc.id]
      : [];
    if (oldVersions.length) {
      try {
        await fsp.cp(
          path.join(source.metaDir, 'versions', oldDoc.id),
          path.join(this.metaDir, 'versions', oldDoc.id),
          { recursive: true, force: true }
        );
        this.manifest.versions[oldDoc.id] = oldVersions;
      } catch (_) {
        
      }
    }

    for (const asset of Array.isArray(source.manifest.assets) ? source.manifest.assets : []) {
      if (!asset || asset.docId !== oldDoc.id || !asset.path || asset.path.split('/').includes('..')) continue;
      try {
        const data = await fsp.readFile(safeJoin(source.oldRoot, asset.path));
        const target = safeJoin(this.root, asset.path);
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await atomicWriteFile(target, data);
        if (!this.manifest.assets.some((entry) => entry.id === asset.id)) {
          this.manifest.assets.push({ ...asset });
        }
      } catch (_) {
        
      }
    }

    const oldLibrary = source.manifest.library || { entities: [], mentions: [] };
    const mentions = (oldLibrary.mentions || []).filter(
      (mention) =>
        mention &&
        (mention.docId === oldDoc.id ||
          mention.source?.docId === oldDoc.id ||
          mention.researchDocId === oldDoc.id)
    );
    const entityIds = new Set(mentions.map((mention) => mention.entityId).filter(Boolean));
    for (const entity of oldLibrary.entities || []) {
      if (!entity || (!entityIds.has(entity.id) && entity.scopeOwnerId !== oldDoc.id)) continue;
      if (!this.manifest.library.entities.some((entry) => entry.id === entity.id)) {
        this.manifest.library.entities.push({ ...entity });
      }
    }
    for (const mention of mentions) {
      if (!this.manifest.library.mentions.some((entry) => entry.id === mention.id)) {
        this.manifest.library.mentions.push({ ...mention });
      }
    }

    if (type === 'research') {
      if (!this.manifest.researchDocs.includes(doc.id)) this.manifest.researchDocs.push(doc.id);
      if (!this.manifest.defaultResearchDocId) this.manifest.defaultResearchDocId = doc.id;
    }
    if (type === 'note') {
      const oldNote = (source.manifest.notes || []).find((note) => note && note.docId === oldDoc.id);
      if (oldNote && !this.manifest.notes.some((note) => note.id === oldNote.id)) {
        this.manifest.notes.push({ ...oldNote });
      }
    }
    this.manifest.docs[doc.id] = doc;
    this.addFoldersForPath(rel);
    this.reorderStructure();
    this.touchManifest();
    return true;
  }

  async open({ readOnly = false, quickFile = null } = {}) {
    this.readOnly = readOnly === true;
    this.quickRel = '';
    await fsp.mkdir(this.root, { recursive: true });
    const manifestPath = path.join(this.metaDir, 'project.json');
    let raw = null;
    try {
      raw = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
    } catch (_) {
      raw = null;
    }
    this.manifest = normalizeManifest(raw, path.basename(this.root));
    if (!this.manifest.title || this.manifest.title === '未命名文档集') {
      this.manifest.title = path.basename(this.root);
    }
    this.name = this.manifest.title;
    if (quickFile) {
      const abs = path.resolve(quickFile);
      const relRaw = path.relative(this.root, abs);
      if (relRaw && !relRaw.startsWith('..') && !path.isAbsolute(relRaw)) {
        const rel = normalizeRel(relRaw);
        const visiblePath = rel.split('/').every((part) => !isHiddenName(part));
        let quickTypeAllowed = isTextFile(posixBasename(rel));
        if (!quickTypeAllowed) {
          try {
            const quickSettings = await this.settingsStore?.load();
            quickTypeAllowed =
              quickSettings?.fileAssociations?.code === true &&
              CODE_EXTS.has(path.extname(rel).toLowerCase());
          } catch (_) {
            // 设置读取失败时仍允许快速打开 .md / .markdown / .txt。
          }
        }
        if (visiblePath && quickTypeAllowed) {
          let existing = this.findDocByPath(rel);
          if (!existing) {
            let adopted = false;
            if (this.externalMeta) {
              try {
                const buffer = await fsp.readFile(abs);
                const hash = crypto.createHash('sha256').update(buffer).digest('hex');
                const source = await this.findMovedDocumentSource(hash);
                if (source) adopted = await this.adoptMovedDocument(source, rel, hash);
              } catch (_) {
                adopted = false;
              }
            }
            existing = this.findDocByPath(rel);
            if (!existing && !adopted) {
              let type = 'chapter';
              if (rel.startsWith('资料/')) type = 'research';
              else if (rel.startsWith('便签/')) type = 'note';
              let updatedAt = nowIso();
              try {
                const stat = await fsp.stat(abs);
                updatedAt = stat.mtime.toISOString();
              } catch (_) {
                // 文件可能在读取 stat 前被移走，保留默认时间即可。
              }
              const doc = {
                id: uid('doc'),
                path: rel,
                title: deriveTitle('', posixBasename(rel)),
                type,
                volumeId: null,
                order: Object.keys(this.manifest.docs).length + 1,
                createdAt: nowIso(),
                updatedAt,
                wordCount: 0,
                indexed: false,
                lastAutoVersionAt: 0,
              };
              if (type === 'chapter') {
                const volume = this.ensureVolumeForPath(rel);
                doc.volumeId = volume.id;
              }
              this.manifest.docs[doc.id] = doc;
              if (type === 'research' && !this.manifest.researchDocs.includes(doc.id)) {
                this.manifest.researchDocs.push(doc.id);
                if (!this.manifest.defaultResearchDocId) this.manifest.defaultResearchDocId = doc.id;
              }
            }
          }
          this.quickRel = rel;
          return this;
        }
      }
    }
    await this.reconcile();
    if (!this.readOnly) {
      await this.saveManifest();
      try {
        await this.maintainTrash();
      } catch (_) {
        
      }
    }
    return this;
  }

  async reconcile() {
    const files = [];
    const folders = [];
    let extraExts = null;
    try {
      const settings = await this.settingsStore?.load();
      if (settings?.fileAssociations?.code) extraExts = CODE_EXTS;
    } catch (_) {
      
    }
    const walk = async (dir, rel = '', depth = 0) => {
      if (depth > 10) return;
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch (_) {
        return;
      }
      for (const entry of entries) {
        if (isHiddenName(entry.name)) continue;
        const abs = path.join(dir, entry.name);
        const nextRel = normalizeRel(rel ? `${rel}/${entry.name}` : entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          folders.push(nextRel);
          await walk(abs, nextRel, depth + 1);
        } else if (entry.isFile() && isTextFile(entry.name, extraExts)) {
          files.push(nextRel);
        }
      }
    };
    await walk(this.root);

    
    
    const skippedAnnotationFiles = await this.mergePairedAnnotationFiles(files);
    const effectiveFiles = skippedAnnotationFiles.size ? files.filter((rel) => !skippedAnnotationFiles.has(rel)) : files;
    const byPath = new Map(this.allDocs().map((doc) => [doc.path, doc]));
    const fileSet = new Set(effectiveFiles);
    const adoptedByPath = new Map();
    const adoptedDocIds = new Set();
    const movedPathMap = new Map();
    // 外部改名/移动时先按内容指纹把新路径接回原 docId，保证旁车批注、版本、
    // 图片资产与资料库引用不中断。
    const missingHashedDocs = this.allDocs().filter(
      (doc) => !fileSet.has(doc.path) && typeof doc.contentHash === 'string' && doc.contentHash.length >= 32
    );
    const newFilePaths = effectiveFiles.filter((rel) => !byPath.has(rel));
    if (missingHashedDocs.length && newFilePaths.length) {
      const hashToDocs = new Map();
      for (const doc of missingHashedDocs) {
        const list = hashToDocs.get(doc.contentHash) || [];
        list.push(doc);
        hashToDocs.set(doc.contentHash, list);
      }
      const fileHashes = new Map();
      let hashCursor = 0;
      const hashWorkers = Array.from({ length: Math.min(16, newFilePaths.length) }, async () => {
        while (hashCursor < newFilePaths.length) {
          const rel = newFilePaths[hashCursor];
          hashCursor += 1;
          try {
            const buffer = await fsp.readFile(safeJoin(this.root, rel));
            fileHashes.set(rel, crypto.createHash('sha256').update(buffer).digest('hex'));
          } catch (_) {
            // 扫描期间被移走的文件留待下一轮扫描。
          }
        }
      });
      await Promise.all(hashWorkers);
      const usedOldIds = new Set();
      for (const rel of newFilePaths) {
        const hash = fileHashes.get(rel);
        if (!hash) continue;
        const candidates = (hashToDocs.get(hash) || []).filter((doc) => !usedOldIds.has(doc.id));
        if (!candidates.length) continue;
        const newBase = posixBasename(rel).toLowerCase();
        const chosen =
          candidates.find((doc) => posixBasename(doc.path).toLowerCase() === newBase) || candidates[0];
        usedOldIds.add(chosen.id);
        const oldPath = chosen.path;
        const oldStem = posixBasename(oldPath).replace(/\.[^.]+$/, '');
        const newStem = posixBasename(rel).replace(/\.[^.]+$/, '');
        if (!chosen.title || chosen.title === oldStem) chosen.title = newStem;
        chosen.path = rel;
        chosen.contentHash = hash;
        adoptedByPath.set(rel, chosen);
        adoptedDocIds.add(chosen.id);
        movedPathMap.set(oldPath, rel);
      }
    }
    const nextDocs = {};
    for (const filePath of effectiveFiles) {
      let existing = byPath.get(filePath) || adoptedByPath.get(filePath);
      if (!existing) {
        // 快速打开期间创建的新文档可能尚未进入本轮的 byPath 快照。
        existing = this.allDocs().find((doc) => doc.path === filePath);
        if (existing) byPath.set(filePath, existing);
      }
      let type = existing?.type;
      if (!type) {
        if (filePath.startsWith('资料/')) type = 'research';
        else if (filePath.startsWith('便签/')) type = 'note';
        else type = 'chapter';
      }
      const doc = existing || {
        id: uid('doc'),
        path: filePath,
        title: deriveTitle('', posixBasename(filePath)),
        type,
        volumeId: null,
        order: Object.keys(nextDocs).length + 1,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        wordCount: 0,
        indexed: false,
        lastAutoVersionAt: 0,
      };
      doc.path = filePath;
      doc.type = type;
      if (!doc.title) doc.title = deriveTitle('', posixBasename(filePath));
      if (existing && doc.indexed === undefined) doc.indexed = true;
      if (type === 'chapter') {
        const volume = this.ensureVolumeForPath(filePath);
        doc.volumeId = volume.id;
      }
      nextDocs[doc.id] = doc;
    }
    const newDocPaths = new Set(
      Object.values(nextDocs)
        .filter((doc) => !byPath.has(doc.path) && !adoptedDocIds.has(doc.id))
        .map((doc) => doc.path)
    );
    if (newDocPaths.length) {
      const newDocsList = Object.values(nextDocs).filter((doc) => newDocPaths.has(doc.path));
      let cursor = 0;
      const workers = Array.from({ length: Math.min(32, newDocsList.length) }, async () => {
        while (cursor < newDocsList.length) {
          const doc = newDocsList[cursor];
          cursor += 1;
          try {
            const stat = await fsp.stat(safeJoin(this.root, doc.path));
            doc.updatedAt = stat.mtime.toISOString();
          } catch (_) {
            // 文件可能在扫描后被删除；保留占位信息，打开时会重试。
          }
        }
      });
      await Promise.all(workers);
    }
    // 保留扫描期间在快速打开视图中新建的文档，避免后台补扫把它们从清单里挤掉。
    const scannedPaths = new Set(Object.values(nextDocs).map((doc) => doc.path));
    for (const currentDoc of this.allDocs()) {
      if (byPath.has(currentDoc.path) || scannedPaths.has(currentDoc.path)) continue;
      try {
        if (!fs.existsSync(safeJoin(this.root, currentDoc.path))) continue;
      } catch (_) {
        continue;
      }
      nextDocs[currentDoc.id] = currentDoc;
      scannedPaths.add(currentDoc.path);
    }
    this.manifest.docs = nextDocs;
    if (movedPathMap.size && this.manifest.annotationMerges) {
      const nextMerges = { ...this.manifest.annotationMerges };
      for (const [rel, entry] of Object.entries(nextMerges)) {
        if (entry && movedPathMap.has(entry.bodyRel)) {
          nextMerges[rel] = { ...entry, bodyRel: movedPathMap.get(entry.bodyRel) };
        }
      }
      this.manifest.annotationMerges = nextMerges;
    }
    this.manifest.folders = [...new Set(folders)].sort(naturalCompare);
    const researchIds = Object.values(nextDocs)
      .filter((doc) => doc.type === 'research')
      .map((doc) => doc.id);
    this.manifest.researchDocs = [...new Set([...researchIds, ...this.manifest.researchDocs])].filter((id) =>
      Boolean(nextDocs[id])
    );
    if (!this.manifest.defaultResearchDocId || !nextDocs[this.manifest.defaultResearchDocId]) {
      this.manifest.defaultResearchDocId = researchIds[0] || null;
    }
    const noteDocs = Object.values(nextDocs).filter((doc) => doc.type === 'note');
    const existingNotes = new Map(this.manifest.notes.map((note) => [note.docId, note]));
    for (const doc of noteDocs) {
      if (!existingNotes.has(doc.id)) {
        this.manifest.notes.push({
          id: uid('note'),
          docId: doc.id,
          title: doc.title || posixBasename(doc.path).replace(/\.[^.]+$/, ''),
          status: 'inbox',
          tags: [],
          sourceDocId: null,
          sourceTitle: '',
          sourceLine: 0,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        });
      }
    }
    this.manifest.notes = this.manifest.notes.filter((note) => Boolean(nextDocs[note.docId]));
    this.manifest.volumes = this.manifest.volumes.filter((volume) => {
      const stillUsed = Object.values(nextDocs).some((doc) => doc.volumeId === volume.id);
      const folderExists = this.manifest.folders.some((f) => f.startsWith(`正文/${volume.title}`));
      return stillUsed || folderExists;
    });
    
    this.reorderStructure();
    this.touchManifest();
  }

  
  async mergePairedAnnotationFiles(files) {
    const skipped = new Set();
    if (this.readOnly) {
      
      for (const rel of files) {
        const base = posixBasename(rel);
        if (!annotations.hasAnnotationFileNameHint(base)) continue;
        try {
          const buf = await fsp.readFile(safeJoin(this.root, rel));
          const decoded = decodeBuffer(buf);
          if (decoded.binary) continue;
          if (annotations.classifyAnnotationFile(base, decoded.text).annotation) skipped.add(rel);
        } catch (_) {
          
        }
      }
      return skipped;
    }
    const fileSet = new Set(files);
    const annotationCandidates = []; 
    for (const rel of files) {
      const base = posixBasename(rel);
      if (!annotations.hasAnnotationFileNameHint(base)) continue;
      let buf;
      try {
        buf = await fsp.readFile(safeJoin(this.root, rel));
      } catch (_) {
        continue;
      }
      const decoded = decodeBuffer(buf);
      if (decoded.binary) continue;
      const text = annotations.normalizeEol(decoded.text);
      const cls = annotations.classifyAnnotationFile(base, text);
      if (!cls.annotation) continue;
      const parsed = annotations.parseAnnotationDocument(text);
      annotationCandidates.push({
        rel,
        parsed,
        text,
        rawHash: crypto.createHash('sha256').update(buf).digest('hex'),
        empty: cls.empty === true,
      });
    }
    if (!annotationCandidates.length) return skipped;
    
    annotationCandidates.sort((a, b) => a.rel.localeCompare(b.rel));
    const candidateRels = new Set(annotationCandidates.map((item) => item.rel));
    const bodyFiles = files.filter((rel) => !candidateRels.has(rel));
    const knownDocs = this.allDocs().map((doc) => ({
      id: doc.id,
      title: doc.title,
      path: doc.path,
      type: doc.type,
    }));
    const stateMap =
      this.manifest.annotationMerges && typeof this.manifest.annotationMerges === 'object'
        ? { ...this.manifest.annotationMerges }
        : {};
    let stateChanged = false;
    for (const cand of annotationCandidates) {
      const parsed = cand.parsed;
      
      if (cand.empty || !parsed || !parsed.count || parsed.damaged || parsed.overLimit) {
        skipped.add(cand.rel);
        continue;
      }
      const prevState = stateMap[cand.rel];
      if (prevState && prevState.hash === cand.rawHash) {
        
        skipped.add(cand.rel);
        continue;
      }
      
      let bodyRel = '';
      const linkedPaths = [
        ...new Set(
          parsed.entries
            .map((entry) => {
              try {
                return normalizeRel(entry.doc?.path || '');
              } catch (_) {
                return '';
              }
            })
            .filter((p) => p && fileSet.has(p) && !candidateRels.has(p))
        ),
      ];
      if (linkedPaths.length === 1) {
        bodyRel = linkedPaths[0];
      } else {
        const baseKey = annotations.annotationBaseName(cand.rel).toLocaleLowerCase();
        const dir = posixDirname(cand.rel);
        const sameDir = bodyFiles.filter(
          (rel) =>
            posixDirname(rel) === dir &&
            annotations.annotationBaseName(posixBasename(rel)).toLocaleLowerCase() === baseKey
        );
        if (sameDir.length === 1) bodyRel = sameDir[0];
        else {
          const global = bodyFiles.filter(
            (rel) => annotations.annotationBaseName(posixBasename(rel)).toLocaleLowerCase() === baseKey
          );
          if (global.length === 1) bodyRel = global[0];
        }
      }
      if (!bodyRel) {
        
        skipped.add(cand.rel);
        continue;
      }
      let bodyAbs;
      let decoded;
      let bodyStat;
      try {
        bodyAbs = safeJoin(this.root, bodyRel);
        bodyStat = await fsp.stat(bodyAbs);
        const bodyBuf = await fsp.readFile(bodyAbs);
        decoded = decodeBuffer(bodyBuf);
      } catch (_) {
        continue;
      }
      if (decoded.binary) continue;
      if ((bodyStat.mode & 0o222) === 0) {
        
        continue;
      }
      const consumedIds = new Set(prevState && Array.isArray(prevState.ids) ? prevState.ids : []);
      const freshEntries = parsed.entries.filter((entry) => !consumedIds.has(entry.data.id));
      const allIds = new Set(consumedIds);
      for (const entry of parsed.entries) allIds.add(entry.data.id);
      const current = annotations.normalizeEol(decoded.text);
      let merged = { changed: false };
      if (freshEntries.length) {
        merged = annotations.mergeAnnotationsIntoBody(
          current,
          { ...parsed, entries: freshEntries, count: freshEntries.length, damaged: false },
          { docs: knownDocs, updateExisting: false }
        );
      }
      if (merged.changed) {
        try {
          const buffer = encodeText(merged.content, {
            encoding: decoded.encoding || 'utf8',
            eol: decoded.eol || '\n',
            bom: decoded.bom === true,
          });
          await this.writeSelfTracked(
            bodyRel,
            crypto.createHash('sha256').update(buffer).digest('hex'),
            () => atomicWriteFile(bodyAbs, buffer)
          );
        } catch (_) {
          
          continue;
        }
      }
      stateMap[cand.rel] = {
        hash: cand.rawHash,
        bodyRel,
        ids: [...allIds],
        updatedAt: nowIso(),
      };
      stateChanged = true;
      skipped.add(cand.rel);
    }
    if (stateChanged) {
      this.manifest.annotationMerges = stateMap;
      this._dirtyManifest = true;
    }
    return skipped;
  }

  async readDocFileRaw(doc) {
    const abs = safeJoin(this.root, doc.path);
    const buf = await fsp.readFile(abs);
    const decoded = decodeBuffer(buf);
    if (decoded.binary) throw new Error('这看起来是二进制文件，不能作为文本打开');
    const rawHash = crypto.createHash('sha256').update(buf).digest('hex');
    if (doc) doc.contentHash = rawHash;
    return {
      content: decoded.text,
      encoding: decoded.encoding,
      eol: decoded.eol,
      bom: decoded.bom,
      rawHash,
    };
  }

  async writeDocFileRaw(doc, content, { encoding = 'utf8', eol = '\n', bom = false } = {}) {
    this.ensureWritable();
    const abs = safeJoin(this.root, doc.path);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const buffer = encodeText(content, { encoding, eol, bom });
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    await this.writeSelfTracked(doc.path, hash, () => atomicWriteFile(abs, buffer), hashText(content));
    if (doc) doc.contentHash = hash;
  }

  async createFolderPhysical(folder) {
    this.ensureWritable();
    await fsp.mkdir(safeJoin(this.root, folder), { recursive: true });
    this.markSelfWritePrefix(folder);
  }

  async renameDocFile(doc, newPath) {
    this.ensureWritable();
    const from = safeJoin(this.root, doc.path);
    const to = safeJoin(this.root, newPath);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    this.markSelfWritePending(doc.path, null, 5 * 60 * 1000);
    this.markSelfWritePending(newPath, null, 5 * 60 * 1000);
    try {
      await fsp.rename(from, to);
    } catch (err) {
      this.clearSelfWrite(doc.path);
      this.clearSelfWrite(newPath);
      throw err;
    }
    this.markSelfWrite(doc.path, null, 5000);
    try {
      const buffer = await fsp.readFile(to);
      this.markSelfWrite(newPath, crypto.createHash('sha256').update(buffer).digest('hex'), 0);
    } catch (_) {
      this.markSelfWrite(newPath, null, 5000);
    }
  }

  async renameFolderPhysical(oldFolder, newFolder) {
    this.ensureWritable();
    const from = safeJoin(this.root, oldFolder);
    const to = safeJoin(this.root, newFolder);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.rename(from, to);
    this.markSelfWritePrefix(oldFolder, 1500);
    this.markSelfWritePrefix(newFolder, 1500);
  }

  async removeFolderPhysical(folder) {
    this.ensureWritable();
    const abs = safeJoin(this.root, folder);
    try {
      const entries = await fsp.readdir(abs);
      if (!entries.length) await fsp.rmdir(abs);
      this.markSelfWritePrefix(folder, 1500);
    } catch (_) {
      
    }
  }

  async fileExistsAt(docPath) {
    try {
      return fs.existsSync(safeJoin(this.root, docPath));
    } catch (_) {
      return false;
    }
  }

  async readTrashRecords() {
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(this.trashRoot(), 'index.json'), 'utf8'));
      return Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
    } catch (_) {
      return [];
    }
  }

  async persistTrashRecords(records) {
    await atomicWriteFile(
      path.join(this.trashRoot(), 'index.json'),
      JSON.stringify({ version: 1, updatedAt: nowIso(), items: records }, null, 2)
    );
  }

  async stageDocToTrash(doc, batchId) {
    this.ensureWritable();
    const from = safeJoin(this.root, doc.path);
    let stat;
    try {
      stat = await fsp.stat(from);
    } catch (_) {
      throw new Error(`源文件不存在，无法移入回收站：${doc.path}`);
    }
    const trashRel = posixJoin(batchId, doc.path);
    const target = safeJoin(this.trashRoot(), trashRel);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(from, target);
    const sidecarRel = await this.stageSidecarToTrash(doc, batchId);
    return { trashRel, size: stat.size, sidecarRel };
  }

  async removeDocOriginal(doc) {
    this.ensureWritable();
    try {
      await fsp.unlink(safeJoin(this.root, doc.path));
      this.markSelfWrite(doc.path, null, 1500);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    await this.removeSidecarRaw(doc);
  }

  async restoreDocCopy(entry, targetPath) {
    const from = safeJoin(this.trashRoot(), entry.trashRel);
    const to = safeJoin(this.root, targetPath);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    const buffer = await fsp.readFile(from);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const rel = normalizeRel(path.relative(this.root, to));
    await this.writeSelfTracked(rel, hash, () => atomicWriteFile(to, buffer));
    await this.restoreSidecarFromTrash(entry);
  }

  async removeRestoredDocCopy(entry, targetPath) {
    const to = safeJoin(this.root, targetPath);
    try {
      await fsp.unlink(to);
      this.markSelfWrite(normalizeRel(path.relative(this.root, to)), null, 5000);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async docOriginalExists(doc) {
    try {
      return fs.existsSync(safeJoin(this.root, doc.path));
    } catch (_) {
      return false;
    }
  }

  async removeTrashFile(trashRel) {
    try {
      await fsp.unlink(safeJoin(this.trashRoot(), trashRel));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async writeRecoveryDraft(payload = {}) {
    this.ensureWritable();
    const docId = String(payload.docId || '');
    if (!docId) throw new Error('缺少 docId');
    const content = String(payload.content === undefined || payload.content === null ? '' : payload.content);
    let savedHash = '';
    if (this.manifest.docs[docId]) {
      try {
        savedHash = hashText(await this.readDocContent(docId));
      } catch (_) {
        savedHash = '';
      }
    }
    const record = {
      version: 1,
      docId,
      content,
      title: String(payload.title || '').slice(0, 200),
      path: String(payload.path || '').slice(0, 500),
      type: ['chapter', 'research', 'note'].includes(payload.type) ? payload.type : 'chapter',
      encoding: String(payload.encoding || 'utf8').slice(0, 20),
      eol: payload.eol === '\r\n' ? '\r\n' : '\n',
      bom: payload.bom === true,
      savedHash,
      savedAt: String(payload.savedAt || '').slice(0, 40),
      createdAt: nowIso(),
      contentHash: hashText(content),
    };
    await atomicWriteFile(
      path.join(this.recoveryDir(), `${docId}.json`),
      JSON.stringify(record)
    );
    return { ok: true, createdAt: record.createdAt, chars: content.length };
  }

  async readRecoveryRecords() {
    let entries = [];
    try {
      entries = await fsp.readdir(this.recoveryDir(), { withFileTypes: true });
    } catch (_) {
      return [];
    }
    const records = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const record = JSON.parse(await fsp.readFile(path.join(this.recoveryDir(), entry.name), 'utf8'));
        if (record && record.docId && typeof record.content === 'string') records.push(record);
      } catch (_) {
        
      }
    }
    return records;
  }

  async clearRecoveryRecord(docId) {
    for (const ext of ['json', 'enc']) {
      try {
        await fsp.unlink(path.join(this.recoveryDir(), `${docId}.${ext}`));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
  }

  async docSavedAt(doc) {
    try {
      const stat = await fsp.stat(safeJoin(this.root, doc.path));
      return stat.mtimeMs;
    } catch (_) {
      return Date.parse(doc.updatedAt || '') || 0;
    }
  }

  async writeVersionFile(docId, revId, payload) {
    this.ensureWritable();
    const file = path.join(this.metaDir, 'versions', docId, `${revId}.json`);
    await atomicWriteFile(file, JSON.stringify(payload, null, 2));
  }

  async readVersionFile(docId, revId) {
    const file = path.join(this.metaDir, 'versions', docId, `${revId}.json`);
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  }

  async backupTo(parentDir) {
    const result = await super.backupTo(parentDir);
    
    result.plaintext = true;
    return result;
  }
}

class VaultWorkspace extends BaseWorkspace {
  constructor(root, settingsStore) {
    super(root, settingsStore, blankManifest(path.basename(root)));
    this.type = 'vault';
    this.broker = null;
    this.keyHandle = null;
    this.header = null;
    this.manifest = null;
    this.name = path.basename(root);
  }

  static isVault(root) {
    return fs.existsSync(path.join(root, '.inkwell', 'vault.json'));
  }

  static async readHeader(root) {
    const file = path.join(root, '.inkwell', 'vault.json');
    const raw = await fsp.readFile(file, 'utf8');
    return JSON.parse(raw);
  }

  async unlock(password, { readOnly = false } = {}) {
    this.readOnly = readOnly === true;
    this.broker = getKeyBroker();
    this.header = await VaultWorkspace.readHeader(this.root);
    let keyHandle = null;
    try {
      keyHandle = await this.broker.unlockHeader(password, this.header);
    } catch (err) {
      if (err && (err.code === 'bad-password' || err.code === 'key-broker-unavailable' || err.code === 'key-unavailable')) {
        throw err;
      }
      const wrapped = new Error('密码不正确，或保险箱头部已损坏');
      wrapped.code = 'bad-password';
      throw wrapped;
    }
    const legacy = !this.header.keyWrap;
    try {
      return await this._finishUnlock(keyHandle, {
        readOnly: this.readOnly,
        password,
        legacy,
      });
    } catch (err) {
      await this.broker.destroy(keyHandle);
      throw err;
    }
  }

  
  async unlockWithKeyHandle(keyHandle, { readOnly = false, broker = null } = {}) {
    if (!keyHandle) {
      const err = new Error('保险箱主密钥无效');
      err.code = 'invalid-key';
      throw err;
    }
    this.broker = broker || getKeyBroker();
    this.readOnly = readOnly === true;
    this.header = await VaultWorkspace.readHeader(this.root);
    try {
      return await this._finishUnlock(keyHandle, { readOnly: this.readOnly, password: null, legacy: false });
    } catch (err) {
      await this.broker.destroy(keyHandle);
      throw err;
    }
  }

  async _finishUnlock(keyHandle, { readOnly = false, password = null, legacy = false } = {}) {
    this.keyHandle = keyHandle;
    const broker = this.broker;
    let manifestEnvelope;
    try {
      manifestEnvelope = JSON.parse(
        await fsp.readFile(path.join(this.root, '.inkwell', 'manifest.enc'), 'utf8')
      );
      this.manifest = normalizeManifest(
        await broker.decryptJson(this.keyHandle, manifestEnvelope, `manifest:${this.header.vaultId || this.root}`),
        path.basename(this.root)
      );
    } catch (err) {
      this.manifest = null;
      if (err && (err.code === 'key-broker-unavailable' || err.code === 'key-unavailable')) throw err;
      const wrapped = new Error('密码不正确，或保险箱文件已损坏');
      wrapped.code = 'bad-password';
      throw wrapped;
    }
    
    if (legacy && password && !readOnly) {
      try {
        const upgraded = await broker.rewrapHeader(this.header, password, this.keyHandle, { newSalt: true });
        await atomicWriteFile(
          path.join(this.root, '.inkwell', 'vault.json'),
          JSON.stringify(upgraded, null, 2)
        );
        this.header = upgraded;
      } catch (err) {
        
        this._headerUpgradeError = err && err.message ? err.message : String(err);
      }
    }
    this.headerHash = vaultCrypto.headerFingerprint(this.header);
    this.name = this.manifest.title;
    if (!this.readOnly) {
      await fsp.mkdir(path.join(this.root, '.inkwell', 'docs'), { recursive: true });
      await fsp.mkdir(path.join(this.root, '.inkwell', 'versions'), { recursive: true });
      await this.reconcileTrashDeletedDocs();
      this.reorderStructure();
      await this.saveManifest();
      try {
        await this.maintainTrash();
      } catch (_) {
        
      }
    }
    return this;
  }

  
  async changePassword(newPassword) {
    this.ensureWritable();
    if (!this.keyHandle || !this.header) throw new Error('保险箱已锁定');
    if (!newPassword || String(newPassword).trim().length < 8) {
      const err = new Error('保险箱密码至少 8 个字符，建议 12 位以上');
      err.code = 'weak-password';
      throw err;
    }
    const next = await this.broker.rewrapHeader(this.header, String(newPassword), this.keyHandle, {
      newSalt: true,
    });
    await atomicWriteFile(path.join(this.root, '.inkwell', 'vault.json'), JSON.stringify(next, null, 2));
    this.header = next;
    this.headerHash = vaultCrypto.headerFingerprint(next);
    this._headerUpgradeError = null;
    return { ok: true, headerHash: this.headerHash };
  }

  
  async reconcileTrashDeletedDocs() {
    let records = [];
    try {
      records = await this.readTrashRecords();
    } catch (_) {
      return;
    }
    const trashIds = new Set();
    for (const item of records) {
      for (const entry of item.entries || []) {
        if (entry.docId) trashIds.add(entry.docId);
      }
    }
    if (!trashIds.size) return;
    let changed = false;
    for (const doc of this.allDocs()) {
      if (!trashIds.has(doc.id)) continue;
      if (fs.existsSync(path.join(this.root, '.inkwell', 'docs', `${doc.id}.enc`))) continue;
      delete this.manifest.docs[doc.id];
      this._cache.delete(doc.id);
      if (doc.type === 'note') {
        this.manifest.notes = this.manifest.notes.filter((note) => note.docId !== doc.id);
      }
      if (doc.type === 'research') {
        this.manifest.researchDocs = this.manifest.researchDocs.filter((id) => id !== doc.id);
        if (this.manifest.defaultResearchDocId === doc.id) {
          this.manifest.defaultResearchDocId =
            this.manifest.researchDocs.find((id) => this.manifest.docs[id]) || null;
        }
        for (const volume of this.manifest.volumes) {
          if (volume.researchDocId === doc.id) volume.researchDocId = null;
        }
      }
      changed = true;
    }
    if (changed) await this.saveManifest();
  }

  async saveManifest() {
    if (this.readOnly) {
      const err = new Error('只读备份不能写入项目清单');
      err.code = 'read-only';
      throw err;
    }
    if (!this.keyHandle || !this.manifest) throw new Error('保险箱已锁定');
    const envelope = await this.broker.encryptJson(
      this.keyHandle,
      this.manifest,
      `manifest:${this.header.vaultId || this.root}`
    );
    await atomicWriteFile(
      path.join(this.root, '.inkwell', 'manifest.enc'),
      JSON.stringify(envelope)
    );
    this._dirtyManifest = false;
  }

  async decodeSidecar(raw, doc) {
    if (!this.keyHandle) throw new Error('保险箱已锁定');
    const envelope = JSON.parse(raw);
    return this.broker.decryptJson(this.keyHandle, envelope, `sidecar:${doc.id}`);
  }

  async encodeSidecar(payload, doc) {
    if (!this.keyHandle) throw new Error('保险箱已锁定');
    const envelope = await this.broker.encryptJson(this.keyHandle, payload, `sidecar:${doc.id}`);
    return JSON.stringify(envelope);
  }

  async readDocFileRaw(doc) {
    const file = path.join(this.root, '.inkwell', 'docs', `${doc.id}.enc`);
    const envelope = JSON.parse(await fsp.readFile(file, 'utf8'));
    const payload = await this.broker.decryptJson(this.keyHandle, envelope, `doc:${doc.id}`);
    return {
      content: payload.content,
      encoding: payload.encoding || 'utf8',
      eol: payload.eol || '\n',
      bom: payload.bom === true,
    };
  }

  async writeDocFileRaw(doc, content, { encoding = 'utf8', eol = '\n', bom = false } = {}) {
    this.ensureWritable();
    const envelope = await this.broker.encryptJson(
      this.keyHandle,
      { content, encoding, eol, bom, updatedAt: nowIso() },
      `doc:${doc.id}`
    );
    await atomicWriteFile(
      path.join(this.root, '.inkwell', 'docs', `${doc.id}.enc`),
      JSON.stringify(envelope)
    );
  }

  async createFolderPhysical() {
    
  }

  async renameDocFile() {
    
  }

  async renameFolderPhysical() {}

  async removeFolderPhysical() {}

  async readTrashRecords() {
    if (!this.keyHandle || !this.manifest) throw new Error('保险箱已锁定');
    const file = path.join(this.trashRoot(), 'index.enc');
    try {
      const envelope = JSON.parse(await fsp.readFile(file, 'utf8'));
      const payload = await this.broker.decryptJson(
        this.keyHandle,
        envelope,
        `trash:${this.header?.vaultId || this.root}`
      );
      const items = Array.isArray(payload?.items) ? payload.items : [];
      this.manifest.trash = items;
      return items;
    } catch (_) {
      
      return Array.isArray(this.manifest.trash) ? this.manifest.trash : [];
    }
  }

  async persistTrashRecords(records) {
    if (!this.keyHandle || !this.manifest) throw new Error('保险箱已锁定');
    const envelope = await this.broker.encryptJson(
      this.keyHandle,
      { version: 1, updatedAt: nowIso(), items: records },
      `trash:${this.header?.vaultId || this.root}`
    );
    await atomicWriteFile(path.join(this.trashRoot(), 'index.enc'), JSON.stringify(envelope));
    this.manifest.trash = records;
  }

  async stageDocToTrash(doc, batchId) {
    const from = path.join(this.root, '.inkwell', 'docs', `${doc.id}.enc`);
    let stat;
    try {
      stat = await fsp.stat(from);
    } catch (_) {
      throw new Error(`保险箱缺少文档密文，无法移入回收站：${doc.path}`);
    }
    const trashRel = posixJoin(batchId, `${doc.id}.enc`);
    const target = safeJoin(this.trashRoot(), trashRel);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(from, target);
    const sidecarRel = await this.stageSidecarToTrash(doc, batchId);
    return { trashRel, size: stat.size, sidecarRel };
  }

  async removeDocOriginal(doc) {
    try {
      await fsp.unlink(path.join(this.root, '.inkwell', 'docs', `${doc.id}.enc`));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    await this.removeSidecarRaw(doc);
  }

  async restoreDocCopy(entry) {
    const from = safeJoin(this.trashRoot(), entry.trashRel);
    const to = path.join(this.root, '.inkwell', 'docs', `${entry.docId}.enc`);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(from, to);
    await this.restoreSidecarFromTrash(entry);
  }

  async removeRestoredDocCopy(entry) {
    try {
      await fsp.unlink(path.join(this.root, '.inkwell', 'docs', `${entry.docId}.enc`));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async docOriginalExists(doc) {
    return fs.existsSync(path.join(this.root, '.inkwell', 'docs', `${doc.id}.enc`));
  }

  async removeTrashFile(trashRel) {
    try {
      await fsp.unlink(safeJoin(this.trashRoot(), trashRel));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async writeRecoveryDraft(payload = {}) {
    this.ensureWritable();
    if (!this.keyHandle || !this.manifest) throw new Error('保险箱已锁定');
    const docId = String(payload.docId || '');
    if (!docId) throw new Error('缺少 docId');
    const content = String(payload.content === undefined || payload.content === null ? '' : payload.content);
    let savedHash = '';
    if (this.manifest.docs[docId]) {
      try {
        savedHash = hashText(await this.readDocContent(docId));
      } catch (_) {
        savedHash = '';
      }
    }
    const record = {
      version: 1,
      docId,
      content,
      title: String(payload.title || '').slice(0, 200),
      path: String(payload.path || '').slice(0, 500),
      type: ['chapter', 'research', 'note'].includes(payload.type) ? payload.type : 'chapter',
      encoding: String(payload.encoding || 'utf8').slice(0, 20),
      eol: payload.eol === '\r\n' ? '\r\n' : '\n',
      bom: payload.bom === true,
      savedHash,
      savedAt: String(payload.savedAt || '').slice(0, 40),
      createdAt: nowIso(),
      contentHash: hashText(content),
    };
    const envelope = await this.broker.encryptJson(this.keyHandle, record, `recovery:${docId}`);
    await atomicWriteFile(
      path.join(this.recoveryDir(), `${docId}.enc`),
      JSON.stringify(envelope)
    );
    return { ok: true, createdAt: record.createdAt, chars: content.length };
  }

  async readRecoveryRecords() {
    if (!this.keyHandle || !this.manifest) throw new Error('保险箱已锁定');
    let entries = [];
    try {
      entries = await fsp.readdir(this.recoveryDir(), { withFileTypes: true });
    } catch (_) {
      return [];
    }
    const records = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.enc')) continue;
      const docId = entry.name.slice(0, -4);
      try {
        const envelope = JSON.parse(await fsp.readFile(path.join(this.recoveryDir(), entry.name), 'utf8'));
        const record = await this.broker.decryptJson(this.keyHandle, envelope, `recovery:${docId}`);
        if (record && record.docId && typeof record.content === 'string') records.push(record);
      } catch (_) {
        
      }
    }
    return records;
  }

  async clearRecoveryRecord(docId) {
    for (const ext of ['enc', 'json']) {
      try {
        await fsp.unlink(path.join(this.recoveryDir(), `${docId}.${ext}`));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
  }

  async docSavedAt(doc) {
    return Date.parse(doc.updatedAt || '') || 0;
  }

  async writeVersionFile(docId, revId, payload) {
    this.ensureWritable();
    const envelope = await this.broker.encryptJson(this.keyHandle, payload, `rev:${docId}:${revId}`);
    await atomicWriteFile(
      path.join(this.root, '.inkwell', 'versions', docId, `${revId}.enc`),
      JSON.stringify(envelope)
    );
  }

  async readVersionFile(docId, revId) {
    const file = path.join(this.root, '.inkwell', 'versions', docId, `${revId}.enc`);
    const envelope = JSON.parse(await fsp.readFile(file, 'utf8'));
    return this.broker.decryptJson(this.keyHandle, envelope, `rev:${docId}:${revId}`);
  }

  async backupTo(parentDir) {
    return super.backupTo(parentDir);
  }

  assetRoot() {
    return path.join(this.root, '.inkwell', 'assets');
  }

  assetPhysicalPath(asset) {
    return path.join(this.root, '.inkwell', 'assets', `${asset.id}.enc`);
  }

  async writeAssetFile(asset, buffer) {
    this.ensureWritable();
    if (!this.keyHandle || !this.manifest) throw new Error('保险箱已锁定');
    const envelope = await this.broker.encryptBuffer(this.keyHandle, buffer, `asset:${asset.id}`);
    await atomicWriteFile(this.assetPhysicalPath(asset), JSON.stringify(envelope));
    this.markSelfWrite(asset.path);
  }

  async readAssetFile(asset) {
    if (!this.keyHandle || !this.manifest) throw new Error('保险箱已锁定');
    const envelope = JSON.parse(await fsp.readFile(this.assetPhysicalPath(asset), 'utf8'));
    return this.broker.decryptBuffer(this.keyHandle, envelope, `asset:${asset.id}`);
  }

  async removeAssetOriginal(asset) {
    this.ensureWritable();
    try {
      await fsp.unlink(this.assetPhysicalPath(asset));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async assetOriginalExists(asset) {
    return fs.existsSync(this.assetPhysicalPath(asset));
  }

  async stageAssetToTrash(asset, batchId) {
    this.ensureWritable();
    const from = this.assetPhysicalPath(asset);
    const stat = await fsp.stat(from);
    const trashRel = posixJoin(batchId, 'assets', `${asset.id}.enc`);
    const target = safeJoin(this.trashRoot(), trashRel);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(from, target);
    return { trashRel, size: stat.size };
  }

  async restoreAssetCopy(entry) {
    this.ensureWritable();
    const from = safeJoin(this.trashRoot(), entry.trashRel);
    const to = path.join(this.root, '.inkwell', 'assets', `${entry.assetId}.enc`);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.copyFile(from, to);
  }

  async removeRestoredAssetCopy(entry) {
    this.ensureWritable();
    try {
      await fsp.unlink(path.join(this.root, '.inkwell', 'assets', `${entry.assetId}.enc`));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  

  _ensureFileStoreUnlocked() {
    if (!this.keyHandle || !this.manifest || !this.header) {
      const err = new Error('保险箱已锁定');
      err.code = 'vault-locked';
      throw err;
    }
    return {
      vaultId: String(this.header.vaultId || ''),
      broker: this.broker || getKeyBroker(),
      keyHandle: this.keyHandle,
    };
  }

  async listVaultFiles() {
    const ctx = this._ensureFileStoreUnlocked();
    return vaultFiles.listFiles({
      root: this.root,
      vaultId: ctx.vaultId,
      broker: ctx.broker,
      keyHandle: ctx.keyHandle,
    });
  }

  async importVaultFiles(paths, options = {}) {
    this.ensureWritable();
    const ctx = this._ensureFileStoreUnlocked();
    const opts = options && typeof options === 'object' ? options : {};
    const result = await vaultFiles.importFiles({
      root: this.root,
      vaultId: ctx.vaultId,
      broker: ctx.broker,
      keyHandle: ctx.keyHandle,
      paths,
      folders: Array.isArray(opts.folders) ? opts.folders : [],
      onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : null,
      isCancelled: typeof opts.isCancelled === 'function' ? opts.isCancelled : null,
    });
    return result;
  }

  async exportVaultFile(id, targetPath, options = {}) {
    const ctx = this._ensureFileStoreUnlocked();
    const opts = options && typeof options === 'object' ? options : {};
    return vaultFiles.exportFile({
      root: this.root,
      vaultId: ctx.vaultId,
      broker: ctx.broker,
      keyHandle: ctx.keyHandle,
      id,
      targetPath,
      overwrite: opts.overwrite === true,
      onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : null,
      isCancelled: typeof opts.isCancelled === 'function' ? opts.isCancelled : null,
    });
  }

  async exportAllVaultFiles(targetDir, options = {}) {
    const ctx = this._ensureFileStoreUnlocked();
    const opts = options && typeof options === 'object' ? options : {};
    return vaultFiles.exportAllFiles({
      root: this.root,
      vaultId: ctx.vaultId,
      broker: ctx.broker,
      keyHandle: ctx.keyHandle,
      targetDir,
      overwrite: opts.overwrite === true,
      onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : null,
      isCancelled: typeof opts.isCancelled === 'function' ? opts.isCancelled : null,
    });
  }

  async removeVaultFile(id) {
    this.ensureWritable();
    const ctx = this._ensureFileStoreUnlocked();
    return vaultFiles.removeFile({
      root: this.root,
      vaultId: ctx.vaultId,
      broker: ctx.broker,
      keyHandle: ctx.keyHandle,
      id,
    });
  }

  async pruneOrphanVaultFiles() {
    if (this.readOnly) return { removed: 0 };
    const ctx = this._ensureFileStoreUnlocked();
    return vaultFiles.pruneOrphans({
      root: this.root,
      vaultId: ctx.vaultId,
      broker: ctx.broker,
      keyHandle: ctx.keyHandle,
    });
  }

  lock() {
    const handle = this.keyHandle;
    const broker = this.broker;
    this.keyHandle = null;
    this.manifest = null;
    this._cache.clear();
    this._sidecarPending.clear();
    if (handle && broker) {
      Promise.resolve(broker.destroy(handle)).catch(() => {});
    }
  }
}

async function createProject({ mode, parentPath, name, password, recovery: recoveryRaw, fileOnly = false }) {
  const documentMode = mode === 'document';
  const safeName = String(name || '').trim();
  if (!safeName) throw new Error('文档集名称不能为空');
  if (/[\\/\u0000]/.test(safeName) || safeName === '.' || safeName === '..') {
    const err = new Error('文档集名称不能包含路径分隔符或控制字符');
    err.code = 'invalid-name';
    throw err;
  }
  if (!parentPath) throw new Error('请选择保存位置');
  let recoveryConfig = null;
  if (mode === 'vault' && recoveryRaw) {
    recoveryConfig = recovery.validateRecoveryConfig(recoveryRaw);
    const svc = recovery.getRecoveryService();
    if (!svc || !svc.deviceBox) {
      const err = new Error('本机系统加密不可用，无法使用密码找回（仍可使用密码解锁）。');
      err.code = 'device-unavailable';
      throw err;
    }
  }
  
  const root = documentMode
    ? path.join(parentPath, 'MoCoWord', safeName)
    : path.join(parentPath, safeName);
  if (fs.existsSync(root)) {
    const entries = await fsp.readdir(root);
    if (entries.length) throw new Error('同名文件夹已存在，请换一个名称或位置');
  }
  await fsp.mkdir(root, { recursive: true });
  await fsp.mkdir(path.join(root, '.inkwell'), { recursive: true });
  
  if (mode !== 'vault') await ensureMetaReadme(path.join(root, '.inkwell'));
  if (documentMode) {
    const manifest = blankManifest(safeName);
    await atomicWriteFile(
      path.join(root, '.inkwell', 'project.json'),
      JSON.stringify(manifest, null, 2)
    );
    const workspace = new NormalWorkspace(root, null, manifest);
    for (const folder of ['资料', '便签', '注解']) {
      await fsp.mkdir(path.join(root, folder), { recursive: true });
    }
    await atomicWriteFile(path.join(root, `${safeName}.md`), `# ${safeName}\n\n`);
    await atomicWriteFile(
      path.join(root, '资料', `${safeName} · 资料.md`),
      `# ${safeName} · 资料\n\n> 术语、出处与相关资料。\n`
    );
    await workspace.open();
    return workspace;
  }
  if (mode === 'vault') {
    if (!password || String(password).trim().length < 8) throw new Error('保险箱密码至少 8 个字符');
    const broker = getKeyBroker();
    const created = await broker.createHeader(password, uid('vault'));
    const header = created.header;
    const keyHandle = created.keyHandle;
    await atomicWriteFile(path.join(root, '.inkwell', 'vault.json'), JSON.stringify(header, null, 2));
    await fsp.mkdir(path.join(root, '.inkwell', 'docs'), { recursive: true });
    await fsp.mkdir(path.join(root, '.inkwell', 'versions'), { recursive: true });
    const workspace = new VaultWorkspace(root, null);
    workspace.broker = broker;
    workspace.keyHandle = keyHandle;
    workspace.header = header;
    workspace.manifest = blankManifest(safeName);
    workspace.manifest.fileOnly = fileOnly === true;
    if (fileOnly !== true) {
      const first = {
        id: uid('doc'),
        path: '正文/第一卷/扉页.md',
        title: '扉页',
        type: 'chapter',
        volumeId: null,
        order: 1,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        wordCount: 0,
        lastAutoVersionAt: 0,
      };
      const volume = {
        id: uid('vol'),
        title: '第一卷',
        order: 1,
        researchDocId: null,
      };
      first.volumeId = volume.id;
      workspace.manifest.volumes.push(volume);
      const research = {
        id: uid('doc'),
        path: `资料/${safeFileStem(safeName)} · 设定集.md`,
        title: `${safeName} · 设定集`,
        type: 'research',
        volumeId: null,
        order: 2,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        wordCount: 0,
        lastAutoVersionAt: 0,
      };
      workspace.manifest.docs[first.id] = first;
      workspace.manifest.docs[research.id] = research;
      workspace.manifest.researchDocs = [research.id];
      workspace.manifest.defaultResearchDocId = research.id;
      workspace.manifest.folders = ['正文', '正文/第一卷', '资料', '便签'];
      await workspace.writeDocFile(
        first,
        '# 扉页\n\n> 在这里写下标题、作者与开篇说明。\n',
        { encoding: 'utf8', eol: '\n', bom: false }
      );
      await workspace.writeDocFile(
        research,
        `# ${safeName} · 设定集\n\n> 人物、地点、术语、常用词句与灵感回链。\n`,
        { encoding: 'utf8', eol: '\n', bom: false }
      );
    }
    await workspace.saveManifest();
    workspace.headerHash = vaultCrypto.headerFingerprint(header);
    if (recoveryConfig) {
      try {
        await recovery.setupRecovery(root, {
          vaultId: header.vaultId,
          keyHandle: workspace.keyHandle,
          broker,
          config: recoveryConfig,
        });
      } catch (err) {
        await broker.destroy(workspace.keyHandle).catch(() => {});
        workspace.keyHandle = null;
        try {
          await fsp.rm(root, { recursive: true, force: true });
        } catch (_) {
          
        }
        throw err;
      }
    }
    return workspace;
  }

  const manifest = blankManifest(safeName);
  await atomicWriteFile(path.join(root, '.inkwell', 'project.json'), JSON.stringify(manifest, null, 2));
  const workspace = new NormalWorkspace(root, null, manifest);
  const firstPath = '正文/第一卷/扉页.md';
  const researchPath = `资料/${safeFileStem(safeName)} · 设定集.md`;
  await fsp.mkdir(path.join(root, '正文', '第一卷'), { recursive: true });
  await fsp.mkdir(path.join(root, '资料'), { recursive: true });
  await fsp.mkdir(path.join(root, '便签'), { recursive: true });
  await atomicWriteFile(path.join(root, ...firstPath.split('/')), '# 扉页\n\n> 在这里写下标题、作者与开篇说明。\n');
  await atomicWriteFile(
    path.join(root, ...researchPath.split('/')),
    `# ${safeName} · 设定集\n\n> 人物、地点、术语、常用词句与灵感回链。\n`
  );
  await workspace.open();
  return workspace;
}

class WorkspaceManager {
  constructor({ settingsStore, send }) {
    this.settingsStore = settingsStore;
    this.send = send;
    this.current = null;
    this.pendingVault = null;
    this.lockedVault = null;
  }

  _releaseCurrentWorkspace() {
    if (this.current) {
      try {
        if (typeof this.current.lock === 'function' && this.current.type === 'vault') this.current.lock();
      } catch (_) {
        
      }
      this.current = null;
    }
    this._quickHydration = null;
    this.pendingVault = null;
    this.lockedVault = null;
  }

  _startQuickHydration(workspace) {
    const run = (async () => {
      try {
        await workspace.reconcile();
        if (!workspace.readOnly) {
          await workspace.saveManifest();
          try {
            await workspace.maintainTrash();
          } catch (_) {
            // 后台清理失败不影响文档打开。
          }
        }
      } catch (_) {
        // 补扫失败时仍保留已载入的清单与快速打开的目标文档，后续可手动重新扫描。
      } finally {
        workspace.quickRel = '';
      }
    })();
    workspace._quickHydration = run;
    this._quickHydration = run;
    const clear = () => {
      if (this._quickHydration === run) this._quickHydration = null;
      if (workspace._quickHydration === run) workspace._quickHydration = null;
    };
    run.then(clear, clear);
    return run;
  }

  async waitForHydration() {
    const pending = this._quickHydration;
    if (!pending) return;
    try {
      await pending;
    } catch (_) {
      // _startQuickHydration 内部已处理错误，这里只负责等待。
    }
  }

  getBootState() {
    const current = this.current;
    if (current && current.type === 'normal') {
      const quickRel = current.quickRel || current._bootQuickRel || '';
      if (quickRel) {
        if (current._bootQuickRel) current._bootQuickRel = '';
        return current.getPublicState({ onlyPaths: [quickRel], quick: true });
      }
    }
    return this.getState();
  }

  async open(root, options = {}) {
    this.stopWatcher();
    this._releaseCurrentWorkspace();
    if (VaultWorkspace.isVault(root)) {
      const header = await VaultWorkspace.readHeader(root);
      this.pendingVault = { root, header, name: path.basename(root) };
      this.current = null;
      return {
        locked: true,
        type: 'vault',
        root,
        name: path.basename(root),
      };
    }
    const workspace = new NormalWorkspace(root, this.settingsStore, undefined, options);
    await workspace.open({ quickFile: options.quickFile || null });
    this.current = workspace;
    this.pendingVault = null;
    this.attachWatcher(workspace);
    
    if (!workspace.externalMeta) {
      await this.settingsStore.addRecent({
        path: root,
        type: 'normal',
        name: workspace.manifest.title,
      });
    }
    if (workspace.quickRel) {
      const rel = workspace.quickRel;
      workspace._bootQuickRel = rel;
      const quickState = workspace.getPublicState({ onlyPaths: [rel], quick: true });
      this._startQuickHydration(workspace);
      return quickState;
    }
    return workspace.getPublicState();
  }

  async openReadOnly(root, { password = null } = {}) {
    this.stopWatcher();
    this._releaseCurrentWorkspace();
    let workspace;
    if (VaultWorkspace.isVault(root)) {
      workspace = new VaultWorkspace(root, this.settingsStore);
      if (!password) {
        const info = {
          locked: true,
          type: 'vault',
          root,
          name: path.basename(root),
          readOnly: true,
        };
        this.pendingVault = { ...info, readOnly: true };
        this.current = null;
        return info;
      }
      await workspace.unlock(password, { readOnly: true });
    } else {
      workspace = new NormalWorkspace(root, this.settingsStore);
      await workspace.open({ readOnly: true });
    }
    workspace.readOnly = true;
    this.current = workspace;
    this.pendingVault = null;
    this.lockedVault = null;
    return workspace.getPublicState();
  }

  attachWatcher(workspace) {
    workspace.startWatcher((payload) => {
      if (this.current !== workspace) return;
      const state = workspace.getPublicState();
      const detail = {
        ...payload,
        workspace: {
          readOnly: state.readOnly,
          type: state.type,
          name: state.name,
          root: state.root,
        },
      };
      this.send('external:changed', detail);
    });
  }

  stopWatcher() {
    if (this.current?.stopWatcher) this.current.stopWatcher();
    if (this.lockedVault?.workspace?.stopWatcher) this.lockedVault.workspace.stopWatcher();
  }

  async getExternalDoc(docId) {
    return this.require().externalDoc(docId);
  }

  async adoptExternalDoc(docId) {
    return this.require().adoptExternalDoc(docId);
  }

  async rescanCurrent() {
    await this.waitForHydration();
    const current = this.current;
    if (!current) return this.getState();
    if (current.type === 'normal' && !current.readOnly) {
      await current.reconcile();
      await current.saveManifest();
      current.invalidate();
    }
    return this.getState();
  }

  async refreshExternal() {
    const workspace = this.require();
    workspace.ensureWritable();
    for (const doc of workspace.allDocs()) {
      try {
        const data = await workspace.readDocFile(doc);
        doc.title = deriveTitle(data.content, path.basename(doc.path).replace(/\.[^.]+$/, ''));
        doc.wordCount = countWords(data.content);
        doc.updatedAt = new Date().toISOString();
        workspace._cache.set(doc.id, {
          content: data.content,
          encoding: data.encoding || 'utf8',
          eol: data.eol || '\n',
          bom: data.bom === true,
          styles: Array.isArray(data.styles) ? data.styles : [],
        });
      } catch (_) {
        workspace.invalidate(doc.id);
      }
    }
    await workspace.saveManifest();
    return workspace.getPublicState();
  }

  async unlock(password) {
    if (!this.pendingVault && !this.lockedVault) throw new Error('没有待解锁的保险箱');
    const info = this.pendingVault || this.lockedVault;
    const workspace = new VaultWorkspace(info.root, this.settingsStore);
    await workspace.unlock(password, { readOnly: info.readOnly === true });
    workspace.readOnly = info.readOnly === true;
    this.current = workspace;
    this.pendingVault = null;
    this.lockedVault = null;
    if (!workspace.readOnly) this.attachWatcher(workspace);
    if (!workspace.readOnly) {
      await this.settingsStore.addRecent({
        path: info.root,
        type: 'vault',
        name: workspace.manifest.title,
      });
    }
    
    try {
      recovery.getRecoveryService()?.onVaultUnlocked(workspace.header?.vaultId);
    } catch (_) {
      
    }
    return workspace.getPublicState();
  }

  
  async unlockWithVaultKeyHandle(root, keyHandle, { broker = null } = {}) {
    const info = this.pendingVault || this.lockedVault;
    if (!info || !info.root) throw new Error('没有等待解锁的保险箱');
    if (path.resolve(info.root).toLowerCase() !== path.resolve(root).toLowerCase()) {
      const err = new Error('目标保险箱不是当前等待解锁的保险箱');
      err.code = 'vault-not-pending';
      throw err;
    }
    const workspace = new VaultWorkspace(info.root, this.settingsStore);
    await workspace.unlockWithKeyHandle(keyHandle, {
      readOnly: info.readOnly === true,
      broker: broker || getKeyBroker(),
    });
    workspace.readOnly = info.readOnly === true;
    this.current = workspace;
    this.pendingVault = null;
    this.lockedVault = null;
    if (!workspace.readOnly) this.attachWatcher(workspace);
    if (!workspace.readOnly) {
      await this.settingsStore.addRecent({
        path: info.root,
        type: 'vault',
        name: workspace.manifest.title,
      });
    }
    try {
      recovery.getRecoveryService()?.onVaultUnlocked(workspace.header?.vaultId);
    } catch (_) {
      
    }
    return workspace.getPublicState();
  }

  async changeVaultPassword(newPassword) {
    const workspace = this.require();
    if (workspace.type !== 'vault') throw new Error('只有加密保险箱可以修改密码');
    workspace.ensureWritable();
    const result = await workspace.changePassword(newPassword);
    try {
      recovery.getRecoveryService()?.cancelPending(workspace.header?.vaultId);
    } catch (_) {
      
    }
    return result;
  }

  lock(reason = 'manual') {
    if (!this.current || this.current.type !== 'vault') return { locked: false };
    this.stopWatcher();
    const info = { root: this.current.root, name: this.current.name, readOnly: this.current.readOnly === true };
    this.current.lock();
    this.current = null;
    this.lockedVault = info;
    this.send('vault:locked', { reason, name: info.name, root: info.root });
    return { locked: true, name: info.name, root: info.root };
  }

  getLockedInfo() {
    return this.lockedVault
      ? {
          locked: true,
          type: 'vault',
          name: this.lockedVault.name,
          root: this.lockedVault.root,
          readOnly: this.lockedVault.readOnly === true,
        }
      : null;
  }

  async close() {
    await this.waitForHydration();
    this.stopWatcher();
    if (this.current && this.current.type === 'vault') this.current.lock();
    this.current = null;
    this.pendingVault = null;
    this.lockedVault = null;
    return { ok: true };
  }

  require() {
    if (!this.current) throw new Error('请先打开一个工作区');
    return this.current;
  }

  getState() {
    if (this.current) return this.current.getPublicState();
    if (this.lockedVault) return { ...this.lockedVault, locked: true, type: 'vault' };
    return null;
  }

  async create({ mode, parentPath, name, password, recovery: recoveryConfig, fileOnly = false }) {
    this.stopWatcher();
    this._releaseCurrentWorkspace();
    const workspace = await createProject({ mode, parentPath, name, password, recovery: recoveryConfig, fileOnly });
    this.current = workspace;
    this.pendingVault = null;
    this.lockedVault = null;
    if (mode !== 'vault') this.attachWatcher(workspace);
    await this.settingsStore.addRecent({
      path: workspace.root,
      type: mode === 'vault' ? 'vault' : 'normal',
      name: workspace.manifest.title,
    });
    return workspace.getPublicState();
  }

  async createWithDialog({ mode, name, password, parentPath, recovery: recoveryConfig, fileOnly = false }) {
    return this.create({ mode, parentPath, name, password, recovery: recoveryConfig, fileOnly });
  }
}

module.exports = {
  BaseWorkspace,
  NormalWorkspace,
  VaultWorkspace,
  WorkspaceManager,
  createProject,
  blankManifest,
  stripInkComments,
  safeCommentJson,
};
