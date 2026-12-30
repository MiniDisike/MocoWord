import {StateEffect, StateField} from '@codemirror/state';
import {Decoration, ViewPlugin} from '@codemirror/view';
import {
  applyStyleToRanges,
  clearRangeStyle,
  normalizeRanges,
  normalizeStyle,
  mapRanges,
  styleToCss,
  toggleStyleInRanges,
} from '../../shared/style-layer.js';

const setStylesEffect = StateEffect.define();

function buildDecorations(view, field) {
  const ranges = view.state.field(field);
  const marks = [];
  for (const range of ranges) {
    const style = normalizeStyle(range.style);
    const align = style['text-align'];
    if (align) {
      const start = view.state.doc.lineAt(range.from);
      const end = view.state.doc.lineAt(Math.max(range.from, range.to - 1));
      for (let n = start.number; n <= end.number; n += 1) {
        const line = view.state.doc.line(n);
        marks.push(Decoration.line({attributes: {style: `text-align:${align}`}}).range(line.from));
      }
      continue;
    }
    marks.push(Decoration.mark({attributes: {style: styleToCss(style)}}).range(range.from, range.to));
  }
  return Decoration.set(marks, true);
}

function sameRanges(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].from !== b[i].from || a[i].to !== b[i].to) return false;
    if (JSON.stringify(a[i].style) !== JSON.stringify(b[i].style)) return false;
  }
  return true;
}

function changesOf(transaction) {
  const changes = [];
  transaction.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changes.push({from: fromA, to: toA, insert: inserted.toString()});
  });
  return changes;
}

export function createStyleField(initial = [], options = {}) {
  let initialValue = initial;
  const field = StateField.define({
    create: () => normalizeRanges(initialValue),
    update(value, transaction) {
      if (transaction.docChanged) {
        return mapRanges(value, changesOf(transaction));
      }
      const effect = transaction.effects.find((item) => item.is(setStylesEffect));
      if (effect) return normalizeRanges(effect.value);
      return value;
    },
  });

  const alignPlugin = ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = buildDecorations(view, field);
      }
      update(update) {
        this.decorations = buildDecorations(update.view, field);
      }
    },
    {decorations: (value) => value.decorations}
  );

  const emit = (next) => {
    if (options.onChange) options.onChange(next);
  };

  function apply(view, from, to, style) {
    const current = view.state.field(field);
    const next = applyStyleToRanges(current, from, to, style);
    if (sameRanges(next, current)) return false;
    view.dispatch({effects: setStylesEffect.of(next)});
    emit(next);
    return true;
  }

  function toggle(view, from, to, prop, value) {
    const current = view.state.field(field);
    const next = toggleStyleInRanges(current, from, to, prop, value);
    if (sameRanges(next, current)) return false;
    view.dispatch({effects: setStylesEffect.of(next)});
    emit(next);
    return true;
  }

  function clear(view, from, to, props) {
    const current = view.state.field(field);
    const next = clearRangeStyle(current, from, to, props);
    if (sameRanges(next, current)) return false;
    view.dispatch({effects: setStylesEffect.of(next)});
    emit(next);
    return true;
  }

  function setStyles(view, styles) {
    const current = view.state.field(field);
    const next = normalizeRanges(styles);
    if (sameRanges(next, current)) return;
    view.dispatch({effects: setStylesEffect.of(next)});
    emit(next);
  }

  function styleAt(view, from, to) {
    const ranges = view.state.field(field);
    const target = ranges.filter((range) => range.from <= to && range.to >= from);
    if (!target.length) return {};
    let style = {};
    for (const range of target) style = {...style, ...range.style};
    return style;
  }

  return {
    field,
    extensions: [field, alignPlugin],
    apply,
    toggle,
    clear,
    setStyles,
    setInitial: (next) => {
      initialValue = Array.isArray(next) ? next : [];
    },
    getStyles: (view) => view.state.field(field),
    styleAt,
    sameRanges,
  };
}