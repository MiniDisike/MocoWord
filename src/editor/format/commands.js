
import { ChangeSet, EditorSelection } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';

const MARKERS = {
  strong: ['**', '**'],
  em: ['*', '*'],
  strike: ['~~', '~~'],
  code: ['`', '`'],
};

function richApi() {
  return typeof window !== 'undefined' && window.InkRichText ? window.InkRichText : null;
}

export function createFormatCommands({ getView }) {
  const api = () => richApi();

  
  function fenceLines(state) {
    const set = new Set();
    let fence = '';
    for (let n = 1; n <= state.doc.lines; n += 1) {
      const text = state.doc.line(n).text;
      const m = text.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (fence) {
        set.add(n);
        if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = '';
      } else if (m) {
        fence = m[1];
        set.add(n);
      }
    }
    return set;
  }

  
  function collectTargets(state) {
    const map = new Map();
    for (const range of state.selection.ranges) {
      const startLine = state.doc.lineAt(range.from);
      const endLine = state.doc.lineAt(range.to);
      for (let n = startLine.number; n <= endLine.number; n += 1) {
        const line = state.doc.line(n);
        let from = n === startLine.number ? range.from - line.from : 0;
        let to = n === endLine.number ? range.to - line.from : line.length;
        from = Math.max(0, Math.min(line.length, from));
        to = Math.max(from, Math.min(line.length, to));
        const entry = map.get(line.from) || { line, ranges: [] };
        entry.ranges.push({ from, to, empty: range.empty });
        map.set(line.from, entry);
      }
    }
    return [...map.values()];
  }

  function commit(view, changes, hints, name) {
    if (!changes.length) {
      view.focus();
      return;
    }
    changes.sort((a, b) => a.from - b.from || (a.to ?? a.from) - (b.to ?? b.from));
    
    const filtered = [];
    for (const change of changes) {
      const last = filtered[filtered.length - 1];
      const lastEnd = last ? last.to ?? last.from + (last.insert || '').length : -1;
      if (last && change.from < lastEnd) continue;
      filtered.push(change);
    }
    const set = ChangeSet.of(filtered, view.state.doc.length);
    const hintAt = (pos) => hints.find((hint) => hint.pos === pos);
    const ranges = view.state.selection.ranges.map((range) => {
      const hint = hintAt(range.from);
      if (hint) {
        return range.empty
          ? EditorSelection.cursor(set.mapPos(range.from, -1) + hint.offset)
          : EditorSelection.range(set.mapPos(range.from, -1) + hint.offset, set.mapPos(range.to, 1));
      }
      return EditorSelection.range(set.mapPos(range.from, -1), set.mapPos(range.to, 1));
    });
    view.dispatch({
      changes: filtered,
      selection: EditorSelection.create(ranges, view.state.selection.mainIndex),
      userEvent: `format.${name}`,
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    });
    view.focus();
  }

  
  function runLineAction(name, action) {
    const view = getView();
    if (!view) return;
    const rich = api();
    if (!rich) return;
    const state = view.state;
    const fences = fenceLines(state);
    const targets = collectTargets(state);
    const changes = [];
    const hints = [];
    for (const target of targets) {
      if (fences.has(target.line.number)) continue;
      let model = null;
      let dirty = false;
      let inserted = false;
      const getModel = () => {
        if (!model) model = rich.parseLine(target.line.text);
        return model;
      };
      for (const range of target.ranges) {
        const outcome = action({
          line: target.line,
          range,
          getModel,
          insert(at, text, cursorOffset) {
            inserted = true;
            changes.push({ from: target.line.from + at, insert: text });
            hints.push({ pos: target.line.from + at, offset: cursorOffset || 0 });
          },
        });
        if (outcome === true) dirty = true;
      }
      if (dirty && model && !inserted) {
        const next = rich.serializeLine(model);
        if (next !== target.line.text) changes.push({ from: target.line.from, to: target.line.to, insert: next });
      }
    }
    commit(view, changes, hints, name);
  }

  
  function wordRange(rich, lineText, range) {
    if (range.from !== range.to) return { from: range.from, to: range.to };
    const word = rich.findWordAt(lineText, range.from);
    return word ? { from: word.from, to: word.to } : null;
  }

  function toggleInline(kind) {
    runLineAction(kind, ({ line, range, getModel, insert }) => {
      const rich = api();
      const target = wordRange(rich, line.text, range);
      if (!target) {
        if (kind === 'code') {
          insert(range.from, '``', 1);
          return false;
        }
        const pair = MARKERS[kind] || MARKERS.strong;
        insert(range.from, pair[0] + pair[1], pair[0].length);
        return false;
      }
      if (kind === 'code') {
        const content = line.text.slice(target.from, target.to);
        const marker = content.includes('`') ? '``' : '`';
        insert(target.to, marker, 0);
        insert(target.from, marker, marker.length);
        return false;
      }
      const model = getModel();
      const items = rich.charsInRange(model, target.from, target.to);
      if (!items.length) return false;
      const all = items.every((item) => item.attrs[kind] === 1);
      for (const item of items) item.attrs[kind] = all ? 0 : 1;
      return true;
    });
  }

  function setSpanStyle(prop, value) {
    const next = value === null || value === undefined ? '' : String(value);
    runLineAction(prop, ({ line, range, getModel }) => {
      const rich = api();
      const target = wordRange(rich, line.text, range);
      if (!target) return false;
      const model = getModel();
      const items = rich.charsInRange(model, target.from, target.to);
      if (!items.length) return false;
      const active = next !== '' && items.every((item) => (item.attrs.span[prop] || '') === next);
      for (const item of items) {
        if (active || !next) delete item.attrs.span[prop];
        else item.attrs.span[prop] = next;
      }
      return true;
    });
  }

  function clearFormat() {
    runLineAction('clear', ({ line, range, getModel }) => {
      const rich = api();
      const target = wordRange(rich, line.text, range) || { from: 0, to: line.length };
      const model = getModel();
      rich.clearRange(model, target.from, target.to);
      return true;
    });
  }

  function setAlign(value) {
    const align = ['left', 'center', 'right', 'justify'].includes(value) ? value : '';
    runLineAction('align', ({ getModel }) => {
      const model = getModel();
      model.align = model.align === align || !align ? '' : align;
      return true;
    });
  }

  
  function getState() {
    const view = getView();
    const rich = api();
    if (!view || !rich) return null;
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.head);
    const model = rich.parseLine(line.text);
    const from = Math.max(0, Math.min(line.length, sel.from - line.from));
    const to = Math.max(from, Math.min(line.length, sel.to - line.from));
    const word = to === from ? rich.findWordAt(line.text, from) : null;
    const start = word ? word.from : from;
    const end = word ? word.to : to;
    const items = rich.charsInRange(model, start, Math.max(end, start));
    const attrs = items[0] ? items[0].attrs : { span: {}, strong: 0, em: 0, strike: 0 };
    const all = (fn) => items.length > 0 && items.every(fn);
    return {
      strong: all((item) => item.attrs.strong === 1),
      em: all((item) => item.attrs.em === 1),
      strike: all((item) => item.attrs.strike === 1),
      underline: all((item) => item.attrs.span['text-decoration'] === 'underline'),
      color: attrs.span.color || '',
      background: attrs.span['background-color'] || '',
      fontFamily: attrs.span['font-family'] || '',
      fontSize: attrs.span['font-size'] || '',
      align: model.align || '',
      empty: sel.empty && !word,
    };
  }

  return { toggleInline, setSpanStyle, clearFormat, setAlign, getState };
}
