'use strict';


const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');


function resolveMetaRoot(configured, fallbackRoot) {
  const value = typeof configured === 'string' ? configured.trim() : '';
  return value ? path.resolve(value) : path.resolve(fallbackRoot);
}


function metaDirForFolder(dir, metaRoot) {
  const resolved = path.resolve(dir);
  const hash = crypto.createHash('sha256').update(resolved.toLowerCase()).digest('hex').slice(0, 16);
  const label = (path.basename(resolved) || 'workspace')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_')
    .slice(0, 40) || 'workspace';
  return path.join(path.resolve(metaRoot), `${label}-${hash}`);
}


async function isEmptyDir(dir) {
  try {
    return (await fsp.readdir(dir)).length === 0;
  } catch (_) {
    return true;
  }
}


async function migrateMeta(from, to) {
  const source = path.resolve(from);
  const target = path.resolve(to);
  if (source === target) return { moved: 0, from: source, to: target };
  const inside = path.relative(source, target);
  if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) {
    throw new Error('新的资料位置不能位于旧位置内部');
  }
  const contains = path.relative(target, source);
  if (contains && !contains.startsWith('..') && !path.isAbsolute(contains)) {
    throw new Error('新的资料位置不能包含旧位置');
  }
  await fsp.mkdir(target, { recursive: true });
  let moved = 0;
  if (fs.existsSync(source)) {
    const entries = await fsp.readdir(source, { withFileTypes: true });
    for (const entry of entries) {
      const src = path.join(source, entry.name);
      const dest = path.join(target, entry.name);
      if (fs.existsSync(dest)) {
        
        await fsp.rename(dest, `${dest}.superseded-${Date.now()}`);
      }
      try {
        await fsp.rename(src, dest);
      } catch (_) {
        await fsp.cp(src, dest, { recursive: true, force: false, errorOnExist: false });
        await fsp.rm(src, { recursive: true, force: true });
      }
      moved += 1;
    }
    if (await isEmptyDir(source)) {
      try {
        await fsp.rmdir(source);
      } catch (_) {
        
      }
    }
  }
  return { moved, from: source, to: target };
}

module.exports = { resolveMetaRoot, metaDirForFolder, migrateMeta };
