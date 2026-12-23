'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const vaultCrypto = require('./crypto');
const { getKeyBroker } = require('./key-broker');
const { safeFileStem, formatTimestamp, atomicWriteFile } = require('./util');

const META_REL = '.inkwell/backup-meta.json';
const META_ENC_REL = '.inkwell/backup-meta.enc';
const META_VERSION = 2;
const META_AAD = 'backup-meta';

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function hashBuffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function walkFiles(root, rel = '', out = []) {
  let entries;
  try {
    entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await walkFiles(root, next, out);
    else if (entry.isFile()) out.push(next);
  }
  return out;
}

function skipBackupPath(rel) {
  if (!rel) return false;
  if (rel === '.inkwell/trash' || rel.startsWith('.inkwell/trash/')) return true;
  if (rel === '.inkwell/recovery' || rel.startsWith('.inkwell/recovery/')) return true;
  if (rel === '.inkwell/backups' || rel.startsWith('.inkwell/backups/')) return true;
  
  if (rel === '.inkwell/README.txt') return true;
  if (rel === META_REL) return true;
  if (rel === META_ENC_REL) return true;
  
  
  if (rel.split('/').some((part) => /\.\d+\.[0-9a-f]{8}\.tmp$/i.test(part))) return true;
  if (rel.startsWith('.inkwell/') && rel.split('/').some((part) => part.startsWith('.tmp-'))) return true;
  return false;
}

async function readBackupMeta(dir, options = {}) {
  const type =
    options.type ||
    (fs.existsSync(path.join(dir, '.inkwell', 'vault.json'))
      ? 'vault'
      : fs.existsSync(path.join(dir, '.inkwell', 'project.json'))
        ? 'normal'
        : null);
  
  if (type !== 'vault') {
    try {
      const raw = JSON.parse(await fsp.readFile(path.join(dir, META_REL), 'utf8'));
      if (raw && raw.format === 'inkwell-backup') return raw;
    } catch (_) {
      
    }
  }
  try {
    const envelope = JSON.parse(await fsp.readFile(path.join(dir, META_ENC_REL), 'utf8'));
    const broker = options.broker || getKeyBroker();
    let keyHandle = options.keyHandle || null;
    let tempHandle = null;
    if (!keyHandle && options.password) {
      const header =
        options.header || JSON.parse(await fsp.readFile(path.join(dir, '.inkwell', 'vault.json'), 'utf8'));
      keyHandle = await broker.unlockHeader(options.password, header);
      tempHandle = keyHandle;
    }
    if (!keyHandle) return null;
    try {
      const raw = await broker.decryptJson(keyHandle, envelope, META_AAD);
      return raw && raw.format === 'inkwell-backup' ? raw : null;
    } finally {
      if (tempHandle) await broker.destroy(tempHandle).catch(() => {});
    }
  } catch (_) {
    return null;
  }
}

async function writeBackupMeta(dir, meta, workspace) {
  if (workspace?.type === 'vault') {
    const broker = workspace.broker || getKeyBroker();
    if (!workspace.keyHandle) throw new Error('保险箱已锁定');
    const envelope = await broker.encryptJson(workspace.keyHandle, meta, META_AAD);
    await atomicWriteFile(path.join(dir, META_ENC_REL), JSON.stringify(envelope));
    try {
      await fsp.unlink(path.join(dir, META_REL));
    } catch (_) {
      
    }
    return;
  }
  await atomicWriteFile(path.join(dir, META_REL), JSON.stringify(meta, null, 2));
}

function detectType(dir) {
  if (fs.existsSync(path.join(dir, '.inkwell', 'vault.json'))) return 'vault';
  if (fs.existsSync(path.join(dir, '.inkwell', 'project.json'))) return 'normal';
  return null;
}

async function isWorkspaceDir(dir) {
  try {
    return Boolean(detectType(dir));
  } catch (_) {
    return false;
  }
}

async function listBackupDirs(parentDir) {
  let entries = [];
  try {
    entries = await fsp.readdir(parentDir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  const dirs = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') && !entry.name.startsWith('.inkwell-overwrite-')) continue;
    const dir = path.join(parentDir, entry.name);
    if (await isWorkspaceDir(dir)) dirs.push(dir);
  }
  return dirs;
}

async function latestGeneration(parentDir, projectId, type, options = {}) {
  const dirs = await listBackupDirs(parentDir);
  let best = null;
  for (const dir of dirs) {
    const meta = await readBackupMeta(dir, options);
    if (!meta || meta.projectId !== projectId || meta.type !== type) continue;
    if (!best || String(meta.createdAt) > String(best.meta.createdAt)) best = { dir, meta };
  }
  return best;
}

async function copyOrLink(source, target, reuse) {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  if (reuse && fs.existsSync(reuse)) {
    try {
      await fsp.link(reuse, target);
      return 'linked';
    } catch (_) {
      
    }
  }
  await fsp.copyFile(source, target);
  return 'copied';
}

async function publicBackupItem(dir, options = {}) {
  const meta = await readBackupMeta(dir, options);
  const type = meta?.type || detectType(dir);
  let totalBytes = Number(meta?.totalBytes) || 0;
  if (!totalBytes) {
    try {
      for (const rel of await walkFiles(dir)) {
        totalBytes += (await fsp.stat(path.join(dir, rel))).size;
      }
    } catch (_) {
      totalBytes = 0;
    }
  }
  const createdAt = meta?.createdAt || '';
  const ageMs = createdAt ? Date.now() - Date.parse(createdAt) : 0;
  const name = path.basename(dir);
  return {
    path: dir,
    name,
    type: type || 'unknown',
    title: meta?.projectTitle || (type === 'vault' ? '加密保险箱备份' : name),
    createdAt,
    ageDays: Number.isFinite(ageMs) ? Math.max(0, Math.floor(ageMs / 86400000)) : 0,
    totalBytes,
    docCount: Number(meta?.docCount) || 0,
    assetCount: Number(meta?.assetCount) || 0,
    status: meta?.lastVerifyStatus || 'unverified',
    verifiedAt: meta?.lastVerifiedAt || '',
    generation: Number(meta?.generation) || 0,
    projectId: meta?.projectId || '',
    legacy: !meta,
    encryptedMeta: !meta && type === 'vault',
  };
}

async function createBackup(workspace, parentDir, options = {}) {
  if (!workspace || !workspace.root) throw new Error('没有打开的工作区');
  if (workspace.readOnly) throw new Error('只读备份不能再次备份');
  if (!parentDir) throw new Error('请选择备份保存位置');
  const parentResolved = path.resolve(parentDir);
  const inside = path.relative(path.resolve(workspace.root), parentResolved);
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) {
    throw new Error('备份不能写进工作区内部，请选择工作区外的目录');
  }
  await fsp.mkdir(parentResolved, { recursive: true });
  const keep = Math.max(1, Math.min(100, Number(options.keepGenerations) || 3));
  const stamp = formatTimestamp(new Date());
  const safeName = safeFileStem(workspace.manifest.title || path.basename(workspace.root));
  const prefix = workspace.type === 'vault' ? '保险箱备份' : `${safeName}-备份`;
  let target = path.join(parentDir, `${prefix}-${stamp}`);
  let n = 2;
  while (fs.existsSync(target)) {
    target = path.join(parentDir, `${prefix}-${stamp}-${n}`);
    n += 1;
  }
  const temp = path.join(parentDir, `.${prefix}-backup-tmp-${crypto.randomBytes(5).toString('hex')}`);
  const broker = workspace.broker || getKeyBroker();
  const previous = await latestGeneration(parentDir, workspace.manifest.id, workspace.type, {
    broker,
    keyHandle: workspace.keyHandle,
    header: workspace.header,
  });
  const previousMeta = previous?.meta || null;
  const previousMap = new Map(
    (previousMeta?.files || []).map((file) => [file.path, file])
  );
  const files = [];
  let copied = 0;
  let linked = 0;
  let bytesCopied = 0;
  try {
    await fsp.mkdir(temp, { recursive: true });
    const all = await walkFiles(workspace.root);
    const items = all.map((rel) => ({
      rel,
      source: path.join(workspace.root, ...rel.split('/')),
    }));
    
    if (workspace.externalMeta && workspace.metaDir) {
      for (const rel of await walkFiles(workspace.metaDir)) {
        const targetRel = `.inkwell/${rel}`;
        if (skipBackupPath(targetRel)) continue;
        items.push({ rel: targetRel, source: path.join(workspace.metaDir, ...rel.split('/')) });
      }
    }
    for (const { rel, source } of items) {
      if (skipBackupPath(rel)) continue;
      if (workspace.type === 'vault' && rel === '.inkwell/manifest.enc') continue;
      const stat = await fsp.stat(source);
      const prev = previousMap.get(rel);
      let mode = 'copied';
      let hash = '';
      if (
        prev &&
        Number(prev.size) === stat.size &&
        Math.abs(Number(prev.mtimeMs) - stat.mtimeMs) <= 2 &&
        fs.existsSync(path.join(previous.dir, ...rel.split('/')))
      ) {
        mode = await copyOrLink(source, path.join(temp, ...rel.split('/')), path.join(previous.dir, ...rel.split('/')));
        hash = prev.hash || '';
        if (mode === 'linked') linked += 1;
        else {
          copied += 1;
          bytesCopied += stat.size;
        }
      } else {
        mode = await copyOrLink(source, path.join(temp, ...rel.split('/')), null);
        copied += 1;
        bytesCopied += stat.size;
        hash = await hashFile(source);
      }
      files.push({
        path: rel,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        hash,
        mode,
      });
    }
    if (workspace.type === 'vault') {
      if (!workspace.keyHandle || !workspace.manifest) throw new Error('保险箱已锁定');
      const cleanManifest = JSON.parse(JSON.stringify(workspace.manifest));
      cleanManifest.trash = [];
      const envelope = await broker.encryptJson(
        workspace.keyHandle,
        cleanManifest,
        `manifest:${workspace.header?.vaultId || workspace.root}`
      );
      const manifestBuffer = Buffer.from(JSON.stringify(envelope), 'utf8');
      await fsp.mkdir(path.join(temp, '.inkwell'), { recursive: true });
      await fsp.writeFile(path.join(temp, '.inkwell', 'manifest.enc'), manifestBuffer);
      const stat = await fsp.stat(path.join(temp, '.inkwell', 'manifest.enc'));
      files.push({
        path: '.inkwell/manifest.enc',
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        hash: await hashBuffer(manifestBuffer),
        mode: 'copied',
      });
      copied += 1;
      bytesCopied += manifestBuffer.length;
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    const meta = {
      format: 'inkwell-backup',
      version: META_VERSION,
      projectId: workspace.manifest.id,
      projectTitle: workspace.manifest.title,
      type: workspace.type,
      sourceRoot: workspace.root,
      appVersion: require('../package.json').version,
      createdAt: new Date().toISOString(),
      generation: (Number(previousMeta?.generation) || 0) + 1,
      docCount: Object.keys(workspace.manifest.docs || {}).length,
      assetCount: (workspace.manifest.assets || []).length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
      files,
      incremental: { copied, linked, bytesCopied, previous: previous?.dir || null },
      lastVerifyStatus: 'unverified',
      lastVerifiedAt: '',
    };
    await writeBackupMeta(temp, meta, workspace);
    
    const check = await verifyBackup(temp, {
      broker,
      keyHandle: workspace.keyHandle,
      type: workspace.type,
      header: workspace.header,
    });
    if (!check.ok) throw new Error(`备份自检失败：${check.errors[0] || '未知错误'}`);
    await fsp.rename(temp, target);
    meta.lastVerifyStatus = 'ok';
    meta.lastVerifiedAt = new Date().toISOString();
    
    try {
      await writeBackupMeta(target, meta, workspace);
    } catch (_) {
      
    }
    const cleanup = [];
    try {
      const dirs = await listBackupDirs(parentDir);
      const generations = [];
      for (const dir of dirs) {
        const item = await readBackupMeta(dir, { broker, keyHandle: workspace.keyHandle, header: workspace.header });
        if (item && item.projectId === workspace.manifest.id && item.type === workspace.type) {
          generations.push({ dir, createdAt: String(item.createdAt || '') });
        }
      }
      generations.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      for (const old of generations.slice(keep)) {
        if (path.resolve(old.dir) === path.resolve(target)) continue;
        try {
          await fsp.rm(old.dir, { recursive: true, force: true });
        } catch (err) {
          cleanup.push(`${old.dir}: ${err.message}`);
        }
      }
    } catch (err) {
      cleanup.push(err.message);
    }
    workspace.manifest.lastBackupAt = new Date().toISOString();
    await workspace.saveManifest();
    return {
      path: target,
      files: files.length,
      meta,
      verified: true,
      plaintext: workspace.type === 'normal',
      incremental: meta.incremental,
      cleanupWarnings: cleanup,
    };
  } catch (err) {
    try {
      await fsp.rm(temp, { recursive: true, force: true });
    } catch (_) {
      
    }
    throw err;
  }
}

async function verifyBackup(backupDir, options = {}) {
  const resolved = path.resolve(backupDir);
  const type = options.type || detectType(resolved);
  if (!type) {
    return { ok: false, status: 'corrupt', type: 'unknown', errors: ['不是墨Co工作区或备份目录'], checked: 0 };
  }
  const broker = options.broker || getKeyBroker();
  let header = options.header || null;
  let keyHandle = options.keyHandle || null;
  let tempHandle = null;
  if (type === 'vault') {
    try {
      header = header || JSON.parse(await fsp.readFile(path.join(resolved, '.inkwell', 'vault.json'), 'utf8'));
      if (!keyHandle && options.password) {
        keyHandle = await broker.unlockHeader(options.password, header);
        tempHandle = keyHandle;
      }
    } catch (err) {
      return {
        ok: false,
        status: 'corrupt',
        type,
        errors: [`保险箱头部无法读取：${err.message}`],
        checked: 0,
      };
    }
    if (!keyHandle) {
      return {
        ok: false,
        status: 'password-required',
        type,
        errors: ['校验保险箱备份需要密码'],
        checked: 0,
      };
    }
  }
  try {
    const meta = await readBackupMeta(resolved, { broker, keyHandle, header });
    const errors = [];
    const hasMetaFile = fs.existsSync(path.join(resolved, META_REL)) || fs.existsSync(path.join(resolved, META_ENC_REL));
    if (hasMetaFile && !meta) {
      errors.push('备份元数据存在但无法读取/解密，可能已损坏或密码不正确');
    }
    let checked = 0;
    const files = meta?.files || [];
    const listedRel = new Set();
    for (const file of files) {
      const rel = String(file?.path || '').replace(/\\/g, '/');
      if (
        !rel ||
        rel.startsWith('/') ||
        /^[A-Za-z]:/.test(rel) ||
        rel.split('/').some((part) => !part || part === '.' || part === '..')
      ) {
        errors.push(`备份元数据包含非法路径：${rel || '(空)'}`);
        continue;
      }
      if (listedRel.has(rel)) {
        errors.push(`备份元数据路径重复：${rel}`);
        continue;
      }
      listedRel.add(rel);
    }
    const metaType = meta?.type || null;
    if (type === 'vault' && !meta) {
      errors.push('保险箱备份缺少加密元数据，拒绝校验通过');
    } else if (meta && metaType && metaType !== type) {
      errors.push(`备份元数据类型不符（${metaType} != ${type}）`);
    }
    if (meta) {
      for (const file of files) {
        const rel = String(file?.path || '').replace(/\\/g, '/');
        const full = path.join(resolved, ...rel.split('/'));
        try {
          const stat = await fsp.stat(full);
          checked += 1;
          if (Number(file.size) >= 0 && stat.size !== Number(file.size)) {
            errors.push(`${rel} 大小不符（${stat.size} != ${file.size}）`);
            continue;
          }
          if (file.hash) {
            const hash = await hashFile(full);
            if (hash !== file.hash) errors.push(`${rel} 校验值不符，可能已被修改`);
          }
        } catch (_) {
          errors.push(`缺少文件：${rel}`);
        }
      }
      
      const actual = (await walkFiles(resolved)).filter((rel) => rel !== META_REL && rel !== META_ENC_REL);
      for (const rel of actual) {
        if (!listedRel.has(rel)) errors.push(`备份包含未登记文件：${rel}`);
      }
    } else if (type !== 'vault') {
      const all = await walkFiles(resolved);
      checked = all.length;
      if (!all.length) errors.push('备份目录为空');
    }
    let manifestPreview = null;
    if (type === 'vault') {
      try {
        const env = JSON.parse(
          await fsp.readFile(path.join(resolved, '.inkwell', 'manifest.enc'), 'utf8')
        );
        const manifest = await broker.decryptJson(
          keyHandle,
          env,
          `manifest:${header.vaultId || path.basename(resolved)}`
        );
        manifestPreview = {
          title: manifest.title,
          docCount: Object.keys(manifest.docs || {}).length,
          projectId: manifest.id,
        };
        if (!meta) {
          errors.push('保险箱备份缺少加密元数据，无法确认文件完整性');
        } else {
          if (meta.projectId !== manifest.id) errors.push('项目清单 ID 与备份元数据不一致');
          for (const docId of Object.keys(manifest.docs || {})) {
            const rel = `.inkwell/docs/${docId}.enc`;
            if (!listedRel.has(rel)) errors.push(`备份元数据未登记文档密文：${rel}`);
          }
          for (const asset of manifest.assets || []) {
            if (!asset || !asset.id) continue;
            const rel = `.inkwell/assets/${asset.id}.enc`;
            if (!listedRel.has(rel)) errors.push(`备份元数据未登记图片密文：${rel}`);
          }
        }
        for (const file of files) {
          if (!file.path.startsWith('.inkwell/') || !file.path.endsWith('.enc')) continue;
          if (file.path === '.inkwell/manifest.enc') continue;
          if (file.path === '.inkwell/recovery.enc') continue;
          if (
            file.path.startsWith('.inkwell/files/') ||
            file.path.startsWith('.inkwell/recovery/') ||
            file.path.startsWith('.inkwell/trash/')
          ) {
            continue;
          }
          const full = path.join(resolved, ...file.path.split('/'));
          const envelope = JSON.parse(await fsp.readFile(full, 'utf8'));
          if (file.path.startsWith('.inkwell/docs/')) {
            const id = path.basename(file.path, '.enc');
            await broker.decryptJson(keyHandle, envelope, `doc:${id}`);
          } else if (file.path.startsWith('.inkwell/versions/')) {
            const parts = file.path.split('/');
            const docId = parts[2];
            const revId = path.basename(parts[3], '.enc');
            await broker.decryptJson(keyHandle, envelope, `rev:${docId}:${revId}`);
          } else if (file.path.startsWith('.inkwell/assets/')) {
            const id = path.basename(file.path, '.enc');
            await broker.decryptBuffer(keyHandle, envelope, `asset:${id}`);
          } else if (file.path.startsWith('.inkwell/sidecar/')) {
            const id = path.basename(file.path, '.enc');
            await broker.decryptJson(keyHandle, envelope, `sidecar:${id}`);
          }
        }
      } catch (err) {
        if (err.code === 'password-required') {
          return {
            ok: false,
            status: 'password-required',
            type,
            errors: [err.message],
            checked,
            meta,
          };
        }
        errors.push(`保险箱解密校验失败：${err.message}`);
      }
    } else {
      try {
        const manifest = JSON.parse(
          await fsp.readFile(path.join(resolved, '.inkwell', 'project.json'), 'utf8')
        );
        manifestPreview = {
          title: manifest.title,
          docCount: Object.keys(manifest.docs || {}).length,
          projectId: manifest.id,
        };
        if (meta && manifest.id !== meta.projectId) {
          errors.push('项目清单 ID 与备份元数据不一致');
        }
      } catch (err) {
        errors.push(`项目清单无法解析：${err.message}`);
      }
    }
    return {
      ok: errors.length === 0,
      status: errors.length ? 'corrupt' : 'ok',
      type,
      checked,
      errors,
      meta,
      manifest: manifestPreview,
      verifiedAt: new Date().toISOString(),
    };
  } finally {
    if (tempHandle) await broker.destroy(tempHandle).catch(() => {});
  }
}

async function scanBackups(targetDir, options = {}) {
  if (!targetDir) return [];
  const dir = path.resolve(targetDir);
  if (await isWorkspaceDir(dir)) return [await publicBackupItem(dir, options)];
  const parents = await listBackupDirs(dir);
  const out = [];
  for (const item of parents) out.push(await publicBackupItem(item, options));
  out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return out;
}

async function restoreBackupTo(backupDir, { targetParent, name, password, keyHandle, broker, header } = {}) {
  if (!targetParent) throw new Error('请选择恢复目标位置');
  const check = await verifyBackup(backupDir, { password, keyHandle, broker, header });
  if (!check.ok) {
    const err = new Error(check.errors[0] || '备份校验未通过，不能恢复');
    err.code = check.status;
    err.details = check.errors;
    throw err;
  }
  const type = check.type;
  const title = check.manifest?.title || path.basename(backupDir);
  const safeName = safeFileStem(name || title);
  await fsp.mkdir(targetParent, { recursive: true });
  const target = path.join(targetParent, safeName);
  if (fs.existsSync(target)) {
    const entries = await fsp.readdir(target);
    if (entries.length) throw new Error('目标目录已存在且不为空，请另选位置或名称');
  }
  const temp = path.join(targetParent, `.${safeName}-restore-tmp-${crypto.randomBytes(4).toString('hex')}`);
  try {
    await fsp.cp(backupDir, temp, {
      recursive: true,
      force: false,
      filter: (src) => {
        const rel = path.relative(backupDir, src).split(path.sep).join('/');
        return rel !== META_REL && rel !== META_ENC_REL;
      },
    });
    if (fs.existsSync(target)) {
      try {
        await fsp.rmdir(target);
      } catch (_) {
        throw new Error('目标目录已存在且不为空，请另选位置或名称');
      }
    }
    await fsp.rename(temp, target);
  } catch (err) {
    try {
      await fsp.rm(temp, { recursive: true, force: true });
    } catch (_) {
      
    }
    throw err;
  }
  return { path: target, type, title };
}

async function overwriteFromBackup(backupDir, currentRoot, { password, keyHandle, broker, header, verified } = {}) {
  const targetRoot = path.resolve(currentRoot);
  if (!fs.existsSync(targetRoot)) throw new Error('当前工作区目录不存在');
  if (path.resolve(backupDir) === targetRoot) throw new Error('不能用当前工作区覆盖自己');
  const inside = path.relative(targetRoot, path.resolve(backupDir));
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) throw new Error('备份目录不能位于当前工作区内部');
  const check = verified || (await verifyBackup(backupDir, { password, keyHandle, broker, header }));
  if (!check.ok) {
    const err = new Error(check.errors[0] || '备份校验未通过，未覆盖当前工作区');
    err.code = check.status;
    err.details = check.errors;
    throw err;
  }
  const parent = path.dirname(targetRoot);
  const safeName = safeFileStem(path.basename(targetRoot));
  const stamp = formatTimestamp(new Date());
  const safety = path.join(parent, `.inkwell-overwrite-${safeName}-${stamp}`);
  const staging = path.join(parent, `.${safeName}-overwrite-tmp-${crypto.randomBytes(4).toString('hex')}`);
  try {
    await fsp.cp(backupDir, staging, {
      recursive: true,
      force: false,
      filter: (src) => {
        const rel = path.relative(backupDir, src).split(path.sep).join('/');
        return rel !== META_REL && rel !== META_ENC_REL;
      },
    });
    await fsp.rename(targetRoot, safety);
    try {
      await fsp.rename(staging, targetRoot);
    } catch (err) {
      await fsp.rename(safety, targetRoot);
      throw err;
    }
  } catch (err) {
    try {
      await fsp.rm(staging, { recursive: true, force: true });
    } catch (_) {
      
    }
    throw err;
  }
  return { path: targetRoot, safetyPath: safety, type: check.type, title: check.manifest?.title || '' };
}

module.exports = {
  META_REL,
  hashFile,
  walkFiles,
  readBackupMeta,
  detectType,
  listBackupDirs,
  listBackups: async (targetDir) => scanBackups(targetDir),
  scanBackups,
  publicBackupItem,
  createBackup,
  verifyBackup,
  restoreBackupTo,
  overwriteFromBackup,
};
