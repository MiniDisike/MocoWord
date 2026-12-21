
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.InkAnnotations = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = 2;
  const ANNO_PREFIX = '<!-- ink:anno ';
  const ANNO_HEADER_PREFIX = '<!-- ink:annotations ';
  const ANNO_ENTRY_PREFIX = '<!-- ink:annotation ';
  const DEFAULT_COLOR = '#c8402f';
  const DEFAULT_BG = '';
  const DEFAULT_FONT = 'KaiTi, STKaiti, "Kaiti SC", "楷体", "Noto Serif SC", serif';
  
  const MAX_ATTACHMENTS = 50;
  const MAX_LINKS = 50;
  const MAX_REFS = 100;
  const MAX_IMAGE_CHARS = 4000000;
  
  const MAX_ANNOTATION_ENTRIES = 100000;
  const MAX_LINK_LABEL_CHARS = 80;
  const MAX_LINK_QUOTE_CHARS = 100000;
  const MAX_SPANS = 500;
  const DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i;
  
  const INLINE_MARKER_RE = /<!--\s*ink:anno\s+(\{.*?\})\s*-->/g;
  const ANCHORED_MARKER_RE = /^<!--\s*ink:anno\s+\{.*?\}\s*-->/;

  function newId(prefix = 'ann') {
    let random = '';
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        random = crypto.randomUUID().replace(/-/g, '').slice(0, 24);
      }
    } catch (_) {
      random = '';
    }
    if (!random) random = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`.slice(0, 24);
    return `${prefix}_${random}`;
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function toText(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  function normalizeEol(text) {
    return toText(text).replace(/\r\n?/g, '\n');
  }

  
  function flattenNote(value) {
    return toText(value).replace(/\r\n?|\n/g, ' ').replace(/\u0000/g, '');
  }

  function cleanMultiline(value, max = Infinity) {
    const cleaned = toText(value).replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
    return max === Infinity ? cleaned : cleaned.slice(0, max);
  }

  function safeJson(obj) {
    return JSON.stringify(obj)
      .replace(/--/g, '\\u002d\\u002d')
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e');
  }

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function normalizeColor(value) {
    const raw = String(value ?? '').trim().slice(0, 32);
    if (!raw) return '';
    return /^#[0-9a-fA-F]{3,8}$/.test(raw) ? raw : '';
  }

  function normalizeSpans(raw, textLength) {
    const length = Math.max(0, Math.round(Number(textLength) || 0));
    if (!length) return [];
    const out = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      if (!item || typeof item !== 'object') continue;
      const from = Math.round(Number(item.from));
      const to = Math.round(Number(item.to));
      const color = normalizeColor(item.color);
      if (!Number.isFinite(from) || !Number.isFinite(to) || !color) continue;
      const a = Math.max(0, Math.min(length, from));
      const b = Math.max(0, Math.min(length, to));
      if (b <= a) continue;
      out.push({ from: a, to: b, color });
    }
    out.sort((a, b) => a.from - b.from || a.to - b.to);
    const merged = [];
    for (const span of out) {
      const prev = merged[merged.length - 1];
      const from = prev && span.from < prev.to ? prev.to : span.from;
      if (span.to <= from) continue;
      if (prev && prev.color === span.color && prev.to === from) prev.to = span.to;
      else merged.push({ from, to: span.to, color: span.color });
      if (merged.length >= MAX_SPANS) break;
    }
    return merged;
  }

  function spansToSegments(text, spans) {
    const src = toText(text);
    const list = normalizeSpans(spans, src.length);
    const out = [];
    let cursor = 0;
    for (const span of list) {
      if (span.from > cursor) out.push({ text: src.slice(cursor, span.from), color: '' });
      out.push({ text: src.slice(span.from, span.to), color: span.color });
      cursor = span.to;
    }
    if (cursor < src.length) out.push({ text: src.slice(cursor), color: '' });
    return out;
  }

  function mapSpansThroughEdit(spans, editFrom, editTo, insertedLength) {
    const first = Math.max(0, Math.round(Number(editFrom) || 0));
    const last = Math.max(first, Math.round(Number(editTo) || 0));
    const inserted = Math.max(0, Math.round(Number(insertedLength) || 0));
    const delta = inserted - (last - first);
    const out = [];
    for (const span of Array.isArray(spans) ? spans : []) {
      if (!span || typeof span !== 'object') continue;
      let from = Math.round(Number(span.from));
      let to = Math.round(Number(span.to));
      const color = normalizeColor(span.color);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || !color) continue;
      if (to <= first) {
        
      } else if (from >= last) {
        from += delta;
        to += delta;
      } else {
        if (from >= first && to <= last && !(from === first && to === last)) continue;
        from = from < first ? from : first;
        to = to > last ? to + delta : first + inserted;
      }
      if (to > from) out.push({ from, to, color });
    }
    return out;
  }

  function setSpanColor(spans, from, to, color, textLength) {
    const length = Math.max(0, Math.round(Number(textLength) || 0));
    const start = Math.max(0, Math.min(length, Math.round(Number(from) || 0)));
    const end = Math.max(start, Math.min(length, Math.round(Number(to) || 0)));
    const list = normalizeSpans(spans, length);
    if (end <= start) return list;
    const next = [];
    for (const span of list) {
      if (span.to <= start || span.from >= end) {
        next.push(span);
        continue;
      }
      if (span.from < start) next.push({ from: span.from, to: start, color: span.color });
      if (span.to > end) next.push({ from: end, to: span.to, color: span.color });
    }
    const ink = normalizeColor(color);
    if (ink) next.push({ from: start, to: end, color: ink });
    return normalizeSpans(next, length);
  }

  function spanColorAt(spans, offset) {
    const pos = Math.round(Number(offset) || 0);
    for (const span of normalizeSpans(spans, Math.max(pos + 1, 0))) {
      if (pos >= span.from && pos < span.to) return span.color;
    }
    return '';
  }

  function normalizeExternalUrl(value) {
    let raw = String(value || '').trim();
    if (!raw) return '';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
    try {
      const url = new URL(raw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
      return url.href.slice(0, 2000);
    } catch (_) {
      return '';
    }
  }

  

  function splitLinesWithOffsets(text) {
    const src = toText(text);
    const lines = [];
    let start = 0;
    for (let i = 0; i <= src.length; i += 1) {
      if (i === src.length || src[i] === '\n') {
        let contentEnd = i;
        let eol = '';
        if (i < src.length) eol = '\n';
        if (contentEnd > start && src[contentEnd - 1] === '\r') {
          contentEnd -= 1;
          if (eol) eol = '\r\n';
        }
        lines.push({
          text: src.slice(start, contentEnd),
          from: start,
          to: contentEnd,
          next: i < src.length ? i + 1 : i,
          eol,
        });
        start = i + 1;
      }
    }
    return lines;
  }

  function lineNumberAt(text, offset) {
    const src = toText(text);
    const target = Math.max(0, Math.min(src.length, Number(offset) || 0));
    let line = 1;
    for (let i = 0; i < target; i += 1) {
      if (src.charCodeAt(i) === 10) line += 1;
    }
    return line;
  }

  function collapseWhitespace(text) {
    return toText(text).replace(/\s+/g, ' ').trim();
  }

  function truncateChars(text, max) {
    const chars = Array.from(toText(text));
    if (chars.length <= max) return chars.join('');
    return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
  }

  

  function fenceLineFlags(lines) {
    const flags = new Array(lines.length).fill(false);
    let fenceChar = '';
    let fenceLen = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const text = lines[i] && lines[i].text !== undefined ? lines[i].text : lines[i];
      if (fenceChar) {
        flags[i] = true;
        const close = toText(text).match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
        if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
          fenceChar = '';
          fenceLen = 0;
        }
        continue;
      }
      const m = toText(text).match(/^\s{0,3}(`{3,}|~{3,})/);
      if (m) {
        fenceChar = m[1][0];
        fenceLen = m[1].length;
        flags[i] = true;
      }
    }
    return flags;
  }

  function isLineInFence(text, lineNo) {
    const lines = normalizeEol(text).split('\n');
    const flags = fenceLineFlags(lines);
    const idx = Math.max(0, Math.min(lines.length - 1, (Number(lineNo) || 1) - 1));
    return flags[idx] === true;
  }

  
  function indentedCodeFlags(lines) {
    const flags = new Array(lines.length).fill(false);
    let inIndented = false;
    let prevBlank = true;
    for (let i = 0; i < lines.length; i += 1) {
      const text = lines[i] && lines[i].text !== undefined ? lines[i].text : lines[i];
      const src = toText(text);
      if (!/\S/.test(src)) {
        prevBlank = true;
        continue;
      }
      const indented = /^(?: {4}|\t)/.test(src);
      if (indented && (prevBlank || inIndented)) {
        flags[i] = true;
        inIndented = true;
      } else {
        inIndented = false;
      }
      prevBlank = false;
    }
    return flags;
  }

  
  function codeLineFlags(lines) {
    const fenced = fenceLineFlags(lines);
    const indented = indentedCodeFlags(lines);
    return fenced.map((value, index) => value || indented[index]);
  }

  
  function inlineCodeRanges(lineText) {
    const src = toText(lineText);
    if (src.indexOf('`') < 0) return [];
    
    let masked = src.indexOf('ink:anno') >= 0 ? src.replace(INLINE_MARKER_RE, (whole) => ' '.repeat(whole.length)) : src;
    INLINE_MARKER_RE.lastIndex = 0;
    const ranges = [];
    let i = 0;
    while (i < masked.length) {
      if (masked[i] !== '`') {
        i += 1;
        continue;
      }
      let run = 1;
      while (masked[i + run] === '`') run += 1;
      let j = i + run;
      let close = -1;
      while (j < masked.length) {
        if (masked[j] !== '`') {
          j += 1;
          continue;
        }
        let k = j;
        while (masked[k] === '`') k += 1;
        if (k - j === run) {
          close = k;
          break;
        }
        j = k;
      }
      if (close < 0) {
        i += run;
        continue;
      }
      ranges.push({ from: i, to: close });
      i = close;
    }
    return ranges;
  }

  

  function normalizeStyle(raw, textLength) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const style = {};
    const fontFamily = String(src.fontFamily || '').trim().slice(0, 200);
    if (fontFamily) style.fontFamily = fontFamily;
    if (Object.prototype.hasOwnProperty.call(src, 'color')) style.color = normalizeColor(src.color);
    if (Object.prototype.hasOwnProperty.call(src, 'background')) style.background = normalizeColor(src.background);
    const spans = normalizeSpans(src.spans, textLength);
    if (spans.length) style.spans = spans;
    return style;
  }

  function withSpans(style, spans) {
    const next = { ...(style && typeof style === 'object' ? style : {}) };
    if (Array.isArray(spans) && spans.length) next.spans = spans;
    else delete next.spans;
    return next;
  }

  function normalizeImages(raw) {
    const out = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      if (!item || typeof item !== 'object') continue;
      const src = String(item.src || '').trim();
      if (!src || src.length > MAX_IMAGE_CHARS || !DATA_IMAGE_RE.test(src)) continue;
      out.push({
        id: String(item.id || newId('img')).slice(0, 80),
        kind: item.kind === 'drawing' ? 'drawing' : 'image',
        src,
        name: String(item.name || item.alt || '').slice(0, 120),
        w: clampInt(item.w, 0, 10000, 0),
        h: clampInt(item.h, 0, 10000, 0),
      });
      if (out.length >= MAX_ATTACHMENTS) break;
    }
    return out;
  }

  function normalizeLinks(raw) {
    const out = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      if (!item || typeof item !== 'object') continue;
      const url = normalizeExternalUrl(item.url);
      if (!url) continue;
      out.push({
        id: String(item.id || newId('lnk')).slice(0, 80),
        url,
        title: String(item.title || '').replace(/\s+/g, ' ').trim().slice(0, 120),
      });
      if (out.length >= MAX_LINKS) break;
    }
    return out;
  }

  function normalizeRefs(raw) {
    const out = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      if (!item || typeof item !== 'object') continue;
      const docId = String(item.docId || item.id || '').slice(0, 80);
      const title = String(item.title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
      const refPath = String(item.path || '').replace(/\\/g, '/').replace(/^\/+/, '').slice(0, 400);
      if (!docId && !title && !refPath) continue;
      out.push({
        id: String(item.id || newId('ref')).slice(0, 80),
        docId,
        title,
        path: refPath,
        quote: collapseWhitespace(item.quote).slice(0, MAX_LINK_QUOTE_CHARS),
      });
      if (out.length >= MAX_REFS) break;
    }
    return out;
  }

  function normalizeData(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    let anchor = ['range', 'line', 'caret'].includes(src.anchor) ? src.anchor : '';
    if (!anchor) anchor = src.anchor === 'caret' ? 'caret' : src.scope === 'line' ? 'line' : 'range';
    let quote = cleanMultiline(src.quote);
    let lineText = cleanMultiline(src.lineText);
    if (anchor === 'caret') quote = '';
    if (anchor === 'line' && !quote && lineText) quote = lineText;
    const text = cleanMultiline(src.text);
    const rawId = typeof src.id === 'string' ? src.id.trim() : '';
    const data = {
      v: VERSION,
      id: rawId ? rawId.slice(0, 80) : newId('ann'),
      anchor,
      quote,
      lineText,
      line: clampInt(src.line, 0, 100000000, 0),
      text,
      images: normalizeImages(src.images),
      links: normalizeLinks(src.links),
      refs: normalizeRefs(src.refs),
      style: normalizeStyle(src.style, text.length),
    };
    if (Number.isFinite(Number(src.column))) data.column = clampInt(src.column, 0, 1000000, 0);
    if (typeof src.createdAt === 'string' && src.createdAt) data.createdAt = src.createdAt.slice(0, 40);
    if (src.unresolved === true) data.unresolved = true;
    return data;
  }

  function serializeMarker(data) {
    return `${ANNO_PREFIX}${safeJson(normalizeData(data))} -->`;
  }

  function createAnnotation({ anchor = 'range', quote = '', lineText = '', line = 0, column = null } = {}) {
    const data = normalizeData({
      id: newId('ann'),
      anchor,
      quote,
      lineText,
      line,
      text: '',
      images: [],
      links: [],
      style: {},
      createdAt: nowIso(),
    });
    if (column !== null && Number.isFinite(Number(column))) data.column = clampInt(column, 0, 1000000, 0);
    return data;
  }

  function parseMarkerText(text) {
    const m = toText(text).match(/^<!--\s*ink:anno\s+(\{.*?\})\s*-->$/);
    if (!m) return null;
    try {
      const raw = JSON.parse(m[1]);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
      return normalizeData(raw);
    } catch (_) {
      return null;
    }
  }

  function parseLineMarkers(lineText) {
    const out = [];
    const src = toText(lineText);
    if (src.indexOf('ink:anno') < 0) return out;
    const codeRanges = inlineCodeRanges(src);
    INLINE_MARKER_RE.lastIndex = 0;
    let m;
    while ((m = INLINE_MARKER_RE.exec(src))) {
      if (codeRanges.length && codeRanges.some((range) => m.index >= range.from && m.index < range.to)) continue;
      let raw;
      try {
        raw = JSON.parse(m[1]);
      } catch (_) {
        continue;
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      if (typeof raw.id !== 'string' || !raw.id.trim()) continue;
      out.push({ from: m.index, to: m.index + m[0].length, data: normalizeData(raw) });
    }
    return out;
  }

  function stripLineMarkers(lineText) {
    const markers = parseLineMarkers(lineText);
    if (!markers.length) return toText(lineText);
    let out = '';
    let cursor = 0;
    for (const m of markers) {
      out += lineText.slice(cursor, m.from);
      cursor = m.to;
    }
    out += lineText.slice(cursor);
    return out;
  }

  
  function stripAnnotations(text) {
    const src = toText(text);
    if (!src || src.indexOf('ink:anno') < 0) return src;
    const lines = splitLinesWithOffsets(src);
    const protectedLines = codeLineFlags(lines);
    let changed = false;
    let out = '';
    for (let i = 0; i < lines.length; i += 1) {
      let line = lines[i].text;
      if (!protectedLines[i] && line.indexOf('ink:anno') >= 0) {
        const markers = parseLineMarkers(line);
        if (markers.length) {
          let rebuilt = '';
          let cursor = 0;
          for (const m of markers) {
            rebuilt += line.slice(cursor, m.from);
            cursor = m.to;
          }
          rebuilt += line.slice(cursor);
          line = rebuilt;
          changed = true;
        }
      }
      out += line + lines[i].eol;
    }
    return changed ? out : src;
  }

  

  
  function parseAnnotations(text) {
    const raw = normalizeEol(text);
    if (!raw || raw.indexOf('ink:anno') < 0) return [];
    const lines = splitLinesWithOffsets(raw);
    const protectedLines = codeLineFlags(lines);
    const entries = [];
    const markerRanges = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (protectedLines[i] || lines[i].text.indexOf('ink:anno') < 0) continue;
      for (const m of parseLineMarkers(lines[i].text)) {
        const from = lines[i].from + m.from;
        const to = lines[i].from + m.to;
        entries.push({
          id: m.data.id,
          data: m.data,
          anchor: m.data.anchor,
          line: i + 1,
          lineIndex: i,
          lineFrom: lines[i].from,
          lineTo: lines[i].to,
          markerFrom: from,
          markerTo: to,
        });
        markerRanges.push({ from, to });
      }
    }
    if (!entries.length) return [];
    markerRanges.sort((a, b) => a.from - b.from);
    const markerByTo = new Map();
    for (const range of markerRanges) {
      if (!markerByTo.has(range.to)) markerByTo.set(range.to, range);
    }
    
    let order = 0;
    for (const entry of entries) {
      order += 1;
      entry.markerIndex = order;
    }
    const lineCleanCache = new Map();
    const getLineClean = (lineIdx) => {
      if (!lineCleanCache.has(lineIdx)) lineCleanCache.set(lineIdx, stripLineMarkers(lines[lineIdx].text));
      return lineCleanCache.get(lineIdx);
    };
    for (const entry of entries) {
      const data = entry.data;
      entry.lineTextCurrent = getLineClean(entry.lineIndex);
      if (data.anchor === 'caret') {
        entry.anchorFrom = entry.markerFrom;
        entry.anchorTo = entry.markerFrom;
        entry.currentQuote = '';
        continue;
      }
      if (data.anchor === 'line') {
        entry.anchorFrom = entry.lineFrom;
        entry.anchorTo = entry.lineTo;
        entry.currentQuote = entry.lineTextCurrent;
        continue;
      }
      
      const length = data.quote.length;
      if (!length) {
        entry.anchorFrom = entry.markerFrom;
        entry.anchorTo = entry.markerFrom;
        entry.currentQuote = '';
        continue;
      }
      let pos = entry.markerFrom;
      let remaining = length;
      const chars = [];
      let guard = 0;
      while (remaining > 0 && guard < 200000) {
        guard += 1;
        const adjacent = markerByTo.get(pos);
        if (adjacent) {
          pos = adjacent.from;
          continue;
        }
        if (pos <= 0) break;
        
        pos -= 1;
        const inside = markerRanges.find((r) => pos >= r.from && pos < r.to);
        if (inside) {
          pos = inside.from;
          continue;
        }
        chars.push(raw[pos]);
        remaining -= 1;
      }
      entry.anchorFrom = pos;
      entry.anchorTo = entry.markerFrom;
      entry.currentQuote = chars.reverse().join('');
    }
    return entries;
  }

  function countAnnotations(text) {
    const src = toText(text);
    if (!src || src.indexOf('ink:anno') < 0) return 0;
    return parseAnnotations(src).length;
  }

  function annotationMarkerRanges(text) {
    return parseAnnotations(text).map((e) => ({ from: e.markerFrom, to: e.markerTo }));
  }

  function insertMarkerAt(text, position, data) {
    const raw = normalizeEol(text);
    const length = raw.length;
    let pos = Math.max(0, Math.min(length, Number(position) || 0));
    
    let guard = 0;
    while (pos < length && guard < 64) {
      guard += 1;
      const m = raw.slice(pos).match(ANCHORED_MARKER_RE);
      if (!m) break;
      const dataCheck = parseMarkerText(m[0]);
      if (!dataCheck) break;
      pos += m[0].length;
    }
    const marker = serializeMarker(data);
    return {
      insertAt: pos,
      insertText: marker,
      markerFrom: pos,
      markerTo: pos + marker.length,
      content: raw.slice(0, pos) + marker + raw.slice(pos),
      id: data.id,
    };
  }

  function updateMarkerChange(text, id, data) {
    const entry = parseAnnotations(text).find((item) => item.id === id);
    if (!entry) return null;
    return { from: entry.markerFrom, to: entry.markerTo, insert: serializeMarker(data) };
  }

  function removeMarkerChange(text, id) {
    const entry = parseAnnotations(text).find((item) => item.id === id);
    if (!entry) return null;
    return { from: entry.markerFrom, to: entry.markerTo, insert: '', cursorOffset: entry.markerFrom };
  }

  

  
  function buildCleanInfo(text) {
    const raw = normalizeEol(text);
    const lines = splitLinesWithOffsets(raw);
    const protectedLines = codeLineFlags(lines);
    const cleanChars = [];
    const cleanToRaw = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const markers = !protectedLines[i] && line.text.indexOf('ink:anno') >= 0 ? parseLineMarkers(line.text) : [];
      let cursor = 0;
      for (const m of markers) {
        for (let k = cursor; k < m.from; k += 1) {
          cleanChars.push(line.text[k]);
          cleanToRaw.push(line.from + k);
        }
        cursor = m.to;
      }
      for (let k = cursor; k < line.text.length; k += 1) {
        cleanChars.push(line.text[k]);
        cleanToRaw.push(line.from + k);
      }
      if (line.eol) {
        cleanChars.push('\n');
        cleanToRaw.push(line.to);
      }
    }
    const cleanText = cleanChars.join('');
    const cleanLines = [];
    let start = 0;
    for (let i = 0; i <= cleanText.length; i += 1) {
      if (i === cleanText.length || cleanText[i] === '\n') {
        cleanLines.push({ text: cleanText.slice(start, i), start, end: i });
        start = i + 1;
      }
    }
    return { raw, rawLines: lines, cleanText, cleanToRaw, cleanLines };
  }

  function cleanBoundaryToRaw(info, cleanIndex) {
    const idx = Math.max(0, Math.min(info.cleanText.length, Number(cleanIndex) || 0));
    if (idx >= info.cleanText.length) return info.raw.length;
    return info.cleanToRaw[idx];
  }

  function rawLineTextWithoutMarkers(info, rawLineIdx) {
    const line = (info.raw.match(/[^\n]*/g) || [])[rawLineIdx] || '';
    return stripLineMarkers(line);
  }

  

  const INLINE_TOKEN_RE =
    /!\[([^\]\n]*)\]\([^)\n]*\)|\[([^\]\n]+)\]\([^)\n]*\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|_([^_\n]+)_|<[^>\n]+>|\\([\\`*_{}\[\]()#+\-.!>])/g;

  function stripBlockPrefix(line) {
    let offset = 0;
    let rest = line;
    for (let guard = 0; guard < 8; guard += 1) {
      const m = rest.match(/^(\s{0,3})(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/);
      if (!m) break;
      offset += m[0].length;
      rest = rest.slice(m[0].length);
    }
    return offset;
  }

  function pushMapped(out, map, base, text, start) {
    const src = toText(text);
    for (let k = 0; k < src.length; k += 1) {
      out.push(src[k]);
      map.push(base[start + k]);
    }
  }

  function inlineToPlain(line, baseMap, lineRawMap, out, map) {
    const offset = stripBlockPrefix(line);
    const body = line.slice(offset);
    let last = 0;
    let m;
    INLINE_TOKEN_RE.lastIndex = 0;
    while ((m = INLINE_TOKEN_RE.exec(body))) {
      for (let k = last; k < m.index; k += 1) {
        out.push(body[k]);
        map.push(baseMap[offset + k]);
      }
      const fullStart = offset + m.index;
      const groupIdx = [1, 2, 3, 4, 5, 6, 7, 8].find((idx) => m[idx] !== undefined);
      if (groupIdx) {
        const innerOffset = groupIdx <= 2 ? (groupIdx === 1 ? 2 : 1) : groupIdx === 3 ? 1 : 2;
        pushMapped(out, map, baseMap, m[groupIdx], fullStart + innerOffset);
      } else if (m[9] !== undefined) {
        out.push(m[9]);
        map.push(baseMap[fullStart + 1]);
      }
      last = m.index + m[0].length;
    }
    for (let k = last; k < body.length; k += 1) {
      out.push(body[k]);
      map.push(baseMap[offset + k]);
    }
  }

  
  function plainTextWithMap(text) {
    const raw = normalizeEol(text);
    const lines = splitLinesWithOffsets(raw);
    const protectedLines = codeLineFlags(lines);
    const out = [];
    const map = [];
    let inFence = false;
    let wroteLine = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const markers = !protectedLines[i] && line.text.indexOf('ink:anno') >= 0 ? parseLineMarkers(line.text) : [];
      const cleanChars = [];
      const rawMap = [];
      let cursor = 0;
      for (const m of markers) {
        for (let k = cursor; k < m.from; k += 1) {
          cleanChars.push(line.text[k]);
          rawMap.push(line.from + k);
        }
        cursor = m.to;
      }
      for (let k = cursor; k < line.text.length; k += 1) {
        cleanChars.push(line.text[k]);
        rawMap.push(line.from + k);
      }
      const cleanLine = cleanChars.join('');
      const trimmed = cleanLine.trim();
      if (/^\s*<!--\s*ink:[\s\S]*?-->\s*$/.test(cleanLine)) continue;
      if (/^(```|~~~)/.test(trimmed)) {
        inFence = !inFence;
        continue;
      }
      if (!inFence && /^([-*_])(\s*\1){2,}\s*$/.test(cleanLine)) continue;
      if (wroteLine) {
        out.push('\n');
        map.push(line.from);
      }
      wroteLine = true;
      if (inFence) {
        for (let k = 0; k < cleanLine.length; k += 1) {
          out.push(cleanLine[k]);
          map.push(rawMap[k]);
        }
      } else {
        inlineToPlain(cleanLine, rawMap, rawMap, out, map);
      }
    }
    return { text: out.join(''), map };
  }

  function normalizedPlainWithMap(rawFlat, rawMap) {
    const out = [];
    const map = [];
    let pendingSpace = -1;
    for (let i = 0; i < rawFlat.length; i += 1) {
      const ch = rawFlat[i];
      if (/\s/.test(ch)) {
        if (out.length && pendingSpace < 0) pendingSpace = rawMap[i];
        continue;
      }
      if (pendingSpace >= 0) {
        out.push(' ');
        map.push(pendingSpace);
        pendingSpace = -1;
      }
      out.push(ch);
      map.push(rawMap[i]);
    }
    return { text: out.join(''), map };
  }

  
  function findQuoteInContent(text, quote, range = null) {
    const wanted = collapseWhitespace(quote);
    if (!wanted) return null;
    const { text: flat, map } = plainTextWithMap(text);
    const norm = normalizedPlainWithMap(flat, map);
    const hasRange = range && Number.isFinite(Number(range.startIdx)) && Number.isFinite(Number(range.endIdx));
    const minIdx = hasRange ? Number(range.startIdx) : 0;
    const maxIdx = hasRange ? Number(range.endIdx) : norm.text.length;
    let searchFrom = 0;
    let index = -1;
    while (searchFrom <= norm.text.length) {
      const found = norm.text.indexOf(wanted, searchFrom);
      if (found < 0) break;
      if (!hasRange) {
        index = found;
        break;
      }
      const rawFrom = norm.map[found];
      const rawTo = norm.map[found + wanted.length - 1] + 1;
      if (rawFrom >= minIdx && rawTo <= maxIdx) {
        index = found;
        break;
      }
      searchFrom = found + 1;
    }
    if (index < 0) return null;
    const from = norm.map[index];
    const to = norm.map[index + wanted.length - 1] + 1;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
    return { from, to, line: lineNumberAt(normalizeEol(text), from), matched: wanted };
  }

  

  const LINK_RE = /@\[([^\]\r\n]+)\]\((ink:doc\/[^)\r\n]+)\)/g;
  const REF_TOKEN_RE = /@\[([^\]\r\n]+)\]\(ink:ref\/([A-Za-z0-9_-]+)\)/g;

  
  function buildRefToken(label, refId) {
    return `@[${cleanLabel(label)}](ink:ref/${encodeURIComponent(String(refId || '').trim())})`;
  }

  function findRefTokens(text) {
    const src = toText(text);
    const out = [];
    REF_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = REF_TOKEN_RE.exec(src))) {
      let refId = m[2];
      try { refId = decodeURIComponent(refId); } catch (_) {  }
      out.push({ from: m.index, to: m.index + m[0].length, raw: m[0], label: m[1], refId });
    }
    return out;
  }

  function remapRefs(refs, docs) {
    const list = normalizeDocs(docs);
    const out = normalizeRefs(refs);
    if (!list.length) return out;
    return out.map((ref) => {
      const target = findDocForLink({ docId: ref.docId, path: ref.path, title: ref.title }, list);
      if (!target) return ref;
      return { ...ref, docId: target.id, title: target.title || ref.title, path: target.path || ref.path };
    });
  }

  function cleanLabel(label) {
    return truncateChars(toText(label).replace(/[\[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim(), MAX_LINK_LABEL_CHARS) || '引用';
  }

  function formatLinkLabel(title, quote) {
    const cleanTitle = toText(title).replace(/\s+/g, ' ').trim() || '未命名';
    const cleanQuote = collapseWhitespace(quote);
    if (!cleanQuote) return cleanTitle;
    return `${cleanTitle} · “${truncateChars(cleanQuote, 22)}”`;
  }

  function encodeQuery(params) {
    const parts = [];
    for (const key of ['title', 'path', 'q']) {
      const value = toText(params[key]);
      if (!value) continue;
      const encoded = encodeURIComponent(value.slice(0, key === 'q' ? MAX_LINK_QUOTE_CHARS : 400)).replace(/[()'!*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
      parts.push(`${key}=${encoded}`);
    }
    return parts.join('&');
  }

  function buildInkDocUrl({ docId, title = '', path = '', quote = '' } = {}) {
    const id = encodeURIComponent(String(docId || '').trim());
    const query = encodeQuery({ title, path, q: collapseWhitespace(quote) });
    return `ink:doc/${id}${query ? `?${query}` : ''}`;
  }

  function parseInkDocUrl(url) {
    const raw = toText(url);
    if (!/^ink:doc\//i.test(raw)) return null;
    const rest = raw.slice('ink:doc/'.length);
    const qIndex = rest.indexOf('?');
    const idPart = qIndex >= 0 ? rest.slice(0, qIndex) : rest;
    const query = qIndex >= 0 ? rest.slice(qIndex + 1) : '';
    let docId = idPart;
    try {
      docId = decodeURIComponent(idPart);
    } catch (_) {
      
    }
    const params = { docId, title: '', path: '', quote: '' };
    for (const pair of query.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const key = eq >= 0 ? pair.slice(0, eq) : pair;
      const value = eq >= 0 ? pair.slice(eq + 1) : '';
      let decoded = value;
      try {
        decoded = decodeURIComponent(value.replace(/\+/g, '%20'));
      } catch (_) {
        
      }
      if (key === 'title') params.title = decoded;
      else if (key === 'path') params.path = decoded.replace(/\\/g, '/').replace(/^\/+/, '');
      else if (key === 'q') params.quote = decoded;
    }
    return params;
  }

  function buildInkLink({ docId, title = '', path = '', quote = '', label = '' }) {
    const cleanQuote = collapseWhitespace(quote).slice(0, MAX_LINK_QUOTE_CHARS);
    const cleanTitle = toText(title).replace(/[\r\n]+/g, ' ').trim();
    const cleanPath = toText(path).replace(/\\/g, '/').replace(/^\/+/, '');
    const url = buildInkDocUrl({ docId, title: cleanTitle, path: cleanPath, quote: cleanQuote });
    const display = label ? cleanLabel(label) : formatLinkLabel(cleanTitle, cleanQuote);
    return `@[${display}](${url})`;
  }

  function findInkLinks(text) {
    const src = toText(text);
    const out = [];
    LINK_RE.lastIndex = 0;
    let m;
    while ((m = LINK_RE.exec(src))) {
      const parsed = parseInkDocUrl(m[2]);
      if (!parsed) continue;
      out.push({ from: m.index, to: m.index + m[0].length, raw: m[0], label: m[1], url: m[2], ...parsed });
    }
    return out;
  }

  function normalizeDocs(docs) {
    return (Array.isArray(docs) ? docs : [])
      .filter((doc) => doc && (doc.id || doc.docId))
      .map((doc) => ({
        id: String(doc.id || doc.docId),
        title: toText(doc.title),
        path: toText(doc.path).replace(/\\/g, '/').replace(/^\/+/, ''),
        type: toText(doc.type),
      }));
  }

  function findDocForLink(link, docs) {
    const list = normalizeDocs(docs);
    if (link.docId) {
      const byId = list.find((doc) => doc.id === link.docId);
      if (byId) return byId;
    }
    if (link.path) {
      const byPath = list.find((doc) => doc.path === link.path);
      if (byPath) return byPath;
    }
    if (link.title) {
      const lower = link.title.toLocaleLowerCase();
      const matches = list.filter((doc) => doc.title.toLocaleLowerCase() === lower);
      if (matches.length === 1) return matches[0];
    }
    return null;
  }

  function remapInkLinks(text, docs) {
    return remapInkLinksWithSpans(text, docs, []).text;
  }

  function remapInkLinksWithSpans(text, docs, spans) {
    let src = toText(text);
    const list = normalizeDocs(docs);
    if (!list.length || src.indexOf('ink:doc/') < 0) return { text: src, spans: Array.isArray(spans) ? spans : [] };
    const edits = [];
    LINK_RE.lastIndex = 0;
    let m;
    while ((m = LINK_RE.exec(src))) {
      const parsed = parseInkDocUrl(m[2]);
      if (!parsed) continue;
      const target = findDocForLink(parsed, list);
      if (!target) continue;
      const newUrl = buildInkDocUrl({ docId: target.id, title: target.title, path: target.path, quote: parsed.quote });
      const newLabel = parsed.quote ? formatLinkLabel(target.title, parsed.quote) : cleanLabel(target.title || m[1]);
      const insert = `@[${cleanLabel(newLabel)}](${newUrl})`;
      if (insert === m[0]) continue;
      edits.push({ from: m.index, to: m.index + m[0].length, insert });
    }
    if (!edits.length) return { text: src, spans: Array.isArray(spans) ? spans : [] };
    let mapped = normalizeSpans(spans, src.length);
    for (let i = edits.length - 1; i >= 0; i -= 1) {
      const edit = edits[i];
      mapped = mapSpansThroughEdit(mapped, edit.from, edit.to, edit.insert.length);
      src = src.slice(0, edit.from) + edit.insert + src.slice(edit.to);
      mapped = normalizeSpans(mapped, src.length);
    }
    return { text: src, spans: mapped };
  }

  

  function parseJsonAfterPrefix(line, prefix) {
    const trimmed = toText(line).trim();
    if (!trimmed.startsWith(prefix.trim())) return null;
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    if (!/-->\s*$/.test(trimmed)) return null;
    try {
      const value = JSON.parse(trimmed.slice(start, end + 1));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch (_) {
      return null;
    }
  }

  function parseHeaderLine(line) {
    return parseJsonAfterPrefix(line, ANNO_HEADER_PREFIX);
  }

  function parseEntryLine(line) {
    return parseJsonAfterPrefix(line, ANNO_ENTRY_PREFIX);
  }

  function stripExt(fileName) {
    const base = toText(fileName).replace(/\\/g, '/').split('/').pop() || '';
    return base.replace(/\.(md|markdown|txt)$/i, '');
  }

  const ANNO_SUFFIX_RE = /(\.批注|\.annotations?|[-_ ]批注|（批注）|\(批注\))$/i;
  const BODY_SUFFIX_RE = /(\.正文|[-_ ]正文|（正文）|\(正文\))$/;

  function annotationBaseName(nameOrStem) {
    let s = stripExt(nameOrStem).trim();
    for (let guard = 0; guard < 4; guard += 1) {
      const next = s.replace(ANNO_SUFFIX_RE, '').replace(BODY_SUFFIX_RE, '');
      if (next === s) break;
      s = next;
    }
    return s.trim();
  }

  function hasAnnotationFileNameHint(name) {
    const stem = stripExt(name);
    return ANNO_SUFFIX_RE.test(stem) || stem.includes('.批注') || /[._\- ]annotations?$/i.test(stem);
  }

  function annotationCompanionName(fileName, locale = 'zh') {
    const base = String(fileName || '未命名').replace(/\\/g, '/').split('/').pop() || '未命名';
    const withoutExt = base.replace(/\.[^./\\]+$/, '') || base;
    
    let baseName = withoutExt.trim();
    for (let guard = 0; guard < 4; guard += 1) {
      const next = baseName.replace(BODY_SUFFIX_RE, '');
      if (next === baseName) break;
      baseName = next;
    }
    baseName = baseName.trim() || withoutExt || '未命名';
    const suffix = /^zh(?:-|$)/i.test(String(locale || 'zh')) ? '.批注.md' : '.annotations.md';
    return `${baseName}${suffix}`;
  }

  const HEADER_LIKE_RE = /^<!--\s*ink:annotations(?:\s|$)/;
  const ENTRY_LIKE_RE = /^<!--\s*ink:annotation(?:\s|$)/;

  
  function classifyAnnotationFile(name, text) {
    const src = normalizeEol(text);
    const nameHint = hasAnnotationFileNameHint(name);
    const trimmed = src.trim();
    if (!trimmed) {
      return { annotation: nameHint, hint: nameHint, empty: true, corrupt: false };
    }
    const lines = src.split('\n');
    const fenced = fenceLineFlags(lines);
    let headerLike = false;
    let headerValid = false;
    let entryLike = false;
    for (let i = 0; i < lines.length; i += 1) {
      if (fenced[i]) continue;
      const t = lines[i].trim();
      if (HEADER_LIKE_RE.test(t)) {
        headerLike = true;
        if (parseHeaderLine(lines[i])) headerValid = true;
      } else if (ENTRY_LIKE_RE.test(t)) {
        entryLike = true;
      }
    }
    if (headerValid) return { annotation: true, hint: nameHint, empty: false, corrupt: false };
    if (headerLike) return { annotation: true, hint: nameHint, empty: false, corrupt: true };
    if (nameHint && entryLike) return { annotation: true, hint: nameHint, empty: false, corrupt: false };
    return { annotation: false, hint: nameHint, empty: false, corrupt: false };
  }

  function isAnnotationFile(name, text) {
    return classifyAnnotationFile(name, text).annotation;
  }

  function rawLineNumberAtInfo(info, offset) {
    const raw = info.raw || '';
    const target = Math.max(0, Math.min(raw.length, Number(offset) || 0));
    const lines = info.rawLines;
    if (Array.isArray(lines) && lines.length) {
      let lo = 0;
      let hi = lines.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lines[mid].from <= target) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    }
    return Math.max(0, lineNumberAt(raw, target) - 1);
  }

  function cleanColumnAtRaw(info, rawOffset) {
    const raw = info.raw || '';
    const pos = Math.max(0, Math.min(raw.length, Number(rawOffset) || 0));
    const prevNl = raw.lastIndexOf('\n', Math.max(0, pos - 1));
    const lineStart = prevNl + 1;
    return stripAnnotations(raw.slice(lineStart, pos)).length;
  }

  
  function buildExportHeadingContext(info, doc) {
    const docTitle = String(doc.title || '未命名').slice(0, 200);
    if (!info) return { docTitle, docHadHeading: false, headings: [] };
    const docHadHeading = /^\s*#\s+\S/.test(info.cleanText);
    const lineTexts = info.cleanLines.map((line) => line.text);
    const protectedLines = codeLineFlags(lineTexts);
    const headings = [];
    for (let i = 0; i < lineTexts.length; i += 1) {
      if (protectedLines[i]) continue;
      const m = lineTexts[i].match(/^\s*(#{1,6})\s+(.+?)\s*$/);
      if (m) headings.push({ index: i, text: m[2].trim() });
    }
    return { docTitle, docHadHeading, headings };
  }

  function effectiveMetaForEntry(info, entry, context = null) {
    const data = entry.data;
    const ctx = context || buildExportHeadingContext(info, { title: '' });
    const anchorPos = data.anchor === 'range' ? entry.anchorFrom : entry.markerFrom;
    const anchorLineIndex = rawLineNumberAtInfo(info, anchorPos);
    const absLine = anchorLineIndex + 1;
    let heading = null;
    for (const item of ctx.headings) {
      if (item.index <= anchorLineIndex) heading = item;
      else break;
    }
    let chapterTitle = ctx.docTitle;
    if (heading) chapterTitle = heading.text || ctx.docTitle;
    const meta = {
      id: data.id,
      anchor: data.anchor,
      quote: data.quote,
      lineText: entry.lineTextCurrent,
      line: heading ? Math.max(1, absLine - heading.index) : Math.max(1, absLine),
    };
    if (heading && heading.text) meta.chapterTitle = heading.text;
    if (!heading && !ctx.docHadHeading) meta.headingAdded = true;
    if (data.anchor === 'line') {
      meta.quote = entry.lineTextCurrent;
    } else if (data.anchor === 'range') {
      const current = stripAnnotations(info.raw.slice(entry.anchorFrom, entry.markerFrom));
      if (current) meta.quote = current;
      meta.column = cleanColumnAtRaw(info, entry.anchorFrom);
    } else {
      meta.quote = '';
      meta.column = cleanColumnAtRaw(info, entry.markerFrom);
    }
    if (data.createdAt) meta.createdAt = data.createdAt;
    if (data.unresolved) meta.unresolved = true;
    return meta;
  }

  function escapeReadableNoteLine(line) {
    const s = String(line);
    
    return /^\s*<!--\s*ink:/i.test(s) ? s.replace(/^(\s*)<!--/, '$1&lt;!--') : s;
  }

  function buildAnnotationDocument({ title = '未命名作品', docs = [], exportedAt = nowIso(), linkDocs = null } = {}) {
    const list = Array.isArray(docs) ? docs : [];
    const linkTargets = Array.isArray(linkDocs) ? linkDocs : null;
    const groups = [];
    let count = 0;
    for (const doc of list) {
      const content = normalizeEol(doc.content || '');
      const entries = parseAnnotations(content);
      if (!entries.length) continue;
      count += entries.length;
      const info = buildCleanInfo(content);
      groups.push({
        doc,
        entries,
        info,
        context: buildExportHeadingContext(info, doc),
      });
    }
    const header = { v: VERSION, kind: 'moke-annotations', title: String(title || '未命名作品').slice(0, 200), exportedAt, count };
    const lines = [`# ${header.title} · 批注`, '', `${ANNO_HEADER_PREFIX}${safeJson(header)} -->`, ''];
    if (!groups.length) lines.push('_本文档没有批注。_', '');
    for (const { doc, entries, info, context } of groups) {
      const docInfo = {
        id: String(doc.docId || doc.id || ''),
        title: String(doc.title || '未命名').slice(0, 200),
        path: String(doc.path || '').replace(/\\/g, '/').replace(/^\/+/, ''),
        type: doc.type === 'research' ? 'research' : doc.type === 'note' ? 'note' : 'chapter',
      };
      if (doc.volumeTitle) docInfo.volumeTitle = String(doc.volumeTitle).slice(0, 120);
      lines.push(`## ${docInfo.title}`, '');
      for (const entry of entries) {
        const data = entry.data;
        const meta = effectiveMetaForEntry(info, entry, context);
        const remapped = linkTargets
          ? remapInkLinksWithSpans(data.text, linkTargets, data.style?.spans)
          : { text: data.text, spans: data.style?.spans };
        const note = {
          text: remapped.text,
          images: data.images,
          links: data.links,
          refs: linkTargets ? remapRefs(data.refs, linkTargets) : data.refs,
          style: withSpans(data.style, remapped.spans),
        };
        
        const entryDoc = meta.chapterTitle
          ? { ...docInfo, title: String(meta.chapterTitle).slice(0, 200) }
          : docInfo;
        const payload = { v: VERSION, doc: entryDoc, meta, note };
        lines.push(`${ANNO_ENTRY_PREFIX}${safeJson(payload)} -->`);
        
        if (note.text) lines.push(...note.text.split('\n').map(escapeReadableNoteLine));
        if (note.links.length) {
          for (const link of note.links) lines.push(`- [${link.title || link.url}](${link.url})`);
        }
        if (note.images.length) lines.push(`_[含 ${note.images.length} 张图片/手绘，已随批注数据保存]_`);
        lines.push('');
      }
    }
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return { content: `${lines.join('\n')}\n`, count, header };
  }

  function parseAnnotationDocument(text, options = {}) {
    const src = normalizeEol(text);
    const lines = src.split('\n');
    const fenced = fenceLineFlags(lines);
    const requestedMax = Number(options && options.maxEntries);
    const maxEntries =
      Number.isFinite(requestedMax) && requestedMax > 0
        ? Math.floor(requestedMax)
        : MAX_ANNOTATION_ENTRIES;
    let header = null;
    const entries = [];
    const seenIds = new Set();
    const duplicateIds = [];
    let corrupt = 0;
    let overLimit = false;
    for (let i = 0; i < lines.length; i += 1) {
      if (fenced[i]) continue;
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed.startsWith('<!--')) continue;
      if (!header && HEADER_LIKE_RE.test(trimmed)) {
        const h = parseHeaderLine(line);
        if (h) {
          header = h;
        } else {
          corrupt += 1;
        }
        continue;
      }
      if (!/^<!--\s*ink:annotation\s+\{/.test(trimmed)) continue;
      if (entries.length >= maxEntries) {
        overLimit = true;
        break;
      }
      const payload = parseEntryLine(line);
      if (!payload) {
        corrupt += 1;
        continue;
      }
      const rawMeta = payload.meta && typeof payload.meta === 'object' ? payload.meta : payload;
      if (!rawMeta || typeof rawMeta !== 'object') {
        corrupt += 1;
        continue;
      }
      if (typeof rawMeta.id !== 'string' || !rawMeta.id.trim() || rawMeta.id.trim().length > 80) {
        corrupt += 1;
        continue;
      }
      const entryId = rawMeta.id.trim();
      if (seenIds.has(entryId)) {
        duplicateIds.push(entryId);
        corrupt += 1;
        continue;
      }
      
      const readable = [];
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j];
        const nextTrimmed = next.trim();
        if (/^<!--\s*ink:annotation\s+\{/.test(nextTrimmed)) break;
        if (/^<!--\s*ink:annotations\s+\{/.test(nextTrimmed)) break;
        if (/^#{1,2}\s+/.test(nextTrimmed)) break;
        if (!nextTrimmed) {
          if (readable.length) break;
          j += 1;
          continue;
        }
        readable.push(next);
        j += 1;
      }
      const noteSrc = payload.note && typeof payload.note === 'object' ? payload.note : {};
      const noteText = Object.prototype.hasOwnProperty.call(noteSrc, 'text')
        ? noteSrc.text
        : readable.filter((l) => !/^_.*_$/.test(l.trim()) && !/^- \[.*\]\(.*\)$/.test(l.trim())).join('\n');
      const rawAnchor = rawMeta.anchor || (rawMeta.scope === 'line' ? 'line' : rawMeta.quote ? 'range' : 'caret');
      const data = normalizeData({
        id: entryId,
        anchor: rawAnchor,
        quote: rawMeta.quote,
        lineText: rawMeta.lineText,
        line: rawMeta.line,
        column: rawMeta.column,
        text: noteText,
        images: noteSrc.images,
        links: noteSrc.links,
        refs: noteSrc.refs,
        style: noteSrc.style,
        createdAt: rawMeta.createdAt,
        unresolved: rawMeta.unresolved === true,
      });
      const doc = payload.doc && typeof payload.doc === 'object' ? payload.doc : {};
      const meta = {
        id: data.id,
        anchor: data.anchor,
        quote: data.quote,
        lineText: data.lineText,
        line: data.line,
        ...(data.column !== undefined ? { column: data.column } : {}),
        ...(rawMeta.headingAdded === true ? { headingAdded: true } : {}),
        ...(rawMeta.chapterTitle ? { chapterTitle: String(rawMeta.chapterTitle).slice(0, 200) } : {}),
        ...(data.createdAt ? { createdAt: data.createdAt } : {}),
        ...(data.unresolved ? { unresolved: true } : {}),
      };
      seenIds.add(entryId);
      entries.push({
        doc: {
          id: String(doc.id || doc.docId || ''),
          title: String(doc.title || ''),
          path: String(doc.path || '').replace(/\\/g, '/').replace(/^\/+/, ''),
          type: doc.type === 'research' ? 'research' : doc.type === 'note' ? 'note' : 'chapter',
          volumeTitle: doc.volumeTitle ? String(doc.volumeTitle) : '',
        },
        meta,
        data,
      });
      i = Math.max(i, j - 1);
    }
    const headerCountRaw = header && Object.prototype.hasOwnProperty.call(header, 'count') ? Number(header.count) : null;
    const headerMismatch =
      headerCountRaw !== null && Number.isFinite(headerCountRaw) && headerCountRaw !== entries.length;
    const damaged = corrupt > 0 || duplicateIds.length > 0 || headerMismatch || overLimit;
    return {
      header,
      entries,
      count: entries.length,
      corrupt,
      duplicateIds,
      headerMismatch,
      overLimit,
      damaged,
    };
  }

  

  function planImportPairs(files, options = {}) {
    const list = Array.isArray(files) ? files : [];
    const annotationFiles = [];
    const bodyFiles = [];
    for (const file of list) {
      if (!file) continue;
      const key = file.key !== undefined ? file.key : file.name;
      const stem = file.stem || stripExt(file.name);
      const item = { ...file, key, stem };
      if (isAnnotationFile(item.name, item.text)) annotationFiles.push(item);
      else bodyFiles.push(item);
    }
    
    annotationFiles.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    const pairs = [];
    const skipKeys = new Set();
    const unmatched = [];
    const annotationCounts = new Map();
    for (const anno of annotationFiles) {
      const parsed = parseAnnotationDocument(anno.text, options);
      if (parsed.overLimit) {
        unmatched.push({
          key: anno.key,
          name: anno.name,
          reason: `批注文件条目超过上限（最多 ${MAX_ANNOTATION_ENTRIES} 条）`,
          parsed,
        });
        continue;
      }
      if (!parsed.count) {
        unmatched.push({
          key: anno.key,
          name: anno.name,
          reason: parsed.damaged ? '批注文件损坏或为空，无法解析' : '批注文件为空或无法解析',
          parsed,
        });
        continue;
      }
      if (parsed.damaged) {
        const bits = [];
        if (parsed.corrupt > 0) bits.push(`损坏或不完整 ${parsed.corrupt} 处`);
        if (parsed.headerMismatch) bits.push('头条数与实际条目数不一致');
        if (parsed.duplicateIds && parsed.duplicateIds.length) bits.push('存在重复批注编号');
        unmatched.push({
          key: anno.key,
          name: anno.name,
          reason: `批注文件损坏或不完整（已解析 ${parsed.count} 条：${bits.join('，') || '格式错误'}）`,
          parsed,
        });
        continue;
      }
      const base = annotationBaseName(anno.stem || anno.name).toLocaleLowerCase();
      const candidates = bodyFiles.filter((body) => annotationBaseName(body.stem || body.name).toLocaleLowerCase() === base);
      if (candidates.length !== 1) {
        unmatched.push({
          key: anno.key,
          name: anno.name,
          reason:
            candidates.length > 1
              ? `找到多篇同名正文，无法确定配对（${candidates.map((item) => item.name).join('、')}）`
              : '没有找到同名正文文件',
          parsed,
        });
        continue;
      }
      const body = candidates[0];
      pairs.push({ key: anno.key, bodyKey: body.key, annotationKey: anno.key, annotationName: anno.name, annotation: parsed });
      skipKeys.add(anno.key);
      annotationCounts.set(body.key, (annotationCounts.get(body.key) || 0) + parsed.count);
    }
    return { pairs, skipKeys, unmatched, annotationCounts };
  }

  

  
  function resolveChapterWindows(cleanLines, docTitle) {
    const title = toText(docTitle).trim();
    if (!title || !cleanLines.length) return [];
    const lineTexts = cleanLines.map((line) => line.text);
    const protectedLines = codeLineFlags(lineTexts);
    const headings = [];
    for (let i = 0; i < cleanLines.length; i += 1) {
      if (protectedLines[i]) continue;
      const m = lineTexts[i].match(/^\s*(#{1,6})\s+(.+?)\s*$/);
      if (m) headings.push({ index: i, level: m[1].length, text: m[2].trim() });
    }
    if (!headings.length) return [];
    const lowTitle = title.toLocaleLowerCase();
    let matches = headings.filter((h) => h.text.toLocaleLowerCase() === lowTitle);
    if (!matches.length) {
      matches = headings.filter(
        (h) => h.text.toLocaleLowerCase().includes(lowTitle) || lowTitle.includes(h.text.toLocaleLowerCase())
      );
    }
    if (!matches.length) return [];
    const windows = [];
    for (const match of matches) {
      let end = cleanLines.length - 1;
      for (const h of headings) {
        if (h.index > match.index && h.level <= match.level) {
          end = h.index - 1;
          break;
        }
      }
      windows.push({ start: match.index, end });
    }
    return windows;
  }

  function lineIndexForOffset(cleanLines, offset) {
    let lo = 0;
    let hi = cleanLines.length - 1;
    const target = Math.max(0, Number(offset) || 0);
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cleanLines[mid].start <= target) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  function expectedLineForWindow(win, meta) {
    const rawLine = Number(meta.line);
    const hasLine = Number.isFinite(rawLine) && rawLine > 0;
    const localOffset = hasLine ? Math.round(rawLine) - 1 : 0;
    const added = win.isChapter && meta.headingAdded === true ? 2 : 0;
    const expected = win.lineStart + added + localOffset;
    const outside = hasLine && (expected < win.lineStart || expected > win.lineEnd);
    return { hasLine, expected, outside };
  }

  function pickNearestLine(matches, expectedInfo) {
    if (!matches.length) return -1;
    let best = matches[0];
    if (expectedInfo.hasLine) {
      let bestDist = Math.abs(best - expectedInfo.expected);
      for (const m of matches) {
        const dist = Math.abs(m - expectedInfo.expected);
        if (dist < bestDist) {
          best = m;
          bestDist = dist;
        }
      }
    }
    return best;
  }

  
  function findOccurrencesInRange(cleanText, quote, startIdx, endIdx) {
    const out = [];
    if (!quote) return out;
    let from = 0;
    while (from <= cleanText.length) {
      const idx = cleanText.indexOf(quote, from);
      if (idx < 0) break;
      if (idx >= startIdx && idx + quote.length <= endIdx) out.push(idx);
      from = idx + Math.max(1, quote.length);
      if (out.length >= 200000) break;
    }
    return out;
  }

  function findRangeCandidate(win, meta, cleanLines, cleanText, quote) {
    const occurrences = findOccurrencesInRange(cleanText, quote, win.startIdx, win.endIdx);
    if (!occurrences.length) return null;
    const hint = expectedLineForWindow(win, meta);
    const hasCol = Number.isFinite(Number(meta.column));
    const colHint = hasCol ? Number(meta.column) : null;
    let best = occurrences[0];
    let bestScore = Infinity;
    for (const occ of occurrences) {
      const line = lineIndexForOffset(cleanLines, occ);
      let score = 0;
      if (hint.hasLine) score += Math.abs(line - hint.expected) * 1000000000;
      if (colHint !== null) score += Math.abs(occ - cleanLines[line].start - colHint);
      if (score < bestScore) {
        bestScore = score;
        best = occ;
      }
    }
    return best + quote.length;
  }

  function locateLineCandidate(win, expectedInfo, cleanLines, text, mode) {
    const matches = [];
    for (let li = win.lineStart; li <= win.lineEnd; li += 1) {
      const line = cleanLines[li].text;
      if (mode === 'exact' ? line.trim() === text : line.includes(text)) matches.push(li);
    }
    if (!matches.length) return -1;
    return pickNearestLine(matches, expectedInfo);
  }

  function locateCaretCandidate(win, meta, data, cleanLines, lineText) {
    const expectedInfo = expectedLineForWindow(win, meta);
    if (lineText) {
      const matches = [];
      for (let li = win.lineStart; li <= win.lineEnd; li += 1) {
        if (cleanLines[li].text.trim() === lineText) matches.push(li);
      }
      if (!matches.length) return null;
      const chosenLine = pickNearestLine(matches, expectedInfo);
      const col = clampInt(
        meta.column ?? data.column,
        0,
        cleanLines[chosenLine].text.length,
        cleanLines[chosenLine].text.length
      );
      return cleanLines[chosenLine].start + col;
    }
    
    if (!expectedInfo.hasLine) return null;
    const fallbackLine = Math.max(win.lineStart, Math.min(win.lineEnd, expectedInfo.expected));
    const col = clampInt(meta.column ?? data.column, 0, cleanLines[fallbackLine].text.length, 0);
    return cleanLines[fallbackLine].start + col;
  }

  
  function locateAnchorCleanIndex(info, entry) {
    const data = entry.data;
    const meta = entry.meta || data;
    const cleanLines = info.cleanLines;
    const cleanText = info.cleanText;
    if (!cleanLines.length) return null;
    const chapterWindows = resolveChapterWindows(cleanLines, entry.doc && entry.doc.title).map((w) => ({
      startIdx: cleanLines[w.start]?.start ?? 0,
      endIdx: cleanLines[w.end]?.end ?? cleanText.length,
      lineStart: w.start,
      lineEnd: w.end,
      isChapter: true,
    }));
    const fullWindow = {
      startIdx: 0,
      endIdx: cleanText.length,
      lineStart: 0,
      lineEnd: cleanLines.length - 1,
      isChapter: false,
    };
    
    
    const allowFullFallback = () => {
      if (!chapterWindows.length) return true;
      return chapterWindows.some((win) => expectedLineForWindow(win, meta).outside);
    };

    if (data.anchor === 'range') {
      const quote = data.quote || meta.quote;
      if (!quote) {
        return locateAnchorCleanIndex(info, {
          ...entry,
          data: { ...data, anchor: 'caret' },
          meta: { ...meta, anchor: 'caret' },
        });
      }
      for (const win of chapterWindows) {
        const hit = findRangeCandidate(win, meta, cleanLines, cleanText, quote);
        if (hit !== null) return hit;
      }
      const fullAllowed = allowFullFallback();
      if (!chapterWindows.length || fullAllowed) {
        const hit = findRangeCandidate(fullWindow, meta, cleanLines, cleanText, quote);
        if (hit !== null) return hit;
      }
      
      const plainWindows = chapterWindows.length && !fullAllowed ? chapterWindows : [fullWindow];
      for (const win of plainWindows) {
        const plainHit = findQuoteInContent(cleanText, quote, { startIdx: win.startIdx, endIdx: win.endIdx });
        if (plainHit) return plainHit.to;
      }
      return null;
    }

    if (data.anchor === 'line') {
      const target = (meta.lineText || meta.quote || data.lineText || data.quote || '').trim();
      const probe = (data.quote || data.lineText || '').trim();
      for (const win of chapterWindows) {
        const expectedInfo = expectedLineForWindow(win, meta);
        let chosen = target ? locateLineCandidate(win, expectedInfo, cleanLines, target, 'exact') : -1;
        if (chosen < 0 && probe) chosen = locateLineCandidate(win, expectedInfo, cleanLines, probe, 'includes');
        if (chosen >= 0) return cleanLines[chosen].end;
      }
      if (allowFullFallback()) {
        const expectedInfo = expectedLineForWindow(fullWindow, meta);
        let chosen = target ? locateLineCandidate(fullWindow, expectedInfo, cleanLines, target, 'exact') : -1;
        if (chosen < 0 && probe) chosen = locateLineCandidate(fullWindow, expectedInfo, cleanLines, probe, 'includes');
        if (chosen >= 0) return cleanLines[chosen].end;
      }
      return null;
    }

    
    const lineText = (meta.lineText || data.lineText || '').trim();
    for (const win of chapterWindows) {
      const hit = locateCaretCandidate(win, meta, data, cleanLines, lineText);
      if (hit !== null) return hit;
    }
    if (allowFullFallback()) {
      const hit = locateCaretCandidate(fullWindow, meta, data, cleanLines, lineText);
      if (hit !== null) return hit;
    }
    return null;
  }

  function locateAnchorRawPos(info, entry) {
    const cleanIdx = locateAnchorCleanIndex(info, entry);
    if (cleanIdx === null) return null;
    return cleanBoundaryToRaw(info, cleanIdx);
  }

  function annotationDataEqual(a, b) {
    if (!a || !b) return false;
    const strip = (obj) => {
      const copy = { ...obj };
      delete copy.unresolved;
      return JSON.stringify(copy);
    };
    return strip(a) === strip(b);
  }

  
  function mergeAnnotationsIntoBody(bodyText, annotationInput, options = {}) {
    const parsed = typeof annotationInput === 'string' ? parseAnnotationDocument(annotationInput) : annotationInput;
    const docs = Array.isArray(options.docs) ? options.docs : [];
    const updateExisting = options.updateExisting !== false;
    const baseText = normalizeEol(bodyText);
    const result = {
      content: baseText,
      changed: false,
      added: 0,
      updated: 0,
      unchanged: 0,
      unresolved: 0,
      skipped: 0,
      renamed: 0,
    };
    if (!parsed || !Array.isArray(parsed.entries) || !parsed.entries.length) return result;
    const entries = parsed.entries;
    const info = buildCleanInfo(baseText);
    const existingEntries = parseAnnotations(baseText);
    const existingById = new Map();
    for (const item of existingEntries) if (!existingById.has(item.id)) existingById.set(item.id, item);
    const edits = [];
    const insertions = new Map();
    const duplicateSeen = new Map();
    let insertCounter = 0;
    for (let idx = 0; idx < entries.length; idx += 1) {
      if (idx >= MAX_ANNOTATION_ENTRIES) {
        result.skipped += entries.length - idx;
        break;
      }
      const entry = entries[idx];
      if (!entry || !entry.data) continue;
      const remapped = remapInkLinksWithSpans(entry.data.text, docs, entry.data.style?.spans);
      let data = normalizeData({
        ...entry.data,
        text: remapped.text,
        refs: remapRefs(entry.data.refs, docs),
        style: withSpans(entry.data.style, remapped.spans),
      });
      const count = (duplicateSeen.get(data.id) || 0) + 1;
      duplicateSeen.set(data.id, count);
      if (count > 1) {
        
        let fresh = newId('ann');
        for (let guard = 0; guard < 5 && (existingById.has(fresh) || duplicateSeen.has(fresh)); guard += 1) {
          fresh = newId('ann');
        }
        data = normalizeData({ ...data, id: fresh });
        duplicateSeen.set(data.id, 1);
        result.renamed += 1;
      }
      const existing = existingById.get(data.id);
      if (existing) {
        if (!annotationDataEqual(existing.data, data)) {
          if (updateExisting) {
            const nextData =
              existing.data.unresolved === true && data.unresolved !== true
                ? normalizeData({ ...data, unresolved: true })
                : data;
            edits.push({
              from: existing.markerFrom,
              to: existing.markerTo,
              insert: serializeMarker(nextData),
            });
            existing.data = nextData;
            result.updated += 1;
            result.changed = true;
          } else {
            result.unchanged += 1;
          }
        } else {
          result.unchanged += 1;
        }
        continue;
      }
      let rawPos = locateAnchorRawPos(info, { ...entry, data });
      let finalData = data;
      if (rawPos === null) {
        rawPos = baseText.length;
        finalData = normalizeData({ ...data, unresolved: true });
        result.unresolved += 1;
      }
      if (!insertions.has(rawPos)) insertions.set(rawPos, []);
      insertions.get(rawPos).push({ text: serializeMarker(finalData), order: insertCounter });
      insertCounter += 1;
      
      existingById.set(finalData.id, {
        id: finalData.id,
        data: finalData,
        markerFrom: rawPos,
        markerTo: rawPos,
      });
      result.added += 1;
      result.changed = true;
    }
    if (!result.changed) return result;
    const events = edits.map((edit, index) => ({
      from: edit.from,
      to: edit.to,
      insert: edit.insert,
      order: -1000000 + index,
    }));
    for (const [pos, list] of insertions) {
      for (const item of list) events.push({ from: pos, to: pos, insert: item.text, order: item.order });
    }
    
    events.sort((a, b) => {
      if (a.from !== b.from) return a.from - b.from;
      const aReplace = a.to > a.from;
      const bReplace = b.to > b.from;
      if (aReplace !== bReplace) return aReplace ? -1 : 1;
      return a.order - b.order;
    });
    let out = '';
    let cursor = 0;
    for (const event of events) {
      if (event.to > event.from) {
        if (event.from < cursor) continue;
        out += baseText.slice(cursor, event.from) + event.insert;
        cursor = event.to;
      } else {
        const pos = Math.max(cursor, Math.min(baseText.length, event.from));
        if (pos > cursor) {
          out += baseText.slice(cursor, pos);
          cursor = pos;
        }
        out += event.insert;
      }
    }
    out += baseText.slice(cursor);
    result.content = out;
    return result;
  }

  
  function remapAnnotationRefsInContent(content, docs) {
    const baseText = normalizeEol(content);
    const list = normalizeDocs(docs);
    if (!list.length || baseText.indexOf('ink:anno') < 0) return { content: baseText, changed: false, updated: 0 };
    const entries = parseAnnotations(baseText);
    const edits = [];
    for (const entry of entries) {
      const data = entry.data;
      const remapped = remapInkLinksWithSpans(data.text, list, data.style?.spans);
      const nextData = normalizeData({
        ...data,
        text: remapped.text,
        refs: remapRefs(data.refs, list),
        style: withSpans(data.style, remapped.spans),
      });
      if (JSON.stringify(nextData) !== JSON.stringify(data)) {
        edits.push({ from: entry.markerFrom, to: entry.markerTo, insert: serializeMarker(nextData), order: edits.length });
      }
    }
    if (!edits.length) return { content: baseText, changed: false, updated: 0 };
    
    edits.sort((a, b) => a.from - b.from);
    let out = '';
    let cursor = 0;
    for (const edit of edits) {
      out += baseText.slice(cursor, edit.from) + edit.insert;
      cursor = edit.to;
    }
    out += baseText.slice(cursor);
    return { content: out, changed: true, updated: edits.length };
  }

  return {
    VERSION,
    ANNO_PREFIX,
    ANNO_HEADER_PREFIX,
    ANNO_ENTRY_PREFIX,
    LINK_RE,
    DEFAULT_COLOR,
    DEFAULT_BG,
    DEFAULT_FONT,
    MAX_ATTACHMENTS,
    MAX_LINKS,
    MAX_REFS,
    MAX_IMAGE_CHARS,
    MAX_ANNOTATION_ENTRIES,
    MAX_LINK_QUOTE_CHARS,
    MAX_SPANS,
    newId,
    normalizeRefs,
    buildRefToken,
    findRefTokens,
    remapRefs,
    nowIso,
    flattenNote,
    normalizeEol,
    safeJson,
    collapseWhitespace,
    truncateChars,
    splitLinesWithOffsets,
    lineNumberAt,
    normalizeColor,
    normalizeExternalUrl,
    normalizeSpans,
    spansToSegments,
    mapSpansThroughEdit,
    setSpanColor,
    spanColorAt,
    normalizeData,
    normalizeMeta: normalizeData,
    serializeMarker,
    serializeAnnotationLine: serializeMarker,
    parseMarkerText,
    parseAnnotationLine: (line) => {
      const markers = parseLineMarkers(line);
      return markers.length ? markers[0] : null;
    },
    parseLineMarkers,
    stripLineMarkers,
    fenceLineFlags,
    codeLineFlags,
    isLineInFence,
    parseAnnotations,
    countAnnotations,
    annotationMarkerRanges,
    stripAnnotations,
    insertMarkerAt,
    updateMarkerChange,
    removeMarkerChange,
    buildCleanInfo,
    cleanBoundaryToRaw,
    plainTextWithMap,
    findQuoteInContent,
    cleanLabel,
    formatLinkLabel,
    buildInkDocUrl,
    parseInkDocUrl,
    buildInkLink,
    findInkLinks,
    remapInkLinks,
    findDocForLink,
    annotationBaseName,
    hasAnnotationFileNameHint,
    annotationCompanionName,
    classifyAnnotationFile,
    isAnnotationFile,
    buildAnnotationDocument,
    parseAnnotationDocument,
    planImportPairs,
    locateAnchorCleanIndex,
    locateAnchorRawPos,
    mergeAnnotationsIntoBody,
    remapAnnotationRefsInContent,
    createAnnotation,
  };
});
