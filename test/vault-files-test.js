'use strict';



const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const { createProject, VaultWorkspace } = require('../main/workspace');
const vaultFiles = require('../main/vault-files');
const vaultCrypto = require('../main/crypto');

function tmpDir(name) {
  return path.join(os.tmpdir(), `como-vault-files-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`);
}

async function removeDir(dir) {
  for (let i = 0; i < 10; i += 1) {
    try {
      await fsp.rm(dir, { recursive: true, force: true });
      return;
    } catch (_) {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

async function walkFiles(root) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  await walk(root);
  return out;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function writeSource(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, data);
  return file;
}

async function main() {
  const base = tmpDir('main');
  const srcDir = path.join(base, 'src');
  const outDir = path.join(base, 'out');
  const vaultParent = path.join(base, 'vaults');
  const backupParent = path.join(base, 'backups');
  await fsp.mkdir(srcDir, { recursive: true });
  await fsp.mkdir(outDir, { recursive: true });
  await fsp.mkdir(vaultParent, { recursive: true });
  await fsp.mkdir(backupParent, { recursive: true });
  const password = 'correct horse battery';
  try {
    console.log('--- create vault & source files ---');
    const sanitizedBidi = vaultFiles.safeDisplayName('发票\u202Egnp.exe');
    assert(!/[\u202a-\u202e]/.test(sanitizedBidi), 'bidi override controls stripped from display name');
    assert(sanitizedBidi.endsWith('.exe'), 'real extension preserved for user inspection');
    const ws = await createProject({ mode: 'vault', parentPath: vaultParent, name: '文件保险箱', password });
    const root = ws.root;
    const docsBefore = JSON.stringify(
      Object.entries(ws.manifest.docs)
        .map(([id, doc]) => [id, { path: doc.path, title: doc.title, type: doc.type }])
        .sort()
    );
    const sourceText = Buffer.from('# 随手记\n\n这一份只是作为一个普通文件原样加密保存，不应出现在文档树。\nUNIQUE-TEXT-MARKER-771\n', 'utf8');
    const sourceBin = crypto.randomBytes(700 * 1024 + 123); 
    sourceBin.write('BIN-MARKER-START', 0, 'utf8');
    const sourceEmpty = Buffer.alloc(0);
    const sourceImage = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const files = {
      text: await writeSource(path.join(srcDir, '随手记.md'), sourceText),
      bin: await writeSource(path.join(srcDir, '资料包.dat'), sourceBin),
      empty: await writeSource(path.join(srcDir, '空文件'), sourceEmpty),
      image: await writeSource(path.join(srcDir, '图 片:非法?名.png'), sourceImage),
      bidi: await writeSource(path.join(srcDir, '发票\u202Egnp.exe'), Buffer.from('bidi-name')),
    };

    const result1 = await ws.importVaultFiles([files.text, files.bin, files.empty, files.image]);
    assert.strictEqual(result1.errors.length, 0, `import errors: ${JSON.stringify(result1.errors)}`);
    assert.strictEqual(result1.imported.length, 4);
    const byName = Object.fromEntries(result1.imported.map((e) => [e.name, e]));
    assert(byName['随手记.md'], 'text stored');
    assert(byName['资料包.dat'], 'binary stored');
    assert(byName['空文件'], 'empty file stored');
    const sanitizedImage = Object.keys(byName).find((name) => name.startsWith('图 片_非法_名'));
    assert(sanitizedImage && sanitizedImage.endsWith('.png'), `image name sanitized: ${Object.keys(byName)}`);
    assert.strictEqual(byName['随手记.md'].category, 'text');
    assert.strictEqual(byName['资料包.dat'].category, 'other');
    assert.strictEqual(byName[sanitizedImage].category, 'image');
    assert.strictEqual(byName['随手记.md'].size, sourceText.length);
    assert.strictEqual(byName['资料包.dat'].size, sourceBin.length);
    assert.strictEqual(byName['空文件'].size, 0);

    console.log('--- import isolation from docs tree & disk plaintext scan ---');
    const docsAfter = JSON.stringify(
      Object.entries(ws.manifest.docs)
        .map(([id, doc]) => [id, { path: doc.path, title: doc.title, type: doc.type }])
        .sort()
    );
    assert.strictEqual(docsAfter, docsBefore, 'arbitrary files never enter document manifest');
    assert(!JSON.stringify(ws.manifest).includes('UNIQUE-TEXT-MARKER-771'), 'manifest has no file content');
    const allFiles = await walkFiles(root);
    for (const file of allFiles) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      assert(
        rel === '.inkwell/vault.json' || rel.endsWith('.enc'),
        `vault only holds opaque ciphertext/index: ${rel}`
      );
      const data = await fsp.readFile(file);
      for (const marker of ['UNIQUE-TEXT-MARKER-771', '随手记', '资料包', '图 片', 'BIN-MARKER-START']) {
        assert(!data.includes(Buffer.from(marker, 'utf8')), `plaintext/name leaked (${marker}) in ${rel}`);
      }
    }
    const blobFiles = allFiles.filter((f) => f.includes(`${path.sep}files${path.sep}vf_`));
    assert.strictEqual(blobFiles.length, 4, '4 encrypted blob objects');
    assert(blobFiles.every((f) => /vf_[a-f0-9]{24}\.enc$/.test(path.basename(f))), 'blob names are random ids');
    assert(fs.existsSync(vaultFiles.__test.indexFile(root)), 'encrypted index exists');
    const indexRaw = await fsp.readFile(vaultFiles.__test.indexFile(root), 'utf8');
    const indexEnvelope = JSON.parse(indexRaw);
    assert(indexEnvelope.iv && indexEnvelope.tag && indexEnvelope.data, 'index is an AEAD envelope');
    assert(!indexRaw.includes('随手记') && !indexRaw.includes('UNIQUE-TEXT'), 'index names not plaintext');
    const filesDirEntries = await fsp.readdir(path.join(root, '.inkwell', 'files'));
    assert(!filesDirEntries.some((n) => n.startsWith('.tmp-')), 'no leftover temp files');

    
    const dup = await ws.importVaultFiles([files.text]);
    assert.strictEqual(dup.imported.length, 1);
    assert.strictEqual(dup.imported[0].name, '随手记 (2).md', 'duplicate display name numbered');

    console.log('--- list / export roundtrip / target checks ---');
    const listed = await ws.listVaultFiles();
    assert.strictEqual(listed.length, 5);
    assert(listed.every((e) => e.id && e.sha256 && e.addedAt), 'list metadata complete');
    const exportText = path.join(outDir, '导出-随记.txt');
    const exp1 = await ws.exportVaultFile(byName['随手记.md'].id, exportText);
    assert.strictEqual(exp1.ok, true);
    assert((await fsp.readFile(exportText)).equals(sourceText), 'text export byte-identical');

    const exportBin = path.join(outDir, '导出-资料包.dat');
    const exp2 = await ws.exportVaultFile(byName['资料包.dat'].id, exportBin);
    assert.strictEqual(exp2.size, sourceBin.length);
    assert((await fsp.readFile(exportBin)).equals(sourceBin), 'multi-chunk binary export byte-identical');

    const exportEmpty = path.join(outDir, '导出-空');
    await ws.exportVaultFile(byName['空文件'].id, exportEmpty);
    assert.strictEqual((await fsp.readFile(exportEmpty)).length, 0, 'empty file export');

    
    let existsErr = null;
    try {
      await ws.exportVaultFile(byName['随手记.md'].id, exportText);
    } catch (err) {
      existsErr = err;
    }
    assert(existsErr && existsErr.code === 'exists', 'existing target rejected without overwrite');
    await ws.exportVaultFile(byName['随手记.md'].id, exportText, { overwrite: true });
    assert((await fsp.readFile(exportText)).equals(sourceText));

    
    let insideErr = null;
    try {
      await ws.exportVaultFile(byName['随手记.md'].id, path.join(root, 'plain.txt'));
    } catch (err) {
      insideErr = err;
    }
    assert(insideErr && insideErr.code === 'target-inside-vault', 'cannot export plaintext into vault');
    assert(!fs.existsSync(path.join(root, 'plain.txt')), 'no plaintext left in vault');

    
    await assert.rejects(() => ws.exportVaultFile('../evil', exportText), (e) => e.code === 'invalid-id');

    
    const linkDir = path.join(base, 'outside-junction');
    try {
      await fsp.symlink(root, linkDir, 'junction');
      await assert.rejects(
        () => ws.exportVaultFile(byName['随手记.md'].id, path.join(linkDir, 'leaked.txt')),
        (e) => e.code === 'target-inside-vault',
        'junction into vault rejected'
      );
      assert(!fs.existsSync(path.join(root, 'leaked.txt')), 'no plaintext written via junction');
    } catch (err) {
      if (!err || (err.code !== 'EPERM' && err.code !== 'EACCES' && err.code !== 'EEXIST')) throw err;
    } finally {
      try {
        await fsp.unlink(linkDir);
      } catch (_) {
        
      }
    }

    console.log('--- tamper / truncate / swap / corruption fail-closed ---');
    const blobId = byName['资料包.dat'].id;
    const blobPath = vaultFiles.__test.blobFile(root, blobId);
    const originalBlob = await fsp.readFile(blobPath);
    const tamperedPath = path.join(outDir, 'tampered-out.dat');
    const tampered = Buffer.from(originalBlob);
    tampered[tampered.length - 5] ^= 0xff;
    await fsp.writeFile(blobPath, tampered);
    let tamperErr = null;
    try {
      await ws.exportVaultFile(blobId, tamperedPath);
    } catch (err) {
      tamperErr = err;
    }
    assert(tamperErr && tamperErr.code === 'vault-file-corrupt', 'tampered ciphertext rejected');
    assert(!fs.existsSync(tamperedPath), 'no partial plaintext on tamper');
    assert(
      !(await fsp.readdir(outDir)).some((n) => n.includes('.como-plain-')),
      'no temp plaintext left on tamper'
    );

    
    await fsp.writeFile(blobPath, originalBlob.subarray(0, originalBlob.length - 20));
    await assert.rejects(
      () => ws.exportVaultFile(blobId, tamperedPath),
      (e) => e.code === 'vault-file-corrupt',
      'truncated blob rejected'
    );
    
    await fsp.writeFile(blobPath, Buffer.concat([originalBlob, Buffer.from([1, 2, 3, 4])]));
    await assert.rejects(
      () => ws.exportVaultFile(blobId, tamperedPath),
      (e) => e.code === 'vault-file-corrupt',
      'appended blob rejected'
    );
    
    const badMagic = Buffer.from(originalBlob);
    badMagic[0] ^= 0xff;
    await fsp.writeFile(blobPath, badMagic);
    await assert.rejects(
      () => ws.exportVaultFile(blobId, tamperedPath),
      (e) => e.code === 'vault-file-corrupt',
      'bad magic rejected'
    );

    
    const otherBlobPath = vaultFiles.__test.blobFile(root, byName['随手记.md'].id);
    const otherBlob = await fsp.readFile(otherBlobPath);
    await fsp.writeFile(blobPath, otherBlob);
    await assert.rejects(
      () => ws.exportVaultFile(blobId, tamperedPath),
      (e) => e.code === 'vault-file-corrupt',
      'swapped blob rejected'
    );
    await fsp.writeFile(blobPath, originalBlob);
    await ws.exportVaultFile(blobId, path.join(outDir, 'recovered.dat'));
    assert((await fsp.readFile(path.join(outDir, 'recovered.dat'))).equals(sourceBin), 'restored blob exports');

    
    const indexPath = vaultFiles.__test.indexFile(root);
    const originalIndex = await fsp.readFile(indexPath);
    const brokenIndex = Buffer.from(originalIndex);
    brokenIndex[brokenIndex.length - 1] ^= 0xff;
    await fsp.writeFile(indexPath, brokenIndex);
    await assert.rejects(() => ws.listVaultFiles(), (e) => e.code === 'vault-files-corrupt');
    await assert.rejects(() => ws.importVaultFiles([files.text]), (e) => e.code === 'vault-files-corrupt');
    await fsp.writeFile(indexPath, Buffer.from('not-json'));
    await assert.rejects(() => ws.listVaultFiles(), (e) => e.code === 'vault-files-corrupt');
    
    await fsp.unlink(indexPath);
    await assert.rejects(
      () => ws.listVaultFiles(),
      (e) => e.code === 'vault-files-corrupt',
      'missing index with blobs fails closed'
    );
    await assert.rejects(
      () => ws.importVaultFiles([files.text]),
      (e) => e.code === 'vault-files-corrupt',
      'import refuses to overwrite missing index while blobs exist'
    );
    assert(
      (await fsp.readdir(path.join(root, '.inkwell', 'files'))).some((n) => /^vf_/.test(n)),
      'blobs kept when index is missing'
    );
    await fsp.writeFile(indexPath, originalIndex);

    console.log('--- remove / prune orphans / batch errors ---');
    const listedBeforeRemove = await ws.listVaultFiles();
    const removeTarget = listedBeforeRemove.find((f) => f.name === '随手记 (2).md');
    const removeBlob = vaultFiles.__test.blobFile(root, removeTarget.id);
    const removed = await ws.removeVaultFile(removeTarget.id);
    assert.strictEqual(removed.ok, true);
    assert(!fs.existsSync(removeBlob), 'blob deleted on remove');
    assert((await ws.listVaultFiles()).length === listedBeforeRemove.length - 1);
    await assert.rejects(() => ws.removeVaultFile(removeTarget.id), (e) => e.code === 'not-found');

    const orphanPath = path.join(root, '.inkwell', 'files', `vf_${'a'.repeat(24)}.enc`);
    await fsp.writeFile(orphanPath, Buffer.from('orphan'));
    const pruned = await ws.pruneOrphanVaultFiles();
    assert(pruned.removed >= 1, 'orphan pruned');
    assert(!fs.existsSync(orphanPath), 'orphan blob removed');

    
    const mixed = await ws.importVaultFiles([files.text, srcDir, path.join(root, 'vault.json'), path.join(root, '.inkwell', 'vault.json')]);
    assert.strictEqual(mixed.imported.length, 1, 'valid file in mixed batch imported');
    assert.strictEqual(mixed.errors.length, 3, 'invalid entries reported');
    assert(mixed.errors.some((e) => e.code === 'inside-vault'), 'inside-vault rejected');
    assert(mixed.errors.some((e) => e.code === 'not-file'), 'directory rejected');
    assert(mixed.errors[0].name && !String(mixed.errors[0].name).includes(path.sep), 'error keeps basename only');
    assert(
      !JSON.stringify(mixed.errors).includes(root.replace(/\\/g, '\\\\')),
      'errors do not expose full source path'
    );
    let emptyErr = null;
    try {
      await ws.importVaultFiles([]);
    } catch (err) {
      emptyErr = err;
    }
    assert(emptyErr && emptyErr.code === 'no-files', 'empty import rejected');

    console.log('--- read-only unlocked access ---');
    const ro = new VaultWorkspace(root, null);
    await ro.unlock(password, { readOnly: true });
    const roList = await ro.listVaultFiles();
    assert.strictEqual(roList.length, (await ws.listVaultFiles()).length);
    const roExport = path.join(outDir, 'ro-export.bin');
    const byIdAfter = roList.find((f) => f.name === '资料包.dat');
    await ro.exportVaultFile(byIdAfter.id, roExport);
    assert((await fsp.readFile(roExport)).equals(sourceBin), 'read-only unlocked can export');
    let roImportErr = null;
    try {
      await ro.importVaultFiles([files.text]);
    } catch (err) {
      roImportErr = err;
    }
    assert(roImportErr && /只读/.test(roImportErr.message), 'read-only cannot import');
    let roRemoveErr = null;
    try {
      await ro.removeVaultFile(byIdAfter.id);
    } catch (err) {
      roRemoveErr = err;
    }
    assert(roRemoveErr && /只读/.test(roRemoveErr.message), 'read-only cannot remove');
    ro.lock();

    console.log('--- concurrent imports serialize ---');
    const c1 = await writeSource(path.join(srcDir, '并发-A.txt'), Buffer.from('concurrent A'.repeat(2000)));
    const c2 = await writeSource(path.join(srcDir, '并发-B.txt'), Buffer.from('concurrent B'.repeat(2000)));
    const [pa, pb] = await Promise.all([ws.importVaultFiles([c1]), ws.importVaultFiles([c2])]);
    assert.strictEqual(pa.imported.length, 1, 'concurrent A imported');
    assert.strictEqual(pb.imported.length, 1, 'concurrent B imported');
    const afterConcurrent = await ws.listVaultFiles();
    assert(afterConcurrent.some((f) => f.name === '并发-A.txt'), 'A persists in index');
    assert(afterConcurrent.some((f) => f.name === '并发-B.txt'), 'B persists in index');
    assert(
      !afterConcurrent.some((f) => f.missing),
      'no concurrent import leaves missing blob'
    );

    console.log('--- backup / restore compatibility ---');
    const backup = await ws.backupTo(backupParent);
    assert.strictEqual(backup.verified, true, 'backup with vault files verifies');
    const backupService = require('../main/backup');
    
    const fakeMeta = path.join(backup.path, '.inkwell', 'backup-meta.json');
    await fsp.writeFile(
      fakeMeta,
      JSON.stringify({ format: 'inkwell-backup', version: 2, projectId: 'attacker', type: 'vault', files: [] })
    );
    const checkWithFakeMeta = await backupService.verifyBackup(backup.path, { password });
    assert.strictEqual(checkWithFakeMeta.ok, true, 'authentic encrypted meta still used');
    assert(checkWithFakeMeta.checked > 0, 'real meta files counted');
    const injected = path.join(backup.path, '.inkwell', 'injected-unlisted.txt');
    await fsp.writeFile(injected, 'unlisted');
    const checkInjected = await backupService.verifyBackup(backup.path, { password });
    assert.strictEqual(checkInjected.ok, false, 'unlisted injected file detected');
    assert(checkInjected.errors.some((e) => e.includes('未登记文件')), 'unlisted error reported');
    await fsp.unlink(injected);
    await fsp.unlink(fakeMeta);
    const backupFiles = await walkFiles(backup.path);
    assert(backupFiles.some((f) => f.includes(`${path.sep}files${path.sep}index.enc`)), 'backup has index');
    assert(backupFiles.some((f) => /files[\\/]vf_[a-f0-9]{24}\.enc$/.test(f)), 'backup has blobs');
    const restored = await backupService.restoreBackupTo(backup.path, {
      targetParent: path.join(base, 'restored'),
      name: '恢复的文件保险箱',
      password,
    });
    const rw = new VaultWorkspace(restored.path, null);
    await rw.unlock(password);
    const restoredList = await rw.listVaultFiles();
    assert.strictEqual(restoredList.length, (await ws.listVaultFiles()).length, 'restored index intact');
    const restoredBin = restoredList.find((f) => f.name === '资料包.dat');
    const restoredOut = path.join(outDir, 'restored-bin.dat');
    await rw.exportVaultFile(restoredBin.id, restoredOut);
    assert((await fsp.readFile(restoredOut)).equals(sourceBin), 'restored blob decrypts byte-identical');
    
    const backupBlob = await fsp.readFile(vaultFiles.__test.blobFile(restored.path, restoredBin.id));
    const goodRestoredBlob = Buffer.from(backupBlob);
    const tamperedRestoredBlob = Buffer.from(backupBlob);
    tamperedRestoredBlob[Math.floor(tamperedRestoredBlob.length / 2)] ^= 0xff;
    await fsp.writeFile(vaultFiles.__test.blobFile(restored.path, restoredBin.id), tamperedRestoredBlob);
    const rw2 = new VaultWorkspace(restored.path, null);
    await rw2.unlock(password);
    await assert.rejects(
      () => rw2.exportVaultFile(restoredBin.id, path.join(outDir, 'tampered-restored.dat')),
      (e) => e.code === 'vault-file-corrupt'
    );
    rw2.lock();
    await fsp.writeFile(vaultFiles.__test.blobFile(restored.path, restoredBin.id), goodRestoredBlob);
    rw.lock();

    
    ws.lock();
    assert.strictEqual(ws.keyHandle, null, 'handle cleared on lock');
    const reopened = new VaultWorkspace(root, null);
    await reopened.unlock(password);
    assert((await reopened.listVaultFiles()).length === restoredList.length, 'reopened vault lists files');
    reopened.lock();

    console.log('ALL VAULT FILES TESTS PASSED');
  } finally {
    await removeDir(base);
  }
}

main().catch((err) => {
  console.error('VAULT FILES TESTS FAILED', err);
  process.exit(1);
});
