
import { StateEffect } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';

export const richRefreshEffect = StateEffect.define();

const BLOCK_MARKS = new Set(['HeaderMark', 'QuoteMark']);
const INLINE_MARKS = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark']);
const LINK_PARTS = new Set(['URL', 'LinkTitle', 'LinkLabel']);

const LINK_DEFINITION = /^\s{0,3}\[[^\]\n]+\]:/;

const QUOTE_PAIRS = { '“': '”', '「': '」', '『': '』', '‘': '’' };
const QUOTE_CLOSERS = new Map(Object.entries(QUOTE_PAIRS).map(([open, close]) => [close, open]));

/**
 * 引号内文字单独着色（只改显示，不改原文）。
 */
export function createQuoteHighlight(ref) {
  const build = (view) => {
    if (!ref || ref.source === true) return Decoration.none;
    const { state } = view;
    const marks = [];

    for (const visible of view.visibleRanges) {
      const stack = [];
      let pos = visible.from;
      while (pos <= visible.to) {
        const line = state.doc.lineAt(pos);
        pos = line.to + 1;
        if (lineInCodeBlock(state, line)) continue;
        for (let i = 0; i < line.text.length; i += 1) {
          const ch = line.text[i];
          if (QUOTE_PAIRS[ch]) {
            stack.push({ open: ch, from: line.from + i });
            continue;
          }
          const open = QUOTE_CLOSERS.get(ch);
          if (!open) continue;
          let index = -1;
          for (let s = stack.length - 1; s >= 0; s -= 1) {
            if (stack[s].open === open) { index = s; break; }
          }
          if (index < 0) continue;
          const from = stack[index].from + 1;
          const to = line.from + i;
          if (to > from) marks.push(Decoration.mark({ class: 'cm-quoted' }).range(from, to));
          stack.length = index;
        }
      }
    }

    if (!marks.length) return Decoration.none;
    return Decoration.set(marks, true);
  };

  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = build(view);
      }
      update(update) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.transactions.some((tr) => tr.effects.some((effect) => effect.is(richRefreshEffect)))
        ) {
          this.decorations = build(update.view);
        }
      }
    },
    { decorations: (value) => value.decorations }
  );
}


class MarkdownMarkWidget extends WidgetType {
  constructor(text, className) {
    super();
    this.text = text;
    this.className = className;
  }
  eq(other) {
    return other instanceof MarkdownMarkWidget && other.text === this.text && other.className === this.className;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = this.className;
    span.textContent = this.text;
    return span;
  }
}

function richApi() {
  return typeof window !== 'undefined' && window.InkRichText ? window.InkRichText : null;
}

function lineInCodeBlock(state, line) {
  try {
    let node = syntaxTree(state).resolveInner(line.from, 1);
    for (let depth = 0; node && depth < 12; depth += 1, node = node.parent) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true;
    }
  } catch (_) {
    
  }
  return false;
}

export function createRichHiding(ref) {
  const build = (view) => {
    const empty = { decorations: Decoration.none, atomic: Decoration.none };
    const api = richApi();
    if (!api || ref.source === true || ref.hidden !== true) return empty;
    const { state } = view;
    const replaces = []; 
    const marks = [];
    const atomic = [];

    const touchesInline = (from, to) =>
      state.selection.ranges.some((range) => range.from <= to && range.to >= from);
    const cursorInLine = (line) =>
      state.selection.ranges.some((range) => range.from <= line.to && range.to >= line.from);
    const locked = []; 
    const addLocked = (from, to) => {
      if (to > from) locked.push({ from, to });
    };
    const overlaps = (a, b) => a.from < b.to && a.to > b.from;
    const isMentionLink = (parent) => {
      if (!parent || parent.from <= 0) return false;
      if (state.sliceDoc(parent.from - 1, parent.from) !== '@') return false;
      const raw = state.sliceDoc(parent.from, parent.to);
      return /^\[[^\]\n]+\]\((?:ink:doc\/|https?:\/\/|file:\/\/)/i.test(raw);
    };

    for (const visible of view.visibleRanges) {
      let pos = visible.from;
      while (pos <= visible.to) {
        const line = state.doc.lineAt(pos);
        pos = line.to + 1;
        if (lineInCodeBlock(state, line)) continue;
        if (LINK_DEFINITION.test(line.text)) continue;
        const model = api.parseLine(line.text);
        const inLine = cursorInLine(line);
        const quoteLine = { value: false };

        
        
        for (const token of model.protectedTokens) {
          if (!['annotation', 'image', 'note-link'].includes(token.kind)) continue;
          addLocked(line.from + token.from, line.from + token.to);
        }

        
        for (const tag of model.tags) {
          const show = tag.align ? inLine : touchesInline(line.from + tag.from, line.from + tag.to);
          if (!show) replaces.push({ from: line.from + tag.from, to: line.from + tag.to, priority: 2 });
        }

        
        for (const token of model.protectedTokens) {
          if (token.kind !== 'comment') continue;
          if (!touchesInline(line.from + token.from, line.from + token.to)) {
            replaces.push({ from: line.from + token.from, to: line.from + token.to, priority: 3 });
          }
        }

        
        syntaxTree(state).iterate({
          from: line.from,
          to: line.to,
          enter(node) {
            const name = node.name;
            const from = node.from;
            const to = node.to;
            if (to <= from) return;

            if (name === 'Link' && isMentionLink(node.node)) {
              addLocked(from, to);
              return false;
            }

            if (name === 'ListMark') {
              if (inLine) return;
              const item = node.node.parent;
              const list = item ? item.parent : null;
              
              if (list && list.name === 'OrderedList') return;
              const end = state.sliceDoc(to, Math.min(to + 1, line.to)) === ' ' ? to + 1 : to;
              replaces.push({ from, to: end, priority: 1, widget: new MarkdownMarkWidget('•', 'cm-md-bullet') });
              return;
            }

            if (name === 'TaskMarker') return; 

            if (name === 'HorizontalRule') {
              if (inLine) return;
              replaces.push({ from, to, priority: 1, widget: new MarkdownMarkWidget('', 'cm-md-hr') });
              return;
            }

            if (BLOCK_MARKS.has(name)) {
              const end = state.sliceDoc(to, Math.min(to + 1, line.to)) === ' ' ? to + 1 : to;
              if (inLine) return;
              replaces.push({ from, to: end, priority: 1 });
              if (name === 'QuoteMark') quoteLine.value = true;
              return;
            }

            if (INLINE_MARKS.has(name)) {
              if (!touchesInline(from, to)) replaces.push({ from, to, priority: 1 });
              return;
            }

            if (name === 'LinkMark') {
              const parent = node.node.parent;
              if (!parent) return;
              if (parent.name !== 'Link' && parent.name !== 'Autolink' && parent.name !== 'Image') return;
              if (isMentionLink(parent)) return;
              
              if (!touchesInline(parent.from, parent.to)) replaces.push({ from, to, priority: 1 });
              return;
            }

            if (LINK_PARTS.has(name)) {
              const parent = node.node.parent;
              if (!parent || parent.name !== 'Link') return;
              if (isMentionLink(parent)) return;
              
              if (name === 'URL' && parent.from === from && parent.to === to) return;
              if (!touchesInline(parent.from, parent.to)) replaces.push({ from, to, priority: 1 });
              return;
            }

            if (name === 'Escape') {
              
              if (!touchesInline(from, to)) replaces.push({ from, to: from + 1, priority: 1 });
            }
          },
        });

        if (quoteLine.value) {
          marks.push(Decoration.line({ class: 'cm-md-quote-line' }).range(line.from));
        }

        
        for (const segment of model.segments) {
          if (segment.type !== 'chars') continue;
          let runStart = -1;
          let runCss = '';
          const flush = (endFrom) => {
            if (runStart >= 0 && runCss) {
              marks.push(
                Decoration.mark({ attributes: { style: runCss } }).range(line.from + runStart, line.from + endFrom)
              );
            }
            runStart = -1;
            runCss = '';
          };
          for (const item of segment.chars) {
            const css = api.styleToCss(api.inlineStyleOf(item.attrs.span));
            if (css !== runCss) {
              flush(item.from);
              runStart = item.from;
              runCss = css;
            }
          }
          const last = segment.chars[segment.chars.length - 1];
          if (last) flush(last.from + 1);
        }

        
        if (model.align) {
          marks.push(
            Decoration.line({ attributes: { style: `text-align:${model.align}` } }).range(line.from)
          );
        }
      }
    }

    if (!replaces.length && !marks.length) return empty;

    
    replaces.sort((a, b) => a.from - b.from || b.priority - a.priority || a.to - b.to);
    const accepted = [];
    for (const candidate of replaces) {
      if (locked.some((range) => overlaps(range, candidate))) continue;
      if (accepted.some((range) => overlaps(range, candidate))) continue;
      accepted.push(candidate);
    }

    const all = [];
    for (const item of accepted) {
      all.push(Decoration.replace(item.widget ? { widget: item.widget } : {}).range(item.from, item.to));
      atomic.push(Decoration.mark({}).range(item.from, item.to));
    }
    for (const item of marks) all.push(item);
    all.sort((a, b) => a.from - b.from || a.to - b.to);
    atomic.sort((a, b) => a.from - b.from || a.to - b.to);
    return {
      decorations: Decoration.set(all, true),
      atomic: atomic.length ? Decoration.set(atomic, true) : Decoration.none,
    };
  };

  const plugin = ViewPlugin.fromClass(
    class {
      constructor(view) {
        const built = build(view);
        this.decorations = built.decorations;
        this.atomic = built.atomic;
      }
      update(update) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.transactions.some((tr) => tr.effects.some((effect) => effect.is(richRefreshEffect)))
        ) {
          const built = build(update.view);
          this.decorations = built.decorations;
          this.atomic = built.atomic;
        }
      }
    },
    { decorations: (value) => value.decorations }
  );

  return {
    plugin,
    atomic: EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic || Decoration.none),
  };
}
