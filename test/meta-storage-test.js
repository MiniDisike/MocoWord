'use strict';


const assert = require('assert');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const meta = require('../main/meta-storage');

async function tmpDir(name) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), `inkwell-meta-${name}-`));
  return base;
}

(async () => {
  const fallback = path.join(os.tmpdir(), 'inkwell-meta-default');
  assert.strictEqual(meta.resolveMetaRoot('', fallback), path.resolve(fallback), '空设置使用默认根');
  assert.strictEqual(
    meta.resolveMetaRoot('  D:\\资料缓存  ', fallback),
    path.resolve('D:\\资料缓存'),
    '自定义路径去空格并解析'
  );

  const dirA = meta.metaDirForFolder('F:\\linyu\\Pictures\\UI', fallback);
  const dirB = meta.metaDirForFolder('F:\\linyu\\Pictures\\UI', fallback);
  assert.strictEqual(dirA, dirB, '同一路径得到稳定目录');
  assert(dirA.startsWith(path.resolve(fallback)), '目录位于根之下');
  assert(/UI-[0-9a-f]{16}$/.test(dirA), `目录名包含名称与哈希：${dirA}`);

  const base = await tmpDir('migrate');
  try {
    const from = path.join(base, 'old');
    const to = path.join(base, 'new');
    await fsp.mkdir(path.join(from, 'ws-1', 'trash'), { recursive: true });
    await fsp.writeFile(path.join(from, 'ws-1', 'project.json'), '{"v":1}');
    await fsp.writeFile(path.join(from, 'ws-1', 'trash', 'a.txt'), 'a');
    await fsp.mkdir(path.join(to, 'ws-1'), { recursive: true });
    await fsp.writeFile(path.join(to, 'ws-1', 'project.json'), '{"v":0}');

    const result = await meta.migrateMeta(from, to);
    assert.strictEqual(result.moved, 1, '迁移一个顶层条目');
    assert(!fs.existsSync(from), '旧目录搬空后删除');
    assert.strictEqual(
      await fsp.readFile(path.join(to, 'ws-1', 'project.json'), 'utf8'),
      '{"v":1}',
      '当前使用的资料优先'
    );
    assert(
      (await fsp.readdir(to)).some((name) => name.startsWith('ws-1.superseded-')),
      '目标里的旧副本改名保留'
    );

    await assert.rejects(() => meta.migrateMeta(to, path.join(to, 'inner')), /不能位于旧位置内部/);
    await assert.rejects(() => meta.migrateMeta(to, base), /不能包含旧位置/);
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }

  console.log('ALL META STORAGE TESTS PASSED');
})().catch((err) => {
  console.error('TEST FAILED', err);
  process.exit(1);
});
