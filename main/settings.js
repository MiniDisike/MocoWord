'use strict';

const path = require('path');
const fs = require('fs');
const { readJson, writeJsonAtomic } = require('./util');
const i18n = require('../shared/i18n');
const shortcutApi = require('../shared/shortcut');

const DEFAULTS = require('../shared/defaults.json');
const SUPPORTED_LANGUAGES = new Set(i18n.LOCALE_CODES);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeColor(value) {
  const raw = String(value || '').trim().slice(0, 32);
  return /^#[0-9a-fA-F]{3,8}$/.test(raw) ? raw : '';
}

function normalizeRule(rule, index) {
  const fallback = {
    id: `rule_${Date.now()}_${index}`,
    name: '未命名规则',
    enabled: true,
    open: '',
    close: '',
    target: 'inner',
    color: '',
    background: '',
    fontFamily: '',
    fontSize: 100,
    fontWeight: '400',
    fontStyle: 'normal',
    underline: false,
    letterSpacing: 0,
  };
  if (!rule || typeof rule !== 'object') return fallback;
  const open = String(rule.open || '').slice(0, 8);
  const close = String(rule.close || '').slice(0, 8);
  return {
    id: String(rule.id || fallback.id).slice(0, 80),
    name: String(rule.name || '未命名规则').slice(0, 40),
    enabled: rule.enabled !== false,
    open,
    close,
    mode: rule.mode === 'regex' ? 'regex' : 'literal',
    pattern: String(rule.pattern || '').slice(0, 500),
    group: Math.min(9, Math.max(0, Number(rule.group) || 0)),
    target: rule.target === 'whole' ? 'whole' : 'inner',
    color: String(rule.color || '').slice(0, 40),
    background: String(rule.background || '').slice(0, 40),
    fontFamily: String(rule.fontFamily || '').slice(0, 160),
    fontSize: clampNumber(rule.fontSize, 80, 140, 100),
    fontWeight: ['300', '400', '500', '600', '700'].includes(String(rule.fontWeight))
      ? String(rule.fontWeight)
      : '400',
    fontStyle: rule.fontStyle === 'italic' ? 'italic' : 'normal',
    underline: rule.underline === true,
    letterSpacing: clampNumber(rule.letterSpacing, -1, 4, 0),
  };
}

function normalizeSettings(input = {}) {
  const base = clone(DEFAULTS);
  delete base.rulePresets;
  const src = input && typeof input === 'object' ? input : {};
  const typography = src.typography && typeof src.typography === 'object' ? src.typography : {};
  const privacy = src.privacy && typeof src.privacy === 'object' ? src.privacy : {};
  const writing = src.writing && typeof src.writing === 'object' ? src.writing : {};
  const associations = src.fileAssociations && typeof src.fileAssociations === 'object' ? src.fileAssociations : {};
  const ui = src.ui && typeof src.ui === 'object' ? src.ui : {};
  const dualCopies = src.dualCopies && typeof src.dualCopies === 'object' ? src.dualCopies : {};
  const appearance = src.appearance && typeof src.appearance === 'object' ? src.appearance : {};
  const annotations = src.annotations && typeof src.annotations === 'object' ? src.annotations : {};
  const annotationStyle = annotations.style && typeof annotations.style === 'object' ? annotations.style : {};
  const baseAnnoStyle = base.annotations?.style || {};
  const trash = src.trash && typeof src.trash === 'object' ? src.trash : {};
  const backup = src.backup && typeof src.backup === 'object' ? src.backup : {};
  const storage = src.storage && typeof src.storage === 'object' ? src.storage : {};
  const updates = src.updates && typeof src.updates === 'object' ? src.updates : {};
  const namer = src.namer && typeof src.namer === 'object' ? src.namer : {};
  const rules = Array.isArray(src.rules) && src.rules.length
    ? src.rules.slice(0, 50).map(normalizeRule)
    : base.rules.map(normalizeRule);

  const rawLanguage = typeof src.language === 'string' ? src.language : '';
  const language = SUPPORTED_LANGUAGES.has(rawLanguage)
    ? rawLanguage
    : SUPPORTED_LANGUAGES.has(base.language)
      ? base.language
      : 'zh-CN';

  return {
    version: 1,
    language,
    theme: ['ink', 'paper', 'teal'].includes(src.theme) ? src.theme : 'ink',
    typography: {
      fontFamily: String(typography.fontFamily || base.typography.fontFamily).slice(0, 240),
      fontSize: clampNumber(typography.fontSize, 12, 36, base.typography.fontSize),
      lineHeight: clampNumber(typography.lineHeight, 1.2, 2.6, base.typography.lineHeight),
      letterSpacing: clampNumber(typography.letterSpacing, -1, 4, base.typography.letterSpacing),
      paragraphGap: clampNumber(typography.paragraphGap, 0, 40, base.typography.paragraphGap),
      pageWidth: clampNumber(typography.pageWidth, 480, 1200, base.typography.pageWidth),
      justify: typography.justify === true,
      typewriter: typography.typewriter === true,
      activeLine: typography.activeLine !== false,
    },
    appearance: {
      editorBg: String(appearance.editorBg || '').slice(0, 40),
      editorFg: String(appearance.editorFg || '').slice(0, 40),
    },
    annotations: {
      style: {
        fontFamily: String(annotationStyle.fontFamily || baseAnnoStyle.fontFamily || '').slice(0, 240),
        fontSize: clampNumber(annotationStyle.fontSize, 55, 140, baseAnnoStyle.fontSize ?? 82),
        lineHeight: clampNumber(annotationStyle.lineHeight, 1.1, 2.6, baseAnnoStyle.lineHeight ?? 1.6),
        letterSpacing: clampNumber(annotationStyle.letterSpacing, -1, 4, baseAnnoStyle.letterSpacing ?? 0),
        color: Object.prototype.hasOwnProperty.call(annotationStyle, 'color')
          ? normalizeColor(annotationStyle.color)
          : normalizeColor(baseAnnoStyle.color ?? '#c8402f'),
        background: Object.prototype.hasOwnProperty.call(annotationStyle, 'background')
          ? normalizeColor(annotationStyle.background)
          : normalizeColor(baseAnnoStyle.background ?? ''),
        italic: annotationStyle.italic === true,
      },
    },
    privacy: {
      autoLockMinutes: clampNumber(privacy.autoLockMinutes, 0, 240, base.privacy.autoLockMinutes),
      contentProtection: privacy.contentProtection === true,
      blurOnBlur: privacy.blurOnBlur === true,
      blurIdleMinutes: clampNumber(privacy.blurIdleMinutes, 0, 240, base.privacy.blurIdleMinutes),
      hideVaultRecents: privacy.hideVaultRecents === true,
    },
    writing: {
      author: String(writing.author || '').slice(0, 80),
    },
    fileAssociations: {
      md: associations.md !== false,
      markdown: associations.markdown === true,
      txt: associations.txt === true,
      code: associations.code === true,
      docx: associations.docx === true,
    },
    ui: {
      zoom: clampNumber(ui.zoom, 0.8, 1.6, 1),
      sidebar: ui.sidebar !== false,
      inspector: ui.inspector === true,
      inspectorTab: String(ui.inspectorTab || 'library').slice(0, 30),
      rightWidth: clampNumber(ui.rightWidth, 280, 720, 360),
    },
    dualCopies: {
      txt: dualCopies.txt === true,
      md: dualCopies.md === true,
    },
    editor: {
      spellcheck: src.editor && src.editor.spellcheck === true,
    },
    thesaurus: {
      floating: src.thesaurus ? src.thesaurus.floating !== false : true,
      shortcut:
        shortcutApi.normalizeShortcut(src.thesaurus?.shortcut) ||
        shortcutApi.normalizeShortcut(base.thesaurus?.shortcut) ||
        shortcutApi.DEFAULT_SHORTCUT,
      zhPackId: String(src.thesaurus?.zhPackId || 'cemo-zh').slice(0, 80),
      enPackId: String(src.thesaurus?.enPackId || 'wordnet').slice(0, 80),
    },
    namer: {
      culture: typeof namer.culture === 'string' ? namer.culture.slice(0, 20) : '',
      style: typeof namer.style === 'string' ? namer.style.slice(0, 30) : '',
      category: ['person', 'place', 'org', 'item'].includes(namer.category) ? namer.category : 'person',
      gender: ['m', 'f', 'any'].includes(namer.gender) ? namer.gender : 'any',
      temperament: ['gentle', 'cool', 'literary', 'spirited', 'bright', 'steady'].includes(namer.temperament)
        ? namer.temperament
        : '',
      avoidExisting: namer.avoidExisting !== false,
      showHelp: namer.showHelp === true,
    },
    trash: {
      retentionDays: clampNumber(trash.retentionDays, 1, 3650, base.trash?.retentionDays ?? 30),
      maxItems: clampNumber(trash.maxItems, 1, 1000, base.trash?.maxItems ?? 100),
    },
    backup: {
      keepGenerations: clampNumber(backup.keepGenerations, 1, 100, base.backup?.keepGenerations ?? 3),
      reminderDays: clampNumber(backup.reminderDays, 1, 365, base.backup?.reminderDays ?? 7),
      locations: Array.isArray(backup.locations)
        ? [...new Set(backup.locations.filter((value) => typeof value === 'string' && value.trim()).map((value) => value.trim()))].slice(0, 20)
        : [],
    },
    storage: {
      
      metaPath: typeof storage.metaPath === 'string' ? storage.metaPath.trim().slice(0, 400) : '',
    },
    updates: {
      autoCheck: updates.autoCheck !== false,
    },
    rules,
  };
}

function createSettingsStore(app) {
  const dir = app.getPath('userData');
  const settingsFile = path.join(dir, 'settings.json');
  const recentsFile = path.join(dir, 'recents.json');
  let cached = null;

  async function load() {
    if (cached) return cached;
    const saved = await readJson(settingsFile, null);
    cached = normalizeSettings(saved || {});
    return cached;
  }

  async function save(input) {
    cached = normalizeSettings(input);
    await writeJsonAtomic(settingsFile, cached);
    return cached;
  }

  async function getRecents() {
    const list = await readJson(recentsFile, []);
    if (!Array.isArray(list)) return [];
    return list
      .filter((item) => item && typeof item.path === 'string')
      .slice(0, 12);
  }

  async function addRecent({ path: workspacePath, type, name }) {
    const settings = await load();
    if (type === 'vault' && settings.privacy.hideVaultRecents) return;
    const list = await getRecents();
    const next = [
      { path: workspacePath, type, name, openedAt: Date.now() },
      ...list.filter((item) => item.path !== workspacePath),
    ].slice(0, 12);
    await writeJsonAtomic(recentsFile, next);
  }

  async function removeRecent(workspacePath) {
    const list = await getRecents();
    await writeJsonAtomic(
      recentsFile,
      list.filter((item) => item.path !== workspacePath)
    );
  }

  async function clearRecents() {
    await writeJsonAtomic(recentsFile, []);
  }

  return {
    defaults: () => normalizeSettings({}),
    load,
    save,
    getRecents,
    addRecent,
    removeRecent,
    clearRecents,
    presets: DEFAULTS.rulePresets,
  };
}

module.exports = { createSettingsStore, normalizeSettings };
