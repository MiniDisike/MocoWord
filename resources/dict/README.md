# MoCoWord近义词（内置）与本地词典

本目录的词典只用于MoCoWord / MoCoWord 的离线近义词 / 成语推荐，运行时不会发起网络请求，也不记录用户查询或正文。

> **MoCoWord近义词**由 **cocovs 制作**。内置词库 id 为 `cemo-zh`，显示名称为「MoCoWord近义词」。当前精选层为 v2.1（2026-12-16 全面复查 + 参考 Rime 输入法词表新增 73 词；同日第二轮扩充再增 160 词，全词网 10,362 词）。

| 文件 | 来源 | 许可 | 说明 |
| --- | --- | --- | --- |
| `zh-extra.json` | **MoCoWord近义词 · cocovs 制作** | 随MoCoWord项目 | 1,233 个人工审校词条：6,013 条贴切近义、3,517 条相近词（每条附用法提示）、3,166 条成语/四字格。结构见下文 |
| `zh-close-supplement.json` | **MoCoWord近义词 · 精选补全**（cocovs 制作） | 随MoCoWord项目 | 2,087 个原仅作相近词的词条 → 8,659 条精选补全贴切近义（平均 4.1 条/词）；加载时保留其词网互查相近词，补全引出的新词自动立为词网互查词条 |
| `cndict.txt` | [shangfr/Chinese-Synonyms](https://github.com/shangfr/Chinese-Synonyms) 的 `cnsyn/chinese_dictionary/cndict.txt` | Apache-2.0（见 `CHINESE-SYNONYMS-LICENSE.txt`） | 中文同义词词林原始数据，17,817 组；运行时只读取清洗后的索引，且仅作未收录词的「语境参考」 |
| `idiom.json` | [pwxcoo/chinese-xinhua](https://github.com/pwxcoo/chinese-xinhua) 的 `data/idiom.json` | MIT（见 `CHINESE-XINHUA-LICENSE.txt`） | 30,895 条成语的拼音、释义、出处、例句；例句/出处不参与匹配 |
| `jieba-dict.txt` | [fxsjy/jieba](https://github.com/fxsjy/jieba) 的 `jieba/dict.txt` | MIT（见 `JIEBA-LICENSE.txt`） | 仅作词频/词性参考，**不提供词义关系**；用于过滤生僻词和排序加权 |
| `zh-syn-index.json` | 由 `cndict.txt` 清洗生成 | 随MoCoWord项目（上游数据仍为 Apache-2.0） | 运行时加载的紧凑同义词组索引；请勿手工编辑 |
| `zh-freq.json` | 由 `jieba-dict.txt` + 词典/精选词表生成 | 随MoCoWord项目（上游数据仍为 MIT） | 紧凑词频表，只保留词典与精选涉及到的词 |
| `wordnet-db`（node_modules） | [Princeton WordNet 3.0](https://wordnet.princeton.edu/)（`wordnet-db` 包） | WordNet License（见 `WORDNET-LICENSE.txt`） | 英文同义词与释义 |
| `en-syn-extra.json` | MoCoWord近义词 · 英文精选 | 随MoCoWord项目 | WordNet 未覆盖的常用英文近义词 |
| `en-extra.json` | MoCoWord近义词 · 英文习语 | 随MoCoWord项目 | 英文习语 |

## 精选层结构（`zh-extra.json`）

每个词头映射一条记录，支持两种写法：

```json
{
  "写入": {
    "pos": "动",
    "gloss": "把文字写下来并记入（文本、表格、载体等）",
    "synonyms": ["写下", "写进", "记入", "录入"],
    "near": [
      {
        "text": "谱写",
        "tags": ["书面", "雅词", "比喻"],
        "note": "多用于篇章、赞歌、历史等，语气庄重，是比喻性说法。"
      }
    ],
    "idioms": null
  },
  "谱写": {
    "pos": "动",
    "senses": [
      {
        "gloss": "写作（诗文、篇章）；比喻创造（历史、赞歌等）",
        "synonyms": ["书写", "撰写", "写就"],
        "near": [{ "text": "创作", "tags": [], "note": "适用范围更广，不限于庄重题材。" }]
      },
      {
        "gloss": "创作（乐曲）",
        "synonyms": ["谱曲", "作曲"],
        "near": [{ "text": "编曲", "tags": [], "note": "侧重编写伴奏或重新配器。" }]
      }
    ],
    "idioms": null
  }
}
```

- **`synonyms` = 贴切近义**：多数语境可直接替换，语义基本等价。
- **`near` = 相近词**：语义、对象、程度、语体、搭配有偏移，**每条必须写 `note`** 说明替换风险。
- `senses[]`：多义项条目使用；单义项可省略 `senses`，直接写 `gloss / synonyms / near`。
- 词项可为字符串或 `{ "text", "tags", "note" }`；标签仅可使用校验脚本允许的集合（古语、文言、书面、口语、雅词、雅称、比喻、敬辞、谦辞、贬义、褒义、方言及各分区标签）。
- **`idioms: null`** 表示明确不扩展成语；数组表示精选成语/四字格；旧精选层的 `[]` 保留“允许高门槛自动补充”的旧语义。
- 精选条目是权威结果：运行时**不再**拼接词林扩展；未收录词才使用词林兜底，且全部作为 `tier: "near"` 并归入「词林语境参考」。
- 只对贴切近义建立反向索引；相近词不反向扩散。

## v2.1 复查与输入法词表参考

- 2026-12-16 对全部旧词条的贴切近义列表重新逐条检查：394 个明显不够贴切的旧词项降为相近词并补齐用法提示，删除 1 个误收词项（`惊慌` 的 `失措`），补入 31 个更贴切的近义表达；`笑 / 哭 / 骄傲` 修订为多义项。
- 参考 [iDvel/rime-ice](https://github.com/iDvel/rime-ice) 的基础词表与 [rime/rime-pinyin-simp](https://github.com/rime/rime-pinyin-simp) 作为“输入法常用词覆盖检查表”，新增 73 个审校词条（常用 37 + 书面/文学 36）；73 个新词头全部同时见于 Rime 词表与 `jieba` 词典。输入法词表只用于发现尚未独立成条的词头，不自动推断近义关系，也不随词库分发。
- 第二轮扩充（2026-12-16）：依写作者对 `一句` 等词的反馈并比对 Rime 雾凇词表与 jieba 词频，新增 160 个精选词条（含 `一句 / 一句话 / 一语 / 一言 / 只言片语 / 一席话` 等言辞词，`做爱 / 色情 / 淫靡 / 情色 / 鱼水之欢 / 巫山云雨 / 云雨 / 欢好` 等情爱雅称，以及动作/神态/情绪/写景/ABB/四字状态词）；新增 645 条贴切近义、999 条相近词、584 条成语/四字格。
- 精选层合计：1,233 词条、6,013 条贴切近义、3,517 条相近词、3,166 条成语/四字格；728 个词条带相近词，2,833 个词项带标签，3,979 个词项带用法提示。
- **全词网覆盖（10,362 个词）**：加载时自动把每个近义/相近词项补成「词网互查」派生词条，连同精选词条共 **10,362 个可查词**（1,233 精选 + 9,129 派生）。其中 2,087 个原先只做过相近词的词条（含本轮新增的 424 个）由 `zh-close-supplement.json` 精选补全了 **8,659 条贴切近义**（含大量文雅/书面近义表达），并保留原有词网互查相近词；补全时引出的 3,861 个新词也自动立为词网互查词条，因此 **10,362 个词全部都有贴切近义**，5,028 个词同时有相近词参考，逐一查询 0 个空结果、0 个缺贴切近义。
- 派生词条来源分别标注为 `MoCoWord近义词 · 精选补全`（贴切近义）与 `MoCoWord近义词 · 词网互查`（相近词/同组派生），不写回 `zh-extra.json`，随精选层与补全文件自动同步。

## 标签与颜色

| 标签/层级 | 含义 | 浮层表现 |
| --- | --- | --- |
| 贴切 | `synonyms` | 正常墨色文字 + 实线「贴切」徽标 |
| 相近 | `near` | 暖赭色文字 + 左侧暖线 + 浅暖底 + 虚线「相近」徽标 + 用法提示 |
| 古语 / 文言 / 雅词 / 雅称 | 古语或书面雅词 | 淡紫标签 |
| 方言 + 分区 | 粤语、吴语、湘语、闽南语、客家话、赣语、西南官话、东北话、北京话、中原官话、江淮官话、兰银官话、晋语、北方话 | 淡蓝标签（合并显示为“方言 · 粤语”等） |
| 书面 / 口语 / 比喻 | 语体或用法 | 中性描边标签 |
| 敬辞 / 谦辞 | 礼貌或自谦 | 强调色标签 |
| 贬义 / 褒义 | 感情色彩 | 警示色 / 成功色标签 |

## 生成物、校验与更新方式

1. 首次/更新数据时，从上游仓库下载原始文件并核对许可；`zh-extra.json` 与 `zh-close-supplement.json` 为本地维护。
2. 修改精选层或精选补全后先校验：

   ```powershell
   node resources/dict/tools/validate-zh-extra.js
   ```

   校验结构、词项重复、标签合法性、相近词 `note` 必填、精选补全结构与规模底线。

3. 重建中文紧凑索引与词频表：

   ```powershell
   node resources/dict/tools/build-zh-index.js
   ```

   脚本读取 `cndict.txt`、`jieba-dict.txt`、`zh-extra.json`、`zh-close-supplement.json`，写出 `zh-syn-index.json` 与 `zh-freq.json`；词频表会收集 `senses / synonyms / near / idioms` 中所有词项。

4. 运行测试：

   ```powershell
   node test/thesaurus-test.js
   node test/dictionary-pack-test.js
   ```

5. 不修改上游版权声明与许可文件。词典在首次查询时懒加载并缓存；更新精选层或精选补全后重新运行构建与测试脚本即可。

## 数据取舍

- 同仓库的 `wiki.txt`（Apache-2.0）评估后未采用：其中混有大量维基分类/多语言/专名组（如“沉默 甜言蜜语”“机密 有意识 秘密”“自由 开发 发展”），噪声过高。
- 词林只作未收录词的兜底，并统一降级为相近词；精选条目完全不混入词林自动扩展。
- 精选层仍以人工审校为主，AI 辅助扩写后逐条校验；欢迎对仍有语感差异的词条提交修订。
- OpenHowNet、Rime 输入法词库、CC-CEDICT 等候选源的许可、体积和近义关系质量对比见 `docs/词典质量专项报告.md` 与 `docs/MoCoWord近义词-整理规范与报告.md`。

## 隐私

词典只读，不记录用户查询，不包含用户正文，不联网。
