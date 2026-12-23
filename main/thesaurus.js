'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const DICT_DIR = path.join(__dirname, '..', 'resources', 'dict');
const WORDNET_DIR = (() => {
  try {
    return require('wordnet-db').path;
  } catch (_) {
    return '';
  }
})();

const POS_LABEL = {
  n: '名词',
  v: '动词',
  a: '形容词',
  s: '形容词',
  r: '副词',
};
const POS_FILE = { n: 'noun', v: 'verb', a: 'adj', r: 'adv' };

let zhLoaded = null;
let idiomsLoaded = null;
let englishLoaded = null;
const synsetCache = new Map();
const lookupCache = new Map();

const HAN_WORD = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/;
const MAX_SYNONYMS = 36;
const MAX_IDIOMS = 12;
const MAX_NEAR_FALLBACK = 18;
const MAX_REVERSE_ITEMS = 4;

const LEXICON_NAME = '墨Co近义词词典';
const LEXICON_AUTHOR = 'cocovs';
const SOURCE_CURATED = `${LEXICON_NAME} · 精选`;
const SOURCE_REVERSE = `${LEXICON_NAME} · 精选 · 反向`;
const SOURCE_DERIVED = `${LEXICON_NAME} · 词网互查`;
const SOURCE_SUPPLEMENT = `${LEXICON_NAME} · 精选补全`;
const DERIVED_GLOSS = '词网互查：由其他词条的同组关系汇集';
const SUPPLEMENT_GLOSS = '精选补全：贴切近义由精选层补全，相近词由词网互查汇集';
const MAX_DERIVED_CLOSE = 10;
const MAX_DERIVED_NEAR = 12;
const MAX_SUPPLEMENT_CLOSE = 10;
const SOURCE_RAW = '同义词词林 · 语境参考';
const RAW_NEAR_NOTE = '词林仅作语境参考，语义、搭配或语体未必等同，请结合上下文斟酌。';



const GENERIC_WORDS = new Set([
  '东西', '事情', '人物', '情况', '样子', '地方', '时候', '问题', '方面', '部分', '整体',
  '一下', '一些', '一点', '有点', '有些', '可以', '能够', '因为', '所以', '但是', '可是',
  '于是', '然后', '接着', '起来', '下来', '出来', '进去', '上去', '过来', '过去', '这样',
  '那样', '这些', '那些', '各种', '许多', '很多', '非常', '十分', '完全', '全部', '一切',
  '所有', '什么', '怎么', '怎样', '如何', '哪里', '这里', '那里', '自己', '别人', '大家',
  '人们', '程度', '状态', '过程', '结果', '原因', '方式', '方向', '一般', '普通', '平常',
  '正常', '特别', '主要', '基本', '一定', '可能', '应该', '需要', '没有', '不是', '就是',
  '只是', '不过', '而且', '或者', '以及', '关于', '对于', '由于', '为了', '通过', '根据',
  '按照', '随着', '什么', '哪样', '咋样', '啥样', '怎样', '玩意儿', '家伙', '等等', '之类',
]);

const IDIOM_STOP_SURFACES = new Set([
  ...GENERIC_WORDS,
  '知道', '觉得', '认为', '表示', '形容', '比喻', '指人', '指事', '指物', '用来', '用于',
  '意思', '意义', '含有', '包含', '其中', '之一', '有时', '有时也', '现在', '原来', '后来',
]);




const SHIELDED_SUGGESTIONS = new Set([
  '日逼', '日批', '肏', '肏逼', '操逼', '操你妈', '鸡巴', '鸡吧',
  '傻逼', '傻屄', '煞笔',
]);



const RAW_EXCLUDE_BY_QUERY = {
  希望: ['仰望', '愿意', '只求', '意在', '意思', '可望'],
  讨厌: ['头痛', '困人', '贫气', '该死', '碍手碍脚', '恼人', '烦人', '作呕', '倒胃口', '看不惯', '看不顺眼', '疾首蹙额', '掩鼻而过'],
  秘密: ['潜在', '详密', '心腹', '贼溜溜', '神秘兮兮', '阴私', '暗昧', '秘事', '暧昧', '私房'],
  真相: ['精神', '实质', '本质', '实际', '实为'],
  安静: ['漠漠', '静静的', '心静', '幽僻'],
  温柔: ['优柔', '中和', '和平', '中庸', '顺和', '平缓', '和缓'],
  坚定: ['死活', '雷打不动', '铁板钉钉', '木人石心', '精卫填海', '海枯石烂', '破釜沉舟', '岿然不动', '有志竟成', '生死不渝'],
  突然: ['赫然', '恍然', '豁然', '幡然', '黑马', '爆冷', '闪电式', '抽冷子', '猛不防', '出人意外', '出敌不意'],
  改变: ['切变', '转移'],
  美丽: ['泛美', '美美', '受看', '入眼', '顺眼'],
  快速: ['很快', '快快', '短平快', '长足', '灵通', '劈手', '霎时', '飞跃', '高效', '便捷'],
  缓慢: ['减缓', '暂缓', '放缓', '慢性', '慢慢腾腾', '慢慢悠悠', '慢慢吞吞', '磨蹭'],
  冰冷: ['淡淡', '淡漠', '淡然', '冷艳', '见外', '冷眉冷眼', '阴阳怪气', '漠不关心', '漠然视之', '冷言冷语', '生冷'],
  孤独: ['孤儿寡母', '光杆儿', '单人独马', '一身', '孤苦伶丁', '孤僻', '形影相对', '孤家寡人'],
  困难: ['倥偬', '孤苦', '患难', '急难', '费难', '作难'],
  喜欢: ['喜性', '希罕', '爱不释手'],
  兴奋: ['冲动', '拔苗助长', '气盛'],
  幸福: ['洪福齐天', '福如东海'],
  难过: ['无碍'],
  紧张: ['紧缺'],
  憎恨: ['会厌'],
  嫉妒: ['会厌', '夙嫌'],
  后悔: ['背悔'],
  温暖: ['采暖'],
  困惑: ['一叶障目', '难以名状'],
  迷茫: ['隐隐', '隐约'],
  坚决: ['死活'],
  勇敢: ['英雄'],
  胆怯: ['心虚', '窝囊'],
  冷漠: ['生冷'],
  真诚: ['虔诚'],
  聪明: ['明白', '智慧', '小聪明'],
  愚蠢: ['痴呆', '蠢物'],
  谨慎: ['勤谨', '奉命唯谨'],
  疑惑: ['一叶障目', '难以名状'],
  思念: ['纪念'],
  怀念: ['纪念'],
  眷恋: ['贪恋'],
  尴尬: ['好看'],
  岁月: ['时刻', '工夫'],
  漫长: ['修长', '长条', '长达'],
  黄昏: ['垂暮', '迟暮', '擦黑儿'],
  傍晚: ['垂暮', '迟暮', '擦黑儿'],
  凌晨: ['晨夕'],
  黎明: ['晨夕'],
  夕阳: ['晚年', '老年', '余年', '暮年', '岁暮', '残生'],
  天空: ['皇上'],
  阳光: ['太阳'],
  寂静: ['冷静'],
  宁静: ['冷静'],
  荒凉: ['地广人稀'],
  繁华: ['急管繁弦'],
  崎岖: ['涨跌', '此起彼伏', '此伏彼起', '起伏跌宕', '跌宕起伏'],
  端详: ['审美', '详情', '端庄', '安详', '稳重', '稳健'],
  观察: ['观赛'],
  冷笑: ['带笑', '哗笑', '破涕为笑', '狞笑', '惨笑'],
  嘲笑: ['寒碜', '寒伧'],
  低语: ['喳喳', '咕唧', '哼唧'],
  讲述: ['平铺直叙'],
  漫步: ['穿行', '信马由缰'],
  徘徊: ['盘旋', '回游'],
  踉跄: ['一溜歪斜'],
  离开: ['距离', '偏离'],
  靠近: ['将近', '近乎'],
  拥抱: ['抱抱'],
  遗忘: ['忘本', '数典忘祖', '置于脑后'],
  明白: ['当面', '当众', '当着'],
  理解: ['明亮'],
  相信: ['亲信', '宠信'],
  吃: ['吃掉', '吃请'],
  恨: ['恨死'],
  跳: ['踊跃', '跃进'],
  小: ['纤维'],
  高: ['万丈', '齐天'],
  远: ['极为', '大为', '颇为'],
  天赋: ['天然'],
  电脑: ['处理器', '微处理器'],
  校园: ['船坞', '蜡像馆'],
  公司: ['商店', '铺子', '店铺', '铺户', '店家', '商行', '商号', '洋行', '代销店', '店堂', '供销社', '小卖部'],
  尊重: ['正经', '正直', '正当', '正面', '庄重', '端正', '纯正', '方正', '端庄', '自重', '自爱', '目不斜视', '不俗'],
  抉择: ['摘取', '挑三拣四'],
};

function cleanWord(value) {
  return String(value || '')
    .trim()
    .replace(/^[“”"'‘’「」『』《》【】（）()\[\]{}<>〈〉]+/, '')
    .replace(/[“”"'‘’「」『』《》【】（）()\[\]{}<>〈〉，。！？、；：,.;:!?]+$/, '')
    .trim()
    .slice(0, 80);
}

function isCjk(value) {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(value);
}

function charLength(value) {
  return Array.from(String(value || '')).length;
}

function sharedCharCount(a, b) {
  const set = new Set(Array.from(a));
  let count = 0;
  for (const ch of new Set(Array.from(b))) {
    if (set.has(ch)) count += 1;
  }
  return count;
}

function roundScore(value) {
  return Math.max(0, Math.round(value));
}

function normalizeCuratedItem(raw, query) {
  const text = (typeof raw === 'string' ? raw : String(raw?.text || '')).trim();
  if (!text || text === query || !HAN_WORD.test(text)) return null;
  const len = charLength(text);
  if (len > 12) return null;
  const tags =
    raw && typeof raw === 'object' && Array.isArray(raw.tags)
      ? [...new Set(raw.tags.map((tag) => String(tag || '').trim()).filter(Boolean))]
      : [];
  const note = raw && typeof raw === 'object' ? String(raw.note || '').trim() : '';
  return { text, tags, note };
}


function normalizeCuratedEntry(query, raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : { synonyms: raw };
  const rawSenses =
    Array.isArray(src.senses) && src.senses.length
      ? src.senses
      : [{ gloss: src.gloss || '', synonyms: src.synonyms, near: src.near }];
  const senses = [];
  const seen = new Set([query]);
  for (const rawSense of rawSenses) {
    const sense = {
      gloss: String(rawSense?.gloss || '').trim(),
      synonyms: [],
      near: [],
    };
    for (const [key, tier] of [
      ['synonyms', 'close'],
      ['near', 'near'],
    ]) {
      const list = Array.isArray(rawSense?.[key]) ? rawSense[key] : [];
      for (const rawItem of list) {
        const item = normalizeCuratedItem(rawItem, query);
        if (!item || seen.has(item.text)) continue;
        seen.add(item.text);
        sense[key].push({ ...item, tier });
      }
    }
    if (sense.synonyms.length || sense.near.length) senses.push(sense);
  }
  let idioms;
  if (src.idioms === null) idioms = null;
  else if (Array.isArray(src.idioms)) {
    idioms = src.idioms
      .map((word) => String(word || '').trim())
      .filter((word) => word && word !== query && HAN_WORD.test(word));
  } else {
    idioms = null;
  }
  return {
    pos: String(src.pos || '').trim(),
    gloss: String(src.gloss || '').trim(),
    senses,
    idioms,
  };
}

function infoFromEntries(extra) {
  let curatedEntries = 0;
  let derivedEntries = 0;
  let curatedClose = 0;
  let curatedNear = 0;
  let curatedIdioms = 0;
  let derivedClose = 0;
  let derivedNear = 0;
  let supplementedEntries = 0;
  let supplementedClose = 0;
  for (const entry of Object.values(extra)) {
    let close = 0;
    let near = 0;
    for (const sense of entry.senses || []) {
      close += (sense.synonyms || []).length;
      near += (sense.near || []).length;
    }
    if (entry.derived) {
      derivedEntries += 1;
      derivedNear += near;
      if (entry.supplemented) {
        supplementedEntries += 1;
        supplementedClose += close;
      } else {
        derivedClose += close;
      }
    } else {
      curatedEntries += 1;
      curatedClose += close;
      curatedNear += near;
      if (Array.isArray(entry.idioms)) curatedIdioms += entry.idioms.length;
    }
  }
  return {
    curatedEntries,
    derivedEntries,
    totalWords: curatedEntries + derivedEntries,
    curatedClose,
    curatedNear,
    curatedIdioms,
    derivedClose,
    derivedNear,
    supplementedEntries,
    supplementedClose,
  };
}

function indexReverse(extra) {
  const reverseCurated = new Map();
  for (const [head, entry] of Object.entries(extra)) {
    if (entry.derived || entry.shield || SHIELDED_SUGGESTIONS.has(head)) continue;
    for (const sense of entry.senses || []) {
      (sense.synonyms || []).forEach((item, idx) => {
        if (!item || item.text === head || SHIELDED_SUGGESTIONS.has(item.text)) return;
        let list = reverseCurated.get(item.text);
        if (!list) {
          list = [];
          reverseCurated.set(item.text, list);
        }
        list.push({ head, idx });
      });
    }
  }
  return reverseCurated;
}

function readCompiledBook() {
  const buildDir = path.join(__dirname, '..', 'moke-lexicon', 'build');
  const sqlitePath = path.join(buildDir, 'zh.sqlite');
  if (fs.existsSync(sqlitePath)) {
    try {
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(sqlitePath, { readOnly: true });
      const entries = db.prepare(
        'SELECT id, head, pos, rank, gloss, shield, idiom_policy FROM entry WHERE lang = ? ORDER BY id'
      ).all('zh');
      const senses = db.prepare('SELECT id, entry_id, ord, gloss FROM sense ORDER BY entry_id, ord').all();
      const relations = db.prepare(
        'SELECT id, sense_id, kind, ord, text, note FROM relation ORDER BY sense_id, kind, ord'
      ).all();
      const tags = db.prepare('SELECT relation_id, tag FROM relation_tag').all();
      const idioms = db.prepare('SELECT entry_id, ord, text FROM idiom ORDER BY entry_id, ord').all();
      db.close();
      const tagsByRelation = new Map();
      for (const row of tags) {
        let list = tagsByRelation.get(row.relation_id);
        if (!list) {
          list = [];
          tagsByRelation.set(row.relation_id, list);
        }
        list.push(row.tag);
      }
      const relationsBySense = new Map();
      for (const row of relations) {
        let list = relationsBySense.get(row.sense_id);
        if (!list) {
          list = [];
          relationsBySense.set(row.sense_id, list);
        }
        list.push(row);
      }
      const sensesByEntry = new Map();
      for (const row of senses) {
        let list = sensesByEntry.get(row.entry_id);
        if (!list) {
          list = [];
          sensesByEntry.set(row.entry_id, list);
        }
        list.push(row);
      }
      const idiomsByEntry = new Map();
      for (const row of idioms) {
        let list = idiomsByEntry.get(row.entry_id);
        if (!list) {
          list = [];
          idiomsByEntry.set(row.entry_id, list);
        }
        list.push(row.text);
      }
      const extra = {};
      for (const row of entries) {
        if (row.shield) SHIELDED_SUGGESTIONS.add(row.head);
        const senseRows = sensesByEntry.get(row.id) || [];
        const builtSenses = senseRows.map((sense) => {
          const synonyms = [];
          const near = [];
          for (const rel of relationsBySense.get(sense.id) || []) {
            const item = {
              text: rel.text,
              tags: tagsByRelation.get(rel.id) || [],
              note: rel.note || '',
              tier: rel.kind,
            };
            if (rel.kind === 'near') near.push(item);
            else synonyms.push(item);
          }
          return { gloss: sense.gloss || '', synonyms, near };
        });
        const entry = {
          pos: row.pos || '',
          gloss: row.gloss || '',
          senses: builtSenses,
          idioms: row.idiom_policy === 'closed' ? null : (idiomsByEntry.get(row.id) || []),
          shield: row.shield === 1,
        };
        if (row.rank === 'recorded') entry.derived = true;
        if (row.rank === 'supplemented') {
          entry.derived = true;
          entry.supplemented = true;
        }
        extra[row.head] = entry;
      }
      return extra;
    } catch (error) {
      console.error('墨Co词库数据库读取失败，改读缓存', error);
    }
  }
  const cachePath = path.join(buildDir, 'zh.cache.json');
  if (!fs.existsSync(cachePath)) return null;
  return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
}

async function loadZh() {
  if (zhLoaded) return zhLoaded;
  const indexRaw = await fsp.readFile(path.join(DICT_DIR, 'zh-syn-index.json'), 'utf8');
  const index = JSON.parse(indexRaw);
  let freq = {};
  try {
    freq = JSON.parse(await fsp.readFile(path.join(DICT_DIR, 'zh-freq.json'), 'utf8')) || {};
  } catch (_) {
    freq = {};
  }
  const groups = [];
  const wordToGroups = new Map();
  
  for (const words of index.cndict || []) {
    if (!Array.isArray(words) || words.length < 2) continue;
    const groupIndex = groups.length;
    groups.push(words);
    for (const word of words) {
      let refs = wordToGroups.get(word);
      if (!refs) {
        refs = [];
        wordToGroups.set(word, refs);
      }
      refs.push(groupIndex);
    }
  }
  if (process.env.MOKE_LEXICON_SOURCE !== 'legacy') {
    const compiled = readCompiledBook();
    if (compiled && Object.keys(compiled).length) {
      zhLoaded = {
        groups,
        wordToGroups,
        freq,
        extra: compiled,
        reverseCurated: indexReverse(compiled),
        info: infoFromEntries(compiled),
      };
      return zhLoaded;
    }
  }
  let rawExtra = {};
  try {
    const data = JSON.parse(await fsp.readFile(path.join(DICT_DIR, 'zh-extra.json'), 'utf8'));
    rawExtra = data && typeof data === 'object' ? data : {};
  } catch (_) {
    rawExtra = {};
  }
  const extra = {};
  for (const [head, value] of Object.entries(rawExtra)) {
    const word = cleanWord(head);
    if (!word || !HAN_WORD.test(word)) continue;
    extra[word] = normalizeCuratedEntry(word, value);
  }
  
  
  const reverseCurated = new Map();
  let curatedClose = 0;
  let curatedNear = 0;
  let curatedIdioms = 0;
  for (const [head, entry] of Object.entries(extra)) {
    for (const sense of entry.senses) {
      curatedClose += sense.synonyms.length;
      curatedNear += sense.near.length;
      sense.synonyms.forEach((item, idx) => {
        if (item.text === head) return;
        
        if (SHIELDED_SUGGESTIONS.has(head) || SHIELDED_SUGGESTIONS.has(item.text)) return;
        let list = reverseCurated.get(item.text);
        if (!list) {
          list = [];
          reverseCurated.set(item.text, list);
        }
        list.push({ head, idx });
      });
    }
    if (Array.isArray(entry.idioms)) curatedIdioms += entry.idioms.length;
  }
  const curatedEntries = Object.keys(extra).length;

  
  
  
  
  
  const derived = new Map();
  const ensureDerived = (word) => {
    let rec = derived.get(word);
    if (!rec) {
      rec = { close: [], closeSet: new Set(), nearMap: new Map() };
      derived.set(word, rec);
    }
    return rec;
  };
  const addDerivedClose = (rec, peer) => {
    if (!peer || rec.closeSet.has(peer) || rec.close.length >= MAX_DERIVED_CLOSE) return;
    rec.closeSet.add(peer);
    rec.close.push(peer);
    rec.nearMap.delete(peer);
  };
  const addDerivedNear = (rec, peer, owner, note) => {
    if (!peer || rec.closeSet.has(peer) || rec.nearMap.has(peer) || rec.nearMap.size >= MAX_DERIVED_NEAR + MAX_DERIVED_CLOSE) return;
    const written = String(note || '').trim();
    rec.nearMap.set(
      peer,
      written || `词网互查：与「${owner}」词条同组汇集，语义、对象或语体未必等同，请结合语境斟酌。`
    );
  };
  const curatedList = Object.entries(extra);
  for (const [head, entry] of curatedList) {
    for (const sense of entry.senses) {
      const closeWords = sense.synonyms.map((item) => item.text);
      const nearWords = sense.near.map((item) => item.text);
      for (const word of closeWords) {
        if (extra[word]) continue;
        const rec = ensureDerived(word);
        for (const peer of [head, ...closeWords]) {
          if (peer !== word && !SHIELDED_SUGGESTIONS.has(peer)) addDerivedClose(rec, peer);
        }
        for (const peer of nearWords) {
          if (peer !== word && !SHIELDED_SUGGESTIONS.has(peer)) addDerivedNear(rec, peer, head);
        }
      }
      for (const word of nearWords) {
        if (extra[word]) continue;
        const rec = ensureDerived(word);
        for (const peer of [head, ...closeWords, ...nearWords]) {
          if (peer !== word && !SHIELDED_SUGGESTIONS.has(peer)) addDerivedNear(rec, peer, head);
        }
      }
    }
  }
  
  
  
  let supplementRaw = {};
  try {
    const data = JSON.parse(await fsp.readFile(path.join(DICT_DIR, 'zh-close-supplement.json'), 'utf8'));
    supplementRaw = data && typeof data === 'object' ? data : {};
  } catch (_) {
    supplementRaw = {};
  }
  const supplementGroups = [];
  const supplementCloseMap = new Map();
  const supplementSeen = new Set();
  for (const [rawWord, rawList] of Object.entries(supplementRaw)) {
    const word = cleanWord(rawWord);
    if (!word || word === rawWord && !HAN_WORD.test(word)) continue;
    if (!HAN_WORD.test(word) || extra[word] || !derived.has(word) || supplementSeen.has(word)) continue;
    if (!Array.isArray(rawList)) continue;
    const group = [word];
    const seen = new Set(group);
    for (const rawItem of rawList) {
      const candidate = cleanWord(typeof rawItem === 'string' ? rawItem : rawItem?.text || '');
      if (!candidate || candidate === word || seen.has(candidate)) continue;
      if (!HAN_WORD.test(candidate) || charLength(candidate) > 8) continue;
      seen.add(candidate);
      group.push(candidate);
      if (group.length - 1 >= MAX_SUPPLEMENT_CLOSE) break;
    }
    if (group.length < 2) continue;
    supplementSeen.add(word);
    supplementGroups.push(group);
    supplementCloseMap.set(word, group.slice(1));
  }
  for (const group of supplementGroups) {
    for (const peer of group) {
      if (extra[peer]) continue;
      const rec = derived.has(peer) ? derived.get(peer) : ensureDerived(peer);
      if (rec.close.length) continue;
      for (const other of group) if (other !== peer) addDerivedClose(rec, other);
    }
  }
  let nearRaw = {};
  try {
    const data = JSON.parse(await fsp.readFile(path.join(DICT_DIR, 'zh-near-supplement.json'), 'utf8'));
    nearRaw = data && typeof data === 'object' ? data : {};
  } catch (_) {
    nearRaw = {};
  }
  for (const [rawWord, rawList] of Object.entries(nearRaw)) {
    const word = cleanWord(rawWord);
    if (!word || !Array.isArray(rawList)) continue;
    const items = [];
    for (const rawItem of rawList) {
      const text = cleanWord(typeof rawItem === 'string' ? rawItem : rawItem?.text || '');
      const note = rawItem && typeof rawItem === 'object' ? String(rawItem.note || '').trim() : '';
      if (!text || !HAN_WORD.test(text) || charLength(text) > 8 || text === word) continue;
      if (SHIELDED_SUGGESTIONS.has(text)) continue;
      const hanNote = Array.from(note).filter((ch) => /[\u3400-\u4dbf\u4e00-\u9fff]/.test(ch)).length;
      if (hanNote < 8) continue;
      items.push({ text, note });
    }
    if (!items.length) continue;
    const targets = [word];
    for (const peer of targets) {
      if (extra[peer]) continue;
      const rec = derived.has(peer) ? derived.get(peer) : ensureDerived(peer);
      for (const [text, oldNote] of [...rec.nearMap.entries()]) {
        if (String(oldNote).startsWith('词网互查：')) rec.nearMap.delete(text);
      }
      const listed = new Set(supplementCloseMap.get(peer) || []);
      for (const item of items) {
        if (item.text === peer || listed.has(item.text) || rec.closeSet.has(item.text)) continue;
        addDerivedNear(rec, item.text, peer, item.note);
      }
    }
  }
  let derivedClose = 0;
  let derivedNear = 0;
  let supplementedClose = 0;
  for (const [word, rec] of derived) {
    const supClose = supplementCloseMap.get(word) || null;
    const closeTexts = supClose || rec.close.slice(0, MAX_DERIVED_CLOSE);
    const close = closeTexts.map((text) => ({
      text,
      tags: [],
      note: '',
      tier: 'close',
    }));
    const closeSet = supClose ? new Set(supClose) : rec.closeSet;
    const near = [...rec.nearMap.entries()]
      .filter(([text]) => !closeSet.has(text))
      .slice(0, MAX_DERIVED_NEAR)
      .map(([text, note]) => ({ text, tags: [], note, tier: 'near' }));
    derivedNear += near.length;
    if (supClose) {
      supplementedClose += close.length;
      const gloss = SUPPLEMENT_GLOSS;
      extra[word] = {
        pos: '',
        gloss,
        senses: [{ gloss, synonyms: close, near }],
        idioms: null,
        derived: true,
        supplemented: true,
      };
    } else {
      derivedClose += close.length;
      const gloss = rec.close.length ? DERIVED_GLOSS : '词网互查：由同组词条反向汇集（仅有相近词）';
      extra[word] = {
        pos: '',
        gloss,
        senses: [{ gloss, synonyms: close, near }],
        idioms: null,
        derived: true,
      };
    }
  }
  const info = {
    curatedEntries,
    derivedEntries: derived.size,
    totalWords: curatedEntries + derived.size,
    curatedClose,
    curatedNear,
    curatedIdioms,
    derivedClose,
    derivedNear,
    supplementedEntries: supplementCloseMap.size,
    supplementedClose,
  };
  zhLoaded = { groups, wordToGroups, freq, extra, reverseCurated, info };
  return zhLoaded;
}

async function getLexiconInfo() {
  const zh = await loadZh();
  return { ...zh.info };
}

async function snapshotEntries() {
  const previous = process.env.MOKE_LEXICON_SOURCE;
  process.env.MOKE_LEXICON_SOURCE = 'legacy';
  zhLoaded = null;
  lookupCache.clear();
  try {
    const zh = await loadZh();
    return zh.extra;
  } finally {
    if (previous === undefined) delete process.env.MOKE_LEXICON_SOURCE;
    else process.env.MOKE_LEXICON_SOURCE = previous;
    zhLoaded = null;
    lookupCache.clear();
  }
}

async function loadIdioms() {
  if (idiomsLoaded) return idiomsLoaded;
  const raw = await fsp.readFile(path.join(DICT_DIR, 'idiom.json'), 'utf8');
  const list = JSON.parse(raw);
  const byWord = new Map();
  const entries = [];
  for (const item of list) {
    if (!item || !item.word) continue;
    const entry = {
      word: String(item.word),
      pinyin: String(item.pinyin || ''),
      explanation: String(item.explanation || ''),
      example: String(item.example || ''),
      derivation: String(item.derivation || ''),
      abbreviation: String(item.abbreviation || ''),
    };
    byWord.set(entry.word, entry);
    
    
    entries.push(entry);
  }
  idiomsLoaded = { entries, byWord };
  return idiomsLoaded;
}

function lookupFreq(zh, word) {
  const value = zh.freq[word];
  return typeof value === 'number' && value > 0 ? value : 0;
}

function isValidSynonymText(text, query) {
  if (!text || text === query) return false;
  if (!HAN_WORD.test(text)) return false;
  const len = charLength(text);
  if (len > 8) return false;
  if (len >= 3 && /[的地得]$/.test(text)) return false;
  return true;
}

function collectRawSynonyms(zh, query, queryLength, headOnly = false) {
  const rawGroups = zh.wordToGroups.get(query) || [];
  if (!rawGroups.length) return [];
  const excluded = RAW_EXCLUDE_BY_QUERY[query] || null;
  
  const records = new Map();
  for (const groupIndex of rawGroups) {
    const group = zh.groups[groupIndex];
    const size = group.length;
    const queryIndex = group.indexOf(query);
    if (queryIndex < 0) continue;
    
    if (queryLength === 1 && queryIndex !== 0) continue;
    
    
    if (headOnly && queryIndex !== 0 && !(queryIndex <= 2 && size <= 12)) continue;
    const multiCount = group.reduce((n, w) => n + (charLength(w) >= 2 ? 1 : 0), 0);
    const singleRatio = size > 0 ? (size - multiCount) / size : 0;

    let anchor;
    if (queryIndex === 0) {
      anchor = 100 - Math.min(8, Math.log2(size) * 1.6);
    } else {
      anchor =
        86 -
        Math.min(26, queryIndex * 1.7) -
        Math.min(12, Math.max(0, Math.log2(size) - 1) * 2.2);
    }
    anchor -= Math.min(10, singleRatio * 16);

    for (let candIdx = 0; candIdx < group.length; candIdx += 1) {
      const word = group[candIdx];
      if (word === query) continue;
      if (excluded && excluded.includes(word)) continue;
      if (!isValidSynonymText(word, query)) continue;
      const cLen = charLength(word);
      if (cLen < 2) continue; 
      if (queryLength === 1 && cLen > 4) continue;
      if (queryLength >= 2 && GENERIC_WORDS.has(word)) continue;
      const freq = lookupFreq(zh, word);
      if (freq <= 0) continue;

      let score = anchor;
      score -= Math.min(9, candIdx * 0.45);
      if (queryLength >= 2 && cLen >= 2) {
        const shared = sharedCharCount(query, word);
        if (shared >= 2) score += 10;
        else if (shared === 1) score += 6;
      }
      score -= Math.abs(cLen - queryLength) * 3.6;
      if (cLen > 4 && queryLength <= 2) score -= 3;
      if (cLen >= 6) score -= 3;
      score += Math.min(8, Math.log10(freq + 1) * 2);
      if (freq < 5) score -= 1.5;

      let rec = records.get(word);
      if (!rec) {
        rec = { text: word, bestScore: 0, bestSource: '', hits: new Set() };
        records.set(word, rec);
      }
      if (!rec.hits.has(groupIndex)) {
        rec.hits.add(groupIndex);
        if (score > rec.bestScore) {
          rec.bestScore = score;
          rec.bestSource = '同义词词林';
        }
      }
    }
  }

  const out = [];
  for (const rec of records.values()) {
    let score = rec.bestScore;
    if (rec.hits.size > 1) score += Math.min(9, (rec.hits.size - 1) * 4.5);
    rec.score = score;
    out.push(rec);
  }
  return out;
}

function curatedItem(raw, source, score, tier, extra = {}) {
  const item = {
    text: raw.text,
    source,
    score: roundScore(score),
    tier,
  };
  if (Array.isArray(raw.tags) && raw.tags.length) item.tags = [...raw.tags];
  if (raw.note) item.note = raw.note;
  if (extra.senseIndex !== undefined) item.senseIndex = extra.senseIndex;
  if (extra.senseGloss) item.senseGloss = extra.senseGloss;
  if (extra.curated) item.curated = true;
  if (extra.derived) item.derived = true;
  if (extra.reverse) item.reverse = true;
  if (extra.reference) item.reference = true;
  return item;
}

function collectReverseItems(zh, query, baseScore, seen) {
  const reverse = [...(zh.reverseCurated.get(query) || [])].sort(
    (a, b) => a.idx - b.idx || a.head.localeCompare(b.head, 'zh')
  );
  const items = [];
  for (const ref of reverse) {
    if (items.length >= MAX_REVERSE_ITEMS) break;
    if (!ref.head || ref.head === query || seen.has(ref.head)) continue;
    seen.add(ref.head);
    items.push(
      curatedItem(
        { text: ref.head, tags: [], note: '' },
        SOURCE_REVERSE,
        baseScore - items.length,
        'close',
        { curated: true, reverse: true }
      )
    );
  }
  return items;
}


function collectCuratedGroups(zh, query, curatedEntry) {
  const groups = [];
  const seen = new Set([query]);
  const derived = curatedEntry.derived === true;
  const supplemented = curatedEntry.supplemented === true;
  const closeSource = supplemented ? SOURCE_SUPPLEMENT : derived ? SOURCE_DERIVED : SOURCE_CURATED;
  const nearSource = derived ? SOURCE_DERIVED : SOURCE_CURATED;
  let closeOrdinal = 0;
  let nearOrdinal = 0;
  curatedEntry.senses.forEach((sense, senseIndex) => {
    const close = [];
    const near = [];
    for (const raw of sense.synonyms) {
      if (seen.has(raw.text)) continue;
      seen.add(raw.text);
      close.push(
        curatedItem(raw, closeSource, 150 - closeOrdinal * 0.5, 'close', {
          ...(supplemented ? { curated: true, supplemented: true } : derived ? { derived: true } : { curated: true }),
          senseIndex,
          senseGloss: sense.gloss || '',
        })
      );
      closeOrdinal += 1;
    }
    for (const raw of sense.near) {
      if (seen.has(raw.text)) continue;
      seen.add(raw.text);
      near.push(
        curatedItem(raw, nearSource, 120 - nearOrdinal * 0.5, 'near', {
          ...(derived ? { derived: true } : { curated: true }),
          senseIndex,
          senseGloss: sense.gloss || '',
        })
      );
      nearOrdinal += 1;
    }
    if (close.length || near.length) {
      const group = {
        gloss: sense.gloss || '',
        pos: curatedEntry.pos || '',
        synonyms: close,
        near,
        items: [...close, ...near],
      };
      if (derived) group.derived = true;
      if (supplemented) group.supplemented = true;
      groups.push(group);
    }
  });
  
  if (!derived) {
    const reverse = collectReverseItems(zh, query, 30, seen);
    if (reverse.length) {
      groups.push({
        gloss: '反向收录',
        pos: curatedEntry.pos || '',
        reverse: true,
        synonyms: reverse,
        near: [],
        items: reverse,
      });
    }
  }
  return groups;
}

function collectRawFallback(zh, query) {
  const raw = collectRawSynonyms(zh, query, charLength(query), true);
  raw.sort(
    (a, b) =>
      b.score - a.score ||
      charLength(a.text) - charLength(b.text) ||
      a.text.localeCompare(b.text, 'zh')
  );
  const items = [];
  for (const rec of raw) {
    if (rec.score < 52) continue;
    if (!isValidSynonymText(rec.text, query)) continue;
    items.push(
      curatedItem(
        { text: rec.text, tags: [], note: RAW_NEAR_NOTE },
        SOURCE_RAW,
        Math.min(88, rec.score),
        'near',
        { reference: true }
      )
    );
    if (items.length >= MAX_NEAR_FALLBACK) break;
  }
  return items;
}

function finalizeSynonymGroups(groups) {
  const all = [];
  groups.forEach((group, groupIndex) => {
    group.synonyms = group.synonyms.filter((item) => !SHIELDED_SUGGESTIONS.has(item.text));
    group.near = group.near.filter((item) => !SHIELDED_SUGGESTIONS.has(item.text));
    group.items = [...group.synonyms, ...group.near];
    group.items.forEach((item, itemIndex) => {
      all.push({ item, groupIndex, itemIndex });
    });
  });
  const sorted = all
    .sort(
      (a, b) =>
        b.item.score - a.item.score ||
        a.groupIndex - b.groupIndex ||
        a.itemIndex - b.itemIndex ||
        charLength(a.item.text) - charLength(b.item.text) ||
        a.item.text.localeCompare(b.item.text, 'zh')
    )
    .slice(0, MAX_SYNONYMS);
  const keep = new Set(sorted.map((entry) => entry.item.text));
  const trimmedGroups = groups
    .map((group) => {
      const synonyms = group.synonyms.filter((item) => keep.has(item.text));
      const near = group.near.filter((item) => keep.has(item.text));
      return { ...group, synonyms, near, items: [...synonyms, ...near] };
    })
    .filter((group) => group.items.length);
  const stats = { close: 0, near: 0, reverse: 0 };
  for (const entry of sorted) {
    if (entry.item.reverse) stats.reverse += 1;
    else if (entry.item.tier === 'near') stats.near += 1;
    else stats.close += 1;
  }
  return {
    synonyms: sorted.map((entry) => entry.item),
    groups: trimmedGroups,
    stats,
  };
}

function idiomResult(entry, source, score) {
  return {
    text: entry.word,
    pinyin: entry.pinyin || '',
    explanation: entry.explanation || '',
    example: entry.example || '',
    source,
    score: roundScore(score),
  };
}

function collectIdioms(zh, idioms, query, curatedEntry, synonyms) {
  const queryLength = charLength(query);
  const results = [];
  const seen = new Set();
  const push = (item) => {
    if (!item.text || seen.has(item.text)) return;
    if (SHIELDED_SUGGESTIONS.has(item.text)) return;
    seen.add(item.text);
    results.push(item);
  };

  
  
  if (curatedEntry && curatedEntry.idioms === null) return [];
  const curatedList = Array.isArray(curatedEntry?.idioms) ? curatedEntry.idioms : [];
  curatedList.forEach((word, idx) => {
    const text = String(word || '').trim();
    if (!text || text === query) return;
    const entry = idioms.byWord.get(text) || {
      word: text,
      pinyin: '',
      explanation: '',
      example: '',
    };
    push(idiomResult(entry, SOURCE_CURATED, 150 - idx * 2));
  });

  
  
  if (curatedList.length > 0) {
    results.sort((a, b) => b.score - a.score || charLength(a.text) - charLength(b.text));
    return results.slice(0, MAX_IDIOMS);
  }

  
  if (queryLength < 2) {
    results.sort((a, b) => b.score - a.score || charLength(a.text) - charLength(b.text));
    return results.slice(0, MAX_IDIOMS);
  }

  
  
  
  const hasCuratedEntry = Boolean(curatedEntry && curatedEntry.senses.length > 0);

  
  
  
  
  const surfaces = [];
  const surfaceSeen = new Set();
  const addSurface = (text, weight, curated) => {
    if (!text || surfaceSeen.has(text)) return;
    if (charLength(text) < 2) return;
    if (!HAN_WORD.test(text)) return;
    if (IDIOM_STOP_SURFACES.has(text)) return;
    surfaceSeen.add(text);
    surfaces.push({ text, weight, curated });
  };
  addSurface(query, 1, true);
  const curatedSyn = [];
  const rawSyn = [];
  if (hasCuratedEntry) {
    for (const item of synonyms) {
      if (item.text === query) continue;
      
      if (item.source.startsWith(LEXICON_NAME) && item.tier !== 'near') curatedSyn.push(item);
      else rawSyn.push(item);
    }
  }
  curatedSyn.slice(0, 8).forEach((item) => {
    addSurface(item.text, 0.92, true);
  });
  rawSyn.filter((item) => item.score >= 70).slice(0, 4).forEach((item) => {
    addSurface(item.text, 0.72, false);
  });

  const MIN_IDIOM_SCORE = 62;
  
  
  for (const entry of idioms.entries) {
    if (seen.has(entry.word)) continue;
    let bestScore = 0;
    let bestSource = '';
    const word = entry.word;
    const explanation = entry.explanation;
    for (const surface of surfaces) {
      const isQuery = surface.text === query;
      if (!isQuery && !hasCuratedEntry) continue;
      
      if (word.includes(surface.text)) {
        const atEdge = word.startsWith(surface.text) || word.endsWith(surface.text);
        if (!isQuery && !atEdge && surface.text !== word) continue;
        let score;
        if (isQuery) score = 116 - Math.min(8, Math.max(0, charLength(word) - queryLength) * 1.5);
        else if (surface.text === word) score = 94 * surface.weight + 4;
        else score = 90 * surface.weight;
        if (score > bestScore) {
          bestScore = score;
          bestSource = isQuery ? '词形含查询词' : `词形含「${surface.text}」`;
        }
      }
      
      
      
      if (!hasCuratedEntry) continue;
      if (explanation.includes(surface.text)) {
        if (!isQuery && !surface.curated) continue;
        let score;
        if (isQuery) score = 100;
        else score = 78 * surface.weight;
        if (score > bestScore) {
          bestScore = score;
          bestSource = `释义含「${surface.text}」`;
        }
      }
    }
    if (bestScore < MIN_IDIOM_SCORE || !bestSource) continue;
    push(idiomResult(entry, bestSource, bestScore));
  }

  results.sort(
    (a, b) =>
      b.score - a.score ||
      charLength(a.text) - charLength(b.text) ||
      a.text.localeCompare(b.text, 'zh')
  );
  return results.slice(0, MAX_IDIOMS);
}

async function lookupChinese(original) {
  const zh = await loadZh();
  const idioms = await loadIdioms();
  const query = cleanWord(original);
  const curatedEntry = zh.extra[query] || null;
  let groups = [];
  if (curatedEntry) {
    
    groups = collectCuratedGroups(zh, query, curatedEntry);
  } else {
    const seen = new Set([query]);
    const reverse = collectReverseItems(zh, query, 100, seen);
    if (reverse.length) {
      groups.push({
        gloss: '反向收录',
        pos: '',
        reverse: true,
        synonyms: reverse,
        near: [],
        items: reverse,
      });
    }
    const raw = collectRawFallback(zh, query);
    if (raw.length) {
      groups.push({
        gloss: '词林语境参考',
        pos: '',
        reference: true,
        synonyms: [],
        near: raw,
        items: raw,
      });
    }
  }
  const { synonyms, groups: finalGroups, stats } = finalizeSynonymGroups(groups);
  const idiomResults = collectIdioms(zh, idioms, query, curatedEntry, synonyms);
  return {
    word: query,
    original: String(original),
    language: 'zh',
    synonyms,
    groups: finalGroups,
    stats,
    idioms: idiomResults,
    lexicon: { name: LEXICON_NAME, author: LEXICON_AUTHOR },
    sources: [
      `${LEXICON_NAME}（${LEXICON_AUTHOR} 制作）`,
      '词网互查（由精选层同组关系自动派生）',
      '同义词词林（Apache-2.0）· 仅作未收录词语境参考',
      '汉语成语词典（MIT）',
      '词频参考：jieba（MIT）',
    ],
  };
}

async function loadEnglish() {
  if (englishLoaded) return englishLoaded;
  if (!WORDNET_DIR) throw new Error('WordNet 词典未安装');
  const index = new Map();
  for (const [pos, file] of Object.entries(POS_FILE)) {
    const raw = await fsp.readFile(path.join(WORDNET_DIR, `index.${file}`), 'utf8');
    for (const line of raw.split('\n')) {
      if (!line || line.startsWith(' ')) continue;
      const parts = line.split(' ');
      if (parts.length < 6) continue;
      const lemma = parts[0];
      const part = parts[1];
      const synsetCount = Number(parts[2]);
      if (!Number.isFinite(synsetCount) || synsetCount <= 0) continue;
      let cursor = 3;
      const pointerCount = Number(parts[cursor]);
      cursor += 1;
      if (!Number.isFinite(pointerCount)) continue;
      cursor += pointerCount;
      cursor += 2; 
      const offsets = parts
        .slice(cursor, cursor + synsetCount)
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value));
      const key = lemma.toLowerCase().replace(/_/g, ' ');
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({ pos: part, offsets });
    }
  }
  englishLoaded = { index };
  return englishLoaded;
}

async function readSynset(pos, offset) {
  const key = `${pos}:${offset}`;
  if (synsetCache.has(key)) return synsetCache.get(key);
  const file = POS_FILE[pos] || 'noun';
  const full = path.join(WORDNET_DIR, `data.${file}`);
  const handle = await fsp.open(full, 'r');
  let line = '';
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    line = buffer.subarray(0, bytesRead).toString('utf8').split('\n')[0];
  } finally {
    await handle.close();
  }
  if (!line) return null;
  const [meta, gloss = ''] = line.split('|');
  const parts = meta.trim().split(' ');
  if (parts.length < 5) return null;
  const wordCount = parseInt(parts[3], 16);
  if (!Number.isFinite(wordCount)) return null;
  const words = [];
  let cursor = 4;
  for (let i = 0; i < wordCount; i += 1) {
    const word = parts[cursor];
    cursor += 2;
    if (!word) continue;
    words.push(word.replace(/_/g, ' '));
  }
  const result = { words, gloss: gloss.trim(), pos };
  synsetCache.set(key, result);
  return result;
}

function englishCandidates(word) {
  const base = word.toLowerCase();
  const list = [base];
  if (base.endsWith('ies')) list.push(`${base.slice(0, -3)}y`);
  if (base.endsWith('es')) list.push(base.slice(0, -2));
  if (base.endsWith('s')) list.push(base.slice(0, -1));
  if (base.endsWith('ed')) list.push(base.slice(0, -2), `${base.slice(0, -1)}`);
  if (base.endsWith('ing')) list.push(base.slice(0, -3), `${base.slice(0, -3)}e`);
  return [...new Set(list)];
}

async function lookupEnglish(original) {
  const en = await loadEnglish();
  const query = cleanWord(original);
  if (!query) {
    return { word: query, original, language: 'en', synonyms: [], idioms: [], sources: ['WordNet 3.0'] };
  }
  let entries = null;
  let matchedKey = '';
  for (const candidate of englishCandidates(query)) {
    if (en.index.has(candidate)) {
      entries = en.index.get(candidate);
      matchedKey = candidate;
      break;
    }
  }
  if (!entries) {
    return {
      word: query,
      original,
      language: 'en',
      synonyms: [],
      idioms: englishIdioms(query),
      sources: ['WordNet 3.0', '墨Co近义词词典 · 精选'],
      notFound: true,
    };
  }
  
  
  const buckets = [];
  const concurrency = [];
  for (const entry of entries.slice(0, 12)) {
    for (const offset of entry.offsets.slice(0, 8)) {
      const bucket = [];
      buckets.push(bucket);
      concurrency.push(
        readSynset(entry.pos, offset)
          .then((synset) => {
            if (!synset) return;
            for (const word of synset.words) {
              if (word.toLowerCase() === matchedKey.toLowerCase()) continue;
              bucket.push({
                text: word,
                source: 'WordNet 3.0',
                pos: POS_LABEL[entry.pos] || entry.pos,
                posCode: entry.pos,
                definition: synset.gloss,
              });
            }
          })
          .catch(() => {})
      );
    }
  }
  await Promise.all(concurrency);
  const synonyms = [];
  const seen = new Set();
  for (const bucket of buckets) {
    for (const item of bucket) {
      const key = `${item.text.toLowerCase()}\u0000${item.posCode}`;
      if (seen.has(key)) continue;
      seen.add(key);
      synonyms.push({
        text: item.text,
        source: item.source,
        pos: item.pos,
        definition: item.definition,
        score: 100 - synonyms.length,
      });
    }
  }
  
  try {
    const extras = JSON.parse(
      await fsp.readFile(path.join(DICT_DIR, 'en-syn-extra.json'), 'utf8')
    );
    const key = query.toLowerCase();
    const seenText = new Set(synonyms.map((item) => item.text.toLowerCase()));
    for (const word of extras[key] || []) {
      if (seenText.has(String(word).toLowerCase())) continue;
      seenText.add(String(word).toLowerCase());
      synonyms.push({
        text: word,
        source: '墨Co近义词词典 · 精选',
        pos: '',
        definition: '',
        score: 200 - synonyms.length,
      });
    }
  } catch (_) {
    
  }
  synonyms.sort((a, b) => (b.score || 0) - (a.score || 0));
  return {
    word: query,
    original,
    language: 'en',
    synonyms: synonyms.slice(0, 50),
    idioms: englishIdioms(query),
    sources: ['WordNet 3.0（Princeton）', '墨Co近义词词典 · 精选'],
  };
}

let enIdiomsCache = null;
function englishIdioms(word) {
  if (!enIdiomsCache) {
    try {
      enIdiomsCache = JSON.parse(fs.readFileSync(path.join(DICT_DIR, 'en-extra.json'), 'utf8'));
    } catch (_) {
      enIdiomsCache = {};
    }
  }
  const key = word.toLowerCase();
  const list = enIdiomsCache[key] || [];
  return list.map((item, index) => ({
    text: item.text,
    explanation: item.meaning || '',
    source: '墨Co近义词词典 · 精选 · 英文习语',
    score: 140 - index,
  }));
}

async function lookup(rawWord) {
  const started = Date.now();
  const original = String(rawWord || '');
  const word = cleanWord(original);
  if (!word) {
    return { word: '', original, language: 'unknown', synonyms: [], idioms: [], sources: [], elapsed: 0 };
  }
  const cacheKey = word.toLocaleLowerCase();
  if (lookupCache.has(cacheKey)) {
    return { ...lookupCache.get(cacheKey), cached: true, elapsed: Date.now() - started };
  }
  let result;
  if (isCjk(word)) {
    result = await lookupChinese(word);
  } else {
    result = await lookupEnglish(word);
  }
  result.elapsed = Date.now() - started;
  result.cached = false;
  lookupCache.set(cacheKey, result);
  if (lookupCache.size > 400) lookupCache.delete(lookupCache.keys().next().value);
  return result;
}

module.exports = { lookup, cleanWord, getLexiconInfo, snapshotEntries, LEXICON_NAME, LEXICON_AUTHOR };

