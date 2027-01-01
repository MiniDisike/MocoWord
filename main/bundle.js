'use strict';

const fsp = require('fs').promises;
const path = require('path');
const { zipSync, unzipSync, strToU8, strFromU8 } = require('fflate');

const PROJECT_NAME = 'MoCoWord';
const PROJECT_URL = 'https://github.com/MiniDisike/MocoWord';
const BUNDLE_FORMAT = 'mocoword-bundle';
const BUNDLE_VERSION = 1;
const COLLECTION_VERSION = 2;
const META_DIR = 'MoCoWord';
const LEGACY_META_DIR = 'MocoWord';
const README_NAME = 'README.txt';

function buildBundleReadme({ projectName = PROJECT_NAME, projectUrl = PROJECT_URL, mainFile, assetCount = 0, documentCount = 0 } = {}) {
  const assetsZh = assetCount ? `、${META_DIR}/assets/（${assetCount} 个文件）` : '';
  const assetsEn = assetCount ? `, ${META_DIR}/assets/ (${assetCount} files)` : '';
  const extraZh = documentCount > 1 ? `、${documentCount - 1} 篇资料文档` : '';
  const extraEn = documentCount > 1 ? `, ${documentCount - 1} research document(s)` : '';
  return [
    '墨Co 文档资料包',
    '====================',
    '',
    '本文件包由 墨Co（MoCoWord）生成。',
    '',
    '相关资料为主文档的资料集，可至开源项目 MoCoWord（墨Co）下载安装与查阅：',
    projectUrl,
    '',
    `- 主文档：${mainFile}（只含你自己的文字，不含本软件添加的标记）${extraZh}`,
    `- 相关资料：${META_DIR}/metadata.json${assetsZh}`,
    '',
    '---',
    '',
    `${projectName} document bundle`,
    '====================',
    '',
    'This bundle was created by MoCoWord.',
    '',
    'The related materials are the document set for the main document. To view or edit them, download and install the open-source project MoCoWord:',
    projectUrl,
    '',
    `- Main document: ${mainFile} (your text only, without markers added by the app)${extraEn}`,
    `- Related materials: ${META_DIR}/metadata.json${assetsEn}`,
    '',
  ].join('\n');
}

function normalizeBundleEntryPath(raw, message = '资料文件名不合法') {
  const value = String(raw || '').trim().replace(/\\/g, '/');
  if (
    !value ||
    value.startsWith('/') ||
    value.split('/').some((part) => !part || part === '.' || part === '..' || /[\u0000-\u001f]/.test(part))
  ) {
    throw new Error(message);
  }
  return value;
}

async function createDocumentBundle({
  outPath,
  mainFile,
  mainContent,
  sidecar = null,
  assets = [],
  extraDocuments = [],
  projectUrl = PROJECT_URL,
  projectName = PROJECT_NAME,
  meta = {},
} = {}) {
  if (!outPath) throw new Error('缺少保存路径');
  const name = String(mainFile || '').trim();
  if (!name || name.includes('/') || name.includes('\\')) throw new Error('主文档名不合法');
  const entries = {};
  const addAssetList = (list) => {
    const names = [];
    for (const asset of Array.isArray(list) ? list.filter(Boolean) : []) {
      const rel = String(asset.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!rel || rel.split('/').includes('..')) throw new Error('资料文件名不合法');
      entries[`${META_DIR}/assets/${rel}`] =
        asset.data instanceof Uint8Array ? asset.data : new Uint8Array(asset.data);
      names.push(rel);
    }
    return [...new Set(names)];
  };
  entries[name] = strToU8(String(mainContent ?? ''));
  const mainAssets = addAssetList(assets);

  const extras = Array.isArray(extraDocuments) ? extraDocuments.filter(Boolean) : [];
  const metadata = {
    format: BUNDLE_FORMAT,
    version: extras.length ? COLLECTION_VERSION : BUNDLE_VERSION,
    createdAt: new Date().toISOString(),
    project: { name: projectName, url: projectUrl },
    mainFile: name,
    ...meta,
    sidecar: sidecar || null,
  };
  if (extras.length) {
    const usedFiles = new Set([name]);
    const documents = [
      {
        file: name,
        isMain: true,
        doc: meta?.doc || null,
        sidecar: sidecar || null,
        assets: mainAssets,
      },
    ];
    for (let index = 0; index < extras.length; index += 1) {
      const extra = extras[index];
      let file = normalizeBundleEntryPath(extra.file || '');
      if (usedFiles.has(file)) {
        const base = path.posix.basename(file);
        let candidate = `documents/${index + 1}-${base}`;
        let n = 2;
        while (usedFiles.has(candidate)) {
          candidate = `documents/${index + 1}-${n}-${base}`;
          n += 1;
        }
        file = candidate;
      }
      usedFiles.add(file);
      entries[file] = strToU8(String(extra.content ?? ''));
      documents.push({
        file,
        isMain: false,
        doc: extra.doc || null,
        sidecar: extra.sidecar || null,
        assets: addAssetList(extra.assets),
      });
    }
    metadata.documents = documents;
  }
  entries[`${META_DIR}/metadata.json`] = strToU8(JSON.stringify(metadata, null, 2));
  const assetCount = Object.keys(entries).filter((key) => key.startsWith(`${META_DIR}/assets/`)).length;
  entries[README_NAME] = strToU8(
    buildBundleReadme({
      projectName,
      projectUrl,
      mainFile: name,
      assetCount,
      documentCount: extras.length + 1,
    })
  );
  const zipped = zipSync(entries, { level: 6 });
  const resolved = path.resolve(outPath);
  await fsp.mkdir(path.dirname(resolved), { recursive: true });
  await fsp.writeFile(resolved, Buffer.from(zipped));
  return { path: resolved, mainFile: name, assets: assetCount, docs: extras.length + 1, bytes: zipped.length };
}

async function readDocumentBundle(filePath) {
  const raw = await fsp.readFile(filePath);
  const files = unzipSync(new Uint8Array(raw));
  const metaDir = files[`${META_DIR}/metadata.json`]
    ? META_DIR
    : files[`${LEGACY_META_DIR}/metadata.json`]
      ? LEGACY_META_DIR
      : '';
  const metaRaw = metaDir ? files[`${metaDir}/metadata.json`] : null;
  if (!metaRaw) throw new Error('不是有效的 墨Co 资料包');
  const metadata = JSON.parse(strFromU8(metaRaw));
  if (metadata.format !== BUNDLE_FORMAT) throw new Error('不是有效的 墨Co 资料包');
  const mainFile = String(metadata.mainFile || '');
  const mainContent = files[mainFile] ? strFromU8(files[mainFile]) : '';
  const assets = [];
  const assetMap = new Map();
  const prefix = `${metaDir}/assets/`;
  for (const [name, data] of Object.entries(files)) {
    if (!name.startsWith(prefix)) continue;
    const rel = name.slice(prefix.length);
    const asset = { name: rel, data: Buffer.from(data) };
    assets.push(asset);
    assetMap.set(rel, asset);
  }
  let documents = [];
  if (Array.isArray(metadata.documents) && metadata.documents.length > 1) {
    documents = metadata.documents
      .filter((entry) => entry && typeof entry === 'object' && typeof entry.file === 'string')
      .map((entry) => {
        const file = entry.file;
        const wanted = Array.isArray(entry.assets) ? new Set(entry.assets.map(String)) : null;
        const docAssets = wanted
          ? [...wanted].map((assetName) => assetMap.get(assetName)).filter(Boolean)
          : assets.map((asset) => asset);
        return {
          file,
          isMain: entry.isMain === true,
          content: files[file] ? strFromU8(files[file]) : '',
          sidecar: entry.sidecar || null,
          assets: docAssets,
          doc: entry.doc || null,
        };
      });
  }
  return {
    metadata,
    mainFile,
    mainContent,
    sidecar: metadata.sidecar || null,
    assets,
    documents,
    readme: files[README_NAME] ? strFromU8(files[README_NAME]) : '',
  };
}

module.exports = {
  PROJECT_NAME,
  PROJECT_URL,
  BUNDLE_FORMAT,
  BUNDLE_VERSION,
  COLLECTION_VERSION,
  buildBundleReadme,
  createDocumentBundle,
  readDocumentBundle,
};
