'use strict';


const assert = require('assert');
const fs = require('fs');
const path = require('path');
const NG = require('../shared/namegen.js');
const { normalizeSettings } = require('../main/settings');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const HAN = /[\u3400-\u9fff]/;
const CYRILLIC = /[\u0400-\u04ff]/;
const HANGUL = /[\uac00-\ud7a3]/;
const KANA = /[\u3040-\u30ff]/;
const LATIN = /^[A-Za-zÀ-ÖØ-öø-ÿĀ-ž'’.\- ]+$/;

const names = (items) => items.map((item) => item.name);
const uniq = (list) => new Set(list).size === list.length;

console.log('--- registry & locale defaults ---');
assert.strictEqual(NG.CULTURE_ORDER.length, 10, '10 naming cultures');
const cultures = NG.listCultures();
assert.deepStrictEqual(cultures.map((c) => c.id), ['zh', 'ja', 'ko', 'en', 'fr', 'de', 'es', 'pt', 'ru', 'it']);
for (const culture of cultures) {
  assert(culture.nativeName && culture.styles.length >= 3, `culture metadata: ${culture.id}`);
}
const localeMap = {
  'zh-CN': 'zh', 'zh-TW': 'zh', en: 'en', ja: 'ja', ko: 'ko', fr: 'fr', de: 'de', es: 'es', pt: 'pt', ru: 'ru', it: 'it',
};
for (const [locale, expected] of Object.entries(localeMap)) {
  assert.strictEqual(NG.defaultCultureForLocale(locale), expected, `locale → culture: ${locale}`);
  const defaults = NG.defaultOptions({ locale });
  assert.strictEqual(defaults.culture, expected);
  assert.strictEqual(defaults.category, 'person');
  assert.strictEqual(defaults.count, 8);
}
assert.strictEqual(NG.defaultOptions({ locale: 'xx-YY' }).culture, 'zh');

console.log('--- zh: person quality / phonetics ---');
const ZH_STYLES = NG.listStyles('zh').map((s) => s.id);
assert.deepStrictEqual(ZH_STYLES, ['modern', 'classical', 'wuxia', 'fantasy', 'republic']);
const TP_IDS = NG.TEMPERAMENTS.map((t) => t.id);
assert.deepStrictEqual(TP_IDS.sort(), ['bright', 'cool', 'gentle', 'literary', 'spirited', 'steady']);
const { stripTones } = NG._internal;

for (const style of ZH_STYLES) {
  for (const gender of ['m', 'f', 'any']) {
    for (const seed of [1, 7, 'seed-a']) {
      const items = NG.generate({ culture: 'zh', category: 'person', style, gender, count: 8, seed });
      assert.strictEqual(items.length, 8, `zh ${style}/${gender}/${seed} count`);
      assert(uniq(names(items)), `zh ${style}/${gender} unique names`);
      for (const item of items) {
        assert(/^[\u3400-\u9fff]{2,4}$/.test(item.name), `zh name shape: ${item.name}`);
        assert.strictEqual(item.parts[0].label + item.parts[1].label, item.name, 'parts compose name');
        assert(item.reading && item.parts[0].reading && item.parts[1].reading, 'readings present');
        assert(item.noteZh.startsWith('声调 ') && item.noteZh.includes('平仄') === false || item.noteZh.startsWith('声调 '));
        assert(!HAN.test(item.noteEn) && item.noteEn.startsWith('Tones '), `prosody en: ${item.noteEn}`);
        assert(item.nameHant && item.partsHant[0].label + item.partsHant[1].label === item.nameHant);
        assert.strictEqual(item.style, style);
        if (gender === 'm') assert(item.gender === 'm' || item.gender === 'n', 'male pool only');
        if (gender === 'f') assert(item.gender === 'f' || item.gender === 'n', 'female pool only');
        
        const chars = Array.from(item.name);
        assert.strictEqual(new Set(chars).size, chars.length, `no repeated chars: ${item.name}`);
        const tones = item.tones;
        assert(Array.isArray(tones) && tones.length >= 2, 'tones recorded');
        assert(!(tones.length >= 3 && tones.every((t) => t === tones[0])), `no flat tone name: ${item.name}`);
        const syls = [...NG._internal.pinyinSyllables(item.parts[0].reading), ...NG._internal.pinyinSyllables(item.parts[1].reading)];
        for (let i = 1; i < syls.length; i += 1) assert.notStrictEqual(syls[i], syls[i - 1], `adjacent syllable differs: ${item.name}`);
        const pattern = tones.map((t) => (t <= 2 ? '平' : '仄')).join('');
        assert(item.noteZh.includes(pattern), `prosody pattern shown: ${item.name}`);
        assert(item.temperaments.length >= 1 && item.temperaments.every((t) => TP_IDS.includes(t)));
      }
    }
  }
}

for (const style of ZH_STYLES) {
  for (const gender of ['m', 'f']) {
    for (const tp of TP_IDS) {
      const items = NG.generate({ culture: 'zh', category: 'person', style, gender, temperament: tp, count: 8, seed: 5 });
      assert.strictEqual(items.length, 8, `zh temperament ${style}/${gender}/${tp} count`);
      for (const item of items) assert(item.temperaments.includes(tp), `temperament kept: ${item.name} → ${tp}`);
    }
  }
}

console.log('--- zh: blocklist / homophones / single-char ratio ---');
const famousZh = [
  '史珍香', '杜子腾', '范统', '朱逸群', '杨伟', '吴德', '吴能', '吴用', '秦寿', '贾正经', '夏建仁', '梅文化',
  '魏生津', '吴仁耀', '胡丽晶', '陶仁艳', '沈京兵', '赖月京', '范建', '姬从良', '秦得生',
  '李白', '杜甫', '苏轼', '李清照', '鲁迅', '金庸', '张爱玲', '沈从文', '顾城', '海子', '三毛', '琼瑶', '莫言',
  '毛泽东', '习近平', '蒋介石', '孙中山', '马云', '周杰伦', '刘德华', '姚明', '刘翔',
  '林黛玉', '贾宝玉', '孙悟空', '武松', '郭靖', '黄蓉', '杨过', '小龙女', '张无忌', '令狐冲', '乔峰', '韦小宝',
  '李寻欢', '楚留香', '陆小凤', '西门吹雪', '叶孤城', '傅红雪', '韩立', '张小凡', '陆雪琪', '碧瑶', '范闲', '徐凤年',
  '陈平安', '魏无羡', '蓝忘机', '花城', '沈清秋', '洛冰河', '李白', '杜甫',
];
const badHomophones = new Set([
  'shizhenxiang', 'duziteng', 'fantong', 'zhuyiqun', 'yangwei', 'wude', 'wuneng', 'wuyong', 'qinshou',
  'jiazhengjing', 'xiajianren', 'meiwenhua', 'weishengjin', 'wurenyao', 'hulijing', 'taorenyan',
  'shenjingbing', 'laiyuejing', 'fanjian', 'jicongliang', 'qindesheng', 'liuchan', 'zhujianqiang',
  'haose', 'sharen', 'pangguang', 'jiaopei', 'yinjing', 'xiangqian', 'biyuntao', 'baihu', 'feiwu',
  'siren', 'duanming', 'yaoming', 'jianren', 'liumang', 'wangba', 'hundan', 'shagua', 'siwang',
]);
const zhSample = new Set();
const givenCounter = new Map();
let singleChar = 0;
let totalNames = 0;
for (let i = 1; i <= 70; i += 1) {
  const style = ZH_STYLES[i % ZH_STYLES.length];
  const gender = ['m', 'f', 'any'][i % 3];
  const tp = i % 4 === 0 ? TP_IDS[i % TP_IDS.length] : '';
  const items = NG.generate({ culture: 'zh', category: 'person', style, gender, temperament: tp, count: 8, seed: 5000 + i });
  for (const item of items) {
    totalNames += 1;
    zhSample.add(item.name);
    assert(!famousZh.includes(item.name), `blocked zh name generated: ${item.name}`);
    const pinyinCompact = stripTones(item.parts[0].reading) + stripTones(item.parts[1].reading);
    assert(!badHomophones.has(pinyinCompact), `homophone joke generated: ${item.name} (${pinyinCompact})`);
    const given = item.parts[1].label;
    givenCounter.set(given, (givenCounter.get(given) || 0) + 1);
    if (Array.from(given).length === 1) singleChar += 1;
  }
}
assert(zhSample.size > 450 && zhSample.size > totalNames * 0.7, `zh sample variety (${zhSample.size}/${totalNames})`);
assert(singleChar / totalNames < 0.3, `single-char names stay a minority (${singleChar}/${totalNames})`);
assert(givenCounter.size >= 80, `given names varied across batches (${givenCounter.size} distinct / ${totalNames})`);
const topGiven = Math.max(...givenCounter.values());
assert(topGiven <= 18, `no single given name dominates the sample (${topGiven}/${totalNames})`);


const batch = NG.generate({ culture: 'zh', category: 'person', style: 'modern', gender: 'f', count: 8, seed: 88 });
assert.strictEqual(new Set(batch.map((item) => item.parts[1].label)).size, 8, 'no repeated given name in one batch');

console.log('--- zh: determinism / exclusion ---');
const d1 = NG.generate({ culture: 'zh', category: 'person', style: 'classical', gender: 'f', count: 8, seed: 'ink' });
const d2 = NG.generate({ culture: 'zh', category: 'person', style: 'classical', gender: 'f', count: 8, seed: 'ink' });
assert.deepStrictEqual(names(d1), names(d2), 'deterministic with seed');
const excluded = names(d1).slice(0, 4);
const d3 = NG.generate({ culture: 'zh', category: 'person', style: 'classical', gender: 'f', count: 8, seed: 'ink', exclude: excluded });
assert.strictEqual(d3.length, 8);
assert(names(d3).every((n) => !excluded.includes(n)), 'excluded names not returned');
const d4 = NG.generate({ culture: 'zh', category: 'person', style: 'classical', gender: 'f', count: 8, seed: 'ink', exclude: [...excluded, ...names(d3)] });
assert(names(d4).every((n) => ![...excluded, ...names(d3)].includes(n)), 'continued exclusion across batches');

let hantItem = null;
for (let seed = 1; seed < 30 && !hantItem; seed += 1) {
  const items = NG.generate({ culture: 'zh', category: 'person', style: 'modern', gender: 'any', count: 8, seed });
  hantItem = items.find((item) => item.nameHant !== item.name);
}
assert(hantItem, 'found a zh name whose traditional form differs');
const d5 = NG.generate({ culture: 'zh', category: 'person', style: hantItem.style, gender: 'any', count: 8, seed: 3, exclude: [hantItem.nameHant] });
assert(!names(d5).includes(hantItem.name), 'traditional-form exclusion works');

console.log('--- zh: traditional conversion ---');
assert.strictEqual(NG.toHantName('沈清和'), '沈清和');
assert.strictEqual(NG.toHantName('钟灵'), '鍾靈');
assert.strictEqual(NG.toHantName('范书言'), '范書言');
assert.strictEqual(NG.toHantName('于谦'), '于謙');
assert.strictEqual(NG.toHantName('余音'), '余音');
assert.strictEqual(
  NG.toHant('声调 仄平平（3·1·2），平仄相间，收尾平声，读来舒展。'),
  '聲調 仄平平（3·1·2），平仄相間，收尾平聲，讀來舒展。'
);
assert(NG.toHant('出自姬姓，以国为氏，望出吴兴。').includes('國') && NG.toHant('出自姬姓，以国为氏，望出吴兴。').includes('為'));
const trad = NG.generate({ culture: 'zh', category: 'person', style: 'classical', gender: 'm', count: 8, seed: 9, traditional: true });
for (const item of trad) {
  assert.strictEqual(item.name, item.nameHant, 'traditional name used');
  assert(item.partsHant[0].label + item.partsHant[1].label === item.name);
  assert(!HAN.test(item.noteEn));
}

let liPlace = null;
for (let seed = 1; seed < 80 && !liPlace; seed += 1) {
  liPlace = NG.generate({ culture: 'zh', category: 'place', style: 'modern', count: 8, seed }).find((item) => item.name.endsWith('里'));
}
assert(liPlace, 'found a place ending with 里');
assert(liPlace.nameHant.endsWith('里'), `里 stays 里: ${liPlace.nameHant}`);
assert.strictEqual(liPlace.partsHant[1].label, '里');
let zhongItem = null;
for (let seed = 1; seed < 120 && !zhongItem; seed += 1) {
  zhongItem = NG.generate({ culture: 'zh', category: 'item', style: 'classical', count: 8, seed }).find((item) => item.name.endsWith('钟'));
}
assert(zhongItem, 'found an item ending with 钟');
assert(zhongItem.nameHant.endsWith('鐘'), `器物钟 → 鐘: ${zhongItem.nameHant}`);
assert.strictEqual(zhongItem.partsHant[1].label, '鐘');
const zhongPerson = NG.generate({ culture: 'zh', category: 'person', style: 'modern', gender: 'any', count: 8, seed: 1 });
assert(zhongPerson.length === 8);
assert.strictEqual(NG.toHantName('钟文漪'), '鍾文漪');

console.log('--- zh: places / orgs / items ---');
for (const style of ZH_STYLES) {
  for (const category of ['place', 'org', 'item']) {
    const items = NG.generate({ culture: 'zh', category, style, count: 8, seed: 21 });
    assert.strictEqual(items.length, 8, `zh ${category}/${style} count`);
    assert(uniq(names(items)), `zh ${category}/${style} unique`);
    for (const item of items) {
      assert(item.name.length >= 2 && item.name.length <= 5, `zh ${category} length: ${item.name}`);
      assert(!/(.)\1/.test(item.name), `no repeated boundary chars: ${item.name}`);
      assert(item.reading && item.parts.length === 2, 'composed reading/parts');
      assert(item.parts[0].label + item.parts[1].label === item.name);
      assert.strictEqual(item.kind, category);
      assert(item.nameHant && item.partsHant.length === 2);
      if (category === 'item') {
        assert(['object', 'skill', 'work'].includes(item.subtype), `subtype labeled: ${item.name} ${item.subtype}`);
        if (style === 'modern') assert.strictEqual(item.subtype, 'work', `modern item is work/codename: ${item.name}`);
      } else {
        assert.strictEqual(item.subtype, '');
      }
    }
  }
}

const blockedZhCategory = ['寒山寺', '枫桥镇', '栖霞寺', '望江楼', '听雪楼', '归云庄', '松风剑法', '素心剑', '望舒剑'];
for (let seed = 1; seed <= 40; seed += 1) {
  for (const category of ['place', 'org', 'item']) {
    for (const style of ZH_STYLES) {
      for (const item of NG.generate({ culture: 'zh', category, style, count: 8, seed })) {
        assert(!blockedZhCategory.includes(item.name), `blocked zh ${category}: ${item.name}`);
      }
    }
  }
}

console.log('--- other cultures: person ---');
const western = ['en', 'fr', 'de', 'es', 'pt', 'it'];
for (const culture of ['ja', 'ko', ...western, 'ru']) {
  const styles = NG.listStyles(culture).map((s) => s.id);
  for (const style of styles) {
    for (const gender of ['m', 'f', 'any']) {
      const items = NG.generate({ culture, category: 'person', style, gender, count: 8, seed: 31 });
      assert.strictEqual(items.length, 8, `${culture}/${style}/${gender} count`);
      assert(uniq(names(items)), `${culture}/${style}/${gender} unique`);
      for (const item of items) {
        assert.strictEqual(item.parts.length, 2, `${culture} person has given + surname`);
        
        const enClean = culture === 'ko' || !HAN.test(item.parts.map((p) => p.en).join(' '));
        assert(item.name && item.parts.every((p) => p.label && p.zh && p.en) && enClean, `${culture} part notes: ${item.name}`);
        if (gender === 'm') assert(item.gender === 'm' || item.gender === 'n');
        if (gender === 'f') assert(item.gender === 'f' || item.gender === 'n');
        if (western.includes(culture)) {
          assert(LATIN.test(item.name), `${culture} latin name: ${item.name}`);
          assert(item.name.includes(' '), `${culture} given + surname: ${item.name}`);
          assert.strictEqual(item.reading, '');
        } else if (culture === 'ru') {
          assert(CYRILLIC.test(item.name), `ru cyrillic: ${item.name}`);
          assert(LATIN.test(item.reading), `ru transliteration: ${item.reading}`);
          assert(item.name.endsWith(item.parts[1].label) && item.name.startsWith(item.parts[0].label), 'ru name order given + surname');
          assert.strictEqual(item.name, `${item.parts[0].label} ${item.parts[1].label}`);
          if (item.gender === 'f') assert(/[ая]$/.test(item.parts[1].label), `ru feminine surname: ${item.name}`);
        } else if (culture === 'ja') {
          assert(HAN.test(item.name), `ja kanji name: ${item.name}`);
          assert(item.parts.every((p) => KANA.test(p.reading)), `ja kana reading per part: ${item.name}`);
          assert(item.name.includes(' '), `ja family + given: ${item.name}`);
          assert(item.reading.includes(' · '), `ja reading has kana + romaji: ${item.reading}`);
          assert.strictEqual(item.name, `${item.parts[0].label} ${item.parts[1].label}`);
        } else if (culture === 'ko') {
          assert(HANGUL.test(item.name) && /^[\uac00-\ud7a3]{2,4}$/.test(item.name), `ko hangul name: ${item.name}`);
          assert(LATIN.test(item.reading) && item.reading.includes(' '), `ko romaja: ${item.reading}`);
          assert.strictEqual(item.name, item.parts[0].label + item.parts[1].label);
        }
      }
    }
  }
}

console.log('--- other cultures: blocklist / determinism / exclusion ---');
const foreignFamous = {
  en: ['William Shakespeare', 'Jane Austen', 'Harry Potter', 'Elizabeth Bennet', 'Sherlock Holmes', 'Donald Trump', 'Elon Musk', 'Albert Einstein'],
  fr: ['Victor Hugo', 'Marcel Proust', 'Albert Camus', 'Emmanuel Macron', 'Jeanne d\'Arc', 'Napoleon Bonaparte', 'Claude Monet'],
  de: ['Johann Wolfgang von Goethe', 'Franz Kafka', 'Angela Merkel', 'Albert Einstein', 'Ludwig van Beethoven', 'Michael Schumacher'],
  es: ['Miguel de Cervantes', 'Gabriel Garcia Marquez', 'Pablo Picasso', 'Rafael Nadal', 'Pedro Sanchez', 'Frida Kahlo'],
  pt: ['Luis de Camoes', 'Fernando Pessoa', 'Jose Saramago', 'Paulo Coelho', 'Neymar', 'Anitta', 'Pele'],
  it: ['Dante Alighieri', 'Umberto Eco', 'Galileo Galilei', 'Giorgia Meloni', 'Mario Draghi', 'Sofia Loren'],
  ru: ['Александр Пушкин', 'Лев Толстой', 'Фёдор Достоевский', 'Владимир Путин', 'Юрий Гагарин', 'Виктор Цой'],
  ja: ['村上春樹', '夏目漱石', '太宰治', '宮崎駿', '新海誠', '木村拓哉', '新垣結衣'],
  ko: ['김소월', '윤동주', '한강', '봉준호', '손흥민', '김연아', '아이유'],
};
for (const [culture, list] of Object.entries(foreignFamous)) {
  const style = NG.listStyles(culture)[0].id;
  for (let seed = 1; seed <= 60; seed += 1) {
    for (const item of NG.generate({ culture, category: 'person', style, gender: 'any', count: 8, seed })) {
      assert(!list.includes(item.name), `famous name avoided: ${culture} ${item.name}`);
    }
  }
}
const e1 = NG.generate({ culture: 'en', category: 'person', style: 'classic', gender: 'f', count: 8, seed: 77 });
const e2 = NG.generate({ culture: 'en', category: 'person', style: 'classic', gender: 'f', count: 8, seed: 77 });
assert.deepStrictEqual(names(e1), names(e2));
const e3 = NG.generate({ culture: 'en', category: 'person', style: 'classic', gender: 'f', count: 8, seed: 77, exclude: names(e1).slice(0, 3) });
assert(names(e3).every((n) => !names(e1).slice(0, 3).includes(n)));

console.log('--- other cultures: places / orgs / items ---');
for (const culture of ['ja', 'ko', ...western, 'ru']) {
  const styles = NG.listStyles(culture).map((s) => s.id);
  for (const style of styles) {
    for (const category of ['place', 'org', 'item']) {
      const items = NG.generate({ culture, category, style, count: 8, seed: 41 });
      assert.strictEqual(items.length, 8, `${culture}/${style}/${category} count`);
      assert(uniq(names(items)), `${culture}/${style}/${category} unique`);
      for (const item of items) {
        assert(item.name && item.parts.length >= 1, `${culture}/${category} fields`);
        assert(item.parts.every((p) => p.label && p.zh && p.en && !HAN.test(p.en)), `${culture}/${category} notes: ${item.name}`);
        if (western.includes(culture)) assert(LATIN.test(item.name), `${culture} latin ${category}: ${item.name}`);
        if (culture === 'ru') assert(CYRILLIC.test(item.name), `ru cyrillic ${category}: ${item.name}`);
        if (culture === 'ja') assert(HAN.test(item.name) || KANA.test(item.name), `ja ${category}: ${item.name}`);
        if (culture === 'ko') assert(HANGUL.test(item.name), `ko ${category}: ${item.name}`);
      }
    }
  }
}

for (let seed = 1; seed <= 12; seed += 1) {
  for (const item of NG.generate({ culture: 'en', category: 'item', style: 'classic', count: 8, seed })) {
    assert(item.name.startsWith('The '), `en item article: ${item.name}`);
  }
  for (const item of NG.generate({ culture: 'en', category: 'place', style: 'classic', count: 8, seed })) {
    assert(/^[A-Z][a-z]+$/.test(item.name), `en place single word: ${item.name}`);
  }
  for (const item of NG.generate({ culture: 'en', category: 'org', style: 'classic', count: 8, seed })) {
    assert(item.name.includes(' ') && item.name.split(' ').length === 2, `en org two words: ${item.name}`);
  }
  for (const item of NG.generate({ culture: 'de', category: 'place', style: 'classic', count: 8, seed })) {
    assert(/^[A-ZÄÖÜ][a-zäöüß]+$/.test(item.name), `de place compound: ${item.name}`);
  }
  for (const item of NG.generate({ culture: 'de', category: 'org', style: 'classic', count: 8, seed })) {
    assert(item.name.includes('-'), `de org hyphenated: ${item.name}`);
  }
  for (const item of NG.generate({ culture: 'fr', category: 'item', style: 'classic', count: 8, seed })) {
    assert(/^(La |Le |L')\S/.test(item.name) && / (de |d'|du |des |de l')/.test(item.name), `fr item: ${item.name}`);
  }
  for (const item of NG.generate({ culture: 'es', category: 'place', style: 'classic', count: 8, seed })) {
    assert(/^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+ [A-ZÁÉÍÓÚÑ][a-záéíóúñ]+$/.test(item.name), `es place two words: ${item.name}`);
  }
  for (const item of NG.generate({ culture: 'pt', category: 'item', style: 'classic', count: 8, seed })) {
    assert(/^(A|O) [A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõç]+ (de|do|da|das|dos) /.test(item.name), `pt item: ${item.name}`);
  }
  for (const item of NG.generate({ culture: 'it', category: 'item', style: 'classic', count: 8, seed })) {
    assert(/^(Il |Lo |La |L')\S/.test(item.name), `it item article: ${item.name}`);
  }
}

const jaPlaces = NG.generate({ culture: 'ja', category: 'place', style: 'modern', count: 8, seed: 3 });
assert.strictEqual(jaPlaces.length, 8);
const jaNext = NG.generate({ culture: 'ja', category: 'place', style: 'modern', count: 8, seed: 4, exclude: [jaPlaces[0].name] });
assert(!names(jaNext).includes(jaPlaces[0].name));

const allJaOrg = [];
for (const style of ['modern', 'classic', 'literary']) for (const item of NG.generate({ culture: 'ja', category: 'org', style, count: 8, seed: 9 })) if (!allJaOrg.includes(item.name)) allJaOrg.push(item.name);
const filled = NG.generate({ culture: 'ja', category: 'org', style: 'modern', count: 8, seed: 9, exclude: allJaOrg });
assert(filled.length >= 1, 'fallback fill never returns empty');

console.log('--- custom / invented surnames ---');
const zhSurnameList = NG.listSurnames('zh');
assert(zhSurnameList.includes('王') && zhSurnameList.includes('沈') && zhSurnameList.includes('欧阳'), 'zh surname list');
assert(!NG.listSurnames('zh', 'modern').includes('欧阳'), 'compound surname not offered randomly for modern style');
assert(NG.listSurnames('zh', 'classical').includes('欧阳'));
assert(NG.listSurnames('en').includes('Vance') && NG.listSurnames('ja').includes('佐藤') && NG.listSurnames('ko').includes('황보'));
assert(NG.listSurnames('ru').includes('Волков') && NG.listSurnames('ru').includes('Волкова'));
assert.strictEqual(NG.listSurnames('zh').length, 107, 'zh surname list complete');
for (const culture of NG.CULTURE_ORDER) {
  const list = NG.listSurnames(culture);
  assert(list.length >= 39 && new Set(list).size === list.length, `surname list unique: ${culture}`);
}
assert.deepStrictEqual(NG.validateSurname('zh', '沈'), { ok: true, code: 'ok', value: '沈' });
assert.deepStrictEqual(NG.validateSurname('zh', '云隐'), { ok: true, code: 'ok', value: '云隐' });
assert.strictEqual(NG.validateSurname('zh', '  云  隐 ').value, '云 隐');
assert.strictEqual(NG.validateSurname('zh', '').code, 'empty');
assert.strictEqual(NG.validateSurname('zh', '云隐世家').ok, false, 'zh surname max 3 chars');
assert.strictEqual(NG.validateSurname('zh', '沈1').ok, false);
assert.strictEqual(NG.validateSurname('zh', 'Cloud').ok, false);
assert.strictEqual(NG.validateSurname('ja', '星宮').ok, true);
assert.strictEqual(NG.validateSurname('ja', 'Star').ok, false);
assert.strictEqual(NG.validateSurname('ko', '별').ok, true);
assert.strictEqual(NG.validateSurname('ko', 'Star').ok, false);
assert.strictEqual(NG.validateSurname('ru', 'Северов').ok, true);
assert.strictEqual(NG.validateSurname('ru', 'Volkov').ok, false);
assert.strictEqual(NG.validateSurname('en', "O'Brien").ok, true);
assert.strictEqual(NG.validateSurname('en', 'de la Cruz').ok, true);
assert.strictEqual(NG.validateSurname('en', 'Smith-Jones').ok, true);
assert.strictEqual(NG.validateSurname('en', '123').ok, false);
assert.strictEqual(NG.validateSurname('en', 'A'.repeat(25)).ok, false);
assert.deepStrictEqual(NG.validateSurname('en', '  de   la  Cruz ').value, 'de la Cruz');


const zhShen = NG.generate({ culture: 'zh', category: 'person', style: 'modern', gender: 'f', surname: '沈', count: 8, seed: 7 });
assert.strictEqual(zhShen.length, 8);
assert(zhShen.every((item) => item.name.startsWith('沈') && item.name.length >= 2), 'all names use 沈');
assert.strictEqual(new Set(zhShen.map((item) => item.parts[1].label)).size, 8, 'unique given names');
assert(zhShen.every((item) => item.reading.startsWith('Shěn ') && item.noteZh.startsWith('声调 ')), 'known surname keeps pinyin + prosody');
assert(zhShen.every((item) => item.parts[0].zh.includes('吴兴')), 'known surname keeps origin note');

const zhOuyang = NG.generate({ culture: 'zh', category: 'person', style: 'modern', gender: 'm', surname: '欧阳', count: 8, seed: 9 });
assert.strictEqual(zhOuyang.length, 8);
assert(zhOuyang.every((item) => item.name.startsWith('欧阳') && item.reading.startsWith('Ōuyáng ') && item.parts[0].label === '欧阳'));
assert(zhOuyang.every((item) => item.noteZh.startsWith('声调 ')));

for (const invented of ['云隐', '墨', '凤栖']) {
  const items = NG.generate({ culture: 'zh', category: 'person', style: 'modern', gender: 'any', surname: invented, count: 8, seed: 11 });
  assert.strictEqual(items.length, 8, `invented surname ${invented} count`);
  assert(uniq(names(items)));
  for (const item of items) {
    assert(item.name.startsWith(invented), `invented surname kept: ${item.name}`);
    const chars = Array.from(item.name);
    assert.strictEqual(new Set(chars).size, chars.length, `invented surname + given no repeated chars: ${item.name}`);
    assert.strictEqual(item.reading, item.parts[1].reading, 'invented surname shows given reading');
    assert(item.noteZh.startsWith('名字声调 ') && item.noteEn.startsWith('Given-name tones '));
    assert.strictEqual(item.parts[0].zh, '自定姓氏');
    assert.strictEqual(item.parts[0].en, 'Custom surname');
    assert(item.parts[0].label === invented);
    assert(item.nameHant.startsWith(NG.toHantName(invented)), 'traditional keeps invented surname');
    assert.strictEqual(item.partsHant[0].zh, '自定姓氏', `hant custom note: ${item.partsHant[0].zh}`);
    assert(item.noteZhHant.startsWith('名字聲調 '), `hant given prosody: ${item.noteZhHant}`);
    assert(!HAN.test(item.parts[1].en));
  }
}

const yun = NG.generate({ culture: 'zh', category: 'person', style: 'modern', gender: 'any', surname: '云隐', count: 30, seed: 12 });
assert(yun.every((item) => !Array.from(item.parts[1].label).some((ch) => '云隐'.includes(ch))), 'no character overlap between invented surname and given name');

const pinnedA = NG.generate({ culture: 'zh', category: 'person', style: 'classical', gender: 'm', surname: '顾', count: 8, seed: 31 });
const pinnedB = NG.generate({ culture: 'zh', category: 'person', style: 'classical', gender: 'm', surname: '顾', count: 8, seed: 31, exclude: names(pinnedA).slice(0, 4) });
assert(pinnedB.length === 8 && pinnedB.every((item) => item.name.startsWith('顾')));
assert(pinnedB.every((item) => !names(pinnedA).slice(0, 4).includes(item.name)), 'exclude works with fixed surname');

assert.strictEqual(NG.generate({ culture: 'zh', category: 'person', surname: '123', count: 8, seed: 1 }).length, 0);
assert.strictEqual(NG.generate({ culture: 'zh', category: 'person', surname: '四个汉字', count: 8, seed: 1 }).length, 0);
assert.strictEqual(NG.generate({ culture: 'zh', category: 'place', style: 'modern', surname: '123', count: 8, seed: 1 }).length, 8);


const enVance = NG.generate({ culture: 'en', category: 'person', style: 'classic', gender: 'f', surname: 'vance', count: 8, seed: 3 });
assert(enVance.every((item) => item.name.endsWith(' Vance') && item.parts[1].label === 'Vance'));
assert(enVance.every((item) => item.parts[1].zh.includes('沼泽')), 'known western surname uses library origin note');
const enCustom = NG.generate({ culture: 'en', category: 'person', style: 'modern', gender: 'm', surname: 'ellsworth', count: 8, seed: 3 });
assert(enCustom.every((item) => item.name.endsWith(' Ellsworth') && item.parts[1].zh === '自定姓氏' && item.parts[1].en === 'Custom surname'));
const frCruz = NG.generate({ culture: 'fr', category: 'person', style: 'classic', gender: 'any', surname: 'de la Cruz', count: 8, seed: 3 });
assert(frCruz.every((item) => item.name.endsWith(' de la Cruz') && item.parts[1].label === 'de la Cruz'));
const deCustom = NG.generate({ culture: 'de', category: 'person', style: 'classic', gender: 'any', surname: 'Falkenau', count: 8, seed: 3 });
assert(deCustom.every((item) => item.name.endsWith(' Falkenau')));
const jaCustom = NG.generate({ culture: 'ja', category: 'person', style: 'modern', gender: 'f', surname: '星宮', count: 8, seed: 3 });
assert(jaCustom.every((item) => item.name.startsWith('星宮 ') && item.reading.includes(' · ') && item.parts[0].zh === '自定姓氏' && item.parts[0].en === 'Custom surname'));
const jaKnown = NG.generate({ culture: 'ja', category: 'person', style: 'modern', gender: 'm', surname: '佐藤', count: 8, seed: 3 });
assert(jaKnown.every((item) => item.name.startsWith('佐藤 ') && item.reading.startsWith('さとう ')));
const koCustom = NG.generate({ culture: 'ko', category: 'person', style: 'modern', gender: 'f', surname: '별', count: 8, seed: 3 });
assert(koCustom.every((item) => item.name.startsWith('별') && item.parts[0].label === '별' && !item.reading.includes(' ')));
const koKnown = NG.generate({ culture: 'ko', category: 'person', style: 'modern', gender: 'm', surname: '황보', count: 8, seed: 3 });
assert(koKnown.every((item) => item.name.startsWith('황보') && item.reading.startsWith('Hwangbo ')));
const ruKnownF = NG.generate({ culture: 'ru', category: 'person', style: 'classic', gender: 'f', surname: 'Волков', count: 8, seed: 3 });
assert(ruKnownF.every((item) => item.name.endsWith(' Волкова') && item.reading.endsWith(' Volkova')), 'ru known surname inflects by gender');
const ruKnownM = NG.generate({ culture: 'ru', category: 'person', style: 'classic', gender: 'm', surname: 'Волков', count: 8, seed: 3 });
assert(ruKnownM.every((item) => item.name.endsWith(' Волков') && item.reading.endsWith(' Volkov')));
const ruCustom = NG.generate({ culture: 'ru', category: 'person', style: 'modern', gender: 'm', surname: 'Северов', count: 8, seed: 3 });
assert(ruCustom.every((item) => item.name.endsWith(' Северов') && item.reading === item.parts[0].reading && item.parts[1].zh === '自定姓氏'));
assert.strictEqual(NG.generate({ culture: 'ru', category: 'person', surname: 'Volkov', count: 8, seed: 1 }).length, 0);

for (let seed = 1; seed <= 80; seed += 1) {
  const en = NG.generate({ culture: 'en', category: 'person', style: 'classic', gender: 'm', surname: 'Shakespeare', count: 8, seed });
  assert(en.length === 8 && en.every((item) => item.name.endsWith(' Shakespeare')), 'custom surname batch full in en');
  assert(!en.some((item) => item.name === 'William Shakespeare'), 'William Shakespeare blocked with custom surname');
  const fr = NG.generate({ culture: 'fr', category: 'person', style: 'classic', gender: 'm', surname: 'Hugo', count: 8, seed });
  assert(!fr.some((item) => item.name === 'Victor Hugo'), 'Victor Hugo blocked with custom surname');
  const ja = NG.generate({ culture: 'ja', category: 'person', style: 'modern', gender: 'm', surname: '村上', count: 8, seed });
  assert(fr.length === 8 && ja.length === 8);
  assert(!ja.some((item) => item.name === '村上 春樹'), '村上 春樹 blocked with custom surname (space-insensitive)');
  const ru = NG.generate({ culture: 'ru', category: 'person', style: 'classic', gender: 'm', surname: 'Путин', count: 8, seed });
  assert(!ru.some((item) => item.name === 'Владимир Путин'), 'Владимир Путин blocked with custom surname');
}

assert(NG.generate({ culture: 'en', category: 'person', style: 'classic', gender: 'm', surname: 'Shakespeare', count: 8, seed: 5 }).length === 8);

const blocklist = require('../shared/names/blocklist.js');
for (const famous of ['习近平', '毛泽东', '特朗普', '拜登', '普京', '马斯克', '爱因斯坦', '莎士比亚', '村上春树']) {
  assert(blocklist.names.zh.has(famous), `zh blocklist contains ${famous}`);
}

console.log('--- performance ---');
const startedAt = Date.now();
for (let i = 0; i < 150; i += 1) {
  NG.generate({ culture: 'zh', category: 'person', style: ZH_STYLES[i % ZH_STYLES.length], gender: 'any', count: 8, seed: 9000 + i });
}
const elapsed = Date.now() - startedAt;
assert(elapsed < 2500, `150 zh batches generated in ${elapsed}ms`);

console.log('--- settings / static integration ---');
const s = normalizeSettings({
  namer: { culture: 'ja', style: 'literary', category: 'place', gender: 'f', temperament: 'cool', avoidExisting: false },
});
assert.strictEqual(s.namer.culture, 'ja');
assert.strictEqual(s.namer.style, 'literary');
assert.strictEqual(s.namer.category, 'place');
assert.strictEqual(s.namer.avoidExisting, false);
const defaults = normalizeSettings({});
assert.strictEqual(defaults.namer.category, 'person');
assert.strictEqual(defaults.namer.gender, 'any');
assert.strictEqual(defaults.namer.avoidExisting, true);
assert.strictEqual(defaults.namer.culture, '');
const sanitized = normalizeSettings({ namer: { culture: 123, category: 'weird', gender: 'x', temperament: 'evil', avoidExisting: 'no' } });
assert.strictEqual(sanitized.namer.culture, '');
assert.strictEqual(sanitized.namer.category, 'person');
assert.strictEqual(sanitized.namer.gender, 'any');
assert.strictEqual(sanitized.namer.temperament, '');
assert.strictEqual(sanitized.namer.avoidExisting, true);

const indexHtml = read('src/index.html');
for (const name of ['zh', 'ja', 'ko', 'en', 'fr', 'de', 'es', 'pt', 'ru', 'it', 'blocklist', 'zh-hant']) {
  assert(indexHtml.includes(`../shared/names/${name}.js`), `script loaded: names/${name}.js`);
}
assert(indexHtml.includes('../shared/namegen.js'));
assert(indexHtml.indexOf('../shared/namegen.js') < indexHtml.indexOf('renderer.js'));
const renderer = read('src/renderer.js');
assert(renderer.includes('function openNamerModal()'));
assert(renderer.includes('nameGen.generate('));
assert(renderer.includes("key === 'm'"));
assert(renderer.includes("case 'namer':"));
assert(renderer.includes('namer.mode') === false);
assert(renderer.includes('avoidExisting'));
assert(renderer.includes('function namerView('));
assert(renderer.includes('自动取名…'));
const mainJs = read('main.js');
assert(mainJs.includes("label: tr('自动取名…')") && mainJs.includes("command('namer')"));
const css = read('src/styles.css');
assert(css.includes('.modal.namer') && css.includes('.namer-results') && css.includes('.namer-card'));
assert(fs.existsSync(path.join(ROOT, 'shared', 'names', 'zh-hant.js')));
assert(fs.existsSync(path.join(ROOT, 'scripts', 'build-name-hant.js')));
const en = readJson('locales/en.json');
const de = readJson('locales/de.json');
const zhTW = readJson('locales/zh-TW.json');
assert.strictEqual(en['取名器'], 'Name Generator');
assert.strictEqual(en['人物'], 'Character');
assert.strictEqual(en['组织'], 'Organization');
assert.strictEqual(en['换一批'], 'New batch');
assert.strictEqual(en['本批 {0} 个候选'], '{0} candidates in this batch');
assert.strictEqual(de['取名器'], 'Namensgenerator');
assert.strictEqual(zhTW['取名器'], '取名器');
assert.strictEqual(zhTW['自动取名'], '自動取名');
assert.strictEqual(en['武侠'], 'Wuxia');
assert.strictEqual(en['现代'], 'Modern');
assert(renderer.includes('namer-surname-input') && renderer.includes('nameGen.listSurnames(') && renderer.includes('nameGen.validateSurname('));
assert(renderer.includes('姓氏需为 1–3 个汉字'));

assert(!renderer.includes('已避开名人'));
assert(!renderer.includes('不堆砌生僻字'));
assert(!renderer.includes('谐音梗同名'));
assert(!renderer.includes('候选只作灵感参考'));
assert(!renderer.includes('指定姓氏或输入自创姓氏；留空则从姓氏库随机'));
assert(!renderer.includes('复制名字'));
assert(!renderer.includes('存入资料库词条'));
assert(!renderer.includes('角色或地点所属的语言文化背景'));
assert(!renderer.includes('题材与气质风格'));
assert(!renderer.includes('中文人物名的气质倾向'));
assert(!read('shared/namegen.js').includes('避名') && !read('shared/namegen.js').includes('blocked names'));

assert(renderer.includes("function applyNamerShowHelp("));
assert(renderer.includes("class: 'namer-help-line'"));
assert(renderer.includes('离线生成人物、地名、组织与器物名称；人物可按文化、风格、性别、气质与姓氏筛选，候选可插入、复制或存入资料库。'));
assert(renderer.includes('bridge.onNamerShowHelp?.('));
assert(mainJs.includes("tr('显示取名器说明')") && mainJs.includes("type: 'checkbox'") && mainJs.includes('setNamerShowHelp('));
assert(read('preload.js').includes('onNamerShowHelp'));
assert(!css.includes('.namer-foot-hint'));
assert(css.includes('.namer-help-line'));
assert.strictEqual(normalizeSettings({}).namer.showHelp, false);
assert.strictEqual(normalizeSettings({ namer: { showHelp: true } }).namer.showHelp, true);
assert.strictEqual(normalizeSettings({ namer: { showHelp: 'yes' } }).namer.showHelp, false);
assert.strictEqual(defaults.namer.showHelp, false);
const cssSurname = read('src/styles.css');
assert(cssSurname.includes('.namer-surname-row') && cssSurname.includes('.namer-inline-error') && cssSurname.includes('.namer-mini-btn'));
assert.strictEqual(en['姓氏'], 'Surname');
assert.strictEqual(en['随机'], 'Random');
assert.strictEqual(en['姓氏需为 1–3 个汉字'], 'Surname must be 1–3 Chinese characters');
assert.strictEqual(zhTW['姓氏'], '姓氏');
assert.strictEqual(zhTW['随机'], '隨機');

const sourceKeys = new Set(readJson('locales/source-strings.json').entries.map((e) => e.key));
for (const removed of [
  '全部在本地离线生成，已避开名人、政要与谐音梗同名；候选只作灵感参考。',
  '全部在本地离线生成，候选只作灵感参考。',
  '本地字库 · 自然、有来历、不堆砌生僻字；离线生成，不联网',
  '指定姓氏或输入自创姓氏；留空则从姓氏库随机',
  '角色或地点所属的语言文化背景',
]) {
  assert(!sourceKeys.has(removed), `removed UI copy absent from source keys: ${removed}`);
}
assert.strictEqual(en['显示取名器说明'], 'Show Name Generator help');
assert.strictEqual(zhTW['显示取名器说明'], '顯示取名器說明');
assert(en['离线生成人物、地名、组织与器物名称；人物可按文化、风格、性别、气质与姓氏筛选，候选可插入、复制或存入资料库。'].includes('Generate character'));
for (const code of ['zh-TW', 'ja', 'ko', 'fr', 'de', 'es', 'pt', 'ru', 'it']) {
  const dict = readJson(`locales/${code}.json`);
  assert(dict['姓氏'] && dict['姓氏'] && dict['姓氏需为 1–3 个汉字'], `surname strings translated: ${code}`);
  assert(dict['显示取名器说明'], `help toggle translated: ${code}`);
  assert(dict['离线生成人物、地名、组织与器物名称；人物可按文化、风格、性别、气质与姓氏筛选，候选可插入、复制或存入资料库。'], `optional help line translated: ${code}`);
}

console.log('ALL NAMEGEN TESTS PASSED');
