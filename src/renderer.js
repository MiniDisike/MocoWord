'use strict';



const bridge = window.ink;
const textTools = window.InkTextTools || null;
const nameGen = window.InkNameGen || null;
const annotationApi = window.InkAnnotations || null;
const shortcutApi = window.InkShortcut || null;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));


const i18n = window.InkI18n || null;
if (i18n) {
  try {
    i18n.setLocale(bridge.initialLocale || 'zh-CN');
  } catch (_) {
    
  }
}

function tr(value) {
  return i18n && typeof value === 'string' ? i18n.t(value) : value;
}

function hasTranslatableSource(value) {
  return typeof value === 'string' && /[\u3400-\u9fff\uf900-\ufaff\uff01-\uff5e\u3000-\u303f]/.test(value);
}

const I18N_ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
const domTextNodes = new Map();    
const domTextElements = new Map(); 
const domFormatElements = new Map(); 
const domAttrRecords = new Map();  

function trFormat(key, args = []) {
  if (!i18n) {
    return String(key).replace(/\{(\d+)\}/g, (match, index) => {
      const value = args[Number(index)];
      return value === undefined || value === null ? match : String(value);
    });
  }
  return i18n.t(key, args);
}


function setFormatText(el, key, args = []) {
  if (!el) return el;
  domTextElements.delete(el);
  const list = Array.isArray(args) ? args : [args];
  el.textContent = trFormat(key, list);
  domFormatElements.set(el, { key, args: list });
  return el;
}


function setRawText(el, value) {
  if (!el) return el;
  domTextElements.delete(el);
  domFormatElements.delete(el);
  el.textContent = value === null || value === undefined ? '' : String(value);
  return el;
}

function recordAttr(el, attr, source) {
  let map = domAttrRecords.get(el);
  if (!map) {
    map = {};
    domAttrRecords.set(el, map);
  }
  map[attr] = source;
}

function setAttr(el, attr, value) {
  if (!el) return el;
  if (value === null || value === undefined) {
    el.removeAttribute(attr);
    const map = domAttrRecords.get(el);
    if (map) delete map[attr];
    return el;
  }
  const src = String(value);
  const map = domAttrRecords.get(el);
  if (I18N_ATTRS.includes(attr) && hasTranslatableSource(src)) {
    recordAttr(el, attr, src);
    el.setAttribute(attr, tr(src));
  } else {
    if (map) delete map[attr];
    el.setAttribute(attr, src);
  }
  return el;
}

function setText(el, value) {
  if (!el) return el;
  domFormatElements.delete(el);
  const src = value === null || value === undefined ? '' : String(value);
  if (hasTranslatableSource(src)) {
    domTextElements.set(el, src);
    el.textContent = tr(src);
  } else {
    domTextElements.delete(el);
    el.textContent = src;
  }
  return el;
}

function isRawHtmlTarget(el) {
  if (!el || !el.matches) return false;
  return el.matches('.preview-book, .anno-preview-body, .cm-editor, .cm-content, .cm-scroller, textarea, [data-raw-html]');
}

function localizeSubtree(root) {
  if (!root || typeof document === 'undefined') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('script, style, svg, symbol, textarea, code, pre, .no-i18n, .anno-preview-body, .preview-book, [data-raw-html]')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const raw = node.nodeValue;
    if (!hasTranslatableSource(raw)) continue;
    if (!domTextNodes.has(node)) domTextNodes.set(node, raw);
    const out = tr(domTextNodes.get(node));
    if (out !== raw) node.nodeValue = out;
  }
  const collect = [];
  if (root.nodeType === 1 && root.matches && root.matches('[title], [placeholder], [aria-label], [alt]')) collect.push(root);
  if (root.querySelectorAll) collect.push(...root.querySelectorAll('[title], [placeholder], [aria-label], [alt]'));
  for (const el of collect) {
    if (el.closest && el.closest('svg, script, style, .no-i18n')) continue;
    for (const attr of I18N_ATTRS) {
      if (!el.hasAttribute(attr)) continue;
      const raw = el.getAttribute(attr);
      if (!hasTranslatableSource(raw)) continue;
      if (!domAttrRecords.get(el) || !domAttrRecords.get(el)[attr]) recordAttr(el, attr, raw);
      const out = tr(domAttrRecords.get(el)[attr]);
      if (out !== raw) el.setAttribute(attr, out);
    }
  }
}

function setHTML(el, html) {
  if (!el) return el;
  const value = html === null || html === undefined ? '' : String(html);
  if (isRawHtmlTarget(el)) {
    el.innerHTML = value;
    return el;
  }
  el.innerHTML = value;
  localizeSubtree(el);
  return el;
}

function refreshDomTranslations() {
  if (i18n) {
    const meta = i18n.getMeta();
    document.documentElement.lang = i18n.getLocale();
    document.documentElement.dir = (meta && meta.dir) || 'ltr';
    document.title = (meta && meta.productName) || 'MoCoWord';
  }
  for (const [node, src] of domTextNodes) {
    if (!node.isConnected) {
      domTextNodes.delete(node);
      continue;
    }
    const out = tr(src);
    if (out !== node.nodeValue) node.nodeValue = out;
  }
  for (const [el, src] of domTextElements) {
    if (!el.isConnected) {
      domTextElements.delete(el);
      continue;
    }
    const out = tr(src);
    if (out !== el.textContent) el.textContent = out;
  }
  for (const [el, record] of domFormatElements) {
    if (!el.isConnected) {
      domFormatElements.delete(el);
      continue;
    }
    const out = trFormat(record.key, record.args);
    if (out !== el.textContent) el.textContent = out;
    if (el.classList.contains('term-scope-badge')) el.title = out;
  }
  for (const [el, attrs] of domAttrRecords) {
    if (!el.isConnected) {
      domAttrRecords.delete(el);
      continue;
    }
    for (const [attr, src] of Object.entries(attrs)) {
      const out = tr(src);
      if (el.getAttribute(attr) !== out) el.setAttribute(attr, out);
    }
  }
  updateCreditsBrand();
}

function updateCreditsBrand() {
  const el = document.getElementById('app-credits-brand');
  if (!el) return;
  const code = i18n && typeof i18n.getLocale === 'function' ? String(i18n.getLocale() || '') : 'zh-CN';
  const brand = /^zh(-|$)/i.test(code) ? '墨Co Word' : 'MocoWord';
  if (el.textContent !== brand) el.textContent = brand;
}

if (i18n) {
  localizeSubtree(document.body);
  refreshDomTranslations();
}

const state = {
  settings: null,
  shortcutRecording: false,
  presets: [],
  version: '',
  recents: [],
  metaRoot: '',
  metaDefaultRoot: '',
  workspace: null,
  docs: {},
  tree: [],
  volumes: [],
  researchDocs: [],
  notes: [],
  library: { entities: [], mentions: [] },
  tabs: [],
  activeId: null,
  editor: null,
  currentResearchDocId: null,
  libraryMode: 'dictionary',
  librarySearch: '',
  typeFilter: '',
  selectedEntities: new Set(),
  termEditor: null,
  selectionInfo: null,
  search: { query: '', offset: 0, total: 0, hits: [], loading: false, elapsed: 0 },
  note: { activeId: null, search: '', dirty: false, fullContent: '', sourceDocId: null },
  thesaurus: {
    open: false,
    word: '',
    from: 0,
    to: 0,
    docId: null,
    result: null,
    activeTab: 'synonyms',
    activeIndex: 0,
    loading: false,
    x: 0,
    y: 0,
    anchor: null,
  },
  reader: {
    open: false,
    docId: null,
    tocOpen: true,
    query: '',
    theme: 'dark',
    size: 17,
    token: 0,
    headings: [],
    selection: '',
  },
  accessWatch: { root: '', count: 0, lastAt: 0, watching: false },
  assetVersion: 0,
  thesaurusPacks: [],
  activeZhPack: 'cemo-zh',
  activeEnPack: 'wordnet',
  namer: {
    active: false,
    api: null,
    options: null,
    items: [],
    seen: new Set(),
    saved: new Set(),
    lastSurname: '',
    lastSurnameCulture: '',
    helpLine: null,
  },
  sessionStart: Date.now(),
  lastActivity: Date.now(),
  saveTimers: new Map(),
  settingsTimer: null,
  noteTimer: null,
  outlineTimer: null,
  searchTimer: null,
  idleTimer: null,
  collapsedFolders: new Set(),
  showMdSymbols: (() => {
    try {
      return localStorage.getItem('ink-show-md-symbols') === '1';
    } catch (_) {
      return false;
    }
  })(),
  formatCollapsed: (() => {
    try {
      return localStorage.getItem('ink-format-collapsed') === '1';
    } catch (_) {
      return false;
    }
  })(),
  sourceMode: (() => {
    try {
      return localStorage.getItem('ink-source-mode') === '1';
    } catch (_) {
      return false;
    }
  })(),
  vaultLocked: false,
  pendingVault: null,
  pendingOpenFiles: null,
  queuedOpenFiles: null,
  modalStack: [],
  contextMenuOpen: false,
  suppressChange: false,
  lastExportPath: '',
  currentSide: 'files',
  chapterSelectedId: null,
  chapterSort: (() => {
    try {
      const saved = JSON.parse(localStorage.getItem('ink-chapter-sort') || 'null');
      if (saved && ['manual', 'title', 'updated', 'created'].includes(saved.by)) {
        return { by: saved.by, dir: saved.dir === 'desc' ? 'desc' : 'asc' };
      }
    } catch (_) {
      
    }
    return { by: 'manual', dir: 'asc' };
  })(),
  chapterDrag: null,
  chapterDrop: null,
  trash: { items: [], loading: false, query: '', type: '' },
  recovery: { timer: null, inflight: false, checking: false, dismissed: false, written: new Map() },
  external: { queue: [], active: false, seen: new Set(), manifestNotifiedAt: 0 },
  export: { jobId: null, progress: null, cancelRequested: false },
  assets: { stats: null },
  readOnly: false,
  backupReminderShown: false,
  annotationMode: false,
  annotationPicker: { open: false, target: '', annotationId: '', at: 0, to: 0, docId: '', query: '', activeIndex: 0, items: [] },
  annotationPopup: {
    open: false,
    id: null,
    docId: null,
    draft: null,
    dirty: false,
    timer: null,
    lastText: '',
    composing: false,
    readOnly: false,
    drawing: null,
    refs: null,
  },
};

let activeImportDialog = null;
let lastImportDir = '';

try {
  state.collapsedFolders = new Set(JSON.parse(localStorage.getItem('ink-collapsed-folders') || '[]'));
} catch (_) {
  state.collapsedFolders = new Set();
}



function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') setText(el, value);
    else if (key === 'html') setHTML(el, value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (['checked', 'disabled', 'hidden', 'selected', 'readOnly'].includes(key)) {
      el[key] = Boolean(value);
    } else if (key === 'value') {
      el.value = value;
    } else if (I18N_ATTRS.includes(key) && typeof value === 'string') {
      setAttr(el, key, value);
    } else {
      el.setAttribute(key, value);
    }
  }
  const append = (child) => {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) child.forEach(append);
    else if (child instanceof Node) el.appendChild(child);
    else {
      const src = String(child);
      if (hasTranslatableSource(src)) {
        const node = document.createTextNode(tr(src));
        domTextNodes.set(node, src);
        el.appendChild(node);
      } else {
        el.appendChild(document.createTextNode(src));
      }
    }
  };
  children.forEach(append);
  return el;
}

function icon(name, extraClass = '') {
  return `<svg class="icon ${extraClass}"><use href="#i-${name}"></use></svg>`;
}


function attachPasswordEye(input) {
  const button = h('button', {
    class: 'icon-btn tiny password-eye',
    type: 'button',
    'aria-pressed': 'false',
  });
  const paint = () => {
    const visible = input.type === 'text';
    button.innerHTML = icon(visible ? 'eye-off' : 'eye');
    setAttr(button, 'title', visible ? '隐藏密码' : '显示密码');
    setAttr(button, 'aria-label', visible ? '隐藏密码' : '显示密码');
    button.setAttribute('aria-pressed', String(visible));
  };
  button.addEventListener('click', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
    paint();
    input.focus();
  });
  paint();
  return button;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function debounce(fn, wait) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

function formatCount(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  try {
    return n.toLocaleString(i18n ? i18n.getLocale() : 'zh-CN');
  } catch (_) {
    return n.toLocaleString('zh-CN');
  }
}

function nowLabel() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
    d.getMinutes()
  )}`;
}

function formatAge(iso) {
  if (!iso) return '从未';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '未知';
  const diff = Date.now() - time;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  return `${Math.floor(diff / 86400000)} 天前`;
}

function countWords(text) {
  const body = annotationApi ? annotationApi.stripAnnotations(String(text || '')) : String(text || '');
  const src = body
    .replace(/<!--\s*ink:[\s\S]*?-->/g, '')
    .replace(/[#>*_`~\-[\]()]/g, '');
  const cjk = src.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g);
  const words = src.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g);
  return (cjk ? cjk.length : 0) + (words ? words.length : 0);
}

// 打开文档时先按 manifest 字数立即显示；精确字数在首帧之后补算，
// 这样大文档打开路径里不必同步扫描全文多次。
function setTabWordCount(tab, count) {
  if (!tab) return;
  const value = Math.max(0, Math.round(Number(count) || 0));
  tab.savedWordCount = value;
  tab.wordCountContent = tab.savedContent;
  tab.wordCountValue = value;
}

function scheduleTabWordCountRefresh(tab) {
  if (!tab || tab.wordCountPending) return;
  tab.wordCountPending = true;
  const run = () => {
    tab.wordCountPending = false;
    if (!state.tabs.includes(tab)) return;
    const value = countWords(tab.content);
    tab.wordCountContent = tab.content;
    tab.wordCountValue = value;
    if (!tab.dirty) tab.savedWordCount = value;
    if (state.activeId !== tab.docId) return;
    const el = $('#status-count');
    if (el) setText(el, `${formatCount(value)} 字`);
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => setTimeout(run, 0));
  } else {
    setTimeout(run, 0);
  }
}

function wordCountForTab(tab) {
  if (!tab) return 0;
  if (tab.wordCountContent === tab.content && typeof tab.wordCountValue === 'number') {
    return tab.wordCountValue;
  }
  if (!tab.dirty && typeof tab.savedWordCount === 'number') {
    scheduleTabWordCountRefresh(tab);
    return tab.savedWordCount;
  }
  const value = countWords(tab.content);
  tab.wordCountContent = tab.content;
  tab.wordCountValue = value;
  return value;
}

function activeTab() {
  return state.tabs.find((tab) => tab.docId === state.activeId) || null;
}

function activeDoc() {
  return state.activeId ? state.docs[state.activeId] : null;
}

function docById(docId) {
  return state.docs[docId] || null;
}

function currentResearchDoc() {
  if (state.currentResearchDocId && state.docs[state.currentResearchDocId]) {
    return state.docs[state.currentResearchDocId];
  }
  if (state.workspace?.defaultResearchDocId) {
    return state.docs[state.workspace.defaultResearchDocId] || null;
  }
  return state.researchDocs[0] ? docById(state.researchDocs[0].docId) : null;
}

function toast(message, options = {}) {
  const root = $('#toast-root');
  const node = h('div', { class: `toast ${options.type || ''}` }, message);
  if (options.actionLabel && typeof options.onAction === 'function') {
    const action = h('button', { class: 'toast-action', type: 'button' }, options.actionLabel);
    action.addEventListener('click', () => {
      options.onAction();
      node.remove();
    });
    node.appendChild(action);
  }
  root.appendChild(node);
  const duration = options.duration ?? 3800;
  if (duration > 0) setTimeout(() => node.remove(), duration);
}


function absolutePathFor(relativePath) {
  const root = String(state.workspace?.root || '').replace(/[\\/]+$/, '');
  if (!root) return String(relativePath || '');
  if (state.workspace?.type === 'vault') return root;
  const rel = String(relativePath || '').replace(/\//g, '\\');
  return rel ? `${root}\\${rel}` : root;
}

function copyText(text) {
  const value = String(text ?? '');
  
  if (bridge && typeof bridge.writeClipboard === 'function') {
    Promise.resolve(bridge.writeClipboard(value)).then(
      (result) => {
        if (result && result.error) {
          toast('复制失败', { type: 'error' });
          return;
        }
        toast('已复制', { type: 'success', duration: 1600 });
      },
      () => toast('复制失败', { type: 'error' })
    );
    return;
  }
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(value).then(
      () => toast('已复制', { type: 'success', duration: 1600 }),
      () => toast('复制失败', { type: 'error' })
    );
  } else {
    toast('当前环境不支持剪贴板', { type: 'error' });
  }
}

function copyRichText(text, html, successMessage = '已复制') {
  const value = String(text ?? '');
  const markup = typeof html === 'string' ? html : '';
  if (bridge && typeof bridge.writeClipboard === 'function') {
    Promise.resolve(bridge.writeClipboard(markup ? { text: value, html: markup } : value)).then(
      (result) => {
        if (result && result.error) {
          toast('复制失败', { type: 'error' });
          return;
        }
        toast(successMessage, { type: 'success', duration: 1800 });
      },
      () => toast('复制失败', { type: 'error' })
    );
    return;
  }
  if (markup && navigator.clipboard?.write && typeof ClipboardItem === 'function') {
    try {
      const item = new ClipboardItem({
        'text/plain': new Blob([value], { type: 'text/plain' }),
        'text/html': new Blob([markup], { type: 'text/html' }),
      });
      navigator.clipboard.write([item]).then(
        () => toast(successMessage, { type: 'success', duration: 1800 }),
        () => copyText(value)
      );
      return;
    } catch (_) {

    }
  }
  copyText(value);
}

function copyFormattedText() {
  const tab = activeTab();
  if (!tab) return;
  const api = window.InkRichCopy;
  const layer = window.InkStyleLayer;
  if (!api || typeof api.buildFormattedClipboard !== 'function' || !layer) {
    toast('当前环境不支持复制全部格式', { type: 'error' });
    return;
  }
  const selection = state.editor?.getSelection?.();
  const from = selection && selection.to > selection.from ? selection.from : undefined;
  const to = selection && selection.to > selection.from ? selection.to : undefined;
  let payload;
  try {
    payload = api.buildFormattedClipboard(
      { content: tab.content || '', styles: tab.styles || [], from, to },
      { layer, annotations: annotationApi }
    );
  } catch (err) {
    toast(`复制失败：${err.message}`, { type: 'error' });
    return;
  }
  if (!payload.text) {
    toast('没有可复制的内容', { type: 'info' });
    return;
  }
  copyRichText(
    payload.text,
    payload.html,
    payload.selected ? '已复制所选内容的全部格式' : '已复制全部格式'
  );
}

function saveCollapsed() {
  localStorage.setItem('ink-collapsed-folders', JSON.stringify([...state.collapsedFolders]));
}

function scheduleSettingsSave() {
  clearTimeout(state.settingsTimer);
  state.settingsTimer = setTimeout(() => {
    if (!state.settings) return;
    bridge.saveSettings(state.settings).catch(() => {});
  }, 500);
}



function resolvedColor(varName) {
  const value = getComputedStyle(document.body).getPropertyValue(varName).trim();
  if (/^#[0-9a-f]{3,8}$/i.test(value)) return value;
  const rgb = value.match(/\d+/g);
  if (rgb && rgb.length >= 3) {
    return `#${rgb
      .slice(0, 3)
      .map((n) => Number(n).toString(16).padStart(2, '0'))
      .join('')}`;
  }
  return '#000000';
}

function applyTheme() {
  if (!state.settings) return;
  document.body.dataset.theme = state.settings.theme || 'ink';
  $$('#theme-grid .theme-card').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeChoice === state.settings.theme);
  });
  requestAnimationFrame(() => {
    const bg = resolvedColor('--bg');
    const symbol = resolvedColor('--text-2');
    bridge.setTitlebar({ color: bg, symbolColor: symbol }).catch(() => {});
    // 双 rAF 等首帧（已应用主题的启动遮罩）真正绘制后再让主进程显示窗口，
    // 避免 Electron 在页面尚未绘制时提前 show 出默认底色。
    requestAnimationFrame(signalRendererFirstFrame);
  });
  // 窗口在 show 之前处于隐藏状态，Chromium 可能暂停 rAF；用定时器兜底通知主进程，
  // 此时主题与 body[data-theme] 已同步应用，原生背景也已是对应主题色。
  setTimeout(signalRendererFirstFrame, 0);
}

let firstFrameSignaled = false;

function signalRendererFirstFrame() {
  if (firstFrameSignaled) return;
  firstFrameSignaled = true;
  try {
    Promise.resolve(bridge.signalFirstFrame?.()).catch(() => {});
  } catch (_) {
    
  }
}

function applyTypography() {
  if (!state.settings) return;
  const t = state.settings.typography;
  const root = document.documentElement;
  root.style.setProperty('--editor-font', t.fontFamily);
  root.style.setProperty('--editor-size', `${t.fontSize}px`);
  root.style.setProperty('--editor-line-height', String(t.lineHeight));
  root.style.setProperty('--editor-letter', `${t.letterSpacing}px`);
  root.style.setProperty('--para-gap', `${t.paragraphGap}px`);
  root.style.setProperty('--page-width', `${t.pageWidth}px`);
  root.style.setProperty('--editor-align', t.justify ? 'justify' : 'left');
  if (!t.activeLine) root.style.setProperty('--active-line', 'transparent');
  else root.style.removeProperty('--active-line');
  if (state.settings.appearance.editorBg) {
    root.style.setProperty('--editor-bg', state.settings.appearance.editorBg);
  } else {
    root.style.removeProperty('--editor-bg');
  }
  if (state.settings.appearance.editorFg) {
    root.style.setProperty('--editor-fg', state.settings.appearance.editorFg);
  } else {
    root.style.removeProperty('--editor-fg');
  }
  const anno = state.settings.annotations?.style || {};
  const annoColor = annotationApi ? annotationApi.normalizeColor(anno.color) || annotationApi.DEFAULT_COLOR : '#c8402f';
  const annoBg = annotationApi ? annotationApi.normalizeColor(anno.background) || 'var(--panel-2)' : 'var(--panel-2)';
  root.style.setProperty('--anno-font', anno.fontFamily || t.fontFamily);
  root.style.setProperty('--anno-scale', String(Math.max(0.4, (Number(anno.fontSize) || 82) / 100)));
  root.style.setProperty('--anno-line-height', String(Number(anno.lineHeight) || 1.6));
  root.style.setProperty('--anno-letter', `${Number(anno.letterSpacing) || 0}px`);
  root.style.setProperty('--anno-color', annoColor);
  root.style.setProperty('--anno-bg', annoBg);
  root.style.setProperty('--anno-italic', anno.italic ? 'italic' : 'normal');
  if (state.editor) {
    state.editor.setTypewriter(t.typewriter === true);
    state.editor.setRules(validRules());
    state.editor.refreshAnnotations();
  }
  syncAppearanceControls();
}

function currentThesaurusShortcut() {
  const raw = state.settings?.thesaurus?.shortcut;
  if (shortcutApi) return shortcutApi.formatShortcut(raw, shortcutApi.DEFAULT_SHORTCUT);
  return 'Ctrl+Q';
}

function updateThesaurusShortcutButton() {
  const btn = $('#btn-thesaurus-shortcut');
  if (!btn) return;
  const recording = state.shortcutRecording === true;
  btn.classList.toggle('recording', recording);
  setAttr(btn, 'title', recording ? '正在录制快捷键，按 Esc 取消' : '点击后按下新的快捷键');
  setText(btn, recording ? '请按快捷键…' : currentThesaurusShortcut());
}

function setShortcutRecording(active) {
  const next = active === true;
  if ((state.shortcutRecording === true) === next) return;
  state.shortcutRecording = next;
  updateThesaurusShortcutButton();
  try {
    if (bridge && typeof bridge.setShortcutRecording === 'function') {
      Promise.resolve(bridge.setShortcutRecording(next)).catch(() => {});
    }
  } catch (_) {

  }
}

function cancelShortcutRecording() {
  if (state.shortcutRecording !== true) return;
  setShortcutRecording(false);
}

function startShortcutRecording() {
  if (!state.settings || state.shortcutRecording) return;
  setShortcutRecording(true);
  toast('请按下 2 键或 3 键组合，按 Esc 取消', { type: 'info', duration: 2600 });
}

function syncAppearanceControls() {
  if (!state.settings) return;
  updateThesaurusShortcutButton();
  const t = state.settings.typography;
  const setValue = (selector, value) => {
    const node = $(selector);
    if (node && document.activeElement !== node) node.value = value;
  };
  setValue('#set-font', t.fontFamily);
  setValue('#set-size', t.fontSize);
  setValue('#set-line', t.lineHeight);
  setValue('#set-letter', t.letterSpacing);
  setValue('#set-gap', t.paragraphGap);
  setValue('#set-width', t.pageWidth);
  setValue('#set-zoom', Math.round((state.settings.ui.zoom || 1) * 100));
  setText($('#out-size'), t.fontSize);
  setText($('#out-line'), Number(t.lineHeight).toFixed(2).replace(/0$/, ''));
  setText($('#out-letter'), Number(t.letterSpacing).toFixed(1).replace('.0', ''));
  setText($('#out-gap'), t.paragraphGap);
  setText($('#out-width'), t.pageWidth);
  setText($('#out-zoom'), Math.round((state.settings.ui.zoom || 1) * 100));
  $('#set-justify').checked = t.justify === true;
  $('#set-typewriter').checked = t.typewriter === true;
  $('#set-active-line').checked = t.activeLine !== false;
  const thesaurusFloat = $('#set-thesaurus-floating');
  if (thesaurusFloat) thesaurusFloat.checked = state.settings.thesaurus?.floating !== false;
  $('#set-bg').value = state.settings.appearance.editorBg || resolvedColor('--editor-bg');
  $('#set-fg').value = state.settings.appearance.editorFg || resolvedColor('--editor-fg');
  const anno = state.settings.annotations?.style || {};
  setValue('#set-anno-font', anno.fontFamily || '');
  setValue('#set-anno-size', anno.fontSize ?? 82);
  setValue('#set-anno-line', anno.lineHeight ?? 1.6);
  setValue('#set-anno-letter', anno.letterSpacing ?? 0);
  setText($('#out-anno-size'), anno.fontSize ?? 82);
  setText($('#out-anno-line'), Number(anno.lineHeight ?? 1.6).toFixed(2).replace(/0$/, ''));
  setText($('#out-anno-letter'), Number(anno.letterSpacing ?? 0).toFixed(1).replace('.0', ''));
  const annoItalic = $('#set-anno-italic');
  if (annoItalic) annoItalic.checked = anno.italic === true;
  const annoColor = $('#set-anno-color');
  if (annoColor) {
    annoColor.value = (annotationApi && annotationApi.normalizeColor(anno.color)) || (annotationApi ? annotationApi.DEFAULT_COLOR : '#c8402f');
  }
  const annoBg = $('#set-anno-bg');
  if (annoBg) {
    annoBg.value = (annotationApi && annotationApi.normalizeColor(anno.background)) || resolvedColor('--panel-2');
  }
  const auto = $('#set-autolock');
  if (auto) auto.value = String(state.settings.privacy.autoLockMinutes);
  const author = $('#set-author');
  if (author && document.activeElement !== author) author.value = state.settings.writing.author || '';
  $('#set-content-protection').checked = state.settings.privacy.contentProtection === true;
  $('#set-blur').checked = state.settings.privacy.blurOnBlur === true;
  const blurIdle = $('#set-blur-idle');
  if (blurIdle) blurIdle.value = String(Number(state.settings.privacy.blurIdleMinutes) || 0);
  $('#set-hide-vault-recents').checked = state.settings.privacy.hideVaultRecents === true;
  const assoc = state.settings.fileAssociations || {};
  const assocRows = [
    ['#assoc-md', 'md'],
    ['#assoc-markdown', 'markdown'],
    ['#assoc-txt', 'txt'],
    ['#assoc-code', 'code'],
    ['#assoc-docx', 'docx'],
  ];
  for (const [selector, key] of assocRows) {
    const node = $(selector);
    if (node) {
      node.checked = assoc[key] === true;
      node.disabled = bridge.platform !== 'win32';
    }
  }
  const defaultAppsBtn = $('#btn-open-default-apps');
  if (defaultAppsBtn) defaultAppsBtn.disabled = bridge.platform !== 'win32';
  const metaPath = $('#set-meta-path');
  if (metaPath && document.activeElement !== metaPath) {
    metaPath.value = state.metaRoot || state.settings.storage?.metaPath || state.metaDefaultRoot || '';
    metaPath.title = metaPath.value;
  }
  const resetMetaBtn = $('#btn-reset-meta-path');
  if (resetMetaBtn) resetMetaBtn.disabled = !state.settings.storage?.metaPath;
  const autoUpdate = $('#set-auto-update');
  if (autoUpdate) autoUpdate.checked = state.settings.updates?.autoCheck !== false;
  if (!state.settings.dualCopies) state.settings.dualCopies = { txt: false, md: false };
  const dualTxt = $('#dual-txt');
  const dualMd = $('#dual-md');
  if (dualTxt) dualTxt.checked = state.settings.dualCopies.txt === true;
  if (dualMd) dualMd.checked = state.settings.dualCopies.md === true;
  setText($('#update-current-version'), state.version || '');
  setText($('#app-version'), state.version || '');
}


function setUpdateStatus(text, tone) {
  const node = $('#update-status');
  if (!node) return;
  setText(node, text || '');
  node.classList.toggle('update-available', tone === 'available');
}

async function checkForUpdates() {
  const btn = $('#btn-check-update');
  if (btn) btn.disabled = true;
  setUpdateStatus('正在检查更新…');
  try {
    const result = await bridge.checkForUpdates();
    if (!result || !result.ok) {
      setUpdateStatus(`检查失败：${result?.message || result?.error || '网络不可用'}`);
      return;
    }
    if (result.pending && result.pending.version) {
      showUpdateReady(result.pending.version);
      return;
    }
    if (!result.available) {
      setUpdateStatus(`已是最新版本（v${result.currentVersion}）`);
      const install = $('#btn-install-update');
      if (install && install.dataset.mode !== 'install') install.hidden = true;
      return;
    }
    setUpdateStatus(`发现新版本 v${result.latestVersion}`, 'available');
    const install = $('#btn-install-update');
    if (install) {
      install.hidden = false;
      install.disabled = false;
      install.dataset.mode = 'download';
      setText(install, '下载并安装');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function showUpdateReady(version) {
  setUpdateStatus(`v${version} 已下载，重启后完成更新`, 'available');
  const install = $('#btn-install-update');
  if (install) {
    install.hidden = false;
    install.disabled = false;
    install.dataset.mode = 'install';
    setText(install, '重启并更新');
  }
}

async function restoreUpdateStatus() {
  try {
    const status = await bridge.updateStatus?.();
    if (status && status.ready && status.version) showUpdateReady(status.version);
  } catch (_) {
    
  }
}

async function downloadUpdate() {
  const btn = $('#btn-install-update');
  if (btn) btn.disabled = true;
  setUpdateStatus('正在下载更新…');
  try {
    const result = await bridge.downloadUpdate();
    if (!result || !result.ok) {
      setUpdateStatus(`更新失败：${result?.message || result?.error || '未知错误'}`);
      if (btn) btn.disabled = false;
      return;
    }
    if (result.upToDate) {
      setUpdateStatus('已是最新版本');
      return;
    }
    setUpdateStatus(`v${result.version} 已下载，重启后完成更新`);
    if (btn) {
      btn.dataset.mode = 'install';
      btn.disabled = false;
      setText(btn, '重启并更新');
    }
  } catch (err) {
    setUpdateStatus(`更新失败：${err?.message || err}`);
    if (btn) btn.disabled = false;
  }
}

async function installUpdate() {
  const ok = await confirmModal({
    title: '重启并更新？',
    message: 'MoCoWord会关闭并自动重启完成更新，未保存的内容会先保存。',
    confirmText: '重启并更新',
  });
  if (!ok) return;
  const result = await bridge.installUpdate();
  if (!result || !result.ok) setUpdateStatus(`更新失败：${result?.message || result?.error || '未知错误'}`);
}

async function loadThesaurusPacks() {
  if (!state.editor) return;
  const data = await bridge.thesaurusPacks();
  if (data.error) return;
  state.thesaurusPacks = data.packs || [];
  state.activeZhPack = data.activeZh || 'cemo-zh';
  state.activeEnPack = data.activeEn || 'wordnet';
  renderThesaurusPacks();
}

function renderThesaurusPacks() {
  const select = $('#set-thesaurus-pack');
  if (!select) return;
  const packs = state.thesaurusPacks.filter((pack) => (pack.language || 'zh') === 'zh');
  if (!packs.some((pack) => pack.id === state.activeZhPack)) {
    packs.unshift({
      id: 'cemo-zh',
      name: '墨Co近义词词典',
      builtin: true,
      author: 'cocovs',
      version: '2.1',
      entryCount: 10807,
      curatedEntryCount: 1265,
      derivedEntryCount: 9542,
      relationCount: 6130,
      nearCount: 3702,
      idiomCount: 3196,
      derivedCloseCount: 34828,
      derivedNearCount: 33240,
      supplementedEntryCount: 2203,
      supplementedCloseCount: 9007,
      license: '墨Co近义词词典由 cocovs 制作',
    });
  }
  setHTML(select, '');
  for (const pack of packs) {
    select.appendChild(
      h(
        'option',
        { value: pack.id, selected: pack.id === state.activeZhPack },
        `${pack.name}${pack.builtin ? '（内置）' : ''} · ${formatCount(pack.entryCount || 0)} 条`
      )
    );
  }
  const active = packs.find((pack) => pack.id === state.activeZhPack) || packs[0];
  const info = $('#thesaurus-pack-info');
  if (info) {
    if (!active) {
      setText(info, '');
    } else {
      const parts = [
        tr(active.name || '墨Co近义词词典'),
        `v${active.version || '1.0'}`,
      ];
      if (active.author) parts.push(tr(`${active.author} 制作`));
      parts.push(tr(`${formatCount(active.entryCount || 0)} 个词`));
      parts.push(tr(`${formatCount(active.relationCount || 0)} 条贴切近义`));
      if (active.nearCount) parts.push(tr(`${formatCount(active.nearCount)} 条相近词`));
      parts.push(tr(`${formatCount(active.idiomCount || 0)} 条成语`));
      parts.push(tr(active.license || '未标注许可'));
      setText(info, parts.join(' · '));
    }
  }
  const remove = $('#btn-remove-pack');
  if (remove) {
    remove.disabled = !active || active.builtin === true || active.id === 'cemo-zh';
    setAttr(remove, 'title', remove.disabled ? '内置词库不可删除' : '删除这个外部词库（不影响内置）');
  }
}

function populateLanguageSelects() {
  if (!i18n) return;
  const locales = i18n.listLocales();
  for (const selector of ['#set-language', '#welcome-language']) {
    const select = $(selector);
    if (!select) continue;
    const previous = select.value;
    setHTML(select, '');
    for (const locale of locales) {
      const option = document.createElement('option');
      option.value = locale.code;
      option.textContent = locale.nativeName;
      select.appendChild(option);
    }
    if (previous) select.value = previous;
  }
  syncLanguageControls();
}

function syncLanguageControls() {
  if (!i18n) return;
  const code = i18n.getLocale();
  for (const selector of ['#set-language', '#welcome-language']) {
    const select = $(selector);
    if (select && select.value !== code) select.value = code;
  }
}

function updateWelcomeFoot() {
  const foot = $('#welcome-foot');
  if (!foot || !i18n) return;
  setText(foot, trFormat('墨Co v{0} · 本地优先 · 你的文字只属于你', [state.version || '']));
}

async function applyLanguage(code, { persist = true } = {}) {
  if (!i18n) return;
  const next = i18n.normalizeLocale(code);
  const changed = i18n.getLocale() !== next;
  i18n.setLocale(next);
  if (state.settings) state.settings.language = next;
  if (changed) {
    refreshDomTranslations();
    syncLanguageControls();
    updateWelcomeFoot();
    hideThesaurus();
    if (state.editor) {
      const selection = state.editor.getSelection?.();
      if (selection?.text) updateThesaurusPill(selection);
    }
    if (window.InkEditorI18n && typeof window.InkEditorI18n.refreshLocale === 'function') {
      try {
        window.InkEditorI18n.refreshLocale(next);
      } catch (_) {
        
      }
    }
    if (state.workspace) updateStatus();
    if (state.settings) syncAppearanceControls();
    if (typeof renderThesaurusPacks === 'function') renderThesaurusPacks();
    window.setTimeout(scrollActiveInspectorTab, 0);
  }
  if (persist && state.settings) {
    try {
      const saved = await bridge.saveSettings(state.settings);
      if (saved && saved.error) {
        toast(saved.message || '保存语言设置失败', { type: 'error' });
      } else if (saved && saved.language) {
        state.settings.language = saved.language;
        syncLanguageControls();
      }
    } catch (_) {
      
    }
  }
}

function applyUiZoomCss(zoom) {
  const value = Math.min(1.6, Math.max(0.5, Number(zoom) || 1));
  document.documentElement.style.setProperty('--ui-zoom', String(value));
}

function scrollActiveInspectorTab() {
  try {
    const active = document.querySelector('.inspector-tabs button.active');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  } catch (_) {
    
  }
}

function applySettings() {
  if (!state.settings) return;
  applyTheme();
  applyTypography();
  applyPrivacy();
  applyUiZoomCss(state.settings.ui.zoom || 1);
  bridge.setZoom(state.settings.ui.zoom || 1).catch(() => {});
  syncAppearanceControls();
  syncLanguageControls();
  renderRuleList();
  renderSecurity();
}

let activeSecureKeyboard = null;

function syncContentProtection() {
  if (!state.settings) return;
  
  const forced = Boolean(activeSecureKeyboard);
  const enabled = forced || state.settings.privacy?.contentProtection === true;
  bridge.setContentProtection(enabled).catch(() => {});
}

function applyPrivacy() {
  syncContentProtection();
}

function hideThesaurus() {
  $('#thesaurus-pill').hidden = true;
  $('#thesaurus-popover').hidden = true;
  state.thesaurus.open = false;
  state.selectionInfo = null;
}

function updateThesaurusPill(position) {
  const pill = $('#thesaurus-pill');
  if (!pill) return;
  if (state.thesaurus.open) {
    if (state.thesaurus.docId !== state.activeId) hideThesaurus();
    return;
  }
  const text = position?.text || '';
  const coords = position?.coords;
  const singleLine = text.length > 0 && !/[\n\r]/.test(text);
  
  const nearEligible = singleLine && text.length <= 30 && /[\u3400-\u9fffA-Za-z]/.test(text);
  
  const archiveEligible = singleLine && text.trim().length > 0 && text.length <= 120;
  const canAnnotate = activeDoc()?.type === 'chapter' && !state.readOnly && singleLine && text.trim().length > 0;
  if (!position || !state.activeId || state.vaultLocked || state.modalStack.length > 0 || !coords) {
    pill.hidden = true;
    state.selectionInfo = null;
    return;
  }
  
  
  const showSynonym = state.settings?.thesaurus?.floating !== false && nearEligible;
  
  const canArchive = activeDoc()?.type === 'chapter' && archiveEligible;
  if (!showSynonym && !canArchive && !canAnnotate) {
    pill.hidden = true;
    state.selectionInfo = null;
    return;
  }
  state.selectionInfo = {
    text,
    from: position.from,
    to: position.to,
    line: position.line,
    column: position.column,
    coords,
  };
  const synonymBtn = $('#thesaurus-pill-syn');
  const phraseBtn = $('#thesaurus-pill-phrase');
  const archiveBtn = $('#thesaurus-pill-archive');
  const annoBtn = $('#thesaurus-pill-anno');
  if (annoBtn) annoBtn.hidden = !canAnnotate;
  if (synonymBtn) synonymBtn.hidden = !showSynonym;
  if (phraseBtn) phraseBtn.hidden = !canArchive;
  if (archiveBtn) archiveBtn.hidden = !canArchive;
  pill.hidden = false;
  pill.dataset.word = text;
  const width = pill.offsetWidth || 0;
  const left = Math.max(10, Math.min(window.innerWidth - width - 10, coords.left));
  const editorTop = ($('#editor-host')?.getBoundingClientRect().top || 0) + 4;
  let top = coords.top - 34;
  
  if (top < editorTop) top = coords.bottom + 6;
  top = Math.max(8, Math.min(window.innerHeight - 30, top));
  pill.style.left = `${left}px`;
  pill.style.top = `${top}px`;
}


function repositionThesaurusPill() {
  const pill = $('#thesaurus-pill');
  if (!pill || pill.hidden) return;
  const selection = state.editor?.getSelection?.();
  if (selection?.text) updateThesaurusPill(selection);
  else pill.hidden = true;
}

async function openThesaurus(selection, anchor = null) {
  const word = String(selection?.text || '').trim();
  if (!word) return;
  if (word.length > 40) {
    toast('选中文字太长，近义词建议一次查一个词或短语', { type: 'error' });
    return;
  }
  if (!/[\u3400-\u9fffA-Za-z]/.test(word)) {
    toast('请选择一个词或短语', { type: 'error' });
    return;
  }
  const active = activeTab();
  if (!active) return;
  const coords = selection.coords || null;
  const x = coords?.left ?? anchor?.x ?? window.innerWidth / 2;
  const y = coords?.bottom ?? anchor?.y ?? window.innerHeight / 2;
  state.thesaurus = {
    ...state.thesaurus,
    open: true,
    word,
    from: selection.from,
    to: selection.to,
    docId: active.docId,
    result: null,
    activeTab: 'synonyms',
    activeIndex: 0,
    loading: true,
    x,
    y,
    anchor: coords || { left: x, top: y, right: x, bottom: y },
  };
  const popover = $('#thesaurus-popover');
  popover.hidden = false;
  setHTML(popover, `
    <div class="thesaurus-head">
      <div style="flex:1;min-width:0">
        <div class="thesaurus-word">${escapeHtml(word)}</div>
        <div class="thesaurus-sub">正在查本地词典…</div>
      </div>
      <button class="thesaurus-close" type="button" title="关闭">×</button>
    </div>
    <div class="thesaurus-loading">查词中</div>`);
  $('.thesaurus-close', popover).addEventListener('click', hideThesaurus);
  positionThesaurusPopover(state.thesaurus.anchor);
  const result = await bridge.thesaurusLookup(word);
  if (!state.thesaurus.open || state.thesaurus.word !== word) return;
  if (result.error) {
    state.thesaurus.loading = false;
    renderThesaurusError(result.message || '词典查询失败');
    return;
  }
  state.thesaurus.loading = false;
  state.thesaurus.result = result;
  if (!result.synonyms?.length && result.idioms?.length) state.thesaurus.activeTab = 'idioms';
  renderThesaurus();
}

function positionThesaurusPopover(anchor) {
  const popover = $('#thesaurus-popover');
  if (!popover) return;
  const margin = 10;
  const gap = 8;
  const width = Math.min(404, window.innerWidth - margin * 2);
  popover.style.width = `${width}px`;
  const rect = anchor || {
    left: window.innerWidth / 2,
    top: 100,
    right: window.innerWidth / 2,
    bottom: 120,
  };
  const left = Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin);
  const belowSpace = window.innerHeight - rect.bottom - gap - margin;
  const aboveSpace = rect.top - gap - margin;
  let top;
  let maxHeight;
  
  if (belowSpace >= 160 || belowSpace >= aboveSpace) {
    top = rect.bottom + gap;
    maxHeight = Math.min(560, Math.max(120, belowSpace));
  } else {
    maxHeight = Math.min(560, Math.max(120, aboveSpace));
    top = Math.max(margin, rect.top - maxHeight - gap);
  }
  if (top + maxHeight > window.innerHeight - margin) {
    maxHeight = Math.max(120, window.innerHeight - margin - top);
  }
  popover.style.maxHeight = `${maxHeight}px`;
  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

function thesaurusTabs(result) {
  const tabs = [];
  if (result.synonyms?.length) {
    tabs.push({
      id: 'synonyms',
      label: result.language === 'en' ? `Synonyms · ${result.synonyms.length}` : `近义词 · ${result.synonyms.length}`,
    });
  }
  if (result.idioms?.length) {
    tabs.push({
      id: 'idioms',
      label: result.language === 'en' ? `Idioms · ${result.idioms.length}` : `成语 · ${result.idioms.length}`,
    });
  }
  return tabs;
}

const THESAURUS_DIALECT_TAGS = new Set([
  '粤语', '吴语', '湘语', '闽南语', '客家话', '赣语', '西南官话', '东北话',
  '北京话', '中原官话', '江淮官话', '兰银官话', '晋语', '北方话',
]);

function thesaurusTagKind(tag) {
  if (tag === '古语' || tag === '文言' || tag === '雅词' || tag === '雅称') return 'archaic';
  if (tag === '方言' || THESAURUS_DIALECT_TAGS.has(tag)) return 'dialect';
  if (tag === '贬义') return 'pejorative';
  if (tag === '褒义') return 'commendatory';
  if (tag === '敬辞' || tag === '谦辞') return 'respect';
  if (tag === '书面' || tag === '比喻') return 'written';
  if (tag === '口语') return 'spoken';
  return 'plain';
}

function thesaurusTagChips(tags) {
  const list = Array.isArray(tags) ? tags.filter(Boolean) : [];
  if (!list.length) return [];
  const regions = list.filter((tag) => THESAURUS_DIALECT_TAGS.has(tag));
  const hasDialect = list.includes('方言');
  const chips = [];
  if (hasDialect) chips.push({ label: regions.length ? `方言 · ${regions.join('/')}` : '方言', kind: 'dialect' });
  for (const tag of list) {
    if (tag === '方言') continue;
    if (regions.includes(tag) && hasDialect) continue;
    chips.push({ label: tag, kind: thesaurusTagKind(tag) });
  }
  return chips;
}


function thesaurusSynonymGroups(result) {
  const items = Array.isArray(result?.synonyms) ? result.synonyms : [];
  if (!items.length) return [];
  if (Array.isArray(result.groups) && result.groups.length) {
    const byText = new Map(items.map((item) => [item.text, item]));
    const seen = new Set();
    const groups = [];
    for (const group of result.groups) {
      const close = [];
      const near = [];
      for (const raw of group.synonyms || []) {
        const item = byText.get(raw.text) || raw;
        if (!item || seen.has(item.text)) continue;
        seen.add(item.text);
        close.push(item);
      }
      for (const raw of group.near || []) {
        const item = byText.get(raw.text) || raw;
        if (!item || seen.has(item.text)) continue;
        seen.add(item.text);
        near.push(item);
      }
      if (close.length || near.length) {
        groups.push({
          gloss: group.gloss || '',
          pos: group.pos || '',
          reverse: group.reverse === true,
          reference: group.reference === true,
          close,
          near,
        });
      }
    }
    if (groups.length) return groups;
  }
  if (result.language !== 'zh') return [{ gloss: '', pos: '', close: items, near: [] }];
  const close = items.filter((item) => item.tier !== 'near' && !item.reverse);
  const near = items.filter((item) => item.tier === 'near');
  const reverse = items.filter((item) => item.reverse);
  const groups = [];
  if (close.length || near.length) groups.push({ gloss: '', pos: '', close, near });
  if (reverse.length) groups.push({ gloss: '反向收录', pos: '', reverse: true, close: reverse, near: [] });
  return groups;
}

function flattenThesaurusGroups(groups) {
  const list = Array.isArray(groups) ? groups : [];
  if (list.length <= 1) {
    const group = list[0];
    return [...(group?.close || []), ...(group?.near || [])];
  }
  
  const close = [];
  const near = [];
  for (const group of list) for (const item of group.close || []) close.push(item);
  for (const group of list) for (const item of group.near || []) near.push(item);
  return [...close, ...near];
}

function thesaurusSenseInfo(group) {
  const reverse = group.reverse === true;
  const reference = group.reference === true;
  return {
    special: reverse || reference,
    show: Boolean(group.gloss || reverse || reference),
    kicker: reverse ? '反向' : reference ? '参考' : '义项',
    gloss: reverse
      ? '其他词条的贴切近义里也收录了本词'
      : reference
        ? '以下为词林参考，请结合语境斟酌'
        : group.gloss,
  };
}

function thesaurusItemsForTab(result, tab) {
  if (!result) return [];
  if (tab === 'idioms') return result.idioms || [];
  return flattenThesaurusGroups(thesaurusSynonymGroups(result));
}

function renderThesaurus() {
  const popover = $('#thesaurus-popover');
  const result = state.thesaurus.result;
  if (!popover || !result) return;
  const tabs = thesaurusTabs(result);
  if (!tabs.some((tab) => tab.id === state.thesaurus.activeTab)) {
    state.thesaurus.activeTab = tabs[0]?.id || 'synonyms';
  }
  const activeTab = state.thesaurus.activeTab;
  const groups = activeTab === 'idioms' ? [] : thesaurusSynonymGroups(result);
  const items = activeTab === 'idioms' ? result.idioms || [] : flattenThesaurusGroups(groups);
  state.thesaurus.activeIndex = Math.min(state.thesaurus.activeIndex, Math.max(0, items.length - 1));
  const langLabel = result.language === 'en' ? 'English' : '中文';
  const sourceLine = result.pack?.name
    ? `${result.pack.name} · 本地词库`
    : result.lexicon?.name
      ? `${result.lexicon.name} · ${result.lexicon.author || 'cocovs'} 制作`
      : result.language === 'en'
        ? 'WordNet 3.0 · 墨Co近义词词典'
        : '墨Co近义词词典 · cocovs 制作';
  const closeCount = items.filter((item) => item.tier !== 'near').length;
  const nearCount = items.filter((item) => item.tier === 'near').length;
  let summary = `${items.length} 条建议 · ${result.elapsed ?? 0} ms${result.cached ? ' · 缓存' : ''}`;
  if (activeTab !== 'idioms' && result.language === 'zh' && items.length) {
    summary = `${items.length} 条建议 · 贴切 ${closeCount} / 相近 ${nearCount} · ${result.elapsed ?? 0} ms${
      result.cached ? ' · 缓存' : ''
    }`;
  }

  setHTML(popover, '');
  const head = h(
    'div',
    { class: 'thesaurus-head' },
    h(
      'div',
      { style: 'flex:1;min-width:0' },
      h('div', { class: 'thesaurus-word', title: state.thesaurus.word }, state.thesaurus.word),
      h('div', { class: 'thesaurus-sub' }, summary)
    ),
    h('span', { class: 'thesaurus-lang' }, langLabel),
    h('button', { class: 'thesaurus-close', type: 'button', title: '关闭（Esc）', text: '×' })
  );
  $('.thesaurus-close', head).addEventListener('click', hideThesaurus);
  popover.appendChild(head);

  if (tabs.length > 1) {
    const tabBar = h('div', { class: 'thesaurus-tabs' });
    for (const tab of tabs) {
      const button = h(
        'button',
        {
          class: `thesaurus-tab ${tab.id === activeTab ? 'active' : ''}`,
          type: 'button',
        },
        tab.label
      );
      button.addEventListener('click', () => {
        state.thesaurus.activeTab = tab.id;
        state.thesaurus.activeIndex = 0;
        renderThesaurus();
      });
      tabBar.appendChild(button);
    }
    popover.appendChild(tabBar);
  }

  const list = h('div', { class: 'thesaurus-list' });
  if (!items.length) {
    const emptyText = result.pack?.name
      ? `当前词库「${result.pack.name}」没有找到“${state.thesaurus.word}”。可以在设置 → 外观里切换词库。`
      : result.language === 'zh'
        ? '墨Co近义词词典暂未收录这个词，也没有足够可靠的参考词。可以试试更短的常用词，或换一种说法再查。'
        : 'WordNet 里没有找到同义词。试试词根形式，比如把 running 换成 run。';
    list.appendChild(h('div', { class: 'thesaurus-empty' }, emptyText));
  }

  const appendItem = (item, index, { idiom = false } = {}) => {
    const tier = item.tier === 'near' ? 'near' : 'close';
    const classes = [
      'thesaurus-item',
      idiom ? 'tier-idiom' : `tier-${tier}`,
      item.reverse ? 'is-reverse' : '',
      item.reference ? 'is-reference' : '',
      index === state.thesaurus.activeIndex ? 'active' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const textRow = h('div', { class: 'thesaurus-item-text' });
    textRow.appendChild(h('span', { class: 'thesaurus-item-word' }, item.text));
    if (!idiom) {
      textRow.appendChild(
        h('span', { class: `tier-badge ${tier}` }, tier === 'near' ? '相近' : '贴切')
      );
      for (const chip of thesaurusTagChips(item.tags)) {
        textRow.appendChild(h('span', { class: `thesaurus-tag tag-${chip.kind}` }, chip.label));
      }
    }
    if (item.pos) textRow.appendChild(h('span', { class: 'thesaurus-item-pos' }, item.pos));
    const metaText = idiom ? item.explanation || item.definition || '' : item.note || '';
    const meta =
      metaText || (idiom && item.pinyin)
        ? h(
            'div',
            { class: 'thesaurus-item-meta' },
            idiom && item.pinyin ? `${item.pinyin}${metaText ? ' · ' : ''}` : '',
            metaText
          )
        : null;
    const button = h(
      'button',
      {
        class: classes,
        type: 'button',
        dataset: { index: String(index), tier },
        title: tier === 'near' && !idiom ? '相近词：请结合语境斟酌后替换' : '点击替换',
      },
      h('div', { class: 'thesaurus-item-main' }, textRow, meta),
      h('span', { class: 'thesaurus-item-arrow' }, '↩')
    );
    button.addEventListener('click', () => replaceWithThesaurus(item.text));
    list.appendChild(button);
  };

  if (activeTab === 'idioms') {
    items.forEach((item, index) => appendItem(item, index, { idiom: true }));
  } else {
    let domIndex = 0;
    const appendSenseHead = (group, { sub = false } = {}) => {
      const sense = thesaurusSenseInfo(group);
      if (!sense.show) return;
      list.appendChild(
        h(
          'div',
          { class: `thesaurus-sense-head${sense.special ? ' is-special' : ''}${sub ? ' is-sub' : ''}` },
          h('span', { class: 'thesaurus-sense-kicker' }, sense.kicker),
          h('span', { class: 'thesaurus-sense-gloss' }, sense.gloss)
        )
      );
    };
    const appendTierHead = (tier, label, hint = '') => {
      list.appendChild(
        h(
          'div',
          { class: `thesaurus-tier-head ${tier}` },
          h('span', { class: 'thesaurus-tier-dot' }),
          h('span', { class: 'thesaurus-tier-name' }, label),
          hint ? h('span', { class: 'thesaurus-tier-hint' }, hint) : null
        )
      );
    };
    if (groups.length > 1) {
      
      const closeGroups = groups.filter((group) => group.close.length);
      const nearGroups = groups.filter((group) => group.near.length);
      if (closeGroups.length) {
        const allReverse = closeGroups.every((group) => group.reverse);
        appendTierHead('close', '贴切近义', allReverse ? '由其他词条反向收录' : '');
        for (const group of closeGroups) {
          appendSenseHead(group, { sub: true });
          for (const item of group.close) appendItem(item, domIndex++);
        }
      }
      if (nearGroups.length) {
        const allReference = nearGroups.every((group) => group.reference);
        appendTierHead(
          'near',
          allReference ? '词林参考' : '相近词',
          allReference ? '仅供拓展思路，语义或搭配未必等同' : '语体、对象或程度略有不同，替换前请斟酌'
        );
        for (const group of nearGroups) {
          appendSenseHead(group, { sub: true });
          for (const item of group.near) appendItem(item, domIndex++);
        }
      }
    } else {
      for (const group of groups) {
        appendSenseHead(group);
        if (group.close.length) {
          const hint = group.reverse ? '由其他词条反向收录' : group.reference ? '词林参考' : '';
          appendTierHead('close', '贴切近义', hint);
          for (const item of group.close) appendItem(item, domIndex++);
        }
        if (group.near.length) {
          const hint = group.reference
            ? '仅供拓展思路，语义或搭配未必等同'
            : '语体、对象或程度略有不同，替换前请斟酌';
          appendTierHead('near', group.reference ? '词林参考' : '相近词', hint);
          for (const item of group.near) appendItem(item, domIndex++);
        }
      }
    }
  }
  popover.appendChild(list);

  const footName = result.lexicon?.name || result.pack?.name || '墨Co近义词词典';
  const foot = h(
    'div',
    { class: 'thesaurus-foot' },
    h('span', { class: 'thesaurus-foot-source', title: sourceLine }, trFormat('本地词典·{0}', [footName]))
  );
  popover.appendChild(foot);
  requestAnimationFrame(() => {
    const active = $('.thesaurus-item.active', list);
    if (active) active.scrollIntoView({ block: 'nearest' });
  });
}

function renderThesaurusError(message) {
  const popover = $('#thesaurus-popover');
  if (!popover) return;
  setHTML(popover, '');
  const head = h(
    'div',
    { class: 'thesaurus-head' },
    h(
      'div',
      { style: 'flex:1' },
      h('div', { class: 'thesaurus-word' }, state.thesaurus.word),
      h('div', { class: 'thesaurus-sub' }, '词典暂时不可用')
    ),
    h('button', { class: 'thesaurus-close', type: 'button', text: '×' })
  );
  $('.thesaurus-close', head).addEventListener('click', hideThesaurus);
  popover.appendChild(head);
  popover.appendChild(h('div', { class: 'thesaurus-empty' }, message));
}

function replaceWithThesaurus(replacement) {
  const info = state.thesaurus;
  if (!info.open || !info.docId) return;
  if (info.docId !== state.activeId) {
    hideThesaurus();
    toast('文档已切换，未执行替换', { type: 'error' });
    return;
  }
  const selection = state.editor.getSelection();
  let from = info.from;
  let to = info.to;
  if (selection.from === info.from && selection.to === info.to) {
    from = selection.from;
    to = selection.to;
  } else if (selection.text.trim() !== info.word) {
    hideThesaurus();
    toast('选区已经变化，请重新选择后再查', { type: 'error' });
    return;
  } else {
    from = selection.from;
    to = selection.to;
  }
  let value = String(replacement);
  if (/^[A-Z]{2,}$/.test(info.word) && /^[A-Za-z]/.test(value)) {
    value = value.toUpperCase();
  } else if (/^[A-Z]/.test(info.word) && /^[a-z]/.test(value)) {
    value = value.charAt(0).toUpperCase() + value.slice(1);
  }
  state.editor.replaceRange(from, to, value);
  hideThesaurus();
  toast(`已替换为「${value}」`, {
    type: 'success',
    duration: 4200,
    actionLabel: '撤销',
    onAction: () => state.editor.undo(),
  });
}



const NAMER_BATCH = 8;
const NAMER_CATEGORIES = ['person', 'place', 'org', 'item'];
const NAMER_CATEGORY_ZH = { person: '人物', place: '地名', org: '组织', item: '器物' };
const NAMER_CATEGORY_EN = { person: 'Character', place: 'Place', org: 'Organization', item: 'Object or title' };
const NAMER_GENDER_ZH = { m: '男', f: '女', n: '中性' };
const NAMER_TEMPERAMENT_ZH = { gentle: '温润', cool: '清冷', literary: '书卷', spirited: '英气', bright: '明快', steady: '沉稳' };

const NAMER_STYLE_LABEL_KEYS = ['现代', '古典', '武侠', '仙侠', '民国', '经典', '文学', '文雅'];
const NAMER_SUBTYPE_ZH = { object: '器物', skill: '功法·招式', work: '作品·代号', artifact: '器物与作品' };
const NAMER_SUBTYPE_EN = { object: 'Object', skill: 'Technique', work: 'Work or codename', artifact: 'Artifact or title' };
const NAMER_TEMPERAMENT_EN = { gentle: 'Gentle', cool: 'Cool', literary: 'Literary', spirited: 'Spirited', bright: 'Bright', steady: 'Steady' };
const NAMER_ENTITY_TYPE = { person: '人物', place: '地点', org: '组织', item: '物品' };

function namerLocale() {
  return i18n ? i18n.getLocale() : 'zh-CN';
}
function namerZhUI() {
  return /^zh/i.test(namerLocale());
}
function namerUseHant() {
  return namerLocale() === 'zh-TW';
}
function namerStyleZh(culture, styleId) {
  if (!nameGen) return '';
  const style = nameGen.listStyles(culture).find((item) => item.id === styleId);
  if (!style) return '';
  return NAMER_STYLE_LABEL_KEYS.includes(style.zh) ? style.zh : style.zh;
}
function namerStyleEn(culture, styleId) {
  if (!nameGen) return '';
  const style = nameGen.listStyles(culture).find((item) => item.id === styleId);
  return style ? style.en : '';
}
function namerTemperamentEn(id) {
  return NAMER_TEMPERAMENT_EN[id] || id;
}


function namerView(item) {
  const zhUI = namerZhUI();
  const hant = zhUI && namerUseHant() && item.culture === 'zh';
  const name = item.culture === 'zh' && hant ? item.nameHant || item.name : item.name;
  let parts = Array.isArray(item.parts) ? item.parts : [];
  if (item.culture === 'zh' && hant && Array.isArray(item.partsHant)) parts = item.partsHant;
  const displayParts = parts.map((part) => {
    let gloss = zhUI ? part.zh : part.en;
    if (zhUI && hant && item.culture !== 'zh' && nameGen) gloss = nameGen.toHant(gloss);
    return { label: part.label, gloss: gloss || '' };
  });
  let note = '';
  if (zhUI) note = hant ? item.noteZhHant || item.noteZh || '' : item.noteZh || '';
  else note = item.noteEn || '';
  return { name: String(name || ''), reading: String(item.reading || ''), parts: displayParts, note };
}

function namerItemKey(item) {
  return `${item.culture}|${item.kind}|${item.name}`;
}

function namerSavedOptions(raw = {}) {
  if (!nameGen) return { culture: 'zh', style: 'modern', category: 'person', gender: 'any', temperament: '', avoidExisting: true };
  const cultures = nameGen.listCultures();
  const fallback = nameGen.defaultCultureForLocale(namerLocale());
  const info = cultures.find((item) => item.id === raw.culture) || cultures.find((item) => item.id === fallback) || cultures[0];
  const culture = info ? info.id : 'zh';
  const styleIds = (info?.styles || []).map((item) => item.id);
  const style = styleIds.includes(raw.style) ? raw.style : styleIds[0] || '';
  const category = NAMER_CATEGORIES.includes(raw.category) ? raw.category : 'person';
  const gender = ['m', 'f', 'any'].includes(raw.gender) ? raw.gender : 'any';
  const temperament =
    culture === 'zh' && category === 'person' && Object.prototype.hasOwnProperty.call(NAMER_TEMPERAMENT_ZH, raw.temperament)
      ? raw.temperament
      : '';
  return { culture, style, category, gender, temperament, avoidExisting: raw.avoidExisting !== false };
}

function namerExistingNames() {
  const names = [];
  for (const entity of state.library?.entities || []) {
    if (!entity || entity.status === 'merged') continue;
    if (entity.canonical) names.push(entity.canonical);
    for (const alias of entity.aliases || []) if (alias) names.push(alias);
  }
  return names;
}

function namerInsertAvailability() {
  if (!state.workspace) return { ok: false, reason: '先打开一篇文档' };
  if (state.vaultLocked) return { ok: false, reason: '保险箱已锁定' };
  if (!activeTab() || !state.editor) return { ok: false, reason: '先打开一篇文档' };
  if (state.readOnly || state.editor.isReadOnly()) return { ok: false, reason: '只读备份不能插入文字' };
  return { ok: true, reason: '' };
}
function namerLibraryAvailability() {
  if (!state.workspace) return { ok: false, reason: '先打开工作区后再存入资料库' };
  if (state.vaultLocked) return { ok: false, reason: '保险箱已锁定' };
  if (state.readOnly) return { ok: false, reason: '只读备份不能存入资料库' };
  return { ok: true, reason: '' };
}

function namerDescription(item, view) {
  const zhUI = namerZhUI();
  const styleLabel = zhUI ? namerStyleZh(item.culture, item.style) : namerStyleEn(item.culture, item.style);
  const lines = [];
  if (zhUI) {
    
    if (view.reading) lines.push(tr(`读音：${view.reading}`));
    lines.push(tr(`命名对象：${NAMER_CATEGORY_ZH[item.kind] || '人物'} · ${styleLabel}`));
    for (const part of view.parts) lines.push(`${part.label}：${part.gloss}`);
    if (item.subtype) lines.push(tr(`类别：${NAMER_SUBTYPE_ZH[item.subtype] || item.subtype}`));
    if (view.note) lines.push(view.note);
  } else {
    if (view.reading) lines.push(`Reading: ${view.reading}`);
    lines.push(`Type: ${NAMER_CATEGORY_EN[item.kind] || 'Character'} · ${styleLabel}`);
    for (const part of view.parts) lines.push(`${part.label}: ${part.gloss}`);
    if (item.subtype) lines.push(`Kind: ${NAMER_SUBTYPE_EN[item.subtype] || item.subtype}`);
    if (view.note) lines.push(view.note);
  }
  return lines.join('\n');
}

function namerShowHelp() {
  return state.settings?.namer?.showHelp === true;
}


function applyNamerShowHelp(value) {
  const enabled = value === true;
  if (state.settings) {
    state.settings.namer = { ...(state.settings.namer || {}), showHelp: enabled };
  }
  if (state.namer.helpLine) state.namer.helpLine.hidden = !enabled;
  return enabled;
}

function namerSurnameErrorText(culture) {
  if (culture === 'zh') return '姓氏需为 1–3 个汉字';
  if (culture === 'ja') return '姓氏需为 1–6 个日文汉字或假名';
  if (culture === 'ko') return '姓氏需为 1–4 个韩文字母';
  if (culture === 'ru') return '姓氏需为 1–20 个西里尔字母';
  return '姓氏需为 1–24 个拉丁字母（可含空格、连字符、撇号）';
}

function openNamerModal() {
  if (!nameGen) {
    toast('本地取名字库未加载，请重新构建或安装应用', { type: 'error', duration: 3600 });
    return;
  }
  if (state.namer.api) {
    try {
      state.namer.api.close();
    } catch (_) {
      
    }
  }
  const options = namerSavedOptions(state.settings?.namer || {});
  const cultures = nameGen.listCultures();
  const seen = new Set();
  const saved = new Set();
  const stateRef = { items: [], cultureInfo: null };
  
  const initialSurname =
    state.namer.lastSurname && state.namer.lastSurnameCulture === options.culture ? state.namer.lastSurname : '';

  const categoryButtons = new Map();
  const genderButtons = new Map();

  
  const surnameInput = h('input', {
    id: 'namer-surname-input',
    class: 'namer-input',
    type: 'text',
    value: initialSurname,
    autocomplete: 'off',
    spellcheck: 'false',
    maxlength: '24',
    placeholder: '随库 / 输入或选择姓氏',
    'aria-label': '姓氏',
  });
  const surnameList = h('datalist', { id: 'namer-surname-list' });
  const surnameRandom = h('button', { type: 'button', class: 'namer-mini-btn', text: '随机' });
  const surnameError = h('span', { class: 'namer-inline-error', hidden: true });
  const surnameField = h(
    'div',
    { class: 'namer-field namer-surname-field' },
    h('span', { class: 'namer-field-label', text: '姓氏' }),
    h('div', { class: 'namer-surname-row' }, surnameInput, surnameRandom, surnameError, surnameList)
  );
  let surnameTimer = null;
  const setSurnameError = (message) => {
    if (message) {
      setText(surnameError, message);
      surnameError.hidden = false;
    } else {
      surnameError.hidden = true;
      setText(surnameError, '');
    }
  };

  
  const categorySeg = h('div', { class: 'namer-seg', role: 'group' });
  for (const id of NAMER_CATEGORIES) {
    const button = h('button', { type: 'button', text: NAMER_CATEGORY_ZH[id] });
    button.addEventListener('click', () => {
      if (options.category === id) return;
      options.category = id;
      if (id !== 'person') options.temperament = '';
      syncControls();
      persistOptions();
      regenerate({ fresh: true });
    });
    categoryButtons.set(id, button);
    categorySeg.appendChild(button);
  }

  const cultureSelect = h('select', { class: 'namer-select', autocomplete: 'off', 'aria-label': '文化' });
  for (const culture of cultures) {
    const opt = document.createElement('option');
    opt.value = culture.id;
    opt.textContent = culture.nativeName;
    cultureSelect.appendChild(opt);
  }
  cultureSelect.addEventListener('change', () => {
    options.culture = cultureSelect.value;
    const info = cultures.find((item) => item.id === options.culture);
    options.style = info?.styles?.[0]?.id || '';
    options.temperament = '';
    
    clearTimeout(surnameTimer);
    surnameInput.value = '';
    setSurnameError('');
    state.namer.lastSurname = '';
    state.namer.lastSurnameCulture = options.culture;
    syncControls();
    persistOptions();
    regenerate({ fresh: true });
  });

  const styleSelect = h('select', { class: 'namer-select', autocomplete: 'off', 'aria-label': '风格' });
  styleSelect.addEventListener('change', () => {
    options.style = styleSelect.value;
    persistOptions();
    regenerate({ fresh: true });
  });

  const genderSeg = h('div', { class: 'namer-seg', role: 'group' });
  for (const id of ['m', 'f', 'any']) {
    const button = h('button', { type: 'button', text: id === 'any' ? '不限' : NAMER_GENDER_ZH[id] });
    button.addEventListener('click', () => {
      if (options.gender === id) return;
      options.gender = id;
      syncControls();
      persistOptions();
      regenerate({ fresh: true });
    });
    genderButtons.set(id, button);
    genderSeg.appendChild(button);
  }

  const temperamentSelect = h('select', { class: 'namer-select', autocomplete: 'off', 'aria-label': '气质' });
  const anyTemperament = h('option', { value: '', text: '不限' });
  temperamentSelect.appendChild(anyTemperament);
  for (const [id, label] of Object.entries(NAMER_TEMPERAMENT_ZH)) {
    temperamentSelect.appendChild(h('option', { value: id, text: label }));
  }
  temperamentSelect.addEventListener('change', () => {
    options.temperament = temperamentSelect.value;
    persistOptions();
    regenerate({ fresh: true });
  });

  const avoidCheck = h('input', { type: 'checkbox', id: 'namer-avoid-existing' });
  avoidCheck.addEventListener('change', () => {
    options.avoidExisting = avoidCheck.checked;
    persistOptions();
    regenerate({ fresh: true });
  });
  const avoidLabel = h('label', { class: 'namer-check', for: 'namer-avoid-existing' }, avoidCheck, h('span', { text: '避开资料库已有名字' }));

  surnameInput.addEventListener('input', () => {
    clearTimeout(surnameTimer);
    surnameTimer = setTimeout(() => {
      regenerate({ fresh: true });
    }, 220);
  });
  surnameInput.addEventListener('change', () => {
    clearTimeout(surnameTimer);
    regenerate({ fresh: true });
  });
  surnameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(surnameTimer);
      regenerate({ fresh: true });
    }
  });
  surnameRandom.addEventListener('click', () => {
    const pool = nameGen.listSurnames(options.culture, options.style) || [];
    if (!pool.length) return;
    let pick = pool[Math.floor(Math.random() * pool.length)];
    const current = surnameInput.value.trim();
    if (pool.length > 1 && pick === current) pick = pool[(pool.indexOf(pick) + 1) % pool.length];
    surnameInput.value = pick;
    clearTimeout(surnameTimer);
    regenerate({ fresh: true });
  });

  const summaryNode = h('span', { class: 'namer-summary' });

  const styleField = h('div', { class: 'namer-field' }, h('span', { class: 'namer-field-label', text: '风格' }), styleSelect);
  const genderField = h('div', { class: 'namer-field' }, h('span', { class: 'namer-field-label', text: '性别' }), genderSeg);
  const temperamentField = h('div', { class: 'namer-field' }, h('span', { class: 'namer-field-label', text: '气质' }), temperamentSelect);

  const controls = h(
    'div',
    { class: 'namer-controls' },
    h(
      'div',
      { class: 'namer-row' },
      h('div', { class: 'namer-field' }, h('span', { class: 'namer-field-label', text: '命名对象' }), categorySeg),
      h('div', { class: 'namer-field' }, h('span', { class: 'namer-field-label', text: '文化' }), cultureSelect),
      styleField,
      genderField,
      temperamentField
    ),
    h('div', { class: 'namer-row namer-row-sub' }, surnameField, avoidLabel, summaryNode)
  );

  const helpLine = h('p', {
    class: 'namer-help-line',
    text: '离线生成人物、地名、组织与器物名称；人物可按文化、风格、性别、气质与姓氏筛选，候选可插入、复制或存入资料库。',
  });
  helpLine.hidden = !namerShowHelp();
  const results = h('div', { class: 'namer-results', id: 'namer-results' });
  const body = h('div', { class: 'namer-wrap' }, helpLine, controls, results);

  const syncControls = () => {
    const info = cultures.find((item) => item.id === options.culture) || cultures[0];
    stateRef.cultureInfo = info;
    
    for (const [id, button] of categoryButtons) {
      button.classList.toggle('active', id === options.category);
      button.setAttribute('aria-pressed', id === options.category ? 'true' : 'false');
    }
    
    cultureSelect.value = options.culture;
    
    setHTML(styleSelect, '');
    for (const style of info?.styles || []) {
      styleSelect.appendChild(h('option', { value: style.id, text: style.zh }));
    }
    styleSelect.value = options.style;
    const showStyle = options.category === 'person' || info?.styleAwareSecondary === true;
    styleField.hidden = !showStyle;
    
    for (const [id, button] of genderButtons) {
      button.classList.toggle('active', id === options.gender);
      button.setAttribute('aria-pressed', id === options.gender ? 'true' : 'false');
    }
    genderField.hidden = options.category !== 'person';
    
    temperamentField.hidden = !(options.culture === 'zh' && options.category === 'person');
    temperamentSelect.value = options.temperament || '';
    
    surnameField.hidden = options.category !== 'person';
    setHTML(surnameList, '');
    for (const surname of nameGen.listSurnames(options.culture) || []) {
      const opt = document.createElement('option');
      opt.value = surname;
      surnameList.appendChild(opt);
    }
    avoidCheck.checked = options.avoidExisting !== false;
  };

  const persistOptions = () => {
    if (!state.settings) return;
    state.settings.namer = {
      culture: options.culture,
      style: options.style,
      category: options.category,
      gender: options.gender,
      temperament: options.temperament,
      avoidExisting: options.avoidExisting !== false,
      showHelp: state.settings.namer?.showHelp === true,
    };
    scheduleSettingsSave();
  };

  let api = null;

  const renderResults = () => {
    setHTML(results, '');
    const items = stateRef.items;
    setText(summaryNode, `本批 ${items.length} 个候选`);
    if (!items.length) {
      results.appendChild(h('div', { class: 'namer-empty', text: '没有生成候选，请换一批或调整筛选条件。' }));
      return;
    }
    for (const item of items) {
      const view = namerView(item);
      const itemKey = namerItemKey(item);
      const card = h('article', { class: 'namer-card' });
      card.dataset.name = view.name;

      const nameEl = h('div', { class: 'namer-name' });
      nameEl.textContent = view.name;
      const readingEl = h('div', { class: 'namer-reading' });
      readingEl.textContent = view.reading;
      readingEl.hidden = !view.reading;
      const titleBox = h('div', { class: 'namer-title-box' }, nameEl, readingEl);

      const chips = h('div', { class: 'namer-chips' });
      if (item.kind === 'person') {
        chips.appendChild(h('span', { class: 'namer-chip', text: NAMER_GENDER_ZH[item.gender] || '中性' }));
        for (const tp of item.temperaments || []) {
          chips.appendChild(h('span', { class: 'namer-chip', text: NAMER_TEMPERAMENT_ZH[tp] || tp }));
        }
      } else if (item.subtype) {
        chips.appendChild(h('span', { class: 'namer-chip accent', text: NAMER_SUBTYPE_ZH[item.subtype] || item.subtype }));
      }
      const head = h('div', { class: 'namer-card-head' }, titleBox, chips);

      const gloss = h('div', { class: 'namer-gloss' });
      for (const part of view.parts) {
        const labelEl = h('span', { class: 'namer-part-label' });
        labelEl.textContent = part.label;
        const textEl = h('span', { class: 'namer-part-text' });
        textEl.textContent = part.gloss;
        gloss.appendChild(h('div', { class: 'namer-part' }, labelEl, textEl));
      }
      const noteEl = h('div', { class: 'namer-note' });
      noteEl.textContent = view.note;
      noteEl.hidden = !view.note;

      const insertBtn = h('button', { class: 'namer-act primary', type: 'button', text: '插入' });
      const copyBtn = h('button', { class: 'namer-act', type: 'button', text: '复制' });
      const saveBtn = h('button', { class: 'namer-act', type: 'button', text: '存入资料库' });

      const syncButtons = () => {
        const insert = namerInsertAvailability();
        insertBtn.disabled = !insert.ok;
        insertBtn.title = insert.ok ? '' : insert.reason;
        const library = namerLibraryAvailability();
        if (saved.has(itemKey)) {
          saveBtn.disabled = true;
          saveBtn.title = '';
          setText(saveBtn, '已存入');
        } else {
          saveBtn.disabled = !library.ok;
          saveBtn.title = library.ok ? '' : library.reason;
          setText(saveBtn, '存入资料库');
        }
      };
      syncButtons();

      insertBtn.addEventListener('click', () => {
        const insert = namerInsertAvailability();
        if (!insert.ok) {
          toast(insert.reason, { type: 'error', duration: 2200 });
          return;
        }
        const docId = state.activeId;
        const value = view.name;
        if (api) api.close();
        state.editor.insertText(value);
        toast(`已插入「${value}」`, {
          type: 'success',
          duration: 4200,
          actionLabel: '撤销',
          onAction: () => {
            if (state.activeId === docId) state.editor.undo();
          },
        });
      });
      copyBtn.addEventListener('click', () => copyText(view.name));
      saveBtn.addEventListener('click', async () => {
        if (saved.has(itemKey)) return;
        const library = namerLibraryAvailability();
        if (!library.ok) {
          toast(library.reason, { type: 'error', duration: 2200 });
          return;
        }
        saveBtn.disabled = true;
        const zhUI = namerZhUI();
        const tags = [];
        const hant = zhUI && namerUseHant() && nameGen;
        const tagText = (value) => (hant ? nameGen.toHant(value) : value);
        if (item.kind === 'person') {
          for (const tp of item.temperaments || []) {
            tags.push(zhUI ? tagText(NAMER_TEMPERAMENT_ZH[tp] || tp) : namerTemperamentEn(tp));
          }
        }
        tags.push(zhUI ? tagText(namerStyleZh(item.culture, item.style)) : namerStyleEn(item.culture, item.style));
        if (item.subtype) {
          tags.push(zhUI ? tagText(NAMER_SUBTYPE_ZH[item.subtype] || item.subtype) : NAMER_SUBTYPE_EN[item.subtype] || item.subtype);
        }
        const result = await bridge.createEntity({
          canonical: view.name,
          type: NAMER_ENTITY_TYPE[item.kind] || '术语',
          tags: tags.filter(Boolean),
          description: namerDescription(item, view),
        });
        if (result.error) {
          saved.delete(itemKey);
          syncButtons();
          toast(result.message || '存入资料库失败', { type: 'error' });
          return;
        }
        try {
          if (result.state) syncWorkspaceData(result.state);
          else await refreshWorkspaceState();
          renderLibrary();
        } catch (_) {
          
        }
        saved.add(itemKey);
        syncButtons();
        toast('已存入资料库', { type: 'success' });
      });

      const actions = h('div', { class: 'namer-card-actions' }, insertBtn, copyBtn, saveBtn);
      card.append(head, gloss, noteEl, actions);
      results.appendChild(card);
    }
  };

  const regenerate = ({ fresh = true } = {}) => {
    if (fresh) {
      seen.clear();
      saved.clear();
    }
    
    let surname = '';
    if (options.category === 'person') {
      const rawSurname = surnameInput.value.trim().replace(/\s+/g, ' ');
      if (rawSurname) {
        const check = nameGen.validateSurname(options.culture, rawSurname);
        if (!check.ok) {
          const message = namerSurnameErrorText(options.culture);
          setSurnameError(message);
          stateRef.items = [];
          state.namer.items = [];
          state.namer.lastSurname = '';
          setText(summaryNode, `本批 ${stateRef.items.length} 个候选`);
          setHTML(results, '');
          results.appendChild(h('div', { class: 'namer-empty', text: message }));
          return;
        }
        surname = check.value;
        surnameInput.value = check.value;
        setSurnameError('');
        state.namer.lastSurname = surname;
        state.namer.lastSurnameCulture = options.culture;
      } else {
        setSurnameError('');
        state.namer.lastSurname = '';
        state.namer.lastSurnameCulture = options.culture;
      }
    } else {
      setSurnameError('');
    }
    const exclude = [];
    if (options.avoidExisting !== false) exclude.push(...namerExistingNames());
    for (const name of seen) exclude.push(name);
    const items = nameGen.generate({
      culture: options.culture,
      category: options.category,
      style: options.style,
      gender: options.category === 'person' ? options.gender : 'any',
      temperament: options.culture === 'zh' && options.category === 'person' ? options.temperament : '',
      surname,
      count: NAMER_BATCH,
      seed: (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0,
      exclude,
      traditional: namerUseHant(),
    });
    stateRef.items = items;
    state.namer.items = items;
    for (const item of items) seen.add(item.name);
    renderResults();
  };

  api = openModal({
    title: '取名器',
    body,
    width: 'xwide',
    actions: [
      { label: '关闭', onClick: (modalApi) => modalApi.close() },
      { label: '换一批', primary: true, onClick: () => regenerate({ fresh: false }) },
    ],
    onClose: () => {
      clearTimeout(surnameTimer);
      if (state.namer.api === api) {
        state.namer.api = null;
        state.namer.active = false;
        state.namer.helpLine = null;
      }
    },
  });
  api.modal.classList.add('namer');

  state.namer.api = api;
  state.namer.active = true;
  state.namer.options = options;
  state.namer.seen = seen;
  state.namer.saved = saved;
  state.namer.helpLine = helpLine;
  stateRef.results = results;

  syncControls();
  persistOptions();
  regenerate({ fresh: true });
}



function createEditor() {
  state.editor = window.createInkEditor({
    parent: $('#editor-host'),
    content: '',
    rules: state.settings?.rules || [],
    onChange: onEditorChange,
    onCursor: onEditorCursor,
    onContextMenu: showEditorContextMenu,
    onOpenLink: openRelativeLink,
    onOpenAnnotation: handleOpenAnnotation,
    resolveAnnotationColor: resolveAnnotationColor,
    resolveImage: inkImageSource,
    onImageClick: openImageEditor,
    onDropFiles: handleEditorImageFiles,
    onPasteFiles: handleEditorImageFiles,
    onFormatState: applyFormatState,
    onStylesChange: (styles) => {
      const tab = activeTab();
      if (!tab) return;
      tab.styles = styles;
      scheduleSave(tab);
    },
    onOpenMention: openMention,
    getMentionNotes: () =>
      (state.notes || []).map((note) => ({
        title: note.title,
        docId: note.docId,
        path: state.docs[note.docId]?.path || '',
      })),
    pickMentionUrl: askMentionUrl,
    pickMentionFile: pickMentionFileForEditor,
    docPath: '',
  });
  state.editor.setMarkdownSymbols?.(state.showMdSymbols !== true);
  state.editor.setSourceMode?.(state.sourceMode === true);
  const symbolsToggle = $('#set-show-symbols');
  if (symbolsToggle) symbolsToggle.checked = state.showMdSymbols === true;
  const sourceToggle = $('#set-source-mode');
  if (sourceToggle) sourceToggle.checked = state.sourceMode === true;
}

/* ---------- 对照分屏 ---------- */
let compareEditor = null;
let compareTimer = 0;
let compareContent = '';

function compareTabLabel(tab) {
  return tab.title || tab.meta?.title || '未命名';
}

function fillCompareOptions() {
  const select = $('#compare-doc');
  if (!select) return;
  const current = state.compareId;
  select.innerHTML = '';
  for (const tab of state.tabs || []) {
    const option = document.createElement('option');
    option.value = tab.docId;
    option.textContent = compareTabLabel(tab);
    select.appendChild(option);
  }
  if (current && (state.tabs || []).some((t) => t.docId === current)) select.value = current;
}

function compareDocData(docId) {
  const tab = (state.tabs || []).find((t) => t.docId === docId);
  const doc = state.docs ? state.docs[docId] : null;
  if (!tab && !doc) return null;
  return {
    content: tab ? tab.content : doc.content || '',
    path: (tab && tab.meta && tab.meta.path) || (doc && doc.path) || '',
  };
}

function setCompareDoc(docId) {
  if (!docId || !compareEditor) return;
  const data = compareDocData(docId);
  if (!data) return;
  state.compareId = docId;
  compareContent = data.content || '';
  compareEditor.setDocContext?.({ docPath: data.path || '', docId });
  compareEditor.setDoc(compareContent);
  const select = $('#compare-doc');
  if (select) select.value = docId;
}

function updateCompareButton() {
  const btn = $('#btn-compare');
  if (!btn) return;
  const pane = $('#compare-pane');
  btn.disabled = (state.tabs || []).length < 2;
  btn.setAttribute('aria-pressed', pane && !pane.hidden ? 'true' : 'false');
}

function cycleCompareDoc() {
  const tabs = state.tabs || [];
  if (tabs.length < 2) return;
  const index = tabs.findIndex((t) => t.docId === state.compareId);
  const next = tabs[(index + 1) % tabs.length];
  setCompareDoc(next.docId);
}

function openComparePane(docId) {
  const pane = $('#compare-pane');
  const host = $('#editor-host-2');
  if (!pane || !host) return;
  pane.hidden = false;
  updateCompareButton();
  restoreCompareBasis();
  if (!compareEditor && typeof window.createInkEditor === 'function') {
    compareEditor = window.createInkEditor({
      parent: host,
      content: '',
      rules: state.settings?.rules || [],
      onChange: () => {},
      onCursor: () => {},
      onContextMenu: () => {},
      onOpenLink: () => {},
      onOpenAnnotation: () => {},
      resolveAnnotationColor: () => '',
      resolveImage: inkImageSource,
      onImageClick: () => {},
      onDropFiles: () => {},
      onPasteFiles: () => {},
      onFormatState: () => {},
      onOpenMention: () => {},
      getMentionNotes: () => [],
      pickMentionUrl: async () => null,
      pickMentionFile: async () => null,
      docPath: '',
    });
    compareEditor?.setReadOnly?.(true);
    compareEditor?.setMarkdownSymbols?.(state.showMdSymbols !== true);
  }
  fillCompareOptions();
  setCompareDoc(docId || state.activeId);
}

function closeComparePane() {
  const pane = $('#compare-pane');
  if (pane) pane.hidden = true;
  state.compareId = null;
  compareContent = '';
  clearTimeout(compareTimer);
  updateCompareButton();
}

/* ---------- 分屏宽度拖拽调节 ---------- */
const COMPARE_BASIS_KEY = 'ink-compare-basis';

function comparePaneBounds() {
  const pane = $('#compare-pane');
  const wrap = pane && pane.parentElement;
  if (!pane || !wrap) return null;
  const wrapWidth = wrap.clientWidth;
  if (!wrapWidth) return null;
  const minPx = parseFloat(getComputedStyle(pane).minWidth) || 220;
  const maxPx = Math.max(minPx, Math.min(wrapWidth * 0.62, wrapWidth - 240));
  return { pane, wrapWidth, minPx, maxPx };
}

function setCompareBasis(pct, { persist = true } = {}) {
  const bounds = comparePaneBounds();
  if (!bounds || !Number.isFinite(pct)) return null;
  const { pane, wrapWidth, minPx, maxPx } = bounds;
  const clampedPx = Math.min(Math.max((pct / 100) * wrapWidth, minPx), maxPx);
  const finalPct = Math.round((clampedPx / wrapWidth) * 1000) / 10;
  pane.style.flexBasis = `${finalPct}%`;
  if (persist) {
    try {
      localStorage.setItem(COMPARE_BASIS_KEY, pane.style.flexBasis);
    } catch (_) {
      
    }
  }
  return finalPct;
}

function restoreCompareBasis() {
  const pane = $('#compare-pane');
  if (!pane) return;
  let saved = null;
  try {
    saved = parseFloat(localStorage.getItem(COMPARE_BASIS_KEY));
  } catch (_) {
    
  }
  if (Number.isFinite(saved)) setCompareBasis(saved, { persist: false });
  else pane.style.flexBasis = '';
}

function resetCompareBasis() {
  const pane = $('#compare-pane');
  if (pane) pane.style.flexBasis = '';
  try {
    localStorage.removeItem(COMPARE_BASIS_KEY);
  } catch (_) {
    
  }
}

function nudgeCompareBasis(deltaPct) {
  const pane = $('#compare-pane');
  if (!pane || pane.hidden) return;
  const current = parseFloat(pane.style.flexBasis);
  setCompareBasis((Number.isFinite(current) ? current : 46) + deltaPct);
}

function setupCompareResizer() {
  const divider = $('#compare-divider');
  const pane = $('#compare-pane');
  if (!divider || !pane) return;
  let drag = null;
  divider.addEventListener('pointerdown', (event) => {
    if (pane.hidden || event.button !== 0) return;
    const bounds = comparePaneBounds();
    if (!bounds) return;
    event.preventDefault();
    try {
      divider.setPointerCapture(event.pointerId);
    } catch (_) {
      
    }
    drag = {
      startX: event.clientX,
      startPx: pane.getBoundingClientRect().width,
      wrapWidth: bounds.wrapWidth,
    };
    document.body.classList.add('resizing-compare');
  });
  divider.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const nextPx = drag.startPx - (event.clientX - drag.startX);
    setCompareBasis((nextPx / drag.wrapWidth) * 100, { persist: false });
  });
  const endDrag = (event) => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove('resizing-compare');
    try {
      divider.releasePointerCapture(event.pointerId);
    } catch (_) {
      
    }
    const current = pane.style.flexBasis;
    if (current) {
      try {
        localStorage.setItem(COMPARE_BASIS_KEY, current);
      } catch (_) {
        
      }
    }
  };
  divider.addEventListener('pointerup', endDrag);
  divider.addEventListener('pointercancel', endDrag);
  divider.addEventListener('dblclick', (event) => {
    event.preventDefault();
    resetCompareBasis();
  });
  divider.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      nudgeCompareBasis(-2);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      nudgeCompareBasis(2);
    } else if (event.key === 'Home') {
      event.preventDefault();
      resetCompareBasis();
    }
  });
}

function scheduleCompareRefresh(docId, text) {
  if (!compareEditor || state.compareId !== docId) return;
  clearTimeout(compareTimer);
  compareTimer = setTimeout(() => {
    if (!compareEditor || state.compareId !== docId) return;
    if (text === compareContent) return;
    const scroll = compareEditor.getScroll?.() || 0;
    compareContent = text;
    compareEditor.setDoc(text);
    if (scroll) compareEditor.setScroll?.(scroll);
  }, 300);
}

function syncComparePane() {
  updateCompareButton();
  const pane = $('#compare-pane');
  if (!pane || pane.hidden) return;
  fillCompareOptions();
  const tabs = state.tabs || [];
  if (!tabs.length) {
    closeComparePane();
    return;
  }
  if (!state.compareId || !tabs.some((tab) => tab.docId === state.compareId)) {
    const next = tabs.find((tab) => tab.docId !== state.activeId) || tabs[0];
    setCompareDoc(next.docId);
  }
}

/* ---------- 字体 / 字号下拉 ---------- */
const fmtCombo = { el: null, input: null, kind: 'font', items: [], index: -1 };

function fmtComboOptions(kind) {
  const rich = richTextApi();
  if (kind === 'font') {
    return (rich?.FONT_FAMILIES || []).map((font) => ({ value: font.label, label: font.label, hint: '' }));
  }
  const sizes = [...(rich?.FONT_SIZES || [])];
  for (let size = 9; size <= 72; size += 1) {
    if (!sizes.includes(size)) sizes.push(size);
  }
  sizes.sort((a, b) => a - b);
  return sizes.map((size) => ({ value: String(size), label: String(size), hint: `${size}px` }));
}

function fmtComboItems(query) {
  const q = String(query || '').trim().toLowerCase();
  const all = fmtComboOptions(fmtCombo.kind);
  if (!q) return all;
  return all.filter((item) => item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q));
}

function closeFmtCombo() {
  if (fmtCombo.el) fmtCombo.el.hidden = true;
  fmtCombo.input = null;
  fmtCombo.items = [];
  fmtCombo.index = -1;
}

function renderFmtCombo() {
  const el = fmtCombo.el;
  if (!el) return;
  el.innerHTML = '';
  if (!fmtCombo.items.length) {
    el.appendChild(h('div', { class: 'fmt-combo-empty' }, '没有匹配项'));
    return;
  }
  fmtCombo.items.forEach((item, i) => {
    const row = h(
      'button',
      { type: 'button', class: `fmt-combo-item${i === fmtCombo.index ? ' active' : ''}` },
      h('span', { class: 'fmt-combo-label' }, item.label),
      item.hint ? h('span', { class: 'fmt-combo-hint' }, item.hint) : ''
    );
    row.addEventListener('mousedown', (event) => {
      event.preventDefault();
      applyFmtCombo(item.value);
    });
    el.appendChild(row);
  });
  const active = el.querySelector('.fmt-combo-item.active');
  if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
}

function positionFmtCombo() {
  const el = fmtCombo.el;
  const input = fmtCombo.input;
  if (!el || !input) return;
  const rect = input.getBoundingClientRect();
  const width = Math.max(rect.width, 150);
  el.style.width = `${Math.round(width)}px`;
  el.style.left = `${Math.round(Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)))}px`;
  el.style.top = `${Math.round(rect.bottom + 4)}px`;
}

function openFmtCombo(input, kind) {
  if (!fmtCombo.el || !input) return;
  fmtCombo.input = input;
  fmtCombo.kind = kind;
  fmtCombo.items = fmtComboItems(input.value);
  fmtCombo.index = -1;
  fmtCombo.el.hidden = false;
  positionFmtCombo();
  renderFmtCombo();
}

function applyFmtCombo(value) {
  const input = fmtCombo.input;
  closeFmtCombo();
  if (!input) return;
  input.value = value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function setupFmtCombo() {
  fmtCombo.el = $('#fmt-combo');
  if (!fmtCombo.el) return;
  const bind = (selector, kind) => {
    const input = $(selector);
    if (!input) return;
    input.addEventListener('focus', () => openFmtCombo(input, kind));
    input.addEventListener('click', () => openFmtCombo(input, kind));
    input.addEventListener('input', () => {
      if (fmtCombo.input !== input || fmtCombo.el.hidden) {
        openFmtCombo(input, kind);
      } else {
        fmtCombo.items = fmtComboItems(input.value);
        fmtCombo.index = -1;
        renderFmtCombo();
      }
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeFmtCombo();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (fmtCombo.el.hidden) openFmtCombo(input, kind);
        if (!fmtCombo.items.length) return;
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        fmtCombo.index = (fmtCombo.index + step + fmtCombo.items.length) % fmtCombo.items.length;
        renderFmtCombo();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        const item = fmtCombo.items[fmtCombo.index] || fmtCombo.items[0];
        if (item) {
          applyFmtCombo(item.value);
        } else {
          input.dispatchEvent(new Event('change', { bubbles: true }));
          closeFmtCombo();
        }
      }
    });
    input.addEventListener('blur', () => {
      setTimeout(closeFmtCombo, 120);
    });
  };
  bind('#fmt-font', 'font');
  bind('#fmt-size', 'size');
  document.addEventListener('mousedown', (event) => {
    if (fmtCombo.el.hidden) return;
    if (fmtCombo.el.contains(event.target) || event.target === fmtCombo.input) return;
    closeFmtCombo();
  });
  window.addEventListener('resize', () => {
    if (!fmtCombo.el.hidden) positionFmtCombo();
  });
}

function setupComparePane() {
  const btn = $('#btn-compare');
  const pane = $('#compare-pane');
  if (!btn || !pane) return;
  btn.addEventListener('click', () => {
    if (!pane.hidden) {
      closeComparePane();
      return;
    }
    const tabs = state.tabs || [];
    const index = tabs.findIndex((t) => t.docId === state.activeId);
    const next = tabs.length ? tabs[(index + 1) % tabs.length] : null;
    openComparePane(next ? next.docId : state.activeId);
  });
  $('#compare-close')?.addEventListener('click', () => closeComparePane());
  $('#compare-next')?.addEventListener('click', () => cycleCompareDoc());
  $('#compare-doc')?.addEventListener('change', (event) => setCompareDoc(event.target.value));
  setupCompareResizer();
  updateCompareButton();
}

function currentDocPath() {
  return activeTab()?.meta?.path || activeDoc()?.path || '';
}

function inkImageSource(src, docPath = currentDocPath()) {
  const api = window.InkImageRefs;
  if (!api) return '';
  const rel = api.resolveImagePath(docPath, src);
  if (!rel || !api.isWorkspaceAssetPath(rel)) return '';
  return `inkasset://asset/?ref=${encodeURIComponent(rel)}&v=${state.assetVersion || 0}`;
}

function onEditorChange(text) {
  const tab = activeTab();
  if (!tab || state.suppressChange) return;
  tab.content = text;
  tab.dirty = text !== tab.savedContent;
  scheduleCompareRefresh(tab.docId, text);
  state.lastActivity = Date.now();
  updateTabDirty(tab);
  updateStatus();
  updateAnnotationCountBadge();
  scheduleOutline();
  scheduleSave(tab);
}

function onEditorCursor(position) {
  if (!position) return;
  const current = activeTab();
  if (current) current.selection = { from: position.from, to: position.to };
  const pos = $('#status-position');
  if (pos) setText(pos, `第 ${position.line} 行 · 第 ${position.column} 列`);
  if (
    state.thesaurus.open &&
    (position.from !== state.thesaurus.from || position.to !== state.thesaurus.to)
  ) {
    hideThesaurus();
  }
  updateThesaurusPill(position);
}

function scheduleOutline() {
  clearTimeout(state.outlineTimer);
  state.outlineTimer = setTimeout(renderOutline, 260);
}

function scheduleSave(tab) {
  if (!tab || state.readOnly) return;
  const old = state.saveTimers.get(tab.docId);
  if (old) clearTimeout(old);
  const timer = setTimeout(() => {
    state.saveTimers.delete(tab.docId);
    saveTab(tab, { silent: true });
  }, 650);
  state.saveTimers.set(tab.docId, timer);
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  const value = String(text === undefined || text === null ? '' : text);
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function dualCopyEnabled(tab) {
  const settings = state.settings?.dualCopies || {};
  return /\.txt$/i.test(tab?.meta?.path || '') ? settings.txt === true : settings.md === true;
}

async function ensureStyledCopies(tab) {
  if (!tab || state.readOnly) return;
  if (!dualCopyEnabled(tab)) {
    tab.dualHash = null;
    return;
  }
  const hash = fnv1a(`${tab.content}\u0000${JSON.stringify(tab.styles || [])}`);
  if (tab.dualHash === hash) return;
  const result = await bridge.saveStyledCopy({
    docId: tab.docId,
    content: tab.content,
    styles: tab.styles || [],
  });
  if (result && !result.error) tab.dualHash = hash;
  else if (result) toast(result.message || '另存副本失败', { type: 'error', duration: 4000 });
}

async function saveTab(tab, { silent = false, force = false } = {}) {
  if (!tab) return true;
  if (state.readOnly) {
    if (!silent) toast('只读备份不能保存修改', { type: 'error', duration: 2200 });
    return true;
  }
  
  if (state.annotationPopup.open && state.annotationPopup.dirty && state.activeId === tab.docId) {
    flushAnnotationPopup();
  }
  if (tab.saveInFlight) {
    try {
      await tab.saveInFlight;
    } catch (_) {
      
    }
  }
  if (tab.conflict) return false;
  if (!tab.dirty && !force) return true;
  if (!silent) setSaveStatus('保存中…', 'saving');
  const contentToSave = tab.content;
  const request = bridge.writeDoc({
    docId: tab.docId,
    content: contentToSave,
    styles: tab.styles || [],
    encoding: tab.encoding || 'utf8',
    eol: tab.eol || '\n',
    bom: tab.bom === true,
    baseHash: tab.diskHash || null,
  });
  tab.saveInFlight = request;
  try {
    const result = await request;
    if (result.error) {
      if (result.error === 'external-conflict') {
        tab.saveInFlight = null;
        tab.conflict = true;
        queueExternalConflict(tab.docId, {
          content: result.diskContent,
          hash: result.diskHash,
          exists: true,
          reason: 'save-conflict',
        });
        setSaveStatus('检测到外部修改', 'error');
        return false;
      }
      throw new Error(result.message || '保存失败');
    }
    const savedCount = countWords(contentToSave);
    tab.meta = { ...(tab.meta || {}), ...(result.doc || {}) };
    if (result.doc) state.docs[tab.docId] = { ...(state.docs[tab.docId] || {}), ...result.doc };
    tab.savedContent = contentToSave;
    setTabWordCount(tab, savedCount);
    tab.diskHash = result.hash || tab.diskHash;
    
    tab.dirty = tab.content !== contentToSave;
    tab.conflict = false;
    tab.saveInFlight = null;
    tab.savedAt = nowLabel();
    state.recovery.written.delete(tab.docId);
    bridge.clearRecovery(tab.docId).catch(() => {});
    if (result.doc?.title) tab.title = result.doc.title;
    updateTabDirty(tab);
    renderTabs();
    updateStatus();
    if (tab.dirty) scheduleSave(tab);
    if (!silent) {
      if (tab.dirty) setSaveStatus('未保存…', 'saving');
      else setSaveStatus(`已保存 ${nowLabel()}`, 'saved');
    }
    refreshActiveMeta();
    await ensureStyledCopies(tab);
    return true;
  } catch (err) {
    tab.saveInFlight = null;
    setSaveStatus('保存失败', 'error');
    toast(`保存失败：${err.message}`, { type: 'error', duration: 6000 });
    return false;
  }
}

async function saveAllTabs() {
  if (state.annotationPopup.open) flushAnnotationPopup();
  const tabs = [...state.tabs];
  for (const tab of tabs) {
    if (tab.dirty || tab.saveInFlight) await saveTab(tab, { silent: true });
  }
  if (state.note.activeId && state.note.dirty) await saveNoteNow();
}

async function saveActiveTabNow() {
  if (state.activeId && state.annotationPopup.open) flushAnnotationPopup();
  return saveTab(activeTab(), { force: true, silent: false });
}

function setSaveStatus(text, kind = '') {
  const node = $('#status-save');
  if (!node) return;
  setText(node, text);
  node.className = `save-status ${kind}`;
}

function updateTabDirty(tab) {
  const el = $(`.tab[data-doc-id="${tab.docId}"]`);
  if (!el) return;
  el.classList.toggle('dirty', tab.dirty);
  const dot = $('.tab-dot', el);
  if (dot) dot.hidden = !tab.dirty;
}



function updateStatus() {
  const tab = activeTab();
  const doc = activeDoc();
  if (!state.settings) return;
  const count = wordCountForTab(tab);
  setText($('#status-count'), `${formatCount(count)} 字`);
  setText($('#status-encoding'), (tab?.encoding || 'utf8').toUpperCase().replace('UTF8', 'UTF-8'));
  setText($('#status-language'), doc?.type === 'research' ? '资料' : doc?.type === 'note' ? '便签' : doc?.type === 'chapter' ? 'Markdown' : '—');
  const security = $('#status-security');
  if (state.workspace?.type === 'vault') {
    setText(security, state.vaultLocked ? '保险箱已锁' : '保险箱已解锁');
    security.className = 'security-pill vault';
  } else if (state.workspace) {
    setText(security, '普通文件夹');
    security.className = 'security-pill';
  } else {
    setText(security, '本地');
    security.className = 'security-pill';
  }
  if (!tab) {
    setSaveStatus(state.workspace ? '未打开文档' : '未打开', '');
  } else if (tab.dirty) {
    setSaveStatus('未保存…', 'saving');
  } else if (tab.saveInFlight) {
    setSaveStatus('保存中…', 'saving');
  } else if (tab.savedAt) {
    setSaveStatus(`已保存 ${tab.savedAt}`, 'saved');
  } else {
    setSaveStatus('已保存', 'saved');
  }
  setLibraryTarget();
  setText($('#doc-type-badge'), doc
    ? doc.type === 'research'
      ? '资料文档'
      : doc.type === 'note'
        ? '便签'
        : '正文'
    : '未打开');
  setText($('#doc-path'), doc ? doc.path : state.workspace ? '选择一篇文档' : '选择一篇文档');
  setText($('#breadcrumb'), doc
    ? `${state.workspace?.name || ''} / ${doc.path}`
    : state.workspace
      ? `${state.workspace.name} · 选择一篇文档`
      : '一个安静的文档资料工作台');
}

function refreshActiveMeta() {
  updateStatus();
  if (state.activeId) {
    const tab = activeTab();
    if (tab) {
      renderTabs();
      updateOutlineForContent(tab.content);
    }
  }
  setLibraryTarget();
}



function renderWelcome(recents = state.recents) {
  state.recents = Array.isArray(recents) ? recents : [];
  const welcome = $('#welcome');
  welcome.hidden = false;
  const list = $('#welcome-recent-list');
  setHTML(list, '');
  const visible = state.settings?.privacy?.hideVaultRecents
    ? state.recents.filter((item) => item.type !== 'vault')
    : state.recents;
  if (!visible.length) {
    list.appendChild(h('div', { class: 'recent-empty' }, '还没有最近打开的文档集。'));
    return;
  }
  for (const recent of visible) {
    const item = h(
      'button',
      { class: 'recent-item', type: 'button', title: recent.path },
      h('span', { html: icon(recent.type === 'vault' ? 'lock' : 'book') }),
      h('span', { class: 'recent-name' }, recent.name || recent.path),
      h('span', { class: 'recent-type' }, recent.type === 'vault' ? '保险箱' : '文件夹')
    );
    const remove = h('button', {
      class: 'icon-btn tiny',
      type: 'button',
      title: '从最近列表移除',
      text: '×',
    });
    remove.addEventListener('click', async (event) => {
      event.stopPropagation();
      await bridge.removeRecent(recent.path);
      state.recents = state.recents.filter((x) => x.path !== recent.path);
      renderWelcome();
    });
    item.appendChild(remove);
    item.addEventListener('click', () => openWorkspaceByPath(recent.path));
    list.appendChild(item);
  }
}

function hideWelcome() {
  $('#welcome').hidden = true;
}

function showWelcome() {
  closeImportDialogForSafety();
  closeAnnotationPopup({ flush: false });
  closeAnnotationPicker();
  state.annotationMode = false;
  state.editor?.setAnnotationMode?.(false);
  updateAnnotationUi();
  state.workspace = null;
  state.docs = {};
  state.tree = [];
  state.researchDocs = [];
  state.notes = [];
  state.library = { entities: [], mentions: [] };
  state.vaultLocked = false;
  state.readOnly = false;
  updateImportEntryPoints();
  const readOnlyBanner = $('#readonly-banner');
  if (readOnlyBanner) readOnlyBanner.hidden = true;
  clearTabs();
  $('#app').classList.remove('vault-locked', 'inspector-open');
  $('#vault-lock-screen').hidden = true;
  $('#note-editor').hidden = true;
  state.note.activeId = null;
  state.note.dirty = false;
  state.recovery.dismissed = false;
  state.recovery.written.clear();
  state.external.queue = [];
  state.external.active = false;
  state.external.seen.clear();
  setHTML($('#toast-root'), '');
  $('#welcome').hidden = false;
  renderWelcome();
}



async function prepareForNewWorkspace() {
  if (!state.workspace) return true;
  closeImportDialogForSafety();
  const ok = await confirmModal({
    title: '打开另一个工作区？',
    message: '当前工作区会先保存并关闭。保险箱会立即锁定。',
    confirmText: '保存并切换',
  });
  if (!ok) return false;
  await saveAllTabs();
  await bridge.closeWorkspace();
  state.workspace = null;
  resetTermEditor();
  state.vaultLocked = false;
  state.readOnly = false;
  state.tabs = [];
  state.activeId = null;
  state.editor.setReadOnly(false);
  state.editor.setDoc('');
  $('#app').classList.remove('vault-locked');
  const boot = await bridge.boot();
  state.recents = boot.recents || [];
  showWelcome();
  return true;
}

async function openWorkspaceByPath(workspacePath) {
  try {
    if (!(await prepareForNewWorkspace())) return;
    const result = await bridge.openWorkspacePath(workspacePath);
    await handleWorkspaceResult(result);
  } catch (err) {
    toast(`打开失败：${err.message}`, { type: 'error' });
  }
}

async function openWorkspaceDialog() {
  if (!(await prepareForNewWorkspace())) return;
  const result = await bridge.openWorkspaceDialog();
  await handleWorkspaceResult(result);
}

async function handleWorkspaceResult(result) {
  if (!result || result.canceled) return;
  if (result.error) {
    toast(result.message || '打开工作区失败', { type: 'error' });
    return;
  }
  if (result.locked) {
    state.pendingVault = result;
    openUnlockModal(result);
    return;
  }
  if (state.workspace) await saveAllTabs();
  applyWorkspace(result);
}

function applyReadOnlyMode(value, data = null) {
  state.readOnly = value === true;
  if (state.readOnly && state.annotationPopup.open) closeAnnotationPopup({ flush: false });
  updateImportEntryPoints();
  state.editor?.setReadOnly(state.readOnly);
  let banner = $('#readonly-banner');
  if (state.readOnly) {
    if (!banner) {
      banner = h(
        'div',
        { id: 'readonly-banner', class: 'readonly-banner' },
        h('strong', null, '只读备份'),
        h('span', null, `正在只读查看：${data?.root || ''}。编辑、自动保存、草稿和版本写入均已停用。`)
      );
      $('#tabbar').insertAdjacentElement('afterend', banner);
    } else {
      setText($('span', banner), `正在只读查看：${data?.root || ''}。编辑、自动保存、草稿和版本写入均已停用。`);
    }
    banner.hidden = false;
  } else if (banner) {
    banner.hidden = true;
  }
  for (const selector of ['#fmt-bold', '#fmt-italic', '#fmt-h2', '#fmt-quote', '#fmt-divider', '#btn-insert-image', '#btn-versions', '#btn-more-doc']) {
    const node = $(selector);
    if (node) node.disabled = state.readOnly;
  }
  state.tabs.forEach((tab) => {
    if (state.readOnly) {
      tab.dirty = false;
    }
  });
  renderTabs();
  updateAnnotationUi();
}

function applyWorkspace(data, options = {}) {
  const hydrationToken = (state.hydrationToken = (state.hydrationToken || 0) + 1);
  closeReader();
  closeImportDialogForSafety();
  closeAnnotationPopup({ flush: false });
  closeAnnotationPicker();
  state.annotationMode = false;
  state.editor?.setAnnotationMode?.(false);
  const pendingOpen =
    state.pendingOpenFiles &&
    data.root &&
    String(state.pendingOpenFiles.root).toLowerCase() === String(data.root).toLowerCase()
      ? state.pendingOpenFiles
      : null;
  if (pendingOpen) state.pendingOpenFiles = null;
  state.workspace = data;
  state.readOnly = data.readOnly === true;
  state.vaultLocked = false;
  syncContentProtection();
  state.docs = data.docs || {};
  state.tree = data.tree || [];
  state.volumes = data.volumes || [];
  state.researchDocs = data.researchDocs || [];
  state.notes = data.notes || [];
  state.library = data.library || { entities: [], mentions: [] };
  resetTermEditor();
  state.currentResearchDocId =
    data.defaultResearchDocId || state.researchDocs[0]?.docId || null;
  state.vaultLocked = false;
  state.pendingVault = null;
  state.note.activeId = null;
  state.note.dirty = false;
  state.recovery.dismissed = false;
  state.recovery.written.clear();
  state.external.queue = [];
  state.external.active = false;
  state.external.seen.clear();
  setHTML($('#toast-root'), '');
  $('#note-editor').hidden = true;
  hideWelcome();
  $('#app').classList.remove('vault-locked');
  $('#vault-lock-screen').hidden = true;
  clearTabs();
  state.editor.setDoc('');
  $('#editor-empty').hidden = false;
  setText($('#workspace-name'), data.name || data.title || '未命名文档集');
  setText($('#sidebar-workspace'), data.name || data.title || '未命名文档集');
  if (state.settings) {
    state.settings.writing.author = data.author || state.settings.writing.author;
    if (data.author) syncAppearanceControls();
  }
  renderTree();
  renderChapterList();
  renderResearchTabs();
  renderLibrary();
  renderNotes();
  renderSecurity();
  applyReadOnlyMode(state.readOnly, data);
  updateStatus();
  updateAnnotationUi();
  if (!options.quickHydration) scheduleAssetStatsRefresh(300);
  const first = Object.values(state.docs)
    .filter((doc) => doc.type === 'chapter')
    .sort((a, b) => (a.order || 0) - (b.order || 0) || a.path.localeCompare(b.path, 'zh-Hans-CN', { numeric: true }))[0];
  const firstAny =
    first ||
    Object.values(state.docs)
      .filter((doc) => doc.type === 'research')
      .sort((a, b) => a.path.localeCompare(b.path, 'zh-Hans-CN', { numeric: true }))[0] ||
    (data.quick ? Object.values(state.docs)[0] : null);
  let hydrationOpening = null;
  if (pendingOpen) {
    hydrationOpening = openFilesInWorkspace(pendingOpen.files);
    if (pendingOpen.note) toast(pendingOpen.note, { type: 'success', duration: 3200 });
  } else if (firstAny && !options.skipAutoOpen) {
    hydrationOpening = openDoc(firstAny.id);
  }
  if (options.quickHydration) {
    hydrateWorkspaceAfterPaint(data.root, hydrationOpening, hydrationToken).catch(() => {});
  }
  const emptyTitle = $('#editor-empty h2');
  const emptyText = $('#editor-empty p');
  const emptyBtn = $('#btn-empty-new');
  if (data.fileOnly && data.type === 'vault') {
    if (emptyTitle) setText(emptyTitle, '私人文件保险箱');
    if (emptyText) setText(emptyText, '这里不创建文档；点击下方按钮添加或管理任意文件、视频、游戏与文件夹。');
    if (emptyBtn) setText(emptyBtn, '打开保险箱文件…');
  } else {
    if (emptyTitle) setText(emptyTitle, '把故事写进安静里');
    if (emptyText) setText(emptyText, '从左侧选择一篇章节，或新建一篇文档。');
    if (emptyBtn) setText(emptyBtn, '新建 txt');
  }
  if (data.type === 'vault') {
    toast(
      data.fileOnly
        ? '私人文件保险箱已解锁。离开窗口或闲置会自动锁定。'
        : '保险箱已解锁。离开窗口或闲置会自动锁定。',
      { type: 'success', duration: 4200 }
    );
  }
  if (data.fileOnly && data.type === 'vault') {
    setTimeout(() => {
      if (state.workspace?.root === data.root && state.workspace?.fileOnly && !state.vaultLocked) {
        openVaultFilesModal();
      }
    }, 40);
  }
  state.sessionStart = Date.now();
  state.lastActivity = Date.now();
  setSaveStatus('已打开', 'saved');
  scheduleRecoveryCheck(900);
}

async function openFilesInWorkspace(files) {
  for (const rel of Array.isArray(files) ? files : []) {
    const doc = Object.values(state.docs).find((item) => item.path === rel);
    if (!doc) {
      toast(`工作区里没有找到：${rel}`, { type: 'info', duration: 3600 });
      continue;
    }
    try {
      await openDoc(doc.id);
    } catch (err) {
      toast(`打开文档失败：${rel}（${err?.message || err}）`, { type: 'error', duration: 5000 });
    }
  }
}

// 直接打开单个文件时，先只把目标文档交给界面，避免为了画一棵包含整个父目录的
// 文件树/章节列表而阻塞首屏；目录索引在目标文档显示后再补齐。
function filterWorkspaceForOpenFiles(workspace, files) {
  if (!workspace || !Array.isArray(files) || !files.length) return workspace;
  const wantedPaths = new Set(files);
  const allDocs = workspace.docs || {};
  const targetDocs = Object.values(allDocs).filter((doc) => wantedPaths.has(doc.path));
  if (!targetDocs.length) return workspace;
  if (targetDocs.length >= Object.keys(allDocs).length) return workspace;
  const keepIds = new Set(targetDocs.map((doc) => doc.id));
  const docs = {};
  for (const doc of targetDocs) docs[doc.id] = doc;
  const filterNodes = (nodes) => {
    const out = [];
    for (const node of nodes || []) {
      if (node.type === 'folder') {
        const children = filterNodes(node.children || []);
        if (children.length) out.push({ ...node, children });
      } else if (keepIds.has(node.docId)) {
        out.push(node);
      }
    }
    return out;
  };
  const tree = filterNodes(workspace.tree || []);
  const volumeIds = new Set(targetDocs.map((doc) => doc.volumeId).filter(Boolean));
  const volumes = (workspace.volumes || []).filter((volume) => volumeIds.has(volume.id));
  const researchDocs = (workspace.researchDocs || []).filter((item) => keepIds.has(item.docId));
  const notes = (workspace.notes || []).filter((note) => keepIds.has(note.docId));
  return {
    ...workspace,
    docs,
    tree,
    volumes,
    researchDocs,
    notes,
    library: { entities: [], mentions: [] },
    defaultResearchDocId:
      workspace.defaultResearchDocId && keepIds.has(workspace.defaultResearchDocId)
        ? workspace.defaultResearchDocId
        : null,
    quick: true,
  };
}

async function hydrateWorkspaceAfterPaint(root, opening, token) {
  try {
    await opening;
  } catch (_) {
    // 打开目标文档失败时也继续恢复完整工作区，避免侧栏停留在单文件视图。
  }
  await new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    } else {
      setTimeout(resolve, 0);
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (token !== state.hydrationToken || !state.workspace?.quick) return;
  if (String(state.workspace.root || '').toLowerCase() !== String(root || '').toLowerCase()) return;
  let data = null;
  try {
    data = await bridge.currentWorkspace();
  } catch (_) {
    data = null;
  }
  if (!data || data.error) return;
  if (token !== state.hydrationToken || !state.workspace?.quick) return;
  if (String(state.workspace.root || '').toLowerCase() !== String(root || '').toLowerCase()) return;
  syncWorkspaceData(data);
  if (data.quick) {
    // 极少数情况下主进程仍在后台补扫：稍后再取一次完整工作区。
    setTimeout(() => {
      hydrateWorkspaceAfterPaint(root, null, token).catch(() => {});
    }, 250);
    return;
  }
  scheduleAssetStatsRefresh(80);
}

function workspaceHasFiles(files) {
  const docs = Object.values(state.docs || {});
  return (Array.isArray(files) ? files : []).every((rel) => docs.some((doc) => doc.path === rel));
}

function handleOpenFilesRequest(payload) {
  if (!payload || !payload.workspace) return;
  const workspace = payload.workspace;
  const files = Array.isArray(payload.files) ? payload.files : [];
  const note = typeof payload.note === 'string' ? payload.note : '';
  const sameWorkspace =
    state.workspace &&
    workspace.root &&
    state.workspace.root &&
    String(workspace.root).toLowerCase() === String(state.workspace.root).toLowerCase() &&
    !state.vaultLocked;
  const incomingQuick = workspace.quick === true;
  if (sameWorkspace) {
    // 同一工作区里再次从资源管理器点击文件：界面已经有完整状态时只打开目标标签，
    // 不重新渲染整棵树和章节列表。
    if ((payload.reusedWorkspace === true || incomingQuick) && workspaceHasFiles(files)) {
      openFilesInWorkspace(files);
      if (note) toast(note, { type: 'success', duration: 3200 });
      return;
    }
    syncWorkspaceData(workspace);
    const opening = openFilesInWorkspace(files);
    if (note) toast(note, { type: 'success', duration: 3200 });
    if (incomingQuick) {
      const token = state.hydrationToken;
      hydrateWorkspaceAfterPaint(workspace.root, opening, token).catch(() => {});
    }
    return;
  }
  state.pendingOpenFiles = { root: workspace.root || '', files, note };
  if (workspace.locked) {
    openUnlockModal(workspace);
    return;
  }
  const quickWorkspace = filterWorkspaceForOpenFiles(workspace, files);
  if (quickWorkspace !== workspace || quickWorkspace.quick === true) {
    applyWorkspace(quickWorkspace, { quickHydration: true });
  } else {
    applyWorkspace(workspace);
  }
}

function syncWorkspaceData(data, { keepEditor = true } = {}) {
  if (!data) return;
  if (typeof data.readOnly === 'boolean') state.readOnly = data.readOnly;
  state.workspace = data;
  state.docs = data.docs || state.docs;
  state.tree = data.tree || state.tree;
  state.volumes = data.volumes || [];
  state.researchDocs = data.researchDocs || [];
  state.notes = data.notes || [];
  state.library = data.library || { entities: [], mentions: [] };
  if (
    state.currentResearchDocId &&
    !state.researchDocs.some((doc) => doc.docId === state.currentResearchDocId)
  ) {
    state.currentResearchDocId = data.defaultResearchDocId || state.researchDocs[0]?.docId || null;
  }
  syncTermEditor();
  setText($('#workspace-name'), data.name || data.title || '未命名文档集');
  setText($('#sidebar-workspace'), data.name || data.title || '未命名文档集');
  renderTree();
  renderChapterList();
  renderResearchTabs();
  renderLibrary();
  renderNotes();
  renderSecurity();
  if (keepEditor) {
    for (const tab of state.tabs) {
      if (state.docs[tab.docId]) tab.meta = { ...tab.meta, ...state.docs[tab.docId] };
    }
    renderTabs();
    refreshActiveMeta();
    state.editor?.refreshAnnotations?.();
    updateAnnotationCountBadge();
  }
}

async function closeWorkspace() {
  if (!state.workspace) return;
  closeReader();
  const ok = await confirmModal({
    title: '关闭当前工作区？',
    message: '所有内容会先保存。普通文件夹不会加密；保险箱会立即锁定。',
    confirmText: '关闭工作区',
  });
  if (!ok) return;
  await saveAllTabs();
  closeImportDialogForSafety();
  closeAnnotationPopup({ flush: false });
  closeAnnotationPicker();
  state.annotationMode = false;
  state.editor?.setAnnotationMode?.(false);
  await bridge.closeWorkspace();
  state.workspace = null;
  resetTermEditor();
  state.vaultLocked = false;
  state.readOnly = false;
  closeSecureKeyboard();
  syncContentProtection();
  updateImportEntryPoints();
  const banner = $('#readonly-banner');
  if (banner) banner.hidden = true;
  state.editor.setReadOnly(false);
  state.editor.setDoc('');
  clearTabs();
  $('#vault-lock-screen').hidden = true;
  const boot = await bridge.boot();
  state.recents = boot.recents || [];
  showWelcome();
}



function docTypeIcon(type) {
  if (type === 'research') return 'book';
  if (type === 'note') return 'note';
  return 'file';
}


function displayTreeName(name) {
  return String(name || '');
}


function treeForDisplay(nodes) {
  const out = [];
  for (const node of nodes || []) {
    if (node.type === 'folder') {
      const children = treeForDisplay(node.children || []);
      if (String(node.name || '').trim() === '便签' && !children.length) continue;
      out.push({ ...node, children });
    } else if (node.docType !== 'note') {
      out.push(node);
    }
  }
  return out;
}

function toggleNotesPanel() {
  const app = $('#app');
  const open =
    app?.classList.contains('inspector-open') && state.settings?.ui?.inspectorTab === 'notes';
  if (open) toggleInspector(false);
  else showInspector('notes');
}

function openDocTracked(docId) {
  const row = $(`.tree-row[data-doc-id="${docId}"]`);
  if (!row) return openDoc(docId);
  if (row.querySelector('.tree-progress')) return openDoc(docId);
  row.classList.add('loading');
  const bar = h('span', { class: 'tree-progress', 'aria-hidden': 'true' }, h('i'));
  row.appendChild(bar);
  return openDoc(docId).finally(() => {
    bar.remove();
    row.classList.remove('loading');
  });
}

function createTreeNoteButton() {
  const noteBtn = h(
    'span',
    {
      class: 'tree-note-btn',
      role: 'button',
      tabindex: '0',
      title: `便签（${state.notes.length}）`,
    },
    h('span', { class: 'tree-note-icon', html: icon('note') }),
    h('em', null, String(state.notes.length))
  );
  const openNotes = (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggleNotesPanel();
  };
  noteBtn.addEventListener('click', openNotes);
  noteBtn.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') openNotes(event);
  });
  return noteBtn;
}

// 切换标签/打开已打开文档时只切换高亮与“便签”按钮，避免每次重建整棵文件树。
function syncActiveTree() {
  const root = $('#file-tree');
  if (!root) return;
  const rows = $$('.tree-row[data-doc-id]', root);
  if (!rows.length) {
    if (state.workspace && state.tree?.length) renderTree();
    return;
  }
  let activeRow = null;
  rows.forEach((row) => {
    const active = row.dataset.docId === state.activeId;
    row.classList.toggle('active', active);
    if (active) activeRow = row;
  });
  $$('.tree-note-btn', root).forEach((btn) => btn.remove());
  if (activeRow && (state.notes || []).length) activeRow.appendChild(createTreeNoteButton());
}

function renderTree() {
  const root = $('#file-tree');
  setHTML(root, '');
  const empty = $('#tree-empty');
  if (!state.workspace) {
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  const visibleTree = treeForDisplay(state.tree);
  if (!visibleTree.length) {
    root.appendChild(
      h('div', { class: 'empty-hint' }, '这个工作区还没有文档。新建一章，或从文件夹导入。')
    );
    return;
  }
  const build = (nodes, depth = 0) => {
    const frag = document.createDocumentFragment();
    for (const node of nodes) {
      if (node.type === 'folder') {
        const collapsed = state.collapsedFolders.has(node.path);
        const wrapper = h('div', {
          class: `tree-node ${collapsed ? 'collapsed' : ''}`,
          dataset: { path: node.path },
        });
        const row = h(
          'button',
          { class: 'tree-row', type: 'button', title: node.path, style: `padding-left:${7 + depth * 2}px` },
          h('span', { html: icon('chevron', 'tree-caret') }),
          h('span', { html: icon('folder', 'tree-icon') }),
          h('span', { class: 'tree-name' }, node.name)
        );
        row.addEventListener('click', () => {
          if (state.collapsedFolders.has(node.path)) state.collapsedFolders.delete(node.path);
          else state.collapsedFolders.add(node.path);
          saveCollapsed();
          renderTree();
        });
        row.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          showFolderContextMenu(event, node);
        });
        row.addEventListener('dragover', (event) => {
          if (!state.treeDrag) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
          if (!row.classList.contains('drop-into')) {
            clearTreeDropMarks();
            row.classList.add('drop-into');
          }
        });
        row.addEventListener('dragleave', (event) => {
          if (!row.contains(event.relatedTarget)) row.classList.remove('drop-into');
        });
        row.addEventListener('drop', (event) => {
          if (!state.treeDrag) return;
          event.preventDefault();
          event.stopPropagation();
          const drag = state.treeDrag;
          state.treeDrag = null;
          clearTreeDropMarks();
          const docRow = $(`.tree-row[data-doc-id="${drag.docId}"]`);
          moveTreeDocToFolder(drag.docId, node.path, docRow).catch((err) => {
            toast(err.message || '移动失败', { type: 'error' });
          });
        });
        wrapper.appendChild(row);
        const children = h('div', { class: 'tree-children' });
        children.appendChild(build(node.children || [], depth + 1));
        wrapper.appendChild(children);
        frag.appendChild(wrapper);
      } else {
        const active = state.activeId === node.docId;
        const row = h(
          'button',
          {
            class: `tree-row ${active ? 'active' : ''}`,
            type: 'button',
            title: node.path,
            draggable: 'true',
            dataset: { doctype: node.docType, docId: node.docId },
            style: `padding-left:${7 + depth * 2}px`,
          },
          h('span', { class: 'type-dot' }),
          h('span', { class: 'tree-name' }, displayTreeName(node.name))
        );
        const meta = state.docs[node.docId];
        if (meta && meta.indexed === false) row.appendChild(h('span', { class: 'tree-meta' }, '—'));
        else if (meta?.wordCount) row.appendChild(h('span', { class: 'tree-meta' }, formatCount(meta.wordCount)));
        if (active && (state.notes || []).length) {
          row.appendChild(createTreeNoteButton());
        }
        row.addEventListener('click', () => {
          if (state.treeDrag && Date.now() < (state.treeDrag.suppressClickUntil || 0)) return;
          openDocTracked(node.docId);
        });
        row.addEventListener('dragstart', (event) => {
          if (state.treeMoving) {
            event.preventDefault();
            return;
          }
          state.treeDrag = { docId: node.docId, fromPath: node.path, suppressClickUntil: 0 };
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', node.docId);
            event.dataTransfer.setData('application/x-ink-doc', node.docId);
          }
          setTimeout(() => row.classList.add('dragging'), 0);
        });
        row.addEventListener('dragend', () => {
          row.classList.remove('dragging');
          clearTreeDropMarks();
          if (state.treeDrag) state.treeDrag.suppressClickUntil = Date.now() + 320;
          setTimeout(() => {
            state.treeDrag = null;
          }, 340);
        });
        row.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          showFileContextMenu(event, node);
        });
        frag.appendChild(row);
      }
    }
    return frag;
  };
  root.appendChild(build(visibleTree));
}

function clearTreeDropMarks() {
  const root = $('#file-tree');
  if (!root) return;
  $$('.tree-row.drop-into', root).forEach((node) => node.classList.remove('drop-into'));
}


async function moveTreeDocToFolder(docId, targetFolder, row) {
  if (state.treeMoving) return;
  const doc = state.docs[docId];
  if (!doc) return;
  const fromFolder = doc.path.includes('/') ? doc.path.slice(0, doc.path.lastIndexOf('/')) : '';
  if (fromFolder === targetFolder) return;
  state.treeMoving = { docId };
  const bar = h('span', { class: 'tree-progress', 'aria-hidden': 'true' }, h('i'));
  if (row) row.appendChild(bar);
  try {
    const tabBefore = state.tabs.find((tab) => tab.docId === docId);
    if (tabBefore?.dirty) await saveTab(tabBefore, { silent: true });
    const result = await bridge.moveDoc({ docId, targetFolder });
    if (result.error) {
      toast(result.message || '移动失败', { type: 'error' });
      return;
    }
    if (row) {
      bar.classList.add('done');
      await new Promise((resolve) => setTimeout(resolve, 320));
    }
    syncWorkspaceData(result);
    const tab = state.tabs.find((item) => item.docId === docId);
    if (tab) {
      tab.meta = { ...tab.meta, ...(state.docs[docId] || {}) };
      renderTabs();
    }
    await reloadOpenDoc(docId);
    await reloadResearchDocTabs();
    toast('文档已移动，docId 未改变', { type: 'success', duration: 2400 });
  } finally {
    bar.remove();
    state.treeMoving = null;
  }
}

function findNodeByDocId(nodes, docId) {
  for (const node of nodes || []) {
    if (node.docId === docId) return node;
    if (node.children) {
      const found = findNodeByDocId(node.children, docId);
      if (found) return found;
    }
  }
  return null;
}



function orderedChaptersForUI() {
  return Object.values(state.docs)
    .filter((doc) => doc.type === 'chapter')
    .sort(
      (a, b) =>
        (a.order || 0) - (b.order || 0) ||
        String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN', { numeric: true })
    );
}


function sortedChaptersForDisplay() {
  const list = orderedChaptersForUI();
  const sort = state.chapterSort || { by: 'manual', dir: 'asc' };
  if (sort.by === 'manual') return list;
  const dir = sort.dir === 'desc' ? -1 : 1;
  const byTitle = (a, b) =>
    String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN', { numeric: true });
  if (sort.by === 'title') return list.sort((a, b) => dir * byTitle(a, b));
  const key = sort.by === 'created' ? 'createdAt' : 'updatedAt';
  return list.sort(
    (a, b) =>
      dir * ((Number(Date.parse(a[key] || '')) || 0) - (Number(Date.parse(b[key] || '')) || 0)) ||
      byTitle(a, b)
  );
}

function chapterGroups(sorted = true) {
  const chapters = sorted ? sortedChaptersForDisplay() : orderedChaptersForUI();
  const byVolume = new Map();
  for (const doc of chapters) {
    const key = doc.volumeId || '__none__';
    if (!byVolume.has(key)) byVolume.set(key, []);
    byVolume.get(key).push(doc);
  }
  const groups = [];
  const volumes = [...(state.volumes || [])].sort(
    (a, b) =>
      (a.order || 0) - (b.order || 0) ||
      String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN', { numeric: true })
  );
  for (const volume of volumes) {
    groups.push({
      id: volume.id,
      title: volume.title || '未命名卷',
      volume,
      docs: byVolume.get(volume.id) || [],
    });
    byVolume.delete(volume.id);
  }
  for (const [id, docs] of byVolume) {
    groups.push({
      id,
      title: id === '__none__' ? '未分卷' : '其他卷',
      volume: null,
      docs,
    });
  }
  return groups;
}

function selectedChapterId() {
  if (state.chapterSelectedId && state.docs[state.chapterSelectedId]?.type === 'chapter') {
    return state.chapterSelectedId;
  }
  if (state.activeId && state.docs[state.activeId]?.type === 'chapter') return state.activeId;
  return null;
}

// 切换当前文档时只同步章节行的 active/selected 状态；列表结构与统计在
// applyWorkspace / 新建 / 排序 / 拖动等场景才完整重建。
function syncActiveChapterRows() {
  const list = $('#chapter-list');
  if (!list) return;
  const rows = $$('.chapter-row', list);
  if (!rows.length) {
    if (state.workspace && state.docs && Object.values(state.docs).some((doc) => doc.type === 'chapter')) {
      renderChapterList();
    }
    return;
  }
  const selected = selectedChapterId();
  rows.forEach((row) => {
    const id = row.dataset.docId;
    row.classList.toggle('active', id === state.activeId);
    row.classList.toggle('selected', id === selected);
  });
}

function syncActiveDocumentRows() {
  syncActiveTree();
  syncActiveChapterRows();
}

function renderChapterList() {
  const list = $('#chapter-list');
  if (!list) return;
  syncChapterSortControls();
  const manualSort = (state.chapterSort?.by || 'manual') === 'manual';
  const empty = $('#chapter-empty');
  const scroll = list.scrollTop;
  setHTML(list, '');
  if (!state.workspace) {
    setText($('#chapter-count'), '');
    if (empty) empty.hidden = false;
    return;
  }
  const groups = chapterGroups();
  const total = groups.reduce((sum, group) => sum + group.docs.length, 0);
  let words = 0;
  let unindexed = 0;
  for (const group of groups) {
    for (const doc of group.docs) {
      if (doc.indexed === false) unindexed += 1;
      else words += Number(doc.wordCount) || 0;
    }
  }
  setText(
    $('#chapter-count'),
    `${formatCount(total)} 章 · ${formatCount(words)} 字${unindexed ? ` · 另 ${unindexed} 篇待统计` : ''}`
  );
  if (!total) {
    if (empty) empty.hidden = false;
    return;
  }
  if (empty) empty.hidden = true;
  let index = 0;
  for (const group of groups) {
    const wrapper = h('div', {
      class: 'chapter-group',
      dataset: { volumeId: group.id },
    });
    const groupWords = group.docs.reduce((sum, doc) => sum + (doc.indexed === false ? 0 : Number(doc.wordCount) || 0), 0);
    const groupUnindexed = group.docs.filter((doc) => doc.indexed === false).length;
    const head = h(
      'div',
      { class: 'chapter-group-head', title: group.volume?.folder || '' },
      h('strong', null, group.title),
      h(
        'span',
        { class: 'chapter-group-meta' },
        `${group.docs.length} 章 · ${formatCount(groupWords)} 字${groupUnindexed ? ` · 待统计 ${groupUnindexed}` : ''}`
      )
    );
    wrapper.appendChild(head);
    if (!group.docs.length) {
      wrapper.appendChild(
        h('div', { class: 'chapter-group-empty' }, '这一卷还没有章节；可以把章节拖到这里。')
      );
    }
    for (const doc of group.docs) {
      index += 1;
      const active = state.activeId === doc.id;
      const selected = selectedChapterId() === doc.id;
      const row = h(
        'button',
        {
          class: `chapter-row ${active ? 'active' : ''} ${selected ? 'selected' : ''}`,
          type: 'button',
          draggable: manualSort ? 'true' : 'false',
          title: `${doc.title}${doc.path ? `\n${doc.path}` : ''}`,
          dataset: { docId: doc.id, volumeId: doc.volumeId || '' },
        },
        h('span', { class: 'chapter-drag-handle' }, '⋮⋮'),
        h('span', { class: 'chapter-index' }, String(index)),
        h('span', { class: 'chapter-name' }, doc.title || '未命名章节'),
        h('span', { class: 'chapter-meta' }, doc.indexed === false ? '—' : `${formatCount(doc.wordCount || 0)} 字`)
      );
      row.addEventListener('click', () => {
        if (Date.now() < (state.chapterDrag?.suppressClickUntil || 0)) return;
        state.chapterSelectedId = doc.id;
        syncActiveChapterRows();
        openDoc(doc.id);
      });
      row.addEventListener('dblclick', () => renameDoc(doc.id));
      row.addEventListener('dragstart', (event) => {
        if ((state.chapterSort?.by || 'manual') !== 'manual') {
          event.preventDefault();
          return;
        }
        state.chapterDrag = {
          docId: doc.id,
          fromVolumeId: doc.volumeId || null,
          startedAt: Date.now(),
          suppressClickUntil: 0,
        };
        state.chapterDrop = null;
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', doc.id);
          event.dataTransfer.setData('application/x-ink-chapter', doc.id);
        }
        list.classList.add('dragging');
        setTimeout(() => row.classList.add('dragging'), 0);
      });
      row.addEventListener('dragend', () => {
        list.classList.remove('dragging');
        row.classList.remove('dragging');
        clearChapterDropMarks();
        if (state.chapterDrag) {
          state.chapterDrag.suppressClickUntil = Date.now() + 320;
        }
        setTimeout(() => {
          if (state.chapterDrag && Date.now() >= state.chapterDrag.suppressClickUntil) {
            state.chapterDrag = null;
            state.chapterDrop = null;
          }
        }, 340);
      });
      wrapper.appendChild(row);
    }
    list.appendChild(wrapper);
  }
  list.scrollTop = scroll;
}

function syncChapterSortControls() {
  const sort = state.chapterSort || { by: 'manual', dir: 'asc' };
  const select = $('#chapter-sort');
  if (select) select.value = sort.by;
  const dirBtn = $('#btn-chapter-sort-dir');
  if (dirBtn) dirBtn.textContent = sort.dir === 'desc' ? '↓ 倒序' : '↑ 正序';
  const manual = sort.by === 'manual';
  for (const id of ['#btn-chapter-up', '#btn-chapter-down']) {
    const node = $(id);
    if (node) node.disabled = !manual;
  }
}

function setChapterSort(patch) {
  state.chapterSort = { ...state.chapterSort, ...patch };
  try {
    localStorage.setItem('ink-chapter-sort', JSON.stringify(state.chapterSort));
  } catch (_) {
    
  }
  renderChapterList();
}

function clearChapterDropMarks() {
  const list = $('#chapter-list');
  if (!list) return;
  $$('.chapter-row.drop-before, .chapter-row.drop-after', list).forEach((node) => {
    node.classList.remove('drop-before', 'drop-after');
  });
  $$('.chapter-group.drop-end', list).forEach((node) => node.classList.remove('drop-end'));
}

function bindChapterDnd() {
  const list = $('#chapter-list');
  if (!list || list.dataset.bound === '1') return;
  list.dataset.bound = '1';
  list.addEventListener('dragover', (event) => {
    if (!state.chapterDrag) return;
    event.preventDefault();
    clearChapterDropMarks();
    const row = event.target.closest('.chapter-row');
    const group = event.target.closest('.chapter-group');
    if (row && row.dataset.docId !== state.chapterDrag.docId) {
      const rect = row.getBoundingClientRect();
      const before = event.clientY < rect.top + rect.height / 2;
      row.classList.add(before ? 'drop-before' : 'drop-after');
      const doc = state.docs[row.dataset.docId];
      state.chapterDrop = {
        targetDocId: row.dataset.docId,
        before,
        targetVolumeId: doc?.volumeId || null,
      };
      return;
    }
    if (group) {
      group.classList.add('drop-end');
      state.chapterDrop = {
        targetDocId: null,
        before: false,
        targetVolumeId: group.dataset.volumeId || null,
        atEnd: true,
      };
    }
  });
  list.addEventListener('dragleave', (event) => {
    if (!list.contains(event.relatedTarget)) clearChapterDropMarks();
  });
  list.addEventListener('drop', (event) => {
    if (!state.chapterDrag) return;
    event.preventDefault();
    const drag = state.chapterDrag;
    const drop = state.chapterDrop;
    clearChapterDropMarks();
    list.classList.remove('dragging');
    const row = $(`.chapter-row[data-doc-id="${drag.docId}"]`, list);
    if (row) row.classList.remove('dragging');
    state.chapterDrop = null;
    if (!drop) return;
    handleChapterDrop(drag, drop);
  });
  list.addEventListener('contextmenu', (event) => {
    const row = event.target.closest('.chapter-row');
    if (!row) return;
    event.preventDefault();
    state.chapterSelectedId = row.dataset.docId;
    renderChapterList();
    const doc = state.docs[row.dataset.docId];
    if (!doc) return;
    showContextMenu(
      [
        { label: '打开章节', onClick: () => openDoc(doc.id) },
        { separator: true },
        { label: '上移一位', onClick: () => moveChapterByButton(-1) },
        { label: '下移一位', onClick: () => moveChapterByButton(1) },
        { label: '移动到卷…', onClick: () => openMoveChapterModal() },
        { separator: true },
        { label: '版本历史', onClick: () => openVersionModal(doc.id) },
        { label: '重命名', onClick: () => renameDoc(doc.id) },
        { label: '导出电子书…', onClick: () => openExportModal('doc', { docId: doc.id }) },
        { label: '删除', danger: true, onClick: () => deleteDoc(doc.id) },
      ],
      event.clientX,
      event.clientY
    );
  });
}

async function reorderChapterIds(orderedIds, { undoIds = null, message = '章节顺序已更新' } = {}) {
  const result = await bridge.reorderChapters({ orderedIds });
  if (result.error) {
    toast(result.message || '章节排序失败', { type: 'error' });
    renderChapterList();
    return false;
  }
  syncWorkspaceData(result);
  if (undoIds && undoIds.length) {
    toast(message, {
      type: 'success',
      actionLabel: '撤销',
      onAction: () => reorderChapterIds(undoIds, { message: '已撤销排序' }),
    });
  } else {
    toast(message, { type: 'success', duration: 1800 });
  }
  return true;
}

async function handleChapterDrop(drag, drop) {
  const targetVolume = state.volumes.find((volume) => volume.id === drop.targetVolumeId);
  const sourceDoc = state.docs[drag.docId];
  if (!sourceDoc) return;
  const sameVolume = (drag.fromVolumeId || null) === (drop.targetVolumeId || null);
  if (sameVolume) {
    const currentIds = orderedChaptersForUI().map((doc) => doc.id);
    const filtered = currentIds.filter((id) => id !== drag.docId);
    if (drop.targetDocId) {
      const anchor = filtered.indexOf(drop.targetDocId);
      if (anchor < 0) return;
      filtered.splice(drop.before ? anchor : anchor + 1, 0, drag.docId);
    } else {
      const volumeIds = filtered.filter(
        (id) => (state.docs[id]?.volumeId || null) === (drop.targetVolumeId || null)
      );
      if (volumeIds.length) {
        const last = filtered.indexOf(volumeIds[volumeIds.length - 1]);
        filtered.splice(last + 1, 0, drag.docId);
      } else {
        const targetOrder = Number(targetVolume?.order) || 0;
        let position = filtered.length;
        for (let i = 0; i < filtered.length; i += 1) {
          const volume = state.volumes.find((item) => item.id === state.docs[filtered[i]]?.volumeId);
          if ((Number(volume?.order) || 0) > targetOrder) {
            position = i;
            break;
          }
        }
        filtered.splice(position, 0, drag.docId);
      }
    }
    if (filtered.join('|') === currentIds.join('|')) return;
    await reorderChapterIds(filtered, { undoIds: currentIds, message: '章节顺序已更新' });
    return;
  }
  if (!drop.targetVolumeId || !targetVolume) {
    toast('目标分卷不存在，未移动', { type: 'error' });
    return;
  }
  const targetDocs = orderedChaptersForUI().filter(
    (doc) => doc.id !== drag.docId && (doc.volumeId || null) === (drop.targetVolumeId || null)
  );
  let targetIndex = targetDocs.length;
  if (drop.targetDocId) {
    const anchor = targetDocs.findIndex((doc) => doc.id === drop.targetDocId);
    if (anchor >= 0) targetIndex = anchor + (drop.before ? 0 : 1);
  }
  const ok = await confirmModal({
    title: `移动到「${targetVolume.title}」？`,
    message: `「${sourceDoc.title}」会从当前卷移动到「${targetVolume.title}」，文件路径和所属卷会改变；docId、版本、术语来源、便签来源都不会断。移动后可以用 Toast 撤销。`,
    confirmText: '移动章节',
  });
  if (!ok) return;
  await moveChapterToVolume(drag.docId, drop.targetVolumeId, targetIndex);
}

async function moveChapterToVolume(docId, targetVolumeId, targetIndex = null) {
  const result = await bridge.moveChapter({ docId, targetVolumeId, targetIndex });
  if (result.error) {
    toast(result.message || '移动章节失败', { type: 'error' });
    return false;
  }
  syncWorkspaceData(result);
  state.chapterSelectedId = docId;
  const renamed = result.renamedTo ? '（目标位置有同名文件，已自动改名）' : '';
  toast(`章节已移动${renamed}`, {
    type: 'success',
    duration: 5200,
    actionLabel: result.undo ? '撤销移动' : undefined,
    onAction: result.undo
      ? async () => {
          const undone = await bridge.moveChapter(result.undo);
          if (undone.error) toast(undone.message || '撤销失败', { type: 'error' });
          else {
            syncWorkspaceData(undone);
            toast('已撤销移动', { type: 'success', duration: 1800 });
          }
        }
      : undefined,
  });
  await reloadResearchDocTabs();
  return true;
}

async function moveChapterByButton(direction) {
  if ((state.chapterSort?.by || 'manual') !== 'manual') {
    toast('请先切换回“手动顺序”再移动章节', { type: 'info', duration: 2200 });
    return;
  }
  const docId = selectedChapterId();
  if (!docId) {
    toast('先在章节列表里选择一章', { type: 'error', duration: 2200 });
    return;
  }
  const groups = chapterGroups(false);
  const group = groups.find((item) => item.docs.some((doc) => doc.id === docId));
  if (!group) return;
  const index = group.docs.findIndex((doc) => doc.id === docId);
  const nextIndex = index + direction;
  if (nextIndex < 0 || nextIndex >= group.docs.length) {
    toast(direction < 0 ? '已经是本卷第一章' : '已经是本卷最后一章', {
      type: 'info',
      duration: 2000,
    });
    return;
  }
  const currentIds = orderedChaptersForUI().map((doc) => doc.id);
  const filtered = currentIds.filter((id) => id !== docId);
  const anchor = group.docs[nextIndex].id;
  const anchorPos = filtered.indexOf(anchor);
  filtered.splice(direction < 0 ? anchorPos : anchorPos + 1, 0, docId);
  await reorderChapterIds(filtered, {
    undoIds: currentIds,
    message: direction < 0 ? '章节已上移' : '章节已下移',
  });
}

function openMoveChapterModal() {
  const docId = selectedChapterId();
  if (!docId) {
    toast('先在章节列表里选择一章', { type: 'error', duration: 2200 });
    return;
  }
  const doc = state.docs[docId];
  const volumes = [...state.volumes].sort((a, b) => (a.order || 0) - (b.order || 0));
  if (!volumes.length) {
    toast('还没有分卷。先新建一个分卷。', { type: 'error' });
    return;
  }
  const volumeSelect = h(
    'select',
    null,
    volumes.map((volume) =>
      h(
        'option',
        { value: volume.id, selected: volume.id === doc.volumeId },
        volume.title || '未命名卷'
      )
    )
  );
  const positionSelect = h(
    'select',
    null,
    h('option', { value: 'end' }, '移动到卷末'),
    h('option', { value: 'start' }, '移动到卷首')
  );
  let api;
  const move = async () => {
    const targetVolumeId = volumeSelect.value;
    if (!targetVolumeId) return;
    const targetVolume = state.volumes.find((volume) => volume.id === targetVolumeId);
    const ok = await confirmModal({
      title: `移动到「${targetVolume?.title || '目标卷'}」？`,
      message: `会改变「${doc.title}」的文件路径和所属卷；docId、版本、术语来源和便签来源保持不变。`,
      confirmText: '移动',
    });
    if (!ok) return;
    const targetIndex = positionSelect.value === 'start' ? 0 : null;
    const done = await moveChapterToVolume(docId, targetVolumeId, targetIndex);
    if (done) api.close();
  };
  api = openModal({
    title: '移动章节到卷',
    subtitle: doc.path,
    body: h(
      'div',
      null,
      h('div', { class: 'form-field' }, h('label', null, '目标分卷'), volumeSelect),
      h('div', { class: 'form-field' }, h('label', null, '位置'), positionSelect),
      h(
        'div',
        { class: 'form-hint' },
        '跨卷移动是一次有回滚的移动事务：会更新文件路径、所属卷和资料文档里的卷标记，但不会改变 docId。'
      )
    ),
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '移动', primary: true, onClick: move },
    ],
  });
}



function renderTabs() {
  const bar = $('#tabbar');
  setHTML(bar, '');
  for (const tab of state.tabs) {
    const isActive = tab.docId === state.activeId;
    const node = h(
      'div',
      { class: `tab ${isActive ? 'active' : ''}`, dataset: { docId: tab.docId }, title: tab.meta?.path || tab.title },
      h('span', { class: 'tab-title' }, tab.title || tab.meta?.title || '未命名'),
      h('span', { class: 'tab-dot', hidden: !tab.dirty }),
      h('button', { class: 'tab-close', type: 'button', title: '关闭', text: '×' })
    );
    node.addEventListener('click', (event) => {
      if (event.target.closest('.tab-close')) return;
      activateTab(tab.docId);
    });
    $('.tab-close', node).addEventListener('click', async (event) => {
      event.stopPropagation();
      await closeTab(tab.docId);
    });
    node.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      showTabContextMenu(event, tab);
    });
    bar.appendChild(node);
  }
  syncComparePane();
}

function clearTabs() {
  state.tabs = [];
  state.activeId = null;
  closeComparePane();
  renderTabs();
  updateStatus();
}

async function openDoc(docId, options = {}) {
  if (!docId) return;
  let tab = state.tabs.find((t) => t.docId === docId);
  if (tab) {
    if (state.activeId !== docId) await activateTab(docId, options);
    else if (options.line) state.editor.jumpToLine(options.line, options.column || 0);
    return;
  }
  const meta = state.docs[docId];
  if (!meta) {
    toast('文档不存在或已被删除', { type: 'error' });
    return;
  }
  const data = await bridge.readDoc(docId);
  if (data.error) {
    toast(data.message || '读取失败', { type: 'error' });
    return;
  }
  let content = data.content || '';
  const sidecarWarnings = Array.isArray(data.sidecarWarnings) ? data.sidecarWarnings : [];
  let styles = Array.isArray(data.styles) ? data.styles : [];
  let migratedLegacy = false;
  const metaDoc = state.docs[docId];
  if (metaDoc && /\.txt$/i.test(metaDoc.path || '') && /<span\b|<\/span>/i.test(content)) {
    const layer = window.InkStyleLayer;
    if (layer && typeof layer.migrateRichToStyles === 'function') {
      const result = layer.migrateRichToStyles(content);
      if (result.changed) {
        content = result.content;
        styles = result.styles;
        migratedLegacy = true;
      }
    }
  }
  const unplaced = sidecarWarnings.find((item) => item.code === 'sidecar-unplaced');
  if (unplaced) {
    toast(trFormat('{0} 条标记因正文被外部修改而暂未定位；它们仍保存在旁车资料中，不会丢失。', [unplaced.count]), {
      type: 'info',
      duration: 7000,
    });
  } else if (sidecarWarnings.some((item) => item.code === 'sidecar-corrupt')) {
    toast('这篇文档的旁车资料无法读取，正文仍可正常打开；原旁车内容会在下次保存时另存备份。', {
      type: 'error',
      duration: 7000,
    });
  }
  // 先沿用工作区清单里的字数千毫秒级显示正文；精确字数在首帧之后补算。
  tab = {
    docId,
    meta: { ...meta, ...(data.doc || {}) },
    title: meta.title || data.doc?.title || '未命名',
    content,
    styles,
    savedContent: content,
    savedWordCount: Math.max(0, Math.round(Number(meta.wordCount ?? data.doc?.wordCount ?? 0) || 0)),
    wordCountContent: null,
    wordCountValue: null,
    diskHash: data.hash || null,
    eol: data.eol || '\n',
    encoding: data.encoding || 'utf8',
    bom: data.bom === true,
    dirty: false,
    dualHash: null,
    savedAt: '',
    scroll: 0,
  };
  state.tabs.push(tab);
  if (migratedLegacy && !state.readOnly) await saveTab(tab, { silent: true, force: true });
  if (state.tabs.length > 30) {
    toast('已打开 30 个标签。关闭不用的标签可以保持流畅。', { duration: 4200 });
  }
  await activateTab(docId, options);
  const updated = await bridge.touchDocMeta(docId, content, {
    encoding: data.encoding,
    eol: data.eol,
    bom: data.bom === true,
  });
  if (updated && updated.id) {
    state.docs[docId] = { ...(state.docs[docId] || {}), ...updated };
    const row = $(`.tree-row[data-doc-id="${docId}"]`);
    if (row) {
      const metaEl = row.querySelector('.tree-meta');
      if (metaEl) metaEl.textContent = formatCount(updated.wordCount);
      else row.appendChild(h('span', { class: 'tree-meta' }, formatCount(updated.wordCount)));
    }
    const chapterRow = $(`.chapter-row[data-doc-id="${docId}"] .chapter-meta`);
    if (chapterRow) chapterRow.textContent = `${formatCount(updated.wordCount)} 字`;
  }
}

async function exportActiveDocBundle() {
  const doc = activeDoc();
  if (!doc) {
    toast('请先打开要导出的文档', { type: 'info' });
    return;
  }
  if (state.workspace?.type === 'vault') {
    const ok = await confirmModal({
      title: '导出明文资料包？',
      message: '资料包会保存为保险箱外的明文文件（主文档、旁车资料与图片）。请妥善保管。',
      confirmText: '继续导出',
    });
    if (!ok) return;
  }
  await saveTab(activeTab(), { silent: true });
  const result = await bridge.exportDocBundle(doc.id);
  if (!result || result.canceled) return;
  if (result.error) {
    toast(result.message || '导出资料包失败', { type: 'error' });
    return;
  }
  toast(trFormat('资料包已导出：{0}', [result.path]), { type: 'success', duration: 5200 });
}

async function exportCollectionBundle() {
  const doc = activeDoc();
  if (!doc) {
    toast('请先打开要导出的文档', { type: 'info' });
    return;
  }
  if (state.workspace?.type === 'vault') {
    const ok = await confirmModal({
      title: '导出明文资料包？',
      message: '资料包会保存为保险箱外的明文文件（主文档、旁车资料与图片）。请妥善保管。',
      confirmText: '继续导出',
    });
    if (!ok) return;
  }
  await saveAllTabs();
  const result = await bridge.exportCollectionBundle(doc.id);
  if (!result || result.canceled) return;
  if (result.error) {
    toast(result.message || '导出资料包失败', { type: 'error' });
    return;
  }
  toast(trFormat('资料集已保存：{0}', [result.path]), { type: 'success', duration: 5200 });
}

function openSaveAsModal() {
  if (!state.workspace || state.workspace.fileOnly) {
    toast('请先打开一个工作区', { type: 'info' });
    return;
  }
  const active = activeDoc();
  let api;
  const option = (label, hint, onClick, disabled) => {
    const button = h(
      'button',
      { class: 'save-as-option', type: 'button', disabled: disabled === true },
      h('strong', null, label),
      h('span', null, hint)
    );
    button.addEventListener('click', () => {
      if (button.disabled) return;
      api.close();
      onClick();
    });
    return button;
  };
  const body = h(
    'div',
    { class: 'save-as-list' },
    option(
      tr('保存当前文档'),
      tr('当前文档与批注、图片等资料，保存为 .mocoword 资料包'),
      () => exportActiveDocBundle(),
      !active
    ),
    option(
      tr('保存资料集'),
      tr('主文档 + 全部资料文档，一起保存为 .mocoword 资料集'),
      () => exportCollectionBundle(),
      !active || !state.workspace
    )
  );
  api = openModal({
    title: tr('另存为'),
    body,
    actions: [{ label: tr('取消'), onClick: () => api.close() }],
  });
}

async function openFilesFromDialog() {
  if (typeof bridge.pickFilesDialog !== 'function' || typeof bridge.openFilePaths !== 'function') {
    toast('无法打开文件选择框', { type: 'error' });
    return;
  }
  try {
    const picked = await bridge.pickFilesDialog();
    if (!picked || picked.canceled || !Array.isArray(picked.paths) || !picked.paths.length) return;
    if (state.workspace && picked.sameWorkspace !== true) {
      if (!(await prepareForNewWorkspace())) return;
    }
    const opened = await bridge.openFilePaths(picked.paths);
    if (opened?.error) toast(opened.message || '打开文件失败', { type: 'error' });
  } catch (err) {
    toast(`打开文件失败：${err?.message || err}`, { type: 'error', duration: 4200 });
  }
}

async function importDocBundle() {
  let merge = false;
  if (state.workspace) {
    merge = await confirmModal({
      title: tr('导入资料包'),
      message: tr(
        '如果工作区里已有同名文档，要合并到原文档吗？合并会追加正文、保留批注，并把重名的图片改名为“原名 -moco导入”，更多重名再加编号。选择“新建副本”则不改动原文档。'
      ),
      confirmText: tr('合并'),
      cancelText: tr('新建副本'),
    });
  }
  const result = await bridge.importDocBundle({ merge });
  if (!result || result.canceled) return;
  if (result.error) {
    toast(result.message || '导入资料包失败', { type: 'error' });
    return;
  }
  if (result.workspace) applyWorkspace(result.workspace);
  else if (result.state) syncWorkspaceData(result.state);
  if (result.doc?.id) await openDoc(result.doc.id);
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  const unplaced = warnings.find((item) => item.code === 'sidecar-unplaced');
  const assetFailed = warnings.find((item) => item.code === 'asset-failed');
  if (unplaced) {
    toast(trFormat('资料包已导入，但有 {0} 条标记暂未定位；它们已保留在旁车资料中，不会丢失。', [unplaced.count]), {
      type: 'info',
      duration: 7000,
    });
  } else if (assetFailed) {
    toast(trFormat('资料包已导入，但有 {0} 张图片未能恢复。', [assetFailed.count]), { type: 'info', duration: 6000 });
  } else if (result.merged) {
    toast(trFormat('资料包已合并到：{0}', [result.doc?.title || '']), { type: 'success', duration: 3600 });
  } else {
    toast('资料包已导入', { type: 'success', duration: 2600 });
  }
}

async function activateTab(docId, options = {}) {
  if (state.activeId === docId) {
    if (options.line) state.editor.jumpToLine(options.line, options.column || 0);
    return;
  }
  if (state.annotationPopup.open) closeAnnotationPopup({ flush: true });
  closeAnnotationPicker();
  const current = activeTab();
  let pendingSave = null;
  if (current) {
    const sel = state.editor.getSelection();
    current.selection = { from: sel.from, to: sel.to };
    current.scroll = state.editor.getScroll();
    // 旧标签的磁盘写入与切换并行进行，不再挡住新文档的正文显示；
    // openDoc 仍会在最后等待它完成，保持调用方的确定性。
    if (current.dirty) pendingSave = saveTab(current, { silent: true });
  }
  const tab = state.tabs.find((t) => t.docId === docId);
  if (!tab) {
    if (pendingSave) await pendingSave;
    return;
  }
  const restoreSelection = tab.selection ? { ...tab.selection } : null;
  const restoreScroll = tab.scroll || 0;
  const docPath = tab.meta?.path || state.docs[docId]?.path || '';
  hideThesaurus();
  closeAnnotationPicker();
  state.activeId = docId;
  state.suppressChange = true;
  // 一次创建状态时同时带入样式与文档路径，去掉额外的 setStyles / setDocContext 重配置事务。
  state.editor.setDoc(tab.content, { styles: tab.styles || [], docPath, docId });
  state.suppressChange = false;
  state.editor.setReadOnly(state.readOnly);
  if (restoreSelection) {
    state.editor.setSelection(restoreSelection.from, restoreSelection.to, false);
  }
  state.editor.setScroll(restoreScroll);
  updateAnnotationUi();
  $('#editor-empty').hidden = true;
  state.currentResearchDocId =
    state.docs[docId]?.type === 'research' ? docId : state.currentResearchDocId;
  if (state.docs[docId]?.type === 'note') {
    
    state.note.activeId = null;
    state.note.dirty = false;
    $('#note-editor').hidden = true;
  }
  renderTabs();
  syncActiveDocumentRows();
  renderResearchTabs();
  updateStatus();
  renderOutline();
  setLibraryTarget();
  state.lastActivity = Date.now();
  if (options.line) {
    requestAnimationFrame(() => state.editor.jumpToLine(options.line, options.column || 0));
  }
  if (options.focus !== false) requestAnimationFrame(() => state.editor.focus());
  if (pendingSave) await pendingSave;
}

async function closeTab(docId) {
  const index = state.tabs.findIndex((t) => t.docId === docId);
  if (index < 0) return;
  const tab = state.tabs[index];
  
  if (state.annotationPopup.open && state.annotationPopup.docId === docId) {
    if (state.annotationPopup.dirty) flushAnnotationPopup();
    closeAnnotationPopup({ flush: false });
    closeAnnotationPicker();
  }
  if (tab.dirty || tab.saveInFlight) await saveTab(tab, { silent: true });
  state.tabs.splice(index, 1);
  if (state.activeId === docId) {
    const next = state.tabs[Math.max(0, index - 1)] || state.tabs[0];
    state.activeId = null;
    if (next) await activateTab(next.docId);
    else {
      state.editor.setDoc('');
      $('#editor-empty').hidden = false;
      updateAnnotationUi();
      updateStatus();
    }
  }
  renderTabs();
}

async function discardTab(docId) {
  const index = state.tabs.findIndex((t) => t.docId === docId);
  if (index < 0) return;
  state.tabs.splice(index, 1);
  if (state.activeId === docId) {
    const next = state.tabs[Math.max(0, index - 1)] || state.tabs[0];
    state.activeId = null;
    if (next) await activateTab(next.docId);
    else {
      state.editor.setDoc('');
      $('#editor-empty').hidden = false;
      updateAnnotationUi();
      updateStatus();
    }
  }
  renderTabs();
}



function parseOutline(text) {
  const out = [];
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      out.push({ level: heading[1].length, text: heading[2].trim(), line: i + 1 });
      continue;
    }
    if (/^第[一二三四五六七八九十百千零两0-9]+[章节回卷]\s*/.test(line.trim())) {
      out.push({ level: 1, text: line.trim().slice(0, 60), line: i + 1 });
    }
  }
  return out;
}

function renderOutline() {
  const tab = activeTab();
  const list = $('#outline-list');
  setHTML(list, '');
  if (!tab) {
    list.appendChild(h('div', { class: 'outline-empty' }, '打开一篇文档后，这里会显示章节大纲。'));
    return;
  }
  updateOutlineForContent(tab.content);
}

function updateOutlineForContent(content) {
  const list = $('#outline-list');
  setHTML(list, '');
  const items = parseOutline(content);
  if (!items.length) {
    list.appendChild(
      h(
        'div',
        { class: 'outline-empty' },
        '还没有标题。用 # 标题或“第X章”标记章节，大纲会自动出现在这里。'
      )
    );
    return;
  }
  for (const item of items) {
    const button = h(
      'button',
      { class: `outline-item l${Math.min(3, item.level)}`, type: 'button', title: `第 ${item.line} 行` },
      h('span', { class: 'outline-level' }, `H${item.level}`),
      h('span', null, item.text)
    );
    button.addEventListener('click', () => {
      state.editor.jumpToLine(item.line, 0);
      state.editor.focus();
    });
    list.appendChild(button);
  }
}



function renderResearchTabs() {
  const row = $('#research-tabs');
  setHTML(row, '');
  if (!state.researchDocs.length) {
    row.appendChild(h('span', { class: 'empty-hint', style: 'padding:3px 2px' }, '还没有资料文档'));
    return;
  }
  for (const doc of state.researchDocs) {
    const active = state.currentResearchDocId === doc.docId;
    const tab = h(
      'button',
      {
        class: `research-tab ${active ? 'active' : ''}`,
        type: 'button',
        title: doc.path,
        dataset: { docId: doc.docId },
      },
      doc.title,
      doc.default ? h('span', { class: 'default-mark' }, '·') : null
    );
    tab.addEventListener('click', () => {
      state.currentResearchDocId = doc.docId;
      renderResearchTabs();
      renderLibrary();
      setLibraryTarget();
    });
    tab.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      showResearchContextMenu(event, doc);
    });
    row.appendChild(tab);
  }
}

function entityMatches(entity, query) {
  if (!query) return true;
  const q = query.toLocaleLowerCase();
  return (
    entity.canonical.toLocaleLowerCase().includes(q) ||
    (entity.aliases || []).some((a) => String(a).toLocaleLowerCase().includes(q)) ||
    (entity.description || '').toLocaleLowerCase().includes(q) ||
    (entity.tags || []).some((t) => String(t).toLocaleLowerCase().includes(q))
  );
}

function renderLibrary() {
  const list = $('#library-list');
  setHTML(list, '');
  const query = state.librarySearch.trim();
  if (!state.workspace) {
    list.appendChild(h('div', { class: 'library-empty' }, '打开工作区后，资料库会出现在这里。'));
    return;
  }
  const selectedDoc = currentResearchDoc();
  if (state.libraryMode === 'dictionary') {
    const entities = state.library.entities
      .filter((entity) => (state.typeFilter ? entity.type === state.typeFilter : true))
      .filter((entity) => entityMatches(entity, query))
      .filter((entity) => entity.status !== 'merged' || query)
      .sort((a, b) => {
        const ca = state.library.mentions.filter((m) => m.entityId === a.id).length;
        const cb = state.library.mentions.filter((m) => m.entityId === b.id).length;
        if (cb !== ca) return cb - ca;
        return a.canonical.localeCompare(b.canonical, 'zh-Hans-CN');
      });
    if (!entities.length) {
      list.appendChild(
        h(
          'div',
          { class: 'library-empty' },
          '还没有词条。选中正文里的名字，右键“存档术语”；或者点下方“新建词条”。'
        )
      );
    }
    for (const entity of entities) list.appendChild(renderTermCard(entity));
    updateTypeFilter();
    updateMergeButton();
    return;
  }
  if (state.libraryMode === 'chapters') {
    const researchDoc = selectedDoc;
    const mentions = state.library.mentions
      .filter((m) => !researchDoc || m.researchDocId === researchDoc.docId)
      .filter((m) => {
        if (!query) return true;
        const q = query.toLocaleLowerCase();
        return (
          m.text.toLocaleLowerCase().includes(q) ||
          (m.quote || '').toLocaleLowerCase().includes(q) ||
          (m.description || '').toLocaleLowerCase().includes(q)
        );
      });
    if (!mentions.length) {
      list.appendChild(
        h('div', { class: 'library-empty' }, '这份资料文档里还没有按章存档的术语。')
      );
    }
    const groups = new Map();
    for (const mention of mentions) {
      const key = mention.docId || 'unknown';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(mention);
    }
    for (const [docId, items] of groups) {
      const doc = state.docs[docId];
      const group = h(
        'div',
        { class: 'chapter-group' },
        h(
          'div',
          { class: 'chapter-group-title' },
          doc?.title || '来源章节已删除',
          h('span', null, `${items.length} 条`)
        )
      );
      for (const mention of items) {
        const row = h(
          'button',
          { class: 'chapter-term', type: 'button', title: mention.quote || mention.text },
          h('span', { class: 'dot' }),
          h('span', null, mention.text)
        );
        row.addEventListener('click', () => insertIntoEditor(mention.text));
        row.addEventListener('contextmenu', (event) => {
          event.preventDefault();
          const entity = state.library.entities.find((e) => e.id === mention.entityId);
          if (entity) showTermContextMenu(event, entity, mention);
        });
        group.appendChild(row);
      }
      list.appendChild(group);
    }
    updateMergeButton();
    return;
  }
  const notes = state.notes.filter((note) => {
    if (!query) return true;
    const q = query.toLocaleLowerCase();
    return (
      note.title.toLocaleLowerCase().includes(q) ||
      (note.tags || []).some((t) => String(t).toLocaleLowerCase().includes(q))
    );
  });
  if (!notes.length) {
    list.appendChild(h('div', { class: 'library-empty' }, '还没有灵感便签。'));
  }
  for (const note of notes) {
    const item = h(
      'button',
      { class: 'chapter-term', type: 'button' },
      h('span', { class: 'dot', style: 'background:#9fb8d8' }),
      h('span', null, note.title),
      h('span', { class: 'term-meta', style: 'margin-left:auto' }, statusLabel(note.status))
    );
    item.addEventListener('click', () => openNote(note.id));
    list.appendChild(item);
  }
  updateMergeButton();
}

function entityScopeKind(entity) {
  return entity?.scope === 'document' || entity?.scope === 'volume' ? entity.scope : 'workspace';
}


function termScopeName(entity) {
  const scope = entityScopeKind(entity);
  return (
    entity?.scopeName ||
    (scope === 'workspace' ? state.workspace?.name || state.workspace?.title || '未命名文档集' : '')
  );
}

function createTermScopeBadge(entity) {
  const scope = entityScopeKind(entity);
  const name = termScopeName(entity);
  const badge = h('span', { class: 'term-scope-badge no-i18n', dataset: { scope } });
  if (!name) {
    setFormatText(badge, scope === 'document' ? '本文档' : scope === 'volume' ? '本卷宗' : '本工作区', []);
  } else if (scope === 'document') {
    setFormatText(badge, '本文档 · {0}', [name]);
  } else if (scope === 'volume') {
    setFormatText(badge, '本卷宗 · {0}', [name]);
  } else {
    setFormatText(badge, '本工作区 · {0}', [name]);
  }
  badge.title = badge.textContent;
  return badge;
}

function renderTermCard(entity) {
  const count = state.library.mentions.filter((m) => m.entityId === entity.id).length;
  const editing = state.termEditor?.entityId === entity.id;
  const card = h('div', {
    class: `term-card ${state.selectedEntities.has(entity.id) ? 'selected' : ''} ${
      entity.status === 'merged' ? 'merged' : ''
    } ${editing ? 'editing' : ''}`,
    dataset: { entityId: entity.id },
  });
  const checkbox = h('input', {
    class: 'term-check',
    type: 'checkbox',
    checked: state.selectedEntities.has(entity.id),
    title: '选择以合并',
  });
  checkbox.addEventListener('click', (event) => {
    event.stopPropagation();
    if (checkbox.checked) state.selectedEntities.add(entity.id);
    else state.selectedEntities.delete(entity.id);
    card.classList.toggle('selected', checkbox.checked);
    updateMergeButton();
  });
  const top = h(
    'div',
    { class: 'term-top' },
    checkbox,
    h('span', { class: 'term-name', title: entity.canonical }, entity.canonical),
    h('span', { class: 'term-type' }, entity.type || '术语')
  );
  const actions = h(
    'div',
    { class: 'term-actions' },
    h('button', { type: 'button', title: '出现位置', text: '↗' }),
    h('button', { type: 'button', title: '编辑词条', text: '✎' })
  );
  actions.children[0].addEventListener('click', (event) => {
    event.stopPropagation();
    showOccurrences(entity);
  });
  actions.children[1].addEventListener('click', (event) => {
    event.stopPropagation();
    editTermInPanel(entity);
  });
  card.appendChild(top);
  card.appendChild(actions);
  if (entity.aliases?.length) {
    const aliasRow = h('div', { class: 'term-aliases' });
    for (const alias of entity.aliases) {
      const chip = h('button', { class: 'alias-chip', type: 'button', title: '插入这个别名' }, alias);
      chip.addEventListener('click', (event) => {
        event.stopPropagation();
        insertIntoEditor(alias);
      });
      aliasRow.appendChild(chip);
    }
    card.appendChild(aliasRow);
  }
  if (entity.description) card.appendChild(h('div', { class: 'term-desc' }, entity.description));
  const meta = h(
    'div',
    { class: 'term-meta' },
    createTermScopeBadge(entity),
    h('span', { class: 'term-meta-count' }, `${count} 次存档`),
    entity.researchTitles?.length
      ? h(
          'span',
          { class: 'term-meta-src', title: entity.researchTitles.slice(0, 2).join(' · ') },
          entity.researchTitles.slice(0, 2).join(' · ')
        )
      : null
  );
  card.appendChild(meta);
  card.addEventListener('click', () => insertIntoEditor(entity.canonical));
  card.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    showTermContextMenu(event, entity);
  });
  return card;
}

function updateTypeFilter() {
  const select = $('#library-type-filter');
  const current = select.value;
  const types = [...new Set(state.library.entities.map((e) => e.type).filter(Boolean))].sort();
  setHTML(select, '<option value="">全部类型</option>');
  for (const type of types) {
    const option = h('option', { value: type }, type);
    select.appendChild(option);
  }
  select.value = types.includes(current) ? current : '';
  state.typeFilter = select.value;
}

function updateMergeButton() {
  const count = state.selectedEntities.size;
  const button = $('#btn-merge-terms');
  button.disabled = count < 2;
  setText(button, count >= 2 ? `合并选中词条（${count}）` : '合并选中词条');
}

function statusLabel(status) {
  return (
    {
      inbox: '收件箱',
      triaged: '已整理',
      used: '已用',
      archived: '归档',
      discarded: '废弃',
    }[status] || status || '收件箱'
  );
}

function setLibraryTarget() {
  const target = $('#insert-target');
  if (!target) return;
  const tab = activeTab();
  if (!state.workspace) {
    setText(target, '插入到：未打开工作区');
  } else if (!tab) {
    setText(target, '插入到：未打开文档');
  } else {
    const label = `${tab.meta?.type === 'chapter' ? '' : '资料 · '}${tab.title}${
      tab.meta?.path ? `  ·  ${tab.meta.path}` : ''
    }`;
    setHTML(target, `插入到：<strong>${escapeHtml(label)}</strong>`);
  }
}

function refreshLibrary() {
  const result = state.workspace?.library;
  if (result) state.library = result;
  renderLibrary();
  setLibraryTarget();
}

async function insertIntoEditor(text) {
  if (!state.workspace) return;
  const tab = activeTab();
  if (!tab) {
    toast('请先打开一篇文档，再插入词条', { type: 'error' });
    return;
  }
  if (state.vaultLocked) {
    toast('保险箱已锁定', { type: 'error' });
    return;
  }
  const selection = state.editor.getSelection();
  const value = String(text ?? '');
  if (!value) return;
  if (selection.text && selection.text.length > 50) {
    const ok = await confirmModal({
      title: '替换较长的选区？',
      message: `当前选中了 ${selection.text.length} 个字，插入“${value}”会替换整段选区。`,
      confirmText: '替换选区',
    });
    if (!ok) return;
  }
  state.editor.insertText(value);
  state.editor.focus();
  state.lastActivity = Date.now();
}



function renderNotes() {
  const list = $('#notes-list');
  setHTML(list, '');
  if (!state.workspace) {
    list.appendChild(h('div', { class: 'library-empty' }, '打开工作区后，便签会出现在这里。'));
    return;
  }
  const query = state.note.search.trim().toLocaleLowerCase();
  const notes = state.notes
    .filter((note) => {
      if (!query) return true;
      return (
        note.title.toLocaleLowerCase().includes(query) ||
        (note.tags || []).some((t) => String(t).toLocaleLowerCase().includes(query)) ||
        (note.sourceTitle || '').toLocaleLowerCase().includes(query)
      );
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (!notes.length) {
    list.appendChild(
      h('div', { class: 'library-empty' }, '还没有便签。点“＋ 新便签”，把突然冒出的想法留住。')
    );
    return;
  }
  for (const note of notes) {
    const item = h(
      'div',
      { class: `note-item ${state.note.activeId === note.id ? 'active' : ''}`, dataset: { noteId: note.id } },
      h(
        'div',
        { class: 'note-item-top' },
        h('span', { class: 'note-item-title' }, note.title),
        h('span', { class: `note-status ${note.status}` }, statusLabel(note.status))
      )
    );
    const doc = state.docs[note.docId];
    if (doc?.updatedAt) {
      item.appendChild(h('div', { class: 'note-item-meta' }, formatDateTime(doc.updatedAt)));
    }
    if (note.tags?.length) {
      item.appendChild(
        h('div', { class: 'note-item-meta' }, note.tags.map((tag) => `#${tag}`).join(' '))
      );
    }
    item.addEventListener('click', () => openNote(note.id));
    list.appendChild(item);
  }
}

// 旧版本新建便签时会写入固定的“正文草稿……”占位文本；它不是用户内容，
// 打开时按空正文处理，保存后自然清掉，改由 textarea 的 placeholder 提示。
function stripLegacyNotePlaceholder(body) {
  const text = String(body ?? '');
  const match = text.match(/^([\s\S]*?)(?:^|\n)正文草稿……[ \t]*(?:\r?\n)*$/);
  return match ? match[1] : text;
}

async function openNote(noteId) {
  const note = state.notes.find((n) => n.id === noteId);
  if (!note) return;
  if (state.note.activeId && state.note.activeId !== noteId && state.note.dirty) {
    await saveNoteNow();
  }
  
  const openTab = state.tabs.find((tab) => tab.docId === note.docId);
  if (openTab) {
    if (openTab.dirty) await saveTab(openTab, { silent: true });
    removeTabFromUI(note.docId);
  }
  state.note.activeId = note.id;
  const data = await bridge.readDoc(note.docId);
  if (data.error) {
    toast(data.message || '读取便签失败', { type: 'error' });
    return;
  }
  const full = data.content || '';
  state.note.fullContent = full;
  state.note.dirty = false;
  const body = stripLegacyNotePlaceholder(full.replace(/^#\s+.*\n+/, ''));
  $('#note-title').value = note.title || '';
  $('#note-status').value = note.status || 'inbox';
  $('#note-tags').value = (note.tags || []).join(', ');
  $('#note-body').value = body;
  setText($('#note-source'), note.sourceTitle
    ? `来源：${note.sourceTitle}${note.sourceLine ? ` · 第 ${note.sourceLine} 行` : ''}`
    : '独立灵感 · 未关联章节');
  $('#note-editor').hidden = false;
  setText($('#note-save-status'), '已保存');
  renderNotes();
  showInspector('notes');
}

function scheduleNoteSave() {
  state.note.dirty = true;
  setText($('#note-save-status'), '未保存…');
  clearTimeout(state.noteTimer);
  state.noteTimer = setTimeout(saveNoteNow, 650);
}

async function saveNoteNow() {
  const note = state.notes.find((n) => n.id === state.note.activeId);
  if (!note) return;
  const title = $('#note-title').value.trim() || note.title;
  const body = $('#note-body').value;
  const status = $('#note-status').value;
  const tags = $('#note-tags')
    .value.split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const content = `# ${title}\n\n${body}`;
  try {
    const write = await bridge.writeDoc({
      docId: note.docId,
      content,
      encoding: 'utf8',
      eol: '\n',
      bom: false,
    });
    if (write.error) throw new Error(write.message);
    const updated = await bridge.updateNote({ noteId: note.id, title, status, tags });
    if (updated.error) throw new Error(updated.message);
    state.note.dirty = false;
    state.note.fullContent = content;
    note.title = title;
    note.status = status;
    note.tags = tags;
    if (updated.state) syncWorkspaceData(updated.state, { keepEditor: true });
    await reloadResearchDocTabs();
    setText($('#note-save-status'), '已保存');
    renderNotes();
  } catch (err) {
    setText($('#note-save-status'), '保存失败');
    toast(`便签保存失败：${err.message}`, { type: 'error' });
  }
}

async function createNoteFromSelection() {
  if (!state.workspace) return;
  const tab = activeTab();
  const selection = state.editor?.getSelection();
  const payload = {
    sourceDocId: tab?.docId || null,
    sourceQuote: selection?.text || '',
    sourceLine: selection?.line || 0,
    targetResearchDocId: state.currentResearchDocId || undefined,
  };
  const result = await bridge.createNote(payload);
  if (result.error) {
    toast(result.message || '新建便签失败', { type: 'error' });
    return;
  }
  if (result.state) syncWorkspaceData(result.state, { keepEditor: true });
  state.currentResearchDocId = result.researchDoc?.id || state.currentResearchDocId;
  renderResearchTabs();
  await reloadResearchDocTabs();
  showInspector('notes');
  await openNote(result.note.id);
  toast('便签已保存，资料文档里多了一条回链', {
    type: 'success',
    actionLabel: '查看回链',
    onAction: () => {
      showInspector('library');
      if (result.researchDoc?.id) {
        state.currentResearchDocId = result.researchDoc.id;
        renderResearchTabs();
      }
      renderLibrary();
    },
  });
}



function queueExternalConflict(docId, info = {}) {
  if (!docId || state.readOnly) return;
  state.external.queue.push({ docId, info });
  processExternalQueue().catch((err) => console.error(err));
}

function externalDiffSummary(tab, externalContent) {
  const lines = diffLines(tab.savedContent || '', externalContent || '');
  let added = 0;
  let removed = 0;
  const preview = [];
  for (const line of lines) {
    if (line.type === 'add') added += 1;
    else if (line.type === 'del') removed += 1;
    if (line.type !== 'equal' && preview.length < 10) preview.push(line);
  }
  return { added, removed, preview, total: added + removed };
}

function showExternalConflictModal({ tab, external, deleted }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const summary = external?.content ? externalDiffSummary(tab, external.content) : null;
    const body = h(
      'div',
      null,
      h(
        'p',
        { style: 'margin:0 0 8px;line-height:1.8' },
        deleted
          ? `磁盘上的「${tab.title}」已经被外部删除。当前编辑区里的内容还在，MoCoWord不会静默丢弃任何一份。`
          : `磁盘上的「${tab.title}」已被外部修改。${tab.dirty ? '你有未保存的修改。' : '当前标签没有未保存修改。'}`
      ),
      summary
        ? h(
            'div',
            null,
            h(
              'div',
              { class: 'form-hint', style: 'margin-bottom:4px' },
              `与上次保存相比：外部版本新增 ${summary.added} 行，删除 ${summary.removed} 行。`
            ),
            h(
              'div',
              { class: 'conflict-diff' },
              summary.preview.map((line) =>
                h(
                  'div',
                  { class: line.type === 'add' ? 'add' : 'del' },
                  `${line.type === 'add' ? '+ ' : '- '}${line.text}`
                )
              )
            )
          )
        : null,
      h(
        'div',
        { class: 'form-hint', style: 'margin-top:8px' },
        '“保留我的”会覆盖磁盘上的外部版本；“载入外部”会放弃本地未保存修改；“另存副本”会先把本地内容保存成一份新文档，再载入外部版本。'
      )
    );
    const actions = [];
    if (!deleted) {
      actions.push({
        label: '载入外部版本',
        onClick: () => {
          finish('load');
          api.close();
        },
      });
    }
    actions.push({
      label: '保留我的',
      primary: !deleted,
      onClick: () => {
        finish('keep');
        api.close();
      },
    });
    actions.push({
      label: '另存副本',
      onClick: () => {
        finish('copy');
        api.close();
      },
    });
    if (deleted) {
      actions.push({
        label: '关闭标签',
        onClick: () => {
          finish('close');
          api.close();
        },
      });
    }
    actions.push({
      label: '稍后处理',
      onClick: () => {
        finish('later');
        api.close();
      },
    });
    const api = openModal({
      title: deleted ? '外部文件已删除' : '外部文件已更新',
      subtitle: tab.meta?.path || tab.title,
      body,
      width: 'wide',
      actions,
      onClose: () => finish('later'),
    });
  });
}

async function loadExternalIntoDoc(tab, external) {
  const adopted = await bridge.adoptExternalDoc(tab.docId);
  if (adopted.error) throw new Error(adopted.message || '载入外部版本失败');
  const wasActive = state.activeId === tab.docId;
  if (wasActive && state.annotationPopup.open) {
    
    closeAnnotationPopup({ flush: false });
    closeAnnotationPicker();
  }
  const selection = wasActive ? state.editor.getSelection() : tab.selection;
  const scroll = wasActive ? state.editor.getScroll() : tab.scroll;
  tab.content = adopted.content;
  tab.styles = Array.isArray(adopted.styles) ? adopted.styles : [];
  tab.savedContent = adopted.content;
  setTabWordCount(tab, countWords(adopted.content));
  tab.diskHash = adopted.hash || null;
  tab.dirty = false;
  tab.conflict = false;
  tab.meta = { ...(tab.meta || {}), ...(adopted.doc || {}) };
  if (adopted.doc?.title) tab.title = adopted.doc.title;
  if (adopted.state) {
    state.workspace = adopted.state;
    state.docs = adopted.state.docs || state.docs;
    state.tree = adopted.state.tree || state.tree;
  }
  if (wasActive) {
    state.suppressChange = true;
    state.editor.setDoc(adopted.content);
    state.editor.setStyles(tab.styles);
    state.suppressChange = false;
    if (selection) state.editor.setSelection(selection.from, selection.to, false);
    state.editor.setScroll(scroll);
    state.editor.setDocContext({ docPath: tab.meta?.path || '', docId: tab.docId });
  }
  renderTabs();
  renderTree();
  renderChapterList();
  updateAnnotationUi();
  updateStatus();
  renderOutline();
  state.editor.refreshImages();
}

async function processExternalQueue() {
  if (state.external.active || !state.external.queue.length) return;
  state.external.active = true;
  try {
    while (state.external.queue.length) {
      const item = state.external.queue.shift();
      const tab = state.tabs.find((entry) => entry.docId === item.docId);
      if (!tab) continue;
      let external = null;
      if (item.info?.exists === false && !state.docs[item.docId]) {
        external = { exists: false, doc: null, hash: null, content: null };
      } else {
        try {
          external = await bridge.externalDoc(item.docId);
        } catch (_) {
          continue;
        }
        if (external?.error) continue;
      }
      const unplacedWarning = (external?.sidecarWarnings || []).find(
        (warning) => warning.code === 'sidecar-unplaced'
      );
      if (unplacedWarning) {
        toast(
          trFormat('外部修改后有 {0} 条标记暂未定位；它们仍保存在旁车资料中，不会丢失。', [unplacedWarning.count]),
          { type: 'info', duration: 6000 }
        );
      }
      if (external?.exists) {
        if (external.hash && external.hash === tab.diskHash) continue;
        if (external.content === tab.savedContent) continue;
        // Watch events can race with our own save response. If the disk content
        // is already identical to what the editor holds, there is nothing to
        // resolve: adopt the hash and clear the dirty flag silently.
        if (external.content === tab.content) {
          tab.savedContent = external.content;
          setTabWordCount(tab, countWords(external.content));
          tab.diskHash = external.hash || tab.diskHash;
          tab.dirty = false;
          tab.conflict = false;
          if (Array.isArray(external.styles)) tab.styles = external.styles;
          updateTabDirty(tab);
          renderTabs();
          updateStatus();
          continue;
        }
      }
      const action = await showExternalConflictModal({
        tab,
        external,
        deleted: !external?.exists,
      });
      if (action === 'later') {
        if (!external?.exists) tab.conflict = true;
        continue;
      }
      if (action === 'close') {
        await discardTab(tab.docId);
        continue;
      }
      if (action === 'keep') {
        const ok = external?.exists
          ? await confirmModal({
              title: '用当前内容覆盖外部版本？',
              message: '磁盘上的外部修改会被当前编辑区内容覆盖。此保存会作为一次普通保存写入磁盘。',
              confirmText: '覆盖保存',
              danger: true,
            })
          : true;
        if (ok) {
          const recreated = !state.docs[tab.docId];
          const result = await bridge.writeDoc({
            docId: tab.docId,
            content: tab.content,
            styles: tab.styles || [],
            encoding: tab.encoding || 'utf8',
            eol: tab.eol || '\n',
            bom: tab.bom === true,
            baseHash: external?.hash || tab.diskHash,
            force: true,
            recreatePath: tab.meta?.path || state.docs[tab.docId]?.path || '',
            recreateTitle: tab.title || '',
            recreateType: state.docs[tab.docId]?.type || tab.meta?.type || 'chapter',
          });
          if (result.error) {
            toast(result.message || '保存失败', { type: 'error' });
            continue;
          }
          tab.savedContent = tab.content;
          setTabWordCount(tab, countWords(tab.content));
          tab.diskHash = result.hash || null;
          tab.dirty = false;
          tab.conflict = false;
          if (result.doc) {
            tab.meta = { ...(tab.meta || {}), ...(result.doc || {}) };
            state.docs[tab.docId] = { ...(state.docs[tab.docId] || {}), ...(result.doc || {}) };
          }
          if (recreated) {
            renderTree();
            renderChapterList();
          }
          renderTabs();
          updateStatus();
          toast('已保留当前内容并覆盖外部文件', { type: 'success' });
        }
        continue;
      }
      if (action === 'copy') {
        const copy = await bridge.saveDocCopy({
          docId: tab.docId,
          content: tab.content,
          path: tab.meta?.path || state.docs[tab.docId]?.path || '',
          title: tab.title || tab.meta?.title || '',
          type: state.docs[tab.docId]?.type || tab.meta?.type || 'chapter',
        });
        if (copy.error) {
          toast(copy.message || '另存副本失败', { type: 'error' });
          continue;
        }
        if (copy.state) {
          state.workspace = copy.state;
          state.docs = copy.state.docs || state.docs;
          state.tree = copy.state.tree || state.tree;
          renderTree();
          renderChapterList();
        }
        if (external?.exists) {
          await loadExternalIntoDoc(tab, external);
        } else {
          await discardTab(tab.docId);
        }
        toast(`本地内容已另存为「${copy.doc.title}」，原文档${external?.exists ? '已载入外部版本' : '标签已关闭'}。`, {
          type: 'success',
          duration: 7000,
          actionLabel: '打开副本',
          onAction: () => openDoc(copy.doc.id),
        });
        continue;
      }
      if (action === 'load') {
        const ok = tab.dirty
          ? await confirmModal({
              title: '放弃本地未保存修改并载入外部版本？',
              message: '本地未保存的修改会被外部版本替换。建议先点“另存副本”。',
              confirmText: '载入外部版本',
              danger: true,
            })
          : true;
        if (!ok) continue;
        try {
          await loadExternalIntoDoc(tab, external);
          toast('已载入外部版本', { type: 'success' });
        } catch (err) {
          toast(err.message, { type: 'error' });
        }
      }
    }
  } finally {
    state.external.active = false;
    if (state.external.queue.length) setTimeout(() => processExternalQueue(), 50);
  }
}

let externalRescanTimer = null;
const externalPendingDeletedIds = new Set();

function scheduleExternalRescan(deferredDeletedIds = []) {
  for (const id of Array.isArray(deferredDeletedIds) ? deferredDeletedIds : []) {
    if (id) externalPendingDeletedIds.add(id);
  }
  clearTimeout(externalRescanTimer);
  externalRescanTimer = setTimeout(async () => {
    externalRescanTimer = null;
    if (!state.workspace || state.readOnly) {
      externalPendingDeletedIds.clear();
      return;
    }
    let data = null;
    try {
      data = await bridge.rescanWorkspace();
      if (data && !data.error) syncWorkspaceData(data);
    } catch (_) {
      data = null;
    }
    const rescanOk = Boolean(data && !data.error);
    const pendingIds = [...externalPendingDeletedIds];
    externalPendingDeletedIds.clear();
    for (const docId of pendingIds) {
      if (rescanOk && state.docs[docId]) {
        // 扫描后按内容指纹找回为同一 docId（外部改名/移动），标签继续沿用新路径。
        const tab = state.tabs.find((item) => item.docId === docId);
        if (tab) {
          tab.meta = { ...tab.meta, ...(state.docs[docId] || {}) };
          if (tab.meta.title) tab.title = tab.meta.title;
        }
        if (state.activeId === docId) {
          state.editor?.setDocContext?.({ docPath: state.docs[docId].path || '', docId });
          updateStatus();
        }
        renderTabs();
      } else {
        queueExternalConflict(docId, { exists: false, force: true });
      }
    }
  }, 500);
}

function handleExternalChange(payload = {}) {
  if (!state.workspace || state.readOnly) return;
  const deferredDeletedIds = [];
  if (payload.manifestChanged) {
    const now = Date.now();
    if (now - state.external.manifestNotifiedAt > 2500) {
      state.external.manifestNotifiedAt = now;
      toast('工作区清单 project.json 被外部修改。墨Co没有自动写回；建议确认后重新打开工作区刷新。', {
        type: 'info',
        duration: 8000,
        actionLabel: '重新载入工作区',
        onAction: async () => {
          const ok = await confirmModal({
            title: '重新载入工作区？',
            message: '会先保存当前标签，然后重新扫描磁盘。外部对 project.json 的修改将按外部文件为准。',
            confirmText: '重新载入',
          });
          if (!ok) return;
          await saveAllTabs();
          const data = await bridge.currentWorkspace();
          if (data && !data.error) syncWorkspaceData(data);
        },
      });
    }
  }
  if (payload.assetChanged) {
    state.assetVersion = (state.assetVersion || 0) + 1;
    refreshAssetStats().catch(() => {});
    state.editor?.refreshImages();
    toast('检测到图片资产在外部发生变化，编辑器与预览已刷新。', { type: 'info', duration: 3000 });
  }
  const openDocs = new Set(state.tabs.map((tab) => tab.docId));
  const changed = Array.isArray(payload.docs) ? payload.docs : [];
  let queued = false;
  for (const doc of changed) {
    if (!openDocs.has(doc.docId)) continue;
    if (doc.exists === false && payload.needsRescan) {
      // 外部改名/移动到其它文件夹会先表现为旧路径消失 + 新文件出现；等补扫按指纹确认
      // 是否仍是同一文档，再决定是否弹出“外部文件已删除”。
      deferredDeletedIds.push(doc.docId);
      continue;
    }
    queueExternalConflict(doc.docId, { exists: doc.exists !== false, force: true });
    queued = true;
  }
  if (payload.needsRescan || deferredDeletedIds.length) {
    scheduleExternalRescan(deferredDeletedIds);
  }
  if (!queued && changed.length) {
    const names = changed.map((doc) => doc.title || doc.path).slice(0, 3).join('、');
    toast(`检测到外部文件变化：${names}${changed.length > 3 ? ' 等' : ''}。未打开的文档将在下次打开时读取磁盘版本。`, {
      type: 'info',
      duration: 4500,
      actionLabel: '刷新清单',
      onAction: async () => {
        const ok = await confirmModal({
          title: '重新扫描工作区？',
          message: '会按磁盘上的文件和正文更新标题、字数与清单。外部对 project.json 的修改以外部文件为准。',
          confirmText: '刷新',
        });
        if (!ok) return;
        const data = await bridge.refreshExternal();
        if (data && !data.error) {
          syncWorkspaceData(data);
          toast('清单已刷新', { type: 'success' });
        } else if (data?.error) {
          toast(data.message || '刷新失败', { type: 'error' });
        }
      },
    });
  }
}



function accessWatchTime(ms) {
  const value = Number(ms) || 0;
  return value ? formatDateTime(new Date(value).toISOString()) : '';
}

function renderAccessWatchLine(node, info) {
  if (!node || !node.isConnected) return;
  const count = Number(info?.count) || 0;
  if (count > 0) {
    const time = accessWatchTime(info.lastAt);
    setText(
      node,
      time
        ? `外部访问监控：已捕获 ${count} 次打开（最近 ${time}）`
        : `外部访问监控：已捕获 ${count} 次打开`
    );
  } else {
    setText(
      node,
      info?.watching ? '外部访问监控：运行中，尚未捕获外部打开' : '外部访问监控：仅保险箱运行时可用'
    );
  }
}

async function refreshAccessWatchLine(node) {
  try {
    const info = await bridge.accessWatchInfo();
    if (!node.isConnected) return;
    if (!info || info.error) {
      setText(node, '外部访问监控：不可用');
      return;
    }
    state.accessWatch = info;
    renderAccessWatchLine(node, info);
  } catch (_) {
    if (node.isConnected) setText(node, '外部访问监控：不可用');
  }
}

function renderSecurity() {
  const card = $('#security-card');
  if (!card) return;
  setHTML(card, '');
  const badge = $('#security-type-badge');
  if (!state.workspace) {
    card.appendChild(h('h3', null, '未打开工作区'));
    card.appendChild(h('p', null, '打开普通文件夹，或新建一个加密保险箱。'));
    setText(badge, '未打开');
    return;
  }
  const isVault = state.workspace.type === 'vault';
  setText(badge, isVault ? '加密保险箱' : '普通文件夹');
  card.className = `security-card ${isVault ? '' : 'warning'}`;
  card.appendChild(h('h3', null, isVault ? 'AES-256-GCM 保险箱' : '普通文件夹 · 未加密'));
  card.appendChild(
    h(
      'p',
      null,
      isVault
        ? '正文、资料、便签按对象加密存储。锁定后内存密钥清零，磁盘不保留明文。'
        : '其它程序可以直接读取这个文件夹里的文件。要防止随意读取，请新建加密保险箱。'
    )
  );
  card.appendChild(h('div', { class: 'path' }, state.workspace.root || ''));
  if (state.workspace.lastBackupAt) {
    const age = formatAge(state.workspace.lastBackupAt);
    card.appendChild(
      h(
        'p',
        { style: 'margin-top:6px;color:var(--text-2)' },
        `上次手动备份：${formatDateTime(state.workspace.lastBackupAt)}（${age}）。备份是可选建议，不会自动执行。`
      )
    );
  } else {
    card.appendChild(
      h(
        'p',
        { style: 'margin-top:6px;color:var(--text-3)' },
        '还没有手动备份过。备份完全可选，不备份也不影响保存、解锁与写作；需要时可在“备份与恢复”里操作。'
      )
    );
  }
  if (isVault) {
    const recoveryLine = h('p', { class: 'security-recovery-line' }, '密码找回：读取中…');
    card.appendChild(recoveryLine);
    bridge
      .recoveryInfo()
      .then((info) => {
        if (!recoveryLine.isConnected) return;
        if (info && !info.error && info.available) {
          setText(
            recoveryLine,
            info.highSecurity === true
              ? '密码找回：已启用（3 个安全问题，高安全模式：需 Windows Hello 二次确认）'
              : info.wait?.enabled
                ? `密码找回：已启用（3 个安全问题，可免回答等待 ${info.wait.minDays}–${info.wait.maxDays} 天）`
                : '密码找回：已启用（3 个安全问题，未开启免回答等待）'
          );
        } else {
          setText(
            recoveryLine,
            info && !info.error && info.reason === 'not-configured' ? '密码找回：未启用' : '密码找回：不可用'
          );
        }
      })
      .catch(() => {
        if (recoveryLine.isConnected) setText(recoveryLine, '密码找回：不可用');
      });
    const watchLine = h(
      'p',
      { class: 'security-recovery-line', id: 'access-watch-line' },
      '外部访问监控：读取中…'
    );
    card.appendChild(watchLine);
    refreshAccessWatchLine(watchLine);
  }
  const genInput = $('#set-backup-generations');
  const remindInput = $('#set-backup-reminder');
  if (genInput && document.activeElement !== genInput) {
    genInput.value = state.settings?.backup?.keepGenerations ?? 3;
  }
  if (remindInput && document.activeElement !== remindInput) {
    remindInput.value = state.settings?.backup?.reminderDays ?? 7;
  }
  $('#btn-lock-now').hidden = !isVault;
  const vaultRecoveryBtn = $('#btn-vault-recovery');
  if (vaultRecoveryBtn) vaultRecoveryBtn.hidden = !isVault || state.readOnly === true;
  const vaultFilesBtn = $('#btn-vault-files');
  if (vaultFilesBtn) vaultFilesBtn.hidden = !isVault;
  $('#btn-backup-panel').hidden = state.readOnly === true;
  $('#btn-backup').hidden = state.readOnly === true;
  $('#set-author').value = state.workspace.author || state.settings?.writing.author || '';
  const trashDays = $('#set-trash-days');
  const trashMax = $('#set-trash-max');
  if (trashDays && document.activeElement !== trashDays) {
    trashDays.value = state.settings?.trash?.retentionDays ?? 30;
  }
  if (trashMax && document.activeElement !== trashMax) {
    trashMax.value = state.settings?.trash?.maxItems ?? 100;
  }
  syncAppearanceControls();
  updateImportEntryPoints();
}

let assetStatsTimer = null;

function assetStatsPanelVisible() {
  const panel = $('#insp-security');
  if (!panel || panel.hidden || panel.offsetParent === null) return false;
  const block = $('#asset-stats-block');
  return Boolean(block && !block.hidden);
}

function scheduleAssetStatsRefresh(delay = 0) {
  if (assetStatsTimer) clearTimeout(assetStatsTimer);
  assetStatsTimer = setTimeout(() => {
    assetStatsTimer = null;
    if (!state.workspace || !state.settings) return;
    if (!assetStatsPanelVisible()) return;
    refreshAssetStats().catch(() => {});
  }, Math.max(0, Number(delay) || 0));
}

async function refreshAssetStats() {
  if (!state.workspace) {
    const node = $('#asset-stats');
    if (node) setText(node, '尚未打开工作区。');
    return null;
  }
  if (state.readOnly && state.workspace.type === 'vault') {
    const node = $('#asset-stats');
    if (node) setText(node, '只读备份：图片资产统计需要解锁后只读打开。');
    return null;
  }
  const result = await bridge.assetStats();
  if (result.error) {
    const node = $('#asset-stats');
    if (node) setText(node, result.message || '统计失败');
    return null;
  }
  state.assets.stats = result;
  const node = $('#asset-stats');
  if (node) {
    setHTML(node, '');
    const mb = (result.totalBytes / 1024 / 1024).toFixed(2);
    node.appendChild(
      h(
        'div',
        { class: 'asset-stats-line' },
        h('span', null, h('strong', null, String(result.count)), ' 张图片'),
        h('span', null, h('strong', null, `${mb} MB`), ' 总大小'),
        h('span', null, '引用 ', h('strong', null, String(result.referenced)), ' 张'),
        h('span', null, '未引用 ', h('strong', null, String(result.unused)), ' 张'),
        result.missing ? h('span', { style: 'color:var(--danger)' }, '缺失 ', h('strong', null, String(result.missing)), ' 张') : null
      )
    );
    node.appendChild(
      h('div', { style: 'margin-top:4px' }, `单张上限 256MB；图片保存在工作区 assets/（保险箱内加密）。TXT/Markdown 导出在含图片时会被禁用。`)
    );
  }
  return result;
}



function canImportToVault() {
  return Boolean(
    state.workspace &&
      state.workspace.type === 'vault' &&
      !state.vaultLocked &&
      state.readOnly !== true
  );
}

function updateImportEntryPoints() {
  const isVault = Boolean(state.workspace && state.workspace.type === 'vault' && !state.vaultLocked);
  const readOnly = state.readOnly === true;
  for (const selector of ['#btn-import-docs', '#btn-security-import']) {
    const btn = $(selector);
    if (!btn) continue;
    btn.hidden = !isVault;
    btn.disabled = isVault && readOnly;
    setAttr(
      btn,
      'title',
      readOnly
        ? '只读备份不能导入文档'
        : '从本机导入 Markdown / TXT 文档到保险箱（AES-256-GCM 加密保存，源文件不修改或删除）'
    );
  }
}

function closeImportDialogForSafety() {
  const dialog = activeImportDialog;
  if (!dialog) return;
  activeImportDialog = null;
  try {
    dialog.dispose();
  } catch (_) {
    
  }
}

function formatImportBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function formatImportTime(ms) {
  const value = Number(ms);
  if (!value) return '—';
  return formatDateTime(new Date(value).toISOString()) || '—';
}

function importVolumeFolder(volume) {
  if (!volume) return '';
  if (volume.folder) return volume.folder;
  if (volume.title && volume.title !== '未分卷') return `正文/${volume.title}`;
  return '';
}

function importEntryTypeLabel(entry) {
  const ext = String(entry.ext || '').toLowerCase();
  if (ext === '.md' || ext === '.markdown') return 'Markdown';
  if (ext === '.txt') return 'TXT';
  return ext ? ext.replace(/^\./, '').toUpperCase() : '文件';
}

function normalizeFsKey(value) {
  return String(value || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function isSameOrInsidePath(parent, child) {
  const p = normalizeFsKey(parent);
  const c = normalizeFsKey(child);
  if (!p || !c) return false;
  if (p === c) return true;
  return c.startsWith(`${p}\\`);
}

function openImportModal() {
  if (!state.workspace) {
    toast('请先打开并解锁加密保险箱', { type: 'error' });
    return;
  }
  if (state.workspace.type !== 'vault') {
    toast('只有加密保险箱支持导入外部文档', { type: 'error' });
    return;
  }
  if (state.vaultLocked) return;
  if (state.readOnly || !canImportToVault()) {
    toast('只读备份不能导入文档', { type: 'error' });
    return;
  }
  if (activeImportDialog) return;
  
  setHTML($('#toast-root'), '');

  const active = activeDoc();
  const preferredVolumeId =
    active?.type === 'chapter' && state.volumes.some((v) => v.id === active.volumeId)
      ? active.volumeId
      : state.volumes[0]?.id || null;

  const nav = {
    locations: { quick: [], drives: [] },
    history: [],
    index: -1,
    current: null,
    parent: null,
    entries: [],
    entryByPath: new Map(),
    truncated: false,
    total: 0,
    loading: true,
    listError: '',
    listSeq: 0,
    onlySupported: false,
    selected: new Map(),
    activePath: null,
    preview: null,
    previewLoading: false,
    previewSeq: 0,
    previewError: '',
    targetType: 'chapter',
    volumeId: preferredVolumeId,
    addH1: true,
    showNewVolume: false,
    creatingVolume: false,
    volumeError: '',
    importing: false,
    importStatusText: '',
    importError: null,
    jobId: null,
    closed: false,
  };
  const refs = {};

  
  refs.backBtn = h('button', { id: 'imp-back', class: 'icon-btn imp-tool-btn', type: 'button', title: '后退', 'aria-label': '后退', text: '←' });
  refs.forwardBtn = h('button', { id: 'imp-forward', class: 'icon-btn imp-tool-btn', type: 'button', title: '前进', 'aria-label': '前进', text: '→' });
  refs.upBtn = h('button', { id: 'imp-up', class: 'icon-btn imp-tool-btn', type: 'button', title: '上一级（Backspace）', 'aria-label': '上一级', text: '↑' });
  refs.refreshBtn = h('button', { id: 'imp-refresh', class: 'icon-btn imp-tool-btn', type: 'button', title: '刷新当前文件夹', 'aria-label': '刷新', text: '↻' });
  refs.address = h('input', {
    id: 'imp-address',
    class: 'imp-address-input',
    type: 'text',
    spellcheck: 'false',
    autocomplete: 'off',
    placeholder: '输入文件夹完整路径后回车，例如 C:\\Users\\你的名字\\Documents',
    'aria-label': '文件夹路径',
  });
  const addressForm = h(
    'form',
    {
      class: 'imp-address-form',
      onsubmit: (event) => {
        event.preventDefault();
        navigateTo(refs.address.value);
      },
    },
    refs.address
  );
  refs.filterToggle = h('input', { id: 'imp-only-supported', type: 'checkbox' });
  const toolbar = h(
    'div',
    { class: 'importer-toolbar' },
    h('div', { class: 'imp-nav-btns' }, refs.backBtn, refs.forwardBtn, refs.upBtn, refs.refreshBtn),
    addressForm,
    h('label', { class: 'imp-filter-toggle', title: '隐藏当前文件夹中不可导入的文件（仍保留子文件夹）' }, refs.filterToggle, h('span', null, '只显示可导入'))
  );
  refs.error = h('div', { id: 'imp-path-error', class: 'imp-path-error', hidden: true, role: 'alert' });

  refs.side = h('aside', { class: 'importer-side', id: 'imp-side', 'aria-label': '位置' });
  refs.list = h('div', { class: 'imp-list', role: 'list' });
  refs.listScroll = h('div', { class: 'imp-list-scroll', tabindex: '0', 'aria-label': '文件夹内容' }, refs.list);
  refs.truncated = h('div', { class: 'imp-truncated', hidden: true });
  refs.listStatus = h('span', { class: 'imp-list-status' });
  refs.selectAllBtn = h('button', { id: 'imp-select-all', class: 'mini-btn imp-select-all', type: 'button', text: '全选可导入' });
  const listPane = h(
    'section',
    { class: 'importer-listpane', 'aria-label': '文件列表' },
    h(
      'div',
      { class: 'imp-list-head' },
      h('span'),
      h('span'),
      h('span', null, '名称'),
      h('span', null, '修改时间'),
      h('span', null, '大小'),
      h('span', null, '类型')
    ),
    refs.truncated,
    refs.listScroll,
    h('div', { class: 'imp-list-foot' }, refs.listStatus, refs.selectAllBtn)
  );

  refs.previewBody = h('div', { class: 'imp-preview-body' });
  const previewPane = h('section', { class: 'importer-preview', id: 'imp-preview' }, h('div', { class: 'imp-pane-title' }, '预览'), refs.previewBody);

  refs.radioChapter = h('input', { type: 'radio', name: 'imp-target-type', value: 'chapter' });
  refs.radioResearch = h('input', { type: 'radio', name: 'imp-target-type', value: 'research' });
  refs.radioChapterCard = h(
    'label',
    { class: 'radio-card imp-radio-card' },
    refs.radioChapter,
    h('span', null, h('strong', null, '正文 / 章节'), h('small', null, '写入指定分卷，加入书内顺序与章节列表'))
  );
  refs.radioResearchCard = h(
    'label',
    { class: 'radio-card imp-radio-card' },
    refs.radioResearch,
    h('span', null, h('strong', null, '资料文档'), h('small', null, '写入 资料/，登记到资料库'))
  );
  refs.volumeSelect = h('select', { id: 'imp-volume', class: 'imp-select', 'aria-label': '目标分卷' });
  refs.newVolumeToggle = h('button', { id: 'imp-toggle-new-volume', class: 'text-btn imp-inline-link', type: 'button', text: '＋ 新建分卷…' });
  refs.newVolumeInput = h('input', {
    id: 'imp-new-volume-name',
    class: 'imp-text-input',
    type: 'text',
    placeholder: '新分卷名称，例如：第三卷 白塔',
    autocomplete: 'off',
    maxlength: '80',
  });
  refs.newVolumeCreate = h('button', { id: 'imp-new-volume-create', class: 'mini-btn accent', type: 'button', text: '创建并选中' });
  refs.volumeError = h('div', { class: 'form-error imp-volume-error', hidden: true });
  refs.newVolumeBox = h(
    'div',
    { class: 'imp-new-volume', hidden: true },
    h('div', { class: 'imp-inline-row' }, refs.newVolumeInput, refs.newVolumeCreate),
    refs.volumeError
  );
  refs.volumeField = h(
    'div',
    { class: 'imp-field', id: 'imp-volume-field' },
    h('label', { class: 'imp-label', for: 'imp-volume' }, '目标分卷'),
    refs.volumeSelect,
    h('div', { class: 'imp-inline-actions' }, refs.newVolumeToggle),
    refs.newVolumeBox
  );
  refs.researchTarget = h(
    'div',
    { class: 'imp-field', id: 'imp-research-target', hidden: true },
    h('label', { class: 'imp-label' }, '目标位置'),
    h('div', { class: 'imp-static-target', id: 'imp-research-target-value' }, '资料/（自动）'),
    h('div', { class: 'imp-hint' }, '放入 资料/ 文件夹并自动登记到资料库；同名文件自动编号为“名称 (2)”。')
  );
  refs.addH1 = h('input', { id: 'imp-add-h1', type: 'checkbox', checked: true });
  const settingsPane = h(
    'section',
    { class: 'importer-settings', id: 'imp-settings' },
    h('div', { class: 'imp-pane-title' }, '导入设置'),
    h('div', { class: 'imp-field' }, h('span', { class: 'imp-label' }, '导入为'), h('div', { class: 'imp-radio-row' }, refs.radioChapterCard, refs.radioResearchCard)),
    refs.volumeField,
    refs.researchTarget,
    h(
      'div',
      { class: 'imp-field' },
      h('label', { class: 'imp-check-row' }, refs.addH1, h('span', null, '无标题时补一级标题（# 文件名）')),
      h(
        'div',
        { class: 'imp-hint' },
        '默认勾选：若正文开头没有一级标题（# 标题），自动写入“# 文件名”；已有 YAML frontmatter 时写在 frontmatter 之后，不破坏元数据。这会写入正文；取消勾选则保留原文。'
      )
    ),
    h(
      'div',
      { class: 'imp-hint imp-file-rules' },
      '仅支持 .md / .markdown / .txt 整文件导入；.markdown 统一保存为 .md，.txt 保留 .txt；同名不覆盖，自动改为“名称 (2)”。不限制常见的文件大小与批量篇数，仅受内存与磁盘空间限制。'
    )
  );
  const rightPane = h('aside', { class: 'importer-right' }, previewPane, settingsPane);
  refs.importErrors = h('div', { class: 'imp-import-errors', id: 'imp-import-errors', hidden: true, role: 'alert' });
  refs.summary = h('div', { class: 'imp-summary-text', id: 'imp-summary-text' });
  const summaryBar = h('div', { class: 'importer-summary' }, refs.importErrors, refs.summary);
  const shell = h(
    'div',
    { class: 'importer-shell' },
    toolbar,
    refs.error,
    h('div', { class: 'importer-main' }, refs.side, listPane, rightPane),
    summaryBar
  );

  
  const isClosed = () => nav.closed;

  function setPathError(message) {
    if (!message) {
      refs.error.hidden = true;
      setText(refs.error, '');
      return;
    }
    setText(refs.error, message);
    refs.error.hidden = false;
  }

  function clearPathError() {
    setPathError('');
  }

  function clearImportError() {
    if (!nav.importError) return;
    nav.importError = null;
    renderImportErrors();
  }

  function renderImportErrors() {
    if (!refs.importErrors) return;
    const box = refs.importErrors;
    setHTML(box, '');
    const err = nav.importError;
    if (!err) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.appendChild(h('strong', null, '导入失败，未写入任何文档'));
    if (err.message) box.appendChild(h('div', null, err.message));
    const details = Array.isArray(err.details) ? err.details : [];
    if (details.length) {
      box.appendChild(h('div', null, '请处理以下问题后重试（当前选择与设置已保留）：'));
      box.appendChild(h('ul', null, details.map((line) => h('li', null, String(line)))));
    } else {
      box.appendChild(h('div', null, '当前选择与设置已保留，可重试或取消。'));
    }
  }

  function targetLabel() {
    if (nav.targetType === 'research') return '资料/（自动）';
    const vol = state.volumes.find((v) => v.id === nav.volumeId);
    if (!vol) return '未选择分卷';
    const folder = importVolumeFolder(vol);
    return folder ? `${folder}/` : '工作区根目录/';
  }

  function visibleEntries() {
    return nav.entries.filter((entry) => entry.isDirectory || !nav.onlySupported || entry.supported === true);
  }

  function updateListFoot() {
    const visible = visibleEntries();
    const supported = visible.filter((entry) => entry.supported === true);
    if (refs.selectAllBtn) {
      refs.selectAllBtn.disabled = nav.importing || nav.loading || !supported.length;
      const allSelected = supported.length > 0 && supported.every((entry) => nav.selected.has(entry.path));
      setText(refs.selectAllBtn, allSelected ? '取消全选' : '全选可导入');
    }
    if (!refs.listStatus) return;
    if (nav.loading) {
      setText(refs.listStatus, '正在读取文件夹…');
      return;
    }
    if (nav.listError) {
      setText(refs.listStatus, nav.listError);
      return;
    }
    if (!nav.current) {
      setText(refs.listStatus, '尚未打开文件夹');
      return;
    }
    const supportedCount = nav.entries.filter((entry) => entry.supported === true).length;
    let text = `显示 ${visible.length} 项 · 可导入 ${supportedCount} 篇`;
    if (nav.truncated) text += ` · 仅显示前 ${nav.entries.length} / ${nav.total} 项`;
    setText(refs.listStatus, text);
    setAttr(refs.listStatus, 'title', text);
  }

  function updateNavButtons() {
    const busy = nav.importing || nav.loading;
    refs.backBtn.disabled = busy || nav.index <= 0;
    refs.forwardBtn.disabled = busy || nav.index < 0 || nav.index >= nav.history.length - 1;
    refs.upBtn.disabled = busy || !nav.parent;
    refs.refreshBtn.disabled = busy || !nav.current;
  }

  function updateSummary() {
    const count = nav.selected.size;
    let totalBytes = 0;
    for (const entry of nav.selected.values()) totalBytes += Number(entry.size) || 0;
    if (refs.summary) {
      if (nav.importing) setText(refs.summary, nav.importStatusText || '正在导入…');
      else if (!count) {
        setText(refs.summary, `已选 0 篇 · 请选择要导入的 Markdown / TXT 文档 · 目标：${targetLabel()} · 导入后由保险箱加密保存，源文件不修改或删除`);
      } else {
        setText(refs.summary, `已选 ${count} 篇 · 合计 ${formatImportBytes(totalBytes)} · 目标：${targetLabel()} · 导入后使用当前保险箱密钥加密保存（AES-256-GCM），源文件不会被修改或删除`);
      }
    }
    if (refs.importBtn) {
      setText(refs.importBtn, nav.importing ? nav.importStatusText || '正在导入…' : `导入 ${count} 篇到保险箱`);
      const hasVolume = nav.targetType !== 'chapter' || state.volumes.some((v) => v.id === nav.volumeId);
      refs.importBtn.disabled =
        nav.importing || count === 0 || nav.loading || !hasVolume || state.readOnly === true || !canImportToVault();
    }
    updateListFoot();
  }

  
  function renderLocations() {
    setHTML(refs.side, '');
    let bestPath = null;
    let bestLen = -1;
    for (const item of [...nav.locations.quick, ...nav.locations.drives]) {
      if (isSameOrInsidePath(item.path, nav.current)) {
        const len = normalizeFsKey(item.path).length;
        if (len > bestLen) {
          bestLen = len;
          bestPath = item.path;
        }
      }
    }
    const makeBtn = (item, kind) => {
      const btn = h(
        'button',
        {
          class: `imp-side-btn ${bestPath === item.path ? 'active' : ''}`,
          type: 'button',
          title: item.path,
          dataset: { path: item.path, kind },
        },
        h('span', { class: 'imp-icon', html: icon(kind === 'drive' ? 'sidebar' : 'folder') }),
        h('span', null, item.label)
      );
      btn.addEventListener('click', () => {
        if (!nav.importing) navigateTo(item.path);
      });
      return btn;
    };
    refs.side.append(
      h(
        'div',
        { class: 'imp-side-group' },
        h('div', { class: 'imp-side-title' }, '快速访问'),
        h('div', { class: 'imp-side-items' }, nav.locations.quick.map((item) => makeBtn(item, 'quick')))
      ),
      h(
        'div',
        { class: 'imp-side-group' },
        h('div', { class: 'imp-side-title' }, '此电脑'),
        h('div', { class: 'imp-side-items' }, nav.locations.drives.map((item) => makeBtn(item, 'drive')))
      )
    );
    if (!nav.locations.quick.length && !nav.locations.drives.length) {
      refs.side.appendChild(h('div', { class: 'imp-preview-guide' }, '未读取到快速位置，请直接在地址栏输入完整路径。'));
    }
  }

  
  function renderList() {
    setHTML(refs.list, '');
    refs.truncated.hidden = !nav.truncated;
    if (nav.truncated) {
      setText(refs.truncated, `此文件夹项目较多，仅显示前 ${nav.entries.length} / ${nav.total} 项；请输入更具体的子文件夹路径。`);
    }
    const visible = visibleEntries();
    if (nav.loading) {
      refs.list.appendChild(h('div', { class: 'imp-list-empty' }, '正在读取文件夹…'));
    } else if (nav.listError) {
      refs.list.appendChild(h('div', { class: 'imp-list-empty' }, nav.listError));
    } else if (!nav.current) {
      refs.list.appendChild(h('div', { class: 'imp-list-empty' }, '请选择左侧位置，或在地址栏输入文件夹完整路径后回车。'));
    } else if (!visible.length) {
      refs.list.appendChild(
        h(
          'div',
          { class: 'imp-list-empty' },
          nav.entries.length && nav.onlySupported
            ? '当前文件夹没有可导入的 Markdown / TXT 文档。取消“只显示可导入”可查看全部文件。'
            : '这个文件夹是空的。'
        )
      );
    } else {
      const frag = document.createDocumentFragment();
      for (const entry of visible) {
        const supported = entry.supported === true;
        const check = h('input', {
          type: 'checkbox',
          class: 'imp-check',
          checked: nav.selected.has(entry.path),
          disabled: !supported,
          title: supported ? '选择 / 取消选择' : entry.reason || '暂不支持，当前支持 Markdown / TXT',
        });
        const row = h(
          'div',
          {
            class: `imp-row ${entry.isDirectory ? 'is-dir' : supported ? 'is-supported' : 'is-unsupported'} ${
              nav.selected.has(entry.path) ? 'selected' : ''
            } ${nav.activePath === entry.path ? 'active' : ''}`,
            dataset: { path: entry.path },
            role: 'listitem',
          },
          h('span', { class: 'imp-cell-check' }, entry.isDirectory ? h('span', { class: 'imp-check-placeholder' }) : check),
          h('span', { class: 'imp-cell-icon', html: icon(entry.isDirectory ? 'folder' : 'file') }),
          h(
            'span',
            {
              class: 'imp-cell-name',
              title: entry.isDirectory ? entry.path : supported ? entry.name : entry.reason || entry.name,
            },
            entry.name
          ),
          h('span', { class: 'imp-cell-time' }, entry.isDirectory ? '—' : formatImportTime(entry.mtimeMs)),
          h('span', { class: 'imp-cell-size' }, entry.isDirectory ? '—' : formatImportBytes(entry.size)),
          h('span', { class: 'imp-cell-type' }, entry.isDirectory ? '文件夹' : supported ? importEntryTypeLabel(entry) : '暂不支持')
        );
        frag.appendChild(row);
      }
      refs.list.appendChild(frag);
    }
    updateListFoot();
  }

  function syncRowSelection() {
    for (const row of refs.list.querySelectorAll('.imp-row')) {
      const p = row.dataset.path;
      const selected = nav.selected.has(p);
      row.classList.toggle('selected', selected);
      row.classList.toggle('active', nav.activePath === p);
      const check = row.querySelector('input.imp-check');
      if (check && !check.disabled) check.checked = selected;
    }
  }

  
  function renderPreview() {
    const body = refs.previewBody;
    setHTML(body, '');
    const guide = () => {
      body.appendChild(
        h(
          'div',
          { class: 'imp-preview-guide' },
          h('strong', null, '选择要导入的文档'),
          h('p', null, '点击文件行或勾选复选框查看预览；再次点击已选文件可取消选择。'),
          h('p', null, '支持 Markdown（.md / .markdown）与 TXT（.txt）整文件导入；.docx / .html / .pdf 等其它格式会列出但不可选。'),
          h('p', null, '若同时选择正文与同名批注文件（如 第一章.md + 第一章.批注.md），会自动配对合并为带交错批注的一篇文档。'),
          h('p', null, '不限常见文件大小与批量篇数，仅受内存与磁盘空间限制；只读取并复制内容，不会修改源文件。')
        )
      );
    };
    if (nav.previewLoading) {
      body.appendChild(h('div', { class: 'imp-preview-guide' }, '正在读取预览…'));
      return;
    }
    if (!nav.activePath) {
      guide();
      return;
    }
    if (nav.previewError) {
      body.appendChild(h('div', { class: 'imp-preview-error' }, nav.previewError));
      return;
    }
    const preview = nav.preview;
    if (!preview) {
      guide();
      return;
    }
    if (preview.folder) {
      body.appendChild(
        h(
          'div',
          { class: 'imp-preview-name' },
          h('strong', { title: preview.name }, preview.name),
          h('span', { class: 'imp-badge muted' }, '文件夹')
        )
      );
      body.appendChild(h('div', { class: 'imp-preview-guide' }, '按 Enter 或点击进入这个文件夹。'));
      return;
    }
    if (preview.unsupported || preview.failed) {
      body.appendChild(
        h(
          'div',
          { class: 'imp-preview-name' },
          h('strong', { title: preview.name || '' }, preview.name || '文件'),
          h('span', { class: 'imp-badge muted' }, '不可导入')
        )
      );
      body.appendChild(h('div', { class: 'imp-preview-error' }, preview.reason || preview.error || '暂不支持，当前支持 Markdown / TXT'));
      if (preview.size !== undefined || preview.mtimeMs) {
        body.appendChild(
          h(
            'div',
            { class: 'imp-preview-meta', style: 'margin-top:7px;margin-bottom:0' },
            h('span', null, '大小'),
            h('span', null, formatImportBytes(preview.size)),
            h('span', null, '修改时间'),
            h('span', null, formatImportTime(preview.mtimeMs))
          )
        );
      }
      return;
    }
    body.appendChild(
      h(
        'div',
        { class: 'imp-preview-name' },
        h('strong', { title: preview.name }, preview.name),
        h(
          'span',
          { class: `imp-badge ${preview.annotationFile ? 'anno-source' : preview.willAddH1 ? '' : 'muted'}` },
          preview.annotationFile
            ? preview.annotationDamaged
              ? '批注文件 · 损坏或为空'
              : `批注文件 · 自动合并（${preview.annotationCount || 0} 条）`
            : preview.willAddH1
              ? '将自动补一级标题'
              : '不补一级标题'
        )
      )
    );
    if (preview.annotationFile) {
      body.appendChild(
        h(
          'div',
          { class: preview.annotationDamaged ? 'imp-preview-error imp-anno-pair-hint' : 'imp-preview-hint imp-anno-pair-hint' },
          preview.annotationDamaged
            ? `批注文件为空或损坏，无法解析合并：${preview.annotationError || '请检查文件是否完整。'}`
            : `检测到批注文件：导入时会与同名正文（或 .正文）自动配对，把 ${preview.annotationCount || 0} 条批注合并回正文，不会单独成文档。请同时勾选对应正文文件。`
        )
      );
    }
    body.appendChild(
      h(
        'div',
        { class: 'imp-preview-meta' },
        h('span', null, '识别编码'),
        h('span', { class: 'imp-preview-encoding' }, preview.encoding || 'UTF-8'),
        h('span', null, '字符 / 行数'),
        h('span', null, `${formatCount(preview.chars)} 字符 / ${formatCount(preview.lines)} 行`),
        h('span', null, '大小'),
        h('span', null, formatImportBytes(preview.size)),
        h('span', null, '修改时间'),
        h('span', null, formatImportTime(preview.mtimeMs)),
        h('span', null, '目标标题'),
        h('span', { class: 'imp-target-title' }, preview.title || '—'),
        h('span', null, '保存文件名'),
        h('span', null, `${preview.targetFileName || preview.name}${preview.normalizedFromMarkdown ? '（.markdown 统一为 .md）' : ''}`)
      )
    );
    body.appendChild(
      h(
        'div',
        { class: 'imp-preview-snippet-label' },
        h('span', null, '正文预览（前 1200 字）'),
        h('span', null, preview.snippetTruncated ? '已截断' : '')
      )
    );
    const pre = h('pre', { class: 'imp-preview-text' });
    setText(pre, preview.snippet && preview.snippet.length ? preview.snippet : '（空文件）');
    body.appendChild(pre);
    if (preview.willAddH1) {
      const hasFrontmatter = typeof preview.snippet === 'string' && preview.snippet.startsWith('---\n');
      body.appendChild(
        h('div', { class: 'imp-preview-hint' }, `导入时会在${hasFrontmatter ? ' YAML frontmatter 之后' : '开头'}写入“# ${preview.title}”作为一级标题；可在右侧取消勾选。`)
      );
    }
  }

  function showUnsupportedPreview(entry) {
    nav.previewSeq += 1;
    nav.previewLoading = false;
    nav.previewError = '';
    nav.preview = {
      unsupported: true,
      name: entry.name,
      size: entry.size,
      mtimeMs: entry.mtimeMs,
      reason: entry.reason || '暂不支持，当前支持 Markdown / TXT',
    };
    renderPreview();
  }

  async function loadPreview(filePath) {
    const seq = ++nav.previewSeq;
    const entry = nav.entryByPath.get(filePath);
    nav.activePath = filePath;
    nav.preview = null;
    nav.previewError = '';
    nav.previewLoading = true;
    renderPreview();
    const res = await bridge.previewImportFile({ path: filePath, addH1: nav.addH1 });
    if (isClosed() || seq !== nav.previewSeq) return;
    nav.previewLoading = false;
    
    
    if (!res) {
      nav.preview = null;
      nav.previewError = '无法读取预览';
      renderPreview();
      return;
    }
    if (res.ok === false) {
      nav.preview = {
        failed: true,
        name: res.name || entry?.name || '',
        error: res.error || '无法导入这个文件',
        size: res.size,
        mtimeMs: res.mtimeMs,
      };
      renderPreview();
      return;
    }
    if (res.error) {
      nav.preview = null;
      nav.previewError = res.message || '无法读取预览';
      renderPreview();
      return;
    }
    nav.preview = res;
    renderPreview();
  }

  
  function renderVolumeOptions() {
    const volumes = [...state.volumes].sort(
      (a, b) => (a.order || 0) - (b.order || 0) || String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN', { numeric: true })
    );
    if (!state.volumes.some((v) => v.id === nav.volumeId)) nav.volumeId = volumes[0]?.id || null;
    setHTML(refs.volumeSelect, '');
    if (!volumes.length) refs.volumeSelect.appendChild(h('option', { value: '' }, '还没有分卷，请先新建'));
    for (const vol of volumes) {
      refs.volumeSelect.appendChild(h('option', { value: vol.id }, vol.title || '未命名分卷'));
    }
    refs.volumeSelect.value = nav.volumeId || '';
  }

  function renderVolumeInline() {
    const open = nav.targetType === 'chapter' && nav.showNewVolume;
    refs.newVolumeBox.hidden = !open;
    setText(refs.newVolumeToggle, nav.showNewVolume ? '取消新建分卷' : '＋ 新建分卷…');
    refs.newVolumeToggle.disabled = nav.importing || nav.creatingVolume || nav.targetType !== 'chapter';
    refs.newVolumeInput.disabled = nav.importing || nav.creatingVolume;
    refs.newVolumeCreate.disabled = nav.importing || nav.creatingVolume;
    setText(refs.newVolumeCreate, nav.creatingVolume ? '创建中…' : '创建并选中');
    setText(refs.volumeError, nav.volumeError || '');
    refs.volumeError.hidden = !nav.volumeError;
  }

  function updateSettingsUI() {
    const importing = nav.importing;
    refs.radioChapter.checked = nav.targetType === 'chapter';
    refs.radioResearch.checked = nav.targetType === 'research';
    refs.radioChapterCard.classList.toggle('selected', nav.targetType === 'chapter');
    refs.radioResearchCard.classList.toggle('selected', nav.targetType === 'research');
    refs.radioChapter.disabled = importing;
    refs.radioResearch.disabled = importing;
    refs.volumeField.hidden = nav.targetType !== 'chapter';
    refs.researchTarget.hidden = nav.targetType !== 'research';
    if (nav.targetType === 'chapter') renderVolumeOptions();
    refs.volumeSelect.disabled = importing || nav.creatingVolume;
    refs.addH1.checked = nav.addH1;
    refs.addH1.disabled = importing;
    renderVolumeInline();
  }

  function setTargetType(type) {
    if (nav.importing) return;
    nav.targetType = type === 'research' ? 'research' : 'chapter';
    clearImportError();
    updateSettingsUI();
    updateSummary();
  }

  function setImporting(value) {
    nav.importing = value;
    api.closable = !value;
    api.modal.classList.toggle('importing', value);
    const controls = [
      refs.address,
      refs.filterToggle,
      refs.addH1,
      refs.radioChapter,
      refs.radioResearch,
      refs.volumeSelect,
      refs.newVolumeToggle,
      refs.newVolumeInput,
      refs.newVolumeCreate,
      refs.selectAllBtn,
      refs.cancelBtn,
      refs.closeBtn,
    ];
    for (const control of controls) if (control) control.disabled = value;
    if (value) {
      refs.backBtn.disabled = true;
      refs.forwardBtn.disabled = true;
      refs.upBtn.disabled = true;
      refs.refreshBtn.disabled = true;
      refs.importBtn.disabled = true;
      setText(refs.importBtn, nav.importStatusText || '正在导入…');
      if (refs.summary) setText(refs.summary, nav.importStatusText || '正在导入…');
    } else {
      updateNavButtons();
      updateSettingsUI();
      updateSummary();
    }
  }

  
  async function createInlineVolume() {
    if (nav.importing || nav.creatingVolume) return;
    const name = refs.newVolumeInput.value.trim();
    if (!name) {
      nav.volumeError = '请填写分卷名称';
      renderVolumeInline();
      refs.newVolumeInput.focus();
      return;
    }
    nav.creatingVolume = true;
    nav.volumeError = '';
    renderVolumeInline();
    updateSummary();
    let result;
    try {
      result = await bridge.createVolume({ name, createResearch: false });
    } catch (err) {
      result = { error: 'error', message: err?.message || String(err) };
    }
    if (isClosed()) return;
    nav.creatingVolume = false;
    if (!result || result.error) {
      nav.volumeError = result?.message || '创建分卷失败';
      renderVolumeInline();
      updateSummary();
      return;
    }
    const newVolume = result.volume || null;
    const newVolumeId = newVolume?.id || null;
    let data = null;
    try {
      data = await refreshWorkspaceState();
    } catch (_) {
      data = null;
    }
    if (isClosed()) return;
    if ((!data || data.error) && newVolume && !state.volumes.some((v) => v.id === newVolume.id)) {
      state.volumes = [...state.volumes, newVolume];
      renderTree();
    }
    renderVolumeOptions();
    if (newVolumeId && state.volumes.some((v) => v.id === newVolumeId)) {
      nav.volumeId = newVolumeId;
      refs.volumeSelect.value = newVolumeId;
    }
    nav.showNewVolume = false;
    nav.volumeError = '';
    refs.newVolumeInput.value = '';
    updateSettingsUI();
    updateSummary();
    clearImportError();
  }

  
  async function navigateTo(targetPath, options = {}) {
    const { push = true, index = null, preserveSelection = false } = options;
    if (nav.importing) return false;
    const requested = String(targetPath ?? '').trim();
    if (!requested) {
      setPathError('请输入文件夹路径');
      return false;
    }
    clearPathError();
    const seq = ++nav.listSeq;
    nav.loading = true;
    nav.listError = '';
    renderList();
    updateNavButtons();
    updateSummary();
    let res;
    try {
      res = await bridge.listImportDir(requested);
    } catch (err) {
      res = { error: 'error', message: err?.message || String(err) };
    }
    if (isClosed() || seq !== nav.listSeq) return false;
    nav.loading = false;
    if (!res || res.error) {
      const message = res?.message || '无法打开文件夹';
      setPathError(`无法打开文件夹：${message}`);
      refs.address.value = requested;
      renderList();
      updateNavButtons();
      updateSummary();
      return false;
    }
    const previousSelected = preserveSelection ? new Map(nav.selected) : null;
    const previousActive = preserveSelection ? nav.activePath : null;
    nav.current = res.path;
    nav.parent = res.parent || null;
    nav.entries = Array.isArray(res.entries) ? res.entries : [];
    nav.entryByPath = new Map(nav.entries.map((entry) => [entry.path, entry]));
    nav.truncated = res.truncated === true;
    nav.total = Number(res.total) || nav.entries.length;
    nav.listError = '';
    lastImportDir = res.path;
    if (push) {
      nav.history = nav.history.slice(0, nav.index + 1);
      if (nav.history[nav.index] !== res.path) {
        nav.history.push(res.path);
        nav.index = nav.history.length - 1;
      }
    } else if (typeof index === 'number') {
      nav.index = Math.max(0, Math.min(index, nav.history.length - 1));
    } else if (nav.index < 0) {
      nav.history = [res.path];
      nav.index = 0;
    } else if (nav.history[nav.index] !== res.path) {
      nav.history = nav.history.slice(0, nav.index + 1);
      nav.history.push(res.path);
      nav.index = nav.history.length - 1;
    }
    nav.selected = new Map();
    if (previousSelected) {
      for (const [p, oldEntry] of previousSelected) {
        const fresh = nav.entryByPath.get(p);
        if (fresh && fresh.supported) nav.selected.set(p, fresh);
      }
    }
    nav.activePath = previousActive && nav.entryByPath.has(previousActive) ? previousActive : null;
    nav.preview = null;
    nav.previewError = '';
    nav.previewLoading = false;
    nav.previewSeq += 1;
    refs.address.value = res.path;
    refs.listScroll.scrollTop = 0;
    renderLocations();
    renderList();
    renderPreview();
    updateNavButtons();
    updateSettingsUI();
    updateSummary();
    if (nav.activePath) {
      const entry = nav.entryByPath.get(nav.activePath);
      if (entry?.supported) loadPreview(nav.activePath);
      else if (entry) {
        if (entry.isDirectory) {
          nav.preview = { folder: true, name: entry.name };
          renderPreview();
        } else showUnsupportedPreview(entry);
      }
    }
    return true;
  }

  function goBack() {
    if (nav.importing || nav.loading || nav.index <= 0) return;
    const targetIndex = nav.index - 1;
    navigateTo(nav.history[targetIndex], { push: false, index: targetIndex });
  }

  function goForward() {
    if (nav.importing || nav.loading || nav.index >= nav.history.length - 1) return;
    const targetIndex = nav.index + 1;
    navigateTo(nav.history[targetIndex], { push: false, index: targetIndex });
  }

  function goUp() {
    if (nav.importing || nav.loading || !nav.parent) return;
    navigateTo(nav.parent, { push: true });
  }

  function refreshCurrent() {
    if (nav.importing || nav.loading || !nav.current) return;
    navigateTo(nav.current, { push: false, preserveSelection: true });
  }

  
  function toggleFileSelection(entry) {
    if (nav.importing || !entry || !entry.supported) return;
    if (nav.selected.has(entry.path)) nav.selected.delete(entry.path);
    else nav.selected.set(entry.path, entry);
    nav.activePath = entry.path;
    clearImportError();
    syncRowSelection();
    updateSummary();
    loadPreview(entry.path);
  }

  function toggleSelectAll() {
    if (nav.importing || nav.loading) return;
    const supported = nav.entries.filter((entry) => entry.supported === true);
    if (!supported.length) return;
    const allSelected = supported.every((entry) => nav.selected.has(entry.path));
    if (allSelected) {
      for (const entry of supported) nav.selected.delete(entry.path);
    } else {
      for (const entry of supported) nav.selected.set(entry.path, entry);
      if (!nav.activePath || !nav.entryByPath.has(nav.activePath)) nav.activePath = supported[0].path;
    }
    clearImportError();
    syncRowSelection();
    updateSummary();
    if (nav.activePath) {
      const entry = nav.entryByPath.get(nav.activePath);
      if (entry?.supported) loadPreview(nav.activePath);
      else if (entry) showUnsupportedPreview(entry);
    }
  }

  function moveActiveEntry(delta) {
    if (nav.importing) return;
    const visible = visibleEntries();
    if (!visible.length) return;
    let index = nav.activePath ? visible.findIndex((entry) => entry.path === nav.activePath) : -1;
    if (index < 0) index = delta > 0 ? 0 : visible.length - 1;
    else index = Math.min(visible.length - 1, Math.max(0, index + delta));
    const entry = visible[index];
    nav.activePath = entry.path;
    syncRowSelection();
    const row = Array.from(refs.list.querySelectorAll('.imp-row')).find((node) => node.dataset.path === entry.path);
    if (row) row.scrollIntoView({ block: 'nearest' });
    if (entry.isDirectory) {
      nav.previewSeq += 1;
      nav.previewLoading = false;
      nav.previewError = '';
      nav.preview = { folder: true, name: entry.name };
      renderPreview();
    } else if (entry.supported) {
      loadPreview(entry.path);
    } else {
      showUnsupportedPreview(entry);
    }
  }

  
  async function handleImportClick() {
    if (nav.importing) return;
    if (!canImportToVault()) {
      nav.importError = {
        message: state.readOnly ? '只读备份不能导入文档' : '保险箱已锁定或不可写，无法导入',
        details: [],
      };
      renderImportErrors();
      return;
    }
    if (!nav.selected.size) return;
    if (nav.targetType === 'chapter' && !state.volumes.some((v) => v.id === nav.volumeId)) {
      nav.importError = { message: '请选择目标分卷（或先新建分卷）', details: [] };
      renderImportErrors();
      return;
    }
    const paths = Array.from(nav.selected.keys());
    const jobId = `imp-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const payload = {
      paths,
      targetType: nav.targetType,
      volumeId: nav.targetType === 'chapter' ? nav.volumeId : null,
      addH1: nav.addH1,
      jobId,
    };
    nav.importError = null;
    nav.importStatusText = nav.targetType === 'chapter' ? '正在校验并加密保存…' : '正在校验并保存资料文档…';
    nav.jobId = jobId;
    renderImportErrors();
    setImporting(true);
    let res;
    try {
      res = await bridge.importDocuments(payload);
    } catch (err) {
      res = { error: 'error', message: err?.message || String(err) };
    }
    nav.jobId = null;
    if (isClosed()) return;
    setImporting(false);
    if (!res || res.error) {
      nav.importError = {
        message: res?.message || '导入失败',
        details: Array.isArray(res?.details) ? res.details : [],
      };
      renderImportErrors();
      updateSummary();
      setTimeout(() => {
        try {
          refs.importErrors.scrollIntoView({ block: 'nearest' });
        } catch (_) {
          
        }
      }, 0);
      return;
    }
    const created = Array.isArray(res.created) ? res.created : [];
    const stateData = res.state || null;
    const firstId = created[0]?.docId || null;
    const targetType = nav.targetType;
    let renamed = 0;
    for (const item of created) {
      const sourceName = String(item.sourceName || '');
      const rawExt = (sourceName.match(/\.[^.]+$/) || [''])[0].toLowerCase();
      const stem = sourceName.replace(/\.[^.]+$/, '');
      const expected = `${stem}${rawExt === '.markdown' ? '.md' : rawExt}`.toLowerCase();
      const finalName = String(item.path || '').split('/').pop();
      if (stem && finalName && finalName.toLowerCase() !== expected) renamed += 1;
    }
    api.close();
    if (stateData) syncWorkspaceData(stateData);
    else await refreshWorkspaceState();
    if (firstId && state.docs[firstId]) await openDoc(firstId);
    const annotationsMerged = created.reduce((sum, item) => sum + (Number(item.annotationsMerged) || 0), 0);
    let message = tr(`已导入 ${created.length} 篇到保险箱（已加密）`);
    if (annotationsMerged > 0) message += tr(`，已自动合并 ${annotationsMerged} 条批注`);
    if (renamed > 0) message += tr(`，${renamed} 篇同名已自动改名`);
    toast(message, { type: 'success', duration: 5200 });
    if (targetType === 'research') {
      renderResearchTabs();
      renderLibrary();
    }
  }

  
  refs.backBtn.addEventListener('click', goBack);
  refs.forwardBtn.addEventListener('click', goForward);
  refs.upBtn.addEventListener('click', goUp);
  refs.refreshBtn.addEventListener('click', refreshCurrent);
  refs.address.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') event.stopPropagation();
  });
  refs.filterToggle.addEventListener('change', () => {
    if (nav.importing) return;
    nav.onlySupported = refs.filterToggle.checked;
    renderList();
  });
  refs.list.addEventListener('click', (event) => {
    if (nav.importing) return;
    const row = event.target.closest('.imp-row');
    if (!row) return;
    const entry = nav.entryByPath.get(row.dataset.path);
    if (!entry) return;
    if (event.target.closest('.imp-check')) return;
    refs.listScroll.focus({ preventScroll: true });
    if (entry.isDirectory) {
      navigateTo(entry.path);
      clearImportError();
    } else if (entry.supported) {
      toggleFileSelection(entry);
    } else {
      nav.activePath = entry.path;
      clearImportError();
      syncRowSelection();
      showUnsupportedPreview(entry);
    }
  });
  refs.list.addEventListener('change', (event) => {
    const check = event.target.closest('.imp-check');
    if (!check || check.disabled || nav.importing) return;
    const row = check.closest('.imp-row');
    const entry = row ? nav.entryByPath.get(row.dataset.path) : null;
    if (!entry || !entry.supported) return;
    if (check.checked) nav.selected.set(entry.path, entry);
    else nav.selected.delete(entry.path);
    nav.activePath = entry.path;
    clearImportError();
    syncRowSelection();
    updateSummary();
    loadPreview(entry.path);
  });
  refs.listScroll.addEventListener('keydown', (event) => {
    if (nav.importing) return;
    const key = event.key;
    if (!['ArrowDown', 'ArrowUp', 'Enter', 'Backspace', 'Home', 'End'].includes(key)) return;
    if (key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      goUp();
      return;
    }
    if (key === 'Enter') {
      if (event.target.closest && event.target.closest('.imp-check')) return;
      event.preventDefault();
      event.stopPropagation();
      const entry = nav.activePath ? nav.entryByPath.get(nav.activePath) : null;
      if (!entry) return;
      if (entry.isDirectory) navigateTo(entry.path);
      else if (entry.supported) toggleFileSelection(entry);
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      if (key === 'Home') moveActiveEntry(-100000);
      else if (key === 'End') moveActiveEntry(100000);
      else moveActiveEntry(key === 'ArrowDown' ? 1 : -1);
    }
  });
  refs.selectAllBtn.addEventListener('click', toggleSelectAll);
  refs.radioChapter.addEventListener('change', () => {
    if (refs.radioChapter.checked) setTargetType('chapter');
  });
  refs.radioResearch.addEventListener('change', () => {
    if (refs.radioResearch.checked) setTargetType('research');
  });
  refs.volumeSelect.addEventListener('change', () => {
    if (nav.importing) return;
    nav.volumeId = refs.volumeSelect.value || null;
    clearImportError();
    updateSummary();
  });
  refs.newVolumeToggle.addEventListener('click', () => {
    if (nav.importing || nav.creatingVolume) return;
    nav.showNewVolume = !nav.showNewVolume;
    nav.volumeError = '';
    if (!nav.showNewVolume) refs.newVolumeInput.value = '';
    renderVolumeInline();
    if (nav.showNewVolume) setTimeout(() => refs.newVolumeInput.focus(), 20);
  });
  refs.newVolumeCreate.addEventListener('click', createInlineVolume);
  refs.newVolumeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      createInlineVolume();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
    }
  });
  refs.addH1.addEventListener('change', () => {
    if (nav.importing) return;
    nav.addH1 = refs.addH1.checked;
    clearImportError();
    updateSummary();
    if (nav.activePath) {
      const entry = nav.entryByPath.get(nav.activePath);
      if (entry?.supported) loadPreview(nav.activePath);
    }
  });

  let offProgress = null;
  if (typeof bridge.onImportProgress === 'function') {
    offProgress = bridge.onImportProgress((info) => {
      if (nav.closed || !info || !nav.importing || !nav.jobId || info.jobId !== nav.jobId) return;
      const total = Number(info.total) || nav.selected.size || 1;
      const done = Math.max(0, Number(info.done) || 0);
      if (info.phase === 'writing') {
        nav.importStatusText = `正在加密保存 ${Math.min(total, done + 1)}/${total}…`;
      } else if (info.phase === 'saving') {
        nav.importStatusText = `正在保存清单 ${total}/${total}…`;
      } else {
        nav.importStatusText = '正在导入…';
      }
      if (refs.importBtn) setText(refs.importBtn, nav.importStatusText);
      if (refs.summary) setText(refs.summary, nav.importStatusText);
    });
  }

  
  let api = null;
  const dispose = () => {
    if (!api || nav.closed) return;
    nav.importing = false;
    api.closable = true;
    api.close();
  };

  api = openModal({
    title: '导入文档到保险箱',
    subtitle: '从本机选择 Markdown / TXT 文档；导入后使用当前保险箱密钥加密保存，源文件不会被修改或删除。',
    width: 'importer',
    body: shell,
    actions: [
      {
        label: '取消',
        onClick: () => {
          if (nav.importing) return;
          api.close();
        },
      },
      {
        label: '导入 0 篇到保险箱',
        primary: true,
        disabled: true,
        onClick: handleImportClick,
      },
    ],
    onClose: () => {
      nav.closed = true;
      nav.previewSeq += 1;
      nav.listSeq += 1;
      if (offProgress) {
        try {
          offProgress();
        } catch (_) {
          
        }
      }
      if (activeImportDialog && activeImportDialog.nav === nav) activeImportDialog = null;
    },
  });
  refs.cancelBtn = api.footer.children[0];
  refs.importBtn = api.footer.children[1];
  refs.closeBtn = api.modal.querySelector('.modal-close');
  activeImportDialog = { nav, api, busy: () => nav.importing, dispose };

  
  api.backdrop.addEventListener(
    'mousedown',
    (event) => {
      if (!nav.importing) return;
      if (event.target === api.backdrop || (event.target.closest && event.target.closest('.modal-close'))) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );
  api.backdrop.addEventListener(
    'click',
    (event) => {
      if (!nav.importing) return;
      if (event.target.closest && event.target.closest('.modal-close')) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );

  
  renderLocations();
  renderList();
  renderPreview();
  updateSettingsUI();
  renderImportErrors();
  updateNavButtons();
  updateSummary();

  (async () => {
    let locations = null;
    try {
      locations = await bridge.importLocations();
    } catch (err) {
      locations = { error: 'error', message: err?.message || String(err) };
    }
    if (isClosed()) return;
    if (locations && locations.error) {
      setPathError(`无法读取本机位置：${locations.message || '未知错误'}`);
      nav.locations = { quick: [], drives: [] };
    } else {
      nav.locations = {
        quick: Array.isArray(locations?.quick) ? locations.quick : [],
        drives: Array.isArray(locations?.drives) ? locations.drives : [],
      };
    }
    renderLocations();
    const candidates = [];
    if (lastImportDir) candidates.push(lastImportDir);
    for (const item of nav.locations.quick) candidates.push(item.path);
    for (const item of nav.locations.drives) candidates.push(item.path);
    let opened = false;
    for (const candidate of candidates) {
      if (!candidate) continue;
      opened = await navigateTo(candidate, { push: true });
      if (opened || isClosed()) break;
    }
    if (!opened && !isClosed()) {
      nav.loading = false;
      nav.listError = '无法打开默认位置，请在地址栏输入完整文件夹路径后回车。';
      setPathError('无法自动打开默认位置，请在地址栏输入完整文件夹路径后回车。');
      renderList();
      updateNavButtons();
      updateSummary();
    }
  })();
}



function readerDocs() {
  return orderedChaptersForUI();
}

function readerPreferences() {
  try {
    return JSON.parse(localStorage.getItem('ink-reader') || 'null') || {};
  } catch (_) {
    return {};
  }
}

function saveReaderPreferences() {
  try {
    localStorage.setItem(
      'ink-reader',
      JSON.stringify({ theme: state.reader.theme, size: state.reader.size })
    );
  } catch (_) {
    
  }
}

function syncReaderChrome() {
  const reader = $('#reader');
  if (!reader) return;
  reader.classList.toggle('reader-light', state.reader.theme === 'light');
  reader.classList.toggle('reader-toc-closed', state.reader.tocOpen !== true);
  const tocBtn = $('#reader-toc-toggle');
  if (tocBtn) {
    tocBtn.classList.toggle('active', state.reader.tocOpen === true);
    tocBtn.setAttribute('aria-expanded', state.reader.tocOpen === true ? 'true' : 'false');
  }
  reader.style.setProperty('--reader-size', `${state.reader.size}px`);
  const sizeOut = $('#reader-size-out');
  if (sizeOut) setText(sizeOut, String(state.reader.size));
  const light = $('#reader-light');
  const dark = $('#reader-dark');
  if (light) light.classList.toggle('active', state.reader.theme === 'light');
  if (dark) dark.classList.toggle('active', state.reader.theme !== 'light');
  const doc = state.reader.docId ? state.docs[state.reader.docId] : null;
  const title = $('#reader-current-title');
  if (title) setText(title, doc ? doc.title : '');
  const book = $('#reader-book-name');
  if (book) setText(book, state.workspace?.name || '');
}

function setReaderTheme(theme) {
  state.reader.theme = theme === 'light' ? 'light' : 'dark';
  saveReaderPreferences();
  syncReaderChrome();
}

function setReaderSize(size) {
  state.reader.size = Math.max(13, Math.min(30, Math.round(Number(size) || 17)));
  saveReaderPreferences();
  syncReaderChrome();
}

async function openReader(docId = state.activeId) {
  const docs = readerDocs();
  if (!docs.length) {
    toast('先打开一个有文档的工作区', { type: 'info' });
    return;
  }
  if (!state.reader.open) {
    const prefs = readerPreferences();
    state.reader.theme = prefs.theme === 'light' || prefs.theme === 'dark'
      ? prefs.theme
      : state.settings?.theme === 'paper' ? 'light' : 'dark';
    const size = Number(prefs.size);
    state.reader.size = Number.isFinite(size) && size >= 13 && size <= 30
      ? Math.round(size)
      : Math.round(Number(state.settings?.typography?.fontSize) || 17);
    state.reader.query = '';
    const search = $('#reader-search');
    if (search) search.value = '';
  }
  state.reader.open = true;
  state.reader.docId = docs.some((doc) => doc.id === docId) ? docId : docs[0].id;
  const el = $('#reader');
  if (el) el.hidden = false;
  await renderReader();
  $('#reader-content')?.focus({ preventScroll: true });
}

function closeReader() {
  state.reader.open = false;
  const el = $('#reader');
  if (el) el.hidden = true;
  const content = $('#reader-content');
  if (content) content.innerHTML = '';
  state.reader.docId = null;
  state.reader.headings = [];
  hideReaderSelectionBar();
}

async function renderReader() {
  if (!state.reader.open) return;
  syncReaderChrome();
  await renderReaderContent();
  renderReaderToc();
}

async function readerRawContent(docId) {
  const tab = state.tabs.find((item) => item.docId === docId);
  if (tab) return { content: tab.content || '', path: tab.meta?.path || '' };
  const data = await bridge.readDoc(docId);
  if (data.error) throw new Error(data.message || '读取失败');
  return { content: data.content || '', path: data.doc?.path || '' };
}


function autoTxtHeadings(text) {
  return String(text)
    .split('\n')
    .map((line) => {
      const value = line.trim();
      if (!value) return line;
      if (/^第[0-9零一二三四五六七八九十百千两]+[章节回卷篇部]/.test(value)) return `## ${value}`;
      if (/^(序章|前言|楔子|后记|尾声|番外)/.test(value)) return `## ${value}`;
      if (/^(chapter|CHAPTER)\s+[0-9IVXLC]+/.test(value)) return `## ${value}`;
      return line;
    })
    .join('\n');
}

async function renderReaderContent() {
  const docId = state.reader.docId;
  const contentEl = $('#reader-content');
  if (!contentEl || !docId) return;
  const token = ++state.reader.token;
  contentEl.innerHTML = '<div class="reader-loading">加载中…</div>';
  let raw = '';
  let docPath = '';
  try {
    const data = await readerRawContent(docId);
    raw = data.content;
    docPath = data.path;
  } catch (err) {
    if (token !== state.reader.token) return;
    contentEl.innerHTML = `<div class="reader-empty">${escapeHtml(err.message || String(err))}</div>`;
    return;
  }
  if (token !== state.reader.token) return;
  const clean = annotationApi ? annotationApi.stripAnnotations(raw) : raw;
  const prepared = /\.txt$/i.test(docPath) ? autoTxtHeadings(clean) : clean;
  let rendered;
  try {
    rendered = await bridge.renderMarkdown(prepared);
  } catch (_) {
    rendered = null;
  }
  if (token !== state.reader.token) return;
  const html = rendered && typeof rendered.html === 'string'
    ? rendered.html
    : `<pre>${escapeHtml(prepared)}</pre>`;
  contentEl.innerHTML = html;
  resolveAnnotationPreviewImages(contentEl, prepared, docPath);
  const headings = [];
  contentEl.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((node, index) => {
    const id = `reader-heading-${index}`;
    node.id = id;
    headings.push({ id, text: node.textContent.trim(), level: Number(node.tagName.slice(1)) });
  });
  state.reader.headings = headings;
  applyReadingRules(contentEl);
  appendReaderChapterNav(contentEl);
}

function appendReaderChapterNav(root) {
  const docs = readerDocs();
  const index = docs.findIndex((doc) => doc.id === state.reader.docId);
  if (index < 0) return;
  const prev = docs[index - 1];
  const next = docs[index + 1];
  const prevBtn = h('button', { type: 'button', disabled: !prev }, prev ? `← ${prev.title}` : '');
  const nextBtn = h('button', { type: 'button', disabled: !next }, next ? `${next.title} →` : '');
  if (prev) prevBtn.addEventListener('click', () => openReader(prev.id));
  if (next) nextBtn.addEventListener('click', () => openReader(next.id));
  root.appendChild(h('div', { class: 'reader-chapter-nav' }, prevBtn, nextBtn));
}

function renderReaderToc() {
  const list = $('#reader-toc-list');
  if (!list) return;
  setHTML(list, '');
  const query = String(state.reader.query || '').trim().toLowerCase();
  const docs = readerDocs();
  docs.forEach((doc, index) => {
    const headings = doc.id === state.reader.docId ? state.reader.headings : [];
    const docMatch = !query || String(doc.title || '').toLowerCase().includes(query);
    const matchedHeadings = headings.filter(
      (heading) => !query || String(heading.text || '').toLowerCase().includes(query)
    );
    if (!docMatch && !matchedHeadings.length) return;
    const item = h(
      'button',
      { class: `reader-toc-item ${doc.id === state.reader.docId ? 'active' : ''}`, type: 'button' },
      h('span', { class: 'reader-toc-num' }, String(index + 1).padStart(3, '0')),
      h('span', null, doc.title)
    );
    const closeTocIfNarrow = () => {
      if (window.matchMedia('(max-width: 900px)').matches) setReaderTocOpen(false);
    };
    item.addEventListener('click', () => {
      openReader(doc.id);
      closeTocIfNarrow();
    });
    list.appendChild(item);
    if (doc.id !== state.reader.docId) return;
    for (const heading of matchedHeadings) {
      const sub = h(
        'button',
        { class: `reader-toc-sub level-${heading.level}`, type: 'button' },
        heading.text
      );
      sub.addEventListener('click', () => {
        scrollReaderTo(heading.id);
        closeTocIfNarrow();
      });
      list.appendChild(sub);
    }
  });
  if (!list.childNodes.length) {
    list.appendChild(h('div', { class: 'reader-empty' }, '没有匹配的章节'));
  }
}

function scrollReaderTo(id) {
  const node = document.getElementById(id);
  const content = $('#reader-content');
  if (!node || !content) return;
  const top =
    node.getBoundingClientRect().top -
    content.getBoundingClientRect().top +
    content.scrollTop -
    16;
  content.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}

function setReaderTocOpen(open) {
  state.reader.tocOpen = open === true;
  syncReaderChrome();
}

async function gotoReaderRelative(delta) {
  const docs = readerDocs();
  const index = docs.findIndex((doc) => doc.id === state.reader.docId);
  const next = docs[index + delta];
  if (next) await openReader(next.id);
  else toast(delta < 0 ? '已经是第一章' : '已经是最后一章', { type: 'info', duration: 1800 });
}

function readerEscapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readerRuleStyle(rule) {
  const parts = [];
  if (rule.color) parts.push(`color:${rule.color}`);
  if (rule.background) parts.push(`background:${rule.background}`);
  if (rule.fontFamily) parts.push(`font-family:${rule.fontFamily}`);
  const size = Number(rule.fontSize);
  if (Number.isFinite(size) && size !== 100) parts.push(`font-size:${size}%`);
  if (rule.fontWeight) parts.push(`font-weight:${rule.fontWeight}`);
  if (rule.fontStyle === 'italic') parts.push('font-style:italic');
  if (rule.underline) parts.push('text-decoration:underline');
  const spacing = Number(rule.letterSpacing);
  if (Number.isFinite(spacing) && spacing) parts.push(`letter-spacing:${spacing}px`);
  return parts.join(';');
}

function readerRuleRanges(text, rule) {
  const ranges = [];
  if (rule.mode === 'regex' && rule.pattern) {
    let re;
    try {
      re = new RegExp(rule.pattern, 'g');
    } catch (_) {
      return ranges;
    }
    let match;
    let guard = 0;
    while ((match = re.exec(text)) && guard < 500) {
      guard += 1;
      if (!match[0]) {
        re.lastIndex += 1;
        continue;
      }
      const group = Math.min(9, Math.max(0, Number(rule.group) || 0));
      const value = match[group];
      if (!value) continue;
      const offset = match[0].indexOf(value);
      if (offset < 0) continue;
      ranges.push({ from: match.index + offset, to: match.index + offset + value.length });
    }
    return ranges;
  }
  if (!rule.open || !rule.close) return ranges;
  const re = new RegExp(
    `${readerEscapeRegExp(rule.open)}([\\s\\S]*?)${readerEscapeRegExp(rule.close)}`,
    'g'
  );
  let match;
  while ((match = re.exec(text))) {
    if (match[1]) {
      ranges.push({
        from: match.index + rule.open.length,
        to: match.index + rule.open.length + match[1].length,
      });
    }
  }
  return ranges;
}

function styleReaderTextNode(node, rules) {
  const text = node.nodeValue;
  if (!text || !text.trim()) return;
  const candidates = [];
  rules.forEach((rule, ruleIndex) => {
    const style = readerRuleStyle(rule);
    if (!style) return;
    for (const range of readerRuleRanges(text, rule)) {
      candidates.push({ ...range, style, ruleIndex });
    }
  });
  if (!candidates.length) return;
  candidates.sort((a, b) => a.from - b.from || b.to - a.to || a.ruleIndex - b.ruleIndex);
  const accepted = [];
  let lastTo = -1;
  for (const item of candidates) {
    if (item.from < lastTo || item.from >= item.to) continue;
    accepted.push(item);
    lastTo = item.to;
  }
  if (!accepted.length) return;
  const frag = document.createDocumentFragment();
  let cursor = 0;
  for (const item of accepted) {
    if (item.from > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, item.from)));
    const span = document.createElement('span');
    span.className = 'reader-rule-mark';
    span.setAttribute('style', item.style);
    span.textContent = text.slice(item.from, item.to);
    frag.appendChild(span);
    cursor = item.to;
  }
  if (cursor < text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));
  node.parentNode.replaceChild(frag, node);
}

function applyReadingRules(root) {
  if (!root) return;
  const rules = typeof validRules === 'function' ? validRules() : [];
  if (!rules.length) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest('code, pre, script, style, .reader-chapter-nav')) {
        return NodeFilter.FILTER_REJECT;
      }
      return node.nodeValue && node.nodeValue.trim()
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) styleReaderTextNode(node, rules);
}



function ensureReaderSelectBar() {
  if ($('#reader-select-bar')) return;
  const copy = h('button', { type: 'button' }, '复制');
  copy.addEventListener('mousedown', (event) => event.preventDefault());
  copy.addEventListener('click', () => {
    copyText(state.reader.selection || '');
    hideReaderSelectionBar();
  });
  const annotate = h('button', { type: 'button', class: 'primary' }, '批注');
  annotate.addEventListener('mousedown', (event) => event.preventDefault());
  annotate.addEventListener('click', () => {
    openReaderAnnotation().catch((err) => toast(err.message || String(err), { type: 'error' }));
  });
  document.body.appendChild(
    h('div', { id: 'reader-select-bar', class: 'reader-select-bar', hidden: true }, copy, annotate)
  );
}

function hideReaderSelectionBar() {
  const bar = $('#reader-select-bar');
  if (bar) bar.hidden = true;
}

function readerSelectionInfo() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const content = $('#reader-content');
  if (!content) return null;
  const range = selection.getRangeAt(0);
  if (!content.contains(range.commonAncestorContainer)) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  return { text, rect: range.getBoundingClientRect() };
}

function showReaderSelectionBar() {
  const bar = $('#reader-select-bar');
  if (!bar) return;
  if (!state.reader.open) {
    bar.hidden = true;
    return;
  }
  const info = readerSelectionInfo();
  if (!info) {
    bar.hidden = true;
    return;
  }
  state.reader.selection = info.text;
  bar.hidden = false;
  const width = bar.getBoundingClientRect().width || 130;
  bar.style.left = `${Math.min(
    window.innerWidth - width - 12,
    Math.max(12, info.rect.left + info.rect.width / 2 - width / 2)
  )}px`;
  bar.style.top = `${Math.min(window.innerHeight - 44, Math.max(12, info.rect.top - 42))}px`;
}

async function openReaderAnnotation() {
  const quote = state.reader.selection;
  hideReaderSelectionBar();
  if (!quote) return;
  const textarea = h('textarea', {
    class: 'text-input',
    rows: '3',
    placeholder: '写下这条批注的内容（可留空）',
  });
  const body = h(
    'div',
    null,
    h(
      'div',
      { class: 'form-field' },
      h('label', null, '选中的文字'),
      h('div', { class: 'reader-anno-quote' }, quote)
    ),
    h('div', { class: 'form-field' }, h('label', null, '批注内容'), textarea),
    h('div', { class: 'form-hint' }, '批注会写回原文，并在批注模式中显示。')
  );
  const note = await new Promise((resolve) => {
    let api;
    api = openModal({
      title: '添加批注',
      body,
      actions: [
        {
          label: '取消',
          onClick: () => {
            resolve(null);
            api.close();
          },
        },
        {
          label: '保存批注',
          primary: true,
          onClick: () => {
            resolve(textarea.value.trim());
            api.close();
          },
        },
      ],
      onClose: () => resolve(null),
    });
  });
  if (note === null) return;
  await insertReaderAnnotation(quote, note);
}

async function insertReaderAnnotation(quote, note) {
  const docId = state.reader.docId;
  if (!docId) return;
  if (state.readOnly) {
    toast('只读备份不能添加批注', { type: 'error' });
    return;
  }
  if (!annotationApi || typeof annotationApi.insertMarkerAt !== 'function') return;
  await openDoc(docId);
  const source = state.editor.getContent();
  const found = annotationApi.findQuoteInContent
    ? annotationApi.findQuoteInContent(source, quote)
    : (() => {
        const index = source.indexOf(quote);
        return index < 0
          ? null
          : { from: index, to: index + quote.length, line: source.slice(0, index).split('\n').length };
      })();
  if (!found) {
    toast('在原文中找不到选中的文字（可能跨段或来自渲染差异）', { type: 'error', duration: 4200 });
    return;
  }
  const endLine = source.slice(0, found.to).split('\n').length;
  if (annotationApi.isLineInFence && annotationApi.isLineInFence(source, endLine)) {
    toast('代码块里的文字不能添加批注', { type: 'error', duration: 3200 });
    return;
  }
  if (annotationApi.findQuoteInContent) {
    const second = annotationApi.findQuoteInContent(source, quote, {
      startIdx: found.to,
      endIdx: source.length,
    });
    if (second) {
      const ok = await confirmModal({
        title: '这段文字出现了多次',
        message: '将标注第一次出现的这段文字。确定继续吗？',
        confirmText: '继续',
      });
      if (!ok) return;
    }
  }
  const lineStart = source.lastIndexOf('\n', found.to) + 1;
  const lineEndRaw = source.indexOf('\n', found.to);
  const lineEnd = lineEndRaw < 0 ? source.length : lineEndRaw;
  const lineText = annotationApi.stripAnnotations(source.slice(lineStart, lineEnd));
  const data = annotationApi.createAnnotation({ anchor: 'range', quote, lineText, line: endLine });
  data.text = note || '';
  const plan = annotationApi.insertMarkerAt(source, found.to, data);
  if (!state.annotationMode) setAnnotationMode(true, { quiet: true });
  state.editor.applyChange({
    from: plan.insertAt,
    to: plan.insertAt,
    text: plan.insertText,
    selectFrom: plan.insertAt,
    selectTo: plan.insertAt,
    isolate: true,
    focus: false,
  });
  updateAnnotationUi();
  toast('批注已添加', { type: 'success' });
  await renderReader();
  $('#reader-content')?.focus({ preventScroll: true });
}

function bindReaderEvents() {
  ensureReaderSelectBar();
  $('#btn-reader')?.addEventListener('click', () => openReader());
  $('#reader-close')?.addEventListener('click', closeReader);
  $('#reader-close-toc')?.addEventListener('click', () => setReaderTocOpen(false));
  $('#reader-toc-toggle')?.addEventListener('click', () => setReaderTocOpen(!state.reader.tocOpen));
  $('#reader-prev-zone')?.addEventListener('click', () => gotoReaderRelative(-1));
  $('#reader-next-zone')?.addEventListener('click', () => gotoReaderRelative(1));
  $('#reader-light')?.addEventListener('click', () => setReaderTheme('light'));
  $('#reader-dark')?.addEventListener('click', () => setReaderTheme('dark'));
  $('#reader-smaller')?.addEventListener('click', () => setReaderSize(state.reader.size - 1));
  $('#reader-bigger')?.addEventListener('click', () => setReaderSize(state.reader.size + 1));
  $('#reader-prev')?.addEventListener('click', () => gotoReaderRelative(-1));
  $('#reader-next')?.addEventListener('click', () => gotoReaderRelative(1));
  $('#reader-search')?.addEventListener('input', (event) => {
    state.reader.query = event.target.value;
    renderReaderToc();
  });
  $('#reader-content')?.addEventListener('mouseup', () => setTimeout(showReaderSelectionBar, 0));
  $('#reader-content')?.addEventListener('keyup', () => setTimeout(showReaderSelectionBar, 0));
  document.addEventListener('mousedown', (event) => {
    if (!state.reader.open) return;
    if (event.target.closest('#reader-select-bar')) return;
    hideReaderSelectionBar();
  });
  document.addEventListener('keydown', (event) => {
    if (!state.reader.open) return;
    const target = event.target;
    const typing = target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]');
    if (
      !typing &&
      !event.ctrlKey && !event.metaKey && !event.altKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    ) {
      event.preventDefault();
      gotoReaderRelative(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (event.key !== 'Escape') return;
    
    if (state.modalStack.length) return;
    const bar = $('#reader-select-bar');
    if (bar && !bar.hidden) {
      hideReaderSelectionBar();
      return;
    }
    closeReader();
  });
}



let bootFinished = false;


function finishBoot() {
  if (bootFinished) return;
  bootFinished = true;
  const veil = $('#boot-veil');
  const app = $('#app');
  if (app) app.classList.remove('app-booting');
  if (veil) {
    veil.classList.add('boot-done');
    setTimeout(() => veil.remove(), 800);
  }
}

document.addEventListener('DOMContentLoaded', init);

async function init() {
  
  setTimeout(finishBoot, 8000);
  
  bridge.onOpenFiles?.((payload) => {
    if (!state.settings) {
      state.queuedOpenFiles = payload;
      return;
    }
    handleOpenFilesRequest(payload);
  });
  document.body.classList.add(`platform-${bridge.platform}`);
  bindStaticEvents();
  const boot = await bridge.boot();
  if (boot.error) {
    setHTML(document.body, `<div class="empty-hint">启动失败：${escapeHtml(boot.message || '')}</div>`);
    signalRendererFirstFrame();
    return;
  }
  state.settings = boot.settings;
  state.defaults = boot.defaults || null;
  state.presets = boot.presets || [];
  state.version = boot.version || '';
  state.recents = boot.recents || [];
  state.metaRoot = boot.storage?.metaRoot || '';
  state.metaDefaultRoot = boot.storage?.defaultMetaRoot || '';
  if (i18n && state.settings.language && i18n.getLocale() !== state.settings.language) {
    i18n.setLocale(state.settings.language);
    refreshDomTranslations();
  }
  populateLanguageSelects();
  updateWelcomeFoot();
  createEditor();
  setupComparePane();
  restoreUpdateStatus().catch(() => {});
  applySettings();
  loadThesaurusPacks().catch(() => {});
  renderWelcome();
  if (state.settings.ui.sidebar === false) $('#app').classList.add('sidebar-collapsed');
  if (state.settings.ui.inspector && boot.workspace && !boot.workspace.locked) {
    showInspector(state.settings.ui.inspectorTab || 'library');
  }
  if (boot.workspace) {
    if (boot.workspace.locked) {
      state.pendingVault = boot.workspace;
      openUnlockModal(boot.workspace);
    } else if (boot.workspace.quick === true) {
      applyWorkspace(boot.workspace, { quickHydration: true });
    } else {
      applyWorkspace(boot.workspace);
    }
  }
  state.idleTimer = setInterval(() => {
    checkAutoLock();
    checkIdleBlur();
  }, 15000);
  setInterval(() => {
    recoveryTick().catch(() => {});
  }, 5000);
  bridge.onMenuCommand(handleMenuCommand);
  bridge.onVaultLocked(handleVaultLocked);
  bridge.onVaultFilesChanged(() => {
    if (typeof activeVaultFilesRefresh === 'function') {
      activeVaultFilesRefresh().catch(() => {});
    }
  });
  bridge.onExternalChange(handleExternalChange);
  bridge.onUpdateProgress?.((payload) => {
    if (!payload) return;
    if (payload.phase === 'download') {
      const total = Number(payload.total) || 0;
      const received = Number(payload.received) || 0;
      const mb = (value) => (value / 1048576).toFixed(1);
      if (total) {
        const pct = Math.min(100, Math.floor((received / total) * 100));
        setUpdateStatus(`正在下载更新… ${pct}%（${mb(received)} / ${mb(total)} MB）`);
      } else {
        setUpdateStatus(`正在下载更新… ${mb(received)} MB`);
      }
    } else if (payload.phase === 'extract') {
      setUpdateStatus('下载完成，正在解压…');
    }
  });
  bridge.onUpdateAvailable?.((payload) => {
    const version = payload?.version || '';
    if (!version) return;
    const install = $('#btn-install-update');
    if (payload.failed) {
      setUpdateStatus(`v${version} 安装失败，请重新下载安装`, 'available');
      if (install) {
        install.hidden = false;
        install.disabled = false;
        install.dataset.mode = 'download';
        setText(install, '下载并安装');
      }
      return;
    }
    if (payload.ready) {
      showUpdateReady(version);
      toast(`v${version} 已下载`, {
        type: 'info',
        duration: 6000,
        actionLabel: '重启更新',
        onAction: () => installUpdate().catch(() => {}),
      });
      return;
    }
    setUpdateStatus(`发现新版本 v${version}`, 'available');
    if (install) {
      install.hidden = false;
      install.dataset.mode = 'download';
      setText(install, '下载并安装');
    }
    toast(`发现新版本 v${version}`, {
      type: 'info',
      duration: 6000,
      actionLabel: '查看更新',
      onAction: () => showInspector('appearance'),
    });
  });
  bridge.onFlushRequest(handleFlushRequest);
  if (typeof bridge.onFlushBeforeLockRequest === 'function') {
    bridge.onFlushBeforeLockRequest(handleFlushBeforeLockRequest);
  }
  bridge.onNamerShowHelp?.((value) => applyNamerShowHelp(value === true));
  bridge.onAccessWatch?.((payload) => {
    if (!payload) return;
    state.accessWatch = { ...(state.accessWatch || {}), ...payload, watching: true };
    const line = $('#access-watch-line');
    if (line) renderAccessWatchLine(line, state.accessWatch);
  });
  bridge.onWindowBlur(() => {
    if (state.settings?.privacy.blurOnBlur && state.workspace) {
      setTimeout(() => {
        $('#privacy-shield').hidden = false;
      }, 80);
    }
  });
  bridge.onWindowFocus(() => {
    $('#privacy-shield').hidden = true;
  });
  bridge.onZoomChanged((zoom) => {
    if (state.settings) {
      state.settings.ui.zoom = zoom;
      applyUiZoomCss(zoom);
      syncAppearanceControls();
    }
  });
  let lastReported = 0;
  ['mousedown', 'keydown', 'wheel', 'touchstart'].forEach((eventName) => {
    document.addEventListener(eventName, () => {
      state.lastActivity = Date.now();
      if (state.lastActivity - lastReported > 5000) {
        lastReported = state.lastActivity;
        try {
          bridge.reportActivity?.();
        } catch (_) {
          
        }
      }
    }, { passive: true });
  });
  if (state.queuedOpenFiles) {
    const queued = state.queuedOpenFiles;
    state.queuedOpenFiles = null;
    handleOpenFilesRequest(queued);
  }
  finishBoot();
}

function checkAutoLock() {
  if (!state.workspace || state.workspace.type !== 'vault' || state.vaultLocked) return;
  if (activeImportDialog && activeImportDialog.busy()) return;
  const minutes = Number(state.settings?.privacy.autoLockMinutes) || 0;
  if (!minutes) return;
  if (Date.now() - state.lastActivity >= minutes * 60 * 1000) {
    lockVaultNow('idle');
  }
}


function checkIdleBlur() {
  const minutes = Number(state.settings?.privacy?.blurIdleMinutes) || 0;
  if (!minutes || !state.workspace) return;
  const shield = $('#privacy-shield');
  if (!shield || !shield.hidden) return;
  if (Date.now() - state.lastActivity >= minutes * 60 * 1000) {
    shield.hidden = false;
  }
}

async function lockVaultNow(reason = 'manual') {
  if (!state.workspace || state.workspace.type !== 'vault' || state.vaultLocked) return;
  if (activeImportDialog && activeImportDialog.busy()) {
    toast('正在导入文档，请稍候再锁定保险箱', { type: 'info', duration: 2400 });
    return;
  }
  await saveAllTabs();
  const result = await bridge.lockVault(reason);
  if (result.error) {
    toast(result.message || '锁定失败', { type: 'error' });
    return;
  }
  handleVaultLocked({ reason, name: state.workspace.name, root: state.workspace.root });
}

function handleVaultLocked(info = {}) {
  closeReader();
  closeComparePane();
  closeImportDialogForSafety();
  closeAnnotationPopup({ flush: false });
  closeAnnotationPicker();
  state.annotationMode = false;
  state.editor?.setAnnotationMode?.(false);
  if (state.namer.api) {
    try {
      state.namer.api.close();
    } catch (_) {
      
    }
    state.namer.api = null;
  }
  if (typeof activeVaultFilesRefresh === 'function') activeVaultFilesRefresh = null;
  for (const modal of [...state.modalStack].reverse()) {
    try {
      modal.close();
    } catch (_) {
      
    }
  }
  state.modalStack = [];
  state.vaultLocked = true;
  closeSecureKeyboard();
  syncContentProtection();
  updateImportEntryPoints();
  state.tabs = [];
  state.activeId = null;
  state.notes = [];
  state.library = { entities: [], mentions: [] };
  state.editor.setDoc('');
  renderTabs();
  $('#app').classList.add('vault-locked');
  $('#editor-empty').hidden = true;
  $('#vault-lock-screen').hidden = false;
  $('#note-editor').hidden = true;
  $('#privacy-shield').hidden = true;
  updateAnnotationUi();
  const lockReasonText =
    info.reason === 'idle'
      ? '闲置时间已到，保险箱自动锁定。内容已从界面清除。'
      : info.reason === 'suspend'
        ? '系统休眠，保险箱已自动锁定。'
        : info.reason === 'lock-screen'
          ? '系统锁屏，保险箱已自动锁定。'
          : info.reason === 'key-broker-lost'
            ? '密钥工作进程已退出，保险箱已自动锁定并清除密钥。请重新启动应用后再解锁。'
            : info.reason === 'renderer-gone'
              ? '界面进程异常退出，保险箱已自动锁定。'
              : '保险箱已锁定，内容已从界面清除。';
  setText($('#lock-reason'), lockReasonText);
  setSaveStatus('保险箱已锁定', '');
  updateStatus();
}

async function handleFlushRequest() {
  try {
    await saveAllTabs();
    if (state.settings) await bridge.saveSettings(state.settings);
  } catch (err) {
    console.error(err);
  } finally {
    bridge.flushDone();
  }
}


async function handleFlushBeforeLockRequest(payload = {}) {
  let ok = true;
  try {
    if (state.annotationPopup.open) flushAnnotationPopup();
    await saveAllTabs();
    if (state.settings) await bridge.saveSettings(state.settings);
  } catch (err) {
    ok = false;
    console.error(err);
  }
  try {
    bridge.flushBeforeLockDone({ requestId: payload?.requestId || '', ok });
  } catch (_) {
    
  }
}



function openModal({
  title,
  subtitle = '',
  body,
  actions = [],
  width = '',
  closable = true,
  onClose = null,
} = {}) {
  hideThesaurus();
  const backdrop = h('div', { class: 'modal-backdrop' });
  const modal = h('div', { class: `modal ${width}`.trim() });
  const close = () => {
    if (!backdrop.isConnected) return;
    backdrop.remove();
    state.modalStack = state.modalStack.filter((m) => m.backdrop !== backdrop);
    if (typeof onClose === 'function') onClose();
  };
  const head = h(
    'div',
    { class: 'modal-head' },
    h(
      'div',
      null,
      h('h2', { class: 'modal-title' }, title),
      subtitle ? h('p', { class: 'modal-sub' }, subtitle) : null
    ),
    closable ? h('button', { class: 'modal-close', type: 'button', text: '×', title: '关闭' }) : null
  );
  if (closable) {
    head.querySelector('.modal-close').addEventListener('click', close);
    const openedAt = Date.now();
    backdrop.addEventListener('mousedown', (event) => {
      
      if (event.target === backdrop && Date.now() - openedAt > 400) close();
    });
  }
  const bodyEl = h('div', { class: 'modal-body' });
  if (body instanceof Node) bodyEl.appendChild(body);
  else if (typeof body === 'string') setHTML(bodyEl, body);
  const footEl = h('div', { class: 'modal-foot' });
  const api = { close, modal, body: bodyEl, footer: footEl, backdrop, closable };
  for (const action of actions) {
    if (!action) continue;
    if (action.left) footEl.appendChild(h('span', { class: 'left' }));
    const cls =
      action.class ||
      (action.primary ? 'btn-primary' : action.danger ? 'btn-danger' : 'btn-secondary');
    const button = h('button', { class: cls, type: 'button', text: action.label });
    if (action.disabled) button.disabled = true;
    button.addEventListener('click', async () => {
      if (action.closeOnClick !== false) {
        
      }
      try {
        await action.onClick?.(api, button);
      } catch (err) {
        toast(err.message || String(err), { type: 'error' });
      }
    });
    footEl.appendChild(button);
  }
  modal.appendChild(head);
  modal.appendChild(bodyEl);
  if (actions.length) modal.appendChild(footEl);
  backdrop.appendChild(modal);
  $('#modal-root').appendChild(backdrop);
  state.modalStack.push(api);
  requestAnimationFrame(() => {
    const focusable = modal.querySelector(
      'input:not([type=hidden]), textarea, select, button.btn-primary, button.btn-secondary'
    );
    if (focusable) focusable.focus();
  });
  return api;
}

function confirmModal({ title, message, confirmText = '确认', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const api = openModal({
      title,
      body: h('p', { style: 'margin:0;line-height:1.8;color:var(--text-2);font-size:11.5px' }, message),
      width: 'narrow',
      actions: [
        {
          label: cancelText,
          onClick: () => {
            finish(false);
            api.close();
          },
        },
        {
          label: confirmText,
          danger,
          primary: !danger,
          onClick: () => {
            finish(true);
            api.close();
          },
        },
      ],
      onClose: () => finish(false),
    });
  });
}

function promptModal({
  title,
  subtitle = '',
  label = '名称',
  value = '',
  placeholder = '',
  confirmText = '确定',
  hint = '',
  validate = null,
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const input = h('input', { type: 'text', value, placeholder, autocomplete: 'off' });
    const error = h('div', { class: 'form-error' });
    const body = h(
      'div',
      null,
      h('div', { class: 'form-field' }, h('label', null, label), input),
      hint ? h('div', { class: 'form-hint' }, hint) : null,
      error
    );
    const submit = () => {
      const val = input.value.trim();
      if (!val) {
        setText(error, '不能为空');
        input.focus();
        return;
      }
      if (validate) {
        const message = validate(val);
        if (message) {
          setText(error, message);
          input.focus();
          return;
        }
      }
      finish(val);
      api.close();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submit();
    });
    const api = openModal({
      title,
      subtitle,
      body,
      actions: [
        { label: '取消', onClick: () => { finish(null); api.close(); } },
        { label: confirmText, primary: true, onClick: submit },
      ],
      onClose: () => finish(null),
    });
    setTimeout(() => {
      input.focus();
      input.select();
    }, 20);
  });
}



function annotationLinkDisplayLabel(link) {
  if (!link) return '';
  const docs = Object.values(state.docs || {});
  const doc =
    (link.docId && state.docs[link.docId]) ||
    (link.path && docs.find((item) => item.path === link.path)) ||
    null;
  if (!doc) return link.label || link.title || '引用';
  return annotationApi ? annotationApi.formatLinkLabel(doc.title, link.quote || '') : doc.title;
}

function globalAnnotationStyle() {
  return state.settings?.annotations?.style || {};
}

function resolveAnnotationColor(data) {
  const api = annotationApi;
  if (!api) return '#c8402f';
  const own = data && data.style ? api.normalizeColor(data.style.color) : '';
  return own || api.normalizeColor(globalAnnotationStyle().color) || api.DEFAULT_COLOR || '#c8402f';
}

function resolveAnnotationBackground(data) {
  const api = annotationApi;
  if (!api) return '';
  const own = data && data.style ? api.normalizeColor(data.style.background) : '';
  
  return own || api.normalizeColor(globalAnnotationStyle().background) || api.DEFAULT_BG || '';
}

function resolveNoteStyle(draft) {
  const api = annotationApi;
  const g = globalAnnotationStyle();
  const own = draft && draft.style ? draft.style : {};
  return {
    fontFamily: own.fontFamily || g.fontFamily || (api ? api.DEFAULT_FONT : 'KaiTi, serif'),
    color: resolveAnnotationColor(draft),
    background: resolveAnnotationBackground(draft),
  };
}

function updateAnnotationCountBadge() {
  const node = $('#annotation-count');
  if (!node) return;
  const tab = activeTab();
  const doc = activeDoc();
  const count = doc?.type === 'chapter' && tab && annotationApi ? annotationApi.countAnnotations(tab.content || '') : 0;
  node.hidden = count <= 0;
  if (count > 0) setText(node, String(count));
}

function updateAnnotationUi() {
  const doc = activeDoc();
  const btn = $('#btn-annotation-mode');
  const chapter = Boolean(doc && doc.type === 'chapter' && state.workspace && !state.vaultLocked);
  if (!chapter && state.annotationMode) {
    state.annotationMode = false;
    if (state.editor?.isAnnotationMode()) state.editor.setAnnotationMode(false);
    if (state.annotationPopup.open) closeAnnotationPopup({ flush: true });
    closeAnnotationPicker();
  }
  if (state.editor) {
    const should = state.annotationMode && chapter;
    if (state.editor.isAnnotationMode() !== should) state.editor.setAnnotationMode(should);
  }
  if (btn) {
    btn.disabled = !chapter;
    btn.classList.toggle('active', state.annotationMode && chapter);
    btn.setAttribute('aria-pressed', state.annotationMode && chapter ? 'true' : 'false');
    setAttr(
      btn,
      'title',
      !chapter
        ? '批注模式仅用于正文章节'
        : state.annotationMode
          ? '关闭批注模式（隐藏朱砂标记，只显示干净正文）'
          : '批注模式：显示朱砂批注标记，点击标记打开批注小窗'
    );
  }
  $('#app').classList.toggle('annotation-active', state.annotationMode && chapter);
  updateAnnotationCountBadge();
}

function setAnnotationMode(value, { quiet = false } = {}) {
  const doc = activeDoc();
  const next = value === true && Boolean(doc && doc.type === 'chapter' && state.workspace && !state.vaultLocked);
  state.annotationMode = next;
  if (state.editor) state.editor.setAnnotationMode(next);
  if (!next) {
    if (state.annotationPopup.open) closeAnnotationPopup({ flush: true });
    closeAnnotationPicker();
  }
  updateAnnotationUi();
  if (quiet) return;
  if (next) {
    toast('批注模式已开启：选中词句或行后右键添加批注；点击正文里的朱砂标记打开批注小窗，批注里输入 @ 可引用章节', {
      type: 'success',
      duration: 4200,
    });
  } else if (doc && doc.type === 'chapter') {
    toast('批注模式已关闭：只显示干净正文', { duration: 2000 });
  }
}

function toggleAnnotationMode() {
  if (!state.workspace) return toast('请先打开一个工作区', { type: 'error' });
  const doc = activeDoc();
  if (!doc) return toast('请先打开一篇正文章节', { type: 'error' });
  if (doc.type !== 'chapter') return toast('批注模式仅用于正文章节', { type: 'error', duration: 2400 });
  setAnnotationMode(!state.annotationMode);
}



function annotationContextInfo(ctx = {}) {
  const tab = activeTab();
  const doc = activeDoc();
  if (!tab || !doc) return { ok: false, reason: '请先打开一篇正文章节', code: 'no-doc' };
  if (doc.type !== 'chapter') return { ok: false, reason: '批注仅用于正文章节', code: 'not-chapter' };
  if (state.readOnly) return { ok: false, reason: '只读备份不能添加批注', code: 'read-only' };
  if (!annotationApi) return { ok: false, reason: '批注组件未加载', code: 'no-api' };
  const docText = state.editor.getContent();
  const sel = state.editor.getSelection();
  const from = Number.isFinite(Number(ctx.from)) ? Number(ctx.from) : sel.from;
  const to = Number.isFinite(Number(ctx.to)) ? Number(ctx.to) : sel.to;
  const selectionActive = to > from && Number.isFinite(Number(ctx.from));
  const pos = Number.isFinite(Number(ctx.pos)) ? Number(ctx.pos) : selectionActive ? to : sel.from;
  const clickLineNo = Number(ctx.line) > 0 ? Number(ctx.line) : annotationApi.lineNumberAt(docText, pos);
  if (selectionActive) {
    const fromLine = annotationApi.lineNumberAt(docText, from);
    const endLine = annotationApi.lineNumberAt(docText, Math.max(from, to - 1));
    if (annotationApi.isLineInFence(docText, fromLine) || annotationApi.isLineInFence(docText, endLine)) {
      return { ok: false, reason: '代码块内的文字不能添加批注', code: 'fence' };
    }
    const quote = annotationApi.stripAnnotations(docText.slice(from, to));
    if (!quote.trim()) return { ok: false, reason: '选中的内容为空', code: 'blank' };
    const endInfo = state.editor.getLineInfo(endLine);
    return {
      ok: true,
      anchor: 'range',
      quote,
      lineText: annotationApi.stripAnnotations(endInfo.text),
      line: endLine,
      from,
      to,
      pos: to,
      label: '批注所选文字',
    };
  }
  if (annotationApi.isLineInFence(docText, clickLineNo)) {
    return { ok: false, reason: '代码块内的文字不能添加批注', code: 'fence' };
  }
  const lineInfo = state.editor.getLineInfo(clickLineNo);
  const cleanLineText = annotationApi.stripAnnotations(lineInfo.text);
  const lineBlank = !cleanLineText.trim();
  return {
    ok: true,
    anchor: 'line',
    quote: cleanLineText,
    lineText: cleanLineText,
    line: clickLineNo,
    from: lineInfo.from,
    to: lineInfo.to,
    pos: lineInfo.to,
    lineBlank,
    caretPos: Math.max(lineInfo.from, Math.min(lineInfo.to, pos)),
    label: '批注这一行',
  };
}

function createAnnotationFromContext(ctx = {}) {
  const info = annotationContextInfo(ctx);
  if (!info.ok) {
    toast(info.reason, { type: info.code === 'blank' ? 'info' : 'error', duration: 2600 });
    return false;
  }
  if (ctx.anchor === 'caret') return createAnnotationWithAnchor(info, 'caret');
  if (info.anchor === 'range') return createAnnotationWithAnchor(info, 'range');
  if (info.lineBlank) {
    toast('这一行没有文字；可以先在正文里选中文字，或使用“在字间插入批注”', { type: 'info', duration: 2800 });
    return false;
  }
  return createAnnotationWithAnchor(info, 'line');
}

function createAnnotationWithAnchor(info, anchor) {
  if (state.readOnly) {
    toast('只读备份不能添加批注', { type: 'error', duration: 2600 });
    return false;
  }
  const docText = state.editor.getContent();
  let data;
  let insertAt;
  if (anchor === 'range') {
    data = annotationApi.createAnnotation({ anchor: 'range', quote: info.quote, lineText: info.lineText, line: info.line });
    insertAt = info.to;
  } else if (anchor === 'line') {
    data = annotationApi.createAnnotation({ anchor: 'line', quote: info.lineText, lineText: info.lineText, line: info.line });
    insertAt = info.to;
  } else {
    const caretPos = info.caretPos;
    const lineNo = annotationApi.lineNumberAt(docText, caretPos);
    const lineInfo = state.editor.getLineInfo(lineNo);
    const lineRaw = docText.slice(lineInfo.from, lineInfo.to);
    const rawBefore = docText.slice(lineInfo.from, caretPos);
    const column = annotationApi.stripAnnotations(rawBefore).length;
    data = annotationApi.createAnnotation({
      anchor: 'caret',
      lineText: annotationApi.stripAnnotations(lineRaw),
      line: lineNo,
      column,
    });
    insertAt = caretPos;
  }
  if (!state.annotationMode) setAnnotationMode(true, { quiet: true });
  const plan = annotationApi.insertMarkerAt(docText, insertAt, data);
  state.editor.applyChange({
    from: plan.insertAt,
    to: plan.insertAt,
    text: plan.insertText,
    selectFrom: plan.insertAt,
    selectTo: plan.insertAt,
    isolate: true,
    focus: false,
  });
  updateAnnotationUi();
  openAnnotationPopup(plan.id);
  return true;
}

function handleOpenAnnotation(id) {
  if (!id) return;
  if (!state.annotationMode) setAnnotationMode(true, { quiet: true });
  openAnnotationPopup(id);
}



const POPUP_FONT_OPTIONS = [
  { value: '', label: '默认字体' },
  { value: 'KaiTi, STKaiti, "Kaiti SC", "楷体", serif', label: '楷体' },
  { value: '"Noto Serif SC", "Songti SC", SimSun, serif', label: '宋体' },
  { value: '"Microsoft YaHei", "PingFang SC", sans-serif', label: '微软雅黑' },
  { value: 'Georgia, Cambria, "Times New Roman", serif', label: 'Georgia' },
  { value: 'Consolas, "Cascadia Mono", monospace', label: '等宽' },
];
const DRAW_COLORS = ['#c8402f', '#2b2520', '#2f6f9f', '#3f7d52', '#b8862e'];

function annotationPopupElement() {
  return $('#annotation-popover');
}

function openAnnotationPopup(id) {
  const doc = activeDoc();
  if (!doc || doc.type !== 'chapter' || !state.editor) return;
  const popupState = state.annotationPopup;
  if (popupState.open && popupState.id === id) {
    closeAnnotationPopup({ flush: true, refocus: false });
    return;
  }
  if (popupState.open) closeAnnotationPopup({ flush: true });
  const entry = state.editor.getAnnotation(id);
  if (!entry) return;
  closeAnnotationPicker();
  hideContextMenu();
  hideThesaurus();
  const draft = annotationApi.normalizeData(JSON.parse(JSON.stringify(entry.data)));
  popupState.open = true;
  popupState.id = id;
  popupState.docId = activeTab()?.docId || null;
  popupState.draft = draft;
  popupState.dirty = false;
  popupState.timer = null;
  popupState.lastText = draft.text || '';
  popupState.composing = false;
  popupState.readOnly = state.readOnly === true;
  popupState.drawing = null;
  popupState.refs = null;
  buildAnnotationPopupDom(popupState);
  const root = annotationPopupElement();
  root.hidden = false;
  applyAnnotationPopupStyle(popupState);
  syncAnnotationPopupControls(popupState);
  renderAnnotationPopupText(popupState);
  renderAnnotationPopupMedia(popupState);
  positionAnnotationPopup(popupState);
  state.editor.setActiveAnnotation(id);
  const ta = popupState.refs?.textarea;
  if (ta) {
    setTimeout(() => {
      if (!state.annotationPopup.open || state.annotationPopup.id !== id) return;
      ta.focus();
      const end = ta.value.length;
      try { ta.setSelectionRange(end, end); } catch (_) {  }
    }, 0);
  }
}

function closeAnnotationPopup({ flush = true, refocus = false } = {}) {
  const popupState = state.annotationPopup;
  if (!popupState.open) {
    const root = annotationPopupElement();
    if (root) root.hidden = true;
    return;
  }
  if (flush) flushAnnotationPopup();
  if (popupState.timer) clearTimeout(popupState.timer);
  popupState.timer = null;
  if (popupState.refs?.overlayObserver) popupState.refs.overlayObserver.disconnect();
  popupState.open = false;
  popupState.id = null;
  popupState.draft = null;
  popupState.drawing = null;
  popupState.refs = null;
  popupState.dirty = false;
  const root = annotationPopupElement();
  if (root) {
    root.hidden = true;
    setHTML(root, '');
  }
  state.editor?.setActiveAnnotation?.(null);
  if (refocus && state.editor) state.editor.focus();
}

function flushAnnotationPopup() {
  const popupState = state.annotationPopup;
  if (!popupState.open || !popupState.draft || !popupState.dirty || popupState.readOnly) return true;
  if (popupState.timer) {
    clearTimeout(popupState.timer);
    popupState.timer = null;
  }
  if (!state.editor) return false;
  const change = annotationApi.updateMarkerChange(state.editor.getContent(), popupState.id, popupState.draft);
  if (!change) {
    popupState.dirty = false;
    return false;
  }
  popupState.dirty = false;
  
  let selectFrom = change.from;
  let selectTo = change.from;
  try {
    const sel = state.editor.getSelection();
    const delta = change.insert.length - (change.to - change.from);
    const mapPos = (pos) => {
      if (pos >= change.to) return pos + delta;
      if (pos > change.from) return change.from + change.insert.length;
      return pos;
    };
    if (sel && Number.isFinite(sel.from) && Number.isFinite(sel.to)) {
      selectFrom = mapPos(sel.from);
      selectTo = mapPos(sel.to);
    }
  } catch (_) {
    
  }
  state.editor.applyChange({
    from: change.from,
    to: change.to,
    text: change.insert,
    selectFrom,
    selectTo,
    isolate: false,
    focus: false,
  });
  state.editor.setActiveAnnotation?.(popupState.id);
  return true;
}

function scheduleAnnotationPopupCommit() {
  const popupState = state.annotationPopup;
  if (!popupState.open || popupState.readOnly) return;
  popupState.dirty = true;
  if (popupState.timer) clearTimeout(popupState.timer);
  popupState.timer = setTimeout(() => {
    popupState.timer = null;
    if (state.annotationPopup.open) flushAnnotationPopup();
  }, 160);
}

function popupSelectionRange(popupState) {
  const ta = popupState.refs?.textarea;
  if (!ta) return null;
  const from = ta.selectionStart;
  const to = ta.selectionEnd;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  return { from, to };
}

function popupSpanColorAt(popupState, offset) {
  if (!annotationApi || !popupState.draft) return '';
  return annotationApi.spanColorAt(popupState.draft.style?.spans, offset);
}

function setPopupSpanColor(popupState, from, to, color) {
  if (!annotationApi || !popupState.draft) return;
  const text = popupState.draft.text || '';
  if (!popupState.draft.style) popupState.draft.style = {};
  const spans = annotationApi.setSpanColor(popupState.draft.style.spans, from, to, color, text.length);
  if (spans.length) popupState.draft.style.spans = spans;
  else delete popupState.draft.style.spans;
}

function mapPopupSpansForEdit(popupState, prev, next) {
  const style = popupState.draft?.style;
  if (!annotationApi || !style || !Array.isArray(style.spans) || !style.spans.length || prev === next) return;
  let prefix = 0;
  const maxPrefix = Math.min(prev.length, next.length);
  while (prefix < maxPrefix && prev[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  const maxSuffix = Math.min(prev.length - prefix, next.length - prefix);
  while (suffix < maxSuffix && prev[prev.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix += 1;
  const spans = annotationApi.mapSpansThroughEdit(style.spans, prefix, prev.length - suffix, next.length - prefix - suffix);
  const normalized = annotationApi.normalizeSpans(spans, next.length);
  if (normalized.length) style.spans = normalized;
  else delete style.spans;
}

function renderAnnotationPopupText(popupState) {
  const refs = popupState.refs;
  if (!refs || !refs.overlay || !popupState.draft) return;
  const text = popupState.draft.text || '';
  const overlay = refs.overlay;
  setHTML(overlay, '');
  const segments = annotationApi
    ? annotationApi.spansToSegments(text, popupState.draft.style?.spans)
    : [{ text, color: '' }];
  for (const segment of segments) {
    if (!segment.text) continue;
    if (!segment.color) {
      overlay.appendChild(document.createTextNode(segment.text));
      continue;
    }
    const span = document.createElement('span');
    span.style.color = segment.color;
    span.appendChild(document.createTextNode(segment.text));
    overlay.appendChild(span);
  }
  if (!text || text.endsWith('\n')) overlay.appendChild(document.createTextNode('\u200b'));
  refs.textarea?.classList.add('has-overlay');
  syncAnnotationPopupOverlay(popupState);
}

function syncAnnotationPopupOverlay(popupState) {
  const refs = popupState.refs;
  if (!refs || !refs.overlay || !refs.textarea) return;
  const ta = refs.textarea;
  const overlay = refs.overlay;
  if (ta.clientWidth > 0) overlay.style.width = `${ta.clientWidth}px`;
  if (ta.clientHeight > 0) overlay.style.height = `${ta.clientHeight}px`;
  overlay.scrollTop = ta.scrollTop;
  overlay.scrollLeft = ta.scrollLeft;
}

function applyAnnotationPopupStyle(popupState) {
  const root = annotationPopupElement();
  if (!root || !popupState.draft) return;
  const style = resolveNoteStyle(popupState.draft);
  const g = globalAnnotationStyle();
  root.style.setProperty('--anno-note-font', style.fontFamily);
  root.style.setProperty('--anno-note-color', style.color);
  root.style.setProperty('--anno-note-bg', style.background || 'var(--panel-2)');
  root.classList.toggle('has-custom-bg', Boolean(style.background));
  root.style.setProperty('--anno-note-italic', g.italic ? 'italic' : 'normal');
  root.style.setProperty('--anno-note-line-height', String(Number(g.lineHeight) || 1.6));
  root.style.setProperty('--anno-note-letter', `${Number(g.letterSpacing) || 0}px`);
}

function syncAnnotationPopupControls(popupState) {
  const refs = popupState.refs;
  if (!refs) return;
  const style = resolveNoteStyle(popupState.draft);
  const ownFont = popupState.draft.style?.fontFamily || '';
  refs.fontSelect.value = ownFont;
  const range = popupSelectionRange(popupState);
  const spanColor = range ? popupSpanColorAt(popupState, range.from) : '';
  const shownColor = spanColor || style.color;
  refs.colorInput.value = shownColor;
  refs.bgInput.value = style.background || resolvedColor('--panel-2');
  if (refs.colorSwatch) refs.colorSwatch.style.background = shownColor;
  if (refs.bgSwatch) refs.bgSwatch.style.background = style.background || 'var(--panel-2)';
}

function buildAnnotationPopupDom(popupState) {
  const root = annotationPopupElement();
  setHTML(root, '');
  const readOnly = popupState.readOnly;
  const draft = popupState.draft;
  const textarea = h('textarea', {
    class: 'anno-pop-text',
    placeholder: '写下批注、点子或灵感… 输入 @ 可引用项目章节/文档',
    spellcheck: 'false',
  });
  textarea.value = draft.text || '';
  if (readOnly) textarea.readOnly = true;
  const overlay = h('div', { class: 'anno-pop-overlay no-i18n', 'aria-hidden': 'true' });
  const editorWrap = h('div', { class: 'anno-pop-editor' }, overlay, textarea);

  const fontSelect = h(
    'select',
    { class: 'anno-pop-font', title: '批注字体', 'aria-label': '批注字体' },
    ...POPUP_FONT_OPTIONS.map((option) => h('option', { value: option.value }, option.label))
  );
  fontSelect.value = draft.style?.fontFamily || '';

  const colorInput = h('input', { type: 'color', class: 'anno-color-input', title: '文字颜色', 'aria-label': '文字颜色' });
  const colorSwatch = h('i', { class: 'anno-swatch' });
  const colorBtn = h(
    'label',
    { class: 'anno-tool anno-color-tool', title: '文字颜色（默认朱砂红）' },
    colorInput,
    colorSwatch,
    h('span', null, '字色')
  );
  const bgInput = h('input', { type: 'color', class: 'anno-bg-input', title: '背景颜色', 'aria-label': '背景颜色' });
  const bgSwatch = h('i', { class: 'anno-swatch' });
  const bgBtn = h(
    'label',
    { class: 'anno-tool anno-bg-tool', title: '背景颜色（默认跟随主题）' },
    bgInput,
    bgSwatch,
    h('span', null, '背景')
  );

  const fileInput = h('input', { type: 'file', class: 'anno-file-input', accept: 'image/png,image/jpeg,image/gif,image/webp,image/bmp', multiple: true });
  const pickImageBtn = h('button', { class: 'anno-tool', type: 'button', title: '添加图片（可多选，自动压缩）' }, '图片');
  const drawBtn = h('button', { class: 'anno-tool', type: 'button', title: '简单画图' }, '画图');
  const linkBtn = h('button', { class: 'anno-tool', type: 'button', title: '添加网页链接' }, '链接');
  const resetBtn = h('button', { class: 'anno-tool anno-tool-subtle', type: 'button', title: '恢复默认朱砂样式' }, '默认');
  const deleteBtn = h('button', { class: 'anno-tool anno-tool-danger', type: 'button', title: '删除这条批注' }, '删除');
  const closeBtn = h('button', { class: 'anno-pop-close', type: 'button', title: '关闭批注（Esc）', 'aria-label': '关闭批注' }, '×');
  const toolbar = h(
    'div',
    { class: 'anno-pop-toolbar' },
    fontSelect,
    colorBtn,
    bgBtn,
    h('span', { class: 'anno-toolbar-sep' }),
    pickImageBtn,
    drawBtn,
    linkBtn,
    resetBtn,
    h('span', { class: 'anno-toolbar-spacer' }),
    deleteBtn,
    closeBtn
  );
  const media = h('div', { class: 'anno-pop-media', hidden: true });
  const drawCanvas = h('canvas', { class: 'anno-draw-canvas', width: '480', height: '220' });
  const drawColors = h('div', { class: 'anno-draw-colors' });
  const drawPanel = h(
    'div',
    { class: 'anno-draw-panel', hidden: true },
    h('div', { class: 'anno-draw-head' }, h('strong', null, '简单画图'), h('span', { class: 'anno-draw-hint' }, '按住拖动即可画线')),
    drawCanvas,
    h(
      'div',
      { class: 'anno-draw-foot' },
      drawColors,
      h('span', { class: 'anno-toolbar-spacer' }),
      h('button', { class: 'mini-btn anno-draw-undo', type: 'button' }, '撤销'),
      h('button', { class: 'mini-btn anno-draw-clear', type: 'button' }, '清空'),
      h('button', { class: 'mini-btn anno-draw-cancel', type: 'button' }, '取消'),
      h('button', { class: 'mini-btn accent anno-draw-done', type: 'button' }, '完成')
    )
  );
  const linkUrlInput = h('input', { type: 'text', class: 'anno-link-url', placeholder: 'https://example.com', autocomplete: 'off', spellcheck: 'false' });
  const linkTitleInput = h('input', { type: 'text', class: 'anno-link-title', placeholder: '链接标题（可选）', autocomplete: 'off' });
  const linkError = h('div', { class: 'anno-link-error', hidden: true });
  const linkForm = h(
    'div',
    { class: 'anno-link-form', hidden: true },
    h('div', { class: 'anno-link-row' }, linkUrlInput, linkTitleInput),
    h('div', { class: 'anno-link-foot' }, linkError, h('button', { class: 'mini-btn anno-link-cancel', type: 'button' }, '取消'), h('button', { class: 'mini-btn accent anno-link-add', type: 'button' }, '添加链接'))
  );
  const foot = h(
    'div',
    { class: 'anno-pop-foot' },
    h('span', { class: 'anno-pop-hint' }, readOnly ? '只读备份：可查看、复制内容，不能修改' : '输入 @ 引用章节 · Ctrl+Enter 完成 · Esc 关闭'),
    h('span', { class: 'anno-pop-meta' })
  );
  root.appendChild(toolbar);
  root.appendChild(editorWrap);
  root.appendChild(media);
  root.appendChild(drawPanel);
  root.appendChild(linkForm);
  root.appendChild(foot);

  const refs = {
    textarea, overlay, editorWrap, fontSelect, colorInput, colorSwatch, bgInput, bgSwatch, fileInput, pickImageBtn, drawBtn, linkBtn,
    resetBtn, deleteBtn, closeBtn, toolbar, media, drawPanel, drawCanvas, drawColors,
    drawUndo: $('.anno-draw-undo', drawPanel), drawClear: $('.anno-draw-clear', drawPanel),
    drawCancel: $('.anno-draw-cancel', drawPanel), drawDone: $('.anno-draw-done', drawPanel),
    linkForm, linkUrlInput, linkTitleInput, linkError, linkAdd: $('.anno-link-add', linkForm),
    linkCancel: $('.anno-link-cancel', linkForm), foot,
  };
  popupState.refs = refs;
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      if (popupState.open && popupState.refs === refs) syncAnnotationPopupOverlay(popupState);
    });
    observer.observe(textarea);
    refs.overlayObserver = observer;
  }
  if (readOnly) {
    for (const node of [fontSelect, colorInput, bgInput, pickImageBtn, drawBtn, linkBtn, resetBtn, deleteBtn]) node.disabled = true;
  }

  
  fontSelect.addEventListener('change', () => {
    if (popupState.readOnly) return;
    if (!popupState.draft.style) popupState.draft.style = {};
    if (fontSelect.value) popupState.draft.style.fontFamily = fontSelect.value;
    else delete popupState.draft.style.fontFamily;
    applyAnnotationPopupStyle(popupState);
    syncAnnotationPopupControls(popupState);
    syncAnnotationPopupOverlay(popupState);
    scheduleAnnotationPopupCommit();
  });
  colorInput.addEventListener('input', () => {
    if (popupState.readOnly) return;
    const range = popupSelectionRange(popupState);
    if (range) {
      setPopupSpanColor(popupState, range.from, range.to, colorInput.value);
    } else {
      if (!popupState.draft.style) popupState.draft.style = {};
      popupState.draft.style.color = colorInput.value;
    }
    applyAnnotationPopupStyle(popupState);
    syncAnnotationPopupControls(popupState);
    renderAnnotationPopupText(popupState);
    scheduleAnnotationPopupCommit();
  });
  bgInput.addEventListener('input', () => {
    if (popupState.readOnly) return;
    if (!popupState.draft.style) popupState.draft.style = {};
    popupState.draft.style.background = bgInput.value;
    applyAnnotationPopupStyle(popupState);
    syncAnnotationPopupControls(popupState);
    scheduleAnnotationPopupCommit();
  });
  resetBtn.addEventListener('click', () => {
    if (popupState.readOnly) return;
    const range = popupSelectionRange(popupState);
    if (range) {
      setPopupSpanColor(popupState, range.from, range.to, '');
      syncAnnotationPopupControls(popupState);
      renderAnnotationPopupText(popupState);
      scheduleAnnotationPopupCommit();
      return;
    }
    popupState.draft.style = {};
    applyAnnotationPopupStyle(popupState);
    syncAnnotationPopupControls(popupState);
    renderAnnotationPopupText(popupState);
    scheduleAnnotationPopupCommit();
  });
  pickImageBtn.addEventListener('click', () => {
    if (!popupState.readOnly) fileInput.click();
  });
  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    if (files.length) handlePopupImageFiles(popupState, files);
  });
  drawBtn.addEventListener('click', () => {
    if (popupState.readOnly) return;
    if (popupState.drawing) closePopupDrawPanel(popupState);
    else openPopupDrawPanel(popupState);
  });
  linkBtn.addEventListener('click', () => {
    if (popupState.readOnly) return;
    togglePopupLinkForm(popupState);
  });
  deleteBtn.addEventListener('click', () => deletePopupAnnotation(popupState.id));
  closeBtn.addEventListener('click', () => closeAnnotationPopup({ flush: true, refocus: true }));

  
  textarea.addEventListener('compositionstart', () => { popupState.composing = true; });
  textarea.addEventListener('compositionend', () => {
    popupState.composing = false;
    syncPopupTextFromTextarea(popupState);
    detectPopupAtTrigger(popupState);
  });
  textarea.addEventListener('input', (event) => {
    const prev = popupState.lastText;
    const value = textarea.value;
    mapPopupSpansForEdit(popupState, prev, value);
    popupState.draft.text = value;
    popupState.lastText = value;
    prunePopupRefs(popupState.draft);
    renderAnnotationPopupMedia(popupState);
    renderAnnotationPopupText(popupState);
    scheduleAnnotationPopupCommit();
    if (popupState.composing || event.isComposing) return;
    const caret = textarea.selectionStart;
    if (caret <= 0) return;
    
    let prefix = 0;
    const maxPrefix = Math.min(prev.length, value.length);
    while (prefix < maxPrefix && prev[prefix] === value[prefix]) prefix += 1;
    let suffix = 0;
    const maxSuffix = Math.min(prev.length - prefix, value.length - prefix);
    while (suffix < maxSuffix && prev[prev.length - 1 - suffix] === value[value.length - 1 - suffix]) suffix += 1;
    const inserted = value.slice(prefix, value.length - suffix);
    if (inserted && (inserted.endsWith('@') || inserted.endsWith('＠'))) {
      const at = value.length - suffix - 1;
      if (at >= 0 && at < value.length) openAnnotationPickerForPopup(popupState, at, at + 1);
    }
  });
  textarea.addEventListener('scroll', () => syncAnnotationPopupOverlay(popupState));
  const syncPopupSelection = () => {
    if (popupState.open) syncAnnotationPopupControls(popupState);
  };
  textarea.addEventListener('select', syncPopupSelection);
  textarea.addEventListener('keyup', syncPopupSelection);
  textarea.addEventListener('mouseup', syncPopupSelection);
  textarea.addEventListener('focus', syncPopupSelection);
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (state.annotationPicker.open) return;
      event.preventDefault();
      event.stopPropagation();
      closeAnnotationPopup({ flush: true, refocus: true });
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      closeAnnotationPopup({ flush: true, refocus: true });
    }
  });

  
  for (const color of DRAW_COLORS) {
    const swatch = h('button', {
      class: `anno-draw-color${color === '#c8402f' ? ' active' : ''}`,
      type: 'button',
      title: color,
      style: `background:${color}`,
      dataset: { color },
    });
    swatch.addEventListener('click', () => {
      if (!popupState.drawing) return;
      popupState.drawing.color = color;
      $$('.anno-draw-color', drawColors).forEach((node) => node.classList.toggle('active', node.dataset.color === color));
    });
    drawColors.appendChild(swatch);
  }
  refs.drawUndo.addEventListener('click', () => {
    if (!popupState.drawing) return;
    popupState.drawing.strokes.pop();
    popupState.drawing.current = null;
    redrawPopupDrawingCanvas(popupState);
  });
  refs.drawClear.addEventListener('click', () => {
    if (!popupState.drawing) return;
    popupState.drawing.strokes = [];
    popupState.drawing.current = null;
    redrawPopupDrawingCanvas(popupState);
  });
  refs.drawCancel.addEventListener('click', () => closePopupDrawPanel(popupState));
  refs.drawDone.addEventListener('click', () => finishPopupDrawing(popupState));
  bindPopupDrawingCanvas(popupState);

  
  refs.linkAdd.addEventListener('click', () => addPopupExternalLink(popupState));
  refs.linkCancel.addEventListener('click', () => togglePopupLinkForm(popupState, false));
  refs.linkUrlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); addPopupExternalLink(popupState); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); togglePopupLinkForm(popupState, false); }
  });
  refs.linkTitleInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); addPopupExternalLink(popupState); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); togglePopupLinkForm(popupState, false); }
  });
}

function syncPopupTextFromTextarea(popupState) {
  if (!popupState.open || !popupState.refs) return;
  const ta = popupState.refs.textarea;
  const prev = popupState.lastText || '';
  const value = ta.value;
  mapPopupSpansForEdit(popupState, prev, value);
  popupState.draft.text = value;
  popupState.lastText = value;
  prunePopupRefs(popupState.draft);
  renderAnnotationPopupMedia(popupState);
  renderAnnotationPopupText(popupState);
  scheduleAnnotationPopupCommit();
}


function prunePopupRefs(draft) {
  if (!draft || !annotationApi || !Array.isArray(draft.refs) || !draft.refs.length) return;
  const used = new Set(annotationApi.findRefTokens(draft.text || '').map((token) => token.refId));
  const next = draft.refs.filter((ref) => ref && used.has(ref.id));
  if (next.length !== draft.refs.length) draft.refs = next;
}

function detectPopupAtTrigger(popupState) {
  if (!popupState.open || !popupState.refs || popupState.readOnly) return;
  const ta = popupState.refs.textarea;
  const caret = ta.selectionStart;
  const value = ta.value;
  if (caret > 0 && (value[caret - 1] === '@' || value[caret - 1] === '＠')) {
    openAnnotationPickerForPopup(popupState, caret - 1, caret);
  }
}

function positionAnnotationPopup(popupState) {
  const root = annotationPopupElement();
  if (!root || root.hidden) return;
  let coords = null;
  try {
    coords = state.editor?.getAnnotationCoords?.(popupState.id);
  } catch (_) {
    coords = null;
  }
  const rect = root.getBoundingClientRect();
  const width = rect.width || 420;
  const height = rect.height || 260;
  if (!coords) {
    root.style.left = `${Math.max(10, (window.innerWidth - width) / 2)}px`;
    root.style.top = `${Math.max(60, (window.innerHeight - height) / 2)}px`;
    return;
  }
  let left = coords.left - 28;
  left = Math.max(10, Math.min(window.innerWidth - width - 10, left));
  let top = coords.bottom + 10;
  if (top + height > window.innerHeight - 10) top = coords.top - height - 10;
  if (top < 10) top = 10;
  root.style.left = `${left}px`;
  root.style.top = `${top}px`;
}

function renderAnnotationPopupMedia(popupState) {
  const refs = popupState.refs;
  if (!refs || !popupState.draft) return;
  const draft = popupState.draft;
  const media = refs.media;
  setHTML(media, '');
  const refTokens = annotationApi.findRefTokens(draft.text || '');
  const inkLinks = annotationApi.findInkLinks(draft.text || '');
  const refsById = new Map((Array.isArray(draft.refs) ? draft.refs : []).map((ref) => [ref.id, ref]));
  const chapterRefs = [];
  for (const token of refTokens) {
    const ref = refsById.get(token.refId);
    if (!ref) continue;
    chapterRefs.push({ kind: 'ref', ...ref, label: annotationLinkDisplayLabel(ref) });
  }
  for (const link of inkLinks) {
    chapterRefs.push({ kind: 'ink', ...link, label: annotationLinkDisplayLabel(link) });
  }
  const images = Array.isArray(draft.images) ? draft.images : [];
  const links = Array.isArray(draft.links) ? draft.links : [];
  if (!chapterRefs.length && !images.length && !links.length) {
    media.hidden = true;
    return;
  }
  media.hidden = false;
  if (chapterRefs.length) {
    const group = h('div', { class: 'anno-media-group' });
    group.appendChild(h('span', { class: 'anno-media-label' }, '章节引用'));
    for (const ref of chapterRefs) {
      const missingTarget = Boolean(ref.docId && !state.docs?.[ref.docId]);
      const chip = h(
        'button',
        {
          class: `anno-ref-chip${missingTarget ? ' is-missing' : ''}`,
          type: 'button',
          title: missingTarget ? '引用的文档不存在或已被移出工作区' : '点击跳转到引用位置',
        },
        `@${ref.label}`
      );
      chip.addEventListener('click', () => {
        closeAnnotationPopup({ flush: true });
        if (ref.kind === 'ref') {
          openAnnotationLink(null, { docId: ref.docId, title: ref.title, path: ref.path, quote: ref.quote });
        } else {
          openAnnotationLink(ref.raw, ref);
        }
      });
      group.appendChild(chip);
    }
    media.appendChild(group);
  }
  if (links.length) {
    const group = h('div', { class: 'anno-media-group' });
    group.appendChild(h('span', { class: 'anno-media-label' }, '网页链接'));
    for (const link of links) {
      const chip = h('span', { class: 'anno-web-chip' });
      const open = h('button', { class: 'anno-web-open', type: 'button', title: link.url }, link.title || link.url);
      open.addEventListener('click', () => {
        bridge.openExternal(link.url).then((res) => {
          if (res?.error) toast(res.message || '打开链接失败', { type: 'error' });
        }).catch((err) => toast(err.message || '打开链接失败', { type: 'error' }));
      });
      chip.appendChild(open);
      if (!popupState.readOnly) {
        const remove = h('button', { class: 'anno-media-remove', type: 'button', title: '移除链接', 'aria-label': '移除链接' }, '×');
        remove.addEventListener('click', () => {
          draft.links = draft.links.filter((item) => item.id !== link.id);
          renderAnnotationPopupMedia(popupState);
          scheduleAnnotationPopupCommit();
        });
        chip.appendChild(remove);
      }
      group.appendChild(chip);
    }
    media.appendChild(group);
  }
  if (images.length) {
    const group = h('div', { class: 'anno-media-group' });
    group.appendChild(h('span', { class: 'anno-media-label' }, '图片与手绘'));
    const strip = h('div', { class: 'anno-thumb-strip' });
    for (const item of images) {
      const thumb = h('div', {
        class: `anno-thumb${item.kind === 'drawing' ? ' drawing' : ''}`,
        title: item.kind === 'drawing' ? '手绘图' : (item.name || '图片'),
      });
      const img = h('img', { src: item.src, alt: item.name || '批注图片', loading: 'lazy' });
      img.addEventListener('click', () => openAnnotationLightbox(item));
      thumb.appendChild(img);
      if (item.kind === 'drawing') thumb.appendChild(h('span', { class: 'anno-thumb-tag' }, '手绘'));
      if (!popupState.readOnly) {
        const remove = h('button', { class: 'anno-media-remove', type: 'button', title: '移除图片', 'aria-label': '移除图片' }, '×');
        remove.addEventListener('click', () => {
          draft.images = draft.images.filter((it) => it.id !== item.id);
          renderAnnotationPopupMedia(popupState);
          scheduleAnnotationPopupCommit();
        });
        thumb.appendChild(remove);
      }
      strip.appendChild(thumb);
    }
    group.appendChild(strip);
    media.appendChild(group);
  }
  positionAnnotationPopup(popupState);
}

function openAnnotationLightbox(item) {
  if (!item || !item.src) return;
  const img = h('img', {
    src: item.src,
    alt: item.name || '批注图片',
    style: 'max-width:100%;max-height:68vh;display:block;margin:0 auto;border-radius:6px;',
  });
  openModal({
    title: item.kind === 'drawing' ? '手绘图' : (item.name || '批注图片'),
    body: img,
    width: 'wide',
    actions: [{ label: '关闭', primary: true, onClick: (api) => api.close() }],
  });
}



function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法解析图片'));
    img.src = src;
  });
}

async function resizeImageForPopup(file) {
  const original = await fileToDataUrl(file);
  const img = await loadImageElement(original);
  const maxSide = 1600;
  if (img.width <= maxSide && img.height <= maxSide && file.type === 'image/png' && original.length <= annotationApi.MAX_IMAGE_CHARS) {
    return { src: original, w: img.width, h: img.height, name: String(file.name || '图片').slice(0, 80) };
  }
  let scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (type === 'image/jpeg') {
      ctx.fillStyle = '#fffdf8';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = type === 'image/png'
      ? canvas.toDataURL('image/png')
      : canvas.toDataURL('image/jpeg', Math.max(0.5, 0.84 - attempt * 0.12));
    if (dataUrl.length <= annotationApi.MAX_IMAGE_CHARS) {
      return { src: dataUrl, w, h, name: String(file.name || '图片').slice(0, 80) };
    }
    scale *= 0.74;
  }
  throw new Error('图片过大，压缩后仍超过批注容量');
}

async function handlePopupImageFiles(popupState, files) {
  if (!popupState.open || popupState.readOnly) return;
  const draft = popupState.draft;
  if (!Array.isArray(draft.images)) draft.images = [];
  let added = 0;
  for (const file of files) {
    if (draft.images.length >= annotationApi.MAX_ATTACHMENTS) {
      toast(`每条批注最多添加 ${annotationApi.MAX_ATTACHMENTS} 张图片/手绘`, { type: 'info', duration: 2800 });
      break;
    }
    if (!file.type || !file.type.startsWith('image/')) {
      toast(`不支持的图片格式：${file.name || '文件'}`, { type: 'error' });
      continue;
    }
    if (file.size > 100 * 1024 * 1024) {
      toast(`图片过大（上限 100MB）：${file.name || '图片'}`, { type: 'error' });
      continue;
    }
    try {
      const prepared = await resizeImageForPopup(file);
      draft.images.push({ id: annotationApi.newId('img'), kind: 'image', ...prepared });
      added += 1;
    } catch (err) {
      toast(`${file.name || '图片'}：${err.message || '处理失败'}`, { type: 'error', duration: 3200 });
    }
  }
  if (!added || !popupState.open) return;
  renderAnnotationPopupMedia(popupState);
  popupState.dirty = true;
  flushAnnotationPopup();
  if (popupState.refs?.textarea) popupState.refs.textarea.focus();
}

function redrawPopupDrawingCanvas(popupState, extra = null) {
  const canvas = popupState.refs?.drawCanvas;
  if (!canvas || !popupState.drawing) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const strokes = [...popupState.drawing.strokes];
  if (extra) strokes.push(extra);
  drawStrokesOnCanvas(ctx, strokes, canvas.width, canvas.height);
}

function drawStrokesOnCanvas(ctx, strokes, width, height, scaleX = 1, scaleY = 1) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const stroke of strokes) {
    if (!stroke || !Array.isArray(stroke.points) || !stroke.points.length) continue;
    ctx.strokeStyle = stroke.color || '#c8402f';
    ctx.fillStyle = stroke.color || '#c8402f';
    ctx.lineWidth = Math.max(2.4, 2.6 * Math.min(scaleX, scaleY));
    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      ctx.beginPath();
      ctx.arc(p.x * scaleX, p.y * scaleY, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    stroke.points.forEach((p, index) => {
      const x = p.x * scaleX;
      const y = p.y * scaleY;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
}

function bindPopupDrawingCanvas(popupState) {
  const canvas = popupState.refs?.drawCanvas;
  if (!canvas) return;
  const pointOf = (event) => {
    const rect = canvas.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, rect.width);
    const sy = canvas.height / Math.max(1, rect.height);
    return { x: (event.clientX - rect.left) * sx, y: (event.clientY - rect.top) * sy };
  };
  canvas.addEventListener('pointerdown', (event) => {
    if (!popupState.drawing || popupState.readOnly) return;
    event.preventDefault();
    try { canvas.setPointerCapture(event.pointerId); } catch (_) {  }
    popupState.drawing.current = { color: popupState.drawing.color, points: [pointOf(event)] };
    redrawPopupDrawingCanvas(popupState, popupState.drawing.current);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!popupState.drawing || !popupState.drawing.current) return;
    event.preventDefault();
    popupState.drawing.current.points.push(pointOf(event));
    redrawPopupDrawingCanvas(popupState, popupState.drawing.current);
  });
  const finishStroke = (event) => {
    if (!popupState.drawing || !popupState.drawing.current) return;
    try { canvas.releasePointerCapture(event.pointerId); } catch (_) {  }
    const stroke = popupState.drawing.current;
    popupState.drawing.current = null;
    if (stroke.points.length) popupState.drawing.strokes.push(stroke);
    redrawPopupDrawingCanvas(popupState);
  };
  canvas.addEventListener('pointerup', finishStroke);
  canvas.addEventListener('pointercancel', finishStroke);
  canvas.addEventListener('pointerleave', (event) => {
    if (event.buttons === 0) finishStroke(event);
  });
}

function openPopupDrawPanel(popupState) {
  if (!popupState.open || popupState.readOnly || !popupState.refs) return;
  popupState.drawing = { strokes: [], current: null, color: '#c8402f' };
  $$('.anno-draw-color', popupState.refs.drawColors).forEach((node) => node.classList.toggle('active', node.dataset.color === '#c8402f'));
  popupState.refs.drawPanel.hidden = false;
  popupState.refs.linkForm.hidden = true;
  redrawPopupDrawingCanvas(popupState);
  positionAnnotationPopup(popupState);
}

function closePopupDrawPanel(popupState) {
  popupState.drawing = null;
  if (popupState.refs?.drawPanel) popupState.refs.drawPanel.hidden = true;
  if (popupState.open) positionAnnotationPopup(popupState);
}

function finishPopupDrawing(popupState) {
  if (!popupState.open || popupState.readOnly || !popupState.drawing) return;
  const strokes = popupState.drawing.strokes;
  if (!strokes.length) {
    toast('先画点什么再点完成', { type: 'info', duration: 2000 });
    return;
  }
  if (!Array.isArray(popupState.draft.images)) popupState.draft.images = [];
  if (popupState.draft.images.length >= annotationApi.MAX_ATTACHMENTS) {
    toast(`每条批注最多添加 ${annotationApi.MAX_ATTACHMENTS} 张图片/手绘`, { type: 'info', duration: 2600 });
    return;
  }
  const srcCanvas = popupState.refs.drawCanvas;
  const out = document.createElement('canvas');
  out.width = srcCanvas.width;
  out.height = srcCanvas.height;
  const ctx = out.getContext('2d');
  ctx.fillStyle = resolveAnnotationBackground(popupState.draft) || resolvedColor('--panel-2');
  ctx.fillRect(0, 0, out.width, out.height);
  drawStrokesOnCanvas(ctx, strokes, out.width, out.height);
  const dataUrl = out.toDataURL('image/png');
  if (dataUrl.length > annotationApi.MAX_IMAGE_CHARS) {
    toast('手绘图过于复杂，请清空后简化再试', { type: 'error', duration: 2800 });
    return;
  }
  popupState.draft.images.push({ id: annotationApi.newId('img'), kind: 'drawing', src: dataUrl, name: '手绘', w: out.width, h: out.height });
  popupState.drawing = null;
  popupState.refs.drawPanel.hidden = true;
  renderAnnotationPopupMedia(popupState);
  popupState.dirty = true;
  flushAnnotationPopup();
  popupState.refs.textarea?.focus();
}

function togglePopupLinkForm(popupState, force = null) {
  const refs = popupState.refs;
  if (!refs || popupState.readOnly) return;
  const show = force === null ? refs.linkForm.hidden : force === true;
  refs.linkForm.hidden = !show;
  refs.linkError.hidden = true;
  refs.linkUrlInput.value = '';
  refs.linkTitleInput.value = '';
  if (show) {
    closePopupDrawPanel(popupState);
    refs.linkForm.hidden = false;
    positionAnnotationPopup(popupState);
    setTimeout(() => refs.linkUrlInput.focus(), 0);
  } else if (refs.textarea) {
    refs.textarea.focus();
  }
}

function addPopupExternalLink(popupState) {
  const refs = popupState.refs;
  if (!refs || popupState.readOnly) return;
  const url = annotationApi.normalizeExternalUrl(refs.linkUrlInput.value);
  if (!url) {
    refs.linkError.hidden = false;
    setText(refs.linkError, '请输入有效的 http / https 网页链接');
    refs.linkUrlInput.focus();
    return;
  }
  const draft = popupState.draft;
  if (!Array.isArray(draft.links)) draft.links = [];
  if (draft.links.length >= annotationApi.MAX_LINKS) {
    refs.linkError.hidden = false;
    setText(refs.linkError, `每条批注最多添加 ${annotationApi.MAX_LINKS} 个网页链接`);
    return;
  }
  let fallbackTitle = url;
  try { fallbackTitle = new URL(url).hostname; } catch (_) {  }
  draft.links.push({
    id: annotationApi.newId('lnk'),
    url,
    title: refs.linkTitleInput.value.replace(/\s+/g, ' ').trim().slice(0, 120) || fallbackTitle,
  });
  refs.linkForm.hidden = true;
  refs.linkError.hidden = true;
  renderAnnotationPopupMedia(popupState);
  popupState.dirty = true;
  flushAnnotationPopup();
  refs.textarea?.focus();
}

function deletePopupAnnotation(id) {
  if (state.readOnly) {
    toast('只读备份不能删除批注', { type: 'error', duration: 2400 });
    return;
  }
  if (!state.editor) return;
  const change = annotationApi.removeMarkerChange(state.editor.getContent(), id);
  if (!change) {
    closeAnnotationPopup({ flush: false });
    return;
  }
  if (state.annotationPopup.open && state.annotationPopup.id === id) closeAnnotationPopup({ flush: false });
  state.editor.applyChange({
    from: change.from,
    to: change.to,
    text: '',
    selectFrom: change.cursorOffset,
    selectTo: change.cursorOffset,
    isolate: true,
    focus: true,
  });
  updateAnnotationUi();
  toast('已删除这条批注', {
    type: 'success',
    duration: 4200,
    actionLabel: '撤销',
    onAction: () => {
      state.editor?.undo();
      updateAnnotationUi();
    },
  });
}



function annotationIndexItems() {
  const volumeTitle = (id) => state.volumes.find((volume) => volume.id === id)?.title || '';
  const chapters = orderedChaptersForUI().map((doc) => ({
    id: doc.id,
    title: doc.title || '未命名章节',
    path: doc.path || '',
    type: 'chapter',
    typeLabel: '正文',
    meta: volumeTitle(doc.volumeId) || '正文',
    wordCount: Number(doc.wordCount) || 0,
  }));
  const others = Object.values(state.docs)
    .filter((doc) => doc.type === 'research' || doc.type === 'note')
    .sort((a, b) => String(a.path || '').localeCompare(String(b.path || ''), 'zh-Hans-CN', { numeric: true }));
  const research = others
    .filter((doc) => doc.type === 'research')
    .map((doc) => ({
      id: doc.id,
      title: doc.title || '未命名资料',
      path: doc.path || '',
      type: 'research',
      typeLabel: '资料',
      meta: doc.path || '资料',
      wordCount: Number(doc.wordCount) || 0,
    }));
  const notes = others
    .filter((doc) => doc.type === 'note')
    .map((doc) => ({
      id: doc.id,
      title: doc.title || '未命名便签',
      path: doc.path || '',
      type: 'note',
      typeLabel: '便签',
      meta: doc.path || '便签',
      wordCount: Number(doc.wordCount) || 0,
    }));
  return [...chapters, ...research, ...notes];
}

function filteredAnnotationIndex(query) {
  const q = String(query || '').trim().toLocaleLowerCase();
  const all = annotationIndexItems();
  if (!q) return all;
  return all.filter((item) =>
    [item.title, item.path, item.typeLabel, item.meta, String(item.wordCount)]
      .join(' ')
      .toLocaleLowerCase()
      .includes(q)
  );
}

function positionAnnotationPicker(anchor = null) {
  const picker = $('#annotation-picker');
  if (!picker) return;
  const width = 348;
  const maxHeight = 396;
  let left;
  let top;
  if (anchor && anchor.side) {
    left = anchor.right + 10;
    if (left + width > window.innerWidth - 10) left = anchor.left - width - 10;
    if (left < 10) left = Math.max(10, Math.min(window.innerWidth - width - 10, anchor.left));
    top = Math.max(10, Math.min(window.innerHeight - maxHeight - 10, anchor.top));
  } else if (anchor) {
    left = Math.min(Math.max(10, anchor.left), Math.max(10, window.innerWidth - width - 10));
    top = anchor.bottom + 6;
    if (top + maxHeight > window.innerHeight - 10) top = Math.max(10, anchor.top - maxHeight - 6);
  } else {
    const pop = annotationPopupElement();
    const pr = pop && !pop.hidden ? pop.getBoundingClientRect() : null;
    if (pr) return positionAnnotationPicker({ side: true, left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom });
    left = (window.innerWidth - width) / 2;
    top = 160;
  }
  picker.style.left = `${Math.max(10, left)}px`;
  picker.style.top = `${Math.max(10, top)}px`;
}

function renderAnnotationPickerList() {
  const picker = $('#annotation-picker');
  const list = $('.anno-picker-list', picker);
  if (!list) return;
  const items = filteredAnnotationIndex(state.annotationPicker.query);
  state.annotationPicker.items = items;
  if (state.annotationPicker.activeIndex >= items.length) state.annotationPicker.activeIndex = Math.max(0, items.length - 1);
  setHTML(list, '');
  if (!items.length) {
    list.appendChild(
      h(
        'div',
        { class: 'anno-picker-empty' },
        state.annotationPicker.query.trim()
          ? `没有找到匹配「${state.annotationPicker.query.trim()}」的文档`
          : '这个工作区还没有可引用的文档'
      )
    );
    return;
  }
  let lastType = '';
  items.forEach((item, index) => {
    if (item.typeLabel !== lastType) {
      lastType = item.typeLabel;
      list.appendChild(h('div', { class: 'anno-picker-group' }, item.typeLabel));
    }
    const active = index === state.annotationPicker.activeIndex;
    const isCurrent = item.id === state.activeId;
    const row = h(
      'button',
      {
        class: `anno-picker-item ${active ? 'active' : ''}`,
        type: 'button',
        dataset: { docId: item.id, index: String(index) },
        title: `${item.title}\n${item.path || ''}`,
      },
      h('span', { class: `anno-picker-type type-${item.type}` }, item.typeLabel),
      h(
        'span',
        { class: 'anno-picker-main' },
        h('span', { class: 'anno-picker-title' }, item.title),
        h('span', { class: 'anno-picker-meta' }, `${item.meta}${item.wordCount ? ` · ${formatCount(item.wordCount)} 字` : ''}`)
      ),
      isCurrent ? h('span', { class: 'anno-picker-current' }, '当前') : null
    );
    row.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
    row.addEventListener('click', () => chooseAnnotationPickerItem(item.id));
    list.appendChild(row);
  });
  const activeNode = $('.anno-picker-item.active', list);
  if (activeNode) activeNode.scrollIntoView({ block: 'nearest' });
}

function openAnnotationPickerForPopup(popupState, at, to) {
  if (!popupState.open || popupState.readOnly) return false;
  flushAnnotationPopup();
  return openAnnotationPicker({ at, to, anchor: null });
}

function openAnnotationPicker({ at, to, anchor = null } = {}) {
  const popupState = state.annotationPopup;
  const tab = activeTab();
  const doc = activeDoc();
  if (!popupState.open || !tab || !doc || doc.type !== 'chapter') return false;
  if (state.readOnly) {
    toast('只读备份不能修改批注', { type: 'error', duration: 2400 });
    return false;
  }
  const text = popupState.draft.text || '';
  const start = Math.max(0, Math.min(text.length, Number(at) || 0));
  const end = Math.max(start, Math.min(text.length, Number(to) || start));
  state.annotationPicker = {
    open: true,
    target: 'popup',
    annotationId: popupState.id,
    docId: tab.docId,
    at: start,
    to: end,
    query: '',
    activeIndex: 0,
    items: [],
  };
  const picker = $('#annotation-picker');
  setHTML(picker, '');
  const search = h('input', {
    class: 'anno-picker-search',
    type: 'search',
    placeholder: '搜索项目文档标题、路径、分卷…',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  search.addEventListener('input', () => {
    state.annotationPicker.query = search.value;
    state.annotationPicker.activeIndex = 0;
    renderAnnotationPickerList();
  });
  search.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const items = state.annotationPicker.items || [];
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!items.length) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      state.annotationPicker.activeIndex = (state.annotationPicker.activeIndex + delta + items.length) % items.length;
      renderAnnotationPickerList();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const item = items[state.annotationPicker.activeIndex];
      if (item) chooseAnnotationPickerItem(item.id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAnnotationPicker({ focus: true });
    }
  });
  picker.appendChild(
    h(
      'div',
      { class: 'anno-picker-head' },
      h('strong', null, '引用到批注'),
      h('span', { class: 'anno-picker-hint' }, '选一篇文档，在缩影里划一句即可点击即达')
    )
  );
  picker.appendChild(h('div', { class: 'anno-picker-search-wrap' }, h('span', { class: 'anno-picker-at' }, '@'), search));
  picker.appendChild(h('div', { class: 'anno-picker-list' }));
  picker.appendChild(h('div', { class: 'anno-picker-foot' }, h('span', null, '↑↓ 选择 · Enter 打开缩影 · Esc 取消')));
  picker.hidden = false;
  renderAnnotationPickerList();
  if (anchor) {
    positionAnnotationPicker(anchor);
  } else {
    const pop = annotationPopupElement();
    const pr = pop && !pop.hidden ? pop.getBoundingClientRect() : null;
    if (pr) positionAnnotationPicker({ side: true, left: pr.left, right: pr.right, top: pr.top, bottom: pr.bottom });
    else positionAnnotationPicker(null);
  }
  setTimeout(() => search.focus(), 0);
  return true;
}

function closeAnnotationPicker({ focus = false } = {}) {
  const picker = $('#annotation-picker');
  const hadFocus = state.annotationPicker.open && picker && document.activeElement && picker.contains(document.activeElement);
  if (picker) picker.hidden = true;
  state.annotationPicker.open = false;
  state.annotationPicker.target = '';
  state.annotationPicker.annotationId = '';
  if (focus || hadFocus) {
    const popupState = state.annotationPopup;
    if (popupState.open && popupState.refs?.textarea) popupState.refs.textarea.focus();
    else if (focus) state.editor?.focus();
  }
}

function chooseAnnotationPickerItem(docId) {
  const doc = state.docs[docId];
  if (!doc) {
    toast('文档不存在或已被删除', { type: 'error' });
    return;
  }
  const { at, to, annotationId } = state.annotationPicker;
  closeAnnotationPicker();
  openAnnotationPreview(docId, { at, to, annotationId }).catch((err) => toast(err.message || String(err), { type: 'error' }));
}



function resolveAnnotationPreviewImages(preview, content, docPath) {
  const api = window.InkImageRefs;
  if (!api) return;
  const refs = api.findImages(content);
  const images = $$('img', preview);
  images.forEach((img, index) => {
    const ref = refs[index];
    if (!ref) {
      img.remove();
      return;
    }
    const src = inkImageSource(ref.src, docPath);
    if (!src) {
      img.replaceWith(h('span', { class: 'missing-image-inline', style: 'color:var(--danger)' }, `图片缺失：${ref.alt || ref.src}`));
      return;
    }
    img.setAttribute('src', src);
    img.setAttribute('alt', ref.alt || '');
    if (ref.title) img.setAttribute('title', ref.title);
    const meta = api.imageMetaAt(content, ref) || api.normalizeMeta({});
    img.style.width = `${Math.min(100, Math.max(10, Number(meta.width) || 60))}%`;
  });
}

function insertInkLinkIntoPopup(doc, quote, annotationId, at, to) {
  const popupState = state.annotationPopup;
  if (!annotationApi || !doc || !popupState.open || popupState.id !== annotationId || popupState.readOnly || !popupState.refs) {
    toast('原批注小窗已关闭或不可修改，未插入引用', { type: 'error' });
    return false;
  }
  const text = popupState.draft.text || '';
  if (!Array.isArray(popupState.draft.refs)) popupState.draft.refs = [];
  prunePopupRefs(popupState.draft);
  if (popupState.draft.refs.length >= annotationApi.MAX_REFS) {
    toast(`每条批注最多添加 ${annotationApi.MAX_REFS} 个章节引用`, { type: 'info', duration: 2600 });
    return false;
  }
  const ref = {
    id: annotationApi.newId('ref'),
    docId: doc.id,
    title: doc.title || '',
    path: doc.path || '',
    quote: annotationApi.collapseWhitespace(quote || '').slice(0, annotationApi.MAX_LINK_QUOTE_CHARS),
  };
  const label = annotationApi.formatLinkLabel(doc.title, ref.quote);
  const link = annotationApi.buildRefToken(label, ref.id);
  const start = Math.max(0, Math.min(text.length, Number(at) || 0));
  const end = Math.max(start, Math.min(text.length, Number(to) || start));
  const insert = `${link} `;
  const next = text.slice(0, start) + insert + text.slice(end);
  popupState.draft.refs.push(ref);
  const ta = popupState.refs.textarea;
  const caret = start + insert.length;
  let nativeInserted = false;
  ta.focus();
  try {
    ta.setSelectionRange(start, end);
    nativeInserted = Boolean(document.execCommand && document.execCommand('insertText', false, insert));
  } catch (_) {
    nativeInserted = false;
  }
  if (!nativeInserted || ta.value !== next) {
    ta.value = next;
    try { ta.setSelectionRange(caret, caret); } catch (_) {  }
  }
  syncPopupTextFromTextarea(popupState);
  popupState.dirty = true;
  flushAnnotationPopup();
  toast(quote ? '已插入引用链接：点击批注小窗里的引用胶囊即可打开章节并定位原句' : '已插入章节链接', {
    type: 'success',
    duration: 3400,
  });
  return true;
}

async function openAnnotationPreview(docId, { at, to, annotationId } = {}) {
  const doc = state.docs[docId];
  if (!doc) {
    toast('文档不存在或已被删除', { type: 'error' });
    return;
  }
  const popupState = state.annotationPopup;
  if (!popupState.open || popupState.id !== annotationId) return;
  flushAnnotationPopup();
  const openTab = state.tabs.find((tab) => tab.docId === docId);
  let raw = '';
  if (openTab) raw = openTab.content || '';
  else {
    const data = await bridge.readDoc(docId);
    if (data.error) {
      toast(data.message || '读取章节失败', { type: 'error' });
      return;
    }
    raw = data.content || '';
  }
  const cleanBody = annotationApi ? annotationApi.stripAnnotations(raw) : raw;
  const PREVIEW_LIMIT = 180000;
  const truncated = cleanBody.length > PREVIEW_LIMIT;
  const bodyForPreview = truncated ? cleanBody.slice(0, PREVIEW_LIMIT) : cleanBody;
  const rendered = await bridge.renderMarkdown(bodyForPreview);
  if (rendered.error) {
    toast(rendered.message || '生成章节缩影失败', { type: 'error' });
    return;
  }
  const preview = h('div', { class: 'anno-preview-body', dataset: { docId } });
  setHTML(preview, rendered.html || '');
  resolveAnnotationPreviewImages(preview, bodyForPreview, doc.path || '');
  preview.addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (link) event.preventDefault();
  });
  const quoteBar = h('div', { class: 'anno-preview-quote' }, '在下方章节缩影中划选一句或一段，再点“标记所选并插入”。');
  const metaLine = h(
    'div',
    { class: 'anno-preview-meta' },
    `${doc.type === 'research' ? '资料' : doc.type === 'note' ? '便签' : '正文'} · ${doc.path || doc.title || ''}${
      truncated ? ' · 内容较长，缩影只显示前 18 万字符' : ''
    }`
  );
  const bodyWrap = h('div', { class: 'anno-preview' }, metaLine, quoteBar, h('div', { class: 'anno-preview-scroll' }, preview));
  let selectedQuote = '';
  let primaryButton = null;
  const setSelectedQuote = (value) => {
    selectedQuote = value || '';
    if (primaryButton) primaryButton.disabled = !selectedQuote;
    quoteBar.classList.toggle('has-quote', Boolean(selectedQuote));
    quoteBar.textContent = selectedQuote
      ? `将标记：“${annotationApi.truncateChars(selectedQuote, 70)}”`
      : '在下方章节缩影中划选一句或一段，再点“标记所选并插入”。';
  };
  let api = null;
  const insert = (quote) => {
    const ok = insertInkLinkIntoPopup(doc, quote, annotationId, at, to);
    if (ok) api?.close();
  };
  api = openModal({
    title: `章节缩影 · ${doc.title || '未命名'}`,
    subtitle: '划选一句/一段，标记为点击即达的超链接；也可以只插入章节链接。',
    body: bodyWrap,
    width: 'wide anno-preview-modal',
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '仅插入章节链接', onClick: () => insert('') },
      { label: '标记所选并插入', primary: true, onClick: () => { if (selectedQuote) insert(selectedQuote); } },
    ],
    onClose: () => {
      document.removeEventListener('selectionchange', onSelectionChange);
    },
  });
  const buttons = [...api.footer.querySelectorAll('button')];
  primaryButton = buttons.find((button) => (button.textContent || '').includes('标记所选并插入')) || null;
  if (primaryButton) primaryButton.disabled = true;

  const readPreviewSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return '';
    const range = selection.getRangeAt(0);
    if (!preview.contains(range.commonAncestorContainer)) return '';
    return annotationApi.collapseWhitespace(selection.toString());
  };
  const onSelectionChange = () => {
    const text = readPreviewSelection();
    if (text) setSelectedQuote(text);
  };
  preview.addEventListener('mousedown', () => setSelectedQuote(''));
  preview.addEventListener('mouseup', () => {
    setTimeout(() => {
      const text = readPreviewSelection();
      if (text) setSelectedQuote(text);
    }, 0);
  });
  preview.addEventListener('keyup', () => {
    const text = readPreviewSelection();
    if (text) setSelectedQuote(text);
  });
  preview.addEventListener('touchend', () => {
    setTimeout(() => {
      const text = readPreviewSelection();
      if (text) setSelectedQuote(text);
    }, 0);
  });
  document.addEventListener('selectionchange', onSelectionChange);
  requestAnimationFrame(() => {
    const scroller = $('.anno-preview-scroll', bodyWrap);
    if (scroller) scroller.scrollTop = 0;
  });
}

async function openAnnotationLink(rawUrl, linkInfo = null) {
  if (!annotationApi) return;
  const parsed = (linkInfo && linkInfo.docId ? linkInfo : null) || annotationApi.parseInkDocUrl(rawUrl);
  if (!parsed) {
    toast('无法识别的引用链接', { type: 'error' });
    return;
  }
  if (state.annotationPopup.open) closeAnnotationPopup({ flush: true });
  const docs = Object.values(state.docs);
  
  const doc = parsed.docId
    ? state.docs[parsed.docId] || null
    : (parsed.path && docs.find((item) => item.path === parsed.path)) ||
      (parsed.title && docs.find((item) => item.title === parsed.title)) ||
      null;
  if (!doc) {
    toast(`引用的文档不存在或已被移出工作区：${parsed.title || parsed.path || '未命名'}`, {
      type: 'error',
      duration: 4600,
    });
    return;
  }
  const openTab = state.tabs.find((tab) => tab.docId === doc.id);
  let raw = '';
  if (openTab) raw = openTab.content || '';
  else {
    const data = await bridge.readDoc(doc.id);
    if (data.error) {
      toast(data.message || '读取引用文档失败', { type: 'error' });
      return;
    }
    raw = data.content || '';
  }
  const quote = parsed.quote || '';
  const hit = quote ? annotationApi.findQuoteInContent(raw, quote) : null;
  await openDoc(doc.id);
  if (state.activeId !== doc.id) return;
  if (hit) {
    const length = state.editor.getDocLength();
    const from = Math.max(0, Math.min(length, hit.from));
    const to = Math.max(from, Math.min(length, hit.to));
    state.editor.jumpToRange(from, to);
  } else if (quote) {
    toast(`已打开引用的章节，但原句已被修改或未找到，无法精确定位。原引文：“${annotationApi.truncateChars(quote, 36)}”`, {
      type: 'info',
      duration: 5200,
    });
    state.editor.focus();
  } else {
    state.editor.focus();
  }
}

function openAnnotationStyleSettings() {
  if (!state.workspace) return;
  showInspector('appearance');
  setTimeout(() => {
    const block = $('#annotation-style-block');
    if (block) {
      block.scrollIntoView({ block: 'start', behavior: 'smooth' });
      block.classList.add('anno-style-flash');
      setTimeout(() => block.classList.remove('anno-style-flash'), 1400);
    }
  }, 60);
}



function hideContextMenu() {
  const menu = $('#context-menu');
  menu.hidden = true;
  setHTML(menu, '');
  state.contextMenuOpen = false;
}

function showContextMenu(items, x, y) {
  const menu = $('#context-menu');
  $('#thesaurus-pill').hidden = true;
  setHTML(menu, '');
  for (const item of items) {
    if (!item) continue;
    if (item.separator) {
      menu.appendChild(h('div', { class: 'ctx-sep' }));
      continue;
    }
    if (item.label && item.header) {
      menu.appendChild(h('div', { class: 'ctx-label' }, item.label));
      continue;
    }
    const button = h(
      'button',
      { class: `ctx-item ${item.danger ? 'danger' : ''}`, type: 'button', disabled: item.disabled === true },
      h('span', null, item.label),
      item.shortcut ? h('span', { class: 'shortcut' }, item.shortcut) : null
    );
    button.addEventListener('click', () => {
      if (item.disabled) return;
      hideContextMenu();
      item.onClick?.();
    });
    menu.appendChild(button);
  }
  menu.hidden = false;
  state.contextMenuOpen = true;
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 10);
  const top = Math.min(y, window.innerHeight - rect.height - 10);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}

async function pasteFromClipboard(pos) {
  if (state.readOnly) return;
  let result;
  try {
    result = await bridge.readClipboard();
  } catch (err) {
    toast(`粘贴失败：${err.message}`, { type: 'error' });
    return;
  }
  if (result && result.error) {
    toast(result.message || '粘贴失败', { type: 'error' });
    return;
  }
  const text = String(result?.text || '');
  if (!text) return;
  const selection = state.editor?.getSelection?.();
  if (!selection || selection.from === selection.to) {
    const at = Number.isFinite(Number(pos)) ? Number(pos) : selection?.from;
    if (Number.isFinite(Number(at))) state.editor.setSelection(Number(at));
  }
  state.editor.pasteText?.(text);
}

function showEditorContextMenu({ text, line, x, y, from, to, pos }) {
  const selection = state.editor?.getSelection();
  const doc = activeDoc();
  const canArchive = Boolean(text && doc && doc.type === 'chapter');
  const items = [];
  const hasSelection = Boolean(from !== undefined && to !== undefined && to > from);
  const ctx = { line, from, to, pos: pos === undefined ? (hasSelection ? to : from) : pos };
  
  const editItems = [
    {
      label: '剪切',
      shortcut: 'Ctrl+X',
      disabled: !hasSelection || state.readOnly,
      onClick: () => {
        const copied = state.editor.cutSelection?.();
        if (copied) copyText(copied);
      },
    },
    {
      label: '复制',
      shortcut: 'Ctrl+C',
      disabled: !hasSelection,
      onClick: () => {
        const copied = state.editor.copySelection?.();
        if (copied) copyText(copied);
      },
    },
    {
      label: '粘贴',
      shortcut: 'Ctrl+V',
      disabled: state.readOnly,
      onClick: () => pasteFromClipboard(ctx.pos),
    },
    { label: '全选', shortcut: 'Ctrl+A', onClick: () => state.editor.selectAll?.() },
    { separator: true },
    { label: '撤销', shortcut: 'Ctrl+Z', onClick: () => state.editor.undo?.() },
    { label: '重做', shortcut: 'Ctrl+Y', onClick: () => state.editor.redo?.() },
    { separator: true },
  ];
  const activeTabMeta = activeTab();
  const isTxtDoc = /\.txt$/i.test(doc?.path || activeTabMeta?.meta?.path || activeTabMeta?.path || '');
  if (isTxtDoc) {
    editItems.splice(2, 0, {
      label: '复制全部格式',
      disabled: !state.editor?.getContent?.(),
      onClick: () => copyFormattedText(),
    });
  }
  items.push(...editItems);
  let annoPrefixCount = 0;
  if (doc?.type === 'chapter') {
    if (hasSelection) {
      items.push({
        label: state.readOnly ? '批注所选文字（只读备份不可用）' : '批注所选文字',
        disabled: state.readOnly,
        onClick: () => createAnnotationFromContext({ ...ctx, anchor: 'range' }),
      });
      items.push({ separator: true });
      annoPrefixCount = 2;
    } else {
      items.push({
        label: state.readOnly ? '批注这一行（只读备份不可用）' : '批注这一行',
        disabled: state.readOnly,
        onClick: () => createAnnotationFromContext({ ...ctx, anchor: 'line' }),
      });
      items.push({
        label: state.readOnly ? '在字间插入批注（只读备份不可用）' : '在字间插入批注（∧）',
        disabled: state.readOnly,
        onClick: () => createAnnotationFromContext({ ...ctx, anchor: 'caret' }),
      });
      items.push({ separator: true });
      annoPrefixCount = 3;
    }
  }
  if (selection?.text) {
    items.push({
      label: '存档术语到资料文档',
      disabled: !canArchive,
      onClick: () => archiveSelectionDirect(selection, line),
    });
    items.push({
      label: '存入常用词句',
      disabled: !canArchive,
      onClick: () => archiveSelectionDirect(selection, line, { manual: true }),
    });
    items.push({
      label: '保存为灵感便签',
      onClick: () => createNoteFromSelection(),
    });
    items.push({
      label: '搜索选中内容',
      onClick: () => {
        showSide('search');
        $('#search-input').value = selection.text.slice(0, 120);
        runSearch(true);
      },
    });
    items.push({
      label: '复制带出处的引用',
      onClick: () => {
        const doc = activeDoc();
        const title = state.workspace?.name || '未命名文档集';
        copyText(`《${title}》 / ${doc?.path || ''} / 第 ${line} 行：${selection.text}`);
      },
    });
    items.push({ separator: true });
  }
  items.push({
    label: '自动取名…',
    shortcut: 'Ctrl+Shift+M',
    onClick: openNamerModal,
  });
  items.push({ separator: true });
  items.push({
    label: '插入分隔线',
    onClick: () => state.editor.insertBlock('\n\n---\n\n'),
  });
  items.push({
    label: '插入图片…',
    onClick: openInsertImageModal,
  });
  items.push({
    label: '插入当前日期',
    onClick: () => {
      const d = new Date();
      state.editor.insertText(`${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`);
    },
  });
  items.push({ separator: true });
  items.push({
    label: '在文档中查找',
    onClick: () => state.editor.openSearch(),
  });
  if (selection?.text) {
    
    const offset = editItems.length + annoPrefixCount;
    items.splice(offset, 0, {
      label: '近义词 / 成语推荐',
      shortcut: currentThesaurusShortcut(),
      onClick: () => openThesaurus(selection, { x, y }),
    });
    items.splice(offset + 1, 0, { separator: true });
  }
  showContextMenu(items, x, y);
  hideThesaurus();
}

function workspaceCreateMenuItems(parent = '') {
  const hasWorkspace = Boolean(state.workspace && !state.workspace.fileOnly);
  return [
    {
      label: '新建 txt',
      disabled: !hasWorkspace,
      onClick: () => createNewDocFile('txt', { parent }),
    },
    {
      label: '新建 md',
      disabled: !hasWorkspace,
      onClick: () => createNewDocFile('md', { parent }),
    },
    {
      label: '新建文件夹',
      disabled: !hasWorkspace,
      onClick: () => openNewFolderModal(parent),
    },
    {
      label: '新建分卷',
      disabled: !hasWorkspace,
      onClick: () => openNewVolumeModal(),
    },
    { separator: true },
    {
      label: '打开文件',
      onClick: () => openFilesFromDialog(),
    },
  ];
}

function showWorkspaceTreeContextMenu(event, parent = '') {
  if (!state.workspace) return;
  event.preventDefault();
  showContextMenu(workspaceCreateMenuItems(parent), event.clientX, event.clientY);
}

function showFolderContextMenu(event, node) {
  const items = [
    ...workspaceCreateMenuItems(node.path),
    { separator: true },
    {
      label: '导出电子书…',
      onClick: () => openExportModal('folder', { folderPath: node.path }),
    },
    {
      label: '重命名文件夹',
      onClick: () => renameFolder(node.path),
    },
    {
      label: '在资源管理器中显示',
      disabled: state.workspace?.type === 'vault',
      onClick: () => bridge.reveal(node.path),
    },
    {
      label: '删除文件夹',
      danger: true,
      onClick: () => deleteFolder(node.path),
    },
  ];
  showContextMenu(items, event.clientX, event.clientY);
}

function showFileContextMenu(event, node) {
  const doc = state.docs[node.docId];
  const ext = (String(node.path || '').match(/\.([^.\\/]+)$/) || [])[1];
  const formatLabel = ext ? ext.toUpperCase() : '文档';
  const items = [
    { label: `格式：${formatLabel}`, header: true },
    { label: '打开', onClick: () => openDoc(node.docId) },
    { separator: true },
    {
      label: '版本历史',
      disabled: doc?.type === 'note',
      onClick: () => openVersionModal(node.docId),
    },
    {
      label: '重命名',
      onClick: () => renameDoc(node.docId),
    },
    {
      label: '移动到…',
      onClick: () => openMoveModal(node.docId),
    },
    {
      label: '导出电子书…',
      disabled: doc?.type !== 'chapter',
      onClick: () => openExportModal('doc', { docId: node.docId }),
    },
    { separator: true },
    {
      label: '在资源管理器中显示',
      disabled: state.workspace?.type === 'vault',
      onClick: () => bridge.reveal(node.path),
    },
    {
      label: '复制文件路径',
      onClick: () => copyText(absolutePathFor(node.path)),
    },
    { separator: true },
    {
      label: '删除',
      danger: true,
      onClick: () => deleteDoc(node.docId),
    },
  ];
  showContextMenu(items, event.clientX, event.clientY);
}

function showTabContextMenu(event, tab) {
  const items = [
    { label: '关闭', onClick: () => closeTab(tab.docId) },
    {
      label: '关闭其它标签',
      onClick: async () => {
        for (const other of [...state.tabs]) if (other.docId !== tab.docId) await closeTab(other.docId);
      },
    },
    { separator: true },
    { label: '复制文件路径', onClick: () => copyText(absolutePathFor(tab.meta?.path || '')) },
  ];
  showContextMenu(items, event.clientX, event.clientY);
}

function showResearchContextMenu(event, doc) {
  const active = activeDoc();
  const items = [
    {
      label: '在主编辑区打开',
      onClick: () => openDoc(doc.docId),
    },
  ];
  if (!doc.default) {
    items.push({
      label: '设为默认资料文档',
      onClick: async () => {
        const result = await bridge.setDefaultResearch(doc.docId);
        if (result.error) return toast(result.message, { type: 'error' });
        syncWorkspaceData(result);
        toast('已设为默认资料文档', { type: 'success' });
      },
    });
  }
  if (active?.volumeId) {
    items.push({
      label: '绑定到当前卷',
      onClick: async () => {
        const result = await bridge.setVolumeResearch({ volumeId: active.volumeId, docId: doc.docId });
        if (result.error) return toast(result.message, { type: 'error' });
        syncWorkspaceData(result);
        toast('已绑定到当前分卷', { type: 'success' });
      },
    });
  }
  items.push(
    { separator: true },
    {
      label: '重命名资料文档',
      onClick: () => renameDoc(doc.docId),
    },
    {
      label: '删除资料文档',
      danger: true,
      onClick: async () => {
        const ok = await confirmModal({
          title: '删除资料文档？',
          message: '如果里面还有词条，需要先迁移；删除后进入回收站。',
          confirmText: '删除',
          danger: true,
        });
        if (!ok) return;
        const result = await bridge.deleteDoc({ docId: doc.docId });
        if (result.error) return toast(result.message, { type: 'error' });
        syncWorkspaceData(result);
      },
    },
  );
  showContextMenu(items, event.clientX, event.clientY);
}

function showTermContextMenu(event, entity, mention = null) {
  const items = [
    {
      label: mention ? '插入这次的说法' : '插入词条',
      onClick: () => insertIntoEditor(mention?.text || entity.canonical),
    },
    {
      label: '查看全书出现位置',
      onClick: () => showOccurrences(entity),
    },
    {
      label: '编辑词条',
      onClick: () => editTermInPanel(entity),
    },
    {
      label: '复制词条名',
      onClick: () => copyText(entity.canonical),
    },
    { separator: true },
    {
      label: '合并到另一个词条…',
      onClick: () => {
        state.selectedEntities = new Set([entity.id]);
        updateMergeButton();
        openMergeModal();
      },
    },
  ];
  showContextMenu(items, event.clientX, event.clientY);
}



function showSide(name) {
  state.currentSide = name;
  $$('#side-tabs .side-tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.side === name));
  $$('.side-panel').forEach((panel) => {
    panel.hidden = panel.id !== `side-${name}`;
  });
  if (name === 'search') setTimeout(() => $('#search-input').focus(), 30);
  if (name === 'chapters') renderChapterList();
}

function showInspector(name) {
  if (!state.settings) return;
  state.settings.ui.inspector = true;
  state.settings.ui.inspectorTab = name;
  $('#app').classList.add('inspector-open');
  $$('#inspector-tabs button').forEach((btn) =>
    btn.classList.toggle('active', btn.dataset.inspector === name)
  );
  $$('.inspector-panel').forEach((panel) => {
    panel.hidden = panel.id !== `insp-${name}`;
  });
  if (name === 'library') {
    renderResearchTabs();
    syncTermEditor();
    renderLibrary();
  }
  if (name === 'notes') renderNotes();
  if (name === 'outline') renderOutline();
  if (name === 'security') renderSecurity();
  if (name === 'security') refreshAssetStats().catch(() => {});
  if (name === 'associations') syncAppearanceControls();
  if (name === 'appearance') syncAppearanceControls();
  window.setTimeout(scrollActiveInspectorTab, 0);
  scheduleSettingsSave();
}

function toggleInspector(force) {
  const app = $('#app');
  const next = force === undefined ? !app.classList.contains('inspector-open') : force;
  if (next) {
    const tab = state.settings?.ui.inspectorTab || 'library';
    showInspector(tab);
  } else {
    app.classList.remove('inspector-open');
    if (state.settings) {
      state.settings.ui.inspector = false;
      scheduleSettingsSave();
    }
  }
}

function toggleSidebar() {
  const app = $('#app');
  const collapsed = app.classList.toggle('sidebar-collapsed');
  if (state.settings) {
    state.settings.ui.sidebar = !collapsed;
    scheduleSettingsSave();
  }
}

function toggleFocus() {
  $('#app').classList.toggle('focus-mode');
  state.lastActivity = Date.now();
}

async function refreshWorkspaceState() {
  const data = await bridge.currentWorkspace();
  if (data && !data.error) syncWorkspaceData(data);
  return data;
}

function resolveRelativePath(fromPath, href) {
  if (!href) return null;
  if (/^(https?:|mailto:|data:)/i.test(href)) return null;
  let clean = href.split('#')[0].split('?')[0];
  try {
    clean = decodeURIComponent(clean);
  } catch (_) {
    
  }
  if (!clean) return null;
  const fromDir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : '';
  const parts = (fromDir ? `${fromDir}/${clean}` : clean).split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function findDocByPath(docPath) {
  const normalized = String(docPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  return Object.values(state.docs).find((doc) => doc.path === normalized) || null;
}

async function openRelativeLink(href) {
  const current = activeDoc();
  if (!current) return;
  const targetPath = resolveRelativePath(current.path, href);
  if (!targetPath) {
    toast('这个链接不是工作区内的文档', { type: 'error' });
    return;
  }
  const doc = findDocByPath(targetPath);
  if (!doc) {
    toast(`找不到链接目标：${targetPath}`, { type: 'error' });
    return;
  }
  if (doc.type === 'note') {
    const note = state.notes.find((n) => n.docId === doc.id);
    if (note) {
      showInspector('notes');
      await openNote(note.id);
    } else {
      await openDoc(doc.id);
    }
    return;
  }
  await openDoc(doc.id);
}

function formatFileSize(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(2)} MB`;
}

function askMentionUrl(initial = '') {
  let value = String(initial || '').trim();
  if (value && !/^https?:\/\//i.test(value) && /^[\w.-]+\.[a-z]{2,}/i.test(value)) value = `https://${value}`;
  return promptModal({
    title: '插入网址',
    label: '网址',
    value,
    placeholder: 'https://example.com',
    hint: '只支持 http / https 链接，点击后会用默认浏览器打开。',
    confirmText: '插入',
    validate: (val) => {
      try {
        const url = new URL(val);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '只支持 http / https 链接';
        return '';
      } catch (_) {
        return '请输入完整的网址';
      }
    },
  });
}

async function pickMentionFileForEditor() {
  const result = await bridge.pickMentionFile();
  if (!result || result.canceled || !result.path) return null;
  return result;
}

async function openMention(mention) {
  if (!mention) return;
  const target = String(mention.target || '');
  if (mention.kind === 'url') {
    if (!/^https?:\/\//i.test(target)) {
      toast('只支持 http / https 链接', { type: 'error' });
      return;
    }
    const result = await bridge.openExternal(target);
    if (result?.error) toast(result.message || '打开链接失败', { type: 'error' });
    return;
  }
  if (mention.kind === 'file') {
    await openMentionFilePreview(target);
    return;
  }
  if (mention.kind === 'note') {
    const parsed = annotationApi ? annotationApi.parseInkDocUrl(target) : null;
    const doc = parsed?.docId ? state.docs[parsed.docId] : null;
    if (!doc) {
      toast('链接的便签不存在或已被移出工作区', { type: 'error' });
      return;
    }
    if (doc.type === 'note') {
      const note = state.notes.find((item) => item.docId === doc.id);
      if (note) {
        showInspector('notes');
        await openNote(note.id);
        return;
      }
    }
    await openDoc(doc.id);
  }
}

async function openMentionFilePreview(fileUrl) {
  const result = await bridge.previewMentionFile(fileUrl);
  if (!result || result.error) {
    toast(result?.message || '无法读取这个文件', { type: 'error' });
    return;
  }
  const meta = `${result.name || '文件'} · ${formatFileSize(result.size)}`;
  const body = h('div', { class: 'mention-file-preview' });
  if (result.kind === 'image' && result.dataUrl) {
    body.appendChild(h('div', { class: 'mention-file-meta' }, meta));
    body.appendChild(h('img', { class: 'mention-file-image', src: result.dataUrl, alt: result.name || '图片' }));
  } else if (result.kind === 'text') {
    body.appendChild(h('div', { class: 'mention-file-meta' }, `${meta}${result.truncated ? ' · 仅显示前 2 MB' : ''}`));
    const pre = h('pre', { class: 'mention-file-text' });
    pre.textContent = result.text || '';
    body.appendChild(pre);
  } else {
    body.appendChild(
      h('div', { class: 'mention-file-other' }, result.tooLarge ? '文件过大，无法预览。' : '这种文件暂不支持预览。')
    );
    body.appendChild(h('div', { class: 'mention-file-meta' }, meta));
  }
  const actions = [];
  if (result.path) {
    actions.push({ label: '在资源管理器中显示', onClick: () => bridge.showInFolder(result.path) });
  }
  actions.push({ label: '关闭', primary: true, onClick: (modal) => modal.close() });
  openModal({ title: '文件预览', body, width: 'wide', actions });
}

async function reloadOpenDoc(docId) {
  const tab = state.tabs.find((t) => t.docId === docId);
  if (!tab || tab.dirty) return;
  const data = await bridge.readDoc(docId);
  if (data.error) return;
  const wasActive = state.activeId === docId;
  const scroll = wasActive ? state.editor.getScroll() : tab.scroll;
  const selection = wasActive ? state.editor.getSelection() : tab.selection;
  tab.content = data.content;
  tab.savedContent = data.content;
  setTabWordCount(tab, countWords(data.content));
  tab.dirty = false;
  tab.meta = { ...tab.meta, ...(data.doc || {}) };
  if (state.docs[docId]) state.docs[docId] = { ...state.docs[docId], ...(data.doc || {}) };
  if (wasActive) {
    state.suppressChange = true;
    state.editor.setDoc(data.content);
    state.suppressChange = false;
    if (selection) state.editor.setSelection(selection.from, selection.to, false);
    state.editor.setScroll(scroll);
    renderOutline();
    updateStatus();
    updateAnnotationCountBadge();
  }
  renderTabs();
}

async function reloadResearchDocTabs() {
  const researchIds = state.tabs
    .filter((tab) => state.docs[tab.docId]?.type === 'research')
    .map((tab) => tab.docId);
  for (const docId of researchIds) await reloadOpenDoc(docId);
}

async function backupWorkspace() {
  if (!state.workspace) return toast('请先打开工作区', { type: 'error' });
  await saveAllTabs();
  const result = await bridge.backup();
  if (result.canceled) return;
  if (result.error) return toast(result.message || '备份失败', { type: 'error' });
  toast(
    result.plaintext
      ? `备份完成（第 ${result.meta?.generation || 1} 代，明文备份，请妥善保管）。`
      : `备份完成（第 ${result.meta?.generation || 1} 代），已用当前密钥验证可解密。`,
    { type: 'success', duration: 7000, actionLabel: '查看备份', onAction: () => openBackupPanel(pathDirname(result.path)) }
  );
  const data = await bridge.currentWorkspace();
  if (data && !data.error) syncWorkspaceData(data);
}

function pathDirname(value) {
  const text = String(value || '').replace(/[\\/]+$/, '');
  const index = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
  return index < 0 ? text : text.slice(0, index);
}

function askPassword(title = '输入保险箱密码') {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const input = h('input', { type: 'password', placeholder: '保险箱密码', autocomplete: 'current-password' });
    let api;
    const submit = () => {
      const value = input.value;
      if (!value) {
        input.focus();
        return;
      }
      finish(value);
      api.close();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submit();
    });
    api = openModal({
      title,
      body: h('div', null, h('div', { class: 'form-field' }, h('label', null, '密码'), h('div', { class: 'password-input-row' }, input, attachPasswordEye(input))), h('div', { class: 'form-hint' }, '密码只用于本次校验/恢复，不会保存。')),
      width: 'narrow',
      actions: [
        { label: '取消', onClick: () => { finish(null); api.close(); } },
        { label: '继续', primary: true, onClick: submit },
      ],
      onClose: () => finish(null),
    });
    setTimeout(() => input.focus(), 30);
  });
}

async function scanBackupDirectory(dir) {
  if (!dir) return [];
  const result = await bridge.scanBackups(dir);
  if (result.error) {
    toast(result.message || '扫描备份失败', { type: 'error' });
    return [];
  }
  return result;
}

async function openBackupPanel(preferredDir = '') {
  let dirs = preferredDir ? [preferredDir] : [];
  let items = [];
  let loading = false;
  let api;
  const pathInput = h('input', { type: 'text', value: preferredDir, placeholder: '备份目录，或包含多代备份的父目录' });
  const list = h('div', { class: 'backup-list' });
  const status = h('div', { class: 'form-hint' });
  const summary = h('div', { class: 'form-hint backup-optional-hint', hidden: true });
  const refresh = async () => {
    if (loading) return;
    loading = true;
    setText(status, '正在扫描备份…');
    setHTML(list, '');
    const result = await bridge.listBackups({ dirs });
    loading = false;
    if (result.error) {
      setText(status, result.message || '扫描备份失败');
      return;
    }
    items = result.items || [];
    dirs = [...new Set([...dirs, ...(result.dirs || [])])];
    if (pathInput.value && !dirs.includes(pathInput.value.trim())) dirs.push(pathInput.value.trim());
    setText(status, items.length ? `发现 ${items.length} 个备份 / 工作区目录。列表只显示本机目录，不会上传。` : '还没有发现备份。选择一个备份目录，或先备份当前工作区。');
    if (state.workspace) {
      const raw = state.workspace.lastBackupAt;
      summary.hidden = false;
      setHTML(summary, '');
      summary.appendChild(
        h(
          'div',
          null,
          '备份只是可选建议：不会自动备份，不备份不影响保存、解锁和写作；需要时再手动备份到工作区外的目录。备份与保险箱文件会额外占用磁盘空间，请按自己的硬盘情况决定。'
        )
      );
      if (raw) {
        const limit = Number(state.settings?.backup?.reminderDays) || 7;
        const days = (Date.now() - Date.parse(raw)) / 86400000;
        summary.appendChild(
          h(
            'div',
            { style: 'margin-top:3px' },
            `上次备份：${formatAge(raw)}${Number.isFinite(days) && days > limit ? `（已超过 ${limit} 天，可按需再备份）` : ''}`
          )
        );
      } else {
        summary.appendChild(h('div', { style: 'margin-top:3px' }, '这个工作区还没有手动备份过。'));
      }
    } else {
      summary.hidden = true;
    }
    renderList();
  };
  const verifyItem = async (item) => {
    let password = null;
    if (item.type === 'vault') {
      const currentVault = state.workspace?.type === 'vault' && state.workspace.root === item.path;
      if (!currentVault) {
        password = await askPassword(`校验保险箱备份：${item.name}`);
        if (!password) return;
      }
    }
    setText(status, '正在校验备份（只读，不修改备份）…');
    const result = await bridge.verifyBackup({ path: item.path, password });
    if (result.error) {
      setText(status, result.message || '校验失败');
      return;
    }
    item.status = result.ok ? 'ok' : 'corrupt';
    item.errors = result.errors || [];
    setText(status, result.ok
      ? `校验通过：${result.checked} 个文件/对象完整${result.type === 'vault' ? '，保险箱密文可解密' : ''}。`
      : `校验失败：${result.errors.slice(0, 3).join('；')}`);
    renderList();
  };
  const openReadOnly = async (item) => {
    if (!(await prepareForNewWorkspace())) return;
    let password = null;
    if (item.type === 'vault') {
      password = await askPassword(`只读打开保险箱备份：${item.name}`);
      if (!password) return;
    }
    const result = await bridge.restoreBackupReadOnly({ path: item.path, password });
    if (!result || result.error) {
      toast(result?.message || '只读打开失败', { type: 'error' });
      return;
    }
    await handleWorkspaceResult(result);
    toast('已只读打开备份；所有编辑、自动保存与草稿写入均已停用。', { type: 'info', duration: 6500 });
    api.close();
  };
  const restoreNew = async (item) => {
    const parentPick = await bridge.chooseBackupDir({ title: '选择恢复到的父目录' });
    if (parentPick.canceled) return;
    const name = await promptModal({
      title: '恢复为新工作区',
      label: '新工作区目录名',
      value: `${item.title || '恢复的备份'}（恢复）`,
      hint: '会复制一份完整工作区，不覆盖任何现有目录。保险箱恢复后需要密码解锁。',
      confirmText: '开始恢复',
    });
    if (!name) return;
    let password = null;
    if (item.type === 'vault') {
      password = await askPassword('恢复保险箱备份需要密码');
      if (!password) return;
    }
    setText(status, '正在校验并复制备份…');
    const result = await bridge.restoreBackupNew({
      backupPath: item.path,
      targetParent: parentPick.path,
      name,
      password,
    });
    if (!result || result.error) {
      setText(status, result?.message || '恢复失败');
      toast(result?.message || '恢复失败', { type: 'error', duration: 6500 });
      return;
    }
    const opened = await bridge.openWorkspacePath(result.path);
    await handleWorkspaceResult(opened);
    toast(`已恢复为新工作区：${result.path}（原备份未修改）`, {
      type: 'success',
      duration: 8000,
      actionLabel: '打开位置',
      onAction: () => bridge.showInFolder(result.path),
    });
    api.close();
  };
  const overwrite = async (item) => {
    if (!state.workspace) return toast('请先打开要覆盖的工作区', { type: 'error' });
    let password = null;
    if (item.type === 'vault') {
      password = await askPassword('覆盖恢复需要备份密码');
      if (!password) return;
    }
    const ok = await confirmModal({
      title: '覆盖当前工作区？',
      message: `将用备份「${item.name}」覆盖当前工作区「${state.workspace.name}」。覆盖前会先保存当前稿，并把当前目录整体留作安全副本；失败会自动回滚。此操作不可从界面撤销。`,
      confirmText: '覆盖当前工作区',
      danger: true,
    });
    if (!ok) return;
    const second = await confirmModal({
      title: '最后确认',
      message: '当前工作区会被替换。安全副本会留在同一父目录，但不会出现在最近列表。确定继续？',
      confirmText: '确定覆盖',
      danger: true,
    });
    if (!second) return;
    await saveAllTabs();
    setText(status, '正在校验、备份当前工作区并覆盖…');
    const result = await bridge.overwriteFromBackup({ backupPath: item.path, password, confirm: true });
    if (!result || result.error) {
      setText(status, result?.message || '覆盖失败，当前工作区已保留');
      toast(result?.message || '覆盖失败，当前工作区已保留', { type: 'error', duration: 7000 });
      return;
    }
    if (result.workspace?.locked) {
      state.pendingVault = result.workspace;
      openUnlockModal(result.workspace);
    } else if (result.workspace) {
      applyWorkspace(result.workspace);
    }
    toast(`已覆盖恢复。当前内容的安全副本：${result.safetyPath}`, {
      type: 'success',
      duration: 9000,
      actionLabel: '打开安全副本位置',
      onAction: () => bridge.showInFolder(result.safetyPath),
    });
    api.close();
  };
  const renderList = () => {
    setHTML(list, '');
    if (!items.length) {
      list.appendChild(h('div', { class: 'empty-hint' }, '没有发现备份。先选择一个备份目录，或备份当前工作区。'));
      return;
    }
    for (const item of items) {
      const isVault = item.type === 'vault';
      const statusClass = item.status === 'ok' ? 'ok' : item.status === 'corrupt' ? 'corrupt' : '';
      const statusText = item.status === 'ok' ? '通过' : item.status === 'corrupt' ? '损坏' : '未校验';
      const metaParts = [
        item.createdAt ? `${formatDateTime(item.createdAt)}（${formatAge(item.createdAt)}）` : '时间未知',
        `${(item.totalBytes / 1024 / 1024).toFixed(2)} MB`,
        `${item.docCount || 0} 篇`,
        item.assetCount ? `${item.assetCount} 张图` : '',
        isVault ? '加密保险箱' : '普通文件夹',
        item.legacy ? '旧格式备份' : `第 ${item.generation || 1} 代`,
      ].filter(Boolean);
      const row = h(
        'div',
        { class: 'backup-item' },
        h(
          'header',
          null,
          h('strong', null, item.title || item.name),
          h('span', { class: `backup-status ${statusClass}` }, statusText)
        ),
        h('div', { class: 'backup-meta' }, metaParts.join(' · ')),
        h('div', { class: 'backup-meta', title: item.path }, item.path),
        h(
          'div',
          { class: 'backup-actions' },
          h('button', { class: 'mini-btn', type: 'button', text: '校验', onClick: () => verifyItem(item) }),
          h('button', { class: 'mini-btn', type: 'button', text: '只读打开', onClick: () => openReadOnly(item) }),
          h('button', { class: 'mini-btn', type: 'button', text: '恢复为新工作区…', onClick: () => restoreNew(item) }),
          state.workspace
            ? h('button', { class: 'mini-btn danger', type: 'button', text: '覆盖当前工作区…', onClick: () => overwrite(item) })
            : null
        )
      );
      list.appendChild(row);
    }
  };
  const scan = async () => {
    const value = pathInput.value.trim();
    if (!value) {
      toast('请先选择或填写备份目录', { type: 'error' });
      return;
    }
    if (!dirs.includes(value)) dirs.push(value);
    await refresh();
  };
  const choose = async () => {
    const result = await bridge.chooseBackupDir({ title: '选择备份目录' });
    if (result.canceled) return;
    pathInput.value = result.path;
    dirs = [result.path];
    await refresh();
  };
  const backupNow = async () => {
    if (!state.workspace) return toast('请先打开工作区', { type: 'error' });
    await saveAllTabs();
    const target = await bridge.chooseBackupDir({ title: '选择备份保存位置' });
    if (target.canceled) return;
    await saveAllTabs();
    const result = await bridge.backupTo({ parentDir: target.path });
    if (result.error) {
      setText(status, result.message || '备份失败');
      return;
    }
    toast(`备份完成（第 ${result.meta?.generation || 1} 代）`, { type: 'success' });
    dirs = [target.path];
    pathInput.value = target.path;
    const data = await bridge.currentWorkspace();
    if (data && !data.error) syncWorkspaceData(data);
    await refresh();
  };
  const body = h(
    'div',
    null,
    h(
      'div',
      { class: 'image-path-row' },
      pathInput,
      h('button', { class: 'btn-secondary', type: 'button', text: '选择目录…', onClick: choose }),
      h('button', { class: 'mini-btn', type: 'button', text: '扫描', onClick: scan })
    ),
    h(
      'div',
      { class: 'tool-actions', style: 'margin-top:6px' },
      state.workspace ? h('button', { class: 'mini-btn', type: 'button', text: '立即备份当前工作区…', onClick: backupNow }) : null,
      h('button', { class: 'mini-btn', type: 'button', text: '刷新列表', onClick: refresh })
    ),
    summary,
    status,
    list
  );
  api = openModal({
    title: '备份与恢复',
    subtitle: '3 代保留 · 增量硬链接 · 只读打开 · 恢复为新工作区 / 覆盖恢复',
    body,
    width: 'xwide',
    actions: [{ label: '关闭', primary: true, onClick: () => api.close() }],
  });
  await refresh();
}

function openAboutModal() {
  const body = h('div', null);
  setHTML(body, `
    <div style="display:flex;gap:14px;align-items:center;margin-bottom:14px">
      <span class="brand-wordmark about-wordmark no-i18n" title="MoCoWord">MOCOWORD</span>
      <div><h2 id="about-brand-title" style="margin:0;font-family:var(--serif-font);font-weight:500;font-size:20px"></h2>
      <p style="margin:4px 0 0;color:var(--text-3);font-size:10.5px">本地优先的文档资料工作台</p></div>
    </div>
    <div class="security-note" style="border-top:0;padding-top:0">
      <p><strong>核心能力</strong> 可配置符号高亮、右侧资料库、右键存档术语、全局术语词典、灵感便签、稳定 docId、命名版本、加密目录保险箱、全工作区检索、文本整理、章节拖拽、回收站、崩溃恢复、图片与 EPUB/PDF/DOCX/HTML 导出、备份恢复。</p>
      <p><strong>安全边界</strong> 普通文件夹无法阻止其它程序读取；只有加密保险箱提供静态加密。已解锁时的截屏、键盘记录器、管理员级恶意软件无法完全防御。密码丢失时仅能依靠创建时可选设置的本机安全问题/延迟/等待找回；未设置或找回不可用（包括保险箱被复制到其它电脑/账户）时无法恢复。纯本地软件无法防御同账户恶意程序或调试器。</p>
      <p><strong>墨Co词库</strong> （cocovs 制作）把会被敲进正文的词都收成词条，存在独立的词库卷宗里，编译成数据库后离线查询。汉语卷现有 14,861 条：2,667 条已写用法，3,355 条已补贴切近义，8,839 条已录关系、用法提示还在按实际用法补。相近词以暖色标示，并标注古语、方言、书面、口语、敬辞、谦辞等语体。</p>
      <p>已写的 2,667 条含 10,644 条贴切近义、13,310 条相近词、3,669 条成语/四字格。粗俗词可以选中并认出，只往中性和文雅说法上引，不会被推荐回去。基础来源：同义词词林（Apache-2.0，仅作未收录词的语境参考）、汉语成语词典（MIT）、jieba 词频（MIT，仅排序）、Princeton WordNet 3.0。</p>
      <p>全部本地离线加载，不上传选中的文字；可在外观设置中选择或导入外部词库。</p>
      <p><strong>后续计划</strong> TXT 拆章与自动排版、阅读模式、版本分支、DOCX 导入、外部资料查阅等。</p>
    </div>`);
  setText($('#about-brand-title', body), trFormat('墨Co v{0}', [state.version || '']));
  openModal({
    title: tr('关于墨Co'),
    subtitle: trFormat('文档资料工作台 · v{0}', [state.version || '']),
    body,
    width: 'wide',
    actions: [{ label: '知道了', primary: true, onClick: (api) => api.close() }],
  });
}

function handleMenuCommand(command) {
  switch (command) {
    case 'open-workspace':
      openWorkspaceDialog();
      break;
    case 'new-doc':
      createUntitledTxt();
      break;
    case 'save':
      saveActiveTabNow();
      break;
    case 'export':
      openExportModal();
      break;
    case 'backup':
      backupWorkspace();
      break;
    case 'open-trash':
      openTrashModal();
      break;
    case 'open-recovery':
      checkRecovery({ manual: true });
      break;
    case 'text-tools':
      openTextToolsModal();
      break;
    case 'namer':
      openNamerModal();
      break;
    case 'close-workspace':
      closeWorkspace();
      break;
    case 'undo':
      state.editor?.undo();
      break;
    case 'redo':
      state.editor?.redo();
      break;
    case 'find':
      state.editor?.openSearch();
      break;
    case 'replace':
      state.editor?.openSearch();
      break;
    case 'search-workspace':
      showSide('search');
      break;
    case 'thesaurus': {
      const selection = state.editor?.getSelection();
      if (selection?.text) openThesaurus(selection);
      else toast('先选中一个词或短语，再查近义词', { type: 'error', duration: 2200 });
      break;
    }
    case 'focus':
      toggleFocus();
      break;
    case 'annotation-mode':
      toggleAnnotationMode();
      break;
    case 'toggle-sidebar':
      toggleSidebar();
      break;
    case 'toggle-inspector':
      toggleInspector();
      break;
    case 'about':
      openAboutModal();
      break;
    default:
      break;
  }
}



function recoveryDurationSource(ms) {
  const total = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days} 天 ${hours} 小时 ${minutes} 分`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分 ${seconds} 秒`;
  if (minutes > 0) return `${minutes} 分 ${seconds} 秒`;
  return `${seconds} 秒`;
}

function recoveryReasonMessage(reason) {
  switch (reason) {
    case 'not-configured':
      return '这个保险箱没有设置安全问题和找回等待。';
    case 'device-unavailable':
      return '本机系统加密不可用，无法使用密码找回（仍可使用密码解锁）。';
    case 'device-mismatch':
      return '找回信息与当前电脑或 Windows 账户不匹配（保险箱可能来自其它电脑），无法在本机使用密码找回。';
    case 'corrupt':
      return '找回信息已损坏或与本保险箱不匹配，无法使用密码找回。';
    case 'wait-disabled':
      return '这个保险箱没有启用“不回答安全问题、等待后打开”。';
    default:
      return '当前无法使用密码找回，请使用密码解锁。';
  }
}

function appendPlainText(el, value) {
  if (!el) return el;
  el.appendChild(document.createTextNode(String(value ?? '')));
  return el;
}

function secureShuffle(list) {
  const arr = list.slice();
  const randomInt = (max) => {
    try {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] % max;
    } catch (_) {
      return Math.floor(Math.random() * max);
    }
  };
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function closeSecureKeyboard() {
  const active = activeSecureKeyboard;
  if (!active) return;
  activeSecureKeyboard = null;
  try {
    if (active.timerState && active.timerState.id) clearTimeout(active.timerState.id);
  } catch (_) {
    
  }
  try {
    document.removeEventListener('keydown', active.onKeydown, true);
  } catch (_) {
    
  }
  try {
    window.removeEventListener('blur', active.onBlur);
  } catch (_) {
    
  }
  try {
    if (active.input) {
      active.input.readOnly = active.prevReadOnly === true;
      active.input.classList.remove('secure-keyboard-input');
    }
  } catch (_) {
    
  }
  try {
    active.layer.remove();
  } catch (_) {
    
  }
  try {
    if (active.input && active.input.isConnected) active.input.focus();
  } catch (_) {
    
  }
  try {
    syncContentProtection();
  } catch (_) {
    
  }
  try {
    if (typeof active.onClose === 'function') active.onClose();
  } catch (_) {
    
  }
}

function openSecureKeyboard(input, options = {}) {
  if (!input) return null;
  closeSecureKeyboard();
  const prevReadOnly = input.readOnly === true;
  const originalValue = input.value || '';
  input.readOnly = true;
  input.classList.add('secure-keyboard-input');
  const timerState = { id: null };
  const layer = h('div', { class: 'secure-keyboard-layer' });
  const panel = h('div', { class: 'secure-keyboard', role: 'dialog', 'aria-label': '安全软键盘' });
  const hideLabels = () => {
    panel.classList.add('sk-labels-hidden');
    if (timerState.id) clearTimeout(timerState.id);
    timerState.id = setTimeout(() => {
      timerState.id = null;
      panel.classList.remove('sk-labels-hidden');
    }, 260);
  };
  const notify = () => input.dispatchEvent(new Event('input', { bubbles: true }));
  const insert = (ch) => {
    hideLabels();
    input.value = `${input.value || ''}${ch}`;
    notify();
  };
  const backspace = () => {
    hideLabels();
    input.value = String(input.value || '').slice(0, -1);
    notify();
  };
  const clearAll = () => {
    hideLabels();
    input.value = '';
    notify();
  };

  let caps = false;
  const letterRefs = [];
  const letterGrid = h('div', { class: 'sk-grid sk-pad-letters' });
  for (const ch of secureShuffle('abcdefghijklmnopqrstuvwxyz'.split(''))) {
    const label = h('span', { class: 'sk-key-label' });
    appendPlainText(label, caps ? ch.toUpperCase() : ch);
    const key = h('button', { class: 'sk-key', type: 'button', 'data-sk-char': ch }, label);
    key.addEventListener('click', () => insert(caps ? ch.toUpperCase() : ch));
    letterRefs.push({ ch, label });
    letterGrid.appendChild(key);
  }
  const capsBtn = h('button', { class: 'sk-ctrl', type: 'button' }, '大写');
  capsBtn.setAttribute('aria-pressed', 'false');
  capsBtn.addEventListener('click', () => {
    caps = !caps;
    capsBtn.classList.toggle('active', caps);
    capsBtn.setAttribute('aria-pressed', String(caps));
    for (const ref of letterRefs) {
      setText(ref.label, caps ? ref.ch.toUpperCase() : ref.ch);
    }
  });
  const digitSymbols = [
    ...'0123456789'.split(''),
    ...['!', '@', '#', '$', '%', '^', '&', '*', '(', ')', '-', '_', '=', '+', '[', ']', '{', '}', ';', ':', "'", '"', ',', '.', '<', '>', '/', '?', '\\', '|', '`', '~'],
  ];
  const digitGrid = h('div', { class: 'sk-grid sk-pad-digits' });
  for (const ch of secureShuffle(digitSymbols)) {
    const label = h('span', { class: 'sk-key-label' });
    appendPlainText(label, ch);
    const key = h('button', { class: 'sk-key', type: 'button', 'data-sk-char': ch }, label);
    key.addEventListener('click', () => insert(ch));
    digitGrid.appendChild(key);
  }

  const backspaceBtn = h('button', { class: 'sk-ctrl', type: 'button' }, '退格');
  backspaceBtn.addEventListener('click', backspace);
  const clearBtn = h('button', { class: 'sk-ctrl', type: 'button' }, '清空');
  clearBtn.addEventListener('click', clearAll);
  const spaceBtn = h('button', { class: 'sk-ctrl', type: 'button' }, '空格');
  spaceBtn.addEventListener('click', () => insert(' '));
  const doneBtn = h('button', { class: 'sk-ctrl primary', type: 'button' }, '完成');
  doneBtn.addEventListener('click', () => closeSecureKeyboard());
  
  const cancel = () => {
    if (input.value !== originalValue) {
      input.value = originalValue;
      notify();
    }
    closeSecureKeyboard();
  };
  const closeBtn = h(
    'button',
    {
      class: 'icon-btn sk-close',
      type: 'button',
      title: '关闭软键盘（放弃本次输入）',
      'aria-label': '关闭软键盘',
    },
    '×'
  );
  closeBtn.addEventListener('click', cancel);

  const header = h(
    'div',
    { class: 'sk-head' },
    h(
      'div',
      { class: 'sk-title' },
      h('strong', null, '安全软键盘'),
      h(
        'small',
        null,
        '点击按键输入密码；每次打开随机排布，点击后字符短暂隐藏，软键盘打开期间自动防截屏。'
      )
    ),
    h('span', { class: 'sk-badge' }, '防截屏已开启'),
    closeBtn
  );
  const pads = h(
    'div',
    { class: 'secure-keyboard-pads' },
    h('section', { class: 'sk-pad' }, h('h4', null, '字母'), letterGrid),
    h('section', { class: 'sk-pad' }, h('h4', null, '数字与符号'), digitGrid)
  );
  const controls = h('div', { class: 'sk-controls' }, capsBtn, backspaceBtn, clearBtn, spaceBtn, doneBtn);
  panel.appendChild(header);
  panel.appendChild(pads);
  panel.appendChild(controls);
  layer.appendChild(panel);
  document.body.appendChild(layer);

  const onKeydown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };
  const onBlur = () => closeSecureKeyboard();
  document.addEventListener('keydown', onKeydown, true);
  window.addEventListener('blur', onBlur);
  activeSecureKeyboard = {
    input,
    layer,
    prevReadOnly,
    timerState,
    onKeydown,
    onBlur,
    onClose: options.onClose,
  };
  syncContentProtection();
  return activeSecureKeyboard;
}


function createRecoveryForm({ initial = null, showEnableToggle = true, enabledDefault = false } = {}) {
  const initialQuestions = Array.isArray(initial?.questions) ? initial.questions : [];
  const initialWait = initial?.wait && typeof initial.wait === 'object' ? initial.wait : {};
  const enable = h('input', {
    type: 'checkbox',
    id: showEnableToggle ? 'recovery-enable' : 'recovery-enable-fixed',
    'data-recovery-enable': '1',
  });
  enable.checked = showEnableToggle ? enabledDefault === true : true;
  const questionInputs = [];
  const answerInputs = [];
  const qaGrid = h('div', { class: 'recovery-qa' });
  for (let i = 0; i < 3; i += 1) {
    const q = h('input', {
      type: 'text',
      autocomplete: 'off',
      maxlength: '120',
      placeholder: '例如：我最常用的文档集名称？',
      'data-recovery-q': String(i),
    });
    q.value = initialQuestions[i] ? String(initialQuestions[i]) : '';
    const a = h('input', {
      type: 'password',
      autocomplete: 'off',
      maxlength: '120',
      placeholder: '填写只有你知道的答案',
      'data-recovery-a': String(i),
    });
    questionInputs.push(q);
    answerInputs.push(a);
    qaGrid.appendChild(h('div', { class: 'form-field' }, h('label', null, `安全问题 ${i + 1}`), q));
    qaGrid.appendChild(h('div', { class: 'form-field' }, h('label', null, `答案 ${i + 1}`), a));
  }
  const highSecurity = h('input', { type: 'checkbox', 'data-recovery-high-security': '1' });
  highSecurity.checked = initial?.highSecurity === true;
  const waitToggle = h('input', { type: 'checkbox', 'data-recovery-wait': '1' });
  waitToggle.checked = initialWait.enabled === true;
  const waitDays = h('input', {
    type: 'number',
    min: '1',
    step: '1',
    'data-recovery-wait-days': '1',
    'aria-label': '最少等待天数',
  });
  const initialDays = Number(initialWait.minDays);
  waitDays.value = String(Number.isInteger(initialDays) && initialDays >= 1 ? initialDays : 365);
  const forceToggle = h('input', { type: 'checkbox', 'data-recovery-force': '1' });
  forceToggle.checked = initial?.forceUnlock !== false;
  let forcePreferred = forceToggle.checked;
  forceToggle.addEventListener('change', () => {
    forcePreferred = forceToggle.checked;
  });
  const syncWaitControls = () => {
    const locked = highSecurity.checked;
    if (locked) waitToggle.checked = false;
    waitToggle.disabled = locked;
    waitDays.disabled = locked || !waitToggle.checked;
    const customDays = Number(waitDays.value);
    const customShort =
      waitToggle.checked && Number.isFinite(customDays) && customDays > 0 && customDays < 365;
    forceToggle.disabled = locked || customShort;
    forceToggle.checked = locked || customShort ? false : forcePreferred;
  };
  waitToggle.addEventListener('change', syncWaitControls);
  waitDays.addEventListener('input', syncWaitControls);
  highSecurity.addEventListener('change', syncWaitControls);
  syncWaitControls();
  const fields = h(
    'div',
    { class: 'recovery-fields' },
    h(
      'div',
      { class: 'form-hint recovery-lead' },
      '找回信息只保存在本机并绑定当前 Windows 账户；找不到答案时，可在“忘记密码”中验证答案后立即打开或设置延迟倒数。答案不会上传，也不以明文保存。'
    ),
    qaGrid,
    h(
      'div',
      { class: 'form-hint recovery-answer-hint' },
      '答案不保存明文；验证时忽略大小写、全角/半角与多余空格。'
    ),
    h(
      'div',
      { class: 'recovery-panel recovery-high-panel' },
      h('h4', null, '高安全模式（可选）'),
      h(
        'label',
        { class: 'recovery-check' },
        highSecurity,
        h('span', null, '找回验证与倒数完成前要求 Windows Hello 二次确认，并禁用免回答等待')
      ),
      h(
        'p',
        null,
        '需要本机已配置 Windows Hello（PIN / 指纹 / 人脸）。开启后免回答等待不可用；验证答案、完成找回时会弹出系统确认。该确认是系统用户在场门槛，不是 TPM 密钥封装，仍无法防御已控制当前 Windows 会话的恶意程序。'
      )
    ),
    h(
      'div',
      { class: 'recovery-panel' },
      h('h4', null, '不回答安全问题的等待找回（可选）'),
      h(
        'div',
        { class: 'recovery-wait-row' },
        h(
          'label',
          { class: 'recovery-check' },
          waitToggle,
          h('span', null, '允许不回答安全问题，等待指定天数后打开')
        ),
        h(
          'div',
          { class: 'form-field' },
          h('label', null, '最少等待天数（1 天起，不设上限）'),
          waitDays
        )
      ),
      h(
        'label',
        { class: 'recovery-check recovery-force-row' },
        forceToggle,
        h('span', null, '保留“365 天强制解锁”（默认开启）')
      ),
      h(
        'p',
        null,
        '倒计时功能需联网验证时钟，若纯断网环境，则仅累积软件运行时间为解锁依据。',
        ' ',
        '自定义等待短于 365 天时，365 天强制解锁会自动关闭。'
      )
    )
  );
  const el = h('div', { class: 'recovery-setup' });
  if (showEnableToggle) {
    el.appendChild(
      h(
        'label',
        { class: 'recovery-toggle' },
        enable,
        h(
          'span',
          null,
          h('strong', null, '启用忘记密码找回（可选）'),
          h('small', null, '设置 3 个安全问题；忘记密码时可在本机验证答案，或启用等待找回。')
        )
      )
    );
    fields.hidden = !enable.checked;
    enable.addEventListener('change', () => {
      fields.hidden = !enable.checked;
    });
  }
  el.appendChild(fields);

  const validate = () => {
    const isEnabled = showEnableToggle ? enable.checked : true;
    if (!isEnabled) return { ok: true, enabled: false, config: null };
    const questions = [];
    for (let i = 0; i < 3; i += 1) {
      const question = questionInputs[i].value.trim();
      const answer = answerInputs[i].value.trim();
      if (!question) {
        return { ok: false, message: `请填写第 ${i + 1} 个安全问题。`, input: questionInputs[i] };
      }
      if (!answer) {
        return { ok: false, message: `请填写第 ${i + 1} 个安全问题的答案。`, input: answerInputs[i] };
      }
      if ([...answer].length > 120) {
        return { ok: false, message: `第 ${i + 1} 个答案过长（最多 120 个字符）。`, input: answerInputs[i] };
      }
      questions.push({ question, answer });
    }
    const highSecurityEnabled = highSecurity.checked;
    const waitEnabled = waitToggle.checked && !highSecurityEnabled;
    let minDays = 365;
    if (waitEnabled) {
      const raw = String(waitDays.value ?? '').trim();
      const days = Number(raw);
      if (!Number.isInteger(days) || days < 1) {
        return { ok: false, message: '等待天数需为 1 以上的整数。', input: waitDays };
      }
      minDays = days;
    }
    return {
      ok: true,
      enabled: true,
      config: {
        questions,
        highSecurity: highSecurityEnabled,
        forceUnlock: !highSecurityEnabled && forceToggle.checked,
        wait: waitEnabled ? { enabled: true, minDays } : { enabled: false },
      },
    };
  };
  return { el, enable, validate };
}

function openUnlockModal(info) {
  let success = false;
  let closed = false;
  let view = 'password';
  let recoveryInfoCache = null;
  let pollTimer = null;
  let countdownNodes = null;
  const password = h('input', {
    type: 'password',
    placeholder: '输入保险箱密码',
    autocomplete: 'current-password',
  });
  const body = h('div', { class: 'unlock-modal-body' });
  let api;

  const stopPoll = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const footerButton = (label, cls, onClick) => {
    const btn = h('button', { class: cls, type: 'button' }, label);
    btn.addEventListener('click', async () => {
      try {
        await onClick(btn);
      } catch (err) {
        toast(err.message || String(err), { type: 'error' });
      }
    });
    return btn;
  };

  const setFooter = (buttons) => {
    setHTML(api.footer, '');
    for (const btn of buttons) api.footer.appendChild(btn);
  };

  const finishUnlock = (workspace) => {
    success = true;
    state.vaultLocked = false;
    stopPoll();
    applyWorkspace(workspace);
    api.close();
  };

  const loadRecoveryInfo = async () => {
    try {
      const res = await bridge.recoveryInfo();
      if (!res || res.error) return { available: false, reason: 'device-unavailable', pending: null };
      return res;
    } catch (_) {
      return { available: false, reason: 'device-unavailable', pending: null };
    }
  };

  const unlockWithPassword = async (button) => {
    const value = password.value;
    if (!value) {
      setText(errorNode, '请输入密码');
      password.focus();
      return;
    }
    setText(errorNode, '');
    if (button) {
      button.disabled = true;
      setText(button, '解锁中…');
    }
    const result = await bridge.unlockVault(value);
    if (button) {
      button.disabled = false;
      setText(button, '解锁');
    }
    if (result && result.error) {
      setText(
        errorNode,
        result.error === 'bad-password' || /unable|bad decrypt|authenticate/i.test(result.message || '')
          ? '密码不正确，或保险箱文件已损坏。'
          : result.message || '解锁失败'
      );
      password.select();
      return;
    }
    finishUnlock(result);
  };
  const errorNode = h('div', { class: 'form-error' });

  password.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && view === 'password') unlockWithPassword(null);
  });

  const updatePendingPanel = (infoRes) => {
    const pending = infoRes && infoRes.pending;
    if (!pending || !countdownNodes) return;
    const mature = pending.matured === true || Number(pending.remainingMs) <= 0;
    setText(countdownNodes.title, pending.mode === 'wait' ? '等待找回倒数' : '延迟打开倒数');
    countdownNodes.progress.max = Math.max(1, Number(pending.totalMs) || 1);
    countdownNodes.progress.value = Math.max(
      0,
      Math.min(Number(pending.totalMs) || 1, Number(pending.elapsedMs) || 0)
    );
    setText(
      countdownNodes.elapsed,
      `已累计 ${recoveryDurationSource(pending.elapsedMs)} / ${recoveryDurationSource(pending.totalMs)}`
    );
    if (mature) {
      setText(countdownNodes.remaining, '倒数已完成，可以解锁保险箱。');
      countdownNodes.completeBtn.disabled = false;
      setText(countdownNodes.completeBtn, '解锁保险箱');
    } else {
      setText(countdownNodes.remaining, `还需等待 ${recoveryDurationSource(pending.remainingMs)}`);
      countdownNodes.completeBtn.disabled = true;
      setText(countdownNodes.completeBtn, '倒数完成后解锁');
    }
  };

  const buildPendingPanel = (infoRes) => {
    const pending = infoRes.pending;
    const title = h('h3');
    const elapsed = h('div', { class: 'recovery-meta' });
    const progress = h('progress', {
      class: 'recovery-progress',
      max: String(Math.max(1, Number(pending.totalMs) || 1)),
      value: String(Math.max(0, Math.min(Number(pending.totalMs) || 0, Number(pending.elapsedMs) || 0))),
    });
    const remaining = h('div', { class: 'recovery-count recovery-remaining' });
    const note = h(
      'p',
      { class: 'recovery-meta' },
      '倒计时功能需联网验证时钟，若纯断网环境，则仅累积软件运行时间为解锁依据。',
      ' ',
      '正常密码解锁或取消会终止倒数。'
    );
    const panelError = h('div', { class: 'form-error' });
    const completeBtn = h('button', { class: 'btn-primary', type: 'button' }, '倒数完成后解锁');
    const cancelBtn = h('button', { class: 'btn-secondary', type: 'button' }, '取消倒数');
    completeBtn.addEventListener('click', async () => {
      completeBtn.disabled = true;
      setText(panelError, '');
      const result = await bridge.recoveryCompletePending();
      if (closed) {
        if (result && result.unlocked) bridge.lockVault('manual').catch(() => {});
        return;
      }
      if (result && result.error) {
        setText(panelError, result.message || '解锁失败');
        completeBtn.disabled = false;
        return;
      }
      if (result && result.ok && result.unlocked && result.workspace) {
        finishUnlock(result.workspace);
        return;
      }
      setText(panelError, (result && result.message) || '倒数尚未完成。');
      if (result && (result.code === 'no-pending' || result.code === 'pending-invalid')) {
        stopPoll();
        const fresh = await loadRecoveryInfo();
        if (!closed && view === 'recovery') renderRecoveryView(fresh);
        return;
      }
      completeBtn.disabled = false;
    });
    cancelBtn.addEventListener('click', async () => {
      cancelBtn.disabled = true;
      const result = await bridge.recoveryCancelPending();
      if (result && result.error) {
        setText(panelError, result.message || '取消失败');
        cancelBtn.disabled = false;
        return;
      }
      stopPoll();
      const fresh = result && result.info ? result.info : await loadRecoveryInfo();
      if (!closed && view === 'recovery') renderRecoveryView(fresh);
    });
    const panel = h(
      'div',
      { class: 'recovery-pending' },
      title,
      elapsed,
      progress,
      remaining,
      note,
      panelError,
      h('div', { class: 'recovery-actions' }, completeBtn, cancelBtn)
    );
    countdownNodes = { title, progress, elapsed, remaining, completeBtn, error: panelError };
    return panel;
  };

  const startPoll = () => {
    if (pollTimer || closed) return;
    pollTimer = setInterval(async () => {
      if (closed || view !== 'recovery') {
        stopPoll();
        return;
      }
      let infoRes;
      try {
        infoRes = await bridge.recoveryInfo();
      } catch (_) {
        return;
      }
      if (closed || view !== 'recovery' || !infoRes || infoRes.error) return;
      recoveryInfoCache = infoRes;
      if (!infoRes.pending) {
        stopPoll();
        renderRecoveryView(infoRes);
        return;
      }
      updatePendingPanel(infoRes);
    }, 1000);
  };

  const renderConfiguredRecovery = (infoRes) => {
    const answers = [];
    const feedback = h('div', { class: 'form-error recovery-feedback' });
    let retryTimerId = null;
    const buttons = [];

    body.appendChild(
      h(
        'p',
        { class: 'form-hint recovery-intro' },
        '回答创建保险箱时设置的 3 个安全问题。验证完全在本机完成，不会上传答案。'
      )
    );
    if (infoRes.highSecurity === true) {
      body.appendChild(
        h(
          'div',
          { class: 'recovery-panel recovery-high-note' },
          h('h4', null, '高安全模式已启用'),
          h(
            'p',
            null,
            '验证答案与完成找回前会要求 Windows Hello（PIN / 指纹 / 人脸）二次确认；免回答等待已禁用。'
          )
        )
      );
    }
    (infoRes.questions || []).slice(0, 3).forEach((question, index) => {
      const input = h('input', {
        type: 'password',
        autocomplete: 'off',
        maxlength: '120',
        placeholder: '填写答案',
        'data-recovery-answer': String(index),
      });
      answers.push(input);
      const label = h(
        'label',
        null,
        h('span', { class: 'recovery-question-index' }, `问题 ${index + 1}`)
      );
      appendPlainText(label, question);
      body.appendChild(
        h('div', { class: 'form-field recovery-answer-row' }, label, input)
      );
    });

    const setBusy = (busy) => {
      for (const btn of buttons) btn.disabled = busy === true;
    };
    const lockForRetry = (ms, message) => {
      setBusy(true);
      if (retryTimerId) clearTimeout(retryTimerId);
      retryTimerId = setTimeout(() => {
        retryTimerId = null;
        if (!closed && view === 'recovery') setBusy(false);
      }, Math.max(0, Number(ms) || 0) + 200);
      if (message) setText(feedback, message);
    };
    const collectAnswers = () => {
      const list = answers.map((input) => input.value.trim());
      const missing = list.findIndex((value) => !value);
      if (missing >= 0) {
        setText(feedback, '请填写 3 个安全问题的答案。');
        answers[missing].focus();
        return null;
      }
      return list;
    };
    const handleFailure = async (result, fallback) => {
      let text = (result && result.message) || fallback;
      if (result && result.code === 'bad-answers') {
        text =
          Number(result.retryAfterMs) > 0
            ? `答案不正确。请在${recoveryDurationSource(result.retryAfterMs)}后再试。`
            : '答案不正确，请检查后重试。';
      } else if (result && result.code === 'rate-limited' && Number(result.retryAfterMs) > 0) {
        text = `尝试次数过多，请在${recoveryDurationSource(result.retryAfterMs)}后再试。`;
      } else if (result && result.code === 'invalid-answers') {
        text = '请填写 3 个安全问题的答案。';
      } else if (result && result.code === 'wait-disabled') {
        text = '这个保险箱没有启用“不回答安全问题、等待后打开”。';
      } else if (result && result.code === 'hello-canceled') {
        text = 'Windows Hello 二次确认未通过或已取消。';
      } else if (result && result.code === 'hello-unavailable') {
        text = 'Windows Hello 二次确认不可用，无法继续高安全找回。';
      }
      setText(feedback, text);
      if (result && Number(result.retryAfterMs) > 0) {
        lockForRetry(result.retryAfterMs, '');
        return;
      }
      if (
        result &&
        ['not-configured', 'device-mismatch', 'device-unavailable', 'corrupt', 'wait-disabled'].includes(result.code)
      ) {
        stopPoll();
        const fresh = await loadRecoveryInfo();
        if (!closed && view === 'recovery') renderRecoveryView(fresh);
        return;
      }
      setBusy(false);
    };

    const btnImmediate = h('button', { class: 'btn-primary', type: 'button' }, '验证并立即打开');
    buttons.push(btnImmediate);
    btnImmediate.addEventListener('click', async () => {
      setText(feedback, '');
      const list = collectAnswers();
      if (!list) return;
      setBusy(true);
      setText(btnImmediate, '验证中…');
      const result = await bridge.recoveryVerifyAnswers({ answers: list });
      if (closed) {
        if (result && result.unlocked) bridge.lockVault('manual').catch(() => {});
        return;
      }
      if (result && !result.error && result.ok) {
        if (result.unlocked && result.workspace) {
          finishUnlock(result.workspace);
          return;
        }
        if (result.pending) {
          recoveryInfoCache = result.info || (await loadRecoveryInfo());
          renderRecoveryView(recoveryInfoCache);
          return;
        }
      }
      setText(btnImmediate, '验证并立即打开');
      await handleFailure(result, '验证失败，请重试。');
    });

    const delayAmount = h('input', {
      type: 'number',
      min: '1',
      step: '1',
      value: '10',
      'data-recovery-delay-amount': '1',
      'aria-label': '倒数数量',
    });
    const delayUnit = h(
      'select',
      { 'data-recovery-delay-unit': '1', 'aria-label': '倒数单位' },
      h('option', { value: 'minutes' }, '分钟'),
      h('option', { value: 'hours' }, '小时'),
      h('option', { value: 'days' }, '天')
    );
    delayUnit.value = 'minutes';
    const btnDelay = h('button', { class: 'btn-secondary', type: 'button' }, '验证并开始倒数');
    buttons.push(btnDelay);
    btnDelay.addEventListener('click', async () => {
      setText(feedback, '');
      const list = collectAnswers();
      if (!list) return;
      const amount = Number(String(delayAmount.value ?? '').trim());
      if (!Number.isInteger(amount) || amount < 1) {
        setText(feedback, '请填写正整数作为倒数时长。');
        delayAmount.focus();
        return;
      }
      setBusy(true);
      setText(btnDelay, '验证中…');
      const result = await bridge.recoveryVerifyAnswers({
        answers: list,
        delay: { amount, unit: delayUnit.value },
      });
      if (closed) {
        if (result && result.pending) bridge.recoveryCancelPending().catch(() => {});
        if (result && result.unlocked) bridge.lockVault('manual').catch(() => {});
        return;
      }
      if (result && !result.error && result.ok && result.pending) {
        recoveryInfoCache = result.info || (await loadRecoveryInfo());
        renderRecoveryView(recoveryInfoCache);
        return;
      }
      setText(btnDelay, '验证并开始倒数');
      await handleFailure(result, '验证失败，请重试。');
    });

    let waitBlock = null;
    if (infoRes.wait?.enabled || infoRes.forceUnlock) {
      const minDays = Math.max(1, Number(infoRes.wait?.minDays) || 365);
      const forceDays = Math.max(1, Number(infoRes.forceDays) || 365);
      const waitDays = h('input', {
        type: 'number',
        min: String(minDays),
        step: '1',
        value: String(minDays),
        'data-recovery-wait-start': '1',
        'aria-label': '等待天数',
      });
      const runWait = async (days, source, button, idleLabel) => {
        setText(feedback, '');
        if (!Number.isInteger(days) || days < 1) {
          setText(feedback, '等待天数必须是正整数。');
          waitDays.focus();
          return;
        }
        setBusy(true);
        setText(button, '启动中…');
        const result = await bridge.recoveryStartWait({ days, source });
        if (closed) {
          if (result && result.ok) bridge.recoveryCancelPending().catch(() => {});
          return;
        }
        if (result && !result.error && result.ok && result.pending) {
          recoveryInfoCache = result.info || (await loadRecoveryInfo());
          renderRecoveryView(recoveryInfoCache);
          return;
        }
        setText(button, idleLabel);
        await handleFailure(result, '无法开始等待倒数。');
      };
      const btnWait = infoRes.wait?.enabled
        ? h('button', { class: 'btn-secondary', type: 'button' }, '开始等待倒数')
        : null;
      if (btnWait) {
        buttons.push(btnWait);
        btnWait.addEventListener('click', () =>
          runWait(Number(String(waitDays.value ?? '').trim()), 'custom', btnWait, '开始等待倒数')
        );
      }
      const forceBlocked = infoRes.wait?.enabled === true && minDays < forceDays;
      const btnForce = infoRes.forceUnlock
        ? h(
            'button',
            { class: 'btn-secondary', type: 'button', disabled: forceBlocked },
            `忘记密码，强制解锁（等待 ${forceDays} 天）`
          )
        : null;
      if (btnForce) {
        buttons.push(btnForce);
        btnForce.addEventListener('click', () =>
          runWait(forceDays, 'force', btnForce, '忘记密码，强制解锁')
        );
      }
      waitBlock = h(
        'div',
        { class: 'recovery-panel' },
        h('h4', null, '不回答安全问题，等待后打开'),
        h(
          'p',
          null,
          '倒计时功能需联网验证时钟，若纯断网环境，则仅累积软件运行时间为解锁依据。'
        ),
        btnWait
          ? h(
              'div',
              { class: 'recovery-wait-launch' },
              h(
                'div',
                { class: 'form-field' },
                h('label', null, `等待天数（至少 ${minDays} 天）`),
                waitDays
              ),
              btnWait
            )
          : null,
        btnForce ? h('div', { class: 'recovery-wait-launch' }, btnForce) : null,
        forceBlocked
          ? h('p', null, '自定义等待已短于 365 天，因此 365 天强制解锁不可选。')
          : null
      );
    }

    body.appendChild(feedback);
    body.appendChild(h('div', { class: 'recovery-actions' }, btnImmediate));
    body.appendChild(
      h(
        'div',
        { class: 'recovery-panel' },
        h('h4', null, '回答正确后延迟打开'),
        h('p', null, '验证答案正确后不立即打开，而是按你选择的时长开始倒数；倒数完成后才可解锁。'),
        h(
          'div',
          { class: 'recovery-delay-row' },
          h('div', { class: 'form-field' }, h('label', null, '数量'), delayAmount),
          h('div', { class: 'form-field' }, h('label', null, '单位'), delayUnit),
          btnDelay
        )
      )
    );
    if (waitBlock) body.appendChild(waitBlock);
    if (Number(infoRes.retryAfterMs) > 0) {
      lockForRetry(
        infoRes.retryAfterMs,
        `尝试次数过多，请在${recoveryDurationSource(infoRes.retryAfterMs)}后再试。`
      );
    }
    setTimeout(() => {
      if (!closed && view === 'recovery' && answers[0] && !answers[0].disabled) answers[0].focus();
    }, 40);
  };

  const renderRecoveryView = (infoRes) => {
    view = 'recovery';
    countdownNodes = null;
    recoveryInfoCache = infoRes;
    setHTML(body, '');
    if (api && api.modal) api.modal.className = 'modal unlock-recovery';
    if (infoRes && infoRes.pending) {
      stopPoll();
      body.appendChild(buildPendingPanel(infoRes));
      updatePendingPanel(infoRes);
      startPoll();
      setFooter([
        footerButton('返回密码解锁', 'btn-secondary', backToPassword),
        footerButton('关闭', 'btn-secondary', () => api.close()),
      ]);
      return;
    }
    stopPoll();
    if (!infoRes || infoRes.available !== true) {
      const reason = (infoRes && infoRes.reason) || 'not-configured';
      body.appendChild(h('div', { class: 'recovery-reason' }, recoveryReasonMessage(reason)));
      body.appendChild(
        h(
          'div',
          { class: 'form-hint' },
          '保险箱密码仍然有效；本机系统加密或找回信息不可用不会影响密码解锁，也不会降低正文的加密强度。'
        )
      );
      setFooter([
        footerButton('返回密码解锁', 'btn-secondary', backToPassword),
        footerButton('关闭', 'btn-secondary', () => api.close()),
      ]);
      return;
    }
    renderConfiguredRecovery(infoRes);
    setFooter([
      footerButton('返回密码解锁', 'btn-secondary', backToPassword),
      footerButton('关闭', 'btn-secondary', () => api.close()),
    ]);
  };

  const openRecoveryView = async () => {
    stopPoll();
    const res = await loadRecoveryInfo();
    if (closed) return;
    renderRecoveryView(res);
  };

  function backToPassword() {
    stopPoll();
    countdownNodes = null;
    renderPasswordView();
  }

  function renderPasswordView() {
    view = 'password';
    countdownNodes = null;
    stopPoll();
    setHTML(body, '');
    setText(errorNode, '');
    if (api && api.modal) api.modal.className = 'modal narrow';
    const softKeyBtn = h('button', { class: 'mini-btn sk-open-btn', type: 'button' }, '软键盘');
    softKeyBtn.addEventListener('click', () => openSecureKeyboard(password));
    body.appendChild(
      h(
        'div',
        { class: 'form-field' },
        h('label', null, '密码'),
        h('div', { class: 'password-input-row' }, password, attachPasswordEye(password), softKeyBtn)
      )
    );
    body.appendChild(
      h(
        'div',
        { class: 'form-hint' },
        '密码不会保存在任何地方。若在创建时设置了安全问题，可通过“忘记密码”在本机找回。'
      )
    );
    const blockedLine = h('div', { class: 'form-hint' });
    body.appendChild(blockedLine);
    const showBlocked = (infoRes) => {
      const count = Number(infoRes?.blockedAttempts) || 0;
      if (count > 0) setText(blockedLine, `本机已拦截 ${count} 次对保险箱的读取尝试`);
    };
    if (recoveryInfoCache) showBlocked(recoveryInfoCache);
    else
      loadRecoveryInfo().then((res) => {
        if (!closed && view === 'password') showBlocked(res);
      });
    body.appendChild(errorNode);
    setFooter([
      footerButton('忘记密码？', 'btn-secondary recovery-link', () => openRecoveryView()),
      footerButton('取消', 'btn-secondary', () => api.close()),
      footerButton('解锁', 'btn-primary', (btn) => unlockWithPassword(btn)),
    ]);
    setTimeout(() => {
      if (!closed && view === 'password') password.focus();
    }, 30);
  }

  api = openModal({
    title: '解锁保险箱',
    subtitle: info?.name ? `《${info.name}》` : '加密工作区',
    body,
    width: 'narrow',
    actions: [{ label: '取消', onClick: () => api.close() }],
    onClose: () => {
      closed = true;
      stopPoll();
      closeSecureKeyboard();
      state.pendingVault = null;
      if (!success && !state.workspace) {
        renderWelcome();
      }
    },
  });
  renderPasswordView();
}

function openCreateWorkspaceModal(initialMode = 'normal', presetParentPath = null) {
  let mode = initialMode === 'vault' || initialMode === 'filevault' ? initialMode : 'normal';
  const name = h('input', {
    type: 'text',
    placeholder: '例如：费旅房费单',
    autocomplete: 'off',
  });
  const password = h('input', { type: 'password', placeholder: '至少 8 个字符' });
  const confirm = h('input', { type: 'password', placeholder: '再输入一次密码' });
  const normal = h(
    'label',
    { class: `radio-card${mode === 'normal' ? ' selected' : ''}` },
    h('input', { type: 'radio', name: 'ws-mode', value: 'normal', checked: mode === 'normal' }),
    h(
      'span',
      null,
      h('strong', null, '普通文件夹'),
      h('small', null, '文档以普通 Markdown 保存，便于外部编辑与备份')
    )
  );
  const vault = h(
    'label',
    { class: `radio-card${mode === 'vault' ? ' selected' : ''}` },
    h('input', { type: 'radio', name: 'ws-mode', value: 'vault', checked: mode === 'vault' }),
    h(
      'span',
      null,
      h('strong', null, '加密文档保险箱'),
      h('small', null, '文档集 + AES-256-GCM 加密，可同时保存任意文件')
    )
  );
  const fileVault = h(
    'label',
    { class: `radio-card${mode === 'filevault' ? ' selected' : ''}` },
    h('input', { type: 'radio', name: 'ws-mode', value: 'filevault', checked: mode === 'filevault' }),
    h(
      'span',
      null,
      h('strong', null, '私人文件保险箱'),
      h('small', null, '不创建文档，专存视频、游戏与任意文件')
    )
  );
  const passwordKeyBtn = h('button', { class: 'mini-btn sk-open-btn', type: 'button' }, '软键盘');
  passwordKeyBtn.addEventListener('click', () => openSecureKeyboard(password));
  const confirmKeyBtn = h('button', { class: 'mini-btn sk-open-btn', type: 'button' }, '软键盘');
  confirmKeyBtn.addEventListener('click', () => openSecureKeyboard(confirm));
  const passwordEye = attachPasswordEye(password);
  const confirmEye = attachPasswordEye(confirm);
  const confirmHint = h('div', { class: 'form-hint form-error-inline', hidden: true });
  const syncPasswordMatch = () => {
    const mismatch = Boolean(confirm.value) && password.value !== confirm.value;
    confirmHint.hidden = !mismatch;
    setText(confirmHint, mismatch ? '两次输入的密码不一致' : '');
    confirm.classList.toggle('input-invalid', mismatch);
  };
  password.addEventListener('input', syncPasswordMatch);
  confirm.addEventListener('input', syncPasswordMatch);
  const passwordBlock = h(
    'div',
    null,
    h(
      'div',
      { class: 'form-field' },
      h('label', null, '保险箱密码'),
      h('div', { class: 'password-input-row' }, password, passwordEye, passwordKeyBtn)
    ),
    h(
      'div',
      { class: 'form-field' },
      h('label', null, '确认密码'),
      h('div', { class: 'password-input-row' }, confirm, confirmEye, confirmKeyBtn),
      confirmHint
    ),
    h(
      'div',
      { class: 'form-hint' },
      '密码至少 8 个字符（建议 12 位以上，并同时包含字母、数字和符号），请妥善记住密码。下方的密码找回是可选项，不会削弱正文加密。'
    ),
    h(
      'div',
      { class: 'forgot-notes' },
      h('strong', { class: 'forgot-notes-title' }, '关于密码与找回'),
      h(
        'p',
        null,
        '墨Co不保存你的密码，也无法从服务器帮你找回。请把密码记在自己信得过的地方。备份是可选建议，不会自动复制文件，也不影响正常保存和解锁；需要时请手动备份。'
      ),
      h(
        'p',
        null,
        '如需预防遗忘，可在下方同时配置安全问题与找回方式：答对可立即打开，也可选择延迟打开；不回答答案时，还可设置为等待指定天数后打开。找回仅限本机与当前 Windows 账户，更换电脑不可用；卸载或删除应用目录后倒数会从头计算，不需要时请关闭。'
      ),
      h(
        'p',
        null,
        '如需更严格，可开启高安全模式：禁用免回答等待，并在打开前要求 Windows Hello（PIN / 指纹 / 人脸）二次确认。请注意：若电脑已被木马控制或被远程控制，本地锁定无法阻止；建议按需保留额外备份。'
      )
    )
  );
  const recoveryForm = createRecoveryForm({ initial: null, showEnableToggle: true, enabledDefault: false });
  passwordBlock.appendChild(recoveryForm.el);
  passwordBlock.hidden = mode === 'normal';
  const error = h('div', { class: 'form-error' });
  const nameLabel = h('label', null, mode === 'filevault' ? '保险箱名称' : '文档集名称');
  const modeHint = h('div', { class: 'form-hint' });
  const updateMode = (next) => {
    mode = next;
    normal.classList.toggle('selected', mode === 'normal');
    vault.classList.toggle('selected', mode === 'vault');
    fileVault.classList.toggle('selected', mode === 'filevault');
    passwordBlock.hidden = mode === 'normal';
    setText(nameLabel, mode === 'filevault' ? '保险箱名称' : '文档集名称');
    setText(
      modeHint,
      mode === 'filevault'
        ? '私人文件保险箱不创建文档，专门用来保存视频、游戏、压缩包与其它任意文件；所有文件按块流式加密，不限制常见大小，支持文件夹与进度/取消。'
        : mode === 'vault'
          ? '加密保险箱会在磁盘上只留下密文对象；文件夹名称仍可能泄露文档集名称。'
          : '普通文件夹中的正文可直接用其它编辑器打开，但无法阻止其它程序读取。'
    );
    if (mode !== 'normal') setTimeout(() => password.focus(), 30);
  };
  updateMode(mode);
  normal.querySelector('input').addEventListener('change', () => updateMode('normal'));
  vault.querySelector('input').addEventListener('change', () => updateMode('vault'));
  fileVault.querySelector('input').addEventListener('change', () => updateMode('filevault'));
  const body = h(
    'div',
    null,
    h('div', { class: 'form-field' }, nameLabel, name),
    h('div', { class: 'form-field' }, h('label', null, '工作区类型'), h('div', { class: 'radio-row' }, normal, vault, fileVault)),
    passwordBlock,
    modeHint,
    error
  );
  let api;
  let busy = false;
  let closed = false;
  const create = async (button) => {
    if (busy) return;
    setText(error, '');
    const title = name.value.trim();
    if (!title) {
      setText(error, '请填写文档集名称');
      name.focus();
      return;
    }
    if (/[\\/\u0000]/.test(title) || title === '.' || title === '..') {
      setText(error, '文档集名称不能包含路径分隔符或控制字符');
      name.focus();
      return;
    }
    let recoveryConfig = null;
    if (mode !== 'normal') {
      if (password.value.trim().length < 8) {
        setText(error, '保险箱密码至少 8 个字符，建议 12 位以上');
        password.focus();
        return;
      }
      if (password.value !== confirm.value) {
        setText(error, '两次输入的密码不一致');
        confirm.focus();
        return;
      }
      const checked = recoveryForm.validate();
      if (!checked.ok) {
        setText(error, checked.message);
        checked.input?.focus();
        return;
      }
      recoveryConfig = checked.config;
    }
    busy = true;
    button.disabled = true;
    setText(button, '创建中…');
    const modalClose = api.modal.querySelector('.modal-close');
    if (modalClose) modalClose.hidden = true;
    const payload = {
      mode: mode === 'filevault' ? 'vault' : mode,
      fileOnly: mode === 'filevault',
      name: title,
      password: mode !== 'normal' ? password.value : undefined,
    };
    if (presetParentPath) payload.parentPath = presetParentPath;
    if (mode !== 'normal' && recoveryConfig) payload.recovery = recoveryConfig;
    const result = await bridge.createWorkspace(payload);
    busy = false;
    if (modalClose) modalClose.hidden = false;
    if (closed) return;
    button.disabled = false;
    setText(button, '创建文档集');
    if (result.canceled) return;
    if (result.error) {
      setText(error, result.message || '创建失败');
      return;
    }
    api.close();
    applyWorkspace(result);
    if (mode === 'filevault') toast('私人文件保险箱已创建', { type: 'success' });
    else toast(mode === 'vault' ? '加密保险箱已创建' : '文档集已创建', { type: 'success' });
  };
  api = openModal({
    title: '新建文档集',
    subtitle: '空白文档集包含一页扉页和一份默认资料文档；私人文件保险箱不创建文档。',
    body,
    width: 'wide',
    actions: [
      {
        label: '取消',
        onClick: () => {
          if (!busy) api.close();
        },
      },
      { label: '创建文档集', primary: true, onClick: (_api, button) => create(button) },
    ],
    onClose: () => {
      closed = true;
      closeSecureKeyboard();
    },
  });
  setTimeout(() => name.focus(), 40);
}


function openCreateDocumentModal() {
  const name = h('input', {
    type: 'text',
    placeholder: '例如：费旅房费单',
    autocomplete: 'off',
  });
  const error = h('div', { class: 'form-error' });
  let api;
  const create = async (button) => {
    const title = name.value.trim();
    if (!title) {
      setText(error, '请填写文档名称');
      name.focus();
      return;
    }
    if (/[\\/\u0000]/.test(title) || title === '.' || title === '..') {
      setText(error, '文档名称不能包含路径分隔符或控制字符');
      name.focus();
      return;
    }
    if (button) button.disabled = true;
    const result = await bridge.createWorkspace({ mode: 'document', name: title });
    if (button) button.disabled = false;
    if (result.canceled) return;
    if (result.error) {
      setText(error, result.message || '创建失败');
      return;
    }
    api.close();
    applyWorkspace(result);
    toast('文档已创建', { type: 'success', duration: 2200 });
  };
  name.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') create();
  });
  api = openModal({
    title: '新建文档',
    subtitle: '会在所选位置下建立 MoCoWord/文档名 文件夹，并放入文档、资料、便签与注解。',
    body: h(
      'div',
      null,
      h('div', { class: 'form-field' }, h('label', null, '文档名称'), name),
      h('div', { class: 'form-hint' }, '创建时会让你选择保存位置。'),
      error
    ),
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '创建', primary: true, onClick: (_api, button) => create(button) },
    ],
  });
  setTimeout(() => name.focus(), 40);
}

async function openRecoverySettingsModal() {
  if (!state.workspace || state.workspace.type !== 'vault') {
    toast('只有加密保险箱可以设置密码找回', { type: 'error' });
    return;
  }
  const info = await bridge.recoveryInfo();
  if (!info || info.error) {
    toast((info && info.message) || '无法读取密码找回设置', { type: 'error' });
    return;
  }
  if (!info.supported) {
    let noticeApi;
    noticeApi = openModal({
      title: '密码找回设置',
      subtitle: state.workspace.name || '加密保险箱',
      body: h(
        'div',
        null,
        h(
          'div',
          { class: 'recovery-reason' },
          recoveryReasonMessage(info.reason === 'ok' ? 'device-unavailable' : info.reason)
        ),
        h(
          'div',
          { class: 'form-hint' },
          '仍然可以使用密码解锁；密码找回不会降低正文的加密强度。'
        )
      ),
      actions: [{ label: '关闭', primary: true, onClick: () => noticeApi.close() }],
    });
    return;
  }
  const form = createRecoveryForm({
    initial: info.available ? info : null,
    showEnableToggle: false,
  });
  const error = h('div', { class: 'form-error' });
  const configured = info.available === true;
  const statusText = configured
    ? info.highSecurity === true
      ? '当前已启用：3 个安全问题，高安全模式（需 Windows Hello 二次确认，免回答等待已禁用）。'
      : info.wait?.enabled
        ? `当前已启用：3 个安全问题，可免回答等待 ${info.wait.minDays}–${info.wait.maxDays} 天。`
        : '当前已启用：3 个安全问题，未开启免回答等待。'
    : '当前未启用密码找回。';
  const bodyNode = h(
    'div',
    null,
    h(
      'div',
      { class: 'recovery-panel recovery-status-box' },
      h('p', { class: 'recovery-status-line' }, statusText),
      h(
        'p',
        null,
        configured
          ? '答案不会显示；修改或保存时需重新填写 3 个答案。保存后会替换旧设置并清除进行中的倒数。'
          : '填写 3 个安全问题并保存后生效；保存本身不会启动任何倒数。'
      )
    ),
    form.el,
    h(
      'div',
      { class: 'form-hint' },
      '找回信息绑定当前电脑与 Windows 账户，复制到其它电脑或账户无法使用；纯本地软件无法防御拥有相同账户权限的恶意程序或调试器，请同时启用系统账户密码与杀毒软件。'
    ),
    error
  );
  let api;

  const save = async (button) => {
    setText(error, '');
    const checked = form.validate();
    if (!checked.ok) {
      setText(error, checked.message);
      checked.input?.focus();
      return;
    }
    const actionLabel = configured ? '保存找回设置' : '启用密码找回';
    button.disabled = true;
    setText(button, '保存中…');
    const result = await bridge.recoveryConfigure({ ...checked.config, enabled: true });
    button.disabled = false;
    setText(button, actionLabel);
    if (result && result.error) {
      setText(error, result.message || '保存失败');
      return;
    }
    if (!result || !result.ok) {
      setText(error, (result && result.message) || '保存失败');
      return;
    }
    api.close();
    toast(configured ? '密码找回设置已更新' : '密码找回已启用', { type: 'success' });
    renderSecurity();
  };

  const remove = async () => {
    const ok = await confirmModal({
      title: '移除密码找回设置？',
      message: '移除后，忘记密码时无法再通过安全问题或等待找回；已有密码不会改变。',
      confirmText: '移除找回设置',
      danger: true,
    });
    if (!ok) return;
    setText(error, '');
    const result = await bridge.recoveryConfigure({ enabled: false });
    if (result && result.error) {
      setText(error, result.message || '移除失败');
      return;
    }
    if (!result || !result.ok) {
      setText(error, (result && result.message) || '移除失败');
      return;
    }
    api.close();
    toast('已移除密码找回设置', { type: 'success' });
    renderSecurity();
  };

  const actions = [];
  if (configured) {
    actions.push({ label: '移除找回设置', danger: true, onClick: remove });
  }
  actions.push({ label: '取消', onClick: () => api.close() });
  actions.push({
    label: configured ? '保存找回设置' : '启用密码找回',
    primary: true,
    onClick: (_api, button) => save(button),
  });
  api = openModal({
    title: '密码找回设置',
    subtitle: state.workspace.name || '加密保险箱',
    body: bodyNode,
    width: 'wide',
    actions,
  });
}

let activeVaultFilesRefresh = null;

function vaultFileCategoryLabel(category) {
  switch (category) {
    case 'text':
      return '文本';
    case 'image':
      return '图片';
    case 'audio':
      return '音频';
    case 'video':
      return '视频';
    case 'archive':
      return '压缩包';
    case 'pdf':
      return 'PDF';
    case 'office':
      return '文档';
    default:
      return '文件';
  }
}

function openVaultFilesModal() {
  if (!state.workspace || state.workspace.type !== 'vault') {
    toast('只有加密保险箱可以保存文件', { type: 'error' });
    return;
  }
  if (state.vaultLocked) return;
  const readOnly = state.readOnly === true;
  const error = h('div', { class: 'form-error vault-files-error' });
  const summary = h('div', { class: 'vault-files-summary' }, '读取中…');
  const list = h('div', { class: 'vault-files-list' });
  const addBtn = h('button', { class: 'btn-primary', type: 'button' }, '添加任意文件…');
  const folderBtn = h('button', { class: 'btn-secondary vault-files-add-folder', type: 'button' }, '添加文件夹…');
  const exportAllBtn = h('button', { class: 'mini-btn vault-files-export-all', type: 'button' }, '导出全部…');
  if (readOnly) addBtn.hidden = true;
  if (readOnly) folderBtn.hidden = true;
  exportAllBtn.disabled = true;
  const dropHint = readOnly
    ? '只读备份：可以查看并另存为明文副本，不能添加或移除文件。'
    : '把任意文件拖到这里，或点击“添加任意文件… / 添加文件夹…”。文件夹会递归保留目录结构；任何类型都原样加密保存，不会进入正文、资料或文档树。';
  const dropZone = h(
    'div',
    { class: 'vault-files-drop', tabindex: '0' },
    h('strong', null, readOnly ? '只读查看' : '拖放任意文件到这里'),
    h('small', null, dropHint)
  );
  const progressLabel = h('div', { class: 'vault-files-progress-label' });
  const progressFill = h('i');
  const progressCancelBtn = h('button', { class: 'mini-btn vault-files-cancel-job', type: 'button' }, '取消');
  const progressBox = h(
    'div',
    { class: 'vault-files-progress', hidden: true },
    progressLabel,
    h('div', { class: 'vault-files-progress-bar' }, progressFill),
    progressCancelBtn
  );
  let currentJob = null;
  let busy = false;
  let fileCount = 0;
  const updateToolbarState = () => {
    addBtn.disabled = busy;
    folderBtn.disabled = busy;
    exportAllBtn.disabled = busy || fileCount === 0;
    progressBox.hidden = !busy;
    if (!busy) {
      progressFill.style.width = '0%';
      progressLabel.textContent = '';
    }
  };
  const formatProgressLabel = (p) => {
    const fileIndex = Math.max(1, Number(p.fileIndex) || 1);
    const count = Math.max(fileIndex, Number(p.fileCount) || 1);
    const pct = p.totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((Number(p.processedBytes) || 0) / p.totalBytes * 100))) : 0;
    const template = tr(
      p.phase === 'export'
        ? '正在导出 {0}/{1}：{2}（{3}%）'
        : '正在加密存入 {0}/{1}：{2}（{3}%）'
    );
    return String(template)
      .replace('{0}', String(fileIndex))
      .replace('{1}', String(count))
      .replace('{2}', String(p.name || ''))
      .replace('{3}', String(pct));
  };
  const offProgress =
    typeof bridge.onVaultFilesProgress === 'function'
      ? bridge.onVaultFilesProgress((p) => {
          if (!currentJob || !p || p.jobId !== currentJob.id) return;
          progressLabel.textContent = formatProgressLabel(p);
          const pct = p.totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((Number(p.processedBytes) || 0) / p.totalBytes * 100))) : 0;
          progressFill.style.width = `${pct}%`;
          progressCancelBtn.disabled = false;
          progressCancelBtn.textContent = tr('取消');
        })
      : () => {};
  const runJob = async (kind, fn) => {
    if (busy) return null;
    const id = `vf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    currentJob = { id, kind };
    busy = true;
    updateToolbarState();
    setText(progressLabel, '准备中…');
    progressCancelBtn.disabled = false;
    setText(progressCancelBtn, '取消');
    try {
      return await fn(id);
    } finally {
      currentJob = null;
      busy = false;
      updateToolbarState();
    }
  };
  progressCancelBtn.addEventListener('click', () => {
    if (!currentJob) return;
    progressCancelBtn.disabled = true;
    setText(progressCancelBtn, '正在取消…');
    bridge.vaultFilesCancel(currentJob.id).catch(() => {});
  });
  const reportErrors = (items) => {
    const mapText = (item) => {
      switch (item && item.code) {
        case 'inside-vault':
          return '不能从当前保险箱内部选择文件';
        case 'not-file':
        case 'EISDIR':
          return '只能存入普通文件（不支持文件夹）';
        case 'ENOENT':
          return '源文件不存在';
        case 'EACCES':
        case 'EPERM':
          return '没有权限读取源文件';
        case 'EBUSY':
          return '源文件正被其它程序占用';
        case 'ENOTDIR':
        case 'EINVAL':
          return '源文件路径无效';
        case 'ENAMETOOLONG':
          return '源文件路径过长';
        case 'duplicate-path':
          return '同一文件在本批中重复选择';
        case 'source-changed':
          return '源文件在读取过程中发生变化，请重试';
        case 'file-too-large':
          return '文件超过单文件上限';
        case 'no-files':
          return '请选择要存入保险箱的文件';
        case 'not-folder':
          return '只能选择文件夹';
        case 'symlink-skipped':
          return '不支持符号链接，已跳过';
        case 'cancelled':
          return '操作已取消';
        default:
          return (item && item.message) || '存入失败';
      }
    };
    setHTML(error, '');
    const all = items || [];
    for (const item of all.slice(0, 6)) {
      const line = h('div');
      appendPlainText(line, `${item.name || ''}：`);
      line.appendChild(h('span', null, mapText(item)));
      error.appendChild(line);
    }
    if (all.length > 6) {
      error.appendChild(h('div', null, `还有 ${all.length - 6} 条错误未显示`));
    }
  };
  let refreshSeq = 0;
  const refresh = async () => {
    const seq = ++refreshSeq;
    const result = await bridge.vaultFilesList();
    if (seq !== refreshSeq) return;
    if (!result || result.error) {
      setText(summary, '无法读取保险箱文件');
      setText(error, (result && result.message) || '无法读取保险箱文件');
      return;
    }
    const files = Array.isArray(result.files) ? result.files : [];
    fileCount = files.length;
    updateToolbarState();
    const total = files.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
    setText(summary, files.length ? `共 ${files.length} 个文件 · 合计 ${formatImportBytes(total)}` : '共 0 个文件');
    setHTML(list, '');
    if (!files.length) {
      list.appendChild(
        h(
          'div',
          { class: 'vault-files-empty' },
          readOnly ? '这个只读备份里没有保存文件。' : '保险箱里还没有文件。点击“添加任意文件…”或把文件拖到这里。'
        )
      );
      return;
    }
    for (const entry of files) {
      const displayPath = entry.path || entry.name || '';
      const nameEl = h('span', { class: 'vault-file-name', title: displayPath });
      appendPlainText(nameEl, displayPath || '未命名文件');
      const meta = h(
        'span',
        { class: 'vault-file-meta' },
        `${formatImportBytes(entry.size)} · ${formatDateTime(entry.addedAt) || '—'}`
      );
      const badge = h(
        'span',
        { class: `vault-file-badge category-${entry.category || 'other'}` },
        vaultFileCategoryLabel(entry.category)
      );
      const saveBtn = h('button', { class: 'btn-secondary vault-file-save', type: 'button' }, '另存为…');
      saveBtn.addEventListener('click', async () => {
        if (busy) return;
        setText(error, '');
        saveBtn.disabled = true;
        const res = await runJob('export', (jobId) => bridge.vaultFilesExport(entry.id, { jobId }));
        saveBtn.disabled = false;
        if (res && res.error) {
          if (res.error === 'cancelled') {
            toast('已取消导出', { type: 'info' });
            return;
          }
          setText(error, res.message || '导出失败');
          return;
        }
        if (!res || res.canceled) return;
        toast('已导出明文副本（保存在保险箱外）', { type: 'success' });
      });
      const actions = h('div', { class: 'vault-file-actions' }, saveBtn);
      if (!readOnly) {
        const removeBtn = h('button', { class: 'btn-secondary vault-file-remove', type: 'button' }, '移除');
        removeBtn.addEventListener('click', async () => {
          if (busy) return;
          const messageNode = h('span');
          const template = tr('「{0}」会从保险箱中永久移除，无法恢复。');
          appendPlainText(messageNode, String(template).replace('{0}', displayPath || entry.name));
          const ok = await confirmModal({
            title: '移除保险箱文件？',
            message: messageNode,
            confirmText: '移除',
            danger: true,
          });
          if (!ok) return;
          setText(error, '');
          const res = await bridge.vaultFilesRemove(entry.id);
          if (res && res.error) {
            setText(error, res.message || '移除失败');
            return;
          }
          toast('已移除保险箱文件', { type: 'success' });
          refresh().catch(() => {});
        });
        actions.appendChild(removeBtn);
      }
      const row = h(
        'div',
        { class: 'vault-file-row' },
        badge,
        h(
          'div',
          { class: 'vault-file-main' },
          nameEl,
          meta,
          entry.missing ? h('span', { class: 'vault-file-missing' }, '密文缺失') : null
        ),
        actions
      );
      list.appendChild(row);
    }
  };

  const handleImportResult = (res) => {
    if (!res) return;
    if (res.error) {
      setText(error, res.message || '存入失败');
      return;
    }
    if (res.canceled) return;
    setHTML(error, '');
    if (Array.isArray(res.errors) && res.errors.length) reportErrors(res.errors);
    const importedCount = Array.isArray(res.imported) ? res.imported.length : 0;
    if (res.cancelled) {
      toast(importedCount > 0 ? `已取消：已加密存入 ${importedCount} 个文件` : '已取消存入', { type: 'info', duration: 3200 });
    } else if (importedCount) {
      toast(`已加密存入 ${importedCount} 个文件`, { type: 'success' });
    }
  };

  const importPaths = async (paths, folders = []) => {
    setHTML(error, '');
    const res = await runJob('import', (jobId) => bridge.vaultFilesImportPaths(paths, { folders, jobId }));
    handleImportResult(res);
    if (res && (res.imported?.length || res.cancelled || res.errors?.length)) await refresh();
  };

  addBtn.addEventListener('click', async () => {
    if (busy) return;
    setHTML(error, '');
    addBtn.disabled = true;
    setText(addBtn, '正在选择…');
    const picked = await bridge.vaultFilesPickFiles();
    addBtn.disabled = false;
    setText(addBtn, '添加任意文件…');
    if (!picked || picked.error) {
      setText(error, (picked && picked.message) || '无法打开文件选择框');
      return;
    }
    if (picked.canceled || !picked.paths?.length) return;
    await importPaths(picked.paths, []);
  });

  folderBtn.addEventListener('click', async () => {
    if (busy) return;
    setHTML(error, '');
    folderBtn.disabled = true;
    setText(folderBtn, '正在选择…');
    const picked = await bridge.vaultFilesPickFolder();
    folderBtn.disabled = false;
    setText(folderBtn, '添加文件夹…');
    if (!picked || picked.error) {
      setText(error, (picked && picked.message) || '无法打开文件夹选择框');
      return;
    }
    if (picked.canceled || !picked.paths?.length) return;
    await importPaths([], picked.paths);
  });

  exportAllBtn.addEventListener('click', async () => {
    if (busy) return;
    if (fileCount === 0) return;
    setText(error, '');
    const target = await bridge.chooseBackupDir({ title: tr('选择导出目录') });
    if (!target || target.canceled) return;
    if (target.error) {
      setText(error, target.message || '无法选择导出目录');
      return;
    }
    const res = await runJob('export', (jobId) =>
      bridge.vaultFilesExportAllTo({ targetDir: target.path, overwrite: false, jobId })
    );
    if (!res) return;
    if (res.error) {
      if (res.error === 'cancelled') {
        toast('已取消导出', { type: 'info' });
        return;
      }
      setText(error, res.message || '导出失败');
      return;
    }
    if (Array.isArray(res.errors) && res.errors.length) reportErrors(res.errors);
    if (res.cancelled) {
      toast(`已取消导出：已导出 ${res.exported?.length || 0} 个文件`, { type: 'info', duration: 4000 });
    } else if (res.exported?.length) {
      toast(`已导出 ${res.exported.length} 个明文文件（保存在保险箱外）`, { type: 'success', duration: 5200 });
    }
  });

  dropZone.addEventListener('dragover', (event) => {
    if (readOnly) return;
    event.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', async (event) => {
    event.preventDefault();
    dropZone.classList.remove('dragover');
    if (readOnly) return;
    const dropped = Array.from(event.dataTransfer?.files || []);
    const paths = dropped.map((file) => bridge.pathForFile(file)).filter(Boolean);
    if (paths.length) await importPaths(paths, []);
    else setText(error, '无法读取拖入的文件路径');
  });

  const body = h(
    'div',
    { class: 'vault-files-modal' },
    h(
      'div',
      { class: 'form-hint vault-files-lead' },
      '这里可以保存任何类型的文件（文档、图片、压缩包、音视频、游戏文件等）。它们用主密钥单独加密、原样流式保存在保险箱中，不会进入正文/资料/文档树；支持添加文件夹并保留目录结构，导出会在保险箱外生成明文副本，请妥善保管。'
    ),
    h('div', { class: 'vault-files-toolbar' }, addBtn, folderBtn, exportAllBtn, summary),
    progressBox,
    dropZone,
    error,
    list
  );

  let api;
  api = openModal({
    title: '保险箱文件',
    subtitle: state.workspace.name || '加密保险箱',
    body,
    width: 'wide',
    actions: [{ label: '关闭', onClick: () => api.close() }],
    onClose: () => {
      if (activeVaultFilesRefresh === refresh) activeVaultFilesRefresh = null;
      offProgress();
    },
  });
  activeVaultFilesRefresh = refresh;
  refresh().catch((err) => setText(error, err.message || String(err)));
}



function collectFolderPaths(nodeList = state.tree, out = ['']) {
  for (const node of nodeList || []) {
    if (node.type === 'folder') {
      out.push(node.path);
      collectFolderPaths(node.children || [], out);
    }
  }
  return [...new Set(out)].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }));
}

function defaultParentFolder() {
  const current = activeDoc();
  if (current?.path?.includes('/')) return current.path.slice(0, current.path.lastIndexOf('/'));
  const volumes = state.volumes.filter((v) => v.title && v.title !== '未分卷');
  if (volumes.length) return `正文/${volumes[0].title}`;
  if (collectFolderPaths().includes('正文/第一卷')) return '正文/第一卷';
  return '';
}

let creatingUntitledDoc = false;

// 没有打开工作区时，“新建文档”直接使用 Documents/MoCoWord 作为默认位置；
// 已存在同名工作区则复用，不存在才创建，避免每次点击都弹位置/名称对话框。
async function ensureDefaultWorkspaceForNewDoc() {
  if (state.workspace && !state.workspace.locked) return true;
  if (typeof bridge.openDefaultWorkspace !== 'function') {
    toast('请先打开一个工作区', { type: 'error' });
    return false;
  }
  const result = await bridge.openDefaultWorkspace();
  if (!result) {
    toast('打开工作区失败', { type: 'error' });
    return false;
  }
  if (result.error) {
    toast(result.message || '打开工作区失败', { type: 'error' });
    return false;
  }
  if (result.locked) {
    state.pendingVault = result;
    openUnlockModal(result);
    return false;
  }
  applyWorkspace(result, { skipAutoOpen: true });
  return Boolean(state.workspace);
}

async function resolveCreatedDocId(created) {
  if (!created) return '';
  if (created.id && state.docs[created.id]) return created.id;
  const findById = () => (created.id && state.docs[created.id] ? created.id : '');
  const findByPath = () =>
    created.path ? Object.values(state.docs).find((doc) => doc.path === created.path)?.id || '' : '';
  let targetId = findById() || findByPath();
  for (let attempt = 0; !targetId && attempt < 2; attempt += 1) {
    const data = await refreshWorkspaceState();
    if (data && !data.error) targetId = findById() || findByPath();
  }
  return targetId;
}

async function createNewDocFile(ext = 'txt', options = {}) {
  if (creatingUntitledDoc) return;
  const normalizedExt = ext === 'md' ? 'md' : 'txt';
  creatingUntitledDoc = true;
  try {
    if (!state.workspace) {
      const ok = await ensureDefaultWorkspaceForNewDoc();
      if (!ok) return;
    }
    if (!state.workspace) {
      toast('请先打开一个工作区', { type: 'error' });
      return;
    }
    if (state.workspace.fileOnly) {
      openVaultFilesModal();
      return;
    }
    const current = activeDoc();
    const parent =
      options.parent !== undefined
        ? String(options.parent || '')
        : current && current.type === 'chapter' && current.path.includes('/')
          ? current.path.slice(0, current.path.lastIndexOf('/'))
          : '';
    const result = await bridge.createDoc({
      parent,
      name: `无标题.${normalizedExt}`,
      type: 'chapter',
    });
    if (result?.error) {
      toast(result.message || '创建失败', { type: 'error' });
      return;
    }
    await refreshWorkspaceState();
    const targetId = await resolveCreatedDocId(result.doc);
    if (!targetId) {
      toast('文件已创建，但未能打开；请刷新文件列表后重试', { type: 'error', duration: 3600 });
      return;
    }
    await openDoc(targetId);
    toast(
      normalizedExt === 'md' ? '已创建 md；可在文件列表中重命名' : '已创建 txt；可在文件列表中重命名',
      { type: 'success', duration: 2400 }
    );
  } catch (_) {
    toast('创建失败', { type: 'error' });
  } finally {
    creatingUntitledDoc = false;
  }
}

async function createUntitledTxt() {
  return createNewDocFile('txt');
}

async function createUntitledMd() {
  return createNewDocFile('md');
}

function openNewDocModal(parentHint = null) {
  if (!state.workspace) {
    toast('请先打开一个工作区', { type: 'error' });
    return;
  }
  const folders = collectFolderPaths();
  const parentSelect = h(
    'select',
    null,
    folders.map((folder) =>
      h('option', { value: folder }, folder === '' ? '工作区根目录' : folder)
    )
  );
  const defaultParent = parentHint ?? defaultParentFolder();
  if (folders.includes(defaultParent)) parentSelect.value = defaultParent;
  const name = h('input', {
    type: 'text',
    placeholder: '例如：第三章 雪夜',
    autocomplete: 'off',
  });
  const error = h('div', { class: 'form-error' });
  const body = h(
    'div',
    null,
    h('div', { class: 'form-field' }, h('label', null, '所在文件夹'), parentSelect),
    h('div', { class: 'form-field' }, h('label', null, '章节名称（自动补 .md）'), name),
    h('div', { class: 'form-hint' }, '文档会获得稳定的 docId；之后重命名或移动不会断掉术语、便签和版本。'),
    error
  );
  let api;
  const create = async () => {
    const title = name.value.trim();
    if (!title) {
      setText(error, '请填写章节名称');
      name.focus();
      return;
    }
    const result = await bridge.createDoc({
      parent: parentSelect.value,
      name: title,
      type: 'chapter',
    });
    if (result.error) {
      setText(error, result.message || '创建失败');
      return;
    }
    api.close();
    const data = await refreshWorkspaceState();
    if (data) await openDoc(result.doc.id);
    toast('章节已创建', { type: 'success', duration: 1600 });
  };
  name.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') create();
  });
  api = openModal({
    title: '新建章节',
    subtitle: '写下一章。右侧资料库会一直保留。',
    body,
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '创建', primary: true, onClick: create },
    ],
  });
  setTimeout(() => name.focus(), 40);
}

function openNewFolderModal(parentHint = '') {
  if (!state.workspace) return;
  const folders = collectFolderPaths();
  const parentSelect = h(
    'select',
    null,
    folders.map((folder) => h('option', { value: folder }, folder === '' ? '工作区根目录' : folder))
  );
  const defaultParent = parentHint || '';
  if (folders.includes(defaultParent)) parentSelect.value = defaultParent;
  const name = h('input', { type: 'text', placeholder: '例如：第二卷 白塔', autocomplete: 'off' });
  const error = h('div', { class: 'form-error' });
  const body = h(
    'div',
    null,
    h('div', { class: 'form-field' }, h('label', null, '上级文件夹'), parentSelect),
    h('div', { class: 'form-field' }, h('label', null, '文件夹名称'), name),
    error
  );
  let api;
  const create = async () => {
    const title = name.value.trim();
    if (!title) {
      setText(error, '请填写文件夹名称');
      name.focus();
      return;
    }
    const result = await bridge.createFolder({ parent: parentSelect.value, name: title });
    if (result.error) {
      setText(error, result.message || '创建失败');
      return;
    }
    api.close();
    await refreshWorkspaceState();
    toast('文件夹已创建', { type: 'success', duration: 1600 });
  };
  api = openModal({
    title: '新建文件夹',
    body,
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '创建', primary: true, onClick: create },
    ],
  });
  setTimeout(() => name.focus(), 40);
}

function openNewVolumeModal() {
  if (!state.workspace) return;
  const name = h('input', { type: 'text', placeholder: '例如：第二卷 雪线', autocomplete: 'off' });
  const auto = h('input', { type: 'checkbox' });
  const error = h('div', { class: 'form-error' });
  const body = h(
    'div',
    null,
    h('div', { class: 'form-field' }, h('label', null, '分卷名称'), name),
    h(
      'label',
      { class: 'switch-row', style: 'border:0;padding:0' },
      h('span', null, '同时创建这一卷的资料文档'),
      auto
    ),
    h('div', { class: 'form-hint' }, '分卷目录会创建在 正文/ 下；资料文档会自动绑定到这一卷。'),
    error
  );
  let api;
  const create = async () => {
    const title = name.value.trim();
    if (!title) {
      setText(error, '请填写分卷名称');
      return;
    }
    const result = await bridge.createVolume({ name: title, createResearch: auto.checked });
    if (result.error) {
      setText(error, result.message || '创建失败');
      return;
    }
    api.close();
    await refreshWorkspaceState();
    if (result.researchDoc?.id) {
      state.currentResearchDocId = result.researchDoc.id;
      renderResearchTabs();
      renderLibrary();
    }
    toast('分卷已创建', { type: 'success' });
  };
  api = openModal({
    title: '新建分卷',
    subtitle: '分卷是结构，不会改变已有章节的 docId。',
    body,
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '创建分卷', primary: true, onClick: create },
    ],
  });
  setTimeout(() => name.focus(), 40);
}

async function openNewResearchModal() {
  if (!state.workspace) return;
  const title = await promptModal({
    title: '新建资料文档',
    subtitle: '可以是一本设定集、人物志、地名志，或某一卷的专属资料。',
    label: '资料文档标题',
    placeholder: '例如：第二卷 · 白塔资料',
    confirmText: '创建',
  });
  if (!title) return;
  const result = await bridge.createResearch(title);
  if (result.error) return toast(result.message || '创建失败', { type: 'error' });
  const data = await refreshWorkspaceState();
  state.currentResearchDocId = result.id;
  renderResearchTabs();
  renderLibrary();
  setLibraryTarget();
  toast('资料文档已创建', {
    type: 'success',
    actionLabel: '在主编辑区打开',
    onAction: () => openDoc(result.id),
  });
}

async function renameDoc(docId) {
  const doc = state.docs[docId];
  if (!doc) return;
  const fileName = doc.path.split('/').pop();
  const dot = fileName.lastIndexOf('.');
  const renamed = await renameDocModal({
    base: dot > 0 ? fileName.slice(0, dot) : fileName,
    ext: dot > 0 ? fileName.slice(dot) : '',
  });
  if (!renamed) return;
  const name = `${renamed.base}${renamed.ext}`;
  if (name === fileName) return;
  const tabBefore = state.tabs.find((t) => t.docId === docId);
  if (tabBefore?.dirty) await saveTab(tabBefore, { silent: true });
  const result = await bridge.renameEntry({ docId, newName: name });
  if (result.error) return toast(result.message || '重命名失败', { type: 'error' });
  syncWorkspaceData(result);
  const tab = state.tabs.find((t) => t.docId === docId);
  if (tab) {
    tab.meta = { ...tab.meta, ...(state.docs[docId] || {}) };
    if (tab.meta.title) tab.title = tab.meta.title;
    renderTabs();
  }
  await reloadOpenDoc(docId);
  await reloadResearchDocTabs();
  updateStatus();
}


function renameDocModal({ base = '', ext = '' } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const baseInput = h('input', { type: 'text', value: base, autocomplete: 'off' });
    const extInput = h('input', {
      type: 'text',
      value: ext,
      autocomplete: 'off',
      class: 'rename-ext-input',
      'aria-label': '扩展名',
    });
    const error = h('div', { class: 'form-error' });
    const body = h(
      'div',
      null,
      h(
        'div',
        { class: 'form-row' },
        h('div', { class: 'form-field', style: 'flex:1' }, h('label', null, '新名称'), baseInput),
        h('div', { class: 'form-field rename-ext-field' }, h('label', null, '扩展名'), extInput)
      ),
      h('div', { class: 'form-hint' }, '扩展名单独填写，重命名时不会误删后缀。docId 不变，术语、便签、版本和引用会继续指向同一个文档。'),
      error
    );
    let api;
    const submit = () => {
      const nextBase = baseInput.value.trim().replace(/[. ]+$/, '');
      let nextExt = extInput.value.trim();
      if (!nextBase) {
        setText(error, '名称不能为空');
        baseInput.focus();
        return;
      }
      if (/[\\/]/.test(nextBase)) {
        setText(error, '名称不能包含路径分隔符');
        baseInput.focus();
        return;
      }
      if (!nextExt) nextExt = ext;
      if (!nextExt.startsWith('.')) nextExt = `.${nextExt}`;
      if (!/^\.[A-Za-z0-9]+$/.test(nextExt)) {
        setText(error, '扩展名格式不正确（例如 .md）');
        extInput.focus();
        return;
      }
      finish({ base: nextBase, ext: nextExt });
      api.close();
    };
    for (const input of [baseInput, extInput]) {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') submit();
      });
    }
    api = openModal({
      title: '重命名文档',
      body,
      actions: [
        { label: '取消', onClick: () => { finish(null); api.close(); } },
        { label: '确定', primary: true, onClick: submit },
      ],
      onClose: () => finish(null),
    });
    setTimeout(() => {
      baseInput.focus();
      baseInput.select();
    }, 40);
  });
}

async function renameFolder(folderPath) {
  const current = folderPath.split('/').pop();
  const name = await promptModal({
    title: '重命名文件夹',
    label: '新名称',
    value: current,
    hint: '文件夹里的文档 docId 不变；路径提示会更新。',
  });
  if (!name || name === current) return;
  const result = await bridge.renameEntry({ folderPath, newName: name });
  if (result.error) return toast(result.message || '重命名失败', { type: 'error' });
  syncWorkspaceData(result);
}

function removeTabFromUI(docId) {
  const index = state.tabs.findIndex((t) => t.docId === docId);
  if (index < 0) return;
  state.tabs.splice(index, 1);
  if (state.activeId === docId) {
    const next = state.tabs[Math.max(0, index - 1)] || state.tabs[0];
    state.activeId = null;
    if (next) activateTab(next.docId);
    else {
      state.editor.setDoc('');
      $('#editor-empty').hidden = false;
      updateStatus();
    }
  }
  renderTabs();
}

async function deleteDoc(docId) {
  const doc = state.docs[docId];
  if (!doc) return;
  const ok = await confirmModal({
    title: '删除这篇文档？',
    message: `「${doc.title}」会进入回收站。术语来源、便签来源和版本会保留，但源章节会标记为已删除。`,
    confirmText: '移到回收站',
    danger: true,
  });
  if (!ok) return;
  const result = await bridge.deleteDoc({ docId });
  if (result.error) return toast(result.message || '删除失败', { type: 'error' });
  removeTabFromUI(docId);
  syncWorkspaceData(result);
  toast('已移到回收站', { type: 'success' });
}

async function deleteFolder(folderPath) {
  const ok = await confirmModal({
    title: '删除这个文件夹？',
    message: `文件夹「${folderPath}」及其中所有文档会进入回收站。这个操作不会删除资料库里的词条来源。`,
    confirmText: '移到回收站',
    danger: true,
  });
  if (!ok) return;
  const result = await bridge.deleteDoc({ folderPath });
  if (result.error) return toast(result.message || '删除失败', { type: 'error' });
  for (const tab of [...state.tabs]) {
    if (!result.docs || !result.docs[tab.docId]) removeTabFromUI(tab.docId);
  }
  syncWorkspaceData(result);
  toast('文件夹已移到回收站', { type: 'success' });
}

function openMoveModal(docId) {
  const doc = state.docs[docId];
  if (!doc) return;
  const folders = collectFolderPaths().filter((folder) => {
    const base = doc.path.split('/').pop();
    return !state.docs[docId] || folder !== doc.path.slice(0, Math.max(0, doc.path.lastIndexOf('/')));
  });
  const select = h(
    'select',
    null,
    folders.map((folder) => h('option', { value: folder }, folder === '' ? '工作区根目录' : folder))
  );
  const error = h('div', { class: 'form-error' });
  let api;
  const move = async () => {
    const tabBefore = state.tabs.find((t) => t.docId === docId);
    if (tabBefore?.dirty) await saveTab(tabBefore, { silent: true });
    const result = await bridge.moveDoc({ docId, targetFolder: select.value });
    if (result.error) {
      setText(error, result.message || '移动失败');
      return;
    }
    api.close();
    syncWorkspaceData(result);
    const tab = state.tabs.find((t) => t.docId === docId);
    if (tab) {
      tab.meta = { ...tab.meta, ...(state.docs[docId] || {}) };
      renderTabs();
    }
    await reloadOpenDoc(docId);
    await reloadResearchDocTabs();
    toast('文档已移动，docId 未改变', { type: 'success' });
  };
  api = openModal({
    title: '移动文档',
    subtitle: doc.path,
    body: h(
      'div',
      null,
      h('div', { class: 'form-field' }, h('label', null, '目标文件夹'), select),
      h('div', { class: 'form-hint' }, '移动不会断掉术语、便签、版本和引用。'),
      error
    ),
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '移动', primary: true, onClick: move },
    ],
  });
}



function trashTypeLabel(item) {
  if (item.kind === 'note') return '便签';
  if (item.kind === 'research') return '资料';
  if (item.kind === 'folder') return '文件夹';
  if (item.kind === 'volume') return '分卷';
  if (item.kind === 'asset') return '图片资产';
  if (item.kind === 'doc') {
    const types = new Set((item.entries || []).map((entry) => entry.type));
    if (types.has('research')) return '资料';
    if (types.has('note')) return '便签';
    return '正文';
  }
  return item.kind || '内容';
}

function trashEntryTypeLabel(type) {
  return type === 'research' ? '资料' : type === 'note' ? '便签' : '正文';
}

async function openTrashModal() {
  if (!state.workspace) {
    toast('请先打开一个工作区', { type: 'error' });
    return;
  }
  const body = h('div', null);
  const queryInput = h('input', {
    type: 'search',
    placeholder: '搜索标题、路径或来源…',
    value: state.trash.query,
    autocomplete: 'off',
  });
  const typeSelect = h(
    'select',
    null,
    h('option', { value: '' }, '全部类型'),
    h('option', { value: 'doc' }, '正文'),
    h('option', { value: 'research' }, '资料'),
    h('option', { value: 'note' }, '便签'),
    h('option', { value: 'folder' }, '文件夹'),
    h('option', { value: 'volume' }, '分卷')
  );
  typeSelect.value = state.trash.type;
  const meta = h('div', { class: 'form-hint' });
  const list = h('div', { class: 'trash-list' });
  const error = h('div', { class: 'form-error' });
  body.appendChild(h('div', { class: 'trash-filters' }, queryInput, typeSelect));
  body.appendChild(meta);
  body.appendChild(error);
  body.appendChild(list);

  let api;
  let retentionInfo = null;
  const renderItems = () => {
    setHTML(list, '');
    const query = state.trash.query.trim().toLocaleLowerCase();
    const type = state.trash.type;
    const items = state.trash.items.filter((item) => {
      if (type && item.kind !== type) return false;
      if (!query) return true;
      const haystack = [
        item.label,
        item.path,
        item.volumeTitle,
        ...(item.entries || []).map((entry) => `${entry.title} ${entry.path}`),
      ]
        .join(' ')
        .toLocaleLowerCase();
      return haystack.includes(query);
    });
    setText(meta, retentionInfo
      ? `共 ${state.trash.items.length} 条记录 · 保留 ${retentionInfo.retentionDays} 天 / ${retentionInfo.maxItems} 条（超出自动清理）`
      : `共 ${state.trash.items.length} 条记录`);
    if (!items.length) {
      list.appendChild(
        h(
          'div',
          { class: 'trash-empty' },
          state.trash.items.length
            ? '没有符合筛选条件的回收站记录。'
            : '回收站是空的。删除的章节、资料、便签和文件夹会出现在这里，可恢复或彻底删除。'
        )
      );
      return;
    }
    for (const item of items) {
      const badgeType = item.kind === 'doc' ? 'doc' : item.kind;
      const entries = item.entries || [];
      const row = h('div', { class: 'trash-item', dataset: { trashId: item.id } });
      row.appendChild(
        h(
          'div',
          { class: 'trash-head' },
          h('span', { class: 'trash-title', title: item.path || item.label }, item.label),
          h('span', { class: `trash-badge ${badgeType}` }, trashTypeLabel(item)),
          item.volumeTitle ? h('span', { class: 'trash-badge' }, item.volumeTitle) : null
        )
      );
      row.appendChild(
        h(
          'div',
          { class: 'trash-meta' },
          h('span', null, `删除于 ${formatDateTime(item.deletedAt)}`),
          h('span', null, `${item.docCount} 篇 · ${formatCount(item.totalWords)} 字`),
          item.assetCount ? h('span', null, `${item.assetCount} 张图片 · ${(item.assetBytes / 1024 / 1024).toFixed(2)} MB`) : null,
          item.folders?.length ? h('span', null, `${item.folders.length} 个文件夹`) : null
        )
      );
      if (item.path) row.appendChild(h('div', { class: 'trash-path' }, `原路径：${item.path}`));
      if (entries.length) {
        const preview = entries
          .slice(0, 5)
          .map((entry) => `${trashEntryTypeLabel(entry.type)}「${entry.title}」`)
          .join('、');
        row.appendChild(
          h(
            'div',
            { class: 'trash-entries' },
            entries.length > 5 ? `${preview} 等 ${entries.length} 篇` : preview
          )
        );
      }
      const actions = h('div', { class: 'trash-actions' });
      const restore = h('button', { class: 'mini-btn accent', type: 'button' }, '恢复');
      restore.addEventListener('click', async () => {
        restore.disabled = true;
        setText(restore, '恢复中…');
        setText(error, '');
        const result = await bridge.restoreTrash({ id: item.id });
        if (result.error) {
          setText(error, result.message || '恢复失败');
          restore.disabled = false;
          setText(restore, '恢复');
          return;
        }
        syncWorkspaceData(result);
        await reloadResearchDocTabs();
        renderNotes();
        renderChapterList();
        renderSecurity();
        if (result.warning) toast(result.warning, { type: 'error', duration: 6500 });
        const restored = result.restored || [];
        if (restored.length === 1) {
          const first = restored[0];
          if (first.type === 'note') {
            const note = state.notes.find((entry) => entry.docId === first.docId);
            if (note) {
              showInspector('notes');
              await openNote(note.id);
            } else {
              await openDoc(first.docId);
            }
          } else {
            await openDoc(first.docId);
          }
        }
        if ($('#search-input').value.trim()) runSearch(true);
        await refresh();
        const renamed = (result.renamed || []).length;
        toast(
          `已恢复 ${restored.length} 篇文档${item.assetCount ? `、${item.assetCount} 张图片` : ''}${renamed ? `；${renamed} 篇因同名自动改名` : ''}`,
          { type: 'success', duration: 5200 }
        );
      });
      const purge = h('button', { class: 'mini-btn', type: 'button' }, '彻底删除');
      purge.addEventListener('click', async () => {
        const ok = await confirmModal({
          title: '彻底删除这条记录？',
          message: `「${item.label}」的回收站文件会被永久删除，无法恢复。正文里的术语来源会保留为“来源已删除”。`,
          confirmText: '永久删除',
          danger: true,
        });
        if (!ok) return;
        const result = await bridge.purgeTrash({ id: item.id });
        if (result.error) {
          setText(error, result.message || '彻底删除失败');
          return;
        }
        await refresh();
        toast('回收站记录已彻底删除', { type: 'success', duration: 2600 });
      });
      actions.appendChild(restore);
      actions.appendChild(purge);
      row.appendChild(actions);
      list.appendChild(row);
    }
  };
  const refresh = async () => {
    setText(error, '');
    setHTML(list, '');
    list.appendChild(h('div', { class: 'trash-empty' }, '正在读取回收站…'));
    const result = await bridge.listTrash();
    if (result.error) {
      setText(error, result.message || '读取回收站失败');
      setHTML(list, '');
      return;
    }
    state.trash.items = result.items || [];
    retentionInfo = { retentionDays: result.retentionDays, maxItems: result.maxItems };
    renderItems();
  };
  queryInput.addEventListener('input', () => {
    state.trash.query = queryInput.value;
    renderItems();
  });
  typeSelect.addEventListener('change', () => {
    state.trash.type = typeSelect.value;
    renderItems();
  });
  await refresh();
  api = openModal({
    title: '回收站',
    subtitle: '删除的文档、便签、资料和文件夹会保留在这里；恢复后 docId、版本、术语来源和便签回链继续有效。',
    body,
    width: 'wide',
    actions: [
      {
        label: '清空回收站',
        danger: true,
        onClick: async () => {
          const first = await confirmModal({
            title: '清空回收站？',
            message: '所有回收站记录和物理文件都会被永久删除。这个操作无法撤销。',
            confirmText: '继续',
            danger: true,
          });
          if (!first) return;
          const second = await confirmModal({
            title: '再次确认：永久清空',
            message: '确定不再需要这些已删除内容吗？清空后无法恢复，也不会进入版本历史。',
            confirmText: '永久清空',
            danger: true,
          });
          if (!second) return;
          const result = await bridge.emptyTrash();
          if (result.error) {
            setText(error, result.message || '清空失败');
            return;
          }
          await refresh();
          toast('回收站已清空', { type: 'success', duration: 2600 });
        },
      },
      { label: '关闭', primary: true, onClick: () => api.close() },
    ],
  });
}



function scheduleRecoveryCheck(delay = 400) {
  clearTimeout(state.recovery.checkTimer);
  state.recovery.checkTimer = setTimeout(() => {
    checkRecovery().catch(() => {});
  }, Math.max(0, delay));
}

async function checkRecovery({ manual = false } = {}) {
  if (!state.workspace || state.vaultLocked || state.recovery.checking) return;
  if (state.recovery.dismissed && !manual) return;
  state.recovery.checking = true;
  try {
    const result = await bridge.listRecovery();
    if (result.error) {
      if (manual) toast(result.message || '读取恢复草稿失败', { type: 'error' });
      return;
    }
    const drafts = result.drafts || [];
    if (!drafts.length) {
      if (manual) toast('没有待恢复的草稿', { type: 'info', duration: 2200 });
      return;
    }
    openRecoveryModal(drafts);
  } finally {
    state.recovery.checking = false;
  }
}

function openRecoveryModal(drafts) {
  const list = h('div', { class: 'recovery-list' });
  const error = h('div', { class: 'form-error' });
  const body = h(
    'div',
    null,
    h(
      'div',
      { class: 'form-hint' },
      '这些草稿比正式文件更新，可能是上次崩溃、断电或保存失败留下的。恢复只会载入编辑器并标记为未保存；确认内容后按 Ctrl+S 才会覆盖正式文件。'
    ),
    error,
    list
  );
  let api;
  const removeDraft = (docId) => {
    const row = $(`.recovery-item[data-doc-id="${docId}"]`, list);
    if (row) row.remove();
    if (!list.children.length) {
      api.close();
      toast('恢复中心已清空', { type: 'success', duration: 2200 });
    }
  };
  const rows = new Map();
  const render = () => {
    setHTML(list, '');
    for (const draft of drafts) {
      const typeLabel = draft.type === 'research' ? '资料' : draft.type === 'note' ? '便签' : '正文';
      const row = h('div', {
        class: 'recovery-item',
        dataset: { docId: draft.docId },
      });
      row.appendChild(
        h(
          'div',
          { class: 'recovery-head' },
          h('span', { class: 'recovery-title', title: draft.path }, draft.title || '未命名草稿'),
          h('span', { class: `recovery-badge ${draft.missing ? 'missing' : ''}` }, draft.missing ? '原文档已删除' : typeLabel)
        )
      );
      row.appendChild(
        h(
          'div',
          { class: 'recovery-meta' },
          `${formatDateTime(draft.createdAt)} · ${formatCount(draft.charCount)} 字 · ${draft.lineCount} 行${
            draft.diffSummary ? ` · ${draft.diffSummary}` : ''
          }${draft.path ? ` · ${draft.path}` : ''}`
        )
      );
      row.appendChild(h('div', { class: 'recovery-preview' }, draft.preview || '（草稿没有正文预览）'));
      const actions = h('div', { class: 'recovery-actions' });
      const restore = h('button', { class: 'mini-btn accent', type: 'button' }, draft.missing ? '恢复为新文档' : '恢复草稿');
      restore.addEventListener('click', async () => {
        restore.disabled = true;
        setText(restore, '恢复中…');
        setText(error, '');
        if (draft.missing) {
          const result = await bridge.restoreRecoveryAsNew(draft.docId);
          if (result.error) {
            setText(error, result.message || '恢复失败');
            restore.disabled = false;
            setText(restore, '恢复为新文档');
            return;
          }
          syncWorkspaceData(result.state);
          await openDoc(result.newDocId);
          toast('草稿已恢复为新文档', { type: 'success', duration: 3200 });
        } else {
          const data = await bridge.readRecovery(draft.docId);
          if (data.error) {
            setText(error, data.message || '读取草稿失败');
            restore.disabled = false;
            setText(restore, '恢复草稿');
            return;
          }
          await openDoc(draft.docId);
          const tab = state.tabs.find((entry) => entry.docId === draft.docId);
          if (!tab) {
            setText(error, '文档无法打开');
            return;
          }
          tab.meta = { ...(tab.meta || {}), ...(state.docs[draft.docId] || {}) };
          tab.title = tab.meta?.title || tab.title;
          
          
          const previousLength = tab.content.length;
          state.editor.applyChange({
            from: 0,
            to: previousLength,
            text: data.content,
            selectFrom: 0,
            selectTo: 0,
          });
          const pendingSave = state.saveTimers.get(draft.docId);
          if (pendingSave) {
            clearTimeout(pendingSave);
            state.saveTimers.delete(draft.docId);
          }
          renderOutline();
          updateStatus();
          updateTabDirty(tab);
          renderTabs();
          toast('草稿已载入编辑器，尚未保存；确认后按 Ctrl+S。', {
            type: 'success',
            duration: 6200,
            actionLabel: '立即保存',
            onAction: () => saveTab(tab, { force: true, silent: false }),
          });
        }
        removeDraft(draft.docId);
      });
      const discard = h('button', { class: 'mini-btn', type: 'button' }, '丢弃草稿');
      discard.addEventListener('click', async () => {
        const ok = await confirmModal({
          title: '丢弃这份草稿？',
          message: '草稿文件会被删除，未保存的修改将无法再恢复。',
          confirmText: '丢弃',
          danger: true,
        });
        if (!ok) return;
        const result = await bridge.discardRecovery(draft.docId);
        if (result.error) {
          setText(error, result.message || '丢弃失败');
          return;
        }
        removeDraft(draft.docId);
        toast('草稿已丢弃', { type: 'info', duration: 2000 });
      });
      actions.appendChild(restore);
      actions.appendChild(discard);
      row.appendChild(actions);
      list.appendChild(row);
      rows.set(draft.docId, row);
    }
  };
  render();
  api = openModal({
    title: '恢复中心',
    subtitle: `发现 ${drafts.length} 份未保存的恢复草稿`,
    body,
    width: 'wide',
    actions: [
      {
        label: '全部丢弃',
        danger: true,
        onClick: async () => {
          const ok = await confirmModal({
            title: '丢弃全部草稿？',
            message: '所有未保存草稿都会被删除，无法恢复。',
            confirmText: '全部丢弃',
            danger: true,
          });
          if (!ok) return;
          for (const draft of drafts) await bridge.discardRecovery(draft.docId);
          api.close();
          toast('全部草稿已丢弃', { type: 'info', duration: 2400 });
        },
      },
      {
        label: '稍后处理',
        onClick: () => {
          state.recovery.dismissed = true;
          api.close();
        },
      },
    ],
  });
}

async function recoveryTick() {
  if (!state.workspace || state.vaultLocked || state.readOnly || state.recovery.inflight) return;
  const dirtyTabs = state.tabs.filter(
    (tab) => tab.dirty && tab.content !== tab.savedContent && state.docs[tab.docId]
  );
  if (!dirtyTabs.length) return;
  state.recovery.inflight = true;
  try {
    for (const tab of dirtyTabs) {
      if (state.recovery.written.get(tab.docId) === tab.content) continue;
      const result = await bridge.writeRecovery({
        docId: tab.docId,
        content: tab.content,
        title: tab.title || tab.meta?.title || '',
        path: tab.meta?.path || '',
        type: tab.meta?.type || 'chapter',
        encoding: tab.encoding || 'utf8',
        eol: tab.eol || '\n',
        bom: tab.bom === true,
        savedAt: tab.savedAt || '',
      });
      if (result && !result.error) state.recovery.written.set(tab.docId, tab.content);
    }
  } catch (_) {
    
  } finally {
    state.recovery.inflight = false;
  }
}




async function archiveSelectionDirect(selection, line, options = {}) {
  if (!selection?.text) return;
  if (!state.workspace) return;
  const text = selection.text;
  const current = activeDoc();
  if (!current) {
    toast('请先打开一篇正文', { type: 'error' });
    return;
  }
  if (current.type !== 'chapter') {
    toast('只有正文可以存入资料库', { type: 'error' });
    return;
  }
  if (state.readOnly) {
    toast('只读备份不能存入资料库', { type: 'error' });
    return;
  }
  const volume = state.volumes.find((v) => v.id === current.volumeId);
  const targetDocId =
    volume?.researchDocId ||
    state.currentResearchDocId ||
    state.workspace.defaultResearchDocId ||
    state.researchDocs[0]?.docId ||
    '';
  let result;
  try {
    result = await bridge.archiveTerm({
      text,
      sourceDocId: current.id,
      sourceLine: line || selection.line || 0,
      sourceQuote: text,
      type: options.manual ? '短句' : '术语',
      scope: 'document',
      scopeOwnerId: current.id,
      researchDocId: targetDocId || undefined,
    });
  } catch (err) {
    result = { error: true, message: err?.message || '存档失败' };
  }
  if (!result || result.error) {
    toast(result?.message || '存档失败', { type: 'error' });
    return;
  }
  if (result.state) syncWorkspaceData(result.state);
  else await refreshWorkspaceState();
  state.currentResearchDocId = result.researchDocId || state.currentResearchDocId;
  renderResearchTabs();
  const entity =
    state.library.entities.find((item) => item.id === result.entity?.id) || result.entity;
  if (!entity) {
    toast('存档失败', { type: 'error' });
    return;
  }
  revealLibraryTerm(entity, {
    docId: current.id,
    volumeId: current.volumeId || null,
    saved: true,
  });
  if (result.researchDocId) reloadOpenDoc(result.researchDocId);
  if (result.duplicate) {
    toast('这个术语已经存档过，已为你定位到资料库', { type: 'success' });
  } else {
    toast(`已存档为「${entity.canonical}」`, {
      type: 'success',
      duration: 5000,
      actionLabel: '查看资料文档',
      onAction: async () => {
        if (result.researchDocId) await openDoc(result.researchDocId);
      },
    });
  }
}


function revealLibraryTerm(entity, context = {}) {
  if (!entity) return;
  state.libraryMode = 'dictionary';
  $$('.library-mode button').forEach((button) =>
    button.classList.toggle('active', button.dataset.libmode === 'dictionary')
  );
  state.librarySearch = '';
  const search = $('#library-search');
  if (search) search.value = '';
  state.typeFilter = '';
  const filter = $('#library-type-filter');
  if (filter) filter.value = '';
  openTermEditor(entity, context);
  showInspector('library');
  const body = $('.inspector-body');
  if (body) body.scrollTop = 0;
}

function editTermInPanel(entity) {
  if (!entity || !state.workspace) return;
  const doc = activeDoc();
  openTermEditor(entity, {
    docId: doc?.type === 'chapter' ? doc.id : null,
    volumeId: doc?.type === 'chapter' ? doc.volumeId || null : null,
  });
  showInspector('library');
  const body = $('.inspector-body');
  if (body) body.scrollTop = 0;
}



const TERM_EDITOR_TYPES = ['人物', '地点', '物品', '组织', '概念', '事件', '短句', '术语'];

function resetTermEditor() {
  state.termEditor = null;
  const box = $('#term-editor');
  if (box) box.hidden = true;
}

function closeTermEditor() {
  if (!state.termEditor) return;
  resetTermEditor();
  renderLibrary();
}


function termScopeContext(entity, context = {}) {
  const active = activeDoc();
  const sourceDocId =
    context.docId ||
    state.termEditor?.docId ||
    (active?.type === 'chapter' ? active.id : null);
  let doc = null;
  if (entity?.scope === 'document' && entity.scopeOwnerId && state.docs[entity.scopeOwnerId]) {
    doc = state.docs[entity.scopeOwnerId];
  } else if (sourceDocId && state.docs[sourceDocId]) {
    doc = state.docs[sourceDocId];
  }
  let volume = null;
  if (entity?.scope === 'volume' && entity.scopeOwnerId) {
    volume = state.volumes.find((item) => item.id === entity.scopeOwnerId) || null;
  }
  if (!volume) {
    const candidate = doc?.volumeId || context.volumeId || null;
    volume = candidate ? state.volumes.find((item) => item.id === candidate) || null : null;
  }
  return {
    docId: doc?.id || null,
    docName: doc?.title || '',
    volumeId: volume?.id || null,
    volumeName: volume?.title || '',
    workspaceName: state.workspace?.name || state.workspace?.title || '未命名文档集',
  };
}

function openTermEditor(entityOrId, context = {}) {
  if (!state.workspace) return;
  const entity =
    typeof entityOrId === 'string'
      ? state.library.entities.find((item) => item.id === entityOrId)
      : entityOrId;
  if (!entity) return;
  state.termEditor = {
    entityId: entity.id,
    docId: context.docId || null,
    volumeId: context.volumeId || null,
    saved: context.saved === true,
    dirty: false,
    saving: false,
  };
  const box = $('#term-editor');
  if (box) box.hidden = false;
  fillTermEditor();
  renderLibrary();
}


function paintTermEditorSaveButton() {
  const te = state.termEditor;
  const button = $('#btn-term-editor-save');
  if (!button) return;
  const dirty = Boolean(te?.dirty);
  button.classList.toggle('dirty', dirty);
  button.disabled = !dirty || Boolean(te?.saving);
  setText(button, te?.saving ? '保存中…' : '保存');
}

function fillTermEditor() {
  const te = state.termEditor;
  const box = $('#term-editor');
  if (!te || !box) return;
  const entity = state.library.entities.find((item) => item.id === te.entityId);
  if (!entity) {
    resetTermEditor();
    return;
  }
  box.hidden = false;
  $('#term-editor-name').value = entity.canonical || '';
  const typeSelect = $('#term-editor-type');
  const types = [...TERM_EDITOR_TYPES];
  if (entity.type && !types.includes(entity.type)) types.unshift(entity.type);
  setHTML(typeSelect, '');
  for (const type of types) typeSelect.appendChild(h('option', { value: type }, type));
  typeSelect.value = entity.type && types.includes(entity.type) ? entity.type : '术语';
  $('#term-editor-aliases').value = (entity.aliases || []).join(', ');
  $('#term-editor-tags').value = (entity.tags || []).join(', ');
  $('#term-editor-desc').value = entity.description || '';
  setText($('#term-editor-error'), '');
  setText($('#term-editor-saved'), te.saved ? '已保存' : '');
  paintTermEditorScopes(entity, entity.scope || 'workspace');
  paintTermEditorSaveButton();
}

function paintTermEditorScopes(entity, preferredScope) {
  const te = state.termEditor;
  if (!te) return;
  const ctx = termScopeContext(entity, { docId: te.docId, volumeId: te.volumeId });
  const paint = (scope, name, fallback) => {
    const input = document.querySelector(`#term-editor-scopes input[value="${scope}"]`);
    const option = input?.closest('.term-scope-option');
    const nameEl = $(`#term-scope-${scope}-name`);
    const disabled = !name;
    if (input) input.disabled = disabled;
    option?.classList.toggle('disabled', disabled);
    if (name) setRawText(nameEl, name);
    else setText(nameEl, fallback || '');
    return { input, disabled };
  };
  const docOpt = paint('document', ctx.docName, '未打开文档');
  const volumeOpt = paint('volume', ctx.volumeName, '未分卷');
  const workspaceOpt = paint('workspace', ctx.workspaceName, '');
  let checked = ['document', 'volume', 'workspace'].includes(preferredScope)
    ? preferredScope
    : 'workspace';
  if (checked === 'document' && docOpt.disabled) checked = 'workspace';
  if (checked === 'volume' && volumeOpt.disabled) checked = 'workspace';
  const target = { document: docOpt, volume: volumeOpt, workspace: workspaceOpt }[checked];
  if (target?.input) target.input.checked = true;
}


function syncTermEditor() {
  const te = state.termEditor;
  if (!te) return;
  const entity = state.library.entities.find((item) => item.id === te.entityId);
  if (!entity) {
    resetTermEditor();
    return;
  }
  const checked = document.querySelector('#term-editor-scopes input[name="term-scope"]:checked')?.value;
  paintTermEditorScopes(entity, checked || entity.scope || 'workspace');
}

async function saveTermEditor() {
  const te = state.termEditor;
  if (!te || !te.dirty || te.saving) return;
  const entity = state.library.entities.find((item) => item.id === te.entityId);
  if (!entity) return;
  const errorEl = $('#term-editor-error');
  setText(errorEl, '');
  const nameInput = $('#term-editor-name');
  const canonical = nameInput.value.trim();
  if (!canonical) {
    setText(errorEl, '词条名称不能为空');
    nameInput.focus();
    return;
  }
  const scopeInput = document.querySelector('#term-editor-scopes input[name="term-scope"]:checked');
  const scope = scopeInput?.value;
  if (!['document', 'volume', 'workspace'].includes(scope)) {
    setText(errorEl, '归属范围无效');
    return;
  }
  const ctx = termScopeContext(entity, { docId: te.docId, volumeId: te.volumeId });
  if (scope === 'document' && !ctx.docId) {
    setText(errorEl, '文档不存在');
    return;
  }
  if (scope === 'volume' && !ctx.volumeId) {
    setText(errorEl, '分卷不存在');
    return;
  }
  te.saving = true;
  paintTermEditorSaveButton();
  let result;
  try {
    result = await bridge.updateEntity({
      id: entity.id,
      canonical,
      type: $('#term-editor-type').value,
      aliases: $('#term-editor-aliases').value,
      tags: $('#term-editor-tags').value,
      description: $('#term-editor-desc').value,
      scope,
      scopeOwnerId: scope === 'document' ? ctx.docId : scope === 'volume' ? ctx.volumeId : null,
    });
  } catch (err) {
    result = { error: true, message: err?.message || '保存失败' };
  }
  if (state.termEditor) state.termEditor.saving = false;
  if (!result || result.error) {
    paintTermEditorSaveButton();
    setText(errorEl, result?.message || '保存失败');
    return;
  }
  if (result.state) syncWorkspaceData(result.state);
  else await refreshWorkspaceState();
  if (state.termEditor) {
    state.termEditor.saved = true;
    state.termEditor.dirty = false;
    state.termEditor.saving = false;
  }
  fillTermEditor();
  renderLibrary();
  reloadResearchDocTabs().catch(() => {});
  toast('已保存', { type: 'success', duration: 1800 });
}



function openEntityModal(entity = null) {
  if (!state.workspace) return;
  const editing = Boolean(entity);
  const name = h('input', { type: 'text', value: entity?.canonical || '', placeholder: '词条名称' });
  const type = h(
    'select',
    null,
    ['人物', '地点', '物品', '组织', '概念', '事件', '短句', '术语'].map((value) =>
      h('option', { value, selected: value === (entity?.type || '术语') }, value)
    )
  );
  const aliases = h('input', {
    type: 'text',
    value: (entity?.aliases || []).join(', '),
    placeholder: '别名，用逗号分隔',
  });
  const tags = h('input', {
    type: 'text',
    value: (entity?.tags || []).join(', '),
    placeholder: '标签，用逗号分隔',
  });
  const description = h('textarea', {
    placeholder: '人物小传、物品设定、使用注意……',
    value: entity?.description || '',
  });
  const error = h('div', { class: 'form-error' });
  const body = h(
    'div',
    null,
    h(
      'div',
      { class: 'form-row' },
      h('div', { class: 'form-field' }, h('label', null, '名称'), name),
      h('div', { class: 'form-field' }, h('label', null, '类型'), type)
    ),
    h('div', { class: 'form-field' }, h('label', null, '别名'), aliases),
    h('div', { class: 'form-field' }, h('label', null, '标签'), tags),
    h('div', { class: 'form-field' }, h('label', null, '描述 / 设定'), description),
    h(
      'div',
      { class: 'form-hint' },
      editing
        ? '改名后可以选择同步资料文档里的词条块；已合并的词条会保留 redirect。'
        : '手动词条没有来源章节，适合常用名字、词语和短句。'
    ),
    error
  );
  let api;
  const save = async () => {
    const canonical = name.value.trim();
    if (!canonical) {
      setText(error, '词条名称不能为空');
      name.focus();
      return;
    }
    const payload = {
      canonical,
      type: type.value,
      aliases: aliases.value,
      tags: tags.value,
      description: description.value,
    };
    const result = editing
      ? await bridge.updateEntity({ id: entity.id, ...payload })
      : await bridge.createEntity(payload);
    if (result.error) {
      setText(error, result.message || '保存失败');
      return;
    }
    api.close();
    if (result.state) syncWorkspaceData(result.state);
    else await refreshWorkspaceState();
    renderLibrary();
    toast(editing ? '词条已更新' : '词条已加入资料库', { type: 'success' });
  };
  api = openModal({
    title: editing ? '编辑词条' : '新建词条 / 短语',
    subtitle: editing ? entity.canonical : '手动加入名字、词语或短句，右侧一点即可插入。',
    body,
    width: 'wide',
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: editing ? '保存' : '创建', primary: true, onClick: save },
    ],
  });
  setTimeout(() => {
    name.focus();
    if (editing) name.select();
  }, 40);
}

function openMergeModal() {
  const selected = state.library.entities.filter((e) => state.selectedEntities.has(e.id));
  if (selected.length < 2) {
    toast('请先勾选至少两个词条', { type: 'error' });
    return;
  }
  const target = h(
    'select',
    null,
    selected.map((entity) =>
      h('option', { value: entity.id }, `${entity.canonical} · ${entity.type || '术语'}`)
    )
  );
  const body = h(
    'div',
    null,
    h('div', { class: 'form-field' }, h('label', null, '保留哪个作为主词条'), target),
    h(
      'div',
      { class: 'form-hint' },
      '其余词条的名称会变成别名，提及、标签、描述和来源会合并到主词条；资料文档里的词条块会同步更新。'
    ),
    h(
      'div',
      { class: 'archive-quote' },
      selected.map((e) => e.canonical).join('  /  ')
    )
  );
  let api;
  const merge = async () => {
    const targetId = target.value;
    const sourceIds = selected.filter((e) => e.id !== targetId).map((e) => e.id);
    const result = await bridge.mergeEntities({ targetId, sourceIds });
    if (result.error) return toast(result.message || '合并失败', { type: 'error' });
    api.close();
    state.selectedEntities.clear();
    updateMergeButton();
    if (result.state) syncWorkspaceData(result.state);
    else await refreshWorkspaceState();
    renderLibrary();
    toast('词条已合并', { type: 'success', duration: 4500 });
  };
  api = openModal({
    title: '合并词条',
    subtitle: '把“沈砚 / 沈公子 / 阿砚”合成一个实体。',
    body,
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '合并', primary: true, onClick: merge },
    ],
  });
}

async function showOccurrences(entity) {
  const result = await bridge.getOccurrences({ entityId: entity.id, offset: 0, limit: 500 });
  if (result.error) return toast(result.message || '读取出现位置失败', { type: 'error' });
  const body = h('div', null);
  body.appendChild(
    h(
      'div',
      { class: 'form-hint' },
      `全书共找到 ${result.total} 处；按章节顺序显示${result.total > 500 ? '前 500 处' : ''}。`
    )
  );
  if (!result.hits.length) {
    body.appendChild(h('div', { class: 'library-empty' }, '没有找到出现位置。'));
  }
  const list = h('div', { class: 'occurrence-list' });
  for (const hit of result.hits) {
    const item = h(
      'button',
      { class: 'occurrence-item', type: 'button' },
      h(
        'div',
        { class: 'occurrence-head' },
        h('span', { class: 'occurrence-title' }, hit.docTitle),
        h('span', { class: 'occurrence-line' }, hit.line ? `第 ${hit.line} 行` : '')
      ),
      h(
        'div',
        { class: 'occurrence-text' },
        hit.before || '',
        h('mark', null, hit.match),
        hit.after || ''
      )
    );
    item.addEventListener('click', () => {
      api.close();
      openDoc(hit.docId, { line: hit.line, column: Math.max(0, hit.column - 1) });
    });
    list.appendChild(item);
  }
  body.appendChild(list);
  let api = openModal({
    title: `全书出现位置 · ${entity.canonical}`,
    subtitle: result.total ? `${result.total} 处，点击可跳转` : '没有找到',
    body,
    width: 'wide',
    actions: [{ label: '关闭', primary: true, onClick: () => api.close() }],
  });
}



function openBindVolumeModal() {
  if (!state.workspace) return;
  if (!state.volumes.length) {
    toast('还没有分卷。先新建一个分卷。', { type: 'error' });
    return;
  }
  if (!state.researchDocs.length) {
    toast('还没有资料文档。先新建一份资料文档。', { type: 'error' });
    return;
  }
  const selects = new Map();
  const body = h('div', null);
  body.appendChild(
    h(
      'div',
      { class: 'form-hint' },
      '卷绑定只决定存档时默认进哪本资料文档，不限制词条归属。留空则使用默认资料文档。'
    )
  );
  for (const volume of state.volumes) {
    const select = h(
      'select',
      null,
      h('option', { value: '' }, '使用默认资料文档'),
      state.researchDocs.map((doc) =>
        h(
          'option',
          { value: doc.docId, selected: volume.researchDocId === doc.docId },
          doc.title
        )
      )
    );
    selects.set(volume.id, select);
    body.appendChild(
      h(
        'div',
        { class: 'form-field' },
        h('label', null, volume.title),
        select
      )
    );
  }
  let api;
  const save = async () => {
    let lastState = null;
    for (const [volumeId, select] of selects) {
      const result = await bridge.setVolumeResearch({ volumeId, docId: select.value || null });
      if (result.error) {
        toast(result.message || '绑定失败', { type: 'error' });
        return;
      }
      lastState = result;
    }
    api.close();
    if (lastState) syncWorkspaceData(lastState);
    toast('分卷资料绑定已保存', { type: 'success' });
  };
  api = openModal({
    title: '分卷绑定资料文档',
    subtitle: '每一卷可以有自己的设定集、人物志或地名志。',
    body,
    width: 'wide',
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '保存绑定', primary: true, onClick: save },
    ],
  });
}



async function openVersionModal(docId = state.activeId) {
  if (!docId || !state.docs[docId]) {
    toast('请先打开一篇文档', { type: 'error' });
    return;
  }
  const doc = state.docs[docId];
  const body = h('div', null);
  const list = h('div', { class: 'version-list' });
  const error = h('div', { class: 'form-error' });
  body.appendChild(
    h(
      'div',
      { class: 'form-hint' },
      '命名版本不可变；恢复旧版会先生成“恢复前自动保存”，不会覆盖当前稿。自动检查点每 10 分钟最多一个。'
    )
  );
  body.appendChild(list);
  body.appendChild(error);
  let api;
  const load = async () => {
    const versions = await bridge.listVersions(docId);
    setHTML(list, '');
    if (versions.error) {
      setText(error, versions.message || '读取版本失败');
      return;
    }
    if (!versions.length) {
      list.appendChild(h('div', { class: 'library-empty' }, '还没有版本。点下方“保存当前版本”。'));
      return;
    }
    for (const version of versions) {
      const item = h(
        'div',
        { class: 'version-item' },
        h(
          'div',
          { class: 'version-main' },
          h(
            'div',
            { class: 'version-label' },
            version.label,
            h('span', { class: 'version-kind' }, version.kind === 'auto' ? '自动' : '命名')
          ),
          version.note ? h('div', { class: 'version-note' }, version.note) : null,
          h(
            'div',
            { class: 'version-meta' },
            `${formatDateTime(version.createdAt)} · ${formatCount(version.wordCount)} 字`
          )
        ),
        h(
          'div',
          { class: 'version-actions' },
          h('button', { type: 'button', text: '对比' }),
          h('button', { type: 'button', text: '查看' }),
          h('button', { class: 'restore', type: 'button', text: '恢复' })
        )
      );
      const [compareBtn, viewBtn, restoreBtn] = $$('button', item);
      compareBtn.addEventListener('click', () => compareVersion(docId, version.id));
      viewBtn.addEventListener('click', () => viewVersion(docId, version.id));
      restoreBtn.addEventListener('click', () => restoreVersion(docId, version));
      list.appendChild(item);
    }
  };
  await load();
  api = openModal({
    title: `版本历史 · ${doc.title}`,
    subtitle: doc.path,
    body,
    width: 'wide',
    actions: [
      {
        label: '保存当前版本',
        onClick: () => openSaveVersionModal(docId, () => load()),
      },
      { label: '关闭', primary: true, onClick: () => api.close() },
    ],
  });
}

function openSaveVersionModal(docId, onSaved) {
  const label = h('input', {
    type: 'text',
    value: `投稿版 ${new Date().toLocaleDateString('zh-CN')}`,
    placeholder: '例如：投稿版 / 精修版 / 删改版',
  });
  const note = h('input', { type: 'text', placeholder: '备注（可选）' });
  const error = h('div', { class: 'form-error' });
  let api;
  const save = async () => {
    const value = label.value.trim();
    if (!value) {
      setText(error, '请写一个版本名');
      return;
    }
    const result = await bridge.saveVersion({ docId, label: value, note: note.value.trim(), kind: 'named' });
    if (result.error) {
      setText(error, result.message || '保存版本失败');
      return;
    }
    api.close();
    toast('命名版本已保存', { type: 'success' });
    onSaved?.();
  };
  api = openModal({
    title: '保存命名版本',
    subtitle: '这个版本不会被自动清理，可随时对比或恢复。',
    body: h(
      'div',
      null,
      h('div', { class: 'form-field' }, h('label', null, '版本名'), label),
      h('div', { class: 'form-field' }, h('label', null, '备注'), note),
      error
    ),
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '保存版本', primary: true, onClick: save },
    ],
  });
}

async function compareVersion(docId, revId) {
  const version = await bridge.getVersion({ docId, revId });
  if (version.error) return toast(version.message || '读取版本失败', { type: 'error' });
  let currentText;
  const tab = state.tabs.find((t) => t.docId === docId);
  if (tab) currentText = tab.content;
  else {
    const data = await bridge.readDoc(docId);
    if (data.error) return toast(data.message || '读取当前稿失败', { type: 'error' });
    currentText = data.content;
  }
  const ops = diffLines(version.content, currentText);
  const view = h('div', { class: 'diff-view' });
  for (const op of ops) {
    view.appendChild(
      h(
        'div',
        { class: `diff-line ${op.type}` },
        h('span', { class: 'sign' }, op.type === 'add' ? '+' : op.type === 'del' ? '−' : ' '),
        h('span', { class: 'ln' }, op.type === 'add' ? '' : String(op.aLine || '')),
        h('span', null, op.text || ' ')
      )
    );
  }
  let api = openModal({
    title: `对比 · ${version.label}`,
    subtitle: '旧版本与当前稿的统一对比：绿色为新增，红色为删除。',
    body: view,
    width: 'xwide',
    actions: [
      { label: '恢复这个版本', danger: true, onClick: () => restoreVersion(docId, version) },
      { label: '关闭', primary: true, onClick: () => api.close() },
    ],
  });
}

async function viewVersion(docId, revId) {
  const version = await bridge.getVersion({ docId, revId });
  if (version.error) return toast(version.message || '读取版本失败', { type: 'error' });
  const pre = h('div', { class: 'version-readonly' });
  setText(pre, version.content);
  let api = openModal({
    title: `查看版本 · ${version.label}`,
    subtitle: `${formatDateTime(version.createdAt)} · ${formatCount(version.wordCount)} 字`,
    body: pre,
    width: 'xwide',
    actions: [{ label: '关闭', primary: true, onClick: () => api.close() }],
  });
}

async function restoreVersion(docId, version) {
  const ok = await confirmModal({
    title: '恢复这个版本？',
    message: `会先保存当前稿为“恢复前自动保存”，然后写入「${version.label}」。恢复后仍可回到刚才的稿子。`,
    confirmText: '恢复',
  });
  if (!ok) return;
  {
    const currentTab = state.tabs.find((t) => t.docId === docId);
    if (state.annotationPopup.open && state.annotationPopup.docId === docId) flushAnnotationPopup();
    if (currentTab && (currentTab.dirty || currentTab.saveInFlight)) {
      const saved = await saveTab(currentTab, { silent: true });
      if (!saved) return toast('当前稿保存失败，已取消恢复版本', { type: 'error' });
    }
  }
  const result = await bridge.restoreVersion({ docId, revId: version.id });
  if (result.error) return toast(result.message || '恢复失败', { type: 'error' });
  if (state.annotationPopup.open && state.annotationPopup.docId === docId) {
    closeAnnotationPopup({ flush: false });
    closeAnnotationPicker();
  }
  const tab = state.tabs.find((t) => t.docId === docId);
  if (tab) {
    tab.content = result.content;
    tab.savedContent = result.content;
    setTabWordCount(tab, countWords(result.content));
    tab.dirty = false;
    if (result.doc) tab.meta = { ...(tab.meta || {}), ...result.doc };
    if (state.activeId === docId) {
      state.suppressChange = true;
      state.editor.setDoc(result.content);
      state.suppressChange = false;
      updateAnnotationUi();
      renderOutline();
    }
    renderTabs();
    updateStatus();
  }
  for (const modal of state.modalStack.slice()) modal.close();
  toast('已恢复，当前稿仍保留在版本列表里', { type: 'success' });
}



function textToolChangeLabel(type) {
  return type === 'insert' ? '补空行' : type === 'remove' ? '压缩空行' : '去行尾空格';
}

async function prepareTextToolSnapshot(tab, toolLabel) {
  const saved = await saveTab(tab, { force: true, silent: true });
  if (!saved) throw new Error('保存当前稿失败，已取消操作');
  const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const result = await bridge.saveVersion({
    docId: tab.docId,
    label: `${toolLabel}前快照 ${stamp}`,
    note: '文本整理/替换前的自动快照，可在版本历史里恢复；本次操作也可用 Ctrl+Z 单步撤销。',
    kind: 'auto',
  });
  if (result.error) throw new Error(`创建快照失败：${result.message || '未知错误'}`);
}

function openTextToolsModal() {
  const tab = activeTab();
  if (!tab) {
    toast('请先打开一篇文档', { type: 'error' });
    return;
  }
  if (state.vaultLocked) {
    toast('保险箱已锁定', { type: 'error' });
    return;
  }
  if (!textTools) {
    toast('文本工具模块未加载，请重启墨Co', { type: 'error' });
    return;
  }
  const initialSelection = state.editor.getSelection();
  const hasSelection = initialSelection.to > initialSelection.from;
  const scopeSelect = h(
    'select',
    { id: 'text-tool-scope' },
    h('option', { value: 'doc' }, '当前文档'),
    h(
      'option',
      { value: 'selection', selected: hasSelection, disabled: !hasSelection },
      hasSelection ? `当前选区（${formatCount(initialSelection.text.length)} 字）` : '当前选区（未选中）'
    )
  );
  const scopeHint = h('span');
  const updateScopeHint = () => {
    const sel = state.editor.getSelection();
    const currentTab = activeTab();
    const selectionLength = sel.to > sel.from ? sel.text.length : 0;
    const option = scopeSelect.querySelector('option[value="selection"]');
    if (option) {
      option.disabled = selectionLength === 0;
      setText(option, selectionLength > 0 ? `当前选区（${formatCount(selectionLength)} 字）` : '当前选区（未选中）');
      if (selectionLength === 0 && scopeSelect.value === 'selection') scopeSelect.value = 'doc';
    }
    const label =
      scopeSelect.value === 'selection' && selectionLength > 0
        ? `作用范围：当前选区 ${formatCount(selectionLength)} 字`
        : `作用范围：当前文档（${formatCount((currentTab?.content || '').split('\n').length)} 行 / ${formatCount(
            (currentTab?.content || '').length
          )} 字符）`;
    setText(scopeHint, label);
  };
  scopeSelect.addEventListener('change', updateScopeHint);
  const scopeRow = h('div', { class: 'tool-scope' }, scopeSelect, scopeHint);
  updateScopeHint();

  const getRange = () => {
    const currentTab = activeTab();
    if (!currentTab) throw new Error('文档已关闭');
    const sel = state.editor.getSelection();
    if (scopeSelect.value === 'selection' && sel.to > sel.from) {
      return {
        tab: currentTab,
        from: sel.from,
        to: sel.to,
        text: currentTab.content.slice(sel.from, sel.to),
        scope: 'selection',
      };
    }
    return {
      tab: currentTab,
      from: 0,
      to: currentTab.content.length,
      text: currentTab.content,
      scope: 'doc',
    };
  };

  
  const tidyTab = h('div', { class: 'text-tool-section' });
  const tidyMode = h(
    'select',
    { id: 'tidy-mode' },
    h('option', { value: 'both' }, '段落之间补空行，并压缩多余空行'),
    h('option', { value: 'compress' }, '只压缩连续空行（不插入新空行）')
  );
  const tidyTrim = h('input', { id: 'tidy-trim', type: 'checkbox', checked: true });
  const tidyStat = h('div', { class: 'tool-stat' });
  const tidyDiff = h('div', { class: 'diff-preview' });
  const tidyError = h('div', { class: 'form-error' });
  let tidyResult = null;
  const updateTidyPreview = () => {
    try {
      const range = getRange();
      tidyResult = textTools.transformSpacing(range.text, {
        mode: tidyMode.value,
        trimTrailing: tidyTrim.checked,
      });
      const stats = tidyResult.stats;
      setHTML(tidyStat, `原 <strong>${stats.oldLines}</strong> 行 → 新 <strong>${stats.newLines}</strong> 行 · 变化 <strong>${stats.changed}</strong> 处 · 字符 ${stats.charDelta >= 0 ? '+' : ''}${stats.charDelta}`);
      setHTML(tidyDiff, '');
      if (!tidyResult.changed) {
        tidyDiff.appendChild(h('div', { class: 'text-tool-empty' }, '没有需要整理的内容。'));
        return;
      }
      for (const change of tidyResult.changes.slice(0, 12)) {
        tidyDiff.appendChild(
          h(
            'div',
            { class: `diff-line ${change.type === 'insert' ? 'add' : change.type === 'remove' ? 'del' : 'equal'}` },
            `${change.type === 'insert' ? '+' : change.type === 'remove' ? '−' : '~'} 第 ${change.line} 行 · ${textToolChangeLabel(
              change.type
            )}${change.text ? `：${change.text}` : ''}`
          )
        );
      }
      setText(tidyError, '');
    } catch (err) {
      tidyResult = null;
      setText(tidyError, err.message || '预览失败');
    }
  };
  tidyMode.addEventListener('change', updateTidyPreview);
  tidyTrim.addEventListener('change', updateTidyPreview);
  const applyTidy = async () => {
    setText(tidyError, '');
    let range;
    try {
      range = getRange();
      tidyResult = textTools.transformSpacing(range.text, {
        mode: tidyMode.value,
        trimTrailing: tidyTrim.checked,
      });
    } catch (err) {
      setText(tidyError, err.message || '整理失败');
      return;
    }
    if (!tidyResult.changed) {
      setText(tidyError, '没有需要整理的内容');
      return;
    }
    const ok = await confirmModal({
      title: '应用文本整理？',
      message: `作用范围：${range.scope === 'selection' ? '当前选区' : '当前文档'}。将补 ${tidyResult.stats.inserted} 个空行、压缩 ${tidyResult.stats.removed} 个空行、去 ${tidyResult.stats.trimmed} 处行尾空格。应用前会自动保存并创建快照，应用后可用 Ctrl+Z 单步撤销。`,
      confirmText: '应用整理',
    });
    if (!ok) return;
    try {
      await prepareTextToolSnapshot(range.tab, '文本整理');
    } catch (err) {
      setText(tidyError, err.message);
      return;
    }
    
    const fresh = getRange();
    const freshResult = textTools.transformSpacing(fresh.text, {
      mode: tidyMode.value,
      trimTrailing: tidyTrim.checked,
    });
    const oldSelection = state.editor.getSelection();
    if (fresh.scope === 'selection') {
      state.editor.applyChange({
        from: fresh.from,
        to: fresh.to,
        text: freshResult.text,
        selectFrom: fresh.from,
        selectTo: fresh.from + freshResult.text.length,
      });
    } else {
      state.editor.applyChange({
        from: 0,
        to: fresh.text.length,
        text: freshResult.text,
        selectFrom: textTools.mapPosition(fresh.text, freshResult.text, oldSelection.from),
        selectTo: textTools.mapPosition(fresh.text, freshResult.text, oldSelection.to),
      });
    }
    api.close();
    toast('文本整理已应用，可用 Ctrl+Z 单步撤销', {
      type: 'success',
      duration: 5200,
      actionLabel: '撤销',
      onAction: () => state.editor.undo(),
    });
  };
  tidyTab.appendChild(
    h(
      'div',
      { class: 'form-row' },
      h('div', { class: 'form-field' }, h('label', null, '整理方式'), tidyMode),
      h(
        'label',
        { class: 'switch-row', style: 'border:0;padding:0;align-self:end' },
        h('span', null, '同时去除行尾空格'),
        tidyTrim
      )
    )
  );
  tidyTab.appendChild(
    h(
      'div',
      { class: 'form-hint' },
      '只处理普通正文行：跳过代码围栏、标题、列表、引用、表格、HTML 块和 YAML 头。已有空行会被压缩，不会写入隐藏字符。'
    )
  );
  tidyTab.appendChild(tidyStat);
  tidyTab.appendChild(tidyDiff);
  tidyTab.appendChild(tidyError);
  tidyTab.appendChild(
    h(
      'div',
      { class: 'tool-actions' },
      h('button', { class: 'btn-secondary', type: 'button', text: '重新预览', onClick: updateTidyPreview }),
      h('button', { id: 'tidy-apply', class: 'btn-primary', type: 'button', text: '应用整理', onClick: applyTidy })
    )
  );

  
  const replaceTab = h('div', { class: 'text-tool-section', hidden: true });
  const findInput = h('input', { id: 'find-query', type: 'text', placeholder: '要查找的文字或正则表达式', autocomplete: 'off' });
  const replacementInput = h('input', { id: 'find-replacement', type: 'text', placeholder: '替换为（正则模式支持 $1 / $&）', autocomplete: 'off' });
  const replaceMode = h(
    'select',
    { id: 'find-mode' },
    h('option', { value: 'literal' }, '普通查找（按字面匹配，$ 不解析）'),
    h('option', { value: 'regex' }, '正则表达式（JavaScript 语法，g 标志）')
  );
  const caseSensitive = h('input', { id: 'find-case', type: 'checkbox' });
  const replaceStat = h('div', { class: 'tool-stat' });
  const matchList = h('div', { class: 'match-list' });
  const replaceError = h('div', { class: 'form-error' });
  let lastPreview = null;
  const signature = (range) =>
    [range.scope, range.from, range.to, findInput.value, replaceMode.value, caseSensitive.checked ? '1' : '0'].join('|');
  const previewReplace = async () => {
    setText(replaceError, '');
    setText(replaceStat, '正在统计命中…');
    setHTML(matchList, '');
    lastPreview = null;
    let range;
    try {
      range = getRange();
    } catch (err) {
      setText(replaceError, err.message);
      setText(replaceStat, '');
      return;
    }
    if (!findInput.value) {
      setText(replaceError, '查找内容不能为空');
      setText(replaceStat, '');
      return;
    }
    const result = await bridge.textPreview({
      text: range.text,
      query: findInput.value,
      mode: replaceMode.value,
      caseSensitive: caseSensitive.checked,
      limit: 20000,
      previewLimit: 30,
    });
    if (result.error) {
      setText(replaceError, result.message || '匹配失败');
      setText(replaceStat, '');
      return;
    }
    lastPreview = {
      signature: signature(range),
      range,
      total: result.total,
      text: range.text,
    };
    setHTML(replaceStat, `命中 <strong>${formatCount(result.total)}</strong> 处${
      result.truncated ? `（达到 ${formatCount(result.limit)} 处上限）` : ''
    }${result.zeroWidth ? ` · 忽略 ${formatCount(result.zeroWidth)} 个零长度匹配` : ''} · 范围：${
      range.scope === 'selection' ? '当前选区' : '当前文档'
    }`);
    if (!result.matches.length) {
      matchList.appendChild(h('div', { class: 'text-tool-empty' }, '没有命中。'));
      return;
    }
    for (const match of result.matches) {
      matchList.appendChild(
        h(
          'div',
          { class: 'match-item' },
          h('div', { class: 'match-context' },
            h('span', { class: 'match-line' }, `${match.line}:${match.column}`),
            document.createTextNode(match.before || ''),
            h('mark', null, match.text),
            document.createTextNode(match.after || '')
          )
        )
      );
    }
  };
  const applyReplace = async () => {
    setText(replaceError, '');
    if (!findInput.value) {
      setText(replaceError, '查找内容不能为空');
      return;
    }
    let range;
    try {
      range = getRange();
    } catch (err) {
      setText(replaceError, err.message);
      return;
    }
    if (lastPreview && lastPreview.signature !== signature(range)) {
      await previewReplace();
      if (!lastPreview) return;
    }
    const result = await bridge.textReplace({
      text: range.text,
      query: findInput.value,
      replacement: replacementInput.value,
      mode: replaceMode.value,
      caseSensitive: caseSensitive.checked,
      limit: 20000,
      previewLimit: 30,
    });
    if (result.error) {
      setText(replaceError, result.message || '替换失败');
      return;
    }
    if (!result.count) {
      setText(replaceError, result.zeroWidth
        ? '只匹配到零长度位置，未执行替换。请改用包含文字的表达式。'
        : '没有命中，未执行替换。');
      return;
    }
    if (result.count >= 100) {
      const ok = await confirmModal({
        title: '替换较多内容？',
        message: `本次将替换 ${formatCount(result.count)} 处${
          range.scope === 'selection' ? '（仅限当前选区）' : '（当前文档）'
        }。替换前会自动保存并创建快照；替换后可用 Ctrl+Z 单步撤销。`,
        confirmText: '确认替换',
        danger: result.count >= 1000,
      });
      if (!ok) return;
    }
    try {
      await prepareTextToolSnapshot(range.tab, '查找替换');
    } catch (err) {
      setText(replaceError, err.message);
      return;
    }
    const fresh = getRange();
    const freshResult = await bridge.textReplace({
      text: fresh.text,
      query: findInput.value,
      replacement: replacementInput.value,
      mode: replaceMode.value,
      caseSensitive: caseSensitive.checked,
      limit: 20000,
      previewLimit: 30,
    });
    if (freshResult.error) {
      setText(replaceError, freshResult.message || '替换失败');
      return;
    }
    if (!freshResult.count) {
      setText(replaceError, '保存后重新计算没有命中，未执行替换。');
      return;
    }
    const oldSelection = state.editor.getSelection();
    if (fresh.scope === 'selection') {
      state.editor.applyChange({
        from: fresh.from,
        to: fresh.to,
        text: freshResult.text,
        selectFrom: fresh.from,
        selectTo: fresh.from + freshResult.text.length,
      });
    } else {
      state.editor.applyChange({
        from: 0,
        to: fresh.text.length,
        text: freshResult.text,
        selectFrom: textTools.mapPosition(fresh.text, freshResult.text, oldSelection.from),
        selectTo: textTools.mapPosition(fresh.text, freshResult.text, oldSelection.to),
      });
    }
    api.close();
    toast(`已替换 ${formatCount(freshResult.count)} 处，可用 Ctrl+Z 单步撤销`, {
      type: 'success',
      duration: 5600,
      actionLabel: '撤销',
      onAction: () => state.editor.undo(),
    });
  };
  replaceTab.appendChild(
    h(
      'div',
      { class: 'form-row' },
      h('div', { class: 'form-field' }, h('label', null, '查找'), findInput),
      h('div', { class: 'form-field' }, h('label', null, '替换为'), replacementInput)
    )
  );
  replaceTab.appendChild(
    h(
      'div',
      { class: 'form-row' },
      h('div', { class: 'form-field' }, h('label', null, '匹配方式'), replaceMode),
      h(
        'label',
        { class: 'switch-row', style: 'border:0;padding:0;align-self:end' },
        h('span', null, '区分大小写'),
        caseSensitive
      )
    )
  );
  replaceTab.appendChild(
    h(
      'div',
      { class: 'form-hint' },
      '普通模式完全按字面替换，替换串里的 $ 不会解析；正则模式支持捕获组 $1、$&、$<name>。零长度匹配会被忽略，最多 20,000 处；超过上限会整体拒绝而不是部分替换。正则在工作线程执行，超过 1.5 秒会自动中止，界面不会卡死。'
    )
  );
  replaceTab.appendChild(replaceStat);
  replaceTab.appendChild(matchList);
  replaceTab.appendChild(replaceError);
  replaceTab.appendChild(
    h(
      'div',
      { class: 'tool-actions' },
      h('button', { id: 'find-preview', class: 'btn-secondary', type: 'button', text: '预览匹配', onClick: previewReplace }),
      h('button', { id: 'find-apply', class: 'btn-primary', type: 'button', text: '全部替换', onClick: applyReplace })
    )
  );

  const tabBar = h('div', { class: 'text-tool-tabs' });
  const tidyTabButton = h('button', { id: 'text-tab-tidy', class: 'text-tool-tab active', type: 'button' }, '自动整理');
  const replaceTabButton = h('button', { id: 'text-tab-replace', class: 'text-tool-tab', type: 'button' }, '查找替换');
  const switchTab = (which) => {
    tidyTabButton.classList.toggle('active', which === 'tidy');
    replaceTabButton.classList.toggle('active', which === 'replace');
    tidyTab.hidden = which !== 'tidy';
    replaceTab.hidden = which !== 'replace';
  };
  tidyTabButton.addEventListener('click', () => switchTab('tidy'));
  replaceTabButton.addEventListener('click', () => switchTab('replace'));
  tabBar.appendChild(tidyTabButton);
  tabBar.appendChild(replaceTabButton);

  updateTidyPreview();
  let api;
  const body = h('div', null, tabBar, scopeRow, tidyTab, replaceTab);
  api = openModal({
    title: '文本整理与替换',
    subtitle: `当前文档：${tab.title}${tab.meta?.path ? ` · ${tab.meta.path}` : ''}`,
    body,
    width: 'wide',
    actions: [{ label: '关闭', primary: true, onClick: () => api.close() }],
  });
}





function imageSelectionRange() {
  const selection = state.editor?.getSelection();
  return selection ? { from: selection.from, to: selection.to } : { from: 0, to: 0 };
}

async function insertImageFromPath(filePath, options = {}) {
  const tab = activeTab();
  if (!tab) {
    toast('请先打开要插入图片的文档', { type: 'error' });
    return null;
  }
  if (state.readOnly) {
    toast('只读备份不能插入图片', { type: 'error' });
    return null;
  }
  const result = await bridge.importImagePath({ docId: tab.docId, path: filePath });
  if (result.error) {
    toast(result.message || '插入图片失败', { type: 'error', duration: 6000 });
    return null;
  }
  if (state.workspace) {
    state.workspace.assets = state.workspace.assets || [];
    if (!state.workspace.assets.some((item) => item.id === result.asset.id)) {
      state.workspace.assets.push(result.asset);
    }
  }
  const caption =
    options.caption !== undefined
      ? String(options.caption || '')
      : String(filePath.split(/[\\/]/).pop() || result.asset.name || '')
          .replace(/\.[^.]+$/, '')
          .slice(0, 120);
  const markdown = window.InkImageRefs.buildImageMarkdown({
    src: `/${result.asset.path}`,
    alt: caption,
    title: options.title || '',
    width: options.width ?? 60,
    align: options.align || 'center',
  });
  const range = options.range || imageSelectionRange();
  state.editor.applyChange({
    from: range.from,
    to: range.to,
    text: `\n\n${markdown}\n\n`,
    selectFrom: range.from + 2 + markdown.length + 2,
    selectTo: range.from + 2 + markdown.length + 2,
  });
  state.editor.refreshImages();
  const total = result.stats ? `；工作区图片 ${result.stats.count} 张 / ${(result.stats.totalBytes / 1024 / 1024).toFixed(2)}MB` : '';
  toast(`图片已插入${total}`, {
    type: 'success',
    duration: 5000,
    actionLabel: '打开位置',
    onAction: () => bridge.showInFolder(filePath),
  });
  refreshAssetStats().catch(() => {});
  return result;
}

async function handleEditorImageFiles(files, from, to) {
  const tab = activeTab();
  if (!tab || state.readOnly) return;
  const list = Array.from(files || []).filter((file) => {
    if (file.type && file.type.startsWith('image/')) return true;
    return /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name || '');
  });
  if (!list.length) return;
  const parts = [];
  for (const file of list) {
    let result = null;
    if (file.path) {
      result = await bridge.importImagePath({ docId: tab.docId, path: file.path });
    } else {
      const buffer = await file.arrayBuffer();
      result = await bridge.importImageBuffer({
        docId: tab.docId,
        name: file.name || 'image.png',
        data: buffer,
      });
    }
    if (result?.error) {
      toast(result.message || '图片导入失败', { type: 'error', duration: 6000 });
      continue;
    }
    if (state.workspace && result.asset) {
      state.workspace.assets = state.workspace.assets || [];
      if (!state.workspace.assets.some((item) => item.id === result.asset.id)) {
        state.workspace.assets.push(result.asset);
      }
    }
    const caption = String(file.name || result.asset.name || '')
      .replace(/\.[^.]+$/, '')
      .slice(0, 120);
    parts.push(
      window.InkImageRefs.buildImageMarkdown({
        src: `/${result.asset.path}`,
        alt: caption,
        width: 60,
        align: 'center',
      })
    );
  }
  if (!parts.length) return;
  state.editor.applyChange({
    from,
    to,
    text: `\n\n${parts.join('\n\n')}\n\n`,
  });
  state.editor.refreshImages();
  refreshAssetStats().catch(() => {});
  toast(`已插入 ${parts.length} 张图片`, { type: 'success' });
}

function openInsertImageModal() {
  const tab = activeTab();
  if (!tab) {
    toast('请先打开要插入图片的文档', { type: 'error' });
    return;
  }
  if (state.readOnly) {
    toast('只读备份不能插入图片', { type: 'error' });
    return;
  }
  let filePath = '';
  const pathInput = h('input', { type: 'text', readonly: 'readonly', placeholder: '尚未选择图片' });
  const caption = h('input', { type: 'text', placeholder: '图注（可留空）', maxlength: '200' });
  const width = h(
    'select',
    null,
    [40, 60, 80, 100].map((value) => h('option', { value: String(value), selected: value === 60 }, `${value}%`))
  );
  const align = h(
    'select',
    null,
    h('option', { value: 'left' }, '左对齐'),
    h('option', { value: 'center', selected: true }, '居中'),
    h('option', { value: 'right' }, '右对齐')
  );
  const hint = h('div', { class: 'form-hint' }, '支持 PNG / JPEG / GIF / WebP / BMP，单张 ≤256MB。图片会复制到工作区 assets/（保险箱内加密）。插入后单击图片可修改图注、宽度与对齐。');
  const pick = async () => {
    const result = await bridge.pickImage();
    if (result.canceled) return;
    if (result.error) {
      toast(result.message || '选择图片失败', { type: 'error' });
      return;
    }
    filePath = result.path;
    pathInput.value = filePath;
    if (!caption.value) caption.value = filePath.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  };
  let api;
  const body = h(
    'div',
    null,
    h(
      'div',
      { class: 'image-path-row' },
      pathInput,
      h('button', { class: 'btn-secondary', type: 'button', text: '选择图片…', onClick: pick })
    ),
    h('div', { class: 'form-field', style: 'margin-top:10px' }, h('label', null, '图注'), caption),
    h(
      'div',
      { class: 'form-row' },
      h('div', { class: 'form-field' }, h('label', null, '宽度'), width),
      h('div', { class: 'form-field' }, h('label', null, '对齐'), align)
    ),
    hint
  );
  api = openModal({
    title: '插入图片',
    subtitle: tab.meta?.path || tab.title,
    body,
    width: 'wide',
    actions: [
      { label: '取消', onClick: () => api.close() },
      {
        label: '插入',
        primary: true,
        onClick: async () => {
          if (!filePath) {
            toast('请先选择一张图片', { type: 'error' });
            return;
          }
          const result = await insertImageFromPath(filePath, {
            caption: caption.value,
            width: Number(width.value) || 60,
            align: align.value,
          });
          if (result) api.close();
        },
      },
    ],
  });
}

function openImageEditor(info = {}) {
  const tab = activeTab();
  if (!tab || !info.src) return;
  const apiRefs = window.InkImageRefs;
  const meta = info.meta || { width: 60, align: 'center' };
  const imageRel = apiRefs.resolveImagePath(info.docPath || tab.meta?.path || '', info.src);
  const asset = (state.workspace?.assets || []).find((item) => item.path === imageRel);
  const caption = h('input', { type: 'text', value: info.alt || '', maxlength: '200' });
  const title = h('input', { type: 'text', value: info.title || '', maxlength: '200', placeholder: '可留空' });
  const width = h(
    'select',
    null,
    [40, 60, 80, 100].map((value) =>
      h('option', { value: String(value), selected: Number(meta.width) === value }, `${value}%`)
    )
  );
  const align = h(
    'select',
    null,
    ['left', 'center', 'right'].map((value) =>
      h('option', { value, selected: (meta.align || 'center') === value }, value === 'left' ? '左对齐' : value === 'right' ? '右对齐' : '居中')
    )
  );
  const infoLine = h(
    'div',
    { class: 'form-hint' },
    asset
      ? `${(asset.size / 1024 / 1024).toFixed(2)} MB · ${asset.mime} · 引用路径 ${asset.path}`
      : `引用路径：${info.src}`
  );
  let api;
  const body = h(
    'div',
    null,
    h('div', { class: 'form-field' }, h('label', null, '图注（alt）'), caption),
    h('div', { class: 'form-field' }, h('label', null, '标题（title）'), title),
    h(
      'div',
      { class: 'form-row' },
      h('div', { class: 'form-field' }, h('label', null, '宽度'), width),
      h('div', { class: 'form-field' }, h('label', null, '对齐'), align)
    ),
    infoLine,
    h('div', { class: 'form-hint' }, '宽度/对齐会写成一行不可见的 HTML 注释元数据，不改变标准 Markdown 图片语法。')
  );
  const save = () => {
    if (state.readOnly) {
      toast('只读备份不能修改图片信息', { type: 'error' });
      return;
    }
    const markdown = apiRefs.buildImageMarkdown({
      src: info.src,
      alt: caption.value,
      title: title.value,
      width: Number(width.value) || 60,
      align: align.value,
    });
    state.editor.applyChange({ from: info.from, to: info.to, text: markdown });
    state.editor.refreshImages();
    api.close();
  };
  const remove = async (trashAsset) => {
    if (state.readOnly) {
      toast('只读备份不能移除图片', { type: 'error' });
      return;
    }
    state.editor.applyChange({ from: info.from, to: info.to, text: '' });
    state.editor.refreshImages();
    if (trashAsset && imageRel) {
      const result = await bridge.removeImageAsset({ assetPath: imageRel, docId: tab.docId, trash: true });
      if (result.error) {
        toast(`引用已移除，但资产回收失败：${result.message}`, { type: 'error', duration: 6000 });
      } else {
        toast('图片引用和资产已移入回收站', { type: 'success' });
      }
    } else {
      toast('图片引用已移除，资产仍保留在 assets/', { type: 'info' });
    }
    refreshAssetStats().catch(() => {});
    api.close();
  };
  const actions = [
    { label: '取消', onClick: () => api.close() },
    {
      label: '仅移除引用',
      danger: false,
      onClick: () => remove(false),
    },
    ...(asset && !state.readOnly
      ? [
          {
            label: '移除并回收资产',
            danger: true,
            onClick: async () => {
              const ok = await confirmModal({
                title: '把图片资产也移入回收站？',
                message: '如果这张图片仍被其它文档引用，墨Co会拒绝删除资产。回收站可恢复。',
                confirmText: '移除并回收',
                danger: true,
              });
              if (ok) await remove(true);
            },
          },
        ]
      : []),
    { label: '保存', primary: true, onClick: save },
  ];
  api = openModal({
    title: '图片信息',
    subtitle: tab.meta?.path || tab.title,
    body,
    width: 'wide',
    actions,
  });
}
async function openExportModal(preferredScope = null, options = {}) {
  if (state.annotationPopup.open) flushAnnotationPopup();
  await saveAllTabs();
  if (!state.workspace) {
    toast('请先打开一个工作区', { type: 'error' });
    return;
  }
  const tab = options.docId ? { docId: options.docId, title: state.docs[options.docId]?.title, meta: state.docs[options.docId] } : activeTab();
  const validScopes = new Set(['doc', 'selected', 'volume', 'book']);
  let scope = validScopes.has(preferredScope) ? preferredScope : tab ? 'doc' : 'book';
  if (preferredScope === 'folder') {
    scope = 'selected';
    options.preselectFolder = options.folderPath || '';
  }
  if (scope === 'doc' && !tab) scope = 'book';
  let format = 'epub';
  let chapterSelection = new Set();
  const chapters = orderedChaptersForUI();
  const volumes = [...(state.volumes || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
  const volumeFolder = (volume) => volume.folder || (volume.title && volume.title !== '未分卷' ? `正文/${volume.title}` : '');
  const initialDocId = options.docId || tab?.docId || chapters[0]?.id;
  const currentVolume = (() => {
    const doc = state.docs[initialDocId];
    if (doc?.volumeId) return volumes.find((volume) => volume.id === doc.volumeId);
    if (options.folderPath) {
      const volume = volumes.find((item) => volumeFolder(item) === options.folderPath);
      if (volume) return volume;
    }
    return null;
  })();
  if (scope === 'volume' && !currentVolume) scope = tab ? 'doc' : 'book';
  const folderDocs = options.preselectFolder
    ? chapters.filter((doc) => doc.path === options.preselectFolder || doc.path.startsWith(`${options.preselectFolder}/`))
    : [];
  const defaultSelected = () => {
    if (scope === 'doc') return new Set(initialDocId ? [initialDocId] : []);
    if (scope === 'volume' && currentVolume) {
      return new Set(chapters.filter((doc) => doc.volumeId === currentVolume.id).map((doc) => doc.id));
    }
    if (options.preselectFolder) return new Set(folderDocs.map((doc) => doc.id));
    return new Set(chapters.map((doc) => doc.id));
  };
  chapterSelection = defaultSelected();
  const formats = [
    { id: 'epub', name: 'EPUB3', ext: '.epub', note: '电子书 / 手机阅读' },
    { id: 'html', name: 'HTML', ext: '.html', note: '单文件离线分享' },
    { id: 'pdf', name: 'PDF', ext: '.pdf', note: '打印阅读' },
    { id: 'docx', name: 'Word', ext: '.docx', note: '编辑投稿' },
    { id: 'md', name: 'Markdown', ext: '.md', note: '原始稿' },
    { id: 'txt', name: '纯文本', ext: '.txt', note: '通用备份' },
  ];
  const formatGrid = h('div', { class: 'export-grid' });
  const formatButtons = new Map();
  for (const item of formats) {
    const button = h(
      'button',
      {
        class: `export-format ${item.id === format ? 'selected' : ''}`,
        type: 'button',
        dataset: { format: item.id },
        title: item.note,
      },
      h('strong', null, item.name),
      h('span', { class: 'ext' }, item.ext),
      h('span', { class: 'ext', style: 'color:var(--text-3)' }, item.note)
    );
    button.addEventListener('click', () => {
      if (button.dataset.disabled === '1') {
        toast(button.dataset.disabledReason || '当前范围不能用这个格式', { type: 'error', duration: 4000 });
        return;
      }
      format = item.id;
      formatButtons.forEach((node, id) => node.classList.toggle('selected', id === format));
      updateOptionVisibility();
      if (typeof updateAnnotationExportHint === 'function') updateAnnotationExportHint();
    });
    formatButtons.set(item.id, button);
    formatGrid.appendChild(button);
  }
  const scopeRow = h('div', { class: 'export-scope' });
  const scopeButtons = new Map();
  const scopeDefs = [
    ['doc', '当前文档', !tab],
    ['selected', '所选章节', false],
    ['volume', `当前卷${currentVolume ? ` · ${currentVolume.title}` : ''}`, !currentVolume],
    ['book', '整本书 / 全部正文', false],
  ];
  for (const [id, label, disabled] of scopeDefs) {
    const button = h(
      'button',
      { class: `export-scope-btn ${scope === id ? 'selected' : ''}`, type: 'button', dataset: { scope: id }, disabled },
      label
    );
    button.addEventListener('click', () => {
      if (disabled) return;
      scope = id;
      if (id === 'doc') chapterSelection = new Set(initialDocId ? [initialDocId] : []);
      else if (id === 'volume' && currentVolume) {
        chapterSelection = new Set(chapters.filter((doc) => doc.volumeId === currentVolume.id).map((doc) => doc.id));
      } else if (id === 'book') chapterSelection = new Set(chapters.map((doc) => doc.id));
      scopeButtons.forEach((node, key) => node.classList.toggle('selected', key === id));
      if (title) title.value = id === 'doc' ? tab?.title || state.workspace.name || '' : state.workspace.name || '';
      renderChapterChecks();
      schedulePreflight();
    });
    scopeButtons.set(id, button);
    scopeRow.appendChild(button);
  }
  const chapterList = h('div', { class: 'export-chapter-list' });
  const formatHint = h('div', { class: 'form-hint' });
  const renderChapterChecks = () => {
    setHTML(chapterList, '');
    const byVolume = new Map();
    for (const doc of chapters) {
      const volume = volumes.find((item) => item.id === doc.volumeId);
      const key = volume?.title || '未分卷';
      if (!byVolume.has(key)) byVolume.set(key, []);
      byVolume.get(key).push(doc);
    }
    for (const [volumeTitle, docs] of byVolume) {
      chapterList.appendChild(h('div', { class: 'export-volume-head' }, volumeTitle));
      for (const doc of docs) {
        const checkbox = h('input', {
          type: 'checkbox',
          checked: chapterSelection.has(doc.id),
        });
        checkbox.addEventListener('change', () => {
          if (scope !== 'selected') {
            scope = 'selected';
            scopeButtons.forEach((node, key) => node.classList.toggle('selected', key === 'selected'));
            chapterSelection = new Set(chapters.map((item) => (chapterSelection.has(item.id) ? item.id : null)).filter(Boolean));
          }
          if (checkbox.checked) chapterSelection.add(doc.id);
          else chapterSelection.delete(doc.id);
          schedulePreflight();
        });
        chapterList.appendChild(
          h(
            'label',
            { class: 'export-chapter-item' },
            checkbox,
            h('span', null, doc.title || '未命名'),
            h('span', { class: 'chars' }, `${formatCount(doc.wordCount || 0)} 字`)
          )
        );
      }
    }
  };
  renderChapterChecks();
  const title = h('input', {
    type: 'text',
    value: scope === 'doc' ? tab?.title || state.workspace.name || '' : state.workspace.name || '',
    placeholder: '书名',
  });
  const author = h('input', {
    type: 'text',
    value: state.settings?.writing.author || state.workspace.author || '',
    placeholder: '作者署名（可留空）',
  });
  const language = h(
    'select',
    null,
    [
      ['zh-CN', '简体中文（zh-CN）'],
      ['zh-TW', '繁體中文（zh-TW）'],
      ['en', 'English（en）'],
      ['ja', '日本語（ja）'],
    ].map(([value, label]) => h('option', { value, selected: value === 'zh-CN' }, label))
  );
  let coverPath = '';
  const coverLabel = h('span', { class: 'form-hint' }, '未选择时自动生成文字封面（SVG）。');
  const pickCover = async () => {
    const result = await bridge.pickCover();
    if (result.canceled) return;
    if (result.error) return toast(result.message || '选择封面失败', { type: 'error' });
    coverPath = result.path;
    setText(coverLabel, `已选择：${coverPath}`);
  };
  const coverRow = h(
    'div',
    { class: 'image-path-row' },
    h('button', { class: 'mini-btn', type: 'button', text: '选择封面图片…', onClick: pickCover }),
    coverLabel
  );
  const toc = h('input', { type: 'checkbox', checked: true });
  const includeResearch = h('input', { type: 'checkbox' });
  const includeNotes = h('input', { type: 'checkbox' });
  const includeRelatedFiles = h('input', { type: 'checkbox' });
  const splitAnnotations = h('input', { type: 'checkbox', checked: true });
  const annotationRow = h(
    'label',
    { class: 'switch-row anno-export-row', hidden: true },
    h('span', null, '批注分开导出（正文 + 批注文件）'),
    splitAnnotations
  );
  const annotationHint = h('div', { class: 'anno-export-hint', hidden: true });
  const optionsBlock = h(
    'div',
    { class: 'setting-block', style: 'margin-top:8px' },
    h('div', { class: 'form-row' },
      h('div', { class: 'form-field' }, h('label', null, '书名'), title),
      h('div', { class: 'form-field' }, h('label', null, '作者'), author)
    ),
    h('div', { class: 'form-row' },
      h('div', { class: 'form-field' }, h('label', null, '语言'), language),
      h('div', { class: 'form-field' }, h('label', null, '封面（EPUB）'), coverRow)
    ),
    h('div', { class: 'switch-list', style: 'border-top:0;padding-top:2px' },
      h('label', { class: 'switch-row' }, h('span', null, '生成目录'), toc),
      annotationRow,
      h('label', { class: 'switch-row' }, h('span', null, '包含与所选章节相关的资料文档（默认否）'), includeResearch),
      h('label', { class: 'switch-row' }, h('span', null, '包含所选章节的灵感便签（默认否）'), includeNotes),
      h(
        'label',
        { class: 'switch-row' },
        h('span', null, tr('连文件相关资料一起导出（只复制所选文档引用的图片等资料）')),
        includeRelatedFiles
      )
    ),
    annotationHint
  );
  const info = h('div', { class: 'form-hint' });
  const warning = h('div', { class: 'export-warning', hidden: true });
  const error = h('div', { class: 'form-error' });
  const progressWrap = h('div', { hidden: true },
    h('div', { class: 'export-progress' }, h('i')),
    h('div', { class: 'form-hint', id: 'export-progress-label' })
  );
  const preflightBox = h('div', { class: 'form-hint' });
  let lastPreflight = null;
  let preflightTimer = null;
  let exporting = false;
  let jobId = null;
  const scopePayload = () => {
    const payload = {
      scope,
      docId: scope === 'doc' ? initialDocId : undefined,
      docIds: [...chapterSelection],
      volumeId: scope === 'volume' ? currentVolume?.id : undefined,
      includeResearch: includeResearch.checked,
      includeNotes: includeNotes.checked,
      includeRelatedFiles: includeRelatedFiles.checked,
      splitAnnotations: splitAnnotations.checked,
    };
    if (scope === 'doc') payload.content = tab?.docId === initialDocId ? tab?.content : undefined;
    return payload;
  };
  const updateAnnotationExportHint = () => {
    const count = Number(lastPreflight?.annotationCount) || 0;
    annotationRow.hidden = count <= 0;
    annotationHint.hidden = count <= 0;
    if (count <= 0) {
      annotationHint.textContent = '';
      return;
    }
    const docs = (lastPreflight.annotationDocs || [])
      .slice(0, 4)
      .map((item) => `${item.title}（${item.count}）`)
      .join('、');
    const more = (lastPreflight.annotationDocs || []).length > 4 ? ' 等' : '';
    const importable = format === 'md' || format === 'txt';
    const portability = importable
      ? ''
      : '当前自动识别并合并导入适用于 Markdown / TXT 正文；此格式的正文供阅读/投稿，批注文件可单独打开查看。';
    const fmtName = formats.find((item) => item.id === format)?.name || format.toUpperCase();
    annotationHint.textContent = splitAnnotations.checked
      ? `本范围含 ${count} 条批注：${docs}${more}。将分开保存为干净正文（${fmtName}，不含任何批注）与同目录批注文件（正文文件名 + .批注.md），软件导入时可自动识别配对。${portability}`
      : `本范围含 ${count} 条批注：${docs}${more}。已关闭批注文件导出，正文仍只包含干净正文，批注不会写入正文文件。`;
  };
  const updateOptionVisibility = () => {
    optionsBlock.hidden = false;
    coverRow.parentElement.style.opacity = format === 'epub' || format === 'html' ? '1' : '.55';
  };
  const applyAvailability = (preflight) => {
    lastPreflight = preflight;
    if (!preflight || preflight.error) return;
    for (const [id, button] of formatButtons) {
      const ok = preflight.availability[id] !== false;
      button.dataset.disabled = ok ? '0' : '1';
      button.dataset.disabledReason =
        id === 'md' || id === 'txt'
          ? includeRelatedFiles.checked
            ? tr('导出范围里有缺失或无法解析的图片，无法完整导出相关资料。请先修复。')
            : tr('包含图片，无法完整保存为纯文本。请改用 HTML / Word / PDF / EPUB，勾选“连文件相关资料一起导出”，或选择“文字 + 图片路径清单”。')
          : '导出范围里有缺失或无法解析的图片，请先修复。';
      button.classList.toggle('disabled', !ok);
      if (!ok && format === id) {
        format = preflight.availability.epub !== false ? 'epub' : 'html';
        formatButtons.forEach((node, key) => node.classList.toggle('selected', key === format));
      }
    }
    const selectedChapters = preflight.chapters || [];
    const volumeTitles = [...new Set(selectedChapters.map((item) => item.volumeTitle).filter(Boolean))];
    setText(preflightBox, `将导出 ${preflight.chapterCount} 篇 · ${formatCount(preflight.chars)} 字 · 预计 ${(preflight.estimatedBytes / 1024 / 1024).toFixed(2)} MB · 图片 ${preflight.images.length} 张${preflight.missing.length ? ` · 缺失 ${preflight.missing.length} 张` : ''}${preflight.annotationCount ? ` · 批注 ${preflight.annotationCount} 条` : ''}${volumeTitles.length ? ` · ${volumeTitles.join(' / ')}` : ''}`);
    splitAnnotations.disabled = !(preflight.annotationCount > 0);
    updateAnnotationExportHint();
    const warnings = [];
    if (preflight.missing.length) {
      warnings.push(
        `有 ${preflight.missing.length} 张图片缺失或无法解析，HTML/Word/PDF/EPUB 已停用：` +
          preflight.missing.slice(0, 4).map((item) => `${item.docTitle} 第 ${item.line} 行（${item.src}）`).join('；')
      );
    }
    if (preflight.hasImages) {
      warnings.push(
        includeRelatedFiles.checked
          ? tr('图片等资料会复制到导出文件旁的 .materials 文件夹；Markdown 正文使用相对路径，TXT 保持纯文字。')
          : 'Markdown / 纯文本无法完整保存图片，已置灰。'
      );
    }
    if (state.workspace.type === 'vault') {
      const materialsNote = includeRelatedFiles.checked ? '、相关资料文件夹' : '';
      warnings.push(
        preflight.annotationCount > 0 && splitAnnotations.checked
          ? `保险箱导出会在工作区外生成明文文件（正文、批注文件与图片${materialsNote}）。请妥善保管导出产物。`
          : `保险箱导出会在工作区外生成明文文件（HTML/Word/PDF/EPUB/图片${materialsNote}）。请妥善保管导出产物。`
      );
    }
    warning.hidden = warnings.length === 0;
    setHTML(warning, '');
    if (warnings.length) {
      const strong = h('strong', null, '导出提醒');
      warning.appendChild(strong);
      for (const text of warnings) warning.appendChild(h('div', null, text));
    }
    if (typeof advanced !== 'undefined') advanced.hidden = !preflight.hasImages;
    const blockedFormats = [...formatButtons.entries()].filter(([, node]) => node.dataset.disabled === '1').map(([id]) => formats.find((item) => item.id === id)?.name).filter(Boolean);
    setText(formatHint, blockedFormats.length
      ? `当前范围不能使用：${blockedFormats.join(' / ')}。${preflight.hasImages ? '纯文本无法完整保存图片；缺失图片会让需要图片的格式停用。' : '请先修复缺失图片。'}`
      : preflight.hasImages
        ? includeRelatedFiles.checked
          ? tr('图片会内嵌到 HTML / Word / PDF / EPUB；Markdown / TXT 会把引用的资料复制到 .materials 文件夹。')
          : '图片会内嵌到 HTML / Word / PDF / EPUB；TXT / Markdown 因不能完整携带图片而停用。'
        : '整本 / 所选章节会按 manifest 顺序导出。');
    submitButton.disabled = exporting || preflight.chapterCount === 0 || (preflight.missing.length > 0 && !['md', 'txt'].includes(format));
  };
  const runPreflight = async () => {
    if (!chapters.length) {
      setText(preflightBox, '这个工作区还没有正文章节。');
      return;
    }
    const payload = scopePayload();
    if (scope === 'selected' && !payload.docIds.length) {
      setText(preflightBox, '请至少勾选一章。');
      submitButton.disabled = true;
      return;
    }
    setText(preflightBox, '正在统计章节、批注与图片…');
    const result = await bridge.preflightExport(payload);
    if (result.error) {
      if (result.error === 'images-blocked') {
        setText(preflightBox, result.message);
        return;
      }
      setText(preflightBox, result.message || '统计失败');
      return;
    }
    applyAvailability(result);
  };
  const schedulePreflight = () => {
    clearTimeout(preflightTimer);
    preflightTimer = setTimeout(runPreflight, 120);
  };
  for (const input of [includeResearch, includeNotes, includeRelatedFiles, toc]) input.addEventListener('change', schedulePreflight);
  splitAnnotations.addEventListener('change', () => {
    updateAnnotationExportHint();
    
    if (lastPreflight) applyAvailability(lastPreflight);
  });
  const advanced = h(
    'button',
    {
      class: 'mini-btn',
      type: 'button',
      text: '高级：导出文字 + 图片路径清单…',
      hidden: true,
      onClick: async () => {
        if (!lastPreflight?.hasImages) return;
        const ok = await confirmModal({
          title: '导出不完整的纯文本稿？',
          message: '这会把图片替换为文字/路径清单，图片文件本身不会随导出文件打包。分享或换电脑时请同时复制 assets/ 目录。是否继续？',
          confirmText: '仍然导出',
          danger: true,
        });
        if (!ok) return;
        format = format === 'txt' ? 'txt' : 'md';
        formatButtons.forEach((node, key) => node.classList.toggle('selected', key === format));
        await submit(null, { allowIncompleteImages: true });
      },
    }
  );
  const infoLine = h(
    'div',
    { class: 'form-hint' },
    'EPUB3 会生成标准 mimetype、container.xml、content.opf、nav.xhtml 与合法 XHTML；图片内嵌在电子书中。导出前会自动保存当前稿。'
  );
  const submitButton = h('button', { class: 'btn-primary', type: 'button', text: '开始导出' });
  let api;
  const submit = async (_api, { allowIncompleteImages = false } = {}) => {
    if (exporting) return;
    setText(error, '');
    if (!title.value.trim()) {
      setText(error, '请填写书名');
      title.focus();
      return;
    }
    if (!lastPreflight) await runPreflight();
    if (!lastPreflight || lastPreflight.error) {
      setText(error, '还不能导出：请先选择章节并等待统计完成');
      return;
    }
    if (scope === 'selected' && !chapterSelection.size) {
      setText(error, '请至少勾选一章');
      return;
    }
    const payload = {
      ...scopePayload(),
      format,
      title: title.value.trim(),
      author: author.value.trim(),
      language: language.value,
      coverPath,
      toc: toc.checked,
      allowIncompleteImages,
      jobId: `ui-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    };
    exporting = true;
    jobId = payload.jobId;
    submitButton.disabled = true;
    setText(submitButton, '导出中…');
    progressWrap.hidden = false;
    $('.export-progress i', progressWrap).style.width = '3%';
    setText($('#export-progress-label'), '准备导出…');
    const unsubscribe = bridge.onExportProgress((progress) => {
      if (!progress || progress.jobId !== jobId) return;
      if (progress.percent !== undefined) $('.export-progress i', progressWrap).style.width = `${Math.max(3, Math.min(100, progress.percent))}%`;
      if (progress.message) setText($('#export-progress-label'), progress.message);
    });
    setSaveStatus('导出中…', 'saving');
    try {
      await saveAllTabs();
      const result = await bridge.exportRun(payload);
      if (result.canceled) {
        progressWrap.hidden = true;
        return;
      }
      if (result.error) {
        setText(error, result.message || '导出失败');
        if (result.details?.length) {
          error.textContent += `：${result.details.slice(0, 3).map((item) => `${item.docTitle || ''} ${item.src || ''}`).join('；')}`;
        }
        setSaveStatus('导出失败', 'error');
        return;
      }
      state.lastExportPath = result.path;
      state.settings.writing.author = author.value.trim();
      scheduleSettingsSave();
      api.close();
      setSaveStatus('已保存', 'saved');
      const extras = [];
      if (result.annotationPath) extras.push(`批注 ${result.annotationPath}`);
      if (result.materialsPath) extras.push(`相关资料 ${result.materialsPath}（${result.materialsCount || 0} 个文件）`);
      const exportMessage = extras.length
        ? `导出完成：正文 ${result.path}；${extras.join('；')}`
        : `导出完成：${result.path}`;
      toast(exportMessage, {
        type: 'success',
        duration: result.annotationPath ? 10000 : 8000,
        actionLabel: '打开所在文件夹',
        onAction: () => bridge.showInFolder(result.path),
      });
    } catch (err) {
      setText(error, err.message || '导出失败');
      setSaveStatus('导出失败', 'error');
    } finally {
      unsubscribe?.();
      exporting = false;
      jobId = null;
      if (api.backdrop.isConnected) {
        submitButton.disabled = false;
        setText(submitButton, '开始导出');
      }
    }
  };
  submitButton.addEventListener('click', () => submit());
  api = openModal({
    title: '导出文档集',
    subtitle: '电子书 / 离线交付 · 导出范围严格等于勾选章节',
    body: h(
      'div',
      null,
      h('div', { class: 'form-field' }, h('label', null, '格式'), formatGrid),
      formatHint,
      h('div', { class: 'form-field' }, h('label', null, '范围'), scopeRow),
      h('div', { class: 'form-field' }, h('label', null, '章节清单（按 manifest 顺序）'), chapterList),
      preflightBox,
      warning,
      optionsBlock,
      infoLine,
      advanced,
      progressWrap,
      error
    ),
    width: 'xwide',
    actions: [
      {
        label: '取消',
        onClick: async () => {
          if (exporting && jobId) {
            await bridge.cancelExport(jobId);
            toast('正在取消导出…', { type: 'info' });
            return;
          }
          api.close();
        },
      },
      {
        label: '开始导出',
        primary: true,
        onClick: (_api, button) => {
          submit();
        },
      },
    ],
  });
  const modalButtons = [...api.footer.querySelectorAll('button')];
  const primary = modalButtons.find((button) => button.textContent === '开始导出');
  if (primary) {
    primary.replaceWith(submitButton);
  }
  updateOptionVisibility();
  runPreflight();
}


async function openPreview() {
  const tab = activeTab();
  if (!tab) {
    toast('请先打开一篇文档', { type: 'error' });
    return;
  }
  const result = await bridge.renderMarkdown(tab.content);
  if (result.error) return toast(result.message || '预览生成失败', { type: 'error' });
  const container = h('div', { class: 'preview-book' });
  setHTML(container, result.html);
  const docPath = tab.meta?.path || state.docs[tab.docId]?.path || '';
  const refs = window.InkImageRefs?.findImages(tab.content) || [];
  const previewImages = $$('img', container);
  previewImages.forEach((img, index) => {
    const ref = refs[index];
    if (!ref) {
      img.remove();
      return;
    }
    const src = inkImageSource(ref.src, docPath);
    if (!src) {
      const missing = h('span', { class: 'missing-image-inline', style: 'color:var(--danger)' }, `图片缺失：${ref.alt || ref.src}`);
      img.replaceWith(missing);
      return;
    }
    img.setAttribute('src', src);
    img.setAttribute('alt', ref.alt || '');
    if (ref.title) img.setAttribute('title', ref.title);
    const meta = window.InkImageRefs.imageMetaAt(tab.content, ref) || window.InkImageRefs.normalizeMeta({});
    img.style.width = `${Math.min(100, Math.max(10, Number(meta.width) || 60))}%`;
    img.style.display = 'block';
    img.style.margin =
      meta.align === 'left' ? '1rem auto 1rem 0' : meta.align === 'right' ? '1rem 0 1rem auto' : '1rem auto';
  });
  for (const link of $$('a', container)) {
    const rawHref = link.getAttribute('href') || '';
    let href = rawHref;
    try {
      href = decodeURIComponent(rawHref);
    } catch (_) {
      
    }
    if (!/\.md(?:$|[?#])/i.test(href)) continue;
    if (link.textContent.includes('便签') || /便签/.test(href)) link.classList.add('note-link');
    link.addEventListener('click', (event) => {
      event.preventDefault();
      openRelativeLink(href);
    });
  }
  let api = openModal({
    title: `预览 · ${tab.title}`,
    subtitle: '只读阅读视图；便签链接可直接点开。',
    body: container,
    width: 'xwide',
    actions: [{ label: '关闭', primary: true, onClick: () => api.close() }],
  });
  $('.modal-body', api.modal).classList.add('preview-modal-body');
}



function searchOptions() {
  return {
    caseSensitive: $('#search-case').checked,
    wholeWord: $('#search-word').checked,
    regex: $('#search-regex').checked,
    scope: $('#search-scope').value || 'all',
    includeMeta: false,
  };
}

async function runSearch(reset = true) {
  const input = $('#search-input');
  const query = input.value.trim();
  const results = $('#search-results');
  const meta = $('#search-meta');
  const more = $('#search-more');
  if (!state.workspace) {
    setHTML(results, '');
    setText(meta, '请先打开工作区');
    more.hidden = true;
    return;
  }
  if (!query) {
    setHTML(results, '');
    setText(meta, '输入关键词，搜索正文、资料、便签与词条。');
    more.hidden = true;
    state.search = { query: '', offset: 0, total: 0, hits: [], loading: false, elapsed: 0 };
    return;
  }
  if (state.search.loading) return;
  state.search.loading = true;
  if (reset) {
    state.search.offset = 0;
    state.search.hits = [];
  }
  setText(meta, '搜索中…');
  const result = await bridge.search({
    query,
    options: searchOptions(),
    offset: state.search.offset,
    limit: 120,
  });
  state.search.loading = false;
  if (result.error) {
    setText(meta, result.message || '搜索失败');
    more.hidden = true;
    return;
  }
  state.search.query = query;
  state.search.total = result.total;
  state.search.elapsed = result.elapsed;
  state.search.hits = reset ? result.hits : [...state.search.hits, ...result.hits];
  state.search.offset = state.search.hits.length;
  setText(meta, `${formatCount(result.total)} 处匹配 · ${result.elapsed} ms${
    result.truncated ? ' · 已达 20,000 条收集上限，可缩小范围' : ''
  }`);
  renderSearchResults();
  more.hidden = state.search.hits.length >= result.total;
  if (result.total === 0) {
    setHTML(results, '');
    results.appendChild(
      h(
        'div',
        { class: 'empty-hint' },
        '没有找到。试试更短的关键词，或在右上角切换搜索范围。'
      )
    );
  }
}

function renderSearchResults() {
  const results = $('#search-results');
  setHTML(results, '');
  if (!state.search.hits.length) return;
  const groups = new Map();
  for (const hit of state.search.hits) {
    const key = hit.type === 'entity' ? `entity:${hit.entityId}` : hit.docId;
    if (!groups.has(key)) groups.set(key, { hits: [], meta: hit });
    groups.get(key).hits.push(hit);
  }
  for (const group of groups.values()) {
    const first = group.meta;
    const wrapper = h('div', { class: 'search-group' });
    const head = h(
      'div',
      { class: 'search-file' },
      h('span', { html: icon(first.type === 'entity' ? 'book' : 'file', 'tree-icon') }),
      h('span', { class: 'search-file-name' }, first.type === 'entity' ? first.docTitle : first.docTitle),
      h('small', null, first.type === 'entity' ? '词条' : first.docPath)
    );
    wrapper.appendChild(head);
    for (const hit of group.hits) {
      const button = h('button', { class: 'search-hit', type: 'button' });
      if (hit.line) {
        button.appendChild(h('span', { class: 'hit-line' }, `${hit.line}:`));
      } else {
        button.appendChild(h('span', { class: 'hit-line' }, hit.type === 'entity' ? '词条' : '标题'));
      }
      button.appendChild(document.createTextNode(hit.before || ''));
      button.appendChild(h('mark', null, hit.match || hit.docTitle));
      button.appendChild(document.createTextNode(hit.after || ''));
      button.addEventListener('click', () => {
        if (hit.type === 'entity') {
          showInspector('library');
          state.librarySearch = hit.docTitle;
          $('#library-search').value = hit.docTitle;
          renderLibrary();
          return;
        }
        openDoc(hit.docId, { line: hit.line, column: Math.max(0, (hit.column || 1) - 1) });
      });
      wrapper.appendChild(button);
    }
    results.appendChild(wrapper);
  }
}



function rulePreviewStyle(rule) {
  const parts = [];
  const safe = (value) => String(value || '').replace(/[;{}<>]/g, '');
  if (rule.color) parts.push(`color:${safe(rule.color)}`);
  if (rule.background) parts.push(`background:${safe(rule.background)}`);
  if (rule.fontFamily) parts.push(`font-family:${safe(rule.fontFamily)}`);
  if (rule.fontSize) parts.push(`font-size:${rule.fontSize}%`);
  if (rule.fontWeight) parts.push(`font-weight:${rule.fontWeight}`);
  if (rule.fontStyle === 'italic') parts.push('font-style:italic');
  if (rule.underline) parts.push('text-decoration:underline');
  if (rule.letterSpacing) parts.push(`letter-spacing:${rule.letterSpacing}px`);
  return parts.join(';');
}

function normalizedSymbol(value) {
  return String(value || '').trim();
}

function validateRule(rule, editingId = null, pool = null) {
  const rules = pool || state.settings?.rules || [];
  const mode = rule.mode === 'regex' ? 'regex' : 'literal';
  if (mode === 'regex') {
    const pattern = String(rule.pattern || '').trim();
    if (!pattern) return '请填写正则表达式';
    try {
      new RegExp(pattern, 'gm');
    } catch (err) {
      return `正则表达式无效：${err.message}`;
    }
    const group = Math.max(0, Number(rule.group) || 0);
    const duplicate = rules.find(
      (other) =>
        other.id !== editingId &&
        other.enabled !== false &&
        other.mode === 'regex' &&
        String(other.pattern || '').trim() === pattern &&
        Math.max(0, Number(other.group) || 0) === group
    );
    if (duplicate) return `已有相同的正则规则「${duplicate.name || '未命名'}」`;
    return '';
  }
  const open = normalizedSymbol(rule.open);
  const close = normalizedSymbol(rule.close);
  if (!open || !close) return '左右符号都要填写';
  if ([...open].length > 8 || [...close].length > 8) return '左右符号各最多 8 个字符';
  for (const other of rules) {
    if (other.id === editingId || other.mode === 'regex' || other.enabled === false) continue;
    const otherOpen = normalizedSymbol(other.open);
    const otherClose = normalizedSymbol(other.close);
    if (!otherOpen || !otherClose) continue;
    if (otherOpen === open && otherClose === close) {
      return `已有完全相同的规则「${other.name || '未命名'}」`;
    }
    if (otherOpen === open) {
      return `左符号「${open}」已被「${other.name || '未命名'}」使用，会产生歧义`;
    }
    if (otherClose === close) {
      return `右符号「${close}」已被「${other.name || '未命名'}」使用，会产生歧义`;
    }
    if (otherOpen.startsWith(open) || open.startsWith(otherOpen)) {
      return `左符号与「${other.name || '未命名'}」存在包含关系，请改用正则规则`;
    }
    if (otherClose.startsWith(close) || close.startsWith(otherClose)) {
      return `右符号与「${other.name || '未命名'}」存在包含关系，请改用正则规则`;
    }
  }
  return '';
}

function ruleSymbolsLabel(rule) {
  if (rule.mode === 'regex') return `/${rule.pattern || '…'}/`;
  return `${rule.open || '·'} … ${rule.close || '·'}`;
}

function validRules() {
  const accepted = [];
  for (const rule of state.settings?.rules || []) {
    if (rule.enabled === false) continue;
    if (validateRule(rule, rule.id, accepted)) continue;
    accepted.push(rule);
  }
  return accepted;
}

function applyRuleChange(rule, errorNode) {
  const message = validateRule(rule, rule.id);
  if (errorNode) setText(errorNode, message);
  
  state.editor?.setRules(validRules());
  scheduleSettingsSave();
}

function renderRuleList() {
  const list = $('#rule-list');
  if (!list) return;
  if (!state.settings) return;
  setHTML(list, '');
  const rules = state.settings.rules || [];
  if (!rules.length) {
    list.appendChild(
      h('div', { class: 'library-empty' }, '没有规则。点“＋ 规则”添加一组符号，让引号内自动换色。')
    );
    return;
  }
  for (const rule of rules) {
    const item = h('div', { class: 'rule-item', dataset: { ruleId: rule.id } });
    const swatch = h('span', {
      class: 'rule-swatch',
      style: `background:${escapeHtml(rule.color || 'transparent')}`,
    });
    const toggle = h('input', {
      class: 'rule-toggle',
      type: 'checkbox',
      checked: rule.enabled !== false,
      title: '启用/停用',
    });
    const head = h(
      'div',
      { class: 'rule-head' },
      h('span', { html: icon('chevron', 'tree-caret') }),
      swatch,
      h('span', { class: 'rule-title' }, rule.name || '未命名规则'),
      h('span', { class: 'rule-symbols' }, ruleSymbolsLabel(rule)),
      toggle
    );
    head.addEventListener('click', (event) => {
      if (event.target === toggle || event.target.closest('.rule-toggle')) return;
      item.classList.toggle('open');
    });
    toggle.addEventListener('change', () => {
      rule.enabled = toggle.checked;
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    const body = h('div', { class: 'rule-body' });
    const grid = h('div', { class: 'rule-grid' });
    const addField = (label, field, input) => {
      const node = h('label', { class: 'rule-field' }, h('span', null, label), input);
      grid.appendChild(node);
      return node;
    };
    const nameInput = h('input', { type: 'text', value: rule.name || '', maxlength: '40' });
    nameInput.addEventListener('input', () => {
      rule.name = nameInput.value;
      setText($('.rule-title', item), rule.name || '未命名规则');
      scheduleSettingsSave();
    });
    addField('规则名称', 'name', nameInput);
    const modeSelect = h(
      'select',
      null,
      h('option', { value: 'literal', selected: rule.mode !== 'regex' }, '符号配对'),
      h('option', { value: 'regex', selected: rule.mode === 'regex' }, '正则表达式')
    );
    addField('匹配方式', 'mode', modeSelect);

    const openInput = h('input', { type: 'text', value: rule.open || '', maxlength: '8' });
    const closeInput = h('input', { type: 'text', value: rule.close || '', maxlength: '8' });
    const patternInput = h('input', {
      type: 'text',
      value: rule.pattern || '',
      maxlength: '500',
      placeholder: '例如：\\[\\[(.+?)\\]\\]',
    });
    const groupInput = h('input', {
      type: 'number',
      min: '0',
      max: '9',
      value: String(rule.group || 0),
    });
    const openField = addField('左符号', 'open', openInput);
    const closeField = addField('右符号', 'close', closeInput);
    const patternField = addField('正则表达式', 'pattern', patternInput);
    const groupField = addField('高亮捕获组', 'group', groupInput);
    const ruleError = h('div', { class: 'rule-error' });
    const updateHeader = () => {
      const label = $('.rule-symbols', item);
      if (label) setText(label, ruleSymbolsLabel(rule));
    };
    const refreshMode = () => {
      const isRegex = rule.mode === 'regex';
      openField.hidden = isRegex;
      closeField.hidden = isRegex;
      patternField.hidden = !isRegex;
      groupField.hidden = !isRegex;
      updateHeader();
      applyRuleChange(rule, ruleError);
    };
    modeSelect.addEventListener('change', () => {
      rule.mode = modeSelect.value;
      refreshMode();
    });
    openInput.addEventListener('input', () => {
      rule.open = openInput.value;
      updateHeader();
      applyRuleChange(rule, ruleError);
    });
    closeInput.addEventListener('input', () => {
      rule.close = closeInput.value;
      updateHeader();
      applyRuleChange(rule, ruleError);
    });
    patternInput.addEventListener('input', () => {
      rule.pattern = patternInput.value;
      updateHeader();
      applyRuleChange(rule, ruleError);
    });
    groupInput.addEventListener('input', () => {
      rule.group = Math.max(0, Math.min(9, Number(groupInput.value) || 0));
      applyRuleChange(rule, ruleError);
    });

    const targetSelect = h(
      'select',
      null,
      h('option', { value: 'inner', selected: rule.target !== 'whole' }, '只染符号内'),
      h('option', { value: 'whole', selected: rule.target === 'whole' }, '包含符号')
    );
    targetSelect.addEventListener('change', () => {
      rule.target = targetSelect.value;
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    addField('作用范围', 'target', targetSelect);

    const colorInput = h('input', { type: 'color', value: rule.color || '#e3b67c' });
    colorInput.addEventListener('input', () => {
      rule.color = colorInput.value;
      swatch.style.background = rule.color;
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    addField('文字颜色', 'color', colorInput);

    const bgInput = h('input', { type: 'color', value: rule.background || '#1b212a' });
    bgInput.addEventListener('input', () => {
      rule.background = bgInput.value;
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    addField('背景色', 'background', bgInput);

    const fontInput = h('input', {
      type: 'text',
      value: rule.fontFamily || '',
      placeholder: '继承正文',
      list: 'font-list',
    });
    fontInput.addEventListener('input', () => {
      rule.fontFamily = fontInput.value;
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    addField('引号内字体', 'fontFamily', fontInput);

    const sizeInput = h('input', { type: 'number', min: '80', max: '140', value: rule.fontSize || 100 });
    sizeInput.addEventListener('input', () => {
      rule.fontSize = Number(sizeInput.value) || 100;
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    addField('字号 %', 'fontSize', sizeInput);

    const weightSelect = h(
      'select',
      null,
      ['300', '400', '500', '600', '700'].map((weight) =>
        h('option', { value: weight, selected: String(rule.fontWeight) === weight }, weight)
      )
    );
    weightSelect.addEventListener('change', () => {
      rule.fontWeight = weightSelect.value;
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    addField('字重', 'fontWeight', weightSelect);

    const letterInput = h('input', {
      type: 'number',
      min: '-1',
      max: '4',
      step: '0.1',
      value: rule.letterSpacing || 0,
    });
    letterInput.addEventListener('input', () => {
      rule.letterSpacing = Number(letterInput.value) || 0;
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    addField('字距 px', 'letterSpacing', letterInput);

    const italic = h('input', { type: 'checkbox', checked: rule.fontStyle === 'italic' });
    italic.addEventListener('change', () => {
      rule.fontStyle = italic.checked ? 'italic' : 'normal';
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    const underline = h('input', { type: 'checkbox', checked: rule.underline === true });
    underline.addEventListener('change', () => {
      rule.underline = underline.checked;
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
    });
    const checks = h(
      'div',
      { class: 'rule-checks' },
      h('label', { class: 'check' }, italic, ' 斜体'),
      h('label', { class: 'check' }, underline, ' 下划线')
    );
    openField.hidden = rule.mode === 'regex';
    closeField.hidden = rule.mode === 'regex';
    patternField.hidden = rule.mode !== 'regex';
    groupField.hidden = rule.mode !== 'regex';
    setText(ruleError, validateRule(rule, rule.id));
    body.appendChild(grid);
    body.appendChild(ruleError);
    body.appendChild(checks);
    const preview = h(
      'div',
      { class: 'rule-preview' },
      rule.mode === 'regex' ? `正则 ${rule.pattern || '…'} 命中：` : `这是一句 ${rule.open || ''}`,
      h('span', { style: rulePreviewStyle(rule) }, '引号之内的文字'),
      rule.mode === 'regex' ? ' —— 正则规则优先。' : `${rule.close || ''} —— 正文保持原样。`
    );
    body.appendChild(preview);
    const actions = h(
      'div',
      { class: 'rule-actions' },
      h('button', { type: 'button', class: 'danger', text: '删除这条规则' })
    );
    actions.querySelector('button').addEventListener('click', async () => {
      const ok = await confirmModal({
        title: '删除高亮规则？',
        message: `「${rule.name}」将不再生效，正文不会改变。`,
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      state.settings.rules = state.settings.rules.filter((r) => r.id !== rule.id);
      state.editor?.setRules(validRules());
      scheduleSettingsSave();
      renderRuleList();
    });
    body.appendChild(actions);
    item.appendChild(head);
    item.appendChild(body);
    list.appendChild(item);
  }
}

function openAddRuleModal() {
  const presets = state.presets || [];
  const customIndex = Math.max(
    0,
    presets.findIndex((preset) => !preset.open && !preset.close)
  );
  const presetSelect = h(
    'select',
    null,
    presets.map((preset, index) =>
      h(
        'option',
        { value: String(index) },
        `${preset.name}${preset.open || preset.close ? `  ${preset.open}…${preset.close}` : ''}`
      )
    )
  );
  const modeSelect = h(
    'select',
    null,
    h('option', { value: 'literal' }, '符号配对（左右符号）'),
    h('option', { value: 'regex' }, '正则表达式（优先）')
  );
  const nameInput = h('input', { type: 'text', value: '自定义符号', maxlength: '40', placeholder: '例如：方括号' });
  const leftInput = h('input', { type: 'text', maxlength: '8', placeholder: '例如：【', autocomplete: 'off' });
  const rightInput = h('input', { type: 'text', maxlength: '8', placeholder: '例如：】', autocomplete: 'off' });
  const patternInput = h('input', {
    type: 'text',
    maxlength: '500',
    placeholder: '例如：\\[\\[(.+?)\\]\\]',
    autocomplete: 'off',
  });
  const groupInput = h('input', { type: 'number', min: '0', max: '9', value: '0' });
  const color = h('input', { type: 'color', value: '#e3b67c' });
  const error = h('div', { class: 'form-error' });
  const topHint = h('div', { class: 'form-hint' });

  const leftField = h('div', { class: 'form-field' }, h('label', null, '左符号'), leftInput);
  const rightField = h('div', { class: 'form-field' }, h('label', null, '右符号'), rightInput);
  const literalRow = h('div', { class: 'form-row' }, leftField, rightField);
  const patternField = h(
    'div',
    { class: 'form-field' },
    h('label', null, '正则表达式（JavaScript 语法，gm 标志）'),
    patternInput
  );
  const groupField = h(
    'div',
    { class: 'form-field' },
    h('label', null, '高亮捕获组（0＝整个匹配）'),
    groupInput
  );
  const regexRow = h('div', { class: 'form-row' }, patternField, groupField);

  const candidate = () => ({
    id: '__new_rule__',
    name: nameInput.value.trim() || '自定义规则',
    mode: modeSelect.value,
    open: leftInput.value,
    close: rightInput.value,
    pattern: patternInput.value,
    group: Number(groupInput.value) || 0,
  });

  const refresh = () => {
    const isRegex = modeSelect.value === 'regex';
    literalRow.hidden = isRegex;
    regexRow.hidden = !isRegex;
    setText(topHint, isRegex
      ? '正则规则优先于符号规则：发生重叠或包含时，以正则匹配为准；只改显示，不改正文。'
      : '自定义符号请分别填写“左符号”和“右符号”。完全相同的符号、相同左/右符号或包含关系会被视为冲突，不能确定。');
    const message = validateRule(candidate(), null);
    setText(error, message);
    if (addButtonRef) addButtonRef.disabled = Boolean(message);
  };

  const syncPreset = () => {
    const preset = presets[Number(presetSelect.value)];
    if (!preset) return;
    modeSelect.value = 'literal';
    leftInput.value = preset.open || '';
    rightInput.value = preset.close || '';
    nameInput.value = preset.name || '自定义符号';
    refresh();
    setTimeout(() => {
      if (preset.open) rightInput.focus();
      else leftInput.focus();
    }, 20);
  };
  presetSelect.addEventListener('change', syncPreset);
  modeSelect.addEventListener('change', refresh);
  [leftInput, rightInput, patternInput, groupInput].forEach((input) =>
    input.addEventListener('input', refresh)
  );

  let api;
  let addButtonRef = null;
  const create = () => {
    const message = validateRule(candidate(), null);
    if (message) {
      setText(error, message);
      refresh();
      return;
    }
    const rule = {
      id: `rule_${Date.now()}`,
      name: nameInput.value.trim() || '自定义规则',
      enabled: true,
      mode: modeSelect.value,
      open: normalizedSymbol(leftInput.value),
      close: normalizedSymbol(rightInput.value),
      pattern: patternInput.value.trim(),
      group: Math.max(0, Math.min(9, Number(groupInput.value) || 0)),
      target: 'inner',
      color: color.value,
      background: '',
      fontFamily: '',
      fontSize: 100,
      fontWeight: '400',
      fontStyle: 'normal',
      underline: false,
      letterSpacing: 0,
    };
    state.settings.rules = [...(state.settings.rules || []), rule];
    state.editor?.setRules(validRules());
    scheduleSettingsSave();
    api.close();
    renderRuleList();
    toast(
      rule.mode === 'regex' ? '正则规则已添加，重叠时优先于符号规则' : '符号规则已添加',
      { type: 'success' }
    );
  };

  api = openModal({
    title: '添加高亮规则',
    subtitle: '自定义符号请填左右两个框；也可以改用正则表达式。',
    body: h(
      'div',
      null,
      h('div', { class: 'form-field' }, h('label', null, '从预设开始（自定义符号会清空左右框）'), presetSelect),
      h(
        'div',
        { class: 'form-row' },
        h('div', { class: 'form-field' }, h('label', null, '匹配方式'), modeSelect),
        h('div', { class: 'form-field' }, h('label', null, '规则名称'), nameInput)
      ),
      literalRow,
      regexRow,
      h(
        'div',
        { class: 'form-field' },
        h('label', null, '文字颜色'),
        h('div', { style: 'display:flex;align-items:center;gap:8px' }, color, h('span', { class: 'form-hint', style: 'margin:0' }, '添加后可在规则列表里继续改字体、字号、背景和斜体。'))
      ),
      topHint,
      error
    ),
    width: 'wide',
    actions: [
      { label: '取消', onClick: () => api.close() },
      { label: '添加', primary: true, onClick: create },
    ],
  });
  addButtonRef = [...api.footer.querySelectorAll('button')].find((button) => button.textContent === '添加');
  
  presetSelect.value = String(customIndex);
  syncPreset();
}



function bindStaticEvents() {
  bindHeaderEvents();
  bindSidebarEvents();
  bindSearchEvents();
  bindLibraryEvents();
  bindNotesEvents();
  bindAppearanceEvents();
  bindSecurityEvents();
  bindAssociationEvents();
  bindReaderEvents();
  bindWelcomeEvents();
  bindGlobalEvents();
}



function richTextApi() {
  return window.InkRichText || null;
}

function closeFmtPopover() {
  const pop = $('#fmt-popover');
  if (!pop) return;
  pop.hidden = true;
  pop.innerHTML = '';
  delete pop.dataset.anchor;
}

const ALIGN_PATHS = {
  left: '<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>',
  center: '<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>',
  right: '<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>',
  justify: '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
};

function alignPath(value) {
  return ALIGN_PATHS[value] || ALIGN_PATHS.left;
}

function alignSvg(value) {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${alignPath(value)}</svg>`;
}

function applyFormatState(fmt) {
  if (!fmt) return;
  const setActive = (selector, active) => {
    const el = $(selector);
    if (el) el.classList.toggle('active', active === true);
  };
  setActive('#fmt-bold', fmt.strong);
  setActive('#fmt-italic', fmt.em);
  setActive('#fmt-underline', fmt.underline);
  setActive('#fmt-strike', fmt.strike);
  const alignBtn = $('#fmt-align');
  if (alignBtn) {
    const value = ['left', 'center', 'right', 'justify'].includes(fmt.align) ? fmt.align : 'left';
    alignBtn.innerHTML = alignSvg(value);
  }
  const colorDot = $('#fmt-color .fmt-color-dot');
  if (colorDot) colorDot.style.background = fmt.color || '';
  const highlightDot = $('#fmt-highlight .fmt-highlight-dot');
  if (highlightDot) highlightDot.style.background = fmt.background || '';
  const font = $('#fmt-font');
  if (font && document.activeElement !== font) {
    const rich = richTextApi();
    const known = rich?.FONT_FAMILIES.find((item) => item.stack === fmt.fontFamily);
    font.value = known ? known.label : fmt.fontFamily || '';
  }
  const size = $('#fmt-size');
  if (size && document.activeElement !== size) {
    size.value = fmt.fontSize ? String(parseInt(fmt.fontSize, 10) || '') : '';
  }
}

function positionFmtPopover(anchor) {
  const pop = $('#fmt-popover');
  if (!pop || !anchor) return;
  const rect = anchor.getBoundingClientRect();
  const width = pop.offsetWidth || 220;
  let left = rect.left;
  if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(rect.bottom + 6)}px`;
}

function openAlignPopover(anchor) {
  const pop = $('#fmt-popover');
  if (!pop || !anchor) return;
  if (!pop.hidden && pop.dataset.anchor === anchor.id) {
    closeFmtPopover();
    return;
  }
  closeFmtPopover();
  pop.dataset.anchor = anchor.id;
  const current = state.editor?.getFormatState?.()?.align || 'left';
  const body = h('div', { class: 'fmt-pop-body' });
  body.appendChild(h('div', { class: 'fmt-pop-title' }, '段落对齐'));
  const grid = h('div', { class: 'fmt-align-grid' });
  const labels = { left: '左对齐', center: '居中', right: '右对齐', justify: '两端对齐' };
  for (const value of ['left', 'center', 'right', 'justify']) {
    const item = h(
      'button',
      { class: `fmt-align-item ${current === value ? 'active' : ''}`, type: 'button', dataset: { align: value } },
      h('span', { class: 'fmt-align-icon', html: alignSvg(value) }),
      h('span', null, labels[value])
    );
    item.addEventListener('click', () => {
      state.editor.setAlign(value);
      closeFmtPopover();
    });
    grid.appendChild(item);
  }
  body.appendChild(grid);
  pop.appendChild(body);
  pop.hidden = false;
  pop.onmousedown = (event) => {
    if (event.target.closest('button')) event.preventDefault();
  };
  positionFmtPopover(anchor);
}

function openFmtPopover(anchor, options) {
  const pop = $('#fmt-popover');
  if (!pop || !anchor) return;
  if (!pop.hidden && pop.dataset.anchor === anchor.id) {
    closeFmtPopover();
    return;
  }
  closeFmtPopover();
  pop.dataset.anchor = anchor.id;
  const body = h('div', { class: 'fmt-pop-body' });
  body.appendChild(h('div', { class: 'fmt-pop-title' }, options.title || ''));
  const none = h('button', { class: 'fmt-pop-default', type: 'button' }, '默认');
  none.addEventListener('click', () => {
    options.onPick('');
    closeFmtPopover();
  });
  body.appendChild(none);
  const grid = h('div', { class: 'fmt-swatches' });
  for (const value of options.presets || []) {
    const swatch = h('button', { class: 'fmt-swatch', type: 'button', title: value, 'aria-label': value });
    swatch.style.setProperty('--swatch', value);
    swatch.addEventListener('click', () => {
      options.onPick(value);
      closeFmtPopover();
    });
    grid.appendChild(swatch);
  }
  body.appendChild(grid);
  const customRow = h('label', { class: 'fmt-custom' }, h('span', {}, '自定义'));
  const input = h('input', { type: 'color', value: options.initial || '#c8402f' });
  input.addEventListener('change', () => {
    options.onPick(input.value);
    closeFmtPopover();
  });
  customRow.appendChild(input);
  body.appendChild(customRow);
  pop.appendChild(body);
  pop.hidden = false;
  
  pop.onmousedown = (event) => {
    if (event.target.closest('button')) event.preventDefault();
  };
  positionFmtPopover(anchor);
}

function initFormatToolbar() {
  const rich = richTextApi();
  const fontList = $('#fmt-font-list');
  if (fontList && rich && !fontList.children.length) {
    for (const font of rich.FONT_FAMILIES) {
      fontList.appendChild(h('option', { value: font.label }, font.label));
    }
  }
  const sizeList = $('#fmt-size-list');
  if (sizeList && rich && !sizeList.children.length) {
    for (const size of rich.FONT_SIZES) {
      sizeList.appendChild(h('option', { value: String(size) }, `${size}px`));
    }
    for (let size = 9; size <= 72; size += 1) {
      if (!rich.FONT_SIZES.includes(size)) {
        sizeList.appendChild(h('option', { value: String(size) }));
      }
    }
  }
}

function bindHeaderEvents() {
  initFormatToolbar();
  $('#btn-sidebar').addEventListener('click', toggleSidebar);
  $('#btn-search-global').addEventListener('click', () => {
    showSide('search');
    setTimeout(() => $('#search-input').focus(), 40);
  });
  $('#btn-focus').addEventListener('click', toggleFocus);
  $('#btn-export').addEventListener('click', () => openExportModal());
  $('#btn-theme').addEventListener('click', () => {
    const order = ['ink', 'paper', 'teal'];
    const current = state.settings?.theme || 'ink';
    const next = order[(order.indexOf(current) + 1) % order.length];
    changeTheme(next);
  });
  $('#btn-appearance').addEventListener('click', () => showInspector('appearance'));
  $('#btn-inspector').addEventListener('click', () => toggleInspector());
  $('#btn-close-inspector').addEventListener('click', () => toggleInspector(false));
  $$('#inspector-tabs button').forEach((button) => {
    button.addEventListener('click', () => showInspector(button.dataset.inspector));
  });
  $('#workspace-chip').addEventListener('click', (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const items = [
      { label: '打开工作区…', onClick: () => openWorkspaceDialog() },
      { label: '打开文件', onClick: () => openFilesFromDialog() },
      { label: '新建普通文档集', onClick: () => openCreateWorkspaceModal('normal') },
      { label: '新建加密保险箱', onClick: () => openCreateWorkspaceModal('vault') },
      { separator: true },
      {
        label: '另存为…',
        disabled: !state.workspace || state.workspace.fileOnly === true,
        onClick: () => openSaveAsModal(),
      },
      {
        label: '备份当前工作区…',
        disabled: !state.workspace,
        onClick: () => backupWorkspace(),
      },
      {
        label: '关闭当前工作区',
        disabled: !state.workspace,
        onClick: () => closeWorkspace(),
      },
      {
        label: '在文件夹中显示',
        disabled: !state.workspace,
        onClick: () => bridge.reveal(''),
      },
    ];
    showContextMenu(items, rect.left, rect.bottom + 4);
  });
  $('#btn-new-doc').addEventListener('click', () => createUntitledTxt());
  $('#btn-tool-new').addEventListener('click', () => createUntitledTxt());
  $('#fmt-bold').addEventListener('click', () => {
    if (activeTab()) toggleStyle('font-weight', 'bold');
  });
  $('#fmt-italic').addEventListener('click', () => {
    if (activeTab()) toggleStyle('font-style', 'italic');
  });
  $('#fmt-underline').addEventListener('click', () => {
    if (activeTab()) toggleStyle('text-decoration', 'underline');
  });
  $('#fmt-strike').addEventListener('click', () => {
    if (activeTab()) toggleStyle('text-decoration', 'line-through');
  });
  $('#fmt-code').addEventListener('click', () => {
    if (activeTab()) toggleStyle('font-family', "Consolas,'Cascadia Mono',monospace");
  });
  const formatToggle = $('#btn-format-toggle');
  const applyFormatCollapsed = (collapsed) => {
    const tools = $('#format-tools');
    if (tools) tools.hidden = collapsed === true;
    if (formatToggle) {
      formatToggle.setAttribute('aria-expanded', String(collapsed !== true));
      setAttr(formatToggle, 'title', collapsed ? '展开格式工具栏' : '收起格式工具栏');
      setAttr(formatToggle, 'aria-label', collapsed ? '展开格式工具栏' : '收起格式工具栏');
    }
  };
  applyFormatCollapsed(state.formatCollapsed === true);
  formatToggle?.addEventListener('click', () => {
    state.formatCollapsed = !state.formatCollapsed;
    try {
      localStorage.setItem('ink-format-collapsed', state.formatCollapsed ? '1' : '0');
    } catch (_) {
      
    }
    applyFormatCollapsed(state.formatCollapsed);
  });
  for (const value of ['left', 'center', 'right', 'justify']) {
    $(`#fmt-align-${value}`)?.addEventListener('click', () => {
      if (activeTab()) state.editor.setAlign(value);
    });
  }
  $('#fmt-align').addEventListener('click', (event) => {
    if (!activeTab()) return;
    openAlignPopover(event.currentTarget);
  });
  function styleSelection(patch) {
    const range = state.editor.getWordRange();
    state.editor.applyStyle(range.from, range.to, patch);
  }

  function toggleStyle(prop, value) {
    const range = state.editor.getWordRange();
    state.editor.toggleStyle(range.from, range.to, prop, value);
  }

  function clearStyle(props) {
    const range = state.editor.getWordRange();
    state.editor.clearStyle(range.from, range.to, props);
  }

  $('#fmt-color').addEventListener('click', (event) => {
    if (!activeTab()) return;
    const rich = richTextApi();
    openFmtPopover(event.currentTarget, {
      title: '文字颜色',
      presets: rich ? rich.COLOR_PRESETS : [],
      initial: state.editor.getFormatState?.()?.color || '#c8402f',
      onPick: (value) => styleSelection({color: value}),
    });
  });
  $('#fmt-highlight').addEventListener('click', (event) => {
    if (!activeTab()) return;
    const rich = richTextApi();
    openFmtPopover(event.currentTarget, {
      title: '高亮',
      presets: rich ? rich.HIGHLIGHT_PRESETS : [],
      initial: state.editor.getFormatState?.()?.background || '#fff3a3',
      onPick: (value) => styleSelection({'background-color': value}),
    });
  });
  $('#fmt-font').addEventListener('change', (event) => {
    if (!activeTab()) return;
    const value = event.target.value.trim();
    const rich = richTextApi();
    const known = rich?.FONT_FAMILIES.find((font) => font.label === value || font.stack === value);
    styleSelection({'font-family': known ? known.stack : value});
  });
  $('#fmt-size').addEventListener('change', (event) => {
    if (!activeTab()) return;
    const size = Math.round(Number(String(event.target.value).replace(/[^\d.]/g, '')));
    styleSelection({'font-size': Number.isFinite(size) && size > 0 ? `${size}px` : ''});
  });
  setupFmtCombo();
  $('#fmt-clear').addEventListener('click', () => {
    if (!activeTab()) return;
    clearStyle(['color', 'background-color', 'font-weight', 'font-style', 'text-decoration', 'font-family', 'font-size']);
  });
  $('#fmt-h2').addEventListener('click', () => {
    if (!activeTab()) return;
    state.editor.toggleHeading(2);
  });
  $('#fmt-quote').addEventListener('click', () => {
    if (!activeTab()) return;
    state.editor.wrapSelection('“', '”');
  });
  $('#fmt-divider').addEventListener('click', () => {
    if (!activeTab()) return;
    state.editor.insertBlock('\n\n---\n\n');
  });
  $('#btn-insert-image').addEventListener('click', openInsertImageModal);
  $('#btn-annotation-mode').addEventListener('click', toggleAnnotationMode);
  $('#btn-appearance').addEventListener('click', () => showInspector('appearance'));
  $('#btn-appearance-doc').addEventListener('click', () => showInspector('appearance'));
  $('#set-show-symbols').addEventListener('change', (event) => {
    state.showMdSymbols = event.target.checked;
    try {
      localStorage.setItem('ink-show-md-symbols', state.showMdSymbols ? '1' : '0');
    } catch (_) {
      
    }
    state.editor?.setMarkdownSymbols?.(state.showMdSymbols !== true);
  });
  $('#set-source-mode').addEventListener('change', (event) => {
    state.sourceMode = event.target.checked;
    try {
      localStorage.setItem('ink-source-mode', state.sourceMode ? '1' : '0');
    } catch (_) {
      
    }
    state.editor?.setSourceMode?.(state.sourceMode === true);
  });
  
  $('.docbar-actions')?.addEventListener('mousedown', (event) => {
    if (event.target.closest('button, .fmt-swatch')) event.preventDefault();
  });
  document.addEventListener('mousedown', (event) => {
    const pop = $('#fmt-popover');
    if (!pop || pop.hidden) return;
    if (pop.contains(event.target)) return;
    if (event.target.closest('#fmt-color, #fmt-highlight')) return;
    closeFmtPopover();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeFmtPopover();
  });
  $('#btn-preview').addEventListener('click', openPreview);
  $('#btn-versions').addEventListener('click', () => openVersionModal());
  $('#btn-more-doc').addEventListener('click', (event) => {
    const doc = activeDoc();
    if (!doc) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const items = [
      { label: '版本历史', onClick: () => openVersionModal(doc.id) },
      { label: '预览', onClick: openPreview },
      { label: '插入图片…', onClick: openInsertImageModal },
      ...(doc.type === 'chapter'
        ? [
            {
              label: state.annotationMode ? '关闭批注模式' : '开启批注模式',
              shortcut: 'Ctrl+Alt+A',
              onClick: toggleAnnotationMode,
            },
            { label: '批注样式…', onClick: openAnnotationStyleSettings },
          ]
        : []),
      { label: '自动取名…', shortcut: 'Ctrl+Shift+M', onClick: openNamerModal },
      { label: '导出电子书…', onClick: () => openExportModal('doc') },
      { label: '导出资料包（.mocoword）…', onClick: exportActiveDocBundle },
      { label: '导入资料包…', onClick: importDocBundle },
    ];
    if (state.workspace?.type === 'vault' && !state.vaultLocked) {
      const readOnly = state.readOnly === true;
      items.push({
        label: readOnly ? '导入外部文档…（只读备份不可用）' : '导入外部文档…',
        disabled: readOnly,
        onClick: () => openImportModal(),
      });
    }
    items.push(
      { separator: true },
      { label: '文本整理与替换…', onClick: openTextToolsModal },
      { separator: true },
      { label: '重命名文档', onClick: () => renameDoc(doc.id) },
      { label: '移动到…', onClick: () => openMoveModal(doc.id) },
      {
        label: '在文件夹中显示',
        disabled: state.workspace?.type === 'vault',
        onClick: () => bridge.reveal(doc.path),
      },
      { separator: true },
      { label: '删除文档', danger: true, onClick: () => deleteDoc(doc.id) }
    );
    showContextMenu(items, rect.left - 120, rect.bottom + 4);
  });
  $('#btn-empty-new').addEventListener('click', () => {
  if (state.workspace?.fileOnly) openVaultFilesModal();
  else createUntitledTxt();
});
  $('#btn-empty-chapter').addEventListener('click', () => {
    if (state.workspace?.fileOnly) return;
    createUntitledMd();
  });
}

function bindSidebarEvents() {
  $$('#side-tabs .side-tab').forEach((button) => {
    button.addEventListener('click', () => showSide(button.dataset.side));
  });
  $('#side-files').addEventListener('contextmenu', (event) => {
    if (!state.workspace) return;
    if (event.target.closest('.tree-row, button, input, a')) return;
    showWorkspaceTreeContextMenu(event, '');
  });
  $('#btn-refresh').addEventListener('click', async () => {
    await saveAllTabs();
    const data = state.workspace?.type === 'normal' ? await bridge.rescanWorkspace() : await bridge.currentWorkspace();
    if (data && !data.error) {
      syncWorkspaceData(data);
      for (const tab of [...state.tabs]) await reloadOpenDoc(tab.docId);
      updateAnnotationUi();
      toast('工作区已刷新', { type: 'success', duration: 1600 });
    }
  });
  $('#btn-open-from-tree').addEventListener('click', () => openWorkspaceDialog());
  $('#btn-note').addEventListener('click', () => {
    if (!state.workspace) return toast('请先打开一个工作区', { type: 'error' });
    createNoteFromSelection();
  });
  $('#btn-open-trash').addEventListener('click', openTrashModal);
  $('#btn-open-recovery').addEventListener('click', () => checkRecovery({ manual: true }));
  $('#btn-import-docs').addEventListener('click', () => openImportModal());
  $('#btn-chapter-up').addEventListener('click', () => moveChapterByButton(-1));
  $('#btn-chapter-down').addEventListener('click', () => moveChapterByButton(1));
  $('#btn-chapter-move').addEventListener('click', openMoveChapterModal);
  $('#btn-chapter-rename').addEventListener('click', () => {
    const docId = selectedChapterId();
    if (!docId) return toast('先在章节列表里选择一章', { type: 'error', duration: 2200 });
    renameDoc(docId);
  });
  $('#chapter-sort').addEventListener('change', (event) => setChapterSort({ by: event.target.value }));
  $('#btn-chapter-sort-dir').addEventListener('click', () =>
    setChapterSort({ dir: state.chapterSort.dir === 'desc' ? 'asc' : 'desc' })
  );
  $('#btn-chapter-new').addEventListener('click', () => createUntitledTxt());
  bindChapterDnd();
}

function bindSearchEvents() {
  const input = $('#search-input');
  const trigger = debounce(() => runSearch(true), 280);
  input.addEventListener('input', trigger);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') runSearch(true);
  });
  ['#search-case', '#search-word', '#search-regex', '#search-scope'].forEach((selector) => {
    $(selector).addEventListener('change', () => {
      if (input.value.trim()) runSearch(true);
    });
  });
  $('#search-clear').addEventListener('click', () => {
    input.value = '';
    runSearch(true);
    input.focus();
  });
  $('#search-more').addEventListener('click', () => {
    if (state.search.loading) return;
    state.search.offset = state.search.hits.length;
    runSearch(false);
  });
}

function bindLibraryEvents() {
  $$('.library-mode button').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.libmode === 'notes') {
        showInspector('notes');
        return;
      }
      state.libraryMode = button.dataset.libmode;
      $$('.library-mode button').forEach((b) =>
        b.classList.toggle('active', b.dataset.libmode === state.libraryMode)
      );
      renderLibrary();
    });
  });
  const search = $('#library-search');
  const run = debounce(() => {
    state.librarySearch = search.value;
    renderLibrary();
  }, 120);
  search.addEventListener('input', run);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      search.value = '';
      state.librarySearch = '';
      renderLibrary();
    }
  });
  $('#library-type-filter').addEventListener('change', (event) => {
    state.typeFilter = event.target.value;
    renderLibrary();
  });
  $('#btn-new-research').addEventListener('click', openNewResearchModal);
  $('#btn-bind-volume').addEventListener('click', openBindVolumeModal);
  $('#btn-add-term').addEventListener('click', () => openEntityModal(null));
  $('#btn-merge-terms').addEventListener('click', openMergeModal);
  $('#btn-term-editor-close')?.addEventListener('click', closeTermEditor);
  $('#btn-term-editor-save')?.addEventListener('click', saveTermEditor);
  $('#btn-term-editor-insert')?.addEventListener('click', () => {
    const entity = state.library.entities.find((item) => item.id === state.termEditor?.entityId);
    if (entity) insertIntoEditor(entity.canonical);
  });
  $('#btn-term-editor-occ')?.addEventListener('click', () => {
    const entity = state.library.entities.find((item) => item.id === state.termEditor?.entityId);
    if (entity) showOccurrences(entity);
  });
  $('#term-editor')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      saveTermEditor();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      closeTermEditor();
    }
  });
  $('#term-editor-name')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      saveTermEditor();
    }
  });
  for (const field of $$('#term-editor input, #term-editor select, #term-editor textarea')) {
    const markEdited = () => {
      const te = state.termEditor;
      if (!te) return;
      if (te.dirty) return;
      te.dirty = true;
      te.saved = false;
      setText($('#term-editor-saved'), '');
      paintTermEditorSaveButton();
    };
    field.addEventListener('input', markEdited);
    field.addEventListener('change', markEdited);
  }
}

function bindNotesEvents() {
  $('#note-search').addEventListener('input', debounce(() => {
    state.note.search = $('#note-search').value;
    renderNotes();
  }, 150));
  $('#btn-new-note').addEventListener('click', () => {
    if (!state.workspace) return toast('请先打开一个工作区', { type: 'error' });
    createNoteFromSelection();
  });
  $('#note-title').addEventListener('input', scheduleNoteSave);
  $('#note-status').addEventListener('change', scheduleNoteSave);
  $('#note-tags').addEventListener('input', scheduleNoteSave);
  $('#note-body').addEventListener('input', scheduleNoteSave);
  $('#btn-note-close').addEventListener('click', async () => {
    if (state.note.dirty) await saveNoteNow();
    state.note.activeId = null;
    $('#note-editor').hidden = true;
    renderNotes();
  });
  $('#btn-note-delete').addEventListener('click', async () => {
    const note = state.notes.find((n) => n.id === state.note.activeId);
    if (!note) return;
    const ok = await confirmModal({
      title: '删除这张便签？',
      message: `「${note.title}」会进入回收站，同时移除资料文档里的回链。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    const result = await bridge.deleteNote(note.id);
    if (result.error) return toast(result.message || '删除失败', { type: 'error' });
    state.note.activeId = null;
    state.note.dirty = false;
    $('#note-editor').hidden = true;
    syncWorkspaceData(result);
    await reloadResearchDocTabs();
    toast('便签已移到回收站', { type: 'success' });
  });
  $('#btn-note-open').addEventListener('click', async () => {
    const note = state.notes.find((n) => n.id === state.note.activeId);
    if (!note) return;
    if (state.note.dirty) await saveNoteNow();
    $('#note-editor').hidden = true;
    state.note.activeId = null;
    renderNotes();
    openDoc(note.docId);
  });
  $('#note-source').addEventListener('click', () => {
    const note = state.notes.find((n) => n.id === state.note.activeId);
    if (note?.sourceDocId && state.docs[note.sourceDocId]) {
      openDoc(note.sourceDocId, { line: note.sourceLine || 1 });
    }
  });
}

function bindAppearanceEvents() {
  $$('#theme-grid .theme-card').forEach((button) => {
    button.addEventListener('click', () => changeTheme(button.dataset.themeChoice));
  });
  const font = $('#set-font');
  font.addEventListener('input', () => {
    state.settings.typography.fontFamily = font.value;
    applyTypography();
    scheduleSettingsSave();
  });
  const range = (selector, output, key, transform = Number) => {
    const node = $(selector);
    node.addEventListener('input', () => {
      const value = transform(node.value);
      state.settings.typography[key] = value;
      if (output) setText($(output), key === 'lineHeight' ? Number(value).toFixed(2).replace(/0$/, '') : key === 'letterSpacing' ? Number(value).toFixed(1).replace('.0', '') : value);
      applyTypography();
      scheduleSettingsSave();
    });
  };
  range('#set-size', '#out-size', 'fontSize');
  range('#set-line', '#out-line', 'lineHeight');
  range('#set-letter', '#out-letter', 'letterSpacing');
  range('#set-gap', '#out-gap', 'paragraphGap');
  range('#set-width', '#out-width', 'pageWidth');
  const zoom = $('#set-zoom');
  zoom.addEventListener('input', () => {
    const value = Number(zoom.value) / 100;
    state.settings.ui.zoom = value;
    setText($('#out-zoom'), zoom.value);
    bridge.setZoom(value).catch(() => {});
    scheduleSettingsSave();
  });
  $('#set-bg').addEventListener('input', (event) => {
    state.settings.appearance.editorBg = event.target.value;
    applyTypography();
    scheduleSettingsSave();
  });
  $('#set-fg').addEventListener('input', (event) => {
    state.settings.appearance.editorFg = event.target.value;
    applyTypography();
    scheduleSettingsSave();
  });
  const fallbackAnnoStyle = () =>
    state.defaults?.annotations?.style || {
      fontFamily: 'KaiTi, STKaiti, "Kaiti SC", "楷体", "Noto Serif SC", serif',
      fontSize: 82,
      lineHeight: 1.6,
      letterSpacing: 0,
      color: '#c8402f',
      background: '',
      italic: false,
    };
  const annoStyle = () => {
    if (!state.settings.annotations) state.settings.annotations = { style: { ...fallbackAnnoStyle() } };
    if (!state.settings.annotations.style) state.settings.annotations.style = { ...fallbackAnnoStyle() };
    return state.settings.annotations.style;
  };
  $('#set-anno-font').addEventListener('input', (event) => {
    annoStyle().fontFamily = event.target.value;
    applyTypography();
    scheduleSettingsSave();
  });
  const annoRange = (selector, output, key, digits = 0) => {
    const node = $(selector);
    node.addEventListener('input', () => {
      const value = Number(node.value);
      annoStyle()[key] = value;
      if (output) setText($(output), digits ? value.toFixed(digits).replace(/0$/, '').replace(/\.$/, '') : value);
      applyTypography();
      scheduleSettingsSave();
    });
  };
  annoRange('#set-anno-size', '#out-anno-size', 'fontSize');
  annoRange('#set-anno-line', '#out-anno-line', 'lineHeight', 2);
  annoRange('#set-anno-letter', '#out-anno-letter', 'letterSpacing', 1);
  $('#set-anno-color').addEventListener('input', (event) => {
    annoStyle().color = event.target.value;
    applyTypography();
    scheduleSettingsSave();
  });
  const annoBgInput = $('#set-anno-bg');
  if (annoBgInput) {
    annoBgInput.addEventListener('input', (event) => {
      annoStyle().background = event.target.value;
      applyTypography();
      scheduleSettingsSave();
    });
  }
  $('#btn-anno-color-follow').addEventListener('click', () => {
    const defaults = fallbackAnnoStyle();
    const style = annoStyle();
    style.color = defaults.color || '#c8402f';
    style.background = defaults.background || '';
    style.italic = defaults.italic === true;
    applyTypography();
    syncAppearanceControls();
    scheduleSettingsSave();
    toast('批注默认样式已恢复为朱砂红字 + 跟随主题背景', { type: 'success', duration: 2200 });
  });
  $('#set-anno-italic').addEventListener('change', (event) => {
    annoStyle().italic = event.target.checked;
    applyTypography();
    scheduleSettingsSave();
  });
  $('#set-justify').addEventListener('change', (event) => {
    state.settings.typography.justify = event.target.checked;
    applyTypography();
    scheduleSettingsSave();
  });
  $('#set-typewriter').addEventListener('change', (event) => {
    state.settings.typography.typewriter = event.target.checked;
    applyTypography();
    scheduleSettingsSave();
  });
  $('#set-active-line').addEventListener('change', (event) => {
    state.settings.typography.activeLine = event.target.checked;
    applyTypography();
    scheduleSettingsSave();
  });
  $('#set-thesaurus-floating').addEventListener('change', (event) => {
    state.settings.thesaurus = { ...(state.settings.thesaurus || {}), floating: event.target.checked };
    if (!event.target.checked) hideThesaurus();
    scheduleSettingsSave();
  });
  const shortcutBtn = $('#btn-thesaurus-shortcut');
  if (shortcutBtn) {
    shortcutBtn.addEventListener('click', () => {
      if (state.shortcutRecording) cancelShortcutRecording();
      else startShortcutRecording();
    });
    shortcutBtn.addEventListener('blur', () => {
      if (state.shortcutRecording) cancelShortcutRecording();
    });
  }
  $('#btn-reset-thesaurus-shortcut')?.addEventListener('click', () => {
    if (state.shortcutRecording) cancelShortcutRecording();
    const value = shortcutApi?.DEFAULT_SHORTCUT || 'Ctrl+Q';
    state.settings.thesaurus = { ...(state.settings.thesaurus || {}), shortcut: value };
    updateThesaurusShortcutButton();
    scheduleSettingsSave();
    toast(`近义词快捷键已恢复为 ${value}`, { type: 'success', duration: 2200 });
  });
  document.addEventListener(
    'keydown',
    (event) => {
      if (!state.shortcutRecording) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (event.key === 'Escape') {
        cancelShortcutRecording();
        return;
      }
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
      if (event.metaKey) {
        toast('快捷键需使用 Ctrl、Alt 或 Shift，不支持 Win / Command 键', { type: 'error', duration: 2800 });
        return;
      }
      const raw = shortcutApi?.shortcutFromEvent?.(event) || '';
      if (!raw) {
        toast('请输入 2 键或 3 键组合，并且至少包含 Ctrl、Alt 或 Shift', { type: 'error', duration: 3000 });
        return;
      }
      state.settings.thesaurus = { ...(state.settings.thesaurus || {}), shortcut: raw };
      setShortcutRecording(false);
      updateThesaurusShortcutButton();
      scheduleSettingsSave();
      toast(`近义词快捷键已设为 ${raw}`, { type: 'success', duration: 2400 });
    },
    true
  );
  window.addEventListener('blur', () => {
    if (state.shortcutRecording) cancelShortcutRecording();
  });
  $('#set-auto-update')?.addEventListener('change', (event) => {
    state.settings.updates = { ...(state.settings.updates || {}), autoCheck: event.target.checked };
    scheduleSettingsSave();
  });
  $('#dual-txt')?.addEventListener('change', (event) => {
    state.settings.dualCopies = { ...(state.settings.dualCopies || {}), txt: event.target.checked };
    scheduleSettingsSave();
  });
  $('#dual-md')?.addEventListener('change', (event) => {
    state.settings.dualCopies = { ...(state.settings.dualCopies || {}), md: event.target.checked };
    scheduleSettingsSave();
  });
  $('#btn-check-update')?.addEventListener('click', () => {
    checkForUpdates().catch(() => {});
  });
  $('#btn-install-update')?.addEventListener('click', () => {
    const mode = $('#btn-install-update')?.dataset.mode;
    if (mode === 'install') installUpdate().catch(() => {});
    else downloadUpdate().catch(() => {});
  });
  for (const selector of ['#set-language', '#welcome-language']) {
    const select = $(selector);
    if (!select) continue;
    select.addEventListener('change', (event) => {
      applyLanguage(event.target.value).catch(() => {});
    });
  }
  $('#btn-reset-appearance').addEventListener('click', async () => {
    if (!state.defaults) return;
    const ok = await confirmModal({
      title: '恢复默认外观？',
      message: '主题、字体、字号、行距、页宽、背景色、批注样式和界面缩放会恢复默认。文档内容不会改变。',
      confirmText: '恢复默认',
    });
    if (!ok) return;
    state.settings.theme = state.defaults.theme;
    state.settings.typography = JSON.parse(JSON.stringify(state.defaults.typography));
    state.settings.appearance = JSON.parse(JSON.stringify(state.defaults.appearance));
    if (state.defaults.annotations) {
      state.settings.annotations = JSON.parse(JSON.stringify(state.defaults.annotations));
    }
    state.settings.ui.zoom = state.defaults.ui.zoom;
    applySettings();
    scheduleSettingsSave();
    toast('外观已恢复默认', { type: 'success' });
  });
  $('#btn-add-rule').addEventListener('click', openAddRuleModal);
  $('#btn-refresh-outline').addEventListener('click', renderOutline);
  $('#set-thesaurus-pack').addEventListener('change', async (event) => {
    const id = event.target.value;
    const result = await bridge.setThesaurusPack({ id });
    if (result.error) {
      toast(result.message || '切换词库失败', { type: 'error' });
      renderThesaurusPacks();
      return;
    }
    state.thesaurusPacks = result.packs || state.thesaurusPacks;
    state.activeZhPack = result.activeZh || id;
    state.settings.thesaurus.zhPackId = state.activeZhPack;
    scheduleSettingsSave();
    renderThesaurusPacks();
    toast('已切换近义词词库', { type: 'success', duration: 2200 });
  });
  $('#btn-import-pack').addEventListener('click', async () => {
    const result = await bridge.importThesaurusPack();
    if (result.error) {
      toast(result.message || '导入词库失败', { type: 'error', duration: 6000 });
      return;
    }
    if (result.canceled) return;
    state.thesaurusPacks = result.packs || state.thesaurusPacks;
    state.activeZhPack = result.activeZh || state.activeZhPack;
    state.settings.thesaurus.zhPackId = state.activeZhPack;
    scheduleSettingsSave();
    renderThesaurusPacks();
    toast(`已导入「${result.pack.name}」并设为当前词库`, { type: 'success', duration: 5000 });
  });
  $('#btn-remove-pack').addEventListener('click', async () => {
    const active = state.thesaurusPacks.find((pack) => pack.id === state.activeZhPack);
    if (!active || active.builtin || active.id === 'cemo-zh') {
      toast('内置「墨Co近义词词典」不可删除', { type: 'info', duration: 2400 });
      return;
    }
    const ok = await confirmModal({
      title: `删除词库「${active.name}」？`,
      message: '只会删除导入的外部词库，不会影响内置词库、正文或资料。删除后会自动回到内置词库。',
      confirmText: '删除词库',
      danger: true,
    });
    if (!ok) return;
    const result = await bridge.removeThesaurusPack(active.id);
    if (result.error) {
      toast(result.message || '删除词库失败', { type: 'error' });
      return;
    }
    state.thesaurusPacks = result.packs || state.thesaurusPacks;
    state.activeZhPack = result.activeZh || 'cemo-zh';
    state.settings.thesaurus.zhPackId = state.activeZhPack;
    scheduleSettingsSave();
    renderThesaurusPacks();
    toast('外部词库已删除，已回到内置词库', { type: 'success' });
  });
}

function bindSecurityEvents() {
  $('#set-author').addEventListener('change', async (event) => {
    const author = event.target.value.trim();
    state.settings.writing.author = author;
    scheduleSettingsSave();
    if (state.workspace) {
      const result = await bridge.setAuthor(author);
      if (!result.error) syncWorkspaceData(result);
    }
  });
  $('#set-autolock').addEventListener('change', (event) => {
    state.settings.privacy.autoLockMinutes = Number(event.target.value) || 0;
    scheduleSettingsSave();
  });
  $('#set-content-protection').addEventListener('change', (event) => {
    state.settings.privacy.contentProtection = event.target.checked;
    syncContentProtection();
    scheduleSettingsSave();
  });
  $('#set-blur').addEventListener('change', (event) => {
    state.settings.privacy.blurOnBlur = event.target.checked;
    if (!event.target.checked) $('#privacy-shield').hidden = true;
    scheduleSettingsSave();
  });
  $('#set-blur-idle')?.addEventListener('change', (event) => {
    state.settings.privacy.blurIdleMinutes = Number(event.target.value) || 0;
    if (!Number(event.target.value)) $('#privacy-shield').hidden = true;
    scheduleSettingsSave();
  });
  $('#set-hide-vault-recents').addEventListener('change', (event) => {
    state.settings.privacy.hideVaultRecents = event.target.checked;
    scheduleSettingsSave();
  });
  $('#set-trash-days').addEventListener('change', (event) => {
    state.settings.trash = { ...(state.settings.trash || {}), retentionDays: Math.max(1, Number(event.target.value) || 30) };
    event.target.value = state.settings.trash.retentionDays;
    scheduleSettingsSave();
  });
  $('#set-trash-max').addEventListener('change', (event) => {
    state.settings.trash = { ...(state.settings.trash || {}), maxItems: Math.max(1, Number(event.target.value) || 100) };
    event.target.value = state.settings.trash.maxItems;
    scheduleSettingsSave();
  });
  const backupGenerations = $('#set-backup-generations');
  if (backupGenerations) {
    backupGenerations.addEventListener('change', (event) => {
      state.settings.backup = {
        ...(state.settings.backup || {}),
        keepGenerations: Math.max(1, Math.min(100, Number(event.target.value) || 3)),
      };
      event.target.value = state.settings.backup.keepGenerations;
      scheduleSettingsSave();
    });
  }
  const backupReminder = $('#set-backup-reminder');
  if (backupReminder) {
    backupReminder.addEventListener('change', (event) => {
      state.settings.backup = {
        ...(state.settings.backup || {}),
        reminderDays: Math.max(1, Math.min(365, Number(event.target.value) || 7)),
      };
      event.target.value = state.settings.backup.reminderDays;
      scheduleSettingsSave();
      renderSecurity();
    });
  }
  $('#btn-lock-now').addEventListener('click', () => lockVaultNow('manual'));
  const vaultRecoveryBtn = $('#btn-vault-recovery');
  if (vaultRecoveryBtn) {
    vaultRecoveryBtn.addEventListener('click', () => {
      openRecoverySettingsModal().catch((err) => toast(err.message || String(err), { type: 'error' }));
    });
  }
  const vaultFilesBtn = $('#btn-vault-files');
  if (vaultFilesBtn) vaultFilesBtn.addEventListener('click', () => openVaultFilesModal());
  $('#btn-security-import').addEventListener('click', () => openImportModal());
  $('#btn-backup').addEventListener('click', backupWorkspace);
  $('#btn-backup-panel').addEventListener('click', () => openBackupPanel());
  $('#btn-asset-refresh').addEventListener('click', () => refreshAssetStats().catch(() => {}));
  $('#btn-security-trash').addEventListener('click', openTrashModal);
  $('#btn-security-recovery').addEventListener('click', () => checkRecovery({ manual: true }));
  $('#btn-export-book').addEventListener('click', () => openExportModal('book'));
  $('#btn-reveal').addEventListener('click', () => bridge.reveal(''));
  $('#btn-close-workspace').addEventListener('click', closeWorkspace);
}

function bindAssociationEvents() {
  const rows = [
    ['#assoc-md', 'md'],
    ['#assoc-markdown', 'markdown'],
    ['#assoc-txt', 'txt'],
    ['#assoc-code', 'code'],
    ['#assoc-docx', 'docx'],
  ];
  for (const [selector, key] of rows) {
    const node = $(selector);
    if (!node) continue;
    node.addEventListener('change', () => {
      if (!state.settings.fileAssociations) state.settings.fileAssociations = {};
      state.settings.fileAssociations[key] = node.checked;
      scheduleSettingsSave();
      toast(
        node.checked ? '已启用；正在写入系统文件关联' : '已关闭；正在撤销相关文件关联',
        { type: 'info', duration: 2200 }
      );
    });
  }
  const openBtn = $('#btn-open-default-apps');
  if (openBtn) openBtn.addEventListener('click', () => bridge.openDefaultApps().catch(() => {}));
  const pickMeta = $('#btn-pick-meta-path');
  if (pickMeta) {
    pickMeta.addEventListener('click', async () => {
      const result = await bridge.pickMetaDir();
      if (!result || result.canceled || !result.path) return;
      await changeMetaPath(result.path);
    });
  }
  const resetMeta = $('#btn-reset-meta-path');
  if (resetMeta) resetMeta.addEventListener('click', () => changeMetaPath(''));
}


async function changeMetaPath(nextPath) {
  const previous = state.settings.storage?.metaPath || '';
  state.settings.storage = { ...(state.settings.storage || {}), metaPath: nextPath || '' };
  try {
    const saved = await bridge.saveSettings(state.settings);
    if (saved && saved.error) {
      state.settings.storage.metaPath = previous;
      toast(saved.message || '资料位置修改失败', { type: 'error', duration: 6000 });
    } else {
      state.metaRoot = saved.storageRoot || state.metaRoot;
      state.metaDefaultRoot = saved.storageDefaultRoot || state.metaDefaultRoot;
      const moved = Number(saved.storageMigration?.moved) || 0;
      toast(moved ? trFormat('资料位置已更新，已迁移 {0} 项资料', [moved]) : '资料位置已更新', { type: 'success', duration: 3200 });
    }
  } catch (err) {
    state.settings.storage.metaPath = previous;
    toast(trFormat('资料位置修改失败：{0}', [err.message]), { type: 'error', duration: 6000 });
  }
  syncAppearanceControls();
}

function bindWelcomeEvents() {
  $('#welcome-open').addEventListener('click', openWorkspaceDialog);
  $('#welcome-new-doc').addEventListener('click', () => createUntitledTxt());
  $('#welcome-new').addEventListener('click', () => openCreateWorkspaceModal('normal'));
  $('#welcome-vault').addEventListener('click', () => openCreateWorkspaceModal('vault'));
  $('#welcome-restore').addEventListener('click', () => openBackupPanel());
  $('#welcome-bundle').addEventListener('click', importDocBundle);
  $('#welcome-about').addEventListener('click', openAboutModal);
  $('#welcome-clear-recents').addEventListener('click', async () => {
    await bridge.clearRecents();
    state.recents = [];
    renderWelcome();
  });
  $('#btn-privacy-return').addEventListener('click', () => {
    $('#privacy-shield').hidden = true;
    state.editor?.focus();
  });
  $('#btn-unlock').addEventListener('click', () => {
    openUnlockModal(state.workspace || state.pendingVault || { name: '保险箱' });
  });
}

function changeTheme(theme) {
  if (!state.settings) return;
  state.settings.theme = theme;
  state.settings.appearance.editorBg = '';
  state.settings.appearance.editorFg = '';
  applyTheme();
  applyTypography();
  syncAppearanceControls();
  scheduleSettingsSave();
}

function bindGlobalEvents() {
  const pill = $('#thesaurus-pill');
  pill.addEventListener('mousedown', (event) => {
    
    event.preventDefault();
    event.stopPropagation();
  });
  const bindPillArchive = (selector, options = {}) => {
    const button = $(selector);
    if (!button) return;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const selection = state.selectionInfo || state.editor?.getSelection?.();
      if (!selection?.text) {
        pill.hidden = true;
        return;
      }
      pill.hidden = true;
      archiveSelectionDirect(selection, selection.line, options);
    });
  };
  bindPillArchive('#thesaurus-pill-phrase', { manual: true });
  bindPillArchive('#thesaurus-pill-archive');
  $('#thesaurus-pill-syn')?.addEventListener('click', (event) => {
    event.stopPropagation();
    if (state.thesaurus.open) return;
    const selection = state.selectionInfo || state.editor?.getSelection?.();
    if (!selection?.text) {
      pill.hidden = true;
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const coords = selection.coords || {
      left: rect.left,
      top: rect.top,
      bottom: rect.bottom,
      right: rect.right,
    };
    openThesaurus({ ...selection, coords }, { x: coords.left, y: coords.bottom });
  });
  $('#thesaurus-pill-anno')?.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const selection = state.selectionInfo || state.editor?.getSelection?.();
    pill.hidden = true;
    if (!selection) return;
    const ctx = Number.isFinite(selection.from) && selection.to > selection.from
      ? { from: selection.from, to: selection.to }
      : { pos: selection.from };
    createAnnotationFromContext(ctx);
  });
  document.addEventListener('mousedown', (event) => {
    if (state.contextMenuOpen && !event.target.closest('#context-menu')) hideContextMenu();
    if (state.annotationPicker.open && !event.target.closest('#annotation-picker')) {
      closeAnnotationPicker();
    }
    if (
      state.annotationPopup.open &&
      !event.target.closest(
        '#annotation-popover, #annotation-picker, .modal-backdrop, .cm-anno-marker-widget, .cm-anno-range, .cm-anno-line-anchor'
      )
    ) {
      closeAnnotationPopup({ flush: true });
    }
    if (
      state.thesaurus.open &&
      !event.target.closest('#thesaurus-popover') &&
      !event.target.closest('#thesaurus-pill')
    ) {
      hideThesaurus();
    }
    
    const pillEl = $('#thesaurus-pill');
    if (
      pillEl &&
      !pillEl.hidden &&
      !event.target.closest?.('#thesaurus-pill, #thesaurus-popover, .cm-editor')
    ) {
      pillEl.hidden = true;
      state.selectionInfo = null;
    }
  });
  document.addEventListener('scroll', (event) => {
    if (state.contextMenuOpen) hideContextMenu();
    if (state.thesaurus.open && !event.target.closest?.('#thesaurus-popover')) hideThesaurus();
    
    if (!state.thesaurus.open && event.target.closest?.('.cm-scroller')) repositionThesaurusPill();
    if (
      state.annotationPopup.open &&
      !event.target.closest?.('#annotation-popover') &&
      !event.target.closest?.('#annotation-picker') &&
      !event.target.closest?.('.modal-backdrop')
    ) {
      closeAnnotationPopup({ flush: true });
    }
  }, true);
  window.addEventListener('resize', () => {
    if (state.contextMenuOpen) hideContextMenu();
    if (state.thesaurus.open) hideThesaurus();
    if (state.annotationPicker.open) closeAnnotationPicker();
    if (state.annotationPopup.open) positionAnnotationPopup(state.annotationPopup);
    repositionThesaurusPill();
  });
  window.addEventListener('blur', () => {
    hideThesaurus();
    $('#thesaurus-pill').hidden = true;
  });
  document.addEventListener('keydown', handleThesaurusKeydown, true);
  document.addEventListener('keydown', handleGlobalKeydown);
  document.addEventListener('click', (event) => {
    const link = event.target.closest('.note-link');
    if (link) event.preventDefault();
  });
}

function handleThesaurusKeydown(event) {
  if (!state.thesaurus.open) return;
  const key = event.key;
  if (!['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].includes(key)) return;
  
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
  if (key === 'Escape') {
    hideThesaurus();
    return;
  }
  const result = state.thesaurus.result;
  const items = thesaurusItemsForTab(result, state.thesaurus.activeTab);
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    if (!items.length) return;
    const next =
      (state.thesaurus.activeIndex + (key === 'ArrowDown' ? 1 : -1) + items.length) %
      items.length;
    state.thesaurus.activeIndex = next;
    $$('.thesaurus-item').forEach((node) =>
      node.classList.toggle('active', Number(node.dataset.index) === next)
    );
    const active = $('.thesaurus-item.active');
    active?.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (key === 'Enter') {
    if (items.length) replaceWithThesaurus(items[state.thesaurus.activeIndex]?.text);
  }
}

function handleGlobalKeydown(event) {
  if (state.thesaurus.open) return;
  if (event.key === 'Escape') {
    if (state.annotationPicker.open) {
      closeAnnotationPicker({ focus: true });
      event.preventDefault();
      return;
    }
    if (state.contextMenuOpen) {
      hideContextMenu();
      return;
    }
    if (!$('#privacy-shield').hidden) {
      $('#privacy-shield').hidden = true;
      return;
    }
    const topModal = state.modalStack[state.modalStack.length - 1];
    if (topModal && topModal.closable !== false) {
      topModal.close();
      return;
    }
    if (state.annotationPopup.open) {
      closeAnnotationPopup({ flush: true, refocus: true });
      event.preventDefault();
      return;
    }
    if ($('#app').classList.contains('focus-mode')) {
      $('#app').classList.remove('focus-mode');
      return;
    }
  }
  if (shortcutApi && shortcutApi.matchesShortcut(event, currentThesaurusShortcut())) {
    event.preventDefault();
    const selection = state.editor?.getSelection();
    if (selection?.text) openThesaurus(selection);
    else toast('先选中一个词或短语，再查近义词', { type: 'error', duration: 2200 });
    return;
  }
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (mod && event.shiftKey && key === 'f') {
    event.preventDefault();
    showSide('search');
    setTimeout(() => $('#search-input').focus(), 30);
    return;
  }
  if (mod && event.altKey && key === 'n') {
    event.preventDefault();
    if (state.workspace) createNoteFromSelection();
    return;
  }
  if (mod && event.shiftKey && key === 'l') {
    event.preventDefault();
    toggleInspector();
    return;
  }
  if (mod && event.shiftKey && key === 'm') {
    event.preventDefault();
    openNamerModal();
    return;
  }
  if (mod && event.altKey && key === 'a') {
    event.preventDefault();
    toggleAnnotationMode();
    return;
  }
  if (mod && key === 's') {
    event.preventDefault();
    saveActiveTabNow();
    return;
  }
  if (mod && key === 'n') {
    event.preventDefault();
    createUntitledTxt();
    return;
  }
  if (mod && key === 'w') {
    event.preventDefault();
    if (state.activeId) closeTab(state.activeId);
    return;
  }
  if (mod && key === 'tab') {
    event.preventDefault();
    if (state.tabs.length > 1) {
      const index = state.tabs.findIndex((t) => t.docId === state.activeId);
      const next = state.tabs[(index + (event.shiftKey ? -1 : 1) + state.tabs.length) % state.tabs.length];
      if (next) activateTab(next.docId);
    }
    return;
  }
  if (event.key === 'F10') {
    event.preventDefault();
    toggleFocus();
    return;
  }
  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    const tag = event.target?.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
    if (event.key === 'Escape') {
      $('#app').classList.remove('focus-mode');
    }
  }
}

function diffLines(oldText, newText) {
  const a = String(oldText || '').split('\n');
  const b = String(newText || '').split('\n');
  const n = a.length;
  const m = b.length;
  if (n * m > 4000000) {
    const out = [];
    for (let i = 0; i < Math.max(n, m); i += 1) {
      if (a[i] === b[i]) out.push({ type: 'equal', text: a[i] || '', aLine: i + 1 });
      else {
        if (a[i] !== undefined) out.push({ type: 'del', text: a[i], aLine: i + 1 });
        if (b[i] !== undefined) out.push({ type: 'add', text: b[i], aLine: i + 1 });
      }
    }
    return out;
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'equal', text: a[i], aLine: i + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'del', text: a[i], aLine: i + 1 });
      i += 1;
    } else {
      out.push({ type: 'add', text: b[j], aLine: i + 1 });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ type: 'del', text: a[i], aLine: i + 1 });
    i += 1;
  }
  while (j < m) {
    out.push({ type: 'add', text: b[j], aLine: i + 1 });
    j += 1;
  }
  return out;
}



