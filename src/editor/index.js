import { EditorState, EditorSelection, StateEffect, StateField, Compartment, ChangeSet } from '@codemirror/state';
import {
  EditorView,
  keymap,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  placeholder,
  Decoration,
  ViewPlugin,
  WidgetType,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  undo,
  redo,
} from '@codemirror/commands';
import {
  search,
  searchKeymap,
  openSearchPanel,
  highlightSelectionMatches,
} from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { createRichHiding, richRefreshEffect } from './format/decorations.js';
import { createFormatCommands } from './format/commands.js';

const refreshEffect = StateEffect.define();
const refreshImagesEffect = StateEffect.define();
const refreshAnnotationsEffect = StateEffect.define();
const setAnnotationModeEffect = StateEffect.define();
const flashAnnotationEffect = StateEffect.define();

const tr = (value) => (typeof window !== 'undefined' && window.InkI18n ? window.InkI18n.t(value) : value);

function phraseBook() {
  return {
    Find: tr('查找'),
    Replace: tr('替换'),
    next: tr('下一个'),
    previous: tr('上一个'),
    all: tr('全部'),
    'match case': tr('区分大小写'),
    regexp: tr('正则'),
    'by word': tr('全词匹配'),
    replace: tr('替换'),
    'replace all': tr('全部替换'),
    close: tr('关闭'),
    'current match': tr('当前匹配'),
    'replaced $ matches': tr('已替换 $ 处'),
    'replaced match on line $': tr('已替换第 $ 行的匹配'),
    'on line': tr('在第'),
    'Go to line': tr('跳到行'),
    go: tr('跳转'),
    'current line': tr('当前行'),
    'Selection deleted': tr('选区已删除'),
  };
}

const IMAGE_PLACEHOLDER_TEXT = '从这里开始写。选中文字后可以右键存档术语，或从右侧资料库插入名字、词语和短句。';

const baseTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'transparent',
    color: 'var(--editor-fg)',
    fontSize: 'var(--editor-size)',
    fontFamily: 'var(--editor-font)',
    letterSpacing: 'var(--editor-letter)',
  },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: 'var(--editor-line-height)',
    overflow: 'auto',
    padding: '0',
  },
  '.cm-content': {
    maxWidth: 'var(--page-width)',
    width: '100%',
    margin: '0 auto',
    padding: '38px 0 46vh',
    caretColor: 'var(--accent)',
    textAlign: 'var(--editor-align)',
  },
  '.cm-line': {
    padding: '0 clamp(18px, 4vw, 56px) var(--para-gap)',
  },
  '.cm-gutters': { display: 'none' },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--accent)',
    borderLeftWidth: '2px',
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--selection) !important',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--active-line)',
  },
  '.cm-panels': {
    backgroundColor: 'var(--panel)',
    color: 'var(--text)',
    borderTop: '1px solid var(--border)',
    fontFamily: 'var(--ui-font)',
    fontSize: '12px',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels .cm-textfield, .cm-search .cm-textfield': {
    backgroundColor: 'var(--bg-2)',
    color: 'var(--text)',
    border: '1px solid var(--border-soft)',
    borderRadius: '3px',
  },
  '.cm-panels .cm-button, .cm-search .cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--panel-2)',
    color: 'var(--text-2)',
    border: '1px solid var(--border-soft)',
    borderRadius: '3px',
  },
  '.cm-panels .cm-button:hover, .cm-search .cm-button:hover': {
    backgroundColor: 'var(--panel-3)',
    color: 'var(--text)',
  },
  '.cm-searchMatch': {
    backgroundColor: 'var(--search-match)',
    outline: '1px solid var(--accent)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--search-selected)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--panel)',
    color: 'var(--text)',
    border: '1px solid var(--border)',
  },
  '.cm-note-link': {
    opacity: '.58',
    textDecoration: 'underline dotted',
    color: 'var(--accent-2)',
    cursor: 'pointer',
    textUnderlineOffset: '3px',
  },
  '.cm-note-link-widget': {
    opacity: '.66',
    color: 'var(--accent-2)',
    borderBottom: '1px dotted color-mix(in srgb, var(--accent) 55%, transparent)',
    cursor: 'pointer',
    padding: '0 1px',
    fontFamily: 'var(--ui-font)',
    fontSize: '.82em',
    letterSpacing: '.02em',
  },
  '.cm-note-link-widget:hover': { opacity: '1' },
  '.cm-image-block': {
    display: 'block',
    margin: '10px 0 14px',
    padding: '0',
    textAlign: 'center',
  },
  '.cm-image-block img': {
    maxWidth: '100%',
    maxHeight: '68vh',
    height: 'auto',
    borderRadius: '4px',
    border: '1px solid var(--border)',
    boxShadow: '0 8px 24px rgba(0,0,0,.14)',
    cursor: 'pointer',
    background: 'var(--panel)',
  },
  '.cm-image-block figcaption': {
    marginTop: '5px',
    color: 'var(--text-3)',
    fontFamily: 'var(--ui-font)',
    fontSize: '.78em',
    letterSpacing: '.02em',
  },
  '.cm-image-inline': {
    display: 'inline-block',
    verticalAlign: 'middle',
    maxHeight: '1.9em',
    maxWidth: '8em',
    border: '1px solid var(--border)',
    borderRadius: '2px',
    cursor: 'pointer',
  },
  '.cm-image-missing': {
    display: 'inline-block',
    padding: '1px 6px',
    color: 'var(--danger)',
    border: '1px dashed var(--danger)',
    borderRadius: '3px',
    fontFamily: 'var(--ui-font)',
    fontSize: '.8em',
  },
  '.cm-placeholder': {
    color: 'var(--text-3)',
    fontStyle: 'italic',
  },
  '.cm-md-bullet': {
    color: 'var(--accent)',
    marginRight: '.35em',
    fontFamily: 'var(--ui-font)',
  },
  '.cm-md-hr': {
    display: 'inline-block',
    width: '100%',
    height: '1px',
    verticalAlign: 'middle',
    borderTop: '1px solid var(--border)',
  },
  '.cm-line.cm-md-quote-line': {
    color: 'var(--md-quote)',
    boxShadow: 'inset 2px 0 0 var(--border)',
  },
});

const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading1, color: 'var(--md-h1)', fontWeight: '700', fontSize: '1.55em' },
  { tag: tags.heading2, color: 'var(--md-h2)', fontWeight: '700', fontSize: '1.28em' },
  { tag: tags.heading3, color: 'var(--md-h3)', fontWeight: '700', fontSize: '1.1em' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], color: 'var(--md-h3)', fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--md-link)', textDecoration: 'underline' },
  { tag: tags.url, color: 'var(--md-link)' },
  { tag: tags.monospace, color: 'var(--md-code)', fontFamily: 'Consolas, "Cascadia Mono", monospace' },
  { tag: tags.quote, color: 'var(--md-quote)', fontStyle: 'italic' },
  { tag: tags.list, color: 'var(--text-2)' },
  { tag: tags.meta, color: 'var(--text-3)' },
  { tag: tags.contentSeparator, color: 'var(--text-3)' },
]);

function escapeCssValue(value) {
  return String(value || '').replace(/[;{}<>]/g, '').slice(0, 220);
}

function styleFor(rule) {
  const parts = [];
  if (rule.color) parts.push(`color:${escapeCssValue(rule.color)}`);
  if (rule.background) parts.push(`background-color:${escapeCssValue(rule.background)}`);
  if (rule.fontFamily) parts.push(`font-family:${escapeCssValue(rule.fontFamily)}`);
  if (Number(rule.fontSize) && Number(rule.fontSize) !== 100) parts.push(`font-size:${Number(rule.fontSize)}%`);
  if (rule.fontWeight && String(rule.fontWeight) !== '400') parts.push(`font-weight:${rule.fontWeight}`);
  if (rule.fontStyle === 'italic') parts.push('font-style:italic');
  if (rule.underline) parts.push('text-decoration:underline');
  if (Number(rule.letterSpacing)) parts.push(`letter-spacing:${Number(rule.letterSpacing)}px`);
  return parts.join(';');
}

function codeRanges(doc) {
  const text = doc.toString();
  const ranges = [];
  const fenced = /(```|~~~)[\s\S]*?\1/g;
  let m;
  while ((m = fenced.exec(text))) ranges.push([m.index, m.index + m[0].length]);
  const inline = /`[^`\n]+`/g;
  while ((m = inline.exec(text))) ranges.push([m.index, m.index + m[0].length]);
  ranges.sort((a, b) => a[0] - b[0]);
  return ranges;
}

function inRanges(ranges, from, to) {
  for (const [start, end] of ranges) {
    if (from < end && to > start) return true;
    if (start > to) break;
  }
  return false;
}

function overlaps(a, b) {
  return a.from < b.to && a.to > b.from;
}

function buildInkDecorations(view, rules) {
  const doc = view.state.doc;
  const text = doc.toString();
  if (!text || !rules?.length) return Decoration.none;
  const code = codeRanges(doc);
  const candidates = [];
  let count = 0;
  for (const rule of rules) {
    if (!rule || rule.enabled === false) continue;
    const style = styleFor(rule);
    if (!style) continue;
    const isRegex = rule.mode === 'regex';
    if (isRegex) {
      let re;
      try {
        re = new RegExp(String(rule.pattern || ''), 'gmd');
      } catch (_) {
        try {
          re = new RegExp(String(rule.pattern || ''), 'gm');
        } catch (__) {
          continue;
        }
      }
      const group = Math.max(0, Math.min(9, Number(rule.group) || 0));
      let m;
      let guard = 0;
      while ((m = re.exec(text)) && guard < 2000) {
        guard += 1;
        if (!m[0]) {
          re.lastIndex += 1;
          continue;
        }
        let from = m.index;
        let to = m.index + m[0].length;
        if (group > 0 && m.indices && m.indices[group]) {
          from = m.indices[group][0];
          to = m.indices[group][1];
        } else if (group > 0 && m[group]) {
          const offset = m[0].indexOf(m[group]);
          if (offset >= 0) {
            from = m.index + offset;
            to = from + m[group].length;
          }
        }
        if (to > from && to - from <= 2000 && !inRanges(code, from, to)) {
          candidates.push({ from, to, priority: 2, style });
          count += 1;
        }
        if (count >= 4000) break;
      }
      continue;
    }
    const open = String(rule.open || '');
    const close = String(rule.close || '');
    if (!open || !close) continue;
    if (open === close) {
      let pos = 0;
      let previous = null;
      while (pos < text.length && count < 4000) {
        const found = text.indexOf(open, pos);
        if (found < 0) break;
        if (found > 0 && text[found - 1] === '\\') {
          pos = found + open.length;
          continue;
        }
        if (previous === null) {
          previous = found;
          pos = found + open.length;
        } else {
          const from = rule.target === 'whole' ? previous : previous + open.length;
          const to = rule.target === 'whole' ? found + close.length : found;
          if (to > from && to - from <= 2000 && !inRanges(code, from, to)) {
            candidates.push({ from, to, priority: 1, style });
            count += 1;
          }
          previous = null;
          pos = found + close.length;
        }
      }
    } else {
      let pos = 0;
      while (pos < text.length && count < 4000) {
        const start = text.indexOf(open, pos);
        if (start < 0) break;
        if (start > 0 && text[start - 1] === '\\') {
          pos = start + open.length;
          continue;
        }
        const end = text.indexOf(close, start + open.length);
        if (end < 0) break;
        if (end - start > 2000) {
          pos = start + open.length;
          continue;
        }
        const from = rule.target === 'whole' ? start : start + open.length;
        const to = rule.target === 'whole' ? end + close.length : end;
        if (to > from && !inRanges(code, from, to)) {
          candidates.push({ from, to, priority: 1, style });
          count += 1;
        }
        pos = end + close.length;
      }
    }
  }
  if (!candidates.length) return Decoration.none;

  
  const regexRanges = [];
  for (const candidate of candidates
    .filter((item) => item.priority === 2)
    .sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from)) {
    if (regexRanges.some((accepted) => overlaps(accepted, candidate))) continue;
    regexRanges.push(candidate);
  }
  const accepted = [...regexRanges];
  for (const candidate of candidates.filter((item) => item.priority === 1)) {
    if (regexRanges.some((acceptedRegex) => overlaps(acceptedRegex, candidate))) continue;
    accepted.push(candidate);
  }
  if (!accepted.length) return Decoration.none;
  const marks = accepted
    .sort((a, b) => a.from - b.from || a.to - b.to)
    .map((item) => Decoration.mark({ attributes: { style: item.style }, class: 'cm-ink-mark' }).range(item.from, item.to));
  return Decoration.set(marks, true);
}

function inkHighlightExtension(ruleRef) {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = buildInkDecorations(view, ruleRef.rules);
      }
      update(update) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshEffect)))
        ) {
          this.decorations = buildInkDecorations(update.view, ruleRef.rules);
        }
      }
    },
    { decorations: (v) => v.decorations }
  );
}

class NoteLinkWidget extends WidgetType {
  constructor(label, href, onOpen) {
    super();
    this.label = label;
    this.href = href;
    this.onOpen = onOpen;
  }
  eq(other) {
    return other instanceof NoteLinkWidget && other.label === this.label && other.href === this.href;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-note-link-widget';
    span.textContent = this.label;
    span.title = this.href;
    span.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    span.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.onOpen?.(this.href);
    });
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

function noteLinkExtension(onOpen) {
  
  const re = /\[([^\]\n]+)\]\(([^)\n]+?\.md(?:[?#][^)\n]*)?)\)/g;
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = this.build(view);
      }
      build(view) {
        const text = view.state.doc.toString();
        const marks = [];
        let m;
        re.lastIndex = 0;
        while ((m = re.exec(text))) {
          marks.push(
            Decoration.replace({
              widget: new NoteLinkWidget(m[1], m[2], onOpen),
            }).range(m.index, m.index + m[0].length)
          );
        }
        return marks.length ? Decoration.set(marks, true) : Decoration.none;
      }
      update(update) {
        if (update.docChanged) this.decorations = this.build(update.view);
      }
    },
    { decorations: (v) => v.decorations }
  );
}


function findNoteLinkAt(view, pos) {
  const line = view.state.doc.lineAt(pos);
  const re = /\[([^\]\n]+)\]\(([^)\n]+?\.md(?:[?#][^)\n]*)?)\)/g;
  let m;
  while ((m = re.exec(line.text))) {
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (pos >= from && pos <= to) return m[2];
  }
  return null;
}

class InkImageWidget extends WidgetType {
  constructor({ image, meta, url, block, from, to, docPath, onImageClick }) {
    super();
    this.image = image;
    this.meta = meta || null;
    this.url = url || '';
    this.block = block === true;
    this.from = from;
    this.to = to;
    this.docPath = docPath || '';
    this.onImageClick = onImageClick;
  }
  eq(other) {
    return (
      other instanceof InkImageWidget &&
      other.url === this.url &&
      other.block === this.block &&
      JSON.stringify(other.meta || null) === JSON.stringify(this.meta || null) &&
      other.image.alt === this.image.alt &&
      other.image.title === this.image.title &&
      other.from === this.from &&
      other.to === this.to
    );
  }
  toDOM() {
    const node = document.createElement(this.block ? 'figure' : 'span');
    node.className = this.block ? 'cm-image-block' : 'cm-image-inline-wrap';
    if (this.block) {
      node.style.textAlign = this.meta?.align || 'center';
    }
    if (!this.url) {
      const missing = document.createElement('span');
      missing.className = 'cm-image-missing';
      missing.textContent = tr(`图片不可用：${this.image.alt || this.image.src}`);
      node.appendChild(missing);
      return node;
    }
    const img = document.createElement('img');
    img.src = this.url;
    img.alt = this.image.alt || '';
    if (this.image.title) img.title = this.image.title;
    img.loading = 'lazy';
    if (this.block) {
      const width = this.meta?.width ?? 60;
      img.style.width = `${Math.min(100, Math.max(10, Number(width)))}%`;
    } else {
      img.className = 'cm-image-inline';
    }
    img.addEventListener('error', () => {
      img.replaceWith(
        Object.assign(document.createElement('span'), {
          className: 'cm-image-missing',
          textContent: tr(`图片不可用：${this.image.alt || this.image.src}`),
        })
      );
    });
    img.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    img.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.onImageClick?.({
        src: this.image.src,
        alt: this.image.alt || '',
        title: this.image.title || '',
        meta: this.meta,
        from: this.from,
        to: this.to,
        docPath: this.docPath,
      });
    });
    node.appendChild(img);
    if (this.block && this.image.alt) {
      const caption = document.createElement('figcaption');
      caption.textContent = this.image.alt;
      node.appendChild(caption);
    }
    return node;
  }
  ignoreEvent() {
    return true;
  }
}

function imageDecorationsField({ resolveImage, onImageClick, docPathRef }) {
  const build = (state) => {
    const api = window.InkImageRefs;
    if (!api) return Decoration.none;
    const text = state.doc.toString();
    if (!text.includes('![')) return Decoration.none;
    const images = api.findImages(text);
    if (!images.length) return Decoration.none;
    const marks = [];
    for (const image of images) {
      const line = state.doc.lineAt(image.from);
      const block = line.text.trim() === image.raw.trim();
      let meta = null;
      let to = image.to;
      if (block) {
        const nextStart = line.to + 1;
        if (nextStart <= text.length) {
          const nextLine = state.doc.lineAt(nextStart);
          meta = api.parseImageMeta(nextLine.text);
          if (meta) to = nextLine.to;
        }
      }
      let url = '';
      try {
        url = resolveImage ? resolveImage(image.src, docPathRef.value) : '';
      } catch (_) {
        url = '';
      }
      marks.push(
        Decoration.replace({
          widget: new InkImageWidget({
            image,
            meta,
            url,
            block,
            from: block ? line.from : image.from,
            to,
            docPath: docPathRef.value,
            onImageClick,
          }),
          block,
        }).range(block ? line.from : image.from, block ? line.to : image.to)
      );
    }
    return marks.length ? Decoration.set(marks, true) : Decoration.none;
  };
  return StateField.define({
    create: (state) => build(state),
    update(value, tr) {
      if (
        tr.docChanged ||
        tr.effects.some((effect) => effect.is(refreshImagesEffect) || effect.is(refreshEffect))
      ) {
        return build(tr.state);
      }
      return value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}

﻿

function annotationApi() {
  return typeof window !== 'undefined' && window.InkAnnotations ? window.InkAnnotations : null;
}

class AnnotationMarkerWidget extends WidgetType {
  constructor(snapshot, onOpen) {
    super();
    this.snapshot = snapshot;
    this.onOpen = onOpen;
  }
  eq(other) {
    if (!(other instanceof AnnotationMarkerWidget)) return false;
    const a = this.snapshot;
    const b = other.snapshot;
    return (
      a.id === b.id &&
      a.anchor === b.anchor &&
      a.index === b.index &&
      a.color === b.color &&
      a.active === b.active &&
      a.title === b.title
    );
  }
  toDOM() {
    const snap = this.snapshot;
    const node = document.createElement('span');
    node.className = `cm-anno-marker-widget cm-anno-${snap.anchor}-widget${snap.active ? ' active' : ''}`;
    node.textContent = snap.anchor === 'caret' ? '∧' : String(snap.index);
    node.style.setProperty('--anno-note-color', snap.color);
    node.dataset.annoId = snap.id;
    node.dataset.annoAnchor = snap.anchor;
    node.setAttribute('role', 'button');
    node.setAttribute('aria-label', tr('打开批注'));
    node.title = snap.title || tr('点击查看批注');
    node.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    const open = (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.onOpen?.(snap.id);
    };
    node.addEventListener('click', open);
    node.addEventListener('contextmenu', open);
    return node;
  }
  ignoreEvent() {
    return true;
  }
}

function resolveMarkerColor(annotationRef, data) {
  if (typeof annotationRef.resolveColor === 'function') {
    try {
      const value = annotationRef.resolveColor(data);
      if (value) return value;
    } catch (_) {
      
    }
  }
  if (data && data.style && data.style.color) return data.style.color;
  return '#c8402f';
}

function buildAnnotationFieldState(state, annotationRef, onOpenAnnotation) {
  const empty = { decorations: Decoration.none, atomic: Decoration.none, entries: [] };
  const api = annotationApi();
  if (!api) return empty;
  const text = state.doc.toString();
  if (!text || text.indexOf('ink:anno') < 0) return empty;
  const entries = api.parseAnnotations(text);
  if (!entries.length) return empty;
  const ranges = [];
  const atomicRanges = [];
  const activeId = annotationRef.mode ? annotationRef.activeId : null;
  const markerSpans = entries
    .map((entry) => ({ from: entry.markerFrom, to: entry.markerTo }))
    .sort((a, b) => a.from - b.from);
  for (const entry of entries) {
    const data = entry.data || {};
    const color = resolveMarkerColor(annotationRef, data);
    const active = activeId === entry.id;
    atomicRanges.push(Decoration.mark({}).range(entry.markerFrom, entry.markerTo));
    if (annotationRef.mode) {
      const excerpt = String(data.text || '').replace(/\s+/g, ' ').trim().slice(0, 48);
      const snapshot = {
        id: entry.id,
        anchor: entry.anchor,
        index: entry.markerIndex,
        color,
        active,
        title: `${tr('点击查看批注')}${excerpt ? ` · ${excerpt}` : ''}`,
      };
      ranges.push(
        Decoration.replace({
          widget: new AnnotationMarkerWidget(snapshot, onOpenAnnotation),
        }).range(entry.markerFrom, entry.markerTo)
      );
      if (entry.anchor === 'line') {
        ranges.push(
          Decoration.line({
            class: `cm-anno-line-anchor${active ? ' cm-anno-active' : ''}`,
            attributes: { style: `--anno-note-color:${color}` },
          }).range(entry.lineFrom)
        );
      } else if (entry.anchor === 'range' && entry.anchorTo > entry.anchorFrom) {
        
        const innerMarkers = markerSpans.filter((m) => m.from >= entry.anchorFrom && m.to <= entry.anchorTo);
        let cursor = entry.anchorFrom;
        const segments = [];
        for (const m of innerMarkers) {
          if (m.from > cursor) segments.push([cursor, m.from]);
          cursor = Math.max(cursor, m.to);
        }
        if (cursor < entry.anchorTo) segments.push([cursor, entry.anchorTo]);
        for (const [from, to] of segments) {
          if (to <= from) continue;
          ranges.push(
            Decoration.mark({
              class: `cm-anno-range${active ? ' cm-anno-active' : ''}`,
              attributes: { style: `--anno-note-color:${color}` },
            }).range(from, to)
          );
        }
      }
    } else {
      
      ranges.push(Decoration.replace({}).range(entry.markerFrom, entry.markerTo));
    }
  }
  return {
    decorations: ranges.length ? Decoration.set(ranges, true) : Decoration.none,
    atomic: atomicRanges.length ? Decoration.set(atomicRanges, true) : Decoration.none,
    entries,
  };
}

function annotationStateField(annotationRef, onOpenAnnotation) {
  const field = StateField.define({
    create(state) {
      return buildAnnotationFieldState(state, annotationRef, onOpenAnnotation);
    },
    update(value, transaction) {
      if (
        transaction.docChanged ||
        transaction.effects.some(
          (effect) => effect.is(refreshAnnotationsEffect) || effect.is(setAnnotationModeEffect)
        )
      ) {
        return buildAnnotationFieldState(transaction.state, annotationRef, onOpenAnnotation);
      }
      return value;
    },
    provide: (f) => [
      EditorView.decorations.from(f, (value) => value.decorations),
      EditorView.atomicRanges.of((view) => view.state.field(f, false)?.atomic || Decoration.none),
    ],
  });
  return { field, extensions: [field] };
}

function annotationTransactionFilter(field) {
  return EditorState.transactionFilter.of((transaction) => {
    if (transaction.docChanged || !transaction.selection) return transaction;
    if (transaction.selection.ranges.length !== 1) return transaction;
    const entries = transaction.startState.field(field, false)?.entries || [];
    if (!entries.length) return transaction;
    const snap = (pos) => {
      for (const entry of entries) {
        if (pos > entry.markerFrom && pos < entry.markerTo) return entry.markerFrom;
      }
      return pos;
    };
    const range = transaction.selection.main;
    const anchor = snap(range.anchor);
    const head = snap(range.head);
    if (anchor === range.anchor && head === range.head) return transaction;
    return [transaction, { selection: EditorSelection.single(anchor, head) }];
  });
}


function annotationEditFilter(field) {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged) return tr;
    const api = annotationApi();
    if (!api) return tr;
    const oldDoc = tr.startState.doc;
    const oldText = oldDoc.toString();
    if (oldText.indexOf('ink:anno') < 0) return tr;
    const entries = tr.startState.field(field, false)?.entries || [];
    if (!entries.length) return tr;
    const rawChanges = [];
    tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
      rawChanges.push({ from: fromA, to: toA, insert: inserted.toString() });
    });
    if (!rawChanges.length) return tr;
    const shiftRecords = [];
    const adjustedList = rawChanges.map((change) => {
      if (change.from === change.to && change.insert.length > 0) {
        let cur = change.from;
        let guard = 0;
        let moved = false;
        while (guard < 64) {
          guard += 1;
          const marker = entries.find((entry) => entry.markerFrom === cur);
          if (!marker) break;
          cur = marker.markerTo;
          moved = true;
        }
        if (moved && cur !== change.from) {
          shiftRecords.push({ source: change.from, target: cur });
          return { ...change, from: cur, to: cur };
        }
      }
      return change;
    });
    const shifted = shiftRecords.length > 0;
    const lineSep = tr.startState.facet(EditorState.lineSeparator);
    const adjustedChanges = shifted ? ChangeSet.of(adjustedList, oldDoc.length, lineSep) : tr.changes;
    const afterDoc = adjustedChanges.apply(oldDoc);
    const touchesMarker = (entry) =>
      adjustedList.some((change) => change.from < entry.markerTo && change.to > entry.markerFrom);
    const markerChanges = [];
    for (const entry of entries) {
      if (entry.anchor !== 'range' || !entry.data) continue;
      if (touchesMarker(entry)) continue;
      const oldMarkerText = oldText.slice(entry.markerFrom, entry.markerTo);
      const newMarkerFrom = adjustedChanges.mapPos(entry.markerFrom, 1);
      const newMarkerTo = adjustedChanges.mapPos(entry.markerTo, -1);
      if (newMarkerTo <= newMarkerFrom) continue;
      if (afterDoc.sliceString(newMarkerFrom, newMarkerTo) !== oldMarkerText) continue;
      const oldAnchorFrom = entry.anchorFrom;
      const insertAtStart = adjustedList.some(
        (change) => change.from === oldAnchorFrom && change.to === oldAnchorFrom && change.insert.length > 0
      );
      let newAnchorFrom = adjustedChanges.mapPos(oldAnchorFrom, insertAtStart ? 1 : -1);
      if (newAnchorFrom > newMarkerFrom) newAnchorFrom = newMarkerFrom;
      if (newAnchorFrom < 0) newAnchorFrom = 0;
      let quote = api.stripAnnotations(afterDoc.sliceString(newAnchorFrom, newMarkerFrom));
      if (quote === entry.data.quote) continue;
      markerChanges.push({
        from: newMarkerFrom,
        to: newMarkerTo,
        insert: api.serializeMarker({ ...entry.data, quote }),
      });
    }
    if (!shifted && !markerChanges.length) return tr;
    let firstSpec = tr;
    if (shifted) {
      const spec = {
        changes: adjustedChanges,
        effects: tr.effects,
        annotations: tr.annotations,
        scrollIntoView: tr.scrollIntoView,
      };
      if (!tr.selection) {
        let mapped = tr.startState.selection.map(adjustedChanges);
        const ranges = mapped.ranges.map((range) => {
          if (!range.empty) return range;
          for (const rec of shiftRecords) {
            if (range.head === rec.source) {
              return EditorSelection.cursor(adjustedChanges.mapPos(rec.target, 1));
            }
          }
          return range;
        });
        mapped = EditorSelection.create(ranges, mapped.mainIndex);
        spec.selection = mapped;
      }
      firstSpec = spec;
    }
    if (!markerChanges.length) return firstSpec;
    markerChanges.sort((a, b) => a.from - b.from);
    return [firstSpec, { changes: markerChanges, sequential: true }];
  });
}

function annotationKeymap(field) {
  const entriesOf = (state) => state.field(field, false)?.entries || [];
  const codePointStart = (doc, pos) => {
    
    if (pos >= 2) {
      const prev = doc.sliceString(pos - 1, pos);
      const before = doc.sliceString(pos - 2, pos - 1);
      if (/[\uDC00-\uDFFF]/.test(prev) && /[\uD800-\uDBFF]/.test(before)) return pos - 2;
    }
    return pos - 1;
  };
  const codePointEnd = (doc, pos) => {
    if (pos + 1 < doc.length) {
      const ch = doc.sliceString(pos, pos + 1);
      const next = doc.sliceString(pos + 1, pos + 2);
      if (/[\uD800-\uDBFF]/.test(ch) && /[\uDC00-\uDFFF]/.test(next)) return pos + 2;
    }
    return pos + 1;
  };
  return [
    {
      key: 'Backspace',
      run(v) {
        const sel = v.state.selection.main;
        if (!sel.empty) return false;
        const entries = entriesOf(v.state);
        if (!entries.length) return false;
        
        let pos = sel.head;
        let guard = 0;
        let skipped = false;
        while (guard < 64) {
          guard += 1;
          const marker = entries.find((entry) => entry.markerTo === pos);
          if (!marker) break;
          pos = marker.markerFrom;
          skipped = true;
        }
        if (!skipped) return false;
        if (pos <= 0) return true;
        const doc = v.state.doc;
        const from = Math.max(0, codePointStart(doc, pos));
        v.dispatch({
          changes: { from, to: pos, insert: '' },
          selection: { anchor: from },
          scrollIntoView: true,
        });
        return true;
      },
    },
    {
      key: 'Delete',
      run(v) {
        const sel = v.state.selection.main;
        if (!sel.empty) return false;
        const entries = entriesOf(v.state);
        if (!entries.length) return false;
        
        let pos = sel.head;
        let guard = 0;
        let skipped = false;
        while (guard < 64) {
          guard += 1;
          const marker = entries.find((entry) => entry.markerFrom === pos);
          if (!marker) break;
          pos = marker.markerTo;
          skipped = true;
        }
        if (!skipped) return false;
        const doc = v.state.doc;
        if (pos >= doc.length) return true;
        const to = Math.min(doc.length, codePointEnd(doc, pos));
        v.dispatch({
          changes: { from: pos, to, insert: '' },
          selection: { anchor: sel.head },
          scrollIntoView: true,
        });
        return true;
      },
    },
  ];
}

export function createInkEditor({
  parent,
  content = '',
  rules = [],
  onChange,
  onCursor,
  onContextMenu,
  onOpenLink,
  onOpenAnnotation,
  resolveAnnotationColor,
  resolveImage,
  onImageClick,
  onDropFiles,
  onPasteFiles,
  onFormatState,
  docPath = '',
}) {
  const ruleRef = { rules };
  const symbolsRef = { hidden: true, source: false };
  const annotationRef = {
    mode: false,
    activeId: null,
    resolveColor: typeof resolveAnnotationColor === 'function' ? resolveAnnotationColor : null,
  };
  const docPathRef = { value: String(docPath || '') };
  const editableCompartment = new Compartment();
  const phrasesCompartment = new Compartment();
  const placeholderCompartment = new Compartment();
  let readOnly = false;
  let suppress = false;
  let typewriter = false;
  let scheduled = false;
  let flashTimer = null;
  let view;

  const applyReadOnlyState = () => {
    if (!view) return;
    view.dispatch({
      effects: editableCompartment.reconfigure([
        EditorView.editable.of(!readOnly),
        EditorState.readOnly.of(readOnly),
      ]),
    });
  };

  const annotation = annotationStateField(annotationRef, onOpenAnnotation);
  const richHiding = createRichHiding(symbolsRef);
  const formatCommands = createFormatCommands({ getView: () => view });
  const flashField = StateField.define({
    create: () => Decoration.none,
    update(value, transaction) {
      for (const effect of transaction.effects) {
        if (!effect.is(flashAnnotationEffect)) continue;
        const payload = effect.value;
        if (!payload) return Decoration.none;
        const length = transaction.state.doc.length;
        const from = Math.max(0, Math.min(length, Number(payload.from) || 0));
        const to = Math.max(from, Math.min(length, Number(payload.to) || 0));
        return to > from
          ? Decoration.set([Decoration.mark({ class: 'cm-anno-flash' }).range(from, to)])
          : Decoration.none;
      }
      if (transaction.docChanged) return Decoration.none;
      return value;
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  const extensions = [
    baseTheme,
    inkHighlightExtension(ruleRef),
    noteLinkExtension(onOpenLink),
    imageDecorationsField({ resolveImage, onImageClick, docPathRef }),
    ...annotation.extensions,
    flashField,
    annotationTransactionFilter(annotation.field),
    annotationEditFilter(annotation.field),
    markdown(),
    richHiding.plugin,
    richHiding.atomic,
    syntaxHighlighting(markdownHighlight),
    history(),
    drawSelection(),
    dropCursor(),
    highlightActiveLine(),
    closeBrackets(),
    highlightSelectionMatches(),
    search({ top: true }),
    EditorView.lineWrapping,
    editableCompartment.of([
      EditorView.editable.of(true),
      EditorState.readOnly.of(false),
    ]),
    EditorView.contentAttributes.of({
      spellcheck: 'false',
      autocorrect: 'off',
      autocapitalize: 'off',
      'data-gramm': 'false',
    }),
    EditorView.domEventHandlers({
      contextmenu(event, v) {
        if (!onContextMenu) return false;
        event.preventDefault();
        const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
        const sel = v.state.selection.main;
        const from = sel.empty ? pos : sel.from;
        const to = sel.empty ? pos : sel.to;
        const api = annotationApi();
        const rawText = from !== to ? v.state.sliceDoc(from, to) : '';
        const text = api ? api.stripAnnotations(rawText) : rawText;
        const line = v.state.doc.lineAt(from).number;
        onContextMenu({
          text,
          line,
          from,
          to,
          pos: pos === null ? from : pos,
          x: event.clientX,
          y: event.clientY,
        });
        return true;
      },
      click(event, v) {
        if (event.button !== 0) return false;
        const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        
        if (annotationRef.mode && onOpenAnnotation) {
          const entries = v.state.field(annotation.field, false)?.entries || [];
          const rangeHit = entries.find((entry) => entry.anchor === 'range' && pos >= entry.anchorFrom && pos < entry.anchorTo);
          const lineNo = v.state.doc.lineAt(pos).number;
          const lineHit = rangeHit ? null : entries.find((entry) => entry.anchor === 'line' && entry.line === lineNo);
          const hit = rangeHit || lineHit;
          if (hit) {
            event.preventDefault();
            onOpenAnnotation(hit.id);
            return true;
          }
        }
        if (!onOpenLink) return false;
        const href = findNoteLinkAt(v, pos);
        if (!href) return false;
        event.preventDefault();
        onOpenLink(href);
        return true;
      },
      copy(event, v) {
        const api = annotationApi();
        if (!api) return false;
        const sel = v.state.selection.main;
        if (sel.empty) return false;
        const raw = v.state.sliceDoc(sel.from, sel.to);
        if (raw.indexOf('ink:anno') < 0) return false;
        
        const plain = api.stripAnnotations(raw);
        event.preventDefault();
        event.clipboardData?.setData('text/plain', plain);
        return true;
      },
      cut(event, v) {
        const api = annotationApi();
        if (!api) return false;
        const sel = v.state.selection.main;
        if (sel.empty) return false;
        const raw = v.state.sliceDoc(sel.from, sel.to);
        if (raw.indexOf('ink:anno') < 0) return false;
        
        const plain = api.stripAnnotations(raw);
        event.preventDefault();
        event.clipboardData?.setData('text/plain', plain);
        v.dispatch({
          changes: { from: sel.from, to: sel.to, insert: '' },
          selection: { anchor: sel.from },
          userEvent: 'delete.cut',
          scrollIntoView: true,
        });
        return true;
      },
      drop(event, v) {
        const files = Array.from(event.dataTransfer?.files || []);
        if (!files.length || !onDropFiles) return false;
        const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        event.preventDefault();
        onDropFiles(files, pos, pos);
        return true;
      },
      paste(event, v) {
        const files = Array.from(event.clipboardData?.files || []);
        if (files.length && onPasteFiles) {
          const sel = v.state.selection.main;
          event.preventDefault();
          onPasteFiles(files, sel.from, sel.to);
          return true;
        }
        const api = annotationApi();
        const rawPaste = event.clipboardData?.getData('text/plain') || '';
        if (api && rawPaste.indexOf('ink:anno') >= 0) {
          
          const plain = api.stripAnnotations(rawPaste);
          const sel = v.state.selection.main;
          event.preventDefault();
          v.dispatch({
            changes: { from: sel.from, to: sel.to, insert: plain },
            selection: { anchor: sel.from + plain.length },
            userEvent: 'input.paste',
            scrollIntoView: true,
          });
          return true;
        }
        return false;
      },
    }),
    keymap.of([
      ...annotationKeymap(annotation.field),
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      indentWithTab,
      {
        key: 'Mod-b',
        run: () => {
          formatCommands.toggleInline('strong');
          return true;
        },
      },
      {
        key: 'Mod-i',
        run: () => {
          formatCommands.toggleInline('em');
          return true;
        },
      },
      {
        key: 'Mod-u',
        run: () => {
          formatCommands.setSpanStyle('text-decoration', 'underline');
          return true;
        },
      },
      {
        key: 'Mod-Shift-x',
        run: () => {
          formatCommands.toggleInline('strike');
          return true;
        },
      },
      {
        key: 'Mod-e',
        run: () => {
          formatCommands.toggleInline('code');
          return true;
        },
      },
    ]),
    phrasesCompartment.of(EditorState.phrases.of(phraseBook())),
    placeholderCompartment.of(placeholder(tr(IMAGE_PLACEHOLDER_TEXT))),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !suppress) {
        if (onChange) onChange(update.state.doc.toString());
        if (typewriter) centerCursor(update.view);
      }
      if (update.selectionSet || update.docChanged) {
        if (onCursor) {
          const sel = update.state.selection.main;
          const line = update.state.doc.lineAt(sel.head);
          let coords = null;
          try {
            const c = update.view.coordsAtPos(sel.head);
            if (c) coords = { left: c.left, top: c.top, bottom: c.bottom, right: c.right };
          } catch (_) {
            coords = null;
          }
          const apiForText = annotationApi();
          const rawSelText = sel.from !== sel.to ? update.state.sliceDoc(sel.from, sel.to) : '';
          onCursor({
            line: line.number,
            column: visibleColumn(update.state, line, sel.head),
            selectionLength: sel.to - sel.from,
            from: sel.from,
            to: sel.to,
            text: apiForText ? apiForText.stripAnnotations(rawSelText) : rawSelText,
            coords,
          });
        }
      }
      if (onFormatState && (update.selectionSet || update.docChanged)) {
        try {
          onFormatState(formatCommands.getState());
        } catch (_) {
          
        }
      }
    }),
  ];

  view = new EditorView({
    state: EditorState.create({ doc: content, extensions }),
    parent,
  });

  function refreshLocale() {
    if (!view) return;
    view.dispatch({
      effects: [
        phrasesCompartment.reconfigure(EditorState.phrases.of(phraseBook())),
        placeholderCompartment.reconfigure(placeholder(tr(IMAGE_PLACEHOLDER_TEXT))),
        refreshImagesEffect.of(true),
        refreshAnnotationsEffect.of(true),
      ],
    });
  }
  if (typeof window !== 'undefined') {
    window.InkEditorI18n = { refreshLocale: () => refreshLocale() };
  }

  function visibleColumn(state, line, pos) {
    const api = annotationApi();
    const raw = state.sliceDoc(line.from, Math.max(line.from, Math.min(line.to, pos)));
    const clean = api ? api.stripAnnotations(raw) : raw;
    return clean.length + 1;
  }

  function wrap(v, prefix, suffix) {
    const changes = v.state.changeByRange((range) => {
      if (range.empty) {
        return {
          changes: { from: range.from, insert: prefix + suffix },
          range: EditorSelection.cursor(range.from + prefix.length),
        };
      }
      return {
        changes: { from: range.from, to: range.to, insert: prefix + v.state.sliceDoc(range.from, range.to) + suffix },
        range: EditorSelection.range(range.from + prefix.length, range.to + prefix.length),
      };
    });
    v.dispatch(changes);
    v.focus();
  }

  function centerCursor(v) {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      try {
        const head = v.state.selection.main.head;
        const coords = v.coordsAtPos(head);
        if (!coords) return;
        const scroller = v.scrollDOM;
        const rect = scroller.getBoundingClientRect();
        const target = rect.top + rect.height * 0.42;
        const delta = coords.top - target;
        if (Math.abs(delta) > 8) scroller.scrollTop += delta;
      } catch (_) {
        
      }
    });
  }

  return {
    get view() {
      return view;
    },
    getContent: () => view.state.doc.toString(),
    setDoc(next) {
      suppress = true;
      const state = EditorState.create({
        doc: String(next ?? ''),
        extensions,
      });
      view.setState(state);
      suppress = false;
      refreshLocale();
      applyReadOnlyState();
      view.scrollDOM.scrollTop = 0;
      if (onCursor) {
        const sel = view.state.selection.main;
        const line = view.state.doc.lineAt(sel.head);
        onCursor({ line: line.number, column: sel.head - line.from + 1, selectionLength: 0 });
      }
    },
    setDocContext(next = {}) {
      if (next.docPath !== undefined) docPathRef.value = String(next.docPath || '');
      if (next.docId !== undefined) docPathRef.docId = next.docId;
      view.dispatch({ effects: refreshImagesEffect.of(true) });
    },
    refreshImages() {
      view.dispatch({ effects: refreshImagesEffect.of(true) });
    },
    refreshAnnotations() {
      if (!view) return;
      view.dispatch({ effects: refreshAnnotationsEffect.of(true) });
    },
    isAnnotationMode() {
      return annotationRef.mode === true;
    },
    setAnnotationMode(value) {
      const next = value === true;
      if (next === annotationRef.mode) return annotationRef.mode;
      annotationRef.mode = next;
      if (!next) annotationRef.activeId = null;
      view.dispatch({ effects: [setAnnotationModeEffect.of(next)] });
      view.dom.classList.toggle('anno-mode-on', next);
      return next;
    },
    setMarkdownSymbols(hidden) {
      symbolsRef.hidden = hidden === true;
      view.dispatch({ effects: richRefreshEffect.of(true) });
      return symbolsRef.hidden;
    },
    setSourceMode(value) {
      symbolsRef.source = value === true;
      view.dispatch({ effects: richRefreshEffect.of(true) });
      return symbolsRef.source;
    },
    toggleInline(kind) {
      formatCommands.toggleInline(kind);
    },
    setSpanStyle(prop, value) {
      formatCommands.setSpanStyle(prop, value);
    },
    clearFormat() {
      formatCommands.clearFormat();
    },
    setAlign(value) {
      formatCommands.setAlign(value);
    },
    getFormatState() {
      return formatCommands.getState();
    },
    setActiveAnnotation(id) {
      const next = id ? String(id) : null;
      if (annotationRef.activeId === next) return;
      annotationRef.activeId = next;
      view.dispatch({ effects: refreshAnnotationsEffect.of(true) });
    },
    getActiveAnnotation() {
      return annotationRef.activeId;
    },
    getAnnotations() {
      return view.state.field(annotation.field, false)?.entries || [];
    },
    getAnnotation(id) {
      return this.getAnnotations().find((entry) => entry.id === id) || null;
    },
    getAnnotationCoords(id) {
      const entry = this.getAnnotation(id);
      if (!entry) return null;
      try {
        const c = view.coordsAtPos(entry.markerFrom);
        if (!c) return null;
        return { left: c.left, top: c.top, bottom: c.bottom, right: c.right };
      } catch (_) {
        return null;
      }
    },
    getAnnotationAtPosition(pos) {
      const entries = this.getAnnotations();
      const target = Math.max(0, Math.min(view.state.doc.length, Number(pos) || 0));
      return entries.find((entry) => target >= entry.markerFrom && target <= entry.markerTo) || null;
    },
    getLineInfo(lineNumber) {
      const n = Math.max(1, Math.min(view.state.doc.lines, Number(lineNumber) || 1));
      const line = view.state.doc.line(n);
      return { number: n, from: line.from, to: line.to, text: line.text };
    },
    jumpToRange(from, to = from) {
      const length = view.state.doc.length;
      let start = Math.max(0, Math.min(length, Number(from) || 0));
      let end = Math.max(0, Math.min(length, Number(to) || 0));
      if (end < start) [start, end] = [end, start];
      view.dispatch({
        selection: { anchor: start, head: end },
        effects: [
          EditorView.scrollIntoView(start, { y: 'center' }),
          flashAnnotationEffect.of({ from: start, to: end }),
        ],
      });
      view.focus();
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => {
        flashTimer = null;
        if (!view) return;
        try {
          view.dispatch({ effects: flashAnnotationEffect.of(null) });
        } catch (_) {
          
        }
      }, 1600);
    },
    refreshLocale,
    setReadOnly(value) {
      readOnly = value === true;
      applyReadOnlyState();
    },
    isReadOnly() {
      return readOnly;
    },
    setRules(next) {
      ruleRef.rules = Array.isArray(next) ? next : [];
      view.dispatch({ effects: refreshEffect.of(true) });
    },
    setTypewriter(value) {
      typewriter = value === true;
    },
    focus() {
      if (readOnly) {
        
        try {
          const scroller = view.scrollDOM;
          if (scroller) {
            if (!scroller.hasAttribute('tabindex')) scroller.tabIndex = -1;
            scroller.focus({ preventScroll: true });
            return;
          }
        } catch (_) {
          
        }
      }
      view.focus();
    },
    getSelection() {
      const sel = view.state.selection.main;
      const line = view.state.doc.lineAt(sel.head);
      let coords = null;
      try {
        const c = view.coordsAtPos(sel.head);
        if (c) coords = { left: c.left, top: c.top, bottom: c.bottom, right: c.right };
      } catch (_) {
        coords = null;
      }
      const api = annotationApi();
      const raw = view.state.sliceDoc(sel.from, sel.to);
      return {
        text: api ? api.stripAnnotations(raw) : raw,
        from: sel.from,
        to: sel.to,
        line: line.number,
        column: visibleColumn(view.state, line, sel.head),
        coords,
      };
    },
    replaceRange(from, to, text) {
      view.dispatch({
        changes: { from, to, insert: String(text ?? '') },
        selection: { anchor: from + String(text ?? '').length },
      });
      view.focus();
    },
    
    applyChange({ from, to, text, selectFrom, selectTo, isolate = true, focus = true } = {}) {
      const value = String(text ?? '');
      const length = view.state.doc.length;
      const start = Math.max(0, Math.min(length, Number(from) || 0));
      const end = Math.max(start, Math.min(length, Number(to) || 0));
      const nextLength = length - (end - start) + value.length;
      const anchor = Math.max(
        0,
        Math.min(nextLength, Number.isFinite(Number(selectFrom)) ? Number(selectFrom) : start + value.length)
      );
      const head = Math.max(
        0,
        Math.min(nextLength, Number.isFinite(Number(selectTo)) ? Number(selectTo) : anchor)
      );
      view.dispatch({
        changes: { from: start, to: end, insert: value },
        selection: { anchor, head },
        annotations: isolate ? isolateHistory.of('full') : [],
      });
      if (focus) view.focus();
    },
    getDocLength() {
      return view.state.doc.length;
    },
    insertText(text) {
      const value = String(text ?? '');
      if (!value) return;
      view.dispatch(view.state.replaceSelection(value));
      view.focus();
    },
    pasteText(text) {
      const value = String(text ?? '');
      if (!value || readOnly) return false;
      const spec = view.state.replaceSelection(value);
      view.dispatch({ ...spec, userEvent: 'input.paste', scrollIntoView: true });
      view.focus();
      return true;
    },
    copySelection() {
      const range = view.state.selection.main;
      if (range.empty) return '';
      const api = annotationApi();
      const raw = view.state.sliceDoc(range.from, range.to);
      return api ? api.stripAnnotations(raw) : raw;
    },
    cutSelection() {
      if (readOnly) return '';
      const range = view.state.selection.main;
      if (range.empty) return '';
      const api = annotationApi();
      const raw = view.state.sliceDoc(range.from, range.to);
      const plain = api ? api.stripAnnotations(raw) : raw;
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: '' },
        selection: { anchor: range.from },
        userEvent: 'delete.cut',
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
      });
      view.focus();
      return plain;
    },
    selectAll() {
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
      view.focus();
      return true;
    },
    wrapSelection(prefix, suffix = prefix) {
      wrap(view, prefix, suffix);
    },
    toggleHeading(level = 2) {
      const prefix = `${'#'.repeat(level)} `;
      const sel = view.state.selection.main;
      const line = view.state.doc.lineAt(sel.head);
      const text = line.text;
      const existing = text.match(/^(#{1,6})\s+/);
      let change;
      if (existing) {
        if (existing[1].length === level) {
          change = { from: line.from, to: line.from + existing[0].length, insert: '' };
        } else {
          change = { from: line.from, to: line.from + existing[0].length, insert: prefix };
        }
      } else {
        change = { from: line.from, insert: prefix };
      }
      view.dispatch({ changes: change });
      view.focus();
    },
    insertBlock(text) {
      const sel = view.state.selection.main;
      const value = String(text ?? '');
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: value },
        selection: { anchor: sel.from + value.length },
      });
      view.focus();
    },
    setSelection(from, to = from, scroll = false) {
      const length = view.state.doc.length;
      const anchor = Math.max(0, Math.min(length, Number(from) || 0));
      const head = Math.max(0, Math.min(length, Number(to) || 0));
      view.dispatch({
        selection: { anchor, head },
        effects: scroll ? EditorView.scrollIntoView(head, { y: 'nearest' }) : [],
      });
    },
    jumpToLine(lineNumber, column = 0) {
      const n = Math.min(Math.max(1, Number(lineNumber) || 1), view.state.doc.lines);
      const line = view.state.doc.line(n);
      const pos = Math.min(line.to, line.from + Math.max(0, Number(column) || 0));
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
      view.focus();
    },
    openSearch() {
      openSearchPanel(view);
    },
    undo() {
      undo(view);
      view.focus();
    },
    redo() {
      redo(view);
      view.focus();
    },
    getScroll() {
      return view.scrollDOM.scrollTop;
    },
    setScroll(value) {
      view.scrollDOM.scrollTop = Number(value) || 0;
    },
    destroy() {
      clearTimeout(flashTimer);
      flashTimer = null;
      view.destroy();
    },
  };
}

window.createInkEditor = createInkEditor;
