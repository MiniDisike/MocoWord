(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.InkShortcut = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SHORTCUT = 'Ctrl+Q';
  const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift'];
  const NAMED_KEYS = {
    space: 'Space',
    esc: 'Escape',
    escape: 'Escape',
    enter: 'Enter',
    return: 'Enter',
    tab: 'Tab',
    backspace: 'Backspace',
    del: 'Delete',
    delete: 'Delete',
    insert: 'Insert',
    ins: 'Insert',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    up: 'Up',
    down: 'Down',
    left: 'Left',
    right: 'Right',
    arrowup: 'Up',
    arrowdown: 'Down',
    arrowleft: 'Left',
    arrowright: 'Right',
    plus: 'Plus',
  };

  function canonicalKey(value) {
    let key = value === null || value === undefined ? '' : String(value);
    if (key === ' ') return 'Space';
    key = key.trim();
    if (!key) return '';
    const lower = key.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(NAMED_KEYS, lower)) return NAMED_KEYS[lower];
    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(key)) return key.toUpperCase();
    if (/^[a-z]$/i.test(key)) return key.toUpperCase();
    if (/^[0-9]$/.test(key)) return key;
    if (key === '+') return 'Plus';
    if (key.length === 1) {
      const code = key.charCodeAt(0);
      // Only ASCII printable keys can be represented as Electron accelerators.
      if (code >= 0x21 && code <= 0x7e) return key;
    }
    return '';
  }

  function keyFromEvent(event) {
    if (!event) return '';
    const raw = event.key;
    if (raw === undefined || raw === null) return '';
    if (raw === ' ') return 'Space';
    const key = canonicalKey(raw);
    if (!key) return '';
    return key;
  }

  function parseShortcut(input) {
    const raw = typeof input === 'string' ? input.trim() : '';
    if (!raw) return null;
    const tokens = raw
      .split('+')
      .map((token) => token.trim())
      .filter(Boolean);
    if (tokens.length < 2 || tokens.length > 3) return null;
    const mods = new Set();
    let key = '';
    for (const token of tokens) {
      const lower = token.toLowerCase();
      if (['ctrl', 'control', 'ctl'].includes(lower)) {
        if (mods.has('Ctrl')) return null;
        mods.add('Ctrl');
        continue;
      }
      if (['alt', 'option', 'opt'].includes(lower)) {
        if (mods.has('Alt')) return null;
        mods.add('Alt');
        continue;
      }
      if (lower === 'shift') {
        if (mods.has('Shift')) return null;
        mods.add('Shift');
        continue;
      }
      if (['meta', 'cmd', 'command', 'super', 'win'].includes(lower)) return null;
      if (key) return null;
      const canonical = canonicalKey(token);
      if (!canonical) return null;
      key = canonical;
    }
    if (!key || !mods.size) return null;
    const ordered = MODIFIER_ORDER.filter((mod) => mods.has(mod));
    return { mods: ordered, key, shortcut: [...ordered, key].join('+') };
  }

  function normalizeShortcut(input) {
    const parsed = parseShortcut(input);
    return parsed ? parsed.shortcut : '';
  }

  function formatShortcut(input, fallback) {
    return normalizeShortcut(input) || normalizeShortcut(fallback) || DEFAULT_SHORTCUT;
  }

  // Builds a canonical 2- or 3-key shortcut from a keyboard event. Pure
  // modifier events and combinations without Ctrl/Alt/Shift return ''.
  function shortcutFromEvent(event) {
    if (!event) return '';
    const key = keyFromEvent(event);
    if (!key) return '';
    if (event.metaKey) return '';
    const mods = [];
    if (event.ctrlKey) mods.push('Ctrl');
    if (event.altKey) mods.push('Alt');
    if (event.shiftKey) mods.push('Shift');
    if (!mods.length || mods.length > 2) return '';
    return normalizeShortcut([...mods, key].join('+'));
  }

  function matchesShortcut(event, shortcut) {
    if (!event) return false;
    const parsed = parseShortcut(shortcut) || parseShortcut(DEFAULT_SHORTCUT);
    if (!parsed) return false;
    const key = keyFromEvent(event);
    if (!key || key !== parsed.key) return false;
    if (event.metaKey) return false;
    const hasCtrl = parsed.mods.includes('Ctrl');
    const hasAlt = parsed.mods.includes('Alt');
    const hasShift = parsed.mods.includes('Shift');
    return Boolean(event.ctrlKey) === hasCtrl && Boolean(event.altKey) === hasAlt && Boolean(event.shiftKey) === hasShift;
  }

  function toElectronAccelerator(shortcut) {
    const parsed = parseShortcut(shortcut) || parseShortcut(DEFAULT_SHORTCUT);
    if (!parsed) return DEFAULT_SHORTCUT;
    const key = parsed.key === 'Plus' ? 'Plus' : parsed.key;
    return [...parsed.mods, key].join('+');
  }

  return {
    DEFAULT_SHORTCUT,
    parseShortcut,
    normalizeShortcut,
    formatShortcut,
    shortcutFromEvent,
    matchesShortcut,
    toElectronAccelerator,
  };
});
