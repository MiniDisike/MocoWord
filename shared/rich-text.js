
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.InkRichText = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = 1;

  

  
  const STYLE_ORDER = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-decoration'];
  
  const ALIGN_ORDER = ['display', 'text-align'];
  const ALIGN_VALUES = ['left', 'center', 'right', 'justify'];

  
  const FONT_FAMILIES = [
    { id: 'song', label: '思源宋体 / 宋体', stack: "'Noto Serif SC','Source Han Serif SC','Songti SC',SimSun,serif" },
    { id: 'kai', label: '楷体', stack: "KaiTi,STKaiti,'Kaiti SC','楷体','Noto Serif SC',serif" },
    { id: 'yahei', label: '微软雅黑', stack: "'Microsoft YaHei','PingFang SC',sans-serif" },
    { id: 'dengxian', label: '等线', stack: "DengXian,'等线',sans-serif" },
    { id: 'georgia', label: 'Georgia', stack: "Georgia,Cambria,'Times New Roman',serif" },
    { id: 'mono', label: 'Consolas / 等宽', stack: "Consolas,'Cascadia Mono',monospace" },
  ];

  
  const COLOR_PRESETS = [
    '#c8402f', '#28241f', '#8a6536', '#3b5b7a', '#4f6f4a',
    '#7a4a6b', '#b06a2c', '#2f6f62', '#a03d5a', '#6a6f7a',
  ];
  
  const HIGHLIGHT_PRESETS = [
    '#fff3a3', '#ffe0b8', '#ffd6d6', '#d9f2d0', '#d6ecff',
    '#e8ddff', '#f5e1c8', '#d9f5ef', '#ffe6f0', '#e6e6e6',
  ];
  
  const FONT_SIZES = [12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 42, 48];

  const MAX_STYLE_LENGTH = 400;

  

  function toText(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  function isWordChar(ch) {
    return Boolean(ch) && /[\p{L}\p{N}_]/u.test(ch);
  }

  function escapeHtml(value) {
    return toText(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const ENTITY_MAP = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

  function decodeEntities(value) {
    return toText(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
      if (body[0] === '#') {
        const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
        try {
          return String.fromCodePoint(code);
        } catch (_) {
          return whole;
        }
      }
      const hit = ENTITY_MAP[body.toLowerCase()];
      return hit === undefined ? whole : hit;
    });
  }

  
  function stripRichTags(value) {
    return toText(value).replace(/<!--[\s\S]*?-->|<[A-Za-z!/][^>]*>/g, '');
  }

  
  function stripSpanTags(value) {
    return toText(value).replace(/<span\b[^>]*>|<\/span\s*>/gi, '');
  }

  

  function normalizeColor(value) {
    const raw = toText(value).trim().toLowerCase();
    if (!raw || raw.length > 80) return '';
    let m = raw.match(/^#([0-9a-f]{3})$/);
    if (m) return `#${[...m[1]].map((c) => c + c).join('')}`;
    m = raw.match(/^#([0-9a-f]{6})$/);
    if (m) return raw;
    m = raw.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+%?)?\s*\)$/);
    if (m) {
      const parts = [m[1], m[2], m[3]].map((n) => Math.max(0, Math.min(255, Number(n))));
      return `#${parts.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
    }
    return '';
  }

  function fontNames(stack) {
    return toText(stack)
      .split(',')
      .map((name) => name.trim().replace(/^['"]|['"]$/g, '').replace(/\s+/g, ' ').toLowerCase())
      .filter(Boolean);
  }

  function normalizeFontFamily(value) {
    const wanted = fontNames(value);
    if (!wanted.length) return '';
    for (const font of FONT_FAMILIES) {
      const canonical = fontNames(font.stack);
      if (canonical.length === wanted.length && canonical.every((name, index) => name === wanted[index])) {
        return font.stack;
      }
    }
    
    if (wanted.length > 4) return '';
    const raw = toText(value).trim().replace(/\s+/g, ' ');
    if (!raw || raw.length > 160) return '';
    const names = raw
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);
    if (!names.length || names.length > 4) return '';
    for (const name of names) {
      const bare = name.replace(/^['"]|['"]$/g, '');
      if (!bare || !/^[\p{L}\p{N} _.'"-]+$/u.test(bare)) return '';
    }
    return names.join(',');
  }

  function findFontFamily(value) {
    const normalized = normalizeFontFamily(value);
    if (!normalized) return null;
    return FONT_FAMILIES.find((font) => font.stack === normalized) || null;
  }

  function normalizeFontSize(value) {
    const raw = toText(value).trim().toLowerCase();
    const m = raw.match(/^(\d+(?:\.\d+)?)(?:px)?$/);
    if (!m) return '';
    const size = Math.round(Number(m[1]));
    if (!Number.isFinite(size) || size < 8 || size > 72) return '';
    return `${size}px`;
  }

  function normalizeTextDecoration(value) {
    const tokens = toText(value).trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return '';
    
    if (tokens.some((token) => token !== 'underline' && token !== 'none')) return '';
    return tokens.includes('underline') ? 'underline' : '';
  }

  
  function splitDeclarations(input) {
    const out = [];
    let depth = 0;
    let quote = '';
    let current = '';
    for (const ch of toText(input)) {
      if (quote) {
        current += ch;
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
      } else if (ch === '(') {
        depth += 1;
        current += ch;
      } else if (ch === ')') {
        depth = Math.max(0, depth - 1);
        current += ch;
      } else if (ch === ';' && depth === 0) {
        out.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) out.push(current);
    return out;
  }

  const DANGEROUS_VALUE = /url\s*\(|expression\s*\(|@import|javascript:|behavior\s*:|-moz-binding|position\s*:/i;

  function canonicalStyle(style) {
    const out = {};
    for (const key of STYLE_ORDER) if (style[key]) out[key] = style[key];
    for (const key of ALIGN_ORDER) if (style[key]) out[key] = style[key];
    return out;
  }

  
  function normalizeStyle(input) {
    const out = {};
    if (input === null || input === undefined) return out;
    let declarations = [];
    if (typeof input === 'string') {
      if (input.length > MAX_STYLE_LENGTH * 8) input = input.slice(0, MAX_STYLE_LENGTH * 8);
      declarations = splitDeclarations(input);
    } else if (typeof input === 'object') {
      declarations = Object.keys(input).map((key) => `${key}:${toText(input[key])}`);
    }
    for (const declaration of declarations) {
      const index = declaration.indexOf(':');
      if (index < 0) continue;
      const name = declaration.slice(0, index).trim().toLowerCase();
      const value = declaration.slice(index + 1).trim();
      if (!value || DANGEROUS_VALUE.test(value)) continue;
      if (name === 'color') {
        const color = normalizeColor(value);
        if (color) out.color = color;
      } else if (name === 'background-color' || name === 'background') {
        const color = normalizeColor(value);
        if (color) out['background-color'] = color;
      } else if (name === 'font-family') {
        const font = normalizeFontFamily(value);
        if (font) out['font-family'] = font;
      } else if (name === 'font-size') {
        const size = normalizeFontSize(value);
        if (size) out['font-size'] = size;
      } else if (name === 'font-weight') {
        const weight = value.toLowerCase();
        if (/^(normal|bold|bolder|lighter|[1-9]00)$/.test(weight)) out['font-weight'] = weight;
      } else if (name === 'font-style') {
        const style = value.toLowerCase();
        if (style === 'normal' || style === 'italic' || style === 'oblique') out['font-style'] = style;
      } else if (name === 'text-decoration' || name === 'text-decoration-line') {
        const decoration = normalizeTextDecoration(value);
        if (decoration) out['text-decoration'] = decoration;
      } else if (name === 'display') {
        if (value.toLowerCase() === 'block') out.display = 'block';
      } else if (name === 'text-align') {
        const align = value.toLowerCase();
        if (ALIGN_VALUES.includes(align)) out['text-align'] = align;
      }
    }
    
    if (!out['text-align']) delete out.display;
    return canonicalStyle(out);
  }

  function styleToCss(style) {
    const src = style && typeof style === 'object' ? style : {};
    const parts = [];
    for (const key of STYLE_ORDER) if (src[key]) parts.push(`${key}:${src[key]}`);
    for (const key of ALIGN_ORDER) if (src[key]) parts.push(`${key}:${src[key]}`);
    return parts.join(';');
  }

  function inlineStyleOf(style) {
    const out = {};
    if (!style) return out;
    for (const key of STYLE_ORDER) if (style[key]) out[key] = style[key];
    return out;
  }

  function alignOf(style) {
    if (!style || style.display !== 'block') return '';
    return ALIGN_VALUES.includes(style['text-align']) ? style['text-align'] : '';
  }

  function extractStyleAttr(attrText) {
    const m = toText(attrText).match(/\bstyle\s*=\s*("([^"]*)"|'([^']*)')/i);
    if (!m) return null;
    return m[2] !== undefined ? m[2] : m[3];
  }

  

  
  const PREFIX_RE = /^(?:[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+))+/;

  function prefixOf(text) {
    const m = toText(text).match(PREFIX_RE);
    return m ? m[0] : '';
  }

  function countBackslashes(text, index) {
    let count = 0;
    for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) count += 1;
    return count;
  }

  function isEscaped(text, index) {
    return countBackslashes(text, index) % 2 === 1;
  }

  function findClosingBackticks(text, start, length) {
    for (let i = start; i < text.length; i += 1) {
      if (text[i] !== '`') continue;
      let run = 1;
      while (text[i + run] === '`') run += 1;
      if (run === length) return i;
      i += run - 1;
    }
    return -1;
  }

  
  function parseLine(input) {
    const raw = toText(input);
    const prefix = prefixOf(raw);
    const bodyStart = prefix.length;
    const body = raw.slice(bodyStart);
    const units = [];
    const tags = [];
    const spanStack = [];
    const delimiters = [];
    let spanSeq = 0;

    const mergedSpanStyle = () => {
      const merged = {};
      for (const frame of spanStack) {
        const style = frame.style || {};
        for (const key of STYLE_ORDER) if (style[key]) merged[key] = style[key];
      }
      return merged;
    };

    const pushChar = (ch, from, span) => {
      units.push({ type: 'char', ch, from, span: span || {} });
    };

    const pushProtected = (kind, from, to, rawToken, extra) => {
      units.push({ type: 'protected', kind, from, to, raw: rawToken, ...(extra || {}) });
    };

    let i = 0;
    while (i < body.length) {
      const rest = body.slice(i);
      const abs = bodyStart + i;
      let m;

      
      m = rest.match(/^<!--[\s\S]*?-->/);
      if (m) {
        const kind = /^<!--\s*ink:anno\b/.test(m[0]) ? 'annotation' : 'comment';
        pushProtected(kind, abs, abs + m[0].length, m[0]);
        i += m[0].length;
        continue;
      }

      
      m = rest.match(/^!\[[^\]\n]*\]\((?:[^()\n]|\([^)\n]*\))*\)/);
      if (m) {
        pushProtected('image', abs, abs + m[0].length, m[0]);
        i += m[0].length;
        continue;
      }

      
      m = rest.slice(0, 1) === '[' ? rest.match(/^\[[^\]\n]*\]\((?:[^()\n]|\([^)\n]*\))*\)/) : null;
      if (m) {
        const note = /\.md(?:[?#][^)]*)?\)$/.test(m[0]);
        pushProtected(note ? 'note-link' : 'link', abs, abs + m[0].length, m[0]);
        i += m[0].length;
        continue;
      }

      
      if (rest[0] === '`') {
        let run = 1;
        while (rest[run] === '`') run += 1;
        const close = findClosingBackticks(body, i + run, run);
        if (close >= 0) {
          const to = close + run;
          pushProtected('code', abs, bodyStart + to, body.slice(i, to), {
            content: body.slice(i + run, close),
          });
          i = to;
          continue;
        }
      }

      
      m = rest.match(/^<span\b([^>]*)>/i);
      if (m && !/\/>\s*$/.test(m[0])) {
        const styleAttr = extractStyleAttr(m[1]);
        if (styleAttr === null) {
          
          pushProtected('html', abs, abs + m[0].length, m[0]);
          spanStack.push({ kind: 'html' });
        } else {
          const style = normalizeStyle(styleAttr);
          const id = spanSeq;
          spanSeq += 1;
          spanStack.push({ kind: 'styled', id, style, from: abs, to: abs + m[0].length, closeFrom: -1, closeTo: -1 });
          tags.push({ kind: 'open', from: abs, to: abs + m[0].length, raw: m[0], pairId: id, style });
        }
        i += m[0].length;
        continue;
      }

      
      m = rest.match(/^<\/span\s*>/i);
      if (m) {
        const frame = spanStack.pop();
        if (frame && frame.kind === 'html') {
          pushProtected('html', abs, abs + m[0].length, m[0]);
        } else if (frame) {
          frame.closeFrom = abs;
          frame.closeTo = abs + m[0].length;
          tags.push({ kind: 'close', from: abs, to: abs + m[0].length, raw: m[0], pairId: frame.id, style: frame.style });
        }
        
        i += m[0].length;
        continue;
      }

      
      m = rest.match(/^<\/?[A-Za-z][^>]*>/);
      if (m) {
        pushProtected('html', abs, abs + m[0].length, m[0]);
        i += m[0].length;
        continue;
      }

      
      if (rest[0] === '\\' && i + 1 < body.length) {
        pushChar('\\', abs, mergedSpanStyle());
        pushChar(body[i + 1], abs + 1, mergedSpanStyle());
        i += 2;
        continue;
      }

      
      if (rest[0] === '*' || rest[0] === '_' || rest[0] === '~') {
        const marker = rest[0];
        let run = 1;
        while (body[i + run] === marker) run += 1;
        const escaped = isEscaped(body, i);
        if (!escaped) {
          const tokens = [];
          if (marker === '~') {
            if (run >= 2) tokens.push({ unit: 'strike', length: 2 });
          } else {
            let remain = run;
            
            if (remain === 2) tokens.push({ unit: 'strong', length: 2 });
            else if (remain === 1) tokens.push({ unit: 'em', length: 1 });
            else if (remain === 3) tokens.push({ unit: 'strong', length: 2 }, { unit: 'em', length: 1 });
            else remain = 0;
          }
          let valid = tokens.length > 0;
          if (valid) {
            let consumed = 0;
            for (const token of tokens) {
              const entry = {
                unit: token.unit,
                marker,
                intraword: isWordChar(body[i + consumed - 1] || '') && isWordChar(body[i + consumed + token.length] || ''),
                from: abs + consumed,
                to: abs + consumed + token.length,
                raw: body.slice(i + consumed, i + consumed + token.length),
                span: mergedSpanStyle(),
              };
              delimiters.push(entry);
              units.push({ type: 'delim', token: entry });
              consumed += token.length;
            }
            i += consumed;
            continue;
          }
        }
        
        for (let k = 0; k < run; k += 1) pushChar(body[i + k], abs + k, mergedSpanStyle());
        i += run;
        continue;
      }

      
      pushChar(body[i], abs, mergedSpanStyle());
      i += 1;
    }

    
    const pairs = [];
    const paired = new Set();
    const stacks = { strong: [], em: [], strike: [] };
    for (const token of delimiters) {
      const stack = stacks[token.unit];
      if (stack.length) {
        const open = stack.pop();
        pairs.push({ unit: token.unit, openFrom: open.from, openTo: open.to, closeFrom: token.from, closeTo: token.to });
        paired.add(open);
        paired.add(token);
      } else if (!(token.marker === '_' && token.intraword)) {
        
        stack.push(token);
      }
    }

    
    const segments = [];
    const chars = [];
    let current = null;
    const pushCharToSegment = (ch, from, span) => {
      const attrs = { span: { ...span }, strong: 0, em: 0, strike: 0 };
      const item = { ch, from, attrs };
      chars.push(item);
      if (!current) {
        current = { type: 'chars', chars: [] };
        segments.push(current);
      }
      current.chars.push(item);
    };
    for (const unit of units) {
      if (unit.type === 'char') {
        pushCharToSegment(unit.ch, unit.from, unit.span);
      } else if (unit.type === 'delim') {
        if (paired.has(unit.token)) continue;
        for (let k = 0; k < unit.token.raw.length; k += 1) {
          pushCharToSegment(unit.token.raw[k], unit.token.from + k, unit.token.span);
        }
      } else if (unit.type === 'protected') {
        segments.push({
          type: 'protected',
          kind: unit.kind,
          from: unit.from,
          to: unit.to,
          raw: unit.raw,
          ...(unit.content !== undefined ? { content: unit.content } : {}),
        });
        current = null;
      }
    }

    
    for (const pair of pairs) {
      for (const item of chars) {
        if (item.from >= pair.openTo && item.from < pair.closeFrom) item.attrs[pair.unit] = 1;
      }
    }

    
    let align = '';
    const outerOpen = tags.find((tag) => tag.kind === 'open' && tag.from === bodyStart && tag.style);
    if (outerOpen && alignOf(outerOpen.style)) {
      const outerClose = tags.find((tag) => tag.kind === 'close' && tag.pairId === outerOpen.pairId);
      if (outerClose && outerClose.to === raw.length) {
        align = alignOf(outerOpen.style);
        outerOpen.align = true;
        outerClose.align = true;
      }
    }

    
    const closed = new Set(tags.filter((tag) => tag.kind === 'close').map((tag) => tag.pairId));
    for (const tag of tags) if (tag.kind === 'open' && !closed.has(tag.pairId)) tag.dropped = true;

    return {
      raw,
      prefix,
      align,
      segments,
      chars,
      tags,
      protectedTokens: segments.filter((segment) => segment.type === 'protected'),
      body,
    };
  }

  

  const OPENERS = {
    strong: '**',
    strike: '~~',
  };

  function markerOf(layer) {
    if (layer.kind === 'em') return layer.marker || '_';
    return OPENERS[layer.kind] || '';
  }

  function spanCssOf(attrs) {
    return styleToCss(inlineStyleOf(attrs.span));
  }

  function sameLayer(a, b) {
    if (!a || !b || a.kind !== b.kind) return false;
    if (a.kind === 'span') return a.css === b.css;
    if (a.kind === 'em') return true;
    return true;
  }

  function desiredLayers(attrs) {
    const layers = [];
    const css = spanCssOf(attrs);
    if (css) layers.push({ kind: 'span', css });
    if (attrs.strong) layers.push({ kind: 'strong' });
    if (attrs.em) layers.push({ kind: 'em' });
    if (attrs.strike) layers.push({ kind: 'strike' });
    return layers;
  }

  function openLayer(layer) {
    if (layer.kind === 'span') return `<span style="${layer.css}">`;
    return markerOf(layer);
  }

  function closeLayer(layer) {
    if (layer.kind === 'span') return '</span>';
    if (layer.kind === 'em') return layer.marker || '_';
    return OPENERS[layer.kind] || '';
  }

  
  function emMarkerFor(chars, index) {
    const before = index > 0 ? chars[index - 1].ch : '';
    return isWordChar(before) ? '*' : '_';
  }

  function serializeChars(source) {
    if (!source || !source.length) return '';
    const chars = source;
    const out = [];
    const stack = [];
    let lastChar = '';
    const emit = (text) => {
      if (!text) return;
      out.push(text);
      lastChar = text[text.length - 1];
    };
    for (let index = 0; index < chars.length; index += 1) {
      const attrs = chars[index].attrs;
      const desired = desiredLayers(attrs);
      if (desired.some((layer) => layer.kind === 'em')) {
        const marker = emMarkerFor(chars, index);
        for (const layer of desired) if (layer.kind === 'em') layer.marker = marker;
      }
      let common = 0;
      while (common < stack.length && common < desired.length && sameLayer(stack[common], desired[common])) common += 1;
      while (stack.length > common) emit(closeLayer(stack.pop()));
      for (let k = common; k < desired.length; k += 1) {
        const layer = desired[k];
        if (layer.kind === 'em' && !layer.marker) layer.marker = '_';
        emit(openLayer(layer));
        stack.push(layer);
      }
      const ch = chars[index].ch;
      
      const markers = new Set(stack.map((layer) => (layer.kind === 'span' ? '"' : markerOf(layer)[0])));
      let text = ch;
      if (markers.has(ch) && (lastChar === ch || stack.some((layer) => markerOf(layer)[0] === ch))) {
        text = `\\${ch}`;
      }
      emit(text);
    }
    while (stack.length) emit(closeLayer(stack.pop()));
    return out.join('');
  }

  function serializeBody(model) {
    const out = [];
    for (const segment of model.segments) {
      if (segment.type === 'chars') out.push(serializeChars(segment.chars));
      else out.push(segment.raw);
    }
    return out.join('');
  }

  function serializeLine(model) {
    if (!model || typeof model !== 'object') return '';
    const prefix = toText(model.prefix);
    const body = serializeBody(model);
    if (!model.align || !body) return prefix + body;
    return `${prefix}<span style="display:block;text-align:${model.align}">${body}</span>`;
  }

  

  function charsInRange(model, from, to) {
    if (!model || !Array.isArray(model.chars)) return [];
    const start = Math.max(0, Number(from) || 0);
    const end = Math.max(start, Number(to) || 0);
    return model.chars.filter((item) => item.from >= start && item.from < end);
  }

  function applyToRange(model, from, to, mutate) {
    if (typeof mutate !== 'function') return model;
    for (const item of charsInRange(model, from, to)) mutate(item.attrs, item);
    return model;
  }

  
  function clearRange(model, from, to) {
    if (!model) return model;
    const start = Math.max(0, Number(from) || 0);
    const end = Math.max(start, Number(to) || 0);
    model.align = '';
    for (const item of charsInRange(model, start, end)) {
      item.attrs.span = {};
      item.attrs.strong = 0;
      item.attrs.em = 0;
      item.attrs.strike = 0;
    }
    for (const segment of model.segments) {
      if (segment.type !== 'protected') continue;
      if (segment.kind !== 'code') continue;
      if (segment.from >= start && segment.to <= end) {
        segment.raw = segment.content || '';
        segment.cleared = true;
      }
    }
    return model;
  }

  

  
  function toPlainText(model) {
    if (!model || typeof model !== 'object') return '';
    const out = [];
    for (const segment of model.segments) {
      if (segment.type === 'chars') out.push(segment.chars.map((item) => item.ch).join(''));
      else if (segment.kind === 'annotation' || segment.kind === 'comment') continue;
      else if (segment.kind === 'code') out.push(segment.content !== undefined ? segment.content : segment.raw);
      else out.push(segment.raw);
    }
    return out.join('');
  }

  

  function findWordAt(text, pos) {
    const src = toText(text);
    const target = Math.max(0, Math.min(src.length, Number(pos) || 0));
    let segmenter = null;
    try {
      if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
        segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
      }
    } catch (_) {
      segmenter = null;
    }
    if (segmenter) {
      for (const segment of segmenter.segment(src)) {
        const from = segment.index;
        const to = from + segment.segment.length;
        if (target >= from && target <= to && segment.isWordLike) return { from, to };
      }
    }
    const re = /[\p{L}\p{N}_'’-]+/gu;
    let m;
    while ((m = re.exec(src))) {
      const from = m.index;
      const to = from + m[0].length;
      if (target >= from && target <= to) return { from, to };
      if (from > target) break;
    }
    return null;
  }

  return {
    VERSION,
    STYLE_ORDER,
    ALIGN_ORDER,
    ALIGN_VALUES,
    FONT_FAMILIES,
    COLOR_PRESETS,
    HIGHLIGHT_PRESETS,
    FONT_SIZES,
    normalizeColor,
    normalizeFontFamily,
    findFontFamily,
    normalizeFontSize,
    normalizeTextDecoration,
    normalizeStyle,
    styleToCss,
    inlineStyleOf,
    alignOf,
    extractStyleAttr,
    parseLine,
    serializeLine,
    applyToRange,
    clearRange,
    charsInRange,
    findWordAt,
    toPlainText,
    stripRichTags,
    stripSpanTags,
    decodeEntities,
    escapeHtml,
    isWordChar,
  };
});
