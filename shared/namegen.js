
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const packs = {};
    for (const id of ['zh', 'ja', 'ko', 'en', 'fr', 'de', 'es', 'pt', 'ru', 'it']) {
      try {
        packs[id] = require('./names/' + id + '.js');
      } catch (_) {
        
      }
    }
    let blocklist = null;
    try {
      blocklist = require('./names/blocklist.js');
    } catch (_) {
      blocklist = null;
    }
    let hant = null;
    try {
      hant = require('./names/zh-hant.js');
    } catch (_) {
      hant = null;
    }
    module.exports = factory({ packs, blocklist, hant });
  } else {
    root.InkNameGen = factory({
      packs: root.InkNamePacks || {},
      blocklist: root.InkNameBlocklist || null,
      hant: root.InkNameHant || null,
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (deps) {
  'use strict';

  const PACKS = deps.packs || {};
  const BL = deps.blocklist || { names: {}, blocked: {}, zhPinyin: new Set() };
  const HANT = deps.hant || null;
  const CULTURE_ORDER = ['zh', 'ja', 'ko', 'en', 'fr', 'de', 'es', 'pt', 'ru', 'it'];
  const CATEGORIES = ['person', 'place', 'org', 'item'];
  const TEMPERAMENTS = [
    { id: 'gentle', zh: '温润', en: 'Warm and gentle' },
    { id: 'cool', zh: '清冷', en: 'Cool and aloof' },
    { id: 'literary', zh: '书卷', en: 'Literary' },
    { id: 'spirited', zh: '英气', en: 'Spirited' },
    { id: 'bright', zh: '明快', en: 'Bright' },
    { id: 'steady', zh: '沉稳', en: 'Steady' },
  ];
  const GENDERS = [
    { id: 'm', zh: '男', en: 'Male' },
    { id: 'f', zh: '女', en: 'Female' },
    { id: 'n', zh: '中性', en: 'Neutral' },
  ];
  const TEMPERAMENT_IDS = TEMPERAMENTS.map((item) => item.id);
  const LOCALE_CULTURE = {
    'zh-CN': 'zh',
    'zh-TW': 'zh',
    en: 'en',
    ja: 'ja',
    ko: 'ko',
    fr: 'fr',
    de: 'de',
    es: 'es',
    pt: 'pt',
    ru: 'ru',
    it: 'it',
  };

  

  function norm(value) {
    return String(value == null ? '' : value).toLowerCase().replace(/\s+/g, ' ').trim();
  }
  function compactKey(value) {
    return norm(value).replace(/[\s\-'’`·.,]/g, '');
  }
  function cap(word) {
    const s = String(word || '');
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  }
  function styleAllows(entry, style) {
    return !entry || !Array.isArray(entry.s) || entry.s.includes(style);
  }
  function genderAllows(genderTag, wanted) {
    if (!wanted || wanted === 'any') return true;
    if (wanted === 'm') return genderTag === 'm' || genderTag === 'n';
    if (wanted === 'f') return genderTag === 'f' || genderTag === 'n';
    return true;
  }

  
  function seedToInt(seed) {
    if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0;
    const str = String(seed == null ? '' : seed);
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function makeRng(seed) {
    const initial = seed === undefined || seed === null
      ? (Math.floor(Math.random() * 0xffffffff) ^ (Date.now() & 0xffffffff)) >>> 0
      : seedToInt(seed);
    let a = initial || 0x9e3779b9;
    const next = () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    next.int = (max) => Math.floor(next() * max);
    next.pick = (arr) => arr[Math.floor(next() * arr.length)];
    next.chance = (p) => next() < p;
    next.weighted = (arr) => {
      let total = 0;
      for (const item of arr) total += Math.max(0.0001, Number(item.w) || 1);
      let r = next() * total;
      for (const item of arr) {
        r -= Math.max(0.0001, Number(item.w) || 1);
        if (r <= 0) return item;
      }
      return arr[arr.length - 1];
    };
    return next;
  }

  

  function convertNameToHant(name, isPerson = true) {
    if (!HANT || !name) return name;
    const map = (isPerson && HANT.nameChars) || HANT.chars || {};
    let out = '';
    for (const ch of String(name)) out += Object.prototype.hasOwnProperty.call(map, ch) ? map[ch] : ch;
    return out;
  }
  function toHant(text) {
    if (!HANT || !text) return text;
    const phrases = HANT.phrases || {};
    const chars = HANT.chars || {};
    const src = String(text);
    let out = '';
    let i = 0;
    const maxLen = HANT.maxPhraseLen || 6;
    while (i < src.length) {
      let matched = false;
      for (let len = Math.min(maxLen, src.length - i); len >= 2; len -= 1) {
        const chunk = src.slice(i, i + len);
        if (Object.prototype.hasOwnProperty.call(phrases, chunk)) {
          out += phrases[chunk];
          i += len;
          matched = true;
          break;
        }
      }
      if (matched) continue;
      const ch = src[i];
      out += Object.prototype.hasOwnProperty.call(chars, ch) ? chars[ch] : ch;
      i += 1;
    }
    return out;
  }

  

  const TONE_CHARS = {
    ā: 'a', á: 'a', ǎ: 'a', à: 'a',
    ē: 'e', é: 'e', ě: 'e', è: 'e',
    ī: 'i', í: 'i', ǐ: 'i', ì: 'i',
    ō: 'o', ó: 'o', ǒ: 'o', ò: 'o',
    ū: 'u', ú: 'u', ǔ: 'u', ù: 'u',
    ǖ: 'v', ǘ: 'v', ǚ: 'v', ǜ: 'v', ü: 'v',
    ń: 'n', ň: 'n', ǹ: 'n', ḿ: 'm',
  };
  const TONED_VOWELS = 'āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜńňǹḿ';

  function stripTones(text) {
    const lower = String(text || '').toLowerCase();
    let out = '';
    for (const ch of lower) out += Object.prototype.hasOwnProperty.call(TONE_CHARS, ch) ? TONE_CHARS[ch] : ch;
    return out.replace(/['’\s\-·.]/g, '');
  }
  
  function pinyinSyllables(pinyin) {
    const py = String(pinyin || '').toLowerCase();
    const nuclei = [];
    for (let i = 0; i < py.length; i += 1) {
      if (TONED_VOWELS.includes(py[i])) nuclei.push(i);
    }
    if (!nuclei.length) return [stripTones(py)].filter(Boolean);
    const syllables = [];
    let start = 0;
    for (let k = 0; k < nuclei.length; k += 1) {
      if (k === nuclei.length - 1) {
        syllables.push(stripTones(py.slice(start)));
        break;
      }
      const nuc = nuclei[k];
      const runStart = nuc + 1;
      const runEnd = nuclei[k + 1]; 
      const run = py.slice(runStart, runEnd).replace(/['’]/g, '');
      let coda = '';
      if (run.startsWith('ng') && run.length >= 2) coda = 'ng';
      else if (run.startsWith('n') && run.length >= 2 && run[1] !== 'g') coda = 'n';
      const end = runStart + coda.length;
      syllables.push(stripTones(py.slice(start, end)));
      start = end;
    }
    return syllables.filter(Boolean);
  }

  const BAD_PINYIN_COMPACT = new Set([...((BL && BL.zhPinyin) || [])].map((item) => String(item).replace(/\s+/g, '')));
  const ZH_NAMES_BLOCK = (BL && BL.names && BL.names.zh) || new Set();

  function validateZhPerson(s, g) {
    const fullName = s.n + g.n;
    
    if (new Set(Array.from(fullName)).size !== Array.from(fullName).length) return { ok: false };
    
    const tones = [...(s.t || []), ...(g.t || [])];
    const syls = [...pinyinSyllables(s.py), ...pinyinSyllables(g.py)];
    for (let i = 1; i < syls.length; i += 1) {
      if (syls[i] === syls[i - 1]) return { ok: false };
    }
    if (tones.length >= 3 && tones.every((t) => t === tones[0])) return { ok: false, reason: 'tone' };
    
    if (ZH_NAMES_BLOCK.has(norm(fullName))) return { ok: false };
    const pinyinCompact = stripTones(s.py) + stripTones(g.py);
    if (BAD_PINYIN_COMPACT.has(pinyinCompact)) return { ok: false };
    return { ok: true, fullName, tones, syllables: syls };
  }

  function prosodyText(tones) {
    const pattern = tones.map((t) => (t <= 2 ? '平' : '仄')).join('');
    const varied = pattern.includes('平') && pattern.includes('仄');
    const last = tones[tones.length - 1];
    const endingZh = last <= 2 ? '收尾平声，读来舒展' : '收尾仄声，干净利落';
    const endingEn = last <= 2 ? 'ending on a level tone, open and flowing' : 'ending on an oblique tone, crisp and firm';
    const patternEn = pattern.replace(/平/g, 'level ').replace(/仄/g, 'oblique ').trim();
    return {
      pattern,
      varied,
      zh: `声调 ${pattern}（${tones.join('·')}），${varied ? '平仄相间，' : ''}${endingZh}。`,
      en: `Tones ${tones.join('-')} (${patternEn}), ${varied ? 'varied, ' : ''}${endingEn}.`,
    };
  }

  function givenProsodyText(tones) {
    const pattern = tones.map((t) => (t <= 2 ? '平' : '仄')).join('');
    const varied = pattern.includes('平') && pattern.includes('仄');
    const last = tones[tones.length - 1];
    const endingZh = last <= 2 ? '收尾平声，读来舒展' : '收尾仄声，干净利落';
    const endingEn = last <= 2 ? 'ending on a level tone, open and flowing' : 'ending on an oblique tone, crisp and firm';
    const patternEn = pattern.replace(/平/g, 'level ').replace(/仄/g, 'oblique ').trim();
    return {
      pattern,
      zh: `名字声调 ${pattern}（${tones.join('·')}），${varied ? '平仄相间，' : ''}${endingZh}。`,
      en: `Given-name tones ${tones.join('-')} (${patternEn}), ${varied ? 'varied, ' : ''}${endingEn}.`,
    };
  }

  

  const CUSTOM_SURNAME_NOTE_ZH = '自定姓氏';
  const CUSTOM_SURNAME_NOTE_EN = 'Custom surname';

  
  function validateSurname(culture, raw) {
    const value = String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ');
    if (!value) return { ok: true, code: 'empty', value: '' };
    const len = Array.from(value).length;
    const id = PACKS[culture] ? culture : 'zh';
    if (id === 'zh') {
      if (!/^[\u3400-\u9fff]+$/.test(value) || len > 3) return { ok: false, code: 'invalid', value };
      return { ok: true, code: 'ok', value };
    }
    if (id === 'ja') {
      if (!/^[\u3040-\u30ff\u3400-\u9fff々ー]+$/.test(value) || len > 6) return { ok: false, code: 'invalid', value };
      return { ok: true, code: 'ok', value };
    }
    if (id === 'ko') {
      if (!/^[\uac00-\ud7a3\u1100-\u11ff\u3130-\u318f\u3400-\u9fff]+$/.test(value) || len > 4) {
        return { ok: false, code: 'invalid', value };
      }
      return { ok: true, code: 'ok', value };
    }
    if (id === 'ru') {
      if (!/^[\u0400-\u04ff]+(?:-[\u0400-\u04ff]+)*$/.test(value) || len > 20) return { ok: false, code: 'invalid', value };
      return { ok: true, code: 'ok', value };
    }
    
    if (
      !/^[A-Za-zÀ-ÖØ-öø-ÿĀ-žŒœÆæ]+(?:[ '-][A-Za-zÀ-ÖØ-öø-ÿĀ-žŒœÆæ]+)*\.?$/.test(value) ||
      len > 24
    ) {
      return { ok: false, code: 'invalid', value };
    }
    return { ok: true, code: 'ok', value };
  }

  
  function listSurnames(culture, style = '') {
    const pack = PACKS[culture];
    if (!pack || !pack.person || !Array.isArray(pack.person.surnames)) return [];
    const format = pack.person.format || (pack.id === 'zh' ? 'zh' : 'western');
    const out = [];
    const seen = new Set();
    for (const item of pack.person.surnames) {
      if (!item || !item.n) continue;
      if (style && !styleAllows(item, style)) continue;
      const key = format === 'western' ? norm(item.n) : item.n;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item.n);
      }
      if (format === 'ru' && item.f && !seen.has(item.f)) {
        seen.add(item.f);
        out.push(item.f);
      }
    }
    return out;
  }

  function findKnownSurname(person, custom, format) {
    const list = Array.isArray(person.surnames) ? person.surnames : [];
    if (!custom) return null;
    if (format === 'western') {
      const key = norm(custom);
      return list.find((item) => norm(item.n) === key) || null;
    }
    if (format === 'ru') {
      return list.find((item) => item.n === custom || (item.f && item.f === custom)) || null;
    }
    return list.find((item) => item.n === custom) || null;
  }

  function formatCustomWesternSurname(raw) {
    const value = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!value) return value;
    
    if (value === value.toLowerCase()) {
      return value.replace(/(^|[\s'-])(\p{L})/gu, (whole, sep, ch) => sep + ch.toUpperCase());
    }
    return value;
  }

  

  function zhWord(entity) {
    return { label: entity.n, reading: entity.py || '', zh: entity.zh, en: entity.en };
  }

  function isBlockedName(culture, name, reading) {
    const set = BL && BL.names && BL.names[culture];
    if (!set) return false;
    
    const nameKey = norm(name);
    if (set.has(nameKey) || set.has(nameKey.replace(/\s+/g, ''))) return true;
    if (reading) {
      const readingKey = norm(reading);
      if (set.has(readingKey) || set.has(readingKey.replace(/\s+/g, ''))) return true;
    }
    return false;
  }
  function isBlockedCategory(culture, category, name) {
    const group = BL && BL.blocked && BL.blocked[culture];
    if (!group) return false;
    const set = group[category];
    if (!set) return false;
    return set.has(norm(name)) || set.has(norm(name).replace(/\s+/g, ''));
  }

  

  function buildPersonCandidate(pack, rng, opts) {
    const person = pack.person;
    if (!person) return null;
    const culture = pack.id;
    const format = person.format || (pack.id === 'zh' ? 'zh' : 'western');
    const customRaw = String(opts.surname || '').trim().replace(/\s+/g, ' ');
    const known = customRaw ? findKnownSurname(person, customRaw, format) : null;
    const usingCustom = Boolean(customRaw && !known);
    const surnames = person.surnames.filter((item) => styleAllows(item, opts.style));
    let givenPool = person.given.filter((item) => styleAllows(item, opts.style) && genderAllows(item.g, opts.gender));
    if ((!surnames.length && !customRaw) || !givenPool.length) return null;
    if (opts.temperament) {
      const filtered = givenPool.filter((item) => Array.isArray(item.tp) && item.tp.includes(opts.temperament));
      if (filtered.length >= 2) givenPool = filtered;
    }
    
    
    const s = known || rng.weighted(surnames.length ? surnames : person.surnames);
    
    const weightedGiven = givenPool.map((item) => ({
      item,
      w: (Number(item.w) || 1) * (Array.from(item.n).length === 1 ? 0.5 : 1),
    }));
    const g = rng.weighted(weightedGiven).item;
    let name = '';
    let reading = '';
    let parts = [];
    let tones = null;
    let noteZh = '';
    let noteEn = '';
    let genderTag = g.g || 'n';
    const customPart = () => ({ label: customRaw, reading: '', zh: CUSTOM_SURNAME_NOTE_ZH, en: CUSTOM_SURNAME_NOTE_EN });

    if (format === 'zh') {
      if (usingCustom) {
        
        const fullName = customRaw + g.n;
        const chars = Array.from(fullName);
        if (new Set(chars).size !== chars.length) return null;
        if (ZH_NAMES_BLOCK.has(norm(fullName))) return null;
        name = fullName;
        reading = g.py;
        parts = [customPart(), { label: g.n, reading: g.py, zh: g.zh, en: g.en }];
        tones = g.t.slice();
        const gp = givenProsodyText(tones);
        noteZh = gp.zh;
        noteEn = gp.en;
        genderTag = g.g;
      } else {
        const check = validateZhPerson(s, g);
        if (!check.ok) return null;
        name = check.fullName;
        reading = `${s.py} ${g.py}`;
        parts = [
          { label: s.n, reading: s.py, zh: s.oz, en: s.oe },
          { label: g.n, reading: g.py, zh: g.zh, en: g.en },
        ];
        tones = check.tones;
        const prosody = prosodyText(tones);
        noteZh = prosody.zh;
        noteEn = prosody.en;
        genderTag = g.g;
      }
    } else if (format === 'ja') {
      if (usingCustom) {
        name = `${customRaw} ${g.n}`;
        reading = `${g.kana} · ${g.romaji}`;
        parts = [customPart(), { label: g.n, reading: `${g.kana} · ${g.romaji}`, zh: g.zh, en: g.en }];
      } else {
        name = `${s.n} ${g.n}`;
        const nativeReading = `${s.kana} ${g.kana}`;
        const romanReading = `${g.romaji} ${s.romaji}`;
        reading = `${nativeReading} · ${romanReading}`;
        parts = [
          { label: s.n, reading: `${s.kana} · ${s.romaji}`, zh: s.zh, en: s.en },
          { label: g.n, reading: `${g.kana} · ${g.romaji}`, zh: g.zh, en: g.en },
        ];
      }
      genderTag = g.g || 'n';
    } else if (format === 'ko') {
      if (usingCustom) {
        name = `${customRaw}${g.n}`;
        reading = g.romaja;
        parts = [customPart(), { label: g.n, reading: g.romaja, zh: g.zh, en: g.en }];
      } else {
        name = `${s.n}${g.n}`;
        reading = `${s.romaja} ${g.romaja}`;
        parts = [
          { label: s.n, reading: s.romaja, zh: s.zh, en: s.en },
          { label: g.n, reading: g.romaja, zh: g.zh, en: g.en },
        ];
      }
      genderTag = g.g || 'n';
    } else if (format === 'ru') {
      if (usingCustom) {
        name = `${g.n} ${customRaw}`;
        reading = g.tr;
        parts = [{ label: g.n, reading: g.tr, zh: g.zh, en: g.en }, customPart()];
      } else {
        const female = genderTag === 'f';
        const surname = female && s.f ? s.f : s.n;
        const surnameTr = female && s.trf ? s.trf : s.tr;
        name = `${g.n} ${surname}`;
        reading = `${g.tr} ${surnameTr}`;
        parts = [
          { label: g.n, reading: g.tr, zh: g.zh, en: g.en },
          { label: surname, reading: surnameTr, zh: s.zh, en: s.en },
        ];
      }
    } else if (usingCustom) {
      const display = formatCustomWesternSurname(customRaw);
      name = `${g.n} ${display}`;
      reading = '';
      parts = [
        { label: g.n, reading: '', zh: g.zh, en: g.en },
        { label: display, reading: '', zh: CUSTOM_SURNAME_NOTE_ZH, en: CUSTOM_SURNAME_NOTE_EN },
      ];
      genderTag = g.g || 'n';
    } else {
      name = `${g.n} ${s.n}`;
      reading = '';
      parts = [
        { label: g.n, reading: '', zh: g.zh, en: g.en },
        { label: s.n, reading: '', zh: s.zh, en: s.en },
      ];
      genderTag = g.g || 'n';
    }

    
    if (isBlockedName(culture, name, usingCustom ? '' : reading)) return null;
    
    if (!usingCustom && format !== 'zh' && format !== 'western') {
      const set = BL && BL.names && BL.names[culture];
      if (set && reading) {
        const alt = reading.split(' · ').map((x) => norm(x));
        if (alt.some((x) => x && set.has(x))) return null;
      }
    }
    return {
      kind: 'person',
      culture,
      name,
      reading,
      parts,
      gender: genderTag,
      temperaments: Array.isArray(g.tp) ? g.tp.slice() : [],
      subtype: '',
      tones: tones || undefined,
      noteZh: noteZh || '',
      noteEn: noteEn || '',
      givenKey: `${g.n}#${g.py || g.tr || g.romaji || g.kana || g.romaja || ''}`,
      surnameLabel: usingCustom ? format === 'western' ? formatCustomWesternSurname(customRaw) : customRaw : format === 'ru' ? (genderTag === 'f' && s.f ? s.f : s.n) : s.n,
      customSurname: usingCustom,
    };
  }

  

  function buildZhComposed(pack, rng, opts, category) {
    const table = pack[category];
    if (!table || !table.stems || !table.suffixes) return null;
    const stems = table.stems.filter((item) => styleAllows(item, opts.style));
    const suffixes = table.suffixes.filter((item) => styleAllows(item, opts.style));
    if (!stems.length || !suffixes.length) return null;
    const stem = rng.weighted(stems);
    const suffix = rng.weighted(suffixes);
    const a = Array.from(stem.n);
    const b = Array.from(suffix.n);
    if (a[a.length - 1] === b[0]) return null; 
    const name = stem.n + suffix.n;
    const reading = `${stem.py} ${cap(suffix.py)}`;
    const parts = [zhWord(stem), zhWord(suffix)];
    const result = {
      kind: category,
      culture: 'zh',
      name,
      reading,
      parts,
      gender: '',
      temperaments: [],
      subtype: category === 'item' ? suffix.subtype || '' : '',
      itemGroup: category === 'item' ? suffix.group || '' : '',
      noteZh: '',
      noteEn: '',
    };
    return result;
  }

  

  function enPlaceCore(pack, rng) {
    const place = pack.place;
    const p = rng.pick(place.prefixes);
    const s = rng.pick(place.suffixes);
    return { prefix: p, suffix: s, word: cap(p.n) + s.n };
  }
  function buildEnPlace(pack, rng) {
    const core = enPlaceCore(pack, rng);
    return {
      kind: 'place', name: core.word, reading: '',
      parts: [
        { label: cap(core.prefix.n), reading: '', zh: core.prefix.zh, en: core.prefix.en },
        { label: core.suffix.n, reading: '', zh: core.suffix.zh, en: core.suffix.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildEnOrg(pack, rng) {
    const core = enPlaceCore(pack, rng);
    const suffix = rng.pick(pack.org.suffixes);
    return {
      kind: 'org', name: `${core.word} ${suffix.n}`, reading: '',
      parts: [
        {
          label: core.word, reading: '',
          zh: `${core.prefix.zh}与${core.suffix.zh}之地`,
          en: `${core.prefix.en} + ${core.suffix.en}`,
        },
        { label: suffix.n, reading: '', zh: suffix.zh, en: suffix.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildEnItem(pack, rng) {
    const table = pack.item;
    if (rng.chance(0.56)) {
      const adj = rng.pick(table.adjectives);
      const noun = rng.pick(table.nouns);
      return {
        kind: 'item', name: `The ${cap(adj.n)} ${cap(noun.n)}`, reading: '',
        parts: [
          { label: cap(adj.n), reading: '', zh: adj.zh, en: adj.en },
          { label: cap(noun.n), reading: '', zh: noun.zh, en: noun.en },
        ],
        subtype: 'artifact', noteZh: '', noteEn: '',
      };
    }
    const noun = rng.pick(table.nouns);
    const elem = rng.pick(table.elements);
    return {
      kind: 'item', name: `The ${cap(noun.n)} of ${cap(elem.n)}`, reading: '',
      parts: [
        { label: cap(noun.n), reading: '', zh: noun.zh, en: noun.en },
        { label: cap(elem.n), reading: '', zh: elem.zh, en: elem.en },
      ],
      subtype: 'artifact', noteZh: '', noteEn: '',
    };
  }

  

  function dePlaceCore(pack, rng) {
    const p = rng.pick(pack.place.prefixes);
    const s = rng.pick(pack.place.suffixes);
    const pa = Array.from(p.n);
    const sa = Array.from(s.n);
    if (pa[pa.length - 1] === sa[0]) return null;
    const raw = p.n + s.n;
    return { prefix: p, suffix: s, word: cap(raw), raw };
  }
  function buildDePlace(pack, rng) {
    const core = dePlaceCore(pack, rng);
    if (!core) return null;
    return {
      kind: 'place', name: core.word, reading: '',
      parts: [
        { label: cap(core.prefix.n), reading: '', zh: core.prefix.zh, en: core.prefix.en },
        { label: core.suffix.n, reading: '', zh: core.suffix.zh, en: core.suffix.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildDeOrg(pack, rng) {
    const core = dePlaceCore(pack, rng);
    if (!core) return null;
    const suffix = rng.pick(pack.org.suffixes);
    return {
      kind: 'org', name: `${core.word}-${suffix.n}`, reading: '',
      parts: [
        {
          label: core.word, reading: '',
          zh: `${core.prefix.zh}与${core.suffix.zh}之地`,
          en: `${core.prefix.en} + ${core.suffix.en}`,
        },
        { label: suffix.n, reading: '', zh: suffix.zh, en: suffix.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildDeItem(pack, rng) {
    const base = rng.pick(pack.item.bases);
    const root = rng.pick(pack.item.roots);
    const ra = Array.from(root.n);
    const ba = Array.from(base.n);
    if (ra[ra.length - 1] === ba[0]) return null;
    const raw = root.n + base.n;
    return {
      kind: 'item', name: cap(raw), reading: '',
      parts: [
        { label: cap(root.n), reading: '', zh: root.zh, en: root.en },
        { label: cap(base.n), reading: '', zh: base.zh, en: base.en },
      ],
      subtype: 'artifact', noteZh: '', noteEn: '',
    };
  }

  

  function pickAgree(adj, gender) {
    return gender === 'f' ? adj.f : adj.m;
  }
  function buildFrPlace(pack, rng) {
    const head = rng.pick(pack.place.heads);
    const adj = rng.pick(pack.place.adjectives);
    const form = pickAgree(adj, head.g);
    const ha = Array.from(head.n);
    if (ha[ha.length - 1].toLowerCase() === form.charAt(0)) return null;
    return {
      kind: 'place', name: cap(head.n + form), reading: '',
      parts: [
        { label: head.n, reading: '', zh: head.zh, en: head.en },
        { label: cap(form), reading: '', zh: adj.zh, en: adj.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildFrOrg(pack, rng) {
    const type = rng.pick(pack.org.types);
    const stem = rng.pick(pack.org.stems);
    return {
      kind: 'org', name: `${type.n} ${stem.n}`, reading: '',
      parts: [
        { label: type.n, reading: '', zh: type.zh, en: type.en },
        { label: stem.n, reading: '', zh: stem.zh, en: stem.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildFrItem(pack, rng) {
    const noun = rng.pick(pack.item.nouns);
    const element = rng.pick(pack.item.elements);
    const art = String(noun.art || '');
    const head = art.endsWith("'") || art.endsWith('’') ? `${art}${noun.n}` : `${art} ${noun.n}`;
    return {
      kind: 'item', name: `${head} ${element.phrase}`, reading: '',
      parts: [
        { label: noun.n, reading: '', zh: noun.zh, en: noun.en },
        { label: element.n, reading: '', zh: element.zh, en: element.en },
      ],
      subtype: 'artifact', noteZh: '', noteEn: '',
    };
  }
  function buildEsPlace(pack, rng) {
    const head = rng.pick(pack.place.heads);
    const adj = rng.pick(pack.place.adjectives);
    const form = pickAgree(adj, head.g);
    return {
      kind: 'place', name: `${head.n} ${cap(form)}`, reading: '',
      parts: [
        { label: head.n, reading: '', zh: head.zh, en: head.en },
        { label: cap(form), reading: '', zh: adj.zh, en: adj.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildEsOrg(pack, rng) {
    const type = rng.pick(pack.org.types);
    const stem = rng.pick(pack.org.stems);
    return {
      kind: 'org', name: `${type.n} ${stem.n}`, reading: '',
      parts: [
        { label: type.n, reading: '', zh: type.zh, en: type.en },
        { label: stem.n, reading: '', zh: stem.zh, en: stem.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildEsItem(pack, rng) {
    const noun = rng.pick(pack.item.nouns);
    const element = rng.pick(pack.item.elements);
    const art = String(noun.art || '');
    const head = art.endsWith("'") || art.endsWith('’') ? `${art}${noun.n}` : `${art} ${noun.n}`;
    return {
      kind: 'item', name: `${head} ${element.phrase}`, reading: '',
      parts: [
        { label: noun.n, reading: '', zh: noun.zh, en: noun.en },
        { label: element.n, reading: '', zh: element.zh, en: element.en },
      ],
      subtype: 'artifact', noteZh: '', noteEn: '',
    };
  }
  function buildItPlace(pack, rng) {
    const head = rng.pick(pack.place.heads);
    const adj = rng.pick(pack.place.adjectives);
    const form = pickAgree(adj, head.g);
    const ha = Array.from(head.n);
    const joined = ha[ha.length - 1].toLowerCase() === form.charAt(0);
    return {
      kind: 'place', name: joined ? `${head.n} ${cap(form)}` : cap(head.n + form), reading: '',
      parts: [
        { label: head.n, reading: '', zh: head.zh, en: head.en },
        { label: cap(form), reading: '', zh: adj.zh, en: adj.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildItOrg(pack, rng) {
    const type = rng.pick(pack.org.types);
    const stem = rng.pick(pack.org.stems);
    return {
      kind: 'org', name: `${type.n} ${stem.n}`, reading: '',
      parts: [
        { label: type.n, reading: '', zh: type.zh, en: type.en },
        { label: stem.n, reading: '', zh: stem.zh, en: stem.en },
      ],
      subtype: '', noteZh: '', noteEn: '',
    };
  }
  function buildItItem(pack, rng) {
    const noun = rng.pick(pack.item.nouns);
    const element = rng.pick(pack.item.elements);
    const art = String(noun.art || '');
    const head = art.endsWith("'") || art.endsWith('’') ? `${art}${noun.n}` : `${art} ${noun.n}`;
    return {
      kind: 'item', name: `${head} ${element.phrase}`, reading: '',
      parts: [
        { label: noun.n, reading: '', zh: noun.zh, en: noun.en },
        { label: element.n, reading: '', zh: element.zh, en: element.en },
      ],
      subtype: 'artifact', noteZh: '', noteEn: '',
    };
  }

  

  function buildListCandidate(pack, rng, opts, category) {
    const table = pack[category];
    if (!table || !Array.isArray(table.list)) return null;
    let pool = table.list.filter((item) => styleAllows(item, opts.style));
    if (!pool.length) pool = table.list;
    if (!pool.length) return null;
    const entry = rng.pick(pool);
    return {
      kind: category,
      name: entry.n,
      reading: entry.r || '',
      parts: [{ label: entry.n, reading: entry.r || '', zh: entry.zh, en: entry.en }],
      subtype: entry.kind || '',
      gender: '',
      temperaments: [],
      noteZh: entry.noteZh || '',
      noteEn: entry.noteEn || '',
    };
  }

  

  const COMPOSE_BUILDERS = {
    zh: {
      place: (pack, rng, opts) => buildZhComposed(pack, rng, opts, 'place'),
      org: (pack, rng, opts) => buildZhComposed(pack, rng, opts, 'org'),
      item: (pack, rng, opts) => buildZhComposed(pack, rng, opts, 'item'),
    },
    en: {
      place: (pack, rng) => buildEnPlace(pack, rng),
      org: (pack, rng) => buildEnOrg(pack, rng),
      item: (pack, rng) => buildEnItem(pack, rng),
    },
    de: {
      place: (pack, rng) => buildDePlace(pack, rng),
      org: (pack, rng) => buildDeOrg(pack, rng),
      item: (pack, rng) => buildDeItem(pack, rng),
    },
    fr: {
      place: (pack, rng) => buildFrPlace(pack, rng),
      org: (pack, rng) => buildFrOrg(pack, rng),
      item: (pack, rng) => buildFrItem(pack, rng),
    },
    es: {
      place: (pack, rng) => buildEsPlace(pack, rng),
      org: (pack, rng) => buildEsOrg(pack, rng),
      item: (pack, rng) => buildEsItem(pack, rng),
    },
    pt: {
      place: (pack, rng) => buildEsPlace(pack, rng),
      org: (pack, rng) => buildEsOrg(pack, rng),
      item: (pack, rng) => buildEsItem(pack, rng),
    },
    it: {
      place: (pack, rng) => buildItPlace(pack, rng),
      org: (pack, rng) => buildItOrg(pack, rng),
      item: (pack, rng) => buildItItem(pack, rng),
    },
  };

  function buildOne(pack, rng, opts) {
    if (opts.category === 'person') return buildPersonCandidate(pack, rng, opts);
    const builders = COMPOSE_BUILDERS[pack.id];
    if (builders && builders[opts.category]) return builders[opts.category](pack, rng, opts);
    return buildListCandidate(pack, rng, opts, opts.category);
  }

  

  function listCultures() {
    return CULTURE_ORDER.filter((id) => PACKS[id]).map((id) => {
      const pack = PACKS[id];
      return {
        id,
        nativeName: pack.nativeName,
        styles: pack.styles.map((style) => ({ id: style.id, zh: style.zh, en: style.en })),
        hasTemperament: pack.hasTemperament === true,
        styleAwareSecondary: pack.styleAwareSecondary === true,
        personFormat: (pack.person && pack.person.format) || 'western',
      };
    });
  }
  function listStyles(cultureId) {
    const pack = PACKS[cultureId] || PACKS.zh;
    return pack ? pack.styles.map((style) => ({ id: style.id, zh: style.zh, en: style.en })) : [];
  }
  function defaultCultureForLocale(locale) {
    const code = String(locale || 'zh-CN');
    const mapped = LOCALE_CULTURE[code] || LOCALE_CULTURE[code.split('-')[0]] || 'zh';
    return PACKS[mapped] ? mapped : Object.keys(PACKS)[0] || 'zh';
  }
  function defaultOptions(input = {}) {
    const packForLocale = PACKS[defaultCultureForLocale(input.locale)] || PACKS.zh;
    const culture = PACKS[input.culture] ? input.culture : (packForLocale ? packForLocale.id : 'zh');
    const pack = PACKS[culture] || Object.values(PACKS)[0];
    const styleIds = pack ? pack.styles.map((style) => style.id) : ['modern'];
    return {
      culture,
      category: 'person',
      style: styleIds.includes(input.style) ? input.style : styleIds[0],
      gender: ['m', 'f', 'any'].includes(input.gender) ? input.gender : 'any',
      temperament: culture === 'zh' && TEMPERAMENT_IDS.includes(input.temperament) ? input.temperament : '',
      count: Math.min(12, Math.max(4, Number(input.count) || 8)),
      seed: input.seed,
      exclude: Array.isArray(input.exclude) ? input.exclude : [],
      surname: typeof input.surname === 'string' ? input.surname.trim().replace(/\s+/g, ' ') : '',
    };
  }
  function normalizeOptions(input = {}) {
    const base = defaultOptions(input);
    const pack = PACKS[base.culture];
    const category = CATEGORIES.includes(input.category) ? input.category : 'person';
    const styles = pack.styles.map((style) => style.id);
    let style = styles.includes(input.style) ? input.style : styles[0];
    
    if (category !== 'person' && pack.styleAwareSecondary !== true) style = base.style;
    const temperament =
      category === 'person' && pack.hasTemperament === true && TEMPERAMENT_IDS.includes(input.temperament)
        ? input.temperament
        : '';
    return {
      culture: base.culture,
      category,
      style,
      gender: category === 'person' && ['m', 'f', 'any'].includes(input.gender) ? input.gender : 'any',
      temperament,
      count: Math.min(16, Math.max(1, Number(input.count) || 8)),
      seed: input.seed,
      exclude: Array.isArray(input.exclude) ? input.exclude : [],
      surname: category === 'person' && typeof input.surname === 'string' ? input.surname.trim().replace(/\s+/g, ' ') : '',
    };
  }

  

  function generate(input = {}) {
    const opts = normalizeOptions(input);
    const pack = PACKS[opts.culture];
    if (!pack) return [];
    
    if (opts.category === 'person' && opts.surname) {
      const surnameCheck = validateSurname(opts.culture, opts.surname);
      if (!surnameCheck.ok) return [];
      opts.surname = surnameCheck.value;
    }
    const rng = makeRng(opts.seed === undefined || opts.seed === null ? undefined : opts.seed);
    const excludeCompact = new Set();
    for (const name of opts.exclude) {
      if (typeof name !== 'string' || !name.trim()) continue;
      excludeCompact.add(compactKey(name));
      if (opts.culture === 'zh') {
        excludeCompact.add(compactKey(convertNameToHant(name, true)));
        excludeCompact.add(compactKey(convertNameToHant(name, false)));
      }
    }
    const traditional = input.traditional === true && opts.culture === 'zh';

    
    
    let givenPoolSize = 0;
    if (opts.category === 'person' && pack.person && Array.isArray(pack.person.given)) {
      let pool = pack.person.given.filter((item) => styleAllows(item, opts.style) && genderAllows(item.g, opts.gender));
      if (opts.temperament) {
        const filtered = pool.filter((item) => Array.isArray(item.tp) && item.tp.includes(opts.temperament));
        if (filtered.length >= 2) pool = filtered;
      }
      givenPoolSize = pool.length;
    }
    const enforceGivenDedupe = givenPoolSize >= opts.count;

    const chosen = [];
    const chosenKeys = new Set();
    const chosenReadings = new Set();
    const chosenGivens = new Set();
    const deferred = [];
    const deferredKeys = new Set();
    const maxAttempts = Math.max(120, opts.count * 90);

    for (let attempt = 0; attempt < maxAttempts && chosen.length < opts.count; attempt += 1) {
      const candidate = buildOne(pack, rng, opts);
      if (!candidate) continue;
      const nameKey = compactKey(candidate.name);
      if (!nameKey || chosenKeys.has(nameKey)) continue;
      if (isBlockedName(opts.culture, candidate.name, candidate.reading)) continue;
      if (isBlockedCategory(opts.culture, opts.category, candidate.name)) continue;
      const readingKey = candidate.reading ? `${opts.culture}|${compactKey(candidate.reading)}` : '';
      if (opts.category === 'person' && readingKey && chosenReadings.has(readingKey)) continue;
      
      if (
        enforceGivenDedupe &&
        opts.category === 'person' &&
        candidate.givenKey &&
        chosenGivens.has(candidate.givenKey)
      ) {
        continue;
      }
      const isPerson = opts.category === 'person';
      const item = {
        kind: opts.category,
        culture: opts.culture,
        style: opts.style,
        gender: candidate.gender || '',
        temperaments: candidate.temperaments || [],
        subtype: candidate.subtype || '',
        name: candidate.name,
        reading: candidate.reading || '',
        parts: candidate.parts || [],
        noteZh: candidate.noteZh || '',
        noteEn: candidate.noteEn || '',
        tones: candidate.tones,
      };
      if (opts.culture === 'zh') {
        item.nameHant = convertNameToHant(candidate.name, isPerson);
        item.partsHant = item.parts.map((part) => ({
          label: convertNameToHant(part.label, isPerson),
          reading: part.reading,
          zh: toHant(part.zh),
          en: part.en,
        }));
        item.noteZhHant = toHant(item.noteZh);
      }
      if (traditional && opts.culture === 'zh') {
        item.name = item.nameHant || item.name;
      }
      const excluded =
        excludeCompact.has(nameKey) ||
        (item.nameHant && excludeCompact.has(compactKey(item.nameHant))) ||
        excludeCompact.has(compactKey(toHant(candidate.name)));
      if (excluded) {
        if (!deferredKeys.has(nameKey)) {
          deferredKeys.add(nameKey);
          deferred.push(item);
        }
        continue;
      }
      chosenKeys.add(nameKey);
      if (readingKey && opts.category === 'person') chosenReadings.add(readingKey);
      if (candidate.givenKey) chosenGivens.add(candidate.givenKey);
      chosen.push(item);
    }
    
    if (chosen.length < opts.count) {
      for (const item of deferred) {
        if (chosen.length >= opts.count) break;
        const key = compactKey(item.name);
        if (chosenKeys.has(key)) continue;
        chosenKeys.add(key);
        chosen.push(item);
      }
    }
    return chosen;
  }

  return {
    CULTURE_ORDER,
    CATEGORIES,
    TEMPERAMENTS,
    GENDERS,
    listCultures,
    listStyles,
    defaultCultureForLocale,
    defaultOptions,
    normalizeOptions,
    listSurnames,
    validateSurname,
    generate,
    toHant,
    toHantName: convertNameToHant,
    _internal: { pinyinSyllables, stripTones, validateZhPerson, prosodyText, givenProsodyText, seedToInt },
  };
});
