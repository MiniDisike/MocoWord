'use strict';

const fs = require('fs');
const path = require('path');
const { createProject } = require('../main/workspace');

(async () => {
  const base = path.join(__dirname, 'userdata-rule');
  fs.mkdirSync(base, { recursive: true });
  const root = path.join(base, 'ws');
  if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
  const ws = await createProject({ mode: 'normal', parentPath: base, name: 'ws' });
  const doc = Object.values(ws.manifest.docs).find((d) => d.type === 'chapter');
  await ws.writeDoc({
    docId: doc.id,
    content:
      '# 规则测试\n\n这是“引号”与【方括号】和《书名》。\n\n〈自定义〉和受用。\n',
  });
  console.log(root);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
