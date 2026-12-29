(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.InkRichCopy = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  function resolveDeps(deps) {
    const d = deps || {};
    let layer = d.layer;
    let annotations = d.annotations;
    if (!layer && root && root.InkStyleLayer) layer = root.InkStyleLayer;
    if (!annotations && root && root.InkAnnotations) annotations = root.InkAnnotations;
    if (!layer && typeof require === 'function') {
      try {
        layer = require('./style-layer');
      } catch (_) {
        layer = null;
      }
    }
    if (!annotations && typeof require === 'function') {
      try {
        annotations = require('./annotations');
      } catch (_) {
        annotations = null;
      }
    }
    return { layer, annotations };
  }

  function clamp(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, n));
  }

  // Removes hidden annotation markers from the text and remaps style ranges
  // from raw editor offsets onto the clean clipboard text.
  function cleanContentWithStyles(content, styles, annotations) {
    const raw = String(content === undefined || content === null ? '' : content);
    const list = (Array.isArray(styles) ? styles : [])
      .filter((range) => range && Number(range.to) > Number(range.from))
      .map((range) => ({ ...range, from: clamp(range.from, 0, raw.length), to: clamp(range.to, 0, raw.length) }))
      .filter((range) => range.to > range.from);
    const markerRanges =
      annotations && typeof annotations.annotationMarkerRanges === 'function' && raw.indexOf('ink:anno') >= 0
        ? (annotations.annotationMarkerRanges(raw) || [])
            .filter((range) => range && Number(range.to) > Number(range.from))
            .map((range) => ({ from: clamp(range.from, 0, raw.length), to: clamp(range.to, 0, raw.length) }))
            .sort((a, b) => a.from - b.from)
        : [];
    if (!markerRanges.length) return { text: raw, styles: list };

    let text = '';
    let cursor = 0;
    for (const marker of markerRanges) {
      if (marker.from > cursor) text += raw.slice(cursor, marker.from);
      cursor = Math.max(cursor, marker.to);
    }
    if (cursor < raw.length) text += raw.slice(cursor);

    const mapPos = (pos) => {
      let removed = 0;
      for (const marker of markerRanges) {
        if (pos >= marker.to) {
          removed += marker.to - marker.from;
          continue;
        }
        if (pos <= marker.from) break;
        // Inside a marker: collapse to the position where the marker starts.
        return marker.from - removed;
      }
      return Math.max(0, pos - removed);
    };

    const mapped = [];
    for (const range of list) {
      const from = mapPos(range.from);
      const to = mapPos(range.to);
      if (to > from) mapped.push({ ...range, from, to });
    }
    return { text, styles: mapped };
  }

  // Builds a rich clipboard payload for the selected text, or for the whole
  // document when there is no selection. Plain text is always a full fallback.
  function buildFormattedClipboard(input, deps) {
    const options = input || {};
    const { layer, annotations } = resolveDeps(deps);
    if (!layer || typeof layer.renderStyledHtml !== 'function') {
      throw new Error('style layer unavailable');
    }
    const raw = String(options.content === undefined || options.content === null ? '' : options.content);
    const styles = Array.isArray(options.styles) ? options.styles : [];
    let start = 0;
    let end = raw.length;
    const hasSelection =
      Number.isFinite(Number(options.from)) &&
      Number.isFinite(Number(options.to)) &&
      Number(options.to) > Number(options.from);
    if (hasSelection) {
      start = clamp(options.from, 0, raw.length);
      end = Math.max(start, clamp(options.to, 0, raw.length));
    }
    const rawSlice = raw.slice(start, end);
    const shifted = styles.map((range) =>
      range ? { ...range, from: Number(range.from) - start, to: Number(range.to) - start } : range
    );
    const cleaned = cleanContentWithStyles(rawSlice, shifted, annotations);
    const inner = layer.renderStyledHtml(cleaned.text, cleaned.styles);
    return {
      text: cleaned.text,
      html: `<div>${inner}</div>`,
      selected: hasSelection,
      styled: cleaned.styles.length > 0,
    };
  }

  return {
    cleanContentWithStyles,
    buildFormattedClipboard,
  };
});
