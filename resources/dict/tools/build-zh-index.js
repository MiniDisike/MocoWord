'use strict';



const fs = require('fs');
const path = require('path');

const DICT_DIR = path.join(__dirname, '..');
const CJK_WORD = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/;
const NAME_POS = /^(nr|ns|nz|nt)/;




const CNDICT_BLOCK_HEADS = new Set([
  '阿拉法特', '华罗庚', '铈', '汉白玉', '镍', '薄荷', '板蓝根', '痛经宁', '麻黄',
  '五香', '春卷', '猪手', '短笛', '木马', '塔夫绸', '周朝', '立春', '考古',
  '冲积扇', '格林威治', '滇西', '中西亚', '中欧', '威尼斯', '西藏', '银川',
  '史记', '夜大学', '代数方程', '冬防', '弥勒', '矫治', '俯卧撑', '花冠',
  '换季', '双氧水', '有机磷', '磷酸钙', '头马', '白头翁', '带鱼',
  '鞭毛虫', '牙关', '副神经', '料石', '尖石', '望板', '树胶', '贵宾房', '过厅',
  '办公室', '宅门', '院墙', '车行道', '正桥', '湖田', '堤坝', '丁坝', '书库',
  '动物园', '纪念塔', '转台', '割草机', '火具', '砍刀', '地球仪', '熔炉', '快车',
  '汽车', '卡车', '商船', '运输机', '货舱', '长枪', '重炮', '炸弹', '宫灯',
  '标准箱', '粮袋', '篮球', '鼓', '蘸水钢笔', '油纸', '储蓄卡', '定单', '工作证',
  '招牌', '国旗', '背带', '躺椅', '自鸣钟', '跷跷板', '府绸', '单衣',
  '制服', '时装', '棉毛衫', '马裤', '礼帽', '主粮', '光面', '卤菜',
  '植物油', '果子酒', '驱虫剂', '名药', '松果体素', '消毒剂', '学期',
]);



const CNDICT_SKIP_MEMBERS = new Set([
  '讨厌|困难', 
  '喜欢|高兴', 
  '绝望|彻底', 
  '仰望|希望', 
  '精神|实质', 
  '多|远', 
  '大为|远',
  '极为|远',
  '颇为|远',
  '吃掉|吃', 
  '吃请|吃',
  '万丈|高',
  '齐天|高',
  '纤维|小',
  '香蕉苹果|苹果', 
  '部手机|手机', 
  '该校|学校', 
  '全校|学校',
]);

function readLines(file) {
  return fs.readFileSync(path.join(DICT_DIR, file), 'utf8').split(/\r?\n/);
}

function loadJieba() {
  const freq = new Map();
  const pos = new Map();
  for (const line of readLines('jieba-dict.txt')) {
    const parts = line.trim().split(' ');
    if (parts.length < 2) continue;
    const word = parts[0];
    const f = Number(parts[1]);
    if (!Number.isFinite(f) || f <= 0) continue;
    if (!freq.has(word) || freq.get(word) < f) {
      freq.set(word, f);
      pos.set(word, parts[2] || '');
    }
  }
  return { freq, pos };
}

function cleanGroupTokens(rawWords) {
  const out = [];
  const seen = new Set();
  for (const token of rawWords) {
    if (!CJK_WORD.test(token)) continue;
    const len = [...token].length;
    if (len > 8) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

function lastCharConcentration(words) {
  const counts = new Map();
  let top = 0;
  for (const word of words) {
    const c = word[word.length - 1];
    const next = (counts.get(c) || 0) + 1;
    counts.set(c, next);
    if (next > top) top = next;
  }
  return words.length ? top / words.length : 0;
}

function nameRatio(words, posMap) {
  if (!words.length) return 0;
  let n = 0;
  for (const word of words) if (NAME_POS.test(posMap.get(word) || '')) n += 1;
  return n / words.length;
}

function nounRatio(words, posMap) {
  if (!words.length) return 0;
  let n = 0;
  for (const word of words) if (/^n/.test(posMap.get(word) || '')) n += 1;
  return n / words.length;
}

function buildCndict(jieba) {
  const { freq, pos } = jieba;
  const groups = [];
  const dropped = { single: 0, enum: 0, names: 0, block: 0, freq: 0, empty: 0 };
  let rawLines = 0;
  for (const rawLine of readLines('cndict.txt')) {
    const line = rawLine.trim();
    if (!line) continue;
    rawLines += 1;
    const raw = [...new Set(line.split(/\s+/).filter(Boolean))];
    if (raw.length < 2) {
      dropped.single += 1;
      continue;
    }
    const head = raw[0];
    let tokens = cleanGroupTokens(raw);
    if (CNDICT_BLOCK_HEADS.has(head)) {
      dropped.block += 1;
      continue;
    }
    
    const cleanedForCheck = tokens.filter((w) => [...w].length >= 2);
    if (raw.length > 90 || cleanedForCheck.length < 2) {
      dropped.enum += 1;
      continue;
    }
    
    
    if (
      raw.length >= 16 &&
      lastCharConcentration(cleanedForCheck) >= 0.3 &&
      nounRatio(cleanedForCheck, pos) >= 0.5
    ) {
      dropped.enum += 1;
      continue;
    }
    if (raw.length >= 10 && nameRatio(cleanedForCheck, pos) >= 0.35) {
      dropped.names += 1;
      continue;
    }
    
    tokens = tokens.filter((w) => !CNDICT_SKIP_MEMBERS.has(`${w}|${head}`));
    
    const before = tokens.length;
    tokens = tokens.filter((w) => freq.has(w));
    dropped.freq += before - tokens.length;
    if (tokens.length < 2 || tokens.filter((w) => [...w].length >= 2).length < 2) {
      dropped.empty += 1;
      continue;
    }
    groups.push(tokens);
  }
  return { groups, dropped, rawLines };
}

function main() {
  const jieba = loadJieba();
  const cndict = buildCndict(jieba);
  let extra = {};
  try {
    extra = JSON.parse(fs.readFileSync(path.join(DICT_DIR, 'zh-extra.json'), 'utf8')) || {};
  } catch (_) {
    extra = {};
  }

  const usedWords = new Set();
  for (const group of cndict.groups) for (const w of group) usedWords.add(w);
  for (const [key, value] of Object.entries(extra)) {
    usedWords.add(key);
    const senses = Array.isArray(value?.senses) ? value.senses : [value];
    for (const sense of senses) {
      for (const field of ['synonyms', 'near']) {
        for (const item of sense?.[field] || []) {
          const word = typeof item === 'string' ? item : item?.text;
          if (word) usedWords.add(word);
        }
      }
    }
    for (const idiom of Array.isArray(value?.idioms) ? value.idioms : []) {
      if (typeof idiom === 'string') usedWords.add(idiom);
    }
  }
  
  try {
    const supplement = JSON.parse(fs.readFileSync(path.join(DICT_DIR, 'zh-close-supplement.json'), 'utf8')) || {};
    for (const [word, list] of Object.entries(supplement)) {
      usedWords.add(word);
      for (const item of Array.isArray(list) ? list : []) {
        const text = typeof item === 'string' ? item : item?.text;
        if (text) usedWords.add(text);
      }
    }
  } catch (_) {
    
  }
  const freqObj = {};
  for (const word of [...usedWords].sort()) {
    const f = jieba.freq.get(word) || 0;
    if (f > 0) freqObj[word] = f;
  }

  const index = {
    version: 3,
    generatedBy: 'resources/dict/tools/build-zh-index.js',
    cndict: cndict.groups,
  };
  fs.writeFileSync(path.join(DICT_DIR, 'zh-syn-index.json'), JSON.stringify(index), 'utf8');
  fs.writeFileSync(path.join(DICT_DIR, 'zh-freq.json'), JSON.stringify(freqObj), 'utf8');

  const sizes = cndict.groups.map((g) => g.length).sort((a, b) => a - b);
  const q = (p) => sizes[Math.floor((sizes.length - 1) * p)] || 0;
  console.log('jieba entries:', jieba.freq.size);
  console.log(
    'cndict raw:', cndict.rawLines,
    'kept:', JSON.stringify({
      groups: cndict.groups.length,
      words: new Set(cndict.groups.flat()).size,
      median: q(0.5),
      p90: q(0.9),
      p99: q(0.99),
      max: sizes[sizes.length - 1] || 0,
    }),
    'dropped:', cndict.dropped
  );
  console.log('freq entries:', Object.keys(freqObj).length);
  console.log(
    'outputs:',
    fs.statSync(path.join(DICT_DIR, 'zh-syn-index.json')).size,
    fs.statSync(path.join(DICT_DIR, 'zh-freq.json')).size
  );
}

main();
