'use strict';

const fs = require('fs');
const path = require('path');
const { createProject } = require('../main/workspace');

(async () => {
  const profile = path.join(__dirname, 'dict-profile');
  const dictionaries = path.join(profile, 'dictionaries');
  fs.mkdirSync(dictionaries, { recursive: true });
  fs.writeFileSync(
    path.join(dictionaries, 'user_suspense.json'),
    JSON.stringify(
      {
        format: 'cemo-thesaurus-pack',
        version: 1,
        id: 'user_suspense',
        name: '悬疑作者自用词库',
        language: 'zh',
        author: '沈砚',
        license: '私有测试',
        description: '测试外部词库切换',
        entryCount: 1,
        relationCount: 3,
        idiomCount: 1,
        entries: {
          默念: {
            synonyms: ['默诵', '默读', '心里暗念'],
            idioms: [{ text: '沉思默想', explanation: '测试词库提供的成语释义。' }],
          },
        },
      },
      null,
      2
    ),
    'utf8'
  );
  const workspace = path.join(profile, 'ws');
  if (fs.existsSync(workspace)) fs.rmSync(workspace, { recursive: true, force: true });
  const ws = await createProject({ mode: 'normal', parentPath: profile, name: 'ws' });
  const doc = Object.values(ws.manifest.docs).find((d) => d.type === 'chapter');
  await ws.writeDoc({ docId: doc.id, content: '# 词库测试\n\n他心里默念了一遍。\n' });
  console.log(JSON.stringify({ profile, workspace }, null, 2));
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
