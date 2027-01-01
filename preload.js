'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function invoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

function on(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

function readInitialLocale() {
  try {
    const value = ipcRenderer.sendSync('i18n:initial-locale');
    return typeof value === 'string' && value ? value : 'zh-CN';
  } catch (_) {
    return 'zh-CN';
  }
}

contextBridge.exposeInMainWorld('ink', {
  platform: process.platform,
  initialLocale: readInitialLocale(),

  boot: () => invoke('app:boot'),
  signalFirstFrame: () => invoke('app:first-frame'),
  saveSettings: (settings) => invoke('settings:save', settings),
  pickMetaDir: () => invoke('settings:pick-meta-dir'),
  removeRecent: (path) => invoke('recents:remove', path),
  clearRecents: () => invoke('recents:clear'),

  openWorkspaceDialog: () => invoke('workspace:open-dialog'),
  pickFilesDialog: () => invoke('files:pick-dialog'),
  openFilePaths: (paths) => invoke('files:open-paths', { paths }),
  openWorkspacePath: (path) => invoke('workspace:open-path', path),
  openDefaultWorkspace: () => invoke('workspace:open-default'),
  currentWorkspace: () => invoke('workspace:current'),
  rescanWorkspace: () => invoke('workspace:rescan'),
  checkForUpdates: () => invoke('update:check'),
  downloadUpdate: () => invoke('update:download'),
  installUpdate: () => invoke('update:install'),
  updateStatus: () => invoke('update:status'),
  onUpdateProgress: (callback) => on('update:progress', callback),
  onUpdateAvailable: (callback) => on('update:available', callback),
  unlockVault: (password) => invoke('workspace:unlock', password),
  lockVault: (reason) => invoke('workspace:lock', reason),
  closeWorkspace: () => invoke('workspace:close'),
  createWorkspace: (payload) => invoke('workspace:create', payload),
  recoveryInfo: () => invoke('recovery:info'),
  recoveryConfigure: (payload) => invoke('recovery:configure', payload),
  recoveryVerifyAnswers: (payload) => invoke('recovery:verify-answers', payload),
  recoveryStartWait: (payload) => invoke('recovery:start-wait', payload),
  recoveryCompletePending: () => invoke('recovery:complete-pending'),
  recoveryCancelPending: () => invoke('recovery:cancel-pending'),
  vaultFilesList: () => invoke('vault-files:list'),
  vaultFilesPickImport: (payload = {}) => invoke('vault-files:pick-import', payload),
  vaultFilesPickFiles: () => invoke('vault-files:pick-files'),
  vaultFilesPickFolder: () => invoke('vault-files:pick-folder'),
  vaultFilesImportPaths: (paths, options = {}) =>
    invoke('vault-files:import-paths', {
      paths,
      folders: Array.isArray(options.folders) ? options.folders : [],
      jobId: options.jobId || '',
    }),
  vaultFilesCancel: (jobId) => invoke('vault-files:cancel', jobId),
  vaultFilesExport: (id, options = {}) => invoke('vault-files:export', { id, jobId: options.jobId || '' }),
  vaultFilesExportTo: (payload) => invoke('vault-files:export-to', payload),
  vaultFilesExportAllTo: (payload) => invoke('vault-files:export-all-to', payload),
  vaultFilesRemove: (id) => invoke('vault-files:remove', id),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch (_) {
      return '';
    }
  },
  reveal: (relativePath) => invoke('workspace:reveal', relativePath),
  backup: () => invoke('workspace:backup'),
  backupTo: (payload) => invoke('workspace:backup-to', payload),
  chooseBackupDir: (payload) => invoke('backup:choose-dir', payload),
  listBackups: (payload) => invoke('backup:list', payload),
  scanBackups: (dir) => invoke('backup:scan', dir),
  verifyBackup: (payload) => invoke('backup:verify', payload),
  restoreBackupNew: (payload) => invoke('backup:restore-new', payload),
  restoreBackupReadOnly: (payload) => invoke('backup:restore-readonly', payload),
  overwriteFromBackup: (payload) => invoke('backup:overwrite', payload),
  setAuthor: (author) => invoke('workspace:set-author', author),
  refreshExternal: () => invoke('workspace:refresh-external'),
  externalDoc: (docId) => invoke('doc:external', docId),
  adoptExternalDoc: (docId) => invoke('doc:adopt-external', docId),
  saveDocCopy: (payload) => invoke('doc:save-copy', payload),
  exportDocBundle: (docId) => invoke('bundle:export-doc', docId),
  exportCollectionBundle: (docId) => invoke('bundle:export-collection', docId),
  importDocBundle: (payload = {}) => invoke('bundle:import', payload),

  importLocations: () => invoke('importer:locations'),
  listImportDir: (dirPath) => invoke('importer:list-dir', dirPath),
  previewImportFile: (payload) => invoke('importer:preview', payload),
  importDocuments: (payload) => invoke('importer:run', payload),
  onImportProgress: (callback) => on('importer:progress', callback),

  importImagePath: (payload) => invoke('assets:import-path', payload),
  importImageBuffer: (payload) => invoke('assets:import-buffer', payload),
  pickImage: () => invoke('assets:pick-image'),
  pickCover: () => invoke('assets:pick-cover'),
  assetStats: () => invoke('assets:stats'),
  listAssets: () => invoke('assets:info'),
  removeImageAsset: (payload) => invoke('assets:remove', payload),

  readDoc: (docId) => invoke('doc:read', docId),
  writeDoc: (payload) => invoke('doc:write', payload),
  touchDocMeta: (docId, content, meta) => invoke('doc:touch-meta', { docId, content, meta }),
  saveStyledCopy: (payload) => invoke('doc:save-styled-copy', payload),
  createDoc: (payload) => invoke('doc:create', payload),
  createFolder: (payload) => invoke('doc:create-folder', payload),
  createVolume: (payload) => invoke('doc:create-volume', payload),
  renameEntry: (payload) => invoke('doc:rename', payload),
  moveDoc: (payload) => invoke('doc:move', payload),
  deleteDoc: (payload) => invoke('doc:delete', payload),
  reorderChapters: (payload) => invoke('doc:reorder-chapters', payload),
  moveChapter: (payload) => invoke('doc:move-chapter', payload),
  listTrash: () => invoke('trash:list'),
  restoreTrash: (payload) => invoke('trash:restore', payload),
  purgeTrash: (payload) => invoke('trash:purge', payload),
  emptyTrash: () => invoke('trash:empty'),
  writeRecovery: (payload) => invoke('recovery:write', payload),
  clearRecovery: (docId) => invoke('recovery:clear', docId),
  listRecovery: () => invoke('recovery:list'),
  readRecovery: (docId) => invoke('recovery:read', docId),
  discardRecovery: (docId) => invoke('recovery:discard', docId),
  restoreRecoveryAsNew: (docId) => invoke('recovery:restore-as-new', docId),
  textPreview: (payload) => invoke('text:preview', payload),
  textReplace: (payload) => invoke('text:replace', payload),

  createResearch: (title) => invoke('research:create', title),
  setDefaultResearch: (docId) => invoke('research:set-default', docId),
  setVolumeResearch: (payload) => invoke('research:set-volume', payload),

  getLibrary: () => invoke('library:get'),
  createEntity: (payload) => invoke('library:create', payload),
  archiveTerm: (payload) => invoke('library:archive', payload),
  updateEntity: (payload) => invoke('library:update', payload),
  mergeEntities: (payload) => invoke('library:merge', payload),
  getOccurrences: (payload) => invoke('library:occurrences', payload),

  createNote: (payload) => invoke('notes:create', payload),
  updateNote: (payload) => invoke('notes:update', payload),
  deleteNote: (noteId) => invoke('notes:delete', noteId),

  listVersions: (docId) => invoke('versions:list', docId),
  saveVersion: (payload) => invoke('versions:save', payload),
  getVersion: (payload) => invoke('versions:get', payload),
  restoreVersion: (payload) => invoke('versions:restore', payload),

  search: (payload) => invoke('search:run', payload),
  renderMarkdown: (content) => invoke('markdown:render', content),
  thesaurusLookup: (word) => invoke('thesaurus:lookup', word),
  thesaurusPacks: () => invoke('thesaurus:packs'),
  setThesaurusPack: (payload) => invoke('thesaurus:set-pack', payload),
  importThesaurusPack: () => invoke('thesaurus:import-pack'),
  removeThesaurusPack: (id) => invoke('thesaurus:remove-pack', id),
  exportRun: (payload) => invoke('export:run', payload),
  preflightExport: (payload) => invoke('export:preflight', payload),
  cancelExport: (jobId) => invoke('export:cancel', jobId),

  setTitlebar: (payload) => invoke('window:set-titlebar', payload),
  setZoom: (factor) => invoke('window:set-zoom', factor),
  openDefaultApps: () => invoke('associations:open-settings'),
  accessWatchInfo: () => invoke('access:watch-info'),
  setContentProtection: (enabled) => invoke('privacy:content-protection', enabled),
  reportActivity: () => ipcRenderer.send('app:activity'),
  showInFolder: (filePath) => invoke('shell:show-file', filePath),
  openExternal: (url) => invoke('shell:open-external', url),
  pickMentionFile: () => invoke('mention:pick-file'),
  previewMentionFile: (fileUrl) => invoke('mention:preview-file', fileUrl),
  writeClipboard: (payload) => invoke('clipboard:write', payload),
  readClipboard: () => invoke('clipboard:read'),
  setShortcutRecording: (active) => invoke('shortcut:recording', active),
  flushDone: () => ipcRenderer.send('app:flush-done'),
  flushBeforeLockDone: (payload) => ipcRenderer.send('app:flush-before-lock-done', payload),

  onMenuCommand: (callback) => on('menu:command', callback),
  onVaultLocked: (callback) => on('vault:locked', callback),
  onVaultFilesChanged: (callback) => on('vaultfiles:changed', callback),
  onVaultFilesProgress: (callback) => on('vaultfiles:progress', callback),
  onFlushRequest: (callback) => on('app:flush', callback),
  onFlushBeforeLockRequest: (callback) => on('app:flush-before-lock-request', callback),
  onWindowFocus: (callback) => on('window:focus', callback),
  onWindowBlur: (callback) => on('window:blur', callback),
  onZoomChanged: (callback) => on('zoom:changed', callback),
  onExternalChange: (callback) => on('external:changed', callback),
  onExportProgress: (callback) => on('export:progress', callback),
  onNamerShowHelp: (callback) => on('namer:show-help', callback),
  onOpenFiles: (callback) => on('app:open-files', callback),
  onAccessWatch: (callback) => on('access:watch', callback),
});
