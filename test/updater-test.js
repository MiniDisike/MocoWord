'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const updater = require('../main/updater');

console.log('--- version compare ---');
assert.strictEqual(updater.compareVersions('0.7.0', '0.6.0'), 1);
assert.strictEqual(updater.compareVersions('v0.6.0', '0.6.0'), 0);
assert.strictEqual(updater.compareVersions('0.9.9', '0.10.0'), -1);
assert.strictEqual(updater.compareVersions('1.0', '1.0.0'), 0);
assert.strictEqual(updater.compareVersions('', '0.0.1'), -1);

console.log('--- asset pick ---');
const assets = [
  {
    name: 'MoCoWord-v0.7.0-win64.zip',
    browser_download_url: 'https://github.com/MiniDisike/MocoWord/releases/download/v0.7.0/MoCoWord-v0.7.0-win64.zip',
  },
  { name: 'notes.txt', browser_download_url: 'https://github.com/MiniDisike/MocoWord/releases/download/v0.7.0/notes.txt' },
];
assert.strictEqual(updater.pickAsset(assets).name, 'MoCoWord-v0.7.0-win64.zip');
assert.strictEqual(updater.pickAsset([]), null);

console.log('--- url validation ---');
assert.strictEqual(updater.validateAssetUrl(assets[0].browser_download_url), true);
assert.strictEqual(updater.validateAssetUrl('http://github.com/MiniDisike/MocoWord/releases/download/v0.7.0/x.zip'), false);
assert.strictEqual(updater.validateAssetUrl('https://evil.example/MiniDisike/MocoWord/releases/download/v0.7.0/x.zip'), false);
assert.strictEqual(updater.validateAssetUrl('https://github.com/other/repo/releases/download/v1/x.zip'), false);
assert.strictEqual(updater.validateAssetUrl(''), false);

console.log('--- digest parsing ---');
assert.strictEqual(updater.digestHex('sha256:' + 'A'.repeat(64)), 'a'.repeat(64));
assert.strictEqual(updater.digestHex('sha512:abcd'), '');
assert.strictEqual(updater.digestHex(''), '');

console.log('--- check with fake fetch ---');
(async () => {
  const payload = {
    tag_name: 'v0.7.0',
    html_url: 'https://github.com/MiniDisike/MocoWord/releases/tag/v0.7.0',
    body: 'release notes',
    assets: [{ ...assets[0], size: 10, digest: 'sha256:' + 'a'.repeat(64) }],
  };
  const fetchImpl = async (url) => {
    assert.strictEqual(url, updater.API_URL);
    return { ok: true, json: async () => payload };
  };
  let result = await updater.check({ currentVersion: '0.6.0', fetchImpl });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.available, true);
  assert.strictEqual(result.latestVersion, '0.7.0');
  assert.strictEqual(result.asset.name, 'MoCoWord-v0.7.0-win64.zip');
  assert.strictEqual(result.asset.digest, 'a'.repeat(64));

  result = await updater.check({ currentVersion: '0.7.0', fetchImpl });
  assert.strictEqual(result.available, false);

  result = await updater.check({ currentVersion: '0.7.0', fetchImpl: async () => ({ ok: false, status: 404 }) });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.error, 'http-404');

  result = await updater.check({ currentVersion: '0.7.0', fetchImpl: async () => { throw new Error('offline'); } });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.error, 'offline');

  console.log('--- download with fake stream ---');
  const data = Buffer.from('hello update payload');
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  const makeRes = (buf) => ({
    ok: true,
    headers: { get: () => String(buf.length) },
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () => {
            if (sent) return { done: true };
            sent = true;
            return { done: false, value: new Uint8Array(buf) };
          },
        };
      },
    },
  });
  const dir = path.join(os.tmpdir(), `moco-updater-test-${Date.now()}`);
  const progress = [];
  const downloaded = await updater.download({
    asset: { name: 'update.zip', url: assets[0].browser_download_url, size: data.length, digest: sha },
    destDir: dir,
    fetchImpl: async () => makeRes(data),
    onProgress: (p) => progress.push(p),
  });
  assert.strictEqual(downloaded.sha256, sha);
  assert.ok(fs.existsSync(downloaded.file));
  assert.ok(progress.length >= 1 && progress[progress.length - 1].received === data.length);

  await assert.rejects(
    updater.download({
      asset: { name: 'update.zip', url: assets[0].browser_download_url, size: data.length, digest: 'b'.repeat(64) },
      destDir: dir,
      fetchImpl: async () => makeRes(data),
    }),
    /校验失败/
  );
  await assert.rejects(
    updater.download({
      asset: { name: 'x.zip', url: 'https://evil.example/x.zip' },
      destDir: dir,
      fetchImpl: async () => makeRes(data),
    }),
    /下载地址无效/
  );

  console.log('--- find app dir in extracted update ---');
  const root = path.join(dir, 'extracted');
  fs.mkdirSync(path.join(root, 'MoCoWord-win32-x64', 'resources'), { recursive: true });
  fs.writeFileSync(path.join(root, 'MoCoWord-win32-x64', 'MoCoWord.exe'), 'x');
  assert.strictEqual(await updater.findAppDir(root, 'MoCoWord.exe'), path.join(root, 'MoCoWord-win32-x64'));
  assert.strictEqual(await updater.findAppDir(root, 'other.exe'), null);
  assert.strictEqual(
    await updater.findAppDir(root, ['legacy.exe', 'MoCoWord.exe']),
    path.join(root, 'MoCoWord-win32-x64')
  );
  assert.strictEqual(
    await updater.findExeName(path.join(root, 'MoCoWord-win32-x64'), ['legacy.exe', 'MoCoWord.exe']),
    'MoCoWord.exe'
  );
  const legacyRoot = path.join(dir, 'legacy');
  fs.mkdirSync(path.join(legacyRoot, '墨刻-win32-x64'), { recursive: true });
  fs.writeFileSync(path.join(legacyRoot, '墨刻-win32-x64', '墨刻.exe'), 'x');
  assert.strictEqual(
    await updater.findAppDir(legacyRoot, ['MoCoWord.exe', '墨刻.exe']),
    path.join(legacyRoot, '墨刻-win32-x64'),
    'legacy install dir is found by its old exe name'
  );

  console.log('--- helper script sanity ---');
  const script = updater.helperScript();
  assert.ok(script.includes('Move-Item'));
  assert.ok(script.includes('Start-Process'));
  assert.ok(script.includes('$backup'));
  assert.ok(script.includes('Copy-Item'), 'helper copies across volumes instead of Move-Item only');
  assert.ok(script.includes('.old-'), 'helper cleans stale backups from failed attempts');
  assert.ok(script.includes('AddMinutes(10)'), 'helper waits for the app to exit with a timeout');

  console.log('--- pending update state persists across restarts ---');
  const userData = path.join(dir, 'user-data');
  const staging = root;
  updater.writeUpdateState(userData, { version: '0.8.0', stagingDir: staging, sha256: sha, attempts: 0 });
  let pending = await updater.findPendingUpdate({ userData, currentVersion: '0.7.2' });
  assert.ok(pending, 'staged update should survive an app restart');
  assert.strictEqual(pending.version, '0.8.0');
  assert.strictEqual(pending.appDir, path.join(staging, 'MoCoWord-win32-x64'));
  pending = updater.recordInstallAttempt(userData);
  assert.strictEqual(pending.attempts, 1, 'install attempts are counted for retry limits');
  assert.strictEqual(updater.recordInstallAttempt(null), null);

  updater.writeUpdateState(userData, { version: '0.7.2', stagingDir: staging });
  assert.strictEqual(await updater.findPendingUpdate({ userData, currentVersion: '0.7.2' }), null);
  assert.strictEqual(updater.readUpdateState(userData), null, 'applied update state is cleared');

  updater.writeUpdateState(userData, { version: '0.9.0', stagingDir: path.join(dir, 'missing') });
  assert.strictEqual(await updater.findPendingUpdate({ userData, currentVersion: '0.7.2' }), null);
  assert.strictEqual(updater.readUpdateState(userData), null, 'broken staging dir is cleared');

  assert.strictEqual(updater.readPackagedVersion(path.join(dir, 'no', 'app.exe')), '');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('UPDATER TESTS PASSED');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
