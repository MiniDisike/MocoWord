(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.InkI18n = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  
  const LOCALES = [
    { code: 'zh-CN', nativeName: '简体中文', englishName: 'Simplified Chinese', dir: 'ltr', brand: '墨刻', productName: '墨刻' },
    { code: 'zh-TW', nativeName: '繁體中文', englishName: 'Traditional Chinese', dir: 'ltr', brand: '墨刻', productName: '墨刻' },
    { code: 'en', nativeName: 'English', englishName: 'English', dir: 'ltr', brand: 'MoCoWord', productName: 'MoCoWord' },
    { code: 'ja', nativeName: '日本語', englishName: 'Japanese', dir: 'ltr', brand: 'MoCoWord', productName: 'MoCoWord' },
    { code: 'ko', nativeName: '한국어', englishName: 'Korean', dir: 'ltr', brand: 'MoCoWord', productName: 'MoCoWord' },
    { code: 'fr', nativeName: 'Français', englishName: 'French', dir: 'ltr', brand: 'MoCoWord', productName: 'MoCoWord' },
    { code: 'de', nativeName: 'Deutsch', englishName: 'German', dir: 'ltr', brand: 'MoCoWord', productName: 'MoCoWord' },
    { code: 'es', nativeName: 'Español', englishName: 'Spanish', dir: 'ltr', brand: 'MoCoWord', productName: 'MoCoWord' },
    { code: 'pt', nativeName: 'Português', englishName: 'Portuguese', dir: 'ltr', brand: 'MoCoWord', productName: 'MoCoWord' },
    { code: 'ru', nativeName: 'Русский', englishName: 'Russian', dir: 'ltr', brand: 'MoCoWord', productName: 'MoCoWord' },
    { code: 'it', nativeName: 'Italiano', englishName: 'Italian', dir: 'ltr', brand: 'MoCoWord', productName: 'MoCoWord' },
  ];
  const LOCALE_CODES = LOCALES.map((item) => item.code);
  const LOCALE_MAP = new Map(LOCALES.map((item) => [item.code, item]));
  const FALLBACK_LOCALE = 'en';
  const SOURCE_LOCALE = 'zh-CN';

  let currentLocale = SOURCE_LOCALE;
  const catalogCache = new Map();

  function normalizeLocale(input) {
    const raw = String(input || '').trim().replace(/_/g, '-');
    if (!raw) return SOURCE_LOCALE;
    const lower = raw.toLowerCase();
    if (['zh', 'zh-cn', 'zh-sg', 'zh-hans', 'zh-hans-cn', 'zh-hans-sg'].includes(lower)) return 'zh-CN';
    if (['zh-tw', 'zh-hk', 'zh-mo', 'zh-hant', 'zh-hant-tw', 'zh-hant-hk', 'zh-hant-mo'].includes(lower)) return 'zh-TW';
    const base = lower.split('-')[0];
    const exact = LOCALE_CODES.find((code) => code.toLowerCase() === lower);
    if (exact) return exact;
    const byBase = LOCALE_CODES.find((code) => code.toLowerCase().split('-')[0] === base);
    return byBase || SOURCE_LOCALE;
  }

  
  function localeForSystem(tag) {
    const raw = String(tag || '').trim().replace(/_/g, '-').toLowerCase();
    if (!raw) return SOURCE_LOCALE;
    if (raw === 'zh' || raw.startsWith('zh-cn') || raw.startsWith('zh-sg') || raw.startsWith('zh-hans')) return 'zh-CN';
    if (raw.startsWith('zh-tw') || raw.startsWith('zh-hk') || raw.startsWith('zh-mo') || raw.startsWith('zh-hant')) return 'zh-TW';
    const base = raw.split('-')[0];
    const hit = LOCALE_CODES.find((code) => code.toLowerCase().split('-')[0] === base);
    return hit || FALLBACK_LOCALE;
  }

  function getLocaleMeta(code = currentLocale) {
    return LOCALE_MAP.get(normalizeLocale(code)) || LOCALE_MAP.get(SOURCE_LOCALE);
  }

  function listLocales() {
    return LOCALES.map((item) => ({ ...item }));
  }

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function containsSourceChar(value) {
    return /[\u3400-\u9fff\uf900-\ufaff\uff01-\uff5e\u3000-\u303f]/.test(String(value || ''));
  }

  function hasHan(value) {
    return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(value || ''));
  }

  function collapseSpaces(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function parsePattern(key) {
    const tokens = [];
    const parts = [];
    const re = /\{(\d+)\}/g;
    let last = 0;
    let m;
    while ((m = re.exec(key))) {
      parts.push({ text: key.slice(last, m.index) });
      parts.push({ index: Number(m[1]) });
      tokens.push(Number(m[1]));
      last = re.lastIndex;
    }
    parts.push({ text: key.slice(last) });
    return { tokens, parts };
  }

  function buildMatcher(key) {
    const { tokens } = parsePattern(key);
    const re = /\{(\d+)\}/g;
    let pattern = '^';
    let last = 0;
    let m;
    while ((m = re.exec(key))) {
      pattern += escapeRegExp(key.slice(last, m.index)) + '([\\s\\S]*?)';
      last = re.lastIndex;
    }
    pattern += escapeRegExp(key.slice(last)) + '$';
    const staticLength = key.replace(/\{\d+\}/g, '').length;
    return { regex: new RegExp(pattern), tokens, staticLength };
  }

  function loadDict(code) {
    if (code === SOURCE_LOCALE) return null;
    const bundled = root && root.__COMO_LOCALES__;
    if (bundled && Object.prototype.hasOwnProperty.call(bundled, code)) {
      return bundled[code] || null;
    }
    if (typeof require === 'function') {
      try {
        const fs = require('fs');
        const path = require('path');
        const file = path.join(__dirname, '..', 'locales', `${code}.json`);
        if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function getCatalog(code) {
    if (catalogCache.has(code)) return catalogCache.get(code);
    const dict = loadDict(code) || {};
    const exact = new Map();
    const patterns = [];
    for (const [key, rawValue] of Object.entries(dict)) {
      if (typeof rawValue !== 'string' || !rawValue) continue;
      if (/\{\d+\}/.test(key)) exact.set(key, rawValue);
      else exact.set(key, rawValue);
      if (/\{\d+\}/.test(key)) {
        const matcher = buildMatcher(key);
        patterns.push({
          regex: matcher.regex,
          tokens: matcher.tokens,
          template: rawValue,
          staticLength: matcher.staticLength,
          key,
        });
      }
    }
    patterns.sort((a, b) => b.staticLength - a.staticLength || b.key.length - a.key.length);
    const catalog = { exact, patterns, cache: new Map(), code };
    catalogCache.set(code, catalog);
    return catalog;
  }

  function interpolateVars(template, vars) {
    if (!vars || typeof vars !== 'object') return template;
    return String(template).replace(/\{([A-Za-z0-9_]+)\}/g, (match, name) => {
      if (Array.isArray(vars) && /^\d+$/.test(name) && Number(name) < vars.length) {
        const v = vars[Number(name)];
        return v === undefined || v === null ? '' : String(v);
      }
      if (!Array.isArray(vars) && Object.prototype.hasOwnProperty.call(vars, name)) {
        const v = vars[name];
        return v === undefined || v === null ? '' : String(v);
      }
      return match;
    });
  }

  function substitute(template, match, tokens, code, depth) {
    return String(template).replace(/\{(\d+)\}/g, (whole, idx) => {
      const pos = tokens.indexOf(Number(idx));
      if (pos < 0) return whole;
      const raw = match[pos + 1];
      if (raw === undefined) return whole;
      
      if (depth < 3 && containsSourceChar(raw) && code !== SOURCE_LOCALE) {
        return lookupInLocale(code, raw, depth + 1);
      }
      return raw;
    });
  }

  function lookupInLocale(code, core, depth) {
    if (code === SOURCE_LOCALE) return core;
    const catalog = getCatalog(code);
    const cached = catalog.cache.get(core);
    if (cached !== undefined) return cached;
    let out;
    const exact = catalog.exact.get(core);
    if (exact !== undefined) {
      out = exact;
    } else {
      const collapsed = collapseSpaces(core);
      if (collapsed !== core) {
        const exact2 = catalog.exact.get(collapsed);
        if (exact2 !== undefined) out = exact2;
      }
    }
    if (out === undefined) {
      for (const p of catalog.patterns) {
        const m = p.regex.exec(core);
        if (!m) continue;
        out = substitute(p.template, m, p.tokens, code, depth);
        break;
      }
    }
    if (out === undefined) {
      if (code !== FALLBACK_LOCALE && depth < 4) {
        out = lookupInLocale(FALLBACK_LOCALE, core, depth + 1);
      } else {
        out = core;
      }
    }
    catalog.cache.set(core, out);
    return out;
  }

  function translate(text, vars) {
    if (text === null || text === undefined) return text;
    let raw = String(text);
    if (!raw) return raw;
    const code = currentLocale;
    if (code === SOURCE_LOCALE) {
      return vars && typeof vars === 'object' ? interpolateVars(raw, vars) : raw;
    }
    let lead = '';
    let trail = '';
    let core = raw;
    const leadMatch = core.match(/^\s+/);
    if (leadMatch) {
      lead = leadMatch[0];
      core = core.slice(lead.length);
    }
    const trailMatch = core.match(/\s+$/);
    if (trailMatch) {
      trail = trailMatch[0];
      core = core.slice(0, core.length - trail.length);
    }
    if (!core) return raw;
    if (!containsSourceChar(core)) return raw;
    let out = lookupInLocale(code, core, 0);
    if (vars && typeof vars === 'object') out = interpolateVars(out, vars);
    return lead + out + trail;
  }

  function setLocale(code) {
    const next = normalizeLocale(code);
    if (next !== currentLocale) {
      currentLocale = next;
    }
    return currentLocale;
  }

  function getLocale() {
    return currentLocale;
  }

  function clearCache() {
    catalogCache.clear();
  }

  
  function translateHtml(html) {
    let text = String(html === null || html === undefined ? '' : html);
    if (currentLocale === SOURCE_LOCALE) return text;
    
    const stash = [];
    const stashKeep = (m) => {
      const token = `\u0001COMO_STASH_${stash.length}\u0001`;
      stash.push(m);
      return token;
    };
    text = text.replace(/<(script|style|svg|symbol)\b[\s\S]*?<\/\1>/gi, stashKeep);
    
    text = text.replace(/>([^<]+)</g, (whole, chunk) => {
      if (!containsSourceChar(chunk)) return whole;
      return `>${translate(chunk)}<`;
    });
    
    text = text.replace(/\b(title|placeholder|aria-label|alt)\s*=\s*("([^"]*)"|'([^']*)')/gi, (whole, name, quoted, dq, sq) => {
      const raw = dq !== undefined ? dq : sq;
      if (!raw || !containsSourceChar(raw)) return whole;
      const quote = quoted.startsWith("'") ? "'" : '"';
      return `${name}=${quote}${translate(raw)}${quote}`;
    });
    text = text.replace(/\u0001COMO_STASH_(\d+)\u0001/g, (_m, idx) => stash[Number(idx)] || '');
    return text;
  }

  return {
    LOCALES,
    LOCALE_CODES,
    SOURCE_LOCALE,
    FALLBACK_LOCALE,
    normalizeLocale,
    localeForSystem,
    getLocale,
    setLocale,
    getLocaleMeta,
    getMeta: getLocaleMeta,
    listLocales,
    translate,
    t: translate,
    translateHtml,
    containsSourceChar,
    hasHan,
    collapseSpaces,
    clearCache,
    interpolateVars,
    _buildMatcher: buildMatcher,
  };
});
