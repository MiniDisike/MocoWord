'use strict';

const annotations = require('../shared/annotations');

const SIDECAR_VERSION = 1;
const CONTEXT_CHARS = 16;
const INK_COMMENT_RE = /<!--\s*ink:([A-Za-z0-9_.-]+)[\s\S]*?-->/g;
const INK_LINK_RE = /@\[([^\]\r\n]+)\]\((ink:(?:doc|ref)\/[^)\r\n]+)\)/g;

function toText(value) {
  return value === null || value === undefined ? '' : String(value);
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function parseMarkerJson(raw) {
  const text = toText(raw);
  const m = text.match(/^<!--\s*ink:[A-Za-z0-9_.-]+\s+([\s\S]*?)\s*-->$/);
  if (!m) return null;
  try {
    const value = JSON.parse(m[1]);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (_) {
    return null;
  }
}

function markerKey(marker) {
  const raw = toText(marker?.raw);
  const json = parseMarkerJson(raw);
  if (json) {
    for (const field of ['id', 'noteId', 'docId', 'entityId', 'mentionId']) {
      if (json[field]) return `${marker.kind || 'ink'}:${field}:${json[field]}`;
    }
  }
  if (marker?.kind === 'link') return `link:${raw}`;
  return `raw:${raw}`;
}

function inlineCodeRanges(lineText, maskedLine) {
  const src = toText(maskedLine === undefined ? lineText : maskedLine);
  if (src.indexOf('`') < 0) return [];
  const ranges = [];
  let i = 0;
  while (i < src.length) {
    if (src[i] !== '`') {
      i += 1;
      continue;
    }
    let run = 1;
    while (src[i + run] === '`') run += 1;
    let j = i + run;
    let close = -1;
    while (j < src.length) {
      if (src[j] !== '`') {
        j += 1;
        continue;
      }
      let k = j;
      while (src[k] === '`') k += 1;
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

function findCandidates(lineText) {
  const src = toText(lineText);
  const out = [];
  INK_COMMENT_RE.lastIndex = 0;
  let m;
  while ((m = INK_COMMENT_RE.exec(src))) {
    out.push({ from: m.index, to: m.index + m[0].length, raw: m[0], kind: m[1].toLowerCase() });
  }
  INK_LINK_RE.lastIndex = 0;
  while ((m = INK_LINK_RE.exec(src))) {
    const from = m.index;
    const to = from + m[0].length;
    if (out.some((cand) => from < cand.to && to > cand.from)) continue;
    out.push({ from, to, raw: m[0], kind: 'link', label: m[1] });
  }
  out.sort((a, b) => a.from - b.from);
  const masked = src.replace(INK_COMMENT_RE, (whole) => ' '.repeat(whole.length));
  const codeRanges = inlineCodeRanges(src, masked);
  return out.filter((cand) => !codeRanges.some((range) => cand.from >= range.from && cand.from < range.to));
}

function splitContent(text) {
  const src = annotations.normalizeEol(toText(text));
  const lines = annotations.splitLinesWithOffsets(src);
  const protectedLines = annotations.codeLineFlags(lines);
  const markers = [];
  let clean = '';
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (protectedLines[i]) {
      clean += line.text;
      if (line.eol) clean += '\n';
      continue;
    }
    const candidates = findCandidates(line.text);
    let cleanLine = '';
    let cursor = 0;
    for (const cand of candidates) {
      cleanLine += line.text.slice(cursor, cand.from);
      const item = {
        pos: clean.length + cleanLine.length,
        raw: cand.raw,
        kind: cand.kind,
      };
      if (cand.label) item.label = cand.label;
      markers.push(item);
      if (cand.kind === 'link') cleanLine += cand.label;
      cursor = cand.to;
    }
    cleanLine += line.text.slice(cursor);
    clean += cleanLine;
    if (line.eol) clean += '\n';
  }
  return { clean, markers };
}

function contextBefore(text, pos, max) {
  let from = Math.max(0, pos - max);
  if (from > 0 && from < text.length) {
    const code = text.charCodeAt(from);
    if (code >= 0xdc00 && code <= 0xdfff) from += 1;
  }
  return text.slice(from, pos);
}

function contextAfter(text, pos, max) {
  let to = Math.min(text.length, pos + max);
  if (to > pos && to < text.length) {
    const code = text.charCodeAt(to - 1);
    if (code >= 0xd800 && code <= 0xdbff) to -= 1;
  }
  return text.slice(pos, to);
}

function buildPayload(docId, cleanText, markers, styles) {
  const clean = toText(cleanText);
  const items = [];
  for (const marker of Array.isArray(markers) ? markers : []) {
    const raw = toText(marker?.raw);
    if (!raw) continue;
    const pos = Number.isFinite(Number(marker.pos)) ? Math.round(Number(marker.pos)) : 0;
    const item = {
      pos,
      raw,
      before:
        typeof marker.before === 'string' ? marker.before : contextBefore(clean, clamp(pos, 0, clean.length), CONTEXT_CHARS),
      after:
        typeof marker.after === 'string' ? marker.after : contextAfter(clean, clamp(pos, 0, clean.length), CONTEXT_CHARS),
      kind: toText(marker.kind) || 'comment',
    };
    if (marker.label) item.label = toText(marker.label);
    if (marker.unplaced === true) item.unplaced = true;
    items.push(item);
  }
  return {
    version: SIDECAR_VERSION,
    docId: toText(docId),
    updatedAt: new Date().toISOString(),
    markers: items,
    styles: Array.isArray(styles) ? styles : [],
  };
}

function occurrences(text, needle) {
  const out = [];
  if (!needle) return out;
  let from = 0;
  while (from <= text.length) {
    const index = text.indexOf(needle, from);
    if (index < 0) break;
    out.push(index);
    from = index + 1;
  }
  return out;
}

function chooseNearest(list, target) {
  if (!list.length) return null;
  let best = list[0];
  let bestDistance = Math.abs(best - target);
  for (const item of list) {
    const distance = Math.abs(item - target);
    if (distance < bestDistance) {
      best = item;
      bestDistance = distance;
    }
  }
  return best;
}

function clearlyNearest(list, chosen, target) {
  if (list.length <= 1) return true;
  const distances = list
    .map((item) => Math.abs(item - target))
    .sort((a, b) => a - b);
  const first = distances[0];
  const second = distances[1];
  if (first > 500) return false;
  return second >= first * 2 + 50;
}

function matchesAt(clean, item, pos) {
  const before = toText(item.before);
  const after = toText(item.after);
  if (pos < 0 || pos > clean.length) return false;
  if (before) {
    if (pos - before.length < 0) return false;
    if (clean.slice(pos - before.length, pos) !== before) return false;
  }
  if (after) {
    if (pos + after.length > clean.length) return false;
    if (clean.slice(pos, pos + after.length) !== after) return false;
  }
  if (item.kind === 'link' && item.label) {
    if (clean.slice(pos, pos + item.label.length) !== item.label) return false;
  }
  return true;
}

function relocateGeneric(clean, pos, item) {
  const before = toText(item.before);
  const after = toText(item.after);
  if (item.kind === 'link' && item.label) {
    const list = occurrences(clean, item.label);
    const chosen = chooseNearest(list, pos);
    if (chosen !== null && clearlyNearest(list, chosen, pos)) return { pos: chosen };
    return null;
  }
  const combined = before + after;
  if (combined.length >= 8) {
    const list = occurrences(clean, combined);
    const target = pos - before.length;
    const chosen = chooseNearest(list, target);
    if (chosen !== null && clearlyNearest(list, chosen, target)) {
      return { pos: chosen + before.length };
    }
  }
  for (const [context, mode] of [
    [after, 0],
    [before, 1],
  ]) {
    if (context.length < 6) continue;
    const list = occurrences(clean, context);
    const chosen = chooseNearest(list, pos);
    if (chosen === null || !clearlyNearest(list, chosen, pos)) continue;
    return { pos: mode ? chosen + context.length : chosen };
  }
  return null;
}

function placeOne(clean, item, options, getCleanInfo) {
  const pos = clamp(item.pos, 0, clean.length);
  if (matchesAt(clean, item, pos)) return { pos };
  if (item.kind === 'anno') {
    const data = annotations.parseMarkerText(item.raw);
    if (data) {
      try {
        const info = getCleanInfo ? getCleanInfo() : annotations.buildCleanInfo(clean);
        const index = annotations.locateAnchorCleanIndex(info, {
          data,
          meta: data,
          doc: { title: toText(options?.docTitle) },
        });
        if (index !== null && Number.isFinite(Number(index))) {
          return { pos: clamp(index, 0, clean.length) };
        }
      } catch (_) {
        
      }
    }
  }
  return relocateGeneric(clean, pos, item);
}

function applyToText(text, payload, options = {}) {
  const own = splitContent(text);
  const clean = own.clean;
  const inline = own.markers.map((marker) => ({ ...marker, source: 'inline' }));
  const inlineKeys = new Set(inline.map(markerKey));
  const side = [];
  for (const raw of Array.isArray(payload?.markers) ? payload.markers : []) {
    if (!raw || typeof raw.raw !== 'string' || !raw.raw) continue;
    const item = {
      pos: clamp(raw.pos, 0, clean.length),
      raw: raw.raw,
      kind: toText(raw.kind) || 'comment',
      before: toText(raw.before),
      after: toText(raw.after),
      label: toText(raw.label),
      unplaced: raw.unplaced === true,
    };
    if (inlineKeys.has(markerKey(item))) continue;
    if (
      item.kind === 'img' &&
      inline.some(
        (marker) => marker.kind === item.kind && Math.abs(marker.pos - item.pos) <= 8
      )
    ) {
      continue;
    }
    side.push(item);
  }
  const events = inline.map((marker, index) => ({
    ...marker,
    order: index,
    replaceLength: marker.kind === 'link' ? toText(marker.label).length : 0,
  }));
  const unplaced = [];
  let relocated = 0;
  let order = events.length;
  let cachedInfo = null;
  const getCleanInfo = () => {
    if (!cachedInfo) cachedInfo = annotations.buildCleanInfo(clean);
    return cachedInfo;
  };
  for (const item of side) {
    const hit = placeOne(clean, item, options, getCleanInfo);
    if (!hit) {
      unplaced.push(item);
      continue;
    }
    if (hit.pos !== item.pos) relocated += 1;
    events.push({
      ...item,
      pos: hit.pos,
      order: order++,
      replaceLength: item.kind === 'link' ? toText(item.label).length : 0,
    });
  }
  events.sort((a, b) => a.pos - b.pos || a.order - b.order);
  let out = '';
  let cursor = 0;
  for (const event of events) {
    const pos = Math.max(cursor, Math.min(clean.length, event.pos));
    out += clean.slice(cursor, pos) + event.raw;
    cursor = pos + (event.replaceLength || 0);
  }
  out += clean.slice(cursor);
  return { content: out, unplaced, relocated, placed: events.length, styles: payload?.styles || [] };
}

function summarizeUnplaced(list) {
  return (Array.isArray(list) ? list : []).map((item) => ({
    kind: item.kind || 'comment',
    id: (() => {
      const json = parseMarkerJson(item.raw);
      return json && json.id ? String(json.id) : '';
    })(),
    preview: toText(item.raw).slice(0, 80),
  }));
}

module.exports = {
  SIDECAR_VERSION,
  CONTEXT_CHARS,
  markerKey,
  parseMarkerJson,
  splitContent,
  buildPayload,
  applyToText,
  summarizeUnplaced,
};
