'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { createProject } = require('../main/workspace');

(async () => {
  const base = path.join(__dirname, 'fixtures');
  await fsp.mkdir(base, { recursive: true });
  const root = path.join(base, '瞳中环测试保险箱');
  if (fs.existsSync(root)) await fsp.rm(root, { recursive: true, force: true });
  const ws = await createProject({
    mode: 'vault',
    parentPath: base,
    name: '瞳中环测试保险箱',
    password: 'inkwell-test-2026',
  });
  const chapter = Object.values(ws.manifest.docs).find((d) => d.type === 'chapter');
  await ws.writeDoc({
    docId: chapter.id,
    content:
      '# 第一章 锁与灯\n\n“只有保险箱知道这句话。”沈砚说。\n\n顾青梧把瞳中环按进掌心。\n',
  });
  await ws.saveManifest();
  console.log(root);
  ws.lock();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
