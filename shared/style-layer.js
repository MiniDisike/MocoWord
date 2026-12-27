'use strict';

const rich = require('./rich-text');

const STYLE_PROPS = [
  'color',
  'background-color',
  'font-weight',
  'font-style',
  'text-decoration',
  'font-family',
  'font-size',
  'text-align',
];

const ALIGN_VALUES = ['left', 'center', 'right', 'justify'];

function toText(value) {
  return value === null || value === undefined ? '' : String(value);
}

function normalizeWeight(value) {
  const raw = toText(value).trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'normal' || raw === '400') return 'normal';
  if (raw === 'bold' || raw === '600' || raw === '700' || raw === '800' || raw === '900') return 'bold';
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 600) return 'bold';
  if (Number.isFinite(num) && num > 0) return String(Math.round(num));
  return '';
}

function normalizeDecoration(value) {
  const raw = toText(value).trim().toLowerCase();
  if (!raw) return '';
  const tokens = raw.split(/\s+/).filter(Boolean);
  if (tokens.includes('none') && tokens.length === 1) return '';
  const underline = tokens.includes('underline');
  const strike = tokens.includes('line-through') || tokens.includes('strikethrough');
  if (!underline && !strike) return '';
  return [underline ? 'underline' : '', strike ? 'line-through' : ''].filter(Boolean).join(' ');
}

function normalizeAlign(value) {
  const raw = toText(value).trim().toLowerCase();
  return ALIGN_VALUES.includes(raw) ? raw : '';
}

function normalizeStyle(style) {
  const src = style && typeof style === 'object' ? style : {};
  const out = {};
  const color = rich.normalizeColor(src.color);
  if (color) out.color = color;
  const bg = rich.normalizeColor(src.backgroundColor || src['background-color']);
  if (bg) out['background-color'] = bg;
  const weight = normalizeWeight(src.fontWeight ?? src['font-weight']);
  if (weight) out['font-weight'] = weight;
  const fontStyle = toText(src.fontStyle ?? src['font-style']).trim().toLowerCase();
  if (fontStyle === 'italic' || fontStyle === 'oblique') out['font-style'] = 'italic';
  const deco = normalizeDecoration(src.textDecoration ?? src['text-decoration']);
  if (deco) out['text-decoration'] = deco;
  const font = rich.normalizeFontFamily(src.fontFamily ?? src['font-family']);
  if (font) out['font-family'] = font;
  const size = rich.normalizeFontSize(src.fontSize ?? src['font-size']);
  if (size) out['font-size'] = size;
  const align = normalizeAlign(src.textAlign ?? src['text-align']);
  if (align) out['text-align'] = align;
  return out;
}

function styleToCss(style) {
  return rich.styleToCss(normalizeStyle(style));
}

function emptyStyle() {
  return {};
}

function styleSignature(style) {
  const norm = normalizeStyle(style);
  return STYLE_PROPS.filter((key) => norm[key]).map((key) => `${key}:${norm[key]}`).join('|');
}

function mergeStyle(base, patch) {
  return normalizeStyle({ ...(base && typeof base === 'object' ? base : {}), ...(patch && typeof patch === 'object' ? patch : {}) });
}

function stylesEqual(a, b) {
  return styleSignature(a) === styleSignature(b);
}

function sortRanges(ranges) {
  return [...ranges].sort((a, b) => a.from - b.from || a.to - b.to);
}

function mergeRanges(ranges) {
  const sorted = sortRanges((Array.isArray(ranges) ? ranges : []).filter((r) => r && r.to > r.from));
  const out = [];
  for (const range of sorted) {
    const style = normalizeStyle(range.style);
    const last = out[out.length - 1];
    if (last && last.to >= range.from && stylesEqual(last.style, style)) {
      last.to = Math.max(last.to, range.to);
      continue;
    }
    out.push({ id: range.id || `s${out.length + 1}`, from: range.from, to: range.to, style });
  }
  return out;
}

function newId() {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function applyStyleToRanges(ranges, from, to, style, options = {}) {
  const rawFrom = Number(from) || 0;
  const rawTo = Number(to) || 0;
  const start = Math.max(0, Math.min(rawFrom, rawTo));
  const end = Math.max(start, Math.max(rawFrom, rawTo));
  if (end <= start) return mergeRanges(ranges);
  const patch = normalizeStyle(style);
  const clear = options.clear === true;
  const next = [];
  const overlaps = [];
  let touched = false;
  for (const range of ranges || []) {
    if (!range || range.to <= start || range.from >= end) {
      next.push(range);
      continue;
    }
    if (range.from < start) next.push({ ...range, to: start });
    if (range.to > end) next.push({ ...range, from: end });
    if (clear) continue;
    if (!patch || !Object.keys(patch).length) continue;
    overlaps.push({
      id: range.id || newId(),
      from: Math.max(range.from, start),
      to: Math.min(range.to, end),
      style: mergeStyle(range.style, patch),
    });
    touched = true;
  }
  if (!touched && patch && Object.keys(patch).length) {
    overlaps.push({ id: newId(), from: start, to: end, style: patch });
  }
  return mergeRanges([...next, ...overlaps]);
}

function unsetStyleProperty(ranges, from, to, prop) {
  const rawFrom = Number(from) || 0;
  const rawTo = Number(to) || 0;
  const start = Math.max(0, Math.min(rawFrom, rawTo));
  const end = Math.max(start, Math.max(rawFrom, rawTo));
  if (end <= start) return mergeRanges(ranges);
  const next = [];
  for (const range of ranges || []) {
    if (!range || range.to <= start || range.from >= end) {
      next.push(range);
      continue;
    }
    if (range.from < start) next.push({ ...range, to: start });
    if (range.to > end) next.push({ ...range, from: end });
    const style = normalizeStyle(range.style);
    if (!style[prop]) continue;
    const rest = { ...style };
    delete rest[prop];
    if (Object.keys(rest).length) next.push({ ...range, style: rest });
  }
  return mergeRanges(next);
}

function toggleStyleInRanges(ranges, from, to, prop, value) {
  const rawFrom = Number(from) || 0;
  const rawTo = Number(to) || 0;
  const start = Math.max(0, Math.min(rawFrom, rawTo));
  const end = Math.max(start, Math.max(rawFrom, rawTo));
  if (end <= start) return mergeRanges(ranges);
  const covering = (ranges || []).filter((r) => r && r.from <= start && r.to >= end);
  const allValue = covering.length > 0 && covering.every((r) => normalizeStyle(r.style)[prop] === value);
  if (allValue) return unsetStyleProperty(ranges, start, end, prop);
  return applyStyleToRanges(ranges, start, end, { [prop]: value });
}

function clearRangeStyle(ranges, from, to, props) {
  let out = mergeRanges(ranges);
  for (const prop of Array.isArray(props) ? props : []) out = unsetStyleProperty(out, from, to, prop);
  return out;
}

function mapPos(pos, changes, assoc) {
  let out = Number(pos) || 0;
  for (const change of changes || []) {
    const from = Number(change.from) || 0;
    const to = Number(change.to) || 0;
    const insert = String(change.insert === undefined || change.insert === null ? '' : change.insert);
    if (to === from) {
      if (pos > from || (pos === from && assoc >= 0)) out += insert.length;
      continue;
    }
    if (pos < from) continue;
    if (pos > to) {
      out += insert.length - (to - from);
      continue;
    }
    out = assoc < 0 ? from : from + Math.min(insert.length, to - from);
  }
  return out;
}

function mapRanges(ranges, changes) {
  return mergeRanges((Array.isArray(ranges) ? ranges : []).map((range) => {
    const from = mapPos(range.from, changes, -1);
    const to = mapPos(range.to, changes, 1);
    return { ...range, from, to };
  }).filter((range) => range.to > range.from));
}

function styleFromAttrs(attrs) {
  const src = attrs && attrs.span ? attrs.span : {};
  const style = {};
  if (src.color) style.color = src.color;
  if (src.backgroundColor || src['background-color']) style['background-color'] = src.backgroundColor || src['background-color'];
  if (src.fontFamily) style['font-family'] = src.fontFamily;
  if (src.fontSize) style['font-size'] = src.fontSize;
  if (attrs && attrs.strong) style['font-weight'] = 'bold';
  if (attrs && attrs.em) style['font-style'] = 'italic';
  if (attrs && attrs.strike) style['text-decoration'] = 'line-through';
  if (src['text-decoration']) style['text-decoration'] = src['text-decoration'];
  return normalizeStyle(style);
}

function walkRichLine(line) {
  const model = rich.parseLine(line);
  let plain = '';
  const ranges = [];
  let current = null;
  const flush = (end) => {
    if (current && current.to > current.from) ranges.push(current);
    current = null;
  };
  for (const segment of model.segments) {
    if (segment.type !== 'chars') {
      plain += segment.raw;
      flush(plain.length);
      continue;
    }
    for (const char of segment.chars) {
      const style = styleFromAttrs(char.attrs);
      const signature = styleSignature(style);
      const from = plain.length;
      plain += char.ch;
      if (!signature) {
        flush(from);
        continue;
      }
      if (!current || current.signature !== signature) {
        flush(from);
        current = { id: newId(), from, to: plain.length, style, signature };
      } else {
        current.to = plain.length;
      }
    }
  }
  flush(plain.length);
  return { plain, ranges: mergeRanges(ranges) };
}

function rangesFromRichContent(text) {
  const source = toText(text);
  const ranges = [];
  for (const line of source.split('\n')) ranges.push(...walkRichLine(line).ranges);
  return mergeRanges(ranges);
}

function migrateRichToStyles(text) {
  const source = toText(text);
  const lines = source.split('\n');
  const plains = [];
  const ranges = [];
  for (const line of lines) {
    const walked = walkRichLine(line);
    plains.push(walked.plain);
    ranges.push(...walked.ranges);
  }
  const plain = plains.join('\n');
  return { content: plain, styles: mergeRanges(ranges), changed: plain !== source };
}

function escapeHtml(value) {
  return toText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderStyledHtml(text, ranges, options = {}) {
  const source = toText(text);
  const list = mergeRanges(ranges);
  let out = '';
  let cursor = 0;
  for (const range of list) {
    out += escapeHtml(source.slice(cursor, range.from));
    const css = styleToCss(range.style);
    const inner = escapeHtml(source.slice(range.from, range.to));
    out += css ? `<span style="${css}">${inner}</span>` : inner;
    cursor = range.to;
  }
  out += escapeHtml(source.slice(cursor));
  if (options.pre) return out;
  return out.replace(/\r?\n/g, '<br>');
}

function markdownWrapper(style) {
  const norm = normalizeStyle(style);
  const bold = norm['font-weight'] === 'bold';
  const italic = norm['font-style'] === 'italic';
  const strike = (norm['text-decoration'] || '').includes('line-through');
  const underline = (norm['text-decoration'] || '').includes('underline');
  const css = styleToCss(norm);
  const mark = `${bold ? '**' : ''}${italic ? '*' : ''}${strike ? '~~' : ''}`;
  const unmark = `${strike ? '~~' : ''}${italic ? '*' : ''}${bold ? '**' : ''}`;
  if (css || underline) {
    const styleAttr = css || 'text-decoration:underline';
    return { open: `<span style="${styleAttr}">${mark}`, close: `${unmark}</span>`, plain: false };
  }
  return { open: mark, close: unmark, plain: mark === '' };
}

function renderStyledMarkdown(text, ranges) {
  const source = toText(text);
  const list = mergeRanges(ranges);
  let out = '';
  let cursor = 0;
  for (const range of list) {
    out += source.slice(cursor, range.from);
    const wrapper = markdownWrapper(range.style);
    const inner = source.slice(range.from, range.to);
    out += wrapper.open + inner + wrapper.close;
    cursor = range.to;
  }
  out += source.slice(cursor);
  return out;
}

function markdownToPlainText(text) {
  let out = toText(text);
  out = out.replace(/<span\b[^>]*>/gi, '').replace(/<\/span>/gi, '');
  out = out.replace(/<\/?u>/gi, '').replace(/<br\s*\/?>/gi, '\n');
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  out = out.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  out = out.replace(/\*\*([^\n*]+)\*\*/g, '$1');
  out = out.replace(/__([^\n_]+_)__/g, '$1');
  out = out.replace(/~~([^~\n]+)~~/g, '$1');
  out = out.replace(/(^|[^\w*])?\*([^\n*]+)\*(?!\w)/g, '$1$2');
  out = out.replace(/(^|[^\w_])?_([^_\n]+)_(?!\w)/g, '$1$2');
  out = out.replace(/`([^`\n]+)`/g, '$1');
  out = out.replace(/^ {0,3}#{1,6}\s+/gm, '');
  out = out.replace(/^ {0,3}>\s?/gm, '');
  out = out.replace(/^ {0,3}([-*_])\s(?=\S)/gm, '');
  out = out.replace(/^ {0,3}\d+[.)]\s(?=\S)/gm, '');
  out = out.replace(/^ {0,3}---\s*$/gm, '');
  return out.replace(/\n{3,}/g, '\n\n').trim() + (text.endsWith('\n') ? '\n' : '');
}

function normalizeRanges(ranges, length) {
  const max = Number.isFinite(Number(length)) ? Number(length) : Infinity;
  return mergeRanges((Array.isArray(ranges) ? ranges : []).map((range) => ({
    id: range.id || newId(),
    from: Math.max(0, Math.min(max, Number(range.from) || 0)),
    to: Math.max(0, Math.min(max, Number(range.to) || 0)),
    style: normalizeStyle(range.style),
  })).filter((range) => range.to > range.from));
}

module.exports = {
  STYLE_PROPS,
  ALIGN_VALUES,
  emptyStyle,
  normalizeStyle,
  styleToCss,
  stylesEqual,
  mergeStyle,
  applyStyleToRanges,
  unsetStyleProperty,
  toggleStyleInRanges,
  clearRangeStyle,
  mapRanges,
  mapPos,
  mergeRanges,
  rangesFromRichContent,
  migrateRichToStyles,
  renderStyledHtml,
  renderStyledMarkdown,
  markdownToPlainText,
  normalizeRanges,
  styleFromAttrs,
};