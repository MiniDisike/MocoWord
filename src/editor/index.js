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
import { syntaxHighlighting, HighlightStyle, syntaxTree } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { createRichHiding, createQuoteHighlight, richRefreshEffect } from './format/decorations.js';
import { createFormatCommands } from './format/commands.js';
import { createStyleField } from './style-layer.js';
import * as styleLayerApi from '../../shared/style-layer.js';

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
    fontSize: '13.5px',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels .cm-textfield, .cm-search .cm-textfield': {
    backgroundColor: 'var(--bg-2)',
    color: 'var(--text)',
    border: '1px solid var(--border-soft)',
    borderRadius: '3px',
    fontSize: '13px',
  },
  '.cm-panels .cm-button, .cm-search .cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--panel-2)',
    color: 'var(--text-2)',
    border: '1px solid var(--border-soft)',
    borderRadius: '3px',
    fontSize: '13px',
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
  '.cm-mention': {
    color: 'inherit',
    padding: '0 1px',
  },
  '.cm-mention-active': {
    color: 'var(--accent-2)',
    background: 'color-mix(in srgb, var(--accent) 13%, transparent)',
    borderRadius: '4px',
    textDecoration: 'underline dotted',
    textUnderlineOffset: '3px',
    cursor: 'pointer',
  },
  '.cm-mention-active:hover': {
    background: 'color-mix(in srgb, var(--accent) 24%, transparent)',
  },
  '.cm-mention-menu': {
    position: 'fixed',
    zIndex: '45',
    minWidth: '240px',
    maxWidth: '330px',
    padding: '6px',
    border: '1px solid var(--border)',
    borderRadius: '10px',
    background: 'var(--panel)',
    color: 'var(--text)',
    boxShadow: 'var(--shadow), 0 2px 10px rgba(0, 0, 0, .22)',
    fontFamily: 'var(--ui-font)',
    fontSize: '12px',
  },
  '.cm-mention-head': {
    padding: '5px 8px 6px',
    color: 'var(--text-3)',
    fontSize: '9.5px',
    letterSpacing: '.1em',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  '.cm-mention-list': {
    display: 'flex',
    flexDirection: 'column',
    gap: '1px',
    maxHeight: '260px',
    overflowY: 'auto',
  },
  '.cm-mention-item': {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    width: '100%',
    padding: '6px 8px',
    border: '0',
    borderRadius: '6px',
    background: 'transparent',
    color: 'var(--text-2)',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  },
  '.cm-mention-item:hover, .cm-mention-item.active': {
    background: 'var(--accent-soft)',
    color: 'var(--text)',
  },
  '.cm-mention-kind': {
    flex: 'none',
    minWidth: '28px',
    padding: '1px 5px',
    border: '1px solid var(--border-soft)',
    borderRadius: '3px',
    color: 'var(--text-3)',
    fontSize: '9px',
    textAlign: 'center',
  },
  '.cm-mention-kind.kind-note': { color: 'var(--md-code)' },
  '.cm-mention-kind.kind-url': { color: 'var(--md-link)' },
  '.cm-mention-kind.kind-file': { color: 'var(--accent-2)' },
  '.cm-mention-title': {
    flex: '1',
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '.cm-mention-hint': {
    marginLeft: 'auto',
    color: 'var(--text-3)',
    fontSize: '9.5px',
    flex: 'none',
  },
  '.cm-mention-empty': {
    padding: '12px 8px',
    color: 'var(--text-3)',
    fontSize: '10.5px',
    textAlign: 'center',
  },
  '.cm-mention-foot': {
    padding: '7px 8px 3px',
    marginTop: '4px',
    borderTop: '1px solid var(--border-soft)',
    color: 'var(--text-3)',
    fontSize: '9.5px',
  },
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
    display: 'none',
    marginTop: '5px',
    color: 'var(--text-3)',
    fontFamily: 'var(--ui-font)',
    fontSize: '.78em',
    letterSpacing: '.02em',
  },
  '.cm-image-block.caption-open figcaption': { display: 'block' },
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
  '.cm-quoted': {
    color: 'var(--md-quote)',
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

// 多个插件/字段都需要整篇文本做标记检测；同一次文档状态只展开一次，
// 避免打开大文档时反复 toString() 产生多份 30 万字符以上的副本。
const docTextCache = new WeakMap();
function docTextOf(state) {
  const doc = state && state.doc;
  if (!doc) return '';
  let text = docTextCache.get(doc);
  if (text === undefined) {
    text = doc.toString();
    docTextCache.set(doc, text);
  }
  return text;
}

function mergeSortedRanges(ranges) {
  if (!ranges.length) return ranges;
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  return merged;
}

function codeRanges(text) {
  const ranges = [];
  const fenced = /(```|~~~)[\s\S]*?\1/g;
  let m;
  while ((m = fenced.exec(text))) ranges.push([m.index, m.index + m[0].length]);
  const inline = /`[^`\n]+`/g;
  while ((m = inline.exec(text))) ranges.push([m.index, m.index + m[0].length]);
  return mergeSortedRanges(ranges);
}

function machineRanges(text) {
  const patterns = [
    /<!--[^\n]*?-->/g,
    /@\[[^\]\r\n]+\]\(ink:(?:ref|doc)\/[^)\r\n]*\)/g,
    /!\[[^\]\n]*\]\([^)\n]*\)/g,
    /\[[^\]\n]+\]\([^)\n]+?\.md(?:[?#][^)\n]*)?\)/g,
    /<\/?[A-Za-z][^>\n]*>/g,
  ];
  const ranges = [];
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      if (!m[0]) {
        re.lastIndex += 1;
        continue;
      }
      ranges.push([m.index, m.index + m[0].length]);
    }
  }
  return mergeSortedRanges(ranges);
}

function maskRanges(text, ranges) {
  if (!ranges.length) return text;
  let out = '';
  let cursor = 0;
  for (const [from, to] of ranges) {
    if (to <= cursor) continue;
    if (from > cursor) out += text.slice(cursor, from);
    const start = Math.max(from, cursor);
    out += text.slice(start, to).replace(/[^\n]/g, ' ');
    cursor = to;
  }
  return out + text.slice(cursor);
}

function overlapsRanges(ranges, from, to) {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = ranges[mid][0];
    const end = ranges[mid][1];
    if (from >= end) lo = mid + 1;
    else if (to <= start) hi = mid - 1;
    else return true;
  }
  return false;
}

// 同一文档状态的代码/机器语法区间只分析一次；滚动、重绘和规则弹窗调整时复用。
const docScanCache = new WeakMap();
function scanAnalysisOf(state) {
  const doc = state && state.doc;
  if (!doc) return { text: '', code: [], machine: [], maskedText: null };
  let cached = docScanCache.get(doc);
  if (!cached) {
    const text = docTextOf(state);
    cached = {
      text,
      code: codeRanges(text),
      machine: machineRanges(text),
      maskedText: null,
    };
    docScanCache.set(doc, cached);
  }
  return cached;
}

function overlaps(a, b) {
  return a.from < b.to && a.to > b.from;
}

// 只为当前可见范围生成高亮装饰：大文档首次打开/滚动时不必对全文逐条扫描规则，
// 规则前后配对、代码跳过、正则优先与具体的可见文本表现保持不变。
function buildInkDecorations(view, rules) {
  const analysis = scanAnalysisOf(view.state);
  const { text, code, machine } = analysis;
  if (!text || !rules?.length) return Decoration.none;
  const activeRules = rules.filter((rule) => rule && rule.enabled !== false && styleFor(rule));
  if (!activeRules.length) return Decoration.none;
  const hasRegex = activeRules.some((rule) => rule.mode === 'regex');
  let maskedText = null;
  if (hasRegex && machine.length) {
    if (analysis.maskedText === null) analysis.maskedText = maskRanges(text, machine);
    maskedText = analysis.maskedText;
  }
  let visible = view.visibleRanges && view.visibleRanges.length
    ? view.visibleRanges
    : [{ from: 0, to: text.length }];
  // 窗口尚未显示/编辑器还没完成首次布局时 visibleRanges 可能是空的，此时回退为全文，
  // 保证隐藏窗口里的测试与启动阶段也能拿到规则高亮。
  if (!visible.some((range) => range.to > range.from)) visible = [{ from: 0, to: text.length }];
  let scanFrom = text.length;
  let scanTo = 0;
  for (const range of visible) {
    if (range.from < scanFrom) scanFrom = range.from;
    if (range.to > scanTo) scanTo = range.to;
  }
  let ranges = [{ from: scanFrom, to: scanTo }];
  if (scanFrom > 0 || scanTo < text.length) {
    // 规则最大跨度为 2000 字符；前后各扩一圈并对齐到整行，避免跨越视口边界的引号配对错位。
    const from = view.state.doc.lineAt(Math.max(0, scanFrom - 2000)).from;
    const to = view.state.doc.lineAt(Math.min(text.length, scanTo + 2000)).to;
    ranges = [{ from, to }];
  }
  const candidates = [];
  let count = 0;
  const isEscaped = (abs) => {
    if (abs <= 0) return false;
    if (machine.length && overlapsRanges(machine, abs - 1, abs)) return false;
    return text.charCodeAt(abs - 1) === 92;
  };
  const skipMachine = (from, to) => Boolean(machine.length && overlapsRanges(machine, from, to));

  for (const visible of ranges) {
    if (count >= 4000) break;
    const base = Math.max(0, visible.from);
    const endLimit = Math.min(text.length, visible.to);
    if (endLimit <= base) continue;
    const chunk = (hasRegex ? maskedText || text : text).slice(base, endLimit);

    for (const rule of activeRules) {
      if (count >= 4000) break;
      const style = styleFor(rule);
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
        while ((m = re.exec(chunk)) && guard < 2000) {
          guard += 1;
          if (!m[0]) {
            re.lastIndex += 1;
            continue;
          }
          let from = base + m.index;
          let to = base + m.index + m[0].length;
          if (group > 0 && m.indices && m.indices[group]) {
            from = base + m.indices[group][0];
            to = base + m.indices[group][1];
          } else if (group > 0 && m[group]) {
            const offset = m[0].indexOf(m[group]);
            if (offset >= 0) {
              from = base + m.index + offset;
              to = from + m[group].length;
            }
          }
          if (
            to > from &&
            to - from <= 2000 &&
            !overlapsRanges(code, from, to) &&
            !overlapsRanges(machine, from, to)
          ) {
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
        while (pos < chunk.length && count < 4000) {
          const found = chunk.indexOf(open, pos);
          if (found < 0) break;
          const abs = base + found;
          if (isEscaped(abs) || skipMachine(abs, abs + open.length)) {
            pos = found + open.length;
            continue;
          }
          if (previous === null) {
            previous = abs;
            pos = found + open.length;
          } else {
            const from = rule.target === 'whole' ? previous : previous + open.length;
            const to = rule.target === 'whole' ? abs + close.length : abs;
            if (to > from && to - from <= 2000 && !overlapsRanges(code, from, to)) {
              candidates.push({ from, to, priority: 1, style });
              count += 1;
            }
            previous = null;
            pos = found + close.length;
          }
        }
      } else {
        let pos = 0;
        while (pos < chunk.length && count < 4000) {
          const start = chunk.indexOf(open, pos);
          if (start < 0) break;
          const absStart = base + start;
          if (isEscaped(absStart) || skipMachine(absStart, absStart + open.length)) {
            pos = start + open.length;
            continue;
          }
          let end = -1;
          let search = start + open.length;
          while (search <= chunk.length) {
            const candidate = chunk.indexOf(close, search);
            if (candidate < 0) break;
            const absEnd = base + candidate;
            if (skipMachine(absEnd, absEnd + close.length)) {
              search = candidate + close.length;
              continue;
            }
            end = candidate;
            break;
          }
          if (end < 0) break;
          if (end - start > 2000) {
            pos = start + open.length;
            continue;
          }
          const from = rule.target === 'whole' ? absStart : absStart + open.length;
          const to = rule.target === 'whole' ? base + end + close.length : base + end;
          if (to > from && !overlapsRanges(code, from, to)) {
            candidates.push({ from, to, priority: 1, style });
            count += 1;
          }
          pos = end + close.length;
        }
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
        const text = docTextOf(view.state);
        if (!text.includes('](') || !text.includes('.md')) return Decoration.none;
        const marks = [];
        let m;
        re.lastIndex = 0;
        while ((m = re.exec(text))) {
          if (m.index > 0 && text[m.index - 1] === '@' && mentionKindOf(m[2])) continue;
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
    if (m.index > 0 && line.text[m.index - 1] === '@' && mentionKindOf(m[2])) continue;
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (pos >= from && pos <= to) return m[2];
  }
  return null;
}

const MENTION_LINK_RE = /@\[([^\]\n]+)\]\(([^)\n]+)\)/g;

function mentionKindOf(target) {
  const value = String(target || '');
  if (/^ink:doc\//i.test(value)) return 'note';
  if (/^https?:\/\//i.test(value)) return 'url';
  if (/^file:\/\//i.test(value)) return 'file';
  return '';
}

function positionInCode(state, pos) {
  try {
    let node = syntaxTree(state).resolveInner(pos, 1);
    for (let depth = 0; node && depth < 12; depth += 1, node = node.parent) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode') return true;
    }
  } catch (_) {
    return false;
  }
  return false;
}

class MentionWidget extends WidgetType {
  constructor(label, target, kind, active, onOpen) {
    super();
    this.label = label;
    this.target = target;
    this.kind = kind;
    this.active = active;
    this.onOpen = onOpen;
  }
  eq(other) {
    return (
      other instanceof MentionWidget &&
      other.label === this.label &&
      other.target === this.target &&
      other.kind === this.kind &&
      other.active === this.active
    );
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = `cm-mention${this.active ? ' cm-mention-active' : ''}`;
    span.textContent = `@${this.label}`;
    if (!this.active) return span;
    span.title = this.target;
    span.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    span.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.onOpen?.({ kind: this.kind, target: this.target, label: this.label });
    });
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

function mentionExtension(onOpen, sourceRef) {
  const plugin = ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.build(view);
      }
      build(view) {
        if (sourceRef && sourceRef.source === true) {
          this.decorations = Decoration.none;
          this.atomic = Decoration.none;
          return;
        }
        const text = docTextOf(view.state);
        if (!text.includes('@[')) {
          this.decorations = Decoration.none;
          this.atomic = Decoration.none;
          return;
        }
        const decorations = [];
        const atomic = [];
        MENTION_LINK_RE.lastIndex = 0;
        let m;
        while ((m = MENTION_LINK_RE.exec(text))) {
          const kind = mentionKindOf(m[2]);
          if (!kind) continue;
          if (positionInCode(view.state, m.index)) continue;
          const to = m.index + m[0].length;
          const active = /^[ \u00a0\u3000]$/.test(text.charAt(to));
          decorations.push(
            Decoration.replace({
              widget: new MentionWidget(m[1], m[2], kind, active, onOpen),
            }).range(m.index, to)
          );
          atomic.push(Decoration.mark({}).range(m.index, to));
        }
        this.decorations = decorations.length ? Decoration.set(decorations, true) : Decoration.none;
        this.atomic = atomic.length ? Decoration.set(atomic, true) : Decoration.none;
      }
      update(update) {
        if (
          update.docChanged ||
          update.transactions.some((tr) => tr.effects.some((effect) => effect.is(richRefreshEffect)))
        ) {
          this.build(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations }
  );
  return {
    extensions: [
      plugin,
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic || Decoration.none),
    ],
  };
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
      if (this.block) node.classList.toggle('caption-open');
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
    const text = docTextOf(state);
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
    node.textContent = String(snap.index);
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
  const text = docTextOf(state);
  if (!text || text.indexOf('ink:anno') < 0) return empty;
  const entries = api.parseAnnotations(text);
  if (!entries.length) return empty;
  const ranges = [];
  const atomicRanges = [];
  const defaultColor = String(api.DEFAULT_COLOR || '#c8402f').toLowerCase();
  const activeId = annotationRef.mode ? annotationRef.activeId : null;
  const markerSpans = entries
    .map((entry) => ({ from: entry.markerFrom, to: entry.markerTo }))
    .sort((a, b) => a.from - b.from);
  for (const entry of entries) {
    const data = entry.data || {};
    const color = resolveMarkerColor(annotationRef, data);
    const tinted = Boolean(color) && String(color).toLowerCase() !== defaultColor;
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
              class: `cm-anno-range${active ? ' cm-anno-active' : ''}${tinted ? ' cm-anno-custom-color' : ''}`,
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
  initialStyles = [],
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
  onStylesChange,
  onOpenMention,
  getMentionNotes,
  pickMentionUrl,
  pickMentionFile,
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

  const mentionRef = {
    open: false,
    from: 0,
    to: 0,
    query: '',
    activeIndex: 0,
    items: [],
    menu: null,
  };

  const makeEl = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const mentionNotes = () => {
    try {
      return typeof getMentionNotes === 'function' ? getMentionNotes() || [] : [];
    } catch (_) {
      return [];
    }
  };

  function mentionItems() {
    const query = mentionRef.query.trim().toLocaleLowerCase();
    const items = mentionNotes()
      .filter((note) => note && note.docId)
      .filter((note) => {
        if (!query) return true;
        return (
          String(note.title || '').toLocaleLowerCase().includes(query) ||
          String(note.path || '').toLocaleLowerCase().includes(query)
        );
      })
      .slice(0, 8)
      .map((note) => ({ type: 'note', docId: note.docId, title: note.title || '未命名便签' }));
    items.push({ type: 'url', title: '网址…', hint: '插入 http(s) 链接' });
    items.push({ type: 'file', title: '本地文件…', hint: '插入电脑上的文件' });
    return items;
  }

  function closeMentionMenu({ focus = false } = {}) {
    if (!mentionRef.open && !mentionRef.menu) return;
    mentionRef.open = false;
    mentionRef.from = 0;
    mentionRef.to = 0;
    mentionRef.query = '';
    mentionRef.activeIndex = 0;
    mentionRef.items = [];
    if (mentionRef.menu) {
      mentionRef.menu.remove();
      mentionRef.menu = null;
    }
    if (focus && view) view.focus();
  }

  document.addEventListener('mousedown', (event) => {
    if (!mentionRef.open) return;
    if (mentionRef.menu && mentionRef.menu.contains(event.target)) return;
    closeMentionMenu();
  }, true);

  function renderMentionMenu() {
    const menu = mentionRef.menu;
    if (!menu || !mentionRef.open) return;
    menu.textContent = '';
    menu.appendChild(
      makeEl('div', 'cm-mention-head', mentionRef.query ? `@ 提及 · ${mentionRef.query}` : '@ 提及')
    );
    const list = makeEl('div', 'cm-mention-list');
    if (!mentionRef.items.some((item) => item.type === 'note')) {
      list.appendChild(
        makeEl('div', 'cm-mention-empty', mentionRef.query ? '没有匹配的便签' : '工作区还没有便签')
      );
    }
    mentionRef.items.forEach((item, index) => {
      const row = makeEl('button', `cm-mention-item${index === mentionRef.activeIndex ? ' active' : ''}`);
      row.type = 'button';
      const kind = item.type === 'note' ? '便签' : item.type === 'url' ? '网址' : '文件';
      row.appendChild(makeEl('span', `cm-mention-kind kind-${item.type}`, kind));
      row.appendChild(makeEl('span', 'cm-mention-title', item.title));
      if (item.hint) row.appendChild(makeEl('span', 'cm-mention-hint', item.hint));
      row.addEventListener('mousedown', (event) => event.preventDefault());
      row.addEventListener('click', () => {
        chooseMentionItem(item).catch(() => {});
      });
      list.appendChild(row);
    });
    menu.appendChild(list);
    menu.appendChild(makeEl('div', 'cm-mention-foot', '↑↓ 选择 · Enter 确认 · Esc 取消'));
  }

  function positionMentionMenu(attempt = 0) {
    if (!mentionRef.open || !mentionRef.menu || !view) return;
    let coords = null;
    try {
      coords = view.coordsAtPos(mentionRef.from);
    } catch (_) {
      coords = null;
    }
    if (!coords) {
      if (attempt < 3) requestAnimationFrame(() => positionMentionMenu(attempt + 1));
      else closeMentionMenu();
      return;
    }
    const rect = mentionRef.menu.getBoundingClientRect();
    const width = rect.width || 280;
    const height = rect.height || 200;
    const left = Math.min(Math.max(8, coords.left), Math.max(8, window.innerWidth - width - 8));
    let top = coords.bottom + 6;
    if (top + height > window.innerHeight - 8) top = Math.max(8, coords.top - height - 6);
    mentionRef.menu.style.left = `${left}px`;
    mentionRef.menu.style.top = `${top}px`;
  }

  function openMentionMenu(from, to) {
    if (!view || view.state.readOnly) return;
    closeMentionMenu();
    mentionRef.open = true;
    mentionRef.from = from;
    mentionRef.to = to;
    mentionRef.query = view.state.sliceDoc(from + 1, to);
    mentionRef.activeIndex = 0;
    mentionRef.items = mentionItems();
    const menu = makeEl('div', 'cm-mention-menu');
    menu.addEventListener('mousedown', (event) => {
      if (event.target === menu) event.preventDefault();
    });
    view.dom.appendChild(menu);
    mentionRef.menu = menu;
    renderMentionMenu();
    positionMentionMenu();
  }

  function refreshMentionMenu() {
    if (!mentionRef.open || !view) return;
    const sel = view.state.selection.main;
    if (!sel.empty) {
      closeMentionMenu();
      return;
    }
    const head = sel.head;
    const from = mentionRef.from;
    if (head < from + 1 || view.state.sliceDoc(from, from + 1) !== '@') {
      closeMentionMenu();
      return;
    }
    const query = view.state.sliceDoc(from + 1, head);
    if (/[\s\r\n]/.test(query)) {
      closeMentionMenu();
      return;
    }
    if (query !== mentionRef.query) mentionRef.activeIndex = 0;
    mentionRef.to = head;
    mentionRef.query = query;
    mentionRef.items = mentionItems();
    if (mentionRef.activeIndex >= mentionRef.items.length) {
      mentionRef.activeIndex = Math.max(0, mentionRef.items.length - 1);
    }
    renderMentionMenu();
    positionMentionMenu();
  }

  function handleMentionUpdate(update) {
    if (mentionRef.open) {
      if (update.selectionSet && !update.docChanged) {
        const sel = update.state.selection.main;
        if (!sel.empty || sel.head !== mentionRef.to) {
          closeMentionMenu();
          return;
        }
      }
      refreshMentionMenu();
      return;
    }
    if (!update.docChanged || update.view.composing) return;
    const sel = update.state.selection.main;
    if (!sel.empty || sel.head <= 0) return;
    const head = sel.head;
    if (update.state.sliceDoc(head - 1, head) !== '@') return;
    const before = head > 1 ? update.state.sliceDoc(head - 2, head - 1) : '';
    if (before && /[A-Za-z0-9_]/.test(before)) return;
    if (positionInCode(update.state, head - 1)) return;
    openMentionMenu(head - 1, head);
  }

  function mentionKey(key) {
    if (!mentionRef.open) return false;
    if (key === 'Escape') {
      closeMentionMenu({ focus: true });
      return true;
    }
    const items = mentionRef.items;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (!items.length) return true;
      const delta = key === 'ArrowDown' ? 1 : -1;
      mentionRef.activeIndex = (mentionRef.activeIndex + delta + items.length) % items.length;
      renderMentionMenu();
      const active = mentionRef.menu?.querySelector('.cm-mention-item.active');
      if (active) active.scrollIntoView({ block: 'nearest' });
      return true;
    }
    if (key === 'Enter') {
      const item = items[mentionRef.activeIndex];
      if (item) chooseMentionItem(item).catch(() => {});
      return true;
    }
    return false;
  }

  function normalizeMentionUrl(raw) {
    const value = String(raw || '').trim();
    if (!value) return null;
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      return url;
    } catch (_) {
      return null;
    }
  }

  function mentionUrlLabel(url) {
    let label = `${url.hostname}${url.pathname && url.pathname !== '/' ? url.pathname : ''}`;
    try {
      label = decodeURI(label);
    } catch (_) {
      label = url.hostname;
    }
    label = label.replace(/\/+$/, '');
    if (label.length > 60) label = `${label.slice(0, 57)}…`;
    return label || url.href;
  }

  function encodeMentionTarget(value) {
    return String(value).replace(/[()]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  }

  function fileMentionTarget(nativePath) {
    const normalized = String(nativePath || '').replace(/\\/g, '/');
    const rooted = normalized.startsWith('/') ? normalized : `/${normalized}`;
    const encoded = rooted
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')
      .replace(/%3A/gi, ':');
    return `file://${encoded}`;
  }

  function insertMention(from, to, label, target) {
    if (!view) return;
    const length = view.state.doc.length;
    const start = Math.max(0, Math.min(length, from));
    const end = Math.max(start, Math.min(length, to));
    if (view.state.sliceDoc(start, Math.min(length, start + 1)) !== '@') return;
    const cleanLabel =
      String(label || '')
        .replace(/[\[\]\r\n]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || '链接';
    const text = `@[${cleanLabel}](${target}) `;
    closeMentionMenu();
    view.dispatch({
      changes: { from: start, to: end, insert: text },
      selection: { anchor: start + text.length },
      scrollIntoView: true,
      userEvent: 'input.mention',
    });
    view.focus();
  }

  async function chooseMentionItem(item) {
    if (!item || !view) return;
    const from = mentionRef.from;
    const to = mentionRef.to;
    const query = mentionRef.query;
    if (item.type === 'note') {
      insertMention(from, to, item.title, `ink:doc/${encodeURIComponent(item.docId)}`);
      return;
    }
    closeMentionMenu();
    if (item.type === 'url') {
      const raw = typeof pickMentionUrl === 'function' ? await pickMentionUrl(query) : null;
      const url = normalizeMentionUrl(raw);
      if (!url) return;
      insertMention(from, to, mentionUrlLabel(url), encodeMentionTarget(url.href));
      return;
    }
    if (item.type === 'file') {
      const picked = typeof pickMentionFile === 'function' ? await pickMentionFile() : null;
      if (!picked || !picked.path) return;
      const name = picked.name || String(picked.path).split(/[\\/]/).pop() || '文件';
      insertMention(from, to, name, fileMentionTarget(picked.path));
    }
  }

  const closeMentionOnOutside = (event) => {
    if (!mentionRef.open) return;
    if (mentionRef.menu && mentionRef.menu.contains(event.target)) return;
    closeMentionMenu();
  };
  const repositionMention = () => {
    if (mentionRef.open) positionMentionMenu();
  };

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
  const quoteHighlight = createQuoteHighlight(symbolsRef);
  const mention = mentionExtension(onOpenMention, symbolsRef);
  const formatCommands = createFormatCommands({ getView: () => view });
  const richApi = () => (typeof window !== 'undefined' ? window.InkRichText : null);
  const currentRange = () => {
    const sel = view.state.selection.main;
    if (sel.from !== sel.to) return {from: sel.from, to: sel.to};
    const line = view.state.doc.lineAt(sel.head);
    const word = richApi()?.findWordAt(line.text, sel.head - line.from);
    return word ? {from: line.from + word.from, to: line.from + word.to} : {from: sel.head, to: sel.head};
  };
  const styleRange = (fn) => {
    const range = currentRange();
    return fn(range.from, range.to);
  };
  const styleField = createStyleField(initialStyles, {
    onChange: (styles) => {
      if (typeof onStylesChange === 'function') onStylesChange(styles);
    },
  });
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
    ...mention.extensions,
    imageDecorationsField({ resolveImage, onImageClick, docPathRef }),
    ...annotation.extensions,
    ...styleField.extensions,
    flashField,
    annotationTransactionFilter(annotation.field),
    annotationEditFilter(annotation.field),
    markdown(),
    richHiding.plugin,
    richHiding.atomic,
    quoteHighlight,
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
      EditorView.editable.of(!readOnly),
      EditorState.readOnly.of(readOnly),
    ]),
    ViewPlugin.fromClass(
      class {
        update(update) {
          handleMentionUpdate(update);
        }
      }
    ),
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
      { key: 'ArrowDown', run: () => mentionKey('ArrowDown') },
      { key: 'ArrowUp', run: () => mentionKey('ArrowUp') },
      { key: 'Enter', run: () => mentionKey('Enter') },
      { key: 'Escape', run: () => mentionKey('Escape') },
      ...annotationKeymap(annotation.field),
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      indentWithTab,
      {
        key: 'Mod-b',
        run: () => {
          styleRange((from, to) => styleField.toggle(view, from, to, 'font-weight', 'bold'));
          return true;
        },
      },
      {
        key: 'Mod-i',
        run: () => {
          styleRange((from, to) => styleField.toggle(view, from, to, 'font-style', 'italic'));
          return true;
        },
      },
      {
        key: 'Mod-u',
        run: () => {
          styleRange((from, to) => styleField.toggle(view, from, to, 'text-decoration', 'underline'));
          return true;
        },
      },
      {
        key: 'Mod-Shift-x',
        run: () => {
          styleRange((from, to) => styleField.toggle(view, from, to, 'text-decoration', 'line-through'));
          return true;
        },
      },
      {
        key: 'Mod-e',
        run: () => {
          styleRange((from, to) =>
            styleField.apply(view, from, to, {'font-family': "Consolas,'Cascadia Mono',monospace"})
          );
          return true;
        },
      },
    ]),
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
          const sel = update.state.selection.main;
          const style = styleField.styleAt(view, Math.min(sel.from, sel.to), Math.max(sel.from, sel.to));
          const base = formatCommands.getState();
          onFormatState({
            ...base,
            color: style.color || base.color,
            background: style['background-color'] || base.background,
            fontFamily: style['font-family'] || base.fontFamily,
            fontSize: style['font-size'] || base.fontSize,
            underline: style['text-decoration'] ? true : base.underline,
            strong: style['font-weight'] === 'bold' ? true : base.strong,
            em: style['font-style'] === 'italic' ? true : base.em,
            strike: (style['text-decoration'] || '').includes('line-through') ? true : base.strike,
          });
        } catch (_) {
          
        }
      }
    }),
  ];

  // 语言相关的 phrases / placeholder 必须按当前语言重新生成；
  // 若沿用初始化时的 compartment 值，切换语言后再 setDoc 会退回旧语言。
  const localeExtensions = () => [
    phrasesCompartment.of(EditorState.phrases.of(phraseBook())),
    placeholderCompartment.of(placeholder(tr(IMAGE_PLACEHOLDER_TEXT))),
  ];

  view = new EditorView({
    state: EditorState.create({ doc: content, extensions: [...extensions, ...localeExtensions()] }),
    parent,
  });

  document.addEventListener('mousedown', closeMentionOnOutside);
  window.addEventListener('resize', repositionMention);
  view.scrollDOM.addEventListener('scroll', repositionMention, { passive: true });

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
    setDoc(next, options = {}) {
      closeMentionMenu();
      if (options.docPath !== undefined) docPathRef.value = String(options.docPath || '');
      if (options.docId !== undefined) docPathRef.docId = options.docId;
      // 新状态会重新创建样式字段；在创建前写入本篇样式，避免 setDoc 后再额外 dispatch 一次。
      styleField.setInitial(options.styles !== undefined ? options.styles : initialStyles);
      suppress = true;
      const state = EditorState.create({
        doc: String(next ?? ''),
        extensions: [...extensions, ...localeExtensions()],
      });
      view.setState(state);
      suppress = false;
      // 新状态已按当前语言和文档路径创建好，无需再触发 refreshLocale；
      // 正常可编辑文档也不再额外重配置 editable  compartment。
      if (readOnly) applyReadOnlyState();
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
    getStyles() {
      return styleField.getStyles(view);
    },
    setStyles(styles) {
      styleField.setStyles(view, styles);
    },
    applyStyle(from, to, style) {
      return styleField.apply(view, from, to, style);
    },
    toggleStyle(from, to, prop, value) {
      return styleField.toggle(view, from, to, prop, value);
    },
    clearStyle(from, to, props) {
      return styleField.clear(view, from, to, props);
    },
    setAlign(value) {
      const align = ['left', 'center', 'right', 'justify'].includes(value) ? value : '';
      const sel = view.state.selection.main;
      const from = view.state.doc.lineAt(sel.from).from;
      const to = view.state.doc.lineAt(sel.head).to;
      if (align) styleField.apply(view, from, to, {'text-align': align});
      else styleField.clearStyle(view, from, to, ['text-align']);
    },
    styleAt(from, to) {
      return styleField.styleAt(view, from, to);
    },
    getWordRange() {
      return currentRange();
    },
    getFormatState() {
      const sel = view.state.selection.main;
      const style = styleField.styleAt(view, Math.min(sel.from, sel.to), Math.max(sel.from, sel.to));
      const base = formatCommands.getState();
      return {
        ...base,
        color: style.color || base.color,
        background: style['background-color'] || base.background,
        fontFamily: style['font-family'] || base.fontFamily,
        fontSize: style['font-size'] || base.fontSize,
        underline: style['text-decoration'] ? true : base.underline,
        strong: style['font-weight'] === 'bold' ? true : base.strong,
        em: style['font-style'] === 'italic' ? true : base.em,
        strike: (style['text-decoration'] || '').includes('line-through') ? true : base.strike,
      };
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
      const next = value === true;
      if (readOnly === next) return;
      readOnly = next;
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
      closeMentionMenu();
      document.removeEventListener('mousedown', closeMentionOnOutside);
      window.removeEventListener('resize', repositionMention);
      view.destroy();
    },
  };
}

window.createInkEditor = createInkEditor;
if (typeof window !== 'undefined') window.InkStyleLayer = styleLayerApi;
