'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const { createProject, VaultWorkspace } = require('../main/workspace');
const vaultFiles = require('../main/vault-files');

function tmpDir(name) {
  return path.join(os.tmpdir(), `como-vault-folders-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
}

async function writeSource(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, data);
  return file;
}

async function exists(p) {
  try { await fsp.access(p); return true; } catch (_) { return false; }
}

async function main() {
  const base = tmpDir('main');
  await fsp.mkdir(base, { recursive: true });
  const vaultParent = path.join(base, 'vaults');
  await fsp.mkdir(vaultParent, { recursive: true });
  const password = 'correct horse battery';
  const ws = await createProject({ mode: 'vault', parentPath: vaultParent, name: '文件夹文件箱', password });
  try {
    console.log('--- folder recursive import preserves relative paths ---');
    const srcRoot = path.join(base, 'src');
    const gameDir = path.join(srcRoot, 'My Game');
    const data = {
      readme: Buffer.from('# My Game\n\nreadme text\n', 'utf8'),
      exe: crypto.randomBytes(320 * 1024 + 17),
      nested: Buffer.from('nested-level-config\n', 'utf8'),
      deep: crypto.randomBytes(1024),
    };
    await writeSource(path.join(gameDir, 'README.md'), data.readme);
    await writeSource(path.join(gameDir, 'bin', 'game.exe'), data.exe);
    await writeSource(path.join(gameDir, 'config', 'settings', 'game.ini'), data.nested);
    await writeSource(path.join(gameDir, 'assets', 'deep', 'raw.bin'), data.deep);
    await fsp.mkdir(path.join(gameDir, 'empty-folder'), { recursive: true });
    const singleFile = await writeSource(path.join(srcRoot, 'single 文档.txt'), Buffer.from('single file', 'utf8'));

    const progressEvents = [];
    const res1 = await ws.importVaultFiles([singleFile], {
      folders: [gameDir],
      onProgress: (p) => progressEvents.push({ ...p }),
    });
    assert.strictEqual(res1.cancelled, false);
    assert.strictEqual(res1.errors.length, 0, `errors: ${JSON.stringify(res1.errors)}`);
    assert.strictEqual(res1.imported.length, 5);
    const paths = res1.imported.map((e) => e.path).sort();
    assert.deepStrictEqual(paths, [
      'My Game/README.md',
      'My Game/assets/deep/raw.bin',
      'My Game/bin/game.exe',
      'My Game/config/settings/game.ini',
      'single 文档.txt',
    ]);
    assert(res1.imported.every((e) => e.name === e.path.split('/').pop()), 'name remains basename');
    assert(progressEvents.length >= 3, 'progress callbacks emitted');
    assert(progressEvents.every((p) => p.totalBytes === data.readme.length + data.exe.length + data.nested.length + data.deep.length + Buffer.byteLength('single file')), 'total bytes reported');
    assert(progressEvents.some((p) => p.processedBytes > 0), 'processed bytes advanced');
    assert(progressEvents.every((p) => p.processedBytes <= p.totalBytes), 'processed bytes never exceeds total');
    assert(progressEvents.every((p, i) => i === 0 || p.processedBytes >= progressEvents[i - 1].processedBytes), 'processed bytes monotonic');
    assert.strictEqual(progressEvents[progressEvents.length - 1].processedBytes, progressEvents[0].totalBytes, 'final progress equals total');

    const listed = await ws.listVaultFiles();
    assert.strictEqual(listed.length, 5);
    assert(listed.some((e) => e.path === 'My Game/bin/game.exe' && e.name === 'game.exe'));
    assert(listed.every((e) => typeof e.path === 'string' && e.path.length > 0));
    const byPath = Object.fromEntries(listed.map((e) => [e.path, e]));
    assert.strictEqual(byPath['My Game/README.md'].category, 'text');
    assert.strictEqual(byPath['My Game/bin/game.exe'].category, 'other');

    console.log('--- folder export all recreates directory tree ---');
    const exportDir = path.join(base, 'exported');
    await fsp.mkdir(exportDir, { recursive: true });
    const exportProgress = [];
    const expAll = await ws.exportAllVaultFiles(exportDir, { onProgress: (p) => exportProgress.push({ ...p }) });
    assert.strictEqual(expAll.cancelled, false);
    assert.strictEqual(expAll.errors.length, 0, `export errors: ${JSON.stringify(expAll.errors)}`);
    assert.strictEqual(expAll.exported.length, 5);
    assert(exportProgress.length >= 2);
    assert(exportProgress.every((p) => p.processedBytes <= p.totalBytes), 'export processed bytes never exceeds total');
    assert(exportProgress.every((p, i) => i === 0 || p.processedBytes >= exportProgress[i - 1].processedBytes), 'export processed bytes monotonic');
    assert.strictEqual(exportProgress[exportProgress.length - 1].processedBytes, exportProgress[0].totalBytes, 'export final progress equals total');
    assert((await fsp.readFile(path.join(exportDir, 'My Game', 'README.md'))).equals(data.readme));
    assert((await fsp.readFile(path.join(exportDir, 'My Game', 'bin', 'game.exe'))).equals(data.exe));
    assert((await fsp.readFile(path.join(exportDir, 'My Game', 'config', 'settings', 'game.ini'))).equals(data.nested));
    assert((await fsp.readFile(path.join(exportDir, 'My Game', 'assets', 'deep', 'raw.bin'))).equals(data.deep));
    assert((await fsp.readFile(path.join(exportDir, 'single 文档.txt'))).equals(Buffer.from('single file')));
    assert.strictEqual(await exists(path.join(exportDir, 'My Game', 'empty-folder')), false);

    
    const expAgain = await ws.exportAllVaultFiles(exportDir);
    assert.strictEqual(expAgain.exported.length, 0);
    assert.strictEqual(expAgain.errors.length, 5);
    assert(expAgain.errors.every((e) => e.code === 'exists'));

    console.log('--- duplicate import paths get numbered, no overwrite ---');
    const resDup = await ws.importVaultFiles([], { folders: [gameDir] });
    assert.strictEqual(resDup.imported.length, 4);
    const dupPaths = resDup.imported.map((e) => e.path).sort();
    assert(dupPaths.includes('My Game/README (2).md'), `dup rename path: ${dupPaths.join(', ')}`);
    assert(dupPaths.includes('My Game/bin/game (2).exe'));

    console.log('--- cancel during import cleans temp/partial blob ---');
    const bigPath = path.join(srcRoot, 'big-video.bin');
    const bigData = crypto.randomBytes(6 * 1024 * 1024); 
    await fsp.writeFile(bigPath, bigData);
    let cancelNow = false;
    let firstProgress = false;
    const beforeCancelCount = (await ws.listVaultFiles()).length;
    const cancelledRes = await ws.importVaultFiles([bigPath], {
      isCancelled: () => cancelNow,
      onProgress: (p) => {
        if (!firstProgress && p.processedBytes > 0) {
          firstProgress = true;
          cancelNow = true;
        }
      },
    });
    assert.strictEqual(cancelledRes.cancelled, true);
    assert.strictEqual(cancelledRes.imported.length, 0);
    assert.strictEqual((await ws.listVaultFiles()).length, beforeCancelCount, 'canceled import not indexed');
    const filesDirEntries = await fsp.readdir(path.join(ws.root, '.inkwell', 'files'));
    assert(!filesDirEntries.some((n) => n.startsWith('.tmp-')), 'no temp left after cancel');

    console.log('--- cancel during single export preserves no partial plaintext ---');
    const okBig = await ws.importVaultFiles([bigPath]);
    assert.strictEqual(okBig.imported.length, 1);
    const bigEntry = okBig.imported[0];
    const cancelTarget = path.join(base, 'cancel-out', 'big-copy.bin');
    await fsp.mkdir(path.dirname(cancelTarget), { recursive: true });
    let exportCancel = false;
    let exportStarted = false;
    let cancelExportErr = null;
    try {
      await ws.exportVaultFile(bigEntry.id, cancelTarget, {
        isCancelled: () => exportCancel,
        onProgress: () => {
          if (!exportStarted) {
            exportStarted = true;
            exportCancel = true;
          }
        },
      });
    } catch (err) {
      cancelExportErr = err;
    }
    assert(cancelExportErr && cancelExportErr.code === 'cancelled', 'single export canceled with cancelled code');
    assert.strictEqual(await exists(cancelTarget), false, 'no target written on cancel');
    assert(!(await fsp.readdir(path.dirname(cancelTarget))).some((n) => n.startsWith('.como-export-')), 'no export temp left');
    
    const okExport = await ws.exportVaultFile(bigEntry.id, cancelTarget, { overwrite: true });
    assert.strictEqual(okExport.ok, true);
    assert((await fsp.readFile(cancelTarget)).equals(bigData));

    console.log('--- private file-only vault (no chapters) ---');
    const fileVault = await createProject({
      mode: 'vault',
      parentPath: vaultParent,
      name: '私人文件箱',
      password,
      fileOnly: true,
    });
    const state = fileVault.getPublicState();
    assert.strictEqual(state.type, 'vault');
    assert.strictEqual(state.fileOnly, true);
    assert.strictEqual(Object.keys(state.docs).length, 0, 'file-only vault has no sample chapters');
    assert.strictEqual(state.volumes.length, 0);
    await fileVault.importVaultFiles([], { folders: [gameDir] });
    assert.strictEqual((await fileVault.listVaultFiles()).length, 4);
    fileVault.lock();
    const reopened = new VaultWorkspace(fileVault.root, null);
    await reopened.unlock(password);
    assert.strictEqual(reopened.getPublicState().fileOnly, true, 'fileOnly persisted across reopen');
    assert.strictEqual((await reopened.listVaultFiles()).length, 4);
    await reopened.exportVaultFile((await reopened.listVaultFiles())[0].id, path.join(base, 'reopen-export.bin'));
    reopened.lock();

    console.log('--- backup includes folder vault files intact ---');
    const backupDir = path.join(base, 'backups');
    await fsp.mkdir(backupDir, { recursive: true });
    const bk = await ws.backupTo(backupDir, { keepGenerations: 2 });
    assert.strictEqual(bk.verified, true);
    assert((await fsp.readdir(path.join(bk.path, '.inkwell', 'files'))).filter((n) => /^vf_/.test(n)).length >= 5);

    console.log('ALL VAULT FILES FOLDER/CANCEL TESTS PASSED');
  } finally {
    try { ws.lock(); } catch (_) {  }
    for (let i = 0; i < 8; i += 1) {
      try { await fsp.rm(base, { recursive: true, force: true }); break; } catch (_) { await new Promise((r) => setTimeout(r, 250)); }
    }
  }
}

main().catch((err) => {
  console.error('VAULT FILES FOLDER/CANCEL TESTS FAILED', err);
  process.exit(1);
});
