'use strict';
const electron = require('electron');
const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, dialog, Menu, clipboard } = electron;
const path = require('path');
const fs = require('fs');
const { Store, normalizeUrl } = require('./store');
const { isTrackerUrl, parseExtensionId, extractZip, uniqueFileName, clampZoom, shouldDiscard } = require('./lib');
const { PANELS } = require('./panels');
const { checkForUpdate, downloadUpdate, decideAutoUpdate, launchInstaller, CHECK_INTERVAL_MS, POSTPONE_MS } = require('./updater');

const ROOT = path.join(__dirname, '..', '..');
const SIDEBAR_W = 52;
const PANEL_W = 420;
const DORMANT_MS = 10 * 60 * 1000;
let win = null, store = null;
const windows = new Set();
let chromeH = 104, contentLeft = SIDEBAR_W, openPanelId = null, updateInfo = null, findResult = null;
const views = new Map();       // tabId -> WebContentsView
const panelViews = new Map();  // panelId -> WebContentsView (sob demanda)
const configured = new Set();
const downloadItems = new Map();

const partitionOf = id => 'persist:perfil-' + id;
const newTabFile = () => path.join(__dirname, '..', 'renderer', 'newtab.html');

function configureSession(profile) {
  if (configured.has(profile.id)) return;
  configured.add(profile.id);
  const ses = session.fromPartition(partitionOf(profile.id));
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  // Bloqueio básico de rastreadores (lista embutida), desligável por perfil.
  ses.webRequest.onBeforeRequest((details, cb) => {
    const p = store.profile(profile.id);
    cb({ cancel: !!(p && p.trackerBlocking && isTrackerUrl(details.url)) });
  });
  ses.on('will-download', (_e, item) => startDownload(profile, item));
  // Extensões já instaladas neste perfil.
  for (const ext of profile.extensions || []) loadExtensionInto(ses, ext).catch(() => {});
}

async function loadExtensionInto(ses, ext) {
  if (!ses.loadExtension) throw new Error('loadExtension não suportado nesta versão');
  if (ses.getExtension && ses.getExtension(ext.id)) return;
  await ses.loadExtension(ext.path, { allowFileAccess: false });
}

function startDownload(profile, item) {
  const dir = app.getPath('downloads');
  const name = uniqueFileName(dir, item.getFilename(), p => fs.existsSync(p));
  const savePath = path.join(dir, name);
  item.setSavePath(savePath);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  downloadItems.set(id, item);
  store.addDownload({ id, profileId: profile.id, name, path: savePath, url: item.getURL(),
    total: item.getTotalBytes(), received: 0, state: 'progressing', at: Date.now() });
  pushState();
  item.on('updated', (_e, state) => {
    store.updateDownload(id, { received: item.getReceivedBytes(), total: item.getTotalBytes(),
      state: state === 'interrupted' ? 'interrupted' : 'progressing' });
    pushState();
  });
  item.once('done', (_e, state) => {
    downloadItems.delete(id);
    store.updateDownload(id, { received: item.getReceivedBytes(), state }); // completed|cancelled|interrupted
    pushState();
  });
}

function publicState() {
  const p = store.activeProfile();
  const view = views.get(p.activeTabId);
  const tab = p.tabs.find(t => t.id === p.activeTabId);
  return {
    version: app.getVersion(), update: updateInfo,
    profiles: store.state.profiles.map(x => ({ id: x.id, name: x.name, color: x.color, tabCount: x.tabs.length })),
    activeProfileId: store.state.activeProfileId,
    tabs: p.tabs.map(t => ({ ...t, dormant: !views.has(t.id) && t.id !== p.activeTabId })),
    groups: p.groups || [], verticalTabs: !!(store.state.settings && store.state.settings.verticalTabs),
    activeTabId: p.activeTabId,
    canBack: !!(view && view.webContents.navigationHistory.canGoBack()),
    canForward: !!(view && view.webContents.navigationHistory.canGoForward()),
    loading: !!(view && view.webContents.isLoading()),
    zoom: tab ? tab.zoom || 1 : 1,
    isBookmarked: !!(tab && p.bookmarks.some(b => b.url === tab.url)),
    bookmarks: p.bookmarks, history: p.history.slice(0, 100),
    downloads: store.state.downloads.slice(0, 50),
    extensions: p.extensions, trackerBlocking: p.trackerBlocking,
    panels: PANELS.map(x => ({ id: x.id, name: x.name, icon: x.icon, kind: x.kind, note: x.note })),
    openPanelId, findResult,
  };
}
function pushState() { for (const w of windows) if (!w.isDestroyed()) w.webContents.send('state:changed', publicState()); }

function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  const panelW = openPanelId ? PANEL_W : 0;
  const p = store.activeProfile();
  for (const [tabId, view] of views) {
    const visible = p && p.activeTabId === tabId;
    view.setVisible(!!visible);
    if (visible) view.setBounds({ x: contentLeft, y: chromeH, width: Math.max(0, w - contentLeft - panelW), height: Math.max(0, h - chromeH) });
  }
  for (const [pid, view] of panelViews) {
    const visible = pid === openPanelId;
    view.setVisible(visible);
    if (visible) view.setBounds({ x: w - PANEL_W, y: chromeH, width: PANEL_W, height: Math.max(0, h - chromeH) });
  }
}

function loadTabUrl(wc, profile, tab) {
  if (!tab.url || tab.url === 'about:blank') {
    wc.loadFile(newTabFile()).then(() => {
      const data = JSON.stringify({ profile: profile.name, color: profile.color,
        bookmarks: profile.bookmarks.slice(0, 12), history: profile.history.slice(0, 8) });
      wc.executeJavaScript(`window.__orionNewTab && window.__orionNewTab(${data})`).catch(() => {});
    }).catch(() => {});
  } else wc.loadURL(tab.url).catch(() => {});
}

function ensureView(profile, tab) {
  let view = views.get(tab.id);
  if (view) { try { win.contentView.addChildView(view); } catch {} return view; }
  configureSession(profile);
  view = new WebContentsView({ webPreferences: {
    partition: partitionOf(profile.id), sandbox: true, contextIsolation: true, nodeIntegration: false,
  }});
  views.set(tab.id, view);
  win.contentView.addChildView(view);
  const wc = view.webContents;
  wc.setZoomFactor(tab.zoom || 1);
  const sync = () => {
    const url = wc.getURL();
    const isNewTab = url.startsWith('file://') && url.includes('newtab.html');
    store.updateTab(profile.id, tab.id, { url: isNewTab ? 'about:blank' : url, title: isNewTab ? 'Nova aba' : (wc.getTitle() || tab.title) });
    if (!isNewTab) store.addHistory(profile.id, url, wc.getTitle());
    pushState();
  };
  wc.on('did-navigate', sync);
  wc.on('did-navigate-in-page', sync);
  wc.on('page-title-updated', sync);
  wc.on('did-start-loading', pushState);
  wc.on('did-stop-loading', pushState);
  wc.on('found-in-page', (_e, r) => { findResult = { active: r.activeMatchOrdinal, total: r.matches }; pushState(); });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) { const t = store.addTab(profile.id, url); activateTab(profile.id, t.id); }
    return { action: 'deny' };
  });
  wc.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    const k = input.key.toLowerCase();
    if (mod && k === 't') { const t = store.addTab(profile.id); activateTab(profile.id, t.id); }
    else if (mod && k === 'w') closeTab(profile.id, tab.id);
    else if (mod && (k === 'l' || k === 'f' || k === 'd')) { win.webContents.focus(); win.webContents.send('ui:shortcut', k); }
    else if (mod && (k === '=' || k === '+')) setZoom(profile.id, tab.id, (tab.zoom || 1) + 0.1);
    else if (mod && k === '-') setZoom(profile.id, tab.id, (tab.zoom || 1) - 0.1);
    else if (mod && k === '0') setZoom(profile.id, tab.id, 1);
  });
  wc.on('context-menu', (_e, params) => pageContextMenu(profile, tab, params));
  loadTabUrl(wc, profile, tab);
  return view;
}

function setZoom(profileId, tabId, zoom) {
  const z = clampZoom(zoom);
  store.updateTab(profileId, tabId, { zoom: z });
  const v = views.get(tabId);
  if (v) v.webContents.setZoomFactor(z);
  pushState();
}

function activateTab(profileId, tabId) {
  store.setActiveProfile(profileId);
  store.setActiveTab(profileId, tabId);
  store.updateTab(profileId, tabId, { lastActiveAt: Date.now() });
  const p = store.profile(profileId);
  ensureView(p, p.tabs.find(t => t.id === tabId));
  layout(); pushState();
}
function discardView(tabId) {
  const v = views.get(tabId);
  if (v) { for (const w of windows) { try { w.contentView.removeChildView(v); } catch {} } v.webContents.close(); views.delete(tabId); }
}
function closeTab(profileId, tabId) {
  discardView(tabId);
  store.closeTab(profileId, tabId);
  const p = store.profile(profileId);
  if (p && store.state.activeProfileId === profileId) ensureView(p, p.tabs.find(t => t.id === p.activeTabId));
  layout(); pushState();
}
function activeView() {
  const p = store.activeProfile();
  return views.get(p.activeTabId) || ensureView(p, p.tabs.find(t => t.id === p.activeTabId));
}
// Abas dormentes: descarta a view de abas inativas (economia de RAM).
function sweepDormant() {
  const now = Date.now();
  for (const p of store.state.profiles)
    for (const t of p.tabs)
      if (views.has(t.id) && (p.id !== store.state.activeProfileId || shouldDiscard(t, p.activeTabId, now, DORMANT_MS)))
        discardView(t.id);
  layout(); pushState();
}

function openPanel(panelId) {
  const panel = PANELS.find(x => x.id === panelId);
  if (!panel || panel.kind === 'reserved') { openPanelId = openPanelId === panelId ? null : panelId; layout(); pushState(); return; }
  openPanelId = openPanelId === panelId ? null : panelId;
  if (openPanelId && !panelViews.has(panelId)) {
    const view = new WebContentsView({ webPreferences: {
      partition: 'persist:painel-' + panelId, sandbox: true, contextIsolation: true, nodeIntegration: false,
    }});
    panelViews.set(panelId, view);
    win.contentView.addChildView(view);
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) { const p = store.activeProfile(); const t = store.addTab(p.id, url); activateTab(p.id, t.id); }
      return { action: 'deny' };
    });
    if (panel.kind === 'file') view.webContents.loadFile(path.join(ROOT, panel.file)).catch(() => {});
    else view.webContents.loadURL(panel.url).catch(() => {});
  }
  layout(); pushState();
}

// --- Extensões (loja) ---
async function installExtensionFromBuffer(profile, buffer, source) {
  const tmp = path.join(app.getPath('userData'), 'extensoes', profile.id, 'tmp-' + Date.now());
  extractZip(buffer, tmp);
  // manifest pode estar numa subpasta única
  let dir = tmp;
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) {
    const subs = fs.readdirSync(tmp).filter(x => fs.statSync(path.join(tmp, x)).isDirectory());
    const found = subs.find(x => fs.existsSync(path.join(tmp, x, 'manifest.json')));
    if (found) dir = path.join(tmp, found);
  }
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('pacote sem manifest.json — não é uma extensão válida'); }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const name = String(manifest.name || 'Extensão').replace(/__MSG_[^_]+__/g, '').trim() || 'Extensão';
  const id = (source.id && /^[a-p]{32}$/.test(source.id)) ? source.id
    : 'local' + Math.random().toString(36).slice(2, 12);
  const finalDir = path.join(app.getPath('userData'), 'extensoes', profile.id, id);
  fs.rmSync(finalDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(finalDir), { recursive: true });
  fs.renameSync(dir, finalDir);
  if (tmp !== dir) fs.rmSync(tmp, { recursive: true, force: true });
  const ext = { id, name, version: String(manifest.version || ''), path: finalDir, source: source.kind };
  configureSession(profile);
  const ses = session.fromPartition(partitionOf(profile.id));
  try { await loadExtensionInto(ses, ext); }
  catch (e) { throw new Error('extensão instalada, mas o motor não conseguiu carregá-la: ' + e.message); }
  store.addExtension(profile.id, ext);
  return ext;
}

async function installExtensionFromStore(profile, input) {
  const id = parseExtensionId(input);
  if (!id) throw new Error('não achei um ID válido (32 letras) no que você colou');
  const url = 'https://clients2.google.com/service/update2/crx?response=redirect'
    + '&prodversion=131.0.0.0&acceptformat=crx2,crx3'
    + '&x=' + encodeURIComponent('id=' + id + '&installsource=ondemand&uc');
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error('a Chrome Web Store recusou o download (HTTP ' + res.status + ')');
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 100) throw new Error('download vazio — confira o ID/URL da extensão');
  return installExtensionFromBuffer(profile, buffer, { kind: 'webstore', id });
}


// --- Atualização silenciosa ---
let downloadedInstaller = null;
const updatesDir = () => path.join(app.getPath('userData'), 'updates');
async function runUpdateCycle(manual) {
  try {
    const info = await checkForUpdate(app.getVersion());
    updateInfo = info; buildMenu(); pushState();
    const u = store.state.update;
    let decision = decideAutoUpdate({ available: info.available, latest: info.latest, autoUpdate: u.autoUpdate,
      downloaded: !!downloadedInstaller, postponedUntil: u.postponedUntil, failedVersion: u.failedVersion,
      failedAt: u.failedAt, busyDownload: store.state.downloads.some(d => d.state === 'progressing'),
      now: Date.now(), manual: !!manual });
    if (decision.action === 'download') {
      updateInfo = { ...info, state: 'downloading', percent: 0 }; pushState();
      downloadedInstaller = await downloadUpdate(info, updatesDir(), null,
        pct => { updateInfo = { ...updateInfo, percent: pct }; pushState(); });
      updateInfo = { ...info, state: 'ready' }; buildMenu(); pushState();
      decision = decideAutoUpdate({ available: true, latest: info.latest, autoUpdate: u.autoUpdate,
        downloaded: true, postponedUntil: u.postponedUntil, failedVersion: u.failedVersion, failedAt: u.failedAt,
        busyDownload: store.state.downloads.some(d => d.state === 'progressing'), now: Date.now(), manual: !!manual });
    }
    if (decision.action === 'install') await promptAndInstall(info);
    return updateInfo;
  } catch (e) {
    updateInfo = { ...(updateInfo || {}), state: 'error', reason: String(e && e.message || e) };
    if (updateInfo.latest) store.setUpdate({ failedVersion: updateInfo.latest, failedAt: Date.now() });
    buildMenu(); pushState();
    return updateInfo;
  }
}
async function promptAndInstall(info) {
  if (!downloadedInstaller) return runUpdateCycle(true);
  const r = await dialog.showMessageBox(win, {
    type: 'info', title: 'Atualização do Orion Navegador',
    message: 'A versão ' + info.latest + ' está pronta.',
    detail: 'O Orion vai fechar, instalar em silêncio e reabrir. Perfis, logins e dados são preservados.',
    buttons: ['Atualizar agora', 'Adiar 1 hora'], defaultId: 0, cancelId: 1,
  });
  if (r.response === 1) { store.setUpdate({ postponedUntil: Date.now() + POSTPONE_MS }); pushState(); return updateInfo; }
  updateInfo = { ...info, state: 'installing' }; pushState();
  const ok = launchInstaller({ platform: process.platform, installer: downloadedInstaller,
    exePath: process.execPath, pid: process.pid, appImagePath: process.env.APPIMAGE || null });
  if (!ok) { // .deb/macOS: abre o instalador para instalação assistida
    shell.openPath(downloadedInstaller);
    updateInfo = { ...info, state: 'ready', reason: 'instalador aberto para concluir manualmente' };
    pushState(); return updateInfo;
  }
  setTimeout(() => app.quit(), 400);
  return updateInfo;
}
function showAbout() {
  dialog.showMessageBox(win, { type: 'info', title: 'Sobre o Orion Navegador',
    message: 'Orion Navegador v' + app.getVersion(),
    detail: 'Navegador com perfis ilimitados e isolados e painéis Orion integrados.\n'
      + 'Motor Chromium (Electron' + (electron.components ? ' castLabs ECS, com Widevine' : '') + ').\n'
      + (updateInfo && updateInfo.available ? 'Nova versão disponível: ' + updateInfo.latest + '.'
        : 'Você está na versão mais recente conhecida.'),
    buttons: ['OK'] });
}


// --- Menus (originais Orion, pt-BR) ---
function profileSubmenu(label, fn) {
  return { label, submenu: store.state.profiles.map(p => ({ label: p.name, click: () => fn(p) })) };
}
function pageContextMenu(profile, tab, params) {
  const wc = views.get(tab.id) && views.get(tab.id).webContents;
  const items = [
    { label: 'Voltar', enabled: !!(wc && wc.navigationHistory.canGoBack()), click: () => wc.navigationHistory.goBack() },
    { label: 'Avançar', enabled: !!(wc && wc.navigationHistory.canGoForward()), click: () => wc.navigationHistory.goForward() },
    { label: 'Recarregar', click: () => wc && wc.reload() },
    { type: 'separator' },
  ];
  if (params.linkURL) {
    items.push(
      { label: 'Abrir link em nova aba', click: () => { const t = store.addTab(profile.id, params.linkURL); activateTab(profile.id, t.id); } },
      profileSubmenu('Abrir link em outro perfil', p => { const t = store.addTab(p.id, params.linkURL); activateTab(p.id, t.id); }),
      { label: 'Copiar endereço do link', click: () => clipboard.writeText(params.linkURL) },
      { type: 'separator' });
  }
  if (params.selectionText) items.push(
    { label: 'Copiar', click: () => clipboard.writeText(params.selectionText) },
    { label: 'Pesquisar seleção', click: () => { const t = store.addTab(profile.id, normalizeUrl(params.selectionText)); activateTab(profile.id, t.id); } },
    { type: 'separator' });
  items.push(
    { label: 'Salvar página…', click: async () => {
        const r = await dialog.showSaveDialog(win, { defaultPath: (tab.title || 'pagina') + '.html' });
        if (!r.canceled && r.filePath && wc) wc.savePage(r.filePath, 'HTMLComplete').catch(() => {});
      } },
    { label: 'Imprimir…', click: () => wc && wc.print() },
    { label: 'Buscar na página', click: () => { win.webContents.focus(); win.webContents.send('ui:shortcut', 'f'); } },
  );
  Menu.buildFromTemplate(items).popup({ window: win });
}
function tabContextMenu(profileId, tabId) {
  const p = store.profile(profileId); const tab = p && p.tabs.find(t => t.id === tabId);
  if (!tab) return;
  Menu.buildFromTemplate([
    { label: tab.pinned ? 'Desafixar aba' : 'Fixar aba', click: () => { store.updateTab(profileId, tabId, { pinned: !tab.pinned }); pushState(); } },
    { label: 'Duplicar aba', click: () => { const t = store.duplicateTab(profileId, tabId); if (t) activateTab(profileId, t.id); } },
    { label: 'Recarregar aba', click: () => { const v = views.get(tabId); if (v) v.webContents.reload(); else activateTab(profileId, tabId); } },
    { type: 'separator' },
    { label: 'Grupo de abas', submenu: [
      { label: 'Novo grupo com esta aba…', click: () => win.webContents.send('ui:group-edit', { tabId }) },
      ...p.groups.map(g => ({ label: (tab.groupId === g.id ? '✓ ' : '') + g.name,
        click: () => { store.assignTabToGroup(profileId, tabId, g.id); pushState(); } })),
      ...(tab.groupId ? [{ type: 'separator' },
        { label: 'Tirar do grupo', click: () => { store.assignTabToGroup(profileId, tabId, null); pushState(); } }] : []),
    ]},
    { type: 'separator' },
    profileSubmenu('Mover aba para outro perfil', target => {
      discardView(tabId);
      const moved = store.moveTab(profileId, target.id, tabId);
      if (moved) activateTab(target.id, moved.id);
    }),
    { type: 'separator' },
    { label: 'Fechar outras abas', click: () => {
        for (const t of store.closeOtherTabs(profileId, tabId)) discardView(t.id);
        activateTab(profileId, tabId);
      } },
    { label: 'Fechar aba', click: () => closeTab(profileId, tabId) },
  ]).popup({ window: win });
}
function groupContextMenu(profileId, groupId) {
  const p = store.profile(profileId); const g = p && p.groups.find(x => x.id === groupId);
  if (!g) return;
  const count = p.tabs.filter(t => t.groupId === groupId).length;
  Menu.buildFromTemplate([
    { label: g.name + ' (' + count + (count === 1 ? ' aba' : ' abas') + ')', enabled: false },
    { type: 'separator' },
    { label: g.collapsed ? 'Expandir grupo' : 'Recolher grupo',
      click: () => { store.setGroupCollapsed(profileId, groupId); pushState(); } },
    { label: 'Renomear / cor do grupo…',
      click: () => win.webContents.send('ui:group-edit', { groupId }) },
    { label: 'Nova aba neste grupo', click: () => {
        const t = store.addTab(profileId); store.assignTabToGroup(profileId, t.id, groupId);
        activateTab(profileId, t.id); } },
    { type: 'separator' },
    { label: 'Desagrupar (manter abas)', click: () => { store.ungroup(profileId, groupId); pushState(); } },
    { label: 'Fechar grupo (' + count + (count === 1 ? ' aba' : ' abas') + ')', click: () => {
        for (const t of store.closeGroup(profileId, groupId)) discardView(t.id);
        const np = store.profile(profileId); activateTab(profileId, np.activeTabId); } },
  ]).popup({ window: win });
}
function profileContextMenu(profileId) {
  const p = store.profile(profileId); if (!p) return;
  Menu.buildFromTemplate([
    { label: 'Usar perfil ' + p.name, click: () => activateTab(p.id, p.activeTabId) },
    { label: 'Nova aba neste perfil', click: () => { const t = store.addTab(p.id); activateTab(p.id, t.id); } },
    { type: 'separator' },
    { label: 'Bloquear rastreadores', type: 'checkbox', checked: p.trackerBlocking,
      click: item => { store.setTrackerBlocking(p.id, item.checked); pushState(); } },
    { label: 'Limpar histórico deste perfil', click: () => { store.clearHistory(p.id); pushState(); } },
  ]).popup({ window: win });
}
function buildMenu() {
  const ready = updateInfo && updateInfo.state === 'ready';
  const template = [
    { label: 'Orion', submenu: [
      { label: 'Sobre o Orion Navegador', click: showAbout },
      { label: 'Verificar atualizações', click: () => runUpdateCycle(true) },
      { label: ready ? 'Atualizar agora (v' + updateInfo.latest + ')' : 'Atualizar agora', enabled: !!ready,
        click: () => updateInfo && promptAndInstall(updateInfo) },
      { type: 'separator' },
      { label: 'Sair', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
    ]},
    { label: 'Arquivo', submenu: [
      { label: 'Nova aba', accelerator: 'CmdOrCtrl+T', click: () => { const p = store.activeProfile(); const t = store.addTab(p.id); activateTab(p.id, t.id); } },
      { label: 'Nova janela', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
      { label: 'Novo perfil (sem limite)', click: () => { const p = store.addProfile('Novo perfil'); activateTab(p.id, p.activeTabId); } },
      { type: 'separator' },
      { label: 'Salvar página…', accelerator: 'CmdOrCtrl+S', click: async () => {
          const p = store.activeProfile(); const tab = p.tabs.find(t => t.id === p.activeTabId);
          const r = await dialog.showSaveDialog(win, { defaultPath: (tab.title || 'pagina') + '.html' });
          if (!r.canceled && r.filePath) activeView().webContents.savePage(r.filePath, 'HTMLComplete').catch(() => {});
        } },
      { label: 'Imprimir…', accelerator: 'CmdOrCtrl+P', click: () => activeView().webContents.print() },
    ]},
    { label: 'Editar', submenu: [
      { label: 'Buscar na página', accelerator: 'CmdOrCtrl+F', click: () => { win.webContents.focus(); win.webContents.send('ui:shortcut', 'f'); } },
      { label: 'Copiar', role: 'copy' }, { label: 'Colar', role: 'paste' },
    ]},
    { label: 'Exibir', submenu: [
      { label: 'Aumentar zoom', accelerator: 'CmdOrCtrl+=', click: () => { const p = store.activeProfile(); const t = p.tabs.find(x => x.id === p.activeTabId); setZoom(p.id, t.id, (t.zoom || 1) + 0.1); } },
      { label: 'Diminuir zoom', accelerator: 'CmdOrCtrl+-', click: () => { const p = store.activeProfile(); const t = p.tabs.find(x => x.id === p.activeTabId); setZoom(p.id, t.id, (t.zoom || 1) - 0.1); } },
      { label: 'Zoom 100%', accelerator: 'CmdOrCtrl+0', click: () => { const p = store.activeProfile(); setZoom(p.id, p.activeTabId, 1); } },
      { label: 'Abas verticais', type: 'checkbox',
        checked: !!(store && store.state.settings && store.state.settings.verticalTabs),
        click: item => { store.setVerticalTabs(item.checked); buildMenu(); pushState(); } },
      { label: 'Novo grupo de abas…', click: () => win.webContents.send('ui:group-edit', {}) },
      { label: 'Tela cheia', accelerator: 'F11', click: () => win.setFullScreen(!win.isFullScreen()) },
    ]},
    { label: 'Ajuda', submenu: [
      { label: 'Sobre o Orion Navegador', click: showAbout },
      { label: 'Verificar atualizações', click: () => runUpdateCycle(true) },
      { label: ready ? 'Atualizar agora (v' + updateInfo.latest + ')' : 'Atualizar agora', enabled: !!ready,
        click: () => updateInfo && promptAndInstall(updateInfo) },
    ]},
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const validSender = e => [...windows].some(w => !w.isDestroyed() && e.sender === w.webContents);
const str = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';

function registerIpc() {
  const on = (channel, fn) => ipcMain.handle(channel, (e, arg) => {
    if (!validSender(e)) throw new Error('origem inválida');
    return fn(arg && typeof arg === 'object' ? arg : {});
  });
  on('state:get', () => publicState());
  on('ui:chrome-height', ({ height, left }) => {
    chromeH = Math.min(600, Math.max(60, Number(height) || 104));
    contentLeft = Math.min(420, Math.max(SIDEBAR_W, Number(left) || SIDEBAR_W));
    layout(); return publicState(); });
  on('profile:add', ({ name, color }) => { const p = store.addProfile(str(name, 40) || 'Novo perfil', str(color, 7)); activateTab(p.id, p.activeTabId); return publicState(); });
  on('profile:rename', ({ id, name, color }) => { store.renameProfile(str(id, 64), str(name, 40), str(color, 7)); pushState(); return publicState(); });
  on('profile:delete', async ({ id }) => {
    const pid = str(id, 64); const p = store.profile(pid); if (!p) return publicState();
    for (const t of p.tabs) discardView(t.id);
    store.deleteProfile(pid);
    try {
      const ses = session.fromPartition(partitionOf(pid));
      await ses.clearStorageData(); await ses.clearCache();
      fs.rmSync(path.join(app.getPath('userData'), 'Partitions', 'perfil-' + pid), { recursive: true, force: true });
      fs.rmSync(path.join(app.getPath('userData'), 'extensoes', pid), { recursive: true, force: true });
    } catch { /* já limpo */ }
    configured.delete(pid);
    const np = store.activeProfile(); activateTab(np.id, np.activeTabId);
    return publicState();
  });
  on('profile:set', ({ id }) => { const p = store.profile(str(id, 64)); if (p) activateTab(p.id, p.activeTabId); return publicState(); });
  on('profile:tracker', ({ on: enabled }) => { store.setTrackerBlocking(store.state.activeProfileId, !!enabled); pushState(); return publicState(); });
  on('tab:add', () => { const p = store.activeProfile(); const t = store.addTab(p.id); activateTab(p.id, t.id); return publicState(); });
  on('tab:close', ({ tabId }) => { closeTab(store.state.activeProfileId, str(tabId, 64)); return publicState(); });
  on('tab:set', ({ tabId }) => { activateTab(store.state.activeProfileId, str(tabId, 64)); return publicState(); });
  on('nav:go', ({ input }) => {
    const p = store.activeProfile(); const tab = p.tabs.find(t => t.id === p.activeTabId);
    const url = normalizeUrl(str(input, 4096));
    store.updateTab(p.id, tab.id, { url });
    loadTabUrl(activeView().webContents, p, { ...tab, url });
    return publicState();
  });
  on('nav:back', () => { const wc = activeView().webContents; if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); return publicState(); });
  on('nav:forward', () => { const wc = activeView().webContents; if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); return publicState(); });
  on('nav:reload', () => { activeView().webContents.reload(); return publicState(); });
  on('nav:zoom', ({ delta, reset }) => {
    const p = store.activeProfile(); const tab = p.tabs.find(t => t.id === p.activeTabId);
    setZoom(p.id, tab.id, reset ? 1 : (tab.zoom || 1) + (Number(delta) || 0));
    return publicState();
  });
  on('find:run', ({ text, forward }) => {
    const wc = activeView().webContents; const q = str(text, 200);
    if (!q) { wc.stopFindInPage('clearSelection'); findResult = null; }
    else wc.findInPage(q, { forward: forward !== false, findNext: true });
    pushState(); return publicState();
  });
  on('find:stop', () => { activeView().webContents.stopFindInPage('clearSelection'); findResult = null; pushState(); return publicState(); });
  on('bookmark:toggle', () => {
    const p = store.activeProfile(); const tab = p.tabs.find(t => t.id === p.activeTabId);
    if (tab && /^https?:/i.test(tab.url)) store.toggleBookmark(p.id, tab.url, tab.title);
    pushState(); return publicState();
  });
  on('bookmark:remove', ({ url }) => { store.removeBookmark(store.state.activeProfileId, str(url, 4096)); pushState(); return publicState(); });
  on('bookmark:open', ({ url }) => { const p = store.activeProfile(); const t = store.addTab(p.id, str(url, 4096)); activateTab(p.id, t.id); return publicState(); });
  on('history:clear', () => { store.clearHistory(store.state.activeProfileId); pushState(); return publicState(); });
  on('download:open', ({ id }) => { const d = store.state.downloads.find(x => x.id === str(id, 64)); if (d) shell.openPath(d.path); return publicState(); });
  on('download:folder', ({ id }) => { const d = store.state.downloads.find(x => x.id === str(id, 64)); if (d) shell.showItemInFolder(d.path); return publicState(); });
  on('download:cancel', ({ id }) => { const item = downloadItems.get(str(id, 64)); if (item) item.cancel(); return publicState(); });
  on('download:clear', () => { store.clearDownloads(); pushState(); return publicState(); });
  on('panel:toggle', ({ panelId }) => { openPanel(str(panelId, 64)); return publicState(); });
  on('ext:install-store', async ({ input }) => {
    await installExtensionFromStore(store.activeProfile(), str(input, 2048));
    pushState(); return publicState();
  });
  on('ext:install-file', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Instalar extensão (.crx ou .zip)',
      filters: [{ name: 'Extensão do Chrome', extensions: ['crx', 'zip'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return publicState();
    await installExtensionFromBuffer(store.activeProfile(), fs.readFileSync(r.filePaths[0]), { kind: 'arquivo' });
    pushState(); return publicState();
  });
  on('ext:remove', async ({ extId }) => {
    const p = store.activeProfile(); const id = str(extId, 64);
    const ext = p.extensions.find(e => e.id === id);
    const ses = session.fromPartition(partitionOf(p.id));
    try { if (ses.removeExtension) await ses.removeExtension(id); } catch { /* já removida */ }
    if (ext) fs.rmSync(ext.path, { recursive: true, force: true });
    store.removeExtension(p.id, id);
    pushState(); return publicState();
  });
  on('group:create', ({ name, color, tabId }) => {
    store.createGroup(store.state.activeProfileId, str(name, 40) || 'Grupo', str(color, 7), str(tabId, 64) || null);
    pushState(); return publicState(); });
  on('group:rename', ({ groupId, name, color }) => {
    store.renameGroup(store.state.activeProfileId, str(groupId, 64), str(name, 40), str(color, 7));
    pushState(); return publicState(); });
  on('group:toggle', ({ groupId }) => {
    store.setGroupCollapsed(store.state.activeProfileId, str(groupId, 64)); pushState(); return publicState(); });
  on('group:close', ({ groupId }) => {
    const pid = store.state.activeProfileId;
    for (const t of store.closeGroup(pid, str(groupId, 64))) discardView(t.id);
    activateTab(pid, store.profile(pid).activeTabId); return publicState(); });
  on('group:ungroup', ({ groupId }) => {
    store.ungroup(store.state.activeProfileId, str(groupId, 64)); pushState(); return publicState(); });
  on('tab:assign-group', ({ tabId, groupId }) => {
    store.assignTabToGroup(store.state.activeProfileId, str(tabId, 64), groupId ? str(groupId, 64) : null);
    pushState(); return publicState(); });
  on('tab:reorder', ({ tabId, targetTabId }) => {
    store.reorderTab(store.state.activeProfileId, str(tabId, 64), str(targetTabId, 64));
    pushState(); return publicState(); });
  on('ui:vertical-tabs', ({ on: enabled }) => { store.setVerticalTabs(!!enabled); buildMenu(); pushState(); return publicState(); });
  on('menu:tab', ({ tabId }) => { tabContextMenu(store.state.activeProfileId, str(tabId, 64)); return publicState(); });
  on('menu:group', ({ groupId }) => { groupContextMenu(store.state.activeProfileId, str(groupId, 64)); return publicState(); });
  on('menu:profile', ({ id }) => { profileContextMenu(str(id, 64)); return publicState(); });
  on('app:new-window', () => { createWindow(); return publicState(); });
  on('app:print', () => { activeView().webContents.print(); return publicState(); });
  on('app:fullscreen', () => { win.setFullScreen(!win.isFullScreen()); return publicState(); });
  on('app:about', () => { showAbout(); return publicState(); });
  on('update:check', async () => { await runUpdateCycle(true); return publicState(); });
  on('update:install', async () => { if (updateInfo) await promptAndInstall(updateInfo); return publicState(); });
  on('update:postpone', () => { store.setUpdate({ postponedUntil: Date.now() + POSTPONE_MS }); pushState(); return publicState(); });
  on('update:open', () => { if (updateInfo && updateInfo.url) shell.openExternal(updateInfo.url); return publicState(); });
}

function createWindow() {
  if (!store) store = new Store(path.join(app.getPath('userData'), 'estado.json'));
  const w = new BrowserWindow({
    width: 1280, height: 820, minWidth: 760, minHeight: 480,
    title: 'Orion Navegador',
    icon: path.join(ROOT, 'brand', 'orion-navegador-icon-512.png'),
    backgroundColor: '#171221',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  windows.add(w); win = w;
  w.setMenuBarVisibility(true);
  buildMenu();
  w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  w.on('resize', layout);
  w.on('focus', () => { win = w; layout(); pushState(); });
  w.on('closed', () => { windows.delete(w); if (win === w) win = [...windows][0] || null; });
  w.webContents.once('did-finish-load', () => {
    const p = store.activeProfile();
    activateTab(p.id, p.activeTabId);
    setInterval(sweepDormant, 60 * 1000);
    runUpdateCycle(false);
    setInterval(() => runUpdateCycle(false), CHECK_INTERVAL_MS);
    if (process.env.ORION_SMOKE) {
      console.log('ORION_SMOKE_OK perfis=' + store.state.profiles.length + ' paineis=' + PANELS.map(x => x.id).join(','));
      setTimeout(() => app.quit(), 1200);
    }
  });
}

app.whenReady().then(async () => {
  // Widevine (castLabs ECS): aguarda o CDM quando a API existir; sem ela, segue normal.
  try { if (electron.components && electron.components.whenReady) await electron.components.whenReady(); } catch { /* sem CDM */ }
  registerIpc(); createWindow();
});
app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (e, url) => { if (!/^(https?|about|data|file):/i.test(url)) e.preventDefault(); });
});
