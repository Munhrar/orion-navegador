'use strict';
const electron = require('electron');
const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, dialog, Menu, clipboard } = electron;
const path = require('path');
const fs = require('fs');
const http = require('http');
const { Store, normalizeUrl } = require('./store');
const { isTrackerUrl, parseExtensionId, detectStoreExtension, WEBSTORE_URL, extractZip, uniqueFileName, clampZoom, shouldDiscard,
  isMuseUrl, chooseAvatarCandidate, AVATAR_PROBE_SCRIPT, computeLayout,
  chromeUserAgent, chromeClientHints, chromeMajor } = require('./lib');
const { PANELS } = require('./panels');
const { checkForUpdate, downloadUpdate, decideAutoUpdate, launchInstaller, CHECK_INTERVAL_MS, POSTPONE_MS } = require('./updater');

const ROOT = path.join(__dirname, '..', '..');
const SIDEBAR_W = 76;
const PANEL_W = 420;
const DORMANT_MS = 10 * 60 * 1000;
let win = null, store = null;
const windows = new Set();
let chromeH = 104, contentLeft = SIDEBAR_W, openPanelId = null, openDrawerId = null, updateInfo = null, findResult = null, findOpen = false;
let drawerView = null;  // gaveta (favoritos/histórico/...) em view própria, ao lado da página
let modalView = null;   // modal (perfil/grupo) em view própria NO TOPO de tudo
const views = new Map();       // tabId -> WebContentsView
const panelViews = new Map();  // panelId -> WebContentsView (sob demanda)
const configured = new Set();
const downloadItems = new Map();

const partitionOf = id => 'persist:perfil-' + id;
const newTabFile = () => path.join(__dirname, '..', 'renderer', 'newtab.html');

// Apresentação Chrome atual (versão real do Chromium do motor), sem
// Electron/Orion no UA — evita pop-up "Use o Chrome" e recusas de login,
// sem tocar em cookies/dados das sessões. Vale para abas, painéis e como
// fallback de qualquer webContents novo.
const CHROME_UA = chromeUserAgent({ platform: process.platform, arch: process.arch,
  chromeVersion: process.versions.chrome });
const CHROME_HINTS = chromeClientHints(process.versions.chrome);
try { app.userAgentFallback = CHROME_UA; } catch { /* sessão/aba abaixo cobrem */ }
function applyChromeIdentity(ses) {
  try { ses.setUserAgent(CHROME_UA); } catch { /* motor antigo: segue com o padrão */ }
}
function alignClientHints(ses) {
  // Só substitui Sec-CH-UA* que o motor já enviaria, para não contradizer o UA.
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const headers = { ...details.requestHeaders };
    for (const key of Object.keys(headers)) {
      const hint = CHROME_HINTS[key.toLowerCase()];
      if (hint) headers[key] = hint;
    }
    cb({ requestHeaders: headers });
  });
}

function configureSession(profile) {
  const ses = session.fromPartition(partitionOf(profile.id));
  applyChromeIdentity(ses); // antes de qualquer carga da sessão, toda vez
  if (configured.has(profile.id)) return;
  configured.add(profile.id);
  alignClientHints(ses);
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

function globalActiveTab() {
  const p = store.activeProfile();
  const found = p && p.activeTabId ? store.findTab(p.activeTabId) : null;
  return found || store.allTabs()[0] || null;
}
function publicState() {
  const active = globalActiveTab();
  const p = active ? active.profile : store.activeProfile();
  const tab = active ? active.tab : null;
  const view = tab ? views.get(tab.id) : null;
  return {
    version: app.getVersion(), update: updateInfo,
    profiles: store.state.profiles.map(x => ({ id: x.id, name: x.name, color: x.color, tabCount: x.tabs.length })),
    activeProfileId: p.id,
    // Abas de TODOS os perfis lado a lado; cada uma com cor/nome do seu perfil.
    tabs: store.allTabs().map(({ profile, tab: t }) => ({ ...t,
      profileName: profile.name, profileColor: profile.color,
      dormant: !views.has(t.id) && (!tab || t.id !== tab.id) })),
    groups: store.state.profiles.flatMap(x => (x.groups || []).map(g => ({ ...g, profileId: x.id }))),
    verticalTabs: !!(store.state.settings && store.state.settings.verticalTabs),
    activeTabId: tab ? tab.id : null,
    canBack: !!(view && view.webContents.navigationHistory.canGoBack()),
    canForward: !!(view && view.webContents.navigationHistory.canGoForward()),
    loading: !!(view && view.webContents.isLoading()),
    zoom: tab ? tab.zoom || 1 : 1,
    isBookmarked: !!(tab && p.bookmarks.some(b => b.url === tab.url)),
    bookmarks: p.bookmarks, history: p.history.slice(0, 100),
    downloads: store.state.downloads.slice(0, 50),
    extensions: p.extensions, trackerBlocking: p.trackerBlocking,
    // Página de extensão da loja na aba ativa: permite instalar direto.
    storeExtension: (() => { const d = tab && detectStoreExtension(tab.url);
      return d ? { ...d, installed: p.extensions.some(e => e.id === d.id) } : null; })(),
    panels: PANELS.map(x => ({ id: x.id, name: x.name, icon: x.icon, kind: x.kind, note: x.note })),
    openPanelId, openDrawerId, findResult,
  };
}
function pushState() {
  const s = publicState();
  for (const w of windows) if (!w.isDestroyed()) w.webContents.send('state:changed', s);
  if (drawerView && !drawerView.webContents.isDestroyed()) drawerView.webContents.send('state:changed', s);
}

function layout() {
  if (!win || win.isDestroyed()) return;
  // Painel/gaveta marcados abertos mas sem view viva não reservam faixa:
  // sem isto sobrava uma faixa escura (420px) à direita com a página
  // sem ocupar a largura toda, mesmo com tudo fechado na tela.
  if (openPanelId) {
    const pv = panelViews.get(openPanelId);
    if (!pv || pv.webContents.isDestroyed()) openPanelId = null;
  }
  if (openDrawerId && (!drawerView || drawerView.webContents.isDestroyed())) openDrawerId = null;
  const [w, h] = win.getContentSize();
  // Painel/gaveta abrem AO LADO da página, abaixo da barra superior:
  // chromeH não muda, a barra nunca some e a página recentraliza na
  // área visível. Fechar restaura os bounds originais.
  const box = computeLayout({ width: w, height: h, chromeH, contentLeft,
    panelOpen: !!openPanelId, drawerOpen: !!openDrawerId });
  const active = globalActiveTab();
  for (const [tabId, view] of views) {
    const visible = !!active && active.tab.id === tabId;
    view.setVisible(!!visible);
    if (visible) view.setBounds(box.tab);
  }
  if (drawerView && !drawerView.webContents.isDestroyed()) {
    drawerView.setVisible(!!box.drawer);
    if (box.drawer) { drawerView.setBounds(box.drawer); try { win.contentView.addChildView(drawerView); } catch {} }
  }
  for (const [pid, view] of panelViews) {
    const visible = pid === openPanelId;
    view.setVisible(visible);
    if (visible && box.panel) { view.setBounds(box.panel); try { win.contentView.addChildView(view); } catch {} }
  }
  // Modal por último = no topo da página/painel/gaveta. Sem isto o formulário
  // (no renderer principal) ficava escondido atrás da view nativa da página
  // e só o escurecimento aparecia nas bordas — tela apagada, sem diálogo.
  if (modalView && !modalView.webContents.isDestroyed()) {
    modalView.setVisible(true);
    modalView.setBounds({ x: 0, y: 0, width: w, height: h });
    try { win.contentView.addChildView(modalView); } catch {}
  }
}
// Relayout no próximo tick: maximizar/restaurar/fechar painel pode disparar
// o evento antes do tamanho final da janela valer — sem isto a página ficava
// com os bounds antigos e sobrava faixa vazia na direita.
let layoutQueued = false;
function scheduleLayout() {
  if (layoutQueued) return;
  layoutQueued = true;
  setImmediate(() => { layoutQueued = false; layout(); });
}

const DRAWERS = ['bookmarks', 'history', 'downloads', 'extensions', 'settings'];
// Gaveta em WebContentsView própria (mesmo renderer, modo gaveta): abrir não
// expande o cabeçalho nem empurra a barra superior — só ocupa a faixa ao
// lado da página, como os painéis Orion.
function setDrawer(name) {
  openDrawerId = DRAWERS.includes(name) ? name : null;
  if (openDrawerId && win && !win.isDestroyed()) {
    if (!drawerView || drawerView.webContents.isDestroyed()) {
      drawerView = new WebContentsView({ webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
      }});
      win.contentView.addChildView(drawerView);
      drawerView.webContents.once('did-finish-load', pushState);
    }
    drawerView.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'),
      { query: { drawer: openDrawerId } }).catch(() => {});
  }
  layout(); scheduleLayout(); pushState();
}

// Modal em WebContentsView própria, translúcida e no topo: o formulário
// aparece claro sobre a página; cancelar/concluir remove a view e o layout
// volta exatamente ao que era (página/painel/gaveta intactos).
function closeModalView() {
  if (!modalView) return;
  const view = modalView; modalView = null;
  for (const w of windows) { try { w.contentView.removeChildView(view); } catch {} }
  try { view.webContents.close(); } catch { /* já fechada */ }
  layout(); scheduleLayout(); pushState();
  if (win && !win.isDestroyed()) win.webContents.focus();
}
function openModalView(kind, params) {
  if (!win || win.isDestroyed()) return;
  if (modalView && !modalView.webContents.isDestroyed()) { modalView.webContents.focus(); return; }
  modalView = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, 'preload.js'),
    sandbox: true, contextIsolation: true, nodeIntegration: false,
  }});
  try { modalView.setBackgroundColor('#00000000'); } catch { /* fundo do CSS cobre */ }
  win.contentView.addChildView(modalView);
  modalView.webContents.once('did-finish-load', () => {
    if (modalView && !modalView.webContents.isDestroyed()) modalView.webContents.focus();
  });
  modalView.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'),
    { query: { modal: kind, ...(params || {}) } }).catch(() => closeModalView());
  layout(); scheduleLayout();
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

const avatarProbing = new Set();
// Coleta o avatar da assistente na página do Muse (só leitura do DOM da aba,
// na sessão do perfil dela; nada é enviado para fora). Sem avatar, fica o favicon.
function probeAvatar(tab) {
  const view = views.get(tab.id);
  if (!view || avatarProbing.has(tab.id) || !isMuseUrl(view.webContents.getURL())) return;
  avatarProbing.add(tab.id);
  view.webContents.executeJavaScript(AVATAR_PROBE_SCRIPT, true)
    .then(candidates => {
      const found = store.findTab(tab.id); if (!found) return;
      const icon = chooseAvatarCandidate(candidates, view.webContents.getURL());
      if (icon && icon !== found.tab.icon) {
        store.updateTab(found.profile.id, tab.id, { icon });
        pushState();
      }
    })
    .catch(() => {})
    .finally(() => avatarProbing.delete(tab.id));
}
function ensureView(profile, tab) {
  profile = store.profile(tab.profileId) || profile;
  let view = views.get(tab.id);
  if (view) { try { win.contentView.addChildView(view); } catch {} return view; }
  configureSession(profile);
  view = new WebContentsView({ webPreferences: {
    partition: partitionOf(profile.id), sandbox: true, contextIsolation: true, nodeIntegration: false,
  }});
  views.set(tab.id, view);
  win.contentView.addChildView(view);
  const wc = view.webContents;
  try { wc.setUserAgent(CHROME_UA); } catch { /* sessão já cobre */ }
  wc.setZoomFactor(tab.zoom || 1);
  layout(); // bounds certos desde a criação, sem faixa vazia até o próximo resize
  const sync = () => {
    const url = wc.getURL();
    const isNewTab = url.startsWith('file://') && url.includes('newtab.html');
    const found = store.findTab(tab.id); if (!found) return;
    const patch = { url: isNewTab ? 'about:blank' : url, title: isNewTab ? 'Nova aba' : (wc.getTitle() || tab.title) };
    // Saiu do Muse: avatar não vale mais para esta aba. Mudou de site: favicon antigo sai.
    if (!isMuseUrl(url) && found.tab.icon) patch.icon = null;
    try {
      if (new URL(found.tab.url).origin !== new URL(url).origin && found.tab.favicon) patch.favicon = null;
    } catch { /* about:blank etc. */ }
    store.updateTab(found.profile.id, tab.id, patch);
    if (!isNewTab) store.addHistory(found.profile.id, url, wc.getTitle());
    pushState();
    if (isMuseUrl(url)) setTimeout(() => probeAvatar(tab), 700);
  };
  wc.on('did-navigate', sync);
  wc.on('did-navigate-in-page', sync);
  wc.on('page-title-updated', sync);
  wc.on('did-start-loading', pushState);
  wc.on('did-stop-loading', () => { pushState(); probeAvatar(tab); });
  wc.on('page-favicon-updated', (_e, favicons) => {
    const found = store.findTab(tab.id); if (!found || !favicons || !favicons.length) return;
    if (found.tab.favicon !== favicons[0]) {
      store.updateTab(found.profile.id, tab.id, { favicon: favicons[0] });
      pushState();
    }
  });
  wc.on('found-in-page', (_e, r) => { findResult = { active: r.activeMatchOrdinal, total: r.matches }; pushState(); });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) { const owner = (store.findTab(tab.id) || {}).profile || profile;
      const t = store.addTab(owner.id, url); activateTab(owner.id, t.id); }
    return { action: 'deny' };
  });
  wc.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    const k = input.key.toLowerCase();
    if (mod && k === 't') { const owner = (store.findTab(tab.id) || {}).profile || profile;
      const t = store.addTab(owner.id); activateTab(owner.id, t.id); }
    else if (mod && k === 'w') closeTab(tab.id);
    else if (mod && (k === 'l' || k === 'f' || k === 'd')) { win.webContents.focus(); win.webContents.send('ui:shortcut', k); }
    else if (k === 'escape' && findOpen) { _e.preventDefault(); win.webContents.focus(); win.webContents.send('ui:shortcut', 'escape'); }
    else if (mod && (k === '=' || k === '+')) setZoom(profile.id, tab.id, (tab.zoom || 1) + 0.1);
    else if (mod && k === '-') setZoom(profile.id, tab.id, (tab.zoom || 1) - 0.1);
    else if (mod && k === '0') setZoom(profile.id, tab.id, 1);
  });
  wc.on('context-menu', (_e, params) => pageContextMenu((store.findTab(tab.id) || {}).profile || profile, tab, params));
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
  let found = tabId ? store.findTab(tabId) : null;
  if (!found) {
    const p = store.profile(profileId) || store.activeProfile();
    if (!p.tabs.length) store.addTab(p.id);
    found = store.findTab(p.activeTabId) || store.allTabs().find(x => x.profile.id === p.id);
  }
  if (!found) return;
  store.setActiveTab(found.profile.id, found.tab.id);
  store.updateTab(found.profile.id, found.tab.id, { lastActiveAt: Date.now() });
  ensureView(found.profile, found.tab);
  layout(); pushState();
}
function discardView(tabId) {
  const v = views.get(tabId);
  if (v) { for (const w of windows) { try { w.contentView.removeChildView(v); } catch {} } v.webContents.close(); views.delete(tabId); }
}
function closeTab(tabId) {
  const found = store.findTab(tabId);
  const ownerId = found ? found.profile.id : store.state.activeProfileId;
  discardView(tabId);
  store.closeTab(ownerId, tabId);
  const owner = store.profile(ownerId);
  const next = (owner && owner.activeTabId && store.findTab(owner.activeTabId)) || store.allTabs()[0];
  if (next) activateTab(next.profile.id, next.tab.id);
  layout(); pushState();
}
function activeView() {
  const active = globalActiveTab();
  return views.get(active.tab.id) || ensureView(active.profile, active.tab);
}
// Abas dormentes: descarta a view de abas inativas há muito tempo (RAM),
// de qualquer perfil — abas de outros perfis abertas ao lado continuam vivas
// até dormirem; a ativa e as fixadas nunca dormem.
function sweepDormant() {
  const now = Date.now();
  const active = globalActiveTab();
  for (const { tab } of store.allTabs())
    if (views.has(tab.id) && !tab.pinned && shouldDiscard(tab, active ? active.tab.id : null, now, DORMANT_MS))
      discardView(tab.id);
  // Avatar do Muse pode trocar ao mudar de conversa: reconfere as abas do Muse abertas.
  for (const { tab } of store.allTabs()) if (views.has(tab.id)) probeAvatar(tab);
  layout(); pushState();
}

// Painel local (Merlin): sonda antes de carregar; sem resposta, tela Orion
// explicando — nunca a faixa branca de um loadURL que falhou em silêncio.
function probePanel(url, timeoutMs = 1500) {
  return new Promise(resolve => {
    let req;
    try { req = http.get(url, res => { res.resume(); resolve(res.statusCode < 500); }); }
    catch { return resolve(false); }
    req.on('error', () => resolve(false));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve(false); });
  });
}
function showPanelOffline(panel, view) {
  const file = path.join(__dirname, '..', 'renderer', 'panel-offline.html');
  view.webContents.loadFile(file, { query: { name: panel.name } }).catch(() => {});
}
async function loadPanelUrl(panel, view) {
  const ok = await probePanel(panel.url);
  if (view.webContents.isDestroyed()) return;
  if (!ok) return showPanelOffline(panel, view);
  view.webContents.loadURL(panel.url).catch(() => showPanelOffline(panel, view));
}
function tryOpenMerlin() {
  const candidates = process.platform === 'win32' ? [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Merlin Driver', 'Merlin Driver.exe'),
    path.join(process.env.ProgramFiles || '', 'Merlin Driver', 'Merlin Driver.exe'),
  ] : ['/usr/bin/merlin-driver', '/opt/Merlin Driver/merlin-driver'];
  for (const c of candidates) if (c && fs.existsSync(c)) { shell.openPath(c).catch(() => {}); return true; }
  return false;
}

function openPanel(panelId) {
  const panel = PANELS.find(x => x.id === panelId);
  if (!panel) return;
  openPanelId = openPanelId === panelId ? null : panelId;
  if (openPanelId && !panelViews.has(panelId)) {
    applyChromeIdentity(session.fromPartition('persist:painel-' + panelId));
    const view = new WebContentsView({ webPreferences: {
      partition: 'persist:painel-' + panelId, sandbox: true, contextIsolation: true, nodeIntegration: false,
    }});
    panelViews.set(panelId, view);
    win.contentView.addChildView(view);
    try { view.webContents.setUserAgent(CHROME_UA); } catch { /* sessão já cobre */ }
    view.webContents.on('will-navigate', (e, url) => {
      if (url.startsWith('orion-panel://retry')) { e.preventDefault(); loadPanelUrl(panel, view); }
      else if (url.startsWith('orion-panel://open-app')) { e.preventDefault(); tryOpenMerlin(); setTimeout(() => loadPanelUrl(panel, view), 2500); }
    });
    view.webContents.on('did-fail-load', (_e, code, _desc, validatedURL, isMainFrame) => {
      if (isMainFrame && code !== -3 && /^https?:/.test(validatedURL || '')) showPanelOffline(panel, view);
    });
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) { const p = globalActiveTab().profile; const t = store.addTab(p.id, url); activateTab(p.id, t.id); }
      return { action: 'deny' };
    });
    if (panel.kind === 'reserved') view.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'panel-reserved.html'), { query: { name: panel.name, icon: panel.icon } }).catch(() => {});
    else if (panel.kind === 'file') view.webContents.loadFile(path.join(ROOT, panel.file)).catch(() => showPanelOffline(panel, view));
    else loadPanelUrl(panel, view);
  }
  // Reabrir painel que ficou na tela offline: tenta carregar de novo.
  if (openPanelId && panel.kind === 'url') {
    const v = panelViews.get(panelId);
    if (v && v.webContents.getURL().includes('panel-offline')) loadPanelUrl(panel, v);
  }
  layout(); scheduleLayout(); pushState();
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
  if (!id) throw new Error('não achei a extensão aí. Cole o endereço completo da página dela na Chrome Web Store (ex.: chromewebstore.google.com/detail/nome/…), ou abra a loja pelo botão acima, entre na página da extensão e toque em “Instalar esta extensão”.');
  const url = 'https://clients2.google.com/service/update2/crx?response=redirect'
    + '&prodversion=' + chromeMajor(process.versions.chrome) + '.0.0.0&acceptformat=crx2,crx3'
    + '&x=' + encodeURIComponent('id=' + id + '&installsource=ondemand&uc');
  const res = await fetch(url, { headers: { 'User-Agent': CHROME_UA } });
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


async function openFileDialog() {
  const r = await dialog.showOpenDialog(win, { title: 'Abrir arquivo',
    properties: ['openFile'],
    filters: [{ name: 'Páginas e documentos', extensions: ['html','htm','pdf','txt','md','png','jpg','jpeg','gif','webp','svg','mp4','webm','mp3'] },
      { name: 'Todos os arquivos', extensions: ['*'] }] });
  if (r.canceled || !r.filePaths[0]) return;
  const { profile } = globalActiveTab();
  const t = store.addTab(profile.id, 'file://' + r.filePaths[0].replace(/\\/g, '/'));
  activateTab(profile.id, t.id);
}
async function saveCurrentPage() {
  const { tab } = globalActiveTab();
  const r = await dialog.showSaveDialog(win, { defaultPath: (tab.title || 'pagina') + '.html' });
  if (!r.canceled && r.filePath) activeView().webContents.savePage(r.filePath, 'HTMLComplete').catch(() => {});
}
function showShortcuts() {
  dialog.showMessageBox(win, { type: 'info', title: 'Atalhos do Orion Navegador',
    message: 'Atalhos de teclado',
    detail: ['Ctrl+T — nova aba', 'Ctrl+N — nova janela', 'Ctrl+W — fechar aba',
      'Ctrl+L — barra de endereço', 'Ctrl+F — buscar na página', 'Ctrl+D — favoritar',
      'Ctrl+S — salvar página', 'Ctrl+P — imprimir', 'Ctrl+O — abrir arquivo',
      'Ctrl+Q — sair', 'Ctrl+ + / − / 0 — zoom', 'F11 — tela cheia', 'Esc — fechar busca/painel'].join('\n'),
    buttons: ['OK'] });
}
function reportProblem() {
  shell.openExternal('https://github.com/Munhrar/orion-navegador/issues/new');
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
function tabContextMenu(tabId) {
  const found = store.findTab(tabId); if (!found) return;
  const { profile: p, tab } = found;
  Menu.buildFromTemplate([
    { label: 'Perfil desta aba: ' + p.name, enabled: false },
    { label: 'Trocar perfil desta aba', submenu: store.state.profiles.map(target => ({
        label: (target.id === p.id ? '✓ ' : '') + target.name,
        click: () => {
          if (target.id === p.id) return;
          discardView(tabId); // fecha a sessão antiga; recarrega na do novo perfil
          const moved = store.setTabProfile(tabId, target.id);
          if (moved) activateTab(target.id, moved.id);
        } })) },
    profileSubmenu('Abrir nova aba em outro perfil', target => {
      const t = store.addTab(target.id, tab.url); activateTab(target.id, t.id);
    }),
    { type: 'separator' },
    { label: tab.pinned ? 'Desafixar aba' : 'Fixar aba', click: () => { store.updateTab(p.id, tabId, { pinned: !tab.pinned }); pushState(); } },
    { label: 'Duplicar aba', click: () => { const t = store.duplicateTab(p.id, tabId); if (t) activateTab(p.id, t.id); } },
    { label: 'Recarregar aba', click: () => { const v = views.get(tabId); if (v) v.webContents.reload(); else activateTab(p.id, tabId); } },
    { type: 'separator' },
    { label: 'Grupo de abas', submenu: [
      { label: 'Novo grupo com esta aba…', click: () => win.webContents.send('ui:group-edit', { tabId }) },
      ...p.groups.map(g => ({ label: (tab.groupId === g.id ? '✓ ' : '') + g.name,
        click: () => { store.assignTabToGroup(p.id, tabId, g.id); pushState(); } })),
      ...(tab.groupId ? [{ type: 'separator' },
        { label: 'Tirar do grupo', click: () => { store.assignTabToGroup(p.id, tabId, null); pushState(); } }] : []),
    ]},
    { type: 'separator' },
    { label: 'Fechar outras abas deste perfil', click: () => {
        for (const t of store.closeOtherTabs(p.id, tabId)) discardView(t.id);
        activateTab(p.id, tabId);
      } },
    { label: 'Fechar aba', click: () => closeTab(tabId) },
  ]).popup({ window: win });
}
function groupContextMenu(groupId) {
  const found = store.findGroup(groupId); if (!found) return;
  const { profile: p, group: g } = found;
  const profileId = p.id;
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
        const next = store.allTabs()[0]; if (next) activateTab(next.profile.id, next.tab.id); } },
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
function openExtensionStore() {
  const p = globalActiveTab().profile;
  const t = store.addTab(p.id, WEBSTORE_URL); activateTab(p.id, t.id); setDrawer(null);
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
      { label: 'Nova aba (perfil da aba atual)', accelerator: 'CmdOrCtrl+T', click: () => { const p = globalActiveTab().profile; const t = store.addTab(p.id); activateTab(p.id, t.id); } },
      profileSubmenu('Nova aba em outro perfil', p => { const t = store.addTab(p.id); activateTab(p.id, t.id); }),
      { label: 'Nova janela', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
      { label: 'Novo perfil (sem limite)', click: () => { const p = store.addProfile('Novo perfil'); activateTab(p.id, p.activeTabId); } },
      { label: 'Extensões…', click: () => setDrawer('extensions') },
      { type: 'separator' },
      { label: 'Abrir arquivo…', accelerator: 'CmdOrCtrl+O', click: () => openFileDialog() },
      { type: 'separator' },
      { label: 'Salvar página…', accelerator: 'CmdOrCtrl+S', click: () => saveCurrentPage() },
      { label: 'Imprimir…', accelerator: 'CmdOrCtrl+P', click: () => activeView().webContents.print() },
      { type: 'separator' },
      { label: 'Configurações do perfil', click: () => setDrawer('settings') },
      { label: 'Sair', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
    ]},
    { label: 'Editar', submenu: [
      { label: 'Buscar na página', accelerator: 'CmdOrCtrl+F', click: () => { win.webContents.focus(); win.webContents.send('ui:shortcut', 'f'); } },
      { label: 'Copiar', role: 'copy' }, { label: 'Colar', role: 'paste' },
    ]},
    { label: 'Exibir', submenu: [
      { label: 'Aumentar zoom', accelerator: 'CmdOrCtrl+=', click: () => { const { profile: p, tab: t } = globalActiveTab(); setZoom(p.id, t.id, (t.zoom || 1) + 0.1); } },
      { label: 'Diminuir zoom', accelerator: 'CmdOrCtrl+-', click: () => { const { profile: p, tab: t } = globalActiveTab(); setZoom(p.id, t.id, (t.zoom || 1) - 0.1); } },
      { label: 'Zoom 100%', accelerator: 'CmdOrCtrl+0', click: () => { const { profile: p, tab: t } = globalActiveTab(); setZoom(p.id, t.id, 1); } },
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
      { type: 'separator' },
      { label: 'Atalhos de teclado', click: showShortcuts },
      { label: 'Relatar um problema…', click: reportProblem },
    ]},
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const validSender = e => [...windows].some(w => !w.isDestroyed() && e.sender === w.webContents)
  || !!(drawerView && !drawerView.webContents.isDestroyed() && e.sender === drawerView.webContents)
  || !!(modalView && !modalView.webContents.isDestroyed() && e.sender === modalView.webContents);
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
    const next = store.allTabs()[0]; if (next) activateTab(next.profile.id, next.tab.id);
    return publicState();
  });
  on('profile:set', ({ id }) => { const p = store.profile(str(id, 64)); if (p) activateTab(p.id, p.activeTabId); return publicState(); });
  on('profile:tracker', ({ on: enabled }) => { store.setTrackerBlocking(globalActiveTab().profile.id, !!enabled); pushState(); return publicState(); });
  on('tab:add', ({ profileId }) => {
    const p = store.profile(str(profileId, 64)) || globalActiveTab().profile;
    const t = store.addTab(p.id); activateTab(p.id, t.id); return publicState(); });
  on('tab:close', ({ tabId }) => { closeTab(str(tabId, 64)); return publicState(); });
  on('tab:set', ({ tabId }) => { activateTab(null, str(tabId, 64)); return publicState(); });
  on('nav:go', ({ input }) => {
    const { profile: p, tab } = globalActiveTab();
    const url = normalizeUrl(str(input, 4096));
    store.updateTab(p.id, tab.id, { url });
    loadTabUrl(activeView().webContents, p, { ...tab, url });
    return publicState();
  });
  on('nav:back', () => { const wc = activeView().webContents; if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); return publicState(); });
  on('nav:forward', () => { const wc = activeView().webContents; if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); return publicState(); });
  on('nav:reload', () => { activeView().webContents.reload(); return publicState(); });
  on('nav:zoom', ({ delta, reset }) => {
    const { profile: p, tab } = globalActiveTab();
    setZoom(p.id, tab.id, reset ? 1 : (tab.zoom || 1) + (Number(delta) || 0));
    return publicState();
  });
  on('find:run', ({ text, forward }) => {
    const wc = activeView().webContents; const q = str(text, 200);
    if (!q) { wc.stopFindInPage('clearSelection'); findResult = null; }
    else wc.findInPage(q, { forward: forward !== false, findNext: true });
    pushState(); return publicState();
  });
  on('find:set-open', ({ open }) => { findOpen = !!open; return publicState(); });
  on('find:stop', () => { findOpen = false; try { activeView().webContents.stopFindInPage('clearSelection'); } catch {} findResult = null; pushState(); return publicState(); });
  on('bookmark:toggle', () => {
    const { profile: p, tab } = globalActiveTab();
    if (tab && /^https?:/i.test(tab.url)) store.toggleBookmark(p.id, tab.url, tab.title);
    pushState(); return publicState();
  });
  on('bookmark:remove', ({ url }) => { store.removeBookmark(globalActiveTab().profile.id, str(url, 4096)); pushState(); return publicState(); });
  on('bookmark:open', ({ url }) => { const p = globalActiveTab().profile; const t = store.addTab(p.id, str(url, 4096)); activateTab(p.id, t.id); return publicState(); });
  on('history:clear', () => { store.clearHistory(globalActiveTab().profile.id); pushState(); return publicState(); });
  on('download:open', ({ id }) => { const d = store.state.downloads.find(x => x.id === str(id, 64)); if (d) shell.openPath(d.path); return publicState(); });
  on('download:folder', ({ id }) => { const d = store.state.downloads.find(x => x.id === str(id, 64)); if (d) shell.showItemInFolder(d.path); return publicState(); });
  on('download:cancel', ({ id }) => { const item = downloadItems.get(str(id, 64)); if (item) item.cancel(); return publicState(); });
  on('download:clear', () => { store.clearDownloads(); pushState(); return publicState(); });
  on('panel:toggle', ({ panelId }) => { openPanel(str(panelId, 64)); return publicState(); });
  on('drawer:toggle', ({ name }) => { const n = str(name, 32); setDrawer(openDrawerId === n ? null : n); return publicState(); });
  on('drawer:open', ({ name }) => { setDrawer(str(name, 32)); return publicState(); });
  on('drawer:close', () => { setDrawer(null); return publicState(); });
  on('ext:open-store', () => { openExtensionStore();
    pushState(); return publicState(); });
  on('ext:install-current', async () => { const a = globalActiveTab();
    const d = a.tab && detectStoreExtension(a.tab.url);
    if (!d) throw new Error('a aba atual não é a página de uma extensão da Chrome Web Store. Abra a loja, entre na página da extensão e tente de novo.');
    await installExtensionFromStore(a.profile, d.id); pushState(); return publicState(); });
  on('ext:install-store', async ({ input }) => {
    await installExtensionFromStore(globalActiveTab().profile, str(input, 2048));
    pushState(); return publicState();
  });
  on('ext:install-file', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Instalar extensão (.crx ou .zip)',
      filters: [{ name: 'Extensão do Chrome', extensions: ['crx', 'zip'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return publicState();
    await installExtensionFromBuffer(globalActiveTab().profile, fs.readFileSync(r.filePaths[0]), { kind: 'arquivo' });
    pushState(); return publicState();
  });
  on('ext:remove', async ({ extId }) => {
    const p = globalActiveTab().profile; const id = str(extId, 64);
    const ext = p.extensions.find(e => e.id === id);
    const ses = session.fromPartition(partitionOf(p.id));
    try { if (ses.removeExtension) await ses.removeExtension(id); } catch { /* já removida */ }
    if (ext) fs.rmSync(ext.path, { recursive: true, force: true });
    store.removeExtension(p.id, id);
    pushState(); return publicState();
  });
  on('group:create', ({ name, color, tabId }) => {
    const owner = (tabId && store.findTab(str(tabId, 64)) || globalActiveTab()).profile;
    store.createGroup(owner.id, str(name, 40) || 'Grupo', str(color, 7), str(tabId, 64) || null);
    pushState(); return publicState(); });
  on('group:rename', ({ groupId, name, color }) => {
    const f = store.findGroup(str(groupId, 64));
    if (f) store.renameGroup(f.profile.id, f.group.id, str(name, 40), str(color, 7));
    pushState(); return publicState(); });
  on('group:toggle', ({ groupId }) => {
    const f = store.findGroup(str(groupId, 64));
    if (f) store.setGroupCollapsed(f.profile.id, f.group.id);
    pushState(); return publicState(); });
  on('group:close', ({ groupId }) => {
    const f = store.findGroup(str(groupId, 64));
    if (f) for (const t of store.closeGroup(f.profile.id, f.group.id)) discardView(t.id);
    const next = store.allTabs()[0]; if (next) activateTab(next.profile.id, next.tab.id);
    return publicState(); });
  on('group:ungroup', ({ groupId }) => {
    const f = store.findGroup(str(groupId, 64));
    if (f) store.ungroup(f.profile.id, f.group.id);
    pushState(); return publicState(); });
  on('tab:assign-group', ({ tabId, groupId }) => {
    const f = store.findTab(str(tabId, 64));
    if (f) store.assignTabToGroup(f.profile.id, f.tab.id, groupId ? str(groupId, 64) : null);
    pushState(); return publicState(); });
  on('tab:reorder', ({ tabId, targetTabId }) => {
    store.reorderTab(null, str(tabId, 64), str(targetTabId, 64));
    pushState(); return publicState(); });
  on('ui:vertical-tabs', ({ on: enabled }) => { store.setVerticalTabs(!!enabled); buildMenu(); pushState(); return publicState(); });
  on('ui:open-profile-modal', ({ id }) => {
    const p = id ? store.profile(str(id, 64)) : null;
    openModalView('profile', p ? { id: p.id, name: p.name, color: p.color } : {});
    return publicState(); });
  on('ui:open-group-modal', ({ groupId, tabId }) => {
    const f = groupId ? store.findGroup(str(groupId, 64)) : null;
    openModalView('group', f ? { groupId: f.group.id, name: f.group.name, color: f.group.color }
      : { tabId: str(tabId, 64) });
    return publicState(); });
  on('ui:close-modal', () => { closeModalView(); return publicState(); });
  on('menu:tab', ({ tabId }) => { tabContextMenu(str(tabId, 64)); return publicState(); });
  on('menu:group', ({ groupId }) => { groupContextMenu(str(groupId, 64)); return publicState(); });
  on('menu:profile', ({ id }) => { profileContextMenu(str(id, 64)); return publicState(); });
  on('app:new-window', () => { createWindow(); return publicState(); });
  on('app:print', () => { activeView().webContents.print(); return publicState(); });
  on('app:fullscreen', () => { win.setFullScreen(!win.isFullScreen()); return publicState(); });
  on('app:about', () => { showAbout(); return publicState(); });
  on('app:open-file', async () => { await openFileDialog(); return publicState(); });
  on('app:save-page', async () => { await saveCurrentPage(); return publicState(); });
  on('app:quit', () => { app.quit(); return publicState(); });
  on('app:shortcuts', () => { showShortcuts(); return publicState(); });
  on('app:report-problem', () => { reportProblem(); return publicState(); });
  on('update:check', async () => { await runUpdateCycle(true); return publicState(); });
  on('update:install', async () => { if (updateInfo) await promptAndInstall(updateInfo); return publicState(); });
  on('update:postpone', () => { store.setUpdate({ postponedUntil: Date.now() + POSTPONE_MS }); pushState(); return publicState(); });
  on('update:open', () => { if (updateInfo && updateInfo.url) shell.openExternal(updateInfo.url); return publicState(); });
}

// Smoke headless (ORION_SMOKE=1): abre o modal de perfil sobre a página,
// confere formulário visível e bounds cheios, fecha e confere a página
// ocupando a largura toda e o UA Chrome sem Electron/Orion.
async function runSmoke() {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  try {
    // Cabeçalho de navegador normal: perfis, abas (largura toda, sem
    // scrollbar) e endereço em linhas separadas, nessa ordem.
    const head = await win.webContents.executeJavaScript(
      "(() => { const r = id => document.getElementById(id).getBoundingClientRect();"
      + " const tabs = document.getElementById('tabs');"
      + " const modelo = tabs.querySelector('.tab');"
      + " for (let i = 0; modelo && i < 11; i++) tabs.append(modelo.cloneNode(true));"
      + " const t = r('tabs'), row = r('tabs-row'), nav = r('nav-row'), prof = r('profiles-row');"
      + " const primeira = tabs.querySelector('.tab').getBoundingClientRect();"
      + " return { ordem: prof.bottom <= row.top + 1 && row.bottom <= nav.top + 1,"
      + " largura: t.width, linha: row.width, semScroll: tabs.scrollWidth <= tabs.clientWidth + 1,"
      + " abaMin: primeira.width, addDepois: r('add-tab').left >= t.right - 1 }; })()");
    const headOk = head.ordem && head.semScroll && head.addDepois
      && head.largura > head.linha * 0.6 && head.abaMin >= 70;
    openModalView('profile', {});
    await wait(800);
    const info = await modalView.webContents.executeJavaScript(
      "({ title: document.getElementById('modal-title').textContent,"
      + " visible: !document.getElementById('modal').hidden,"
      + " formW: document.getElementById('modal-form').getBoundingClientRect().width,"
      + " focused: document.activeElement && document.activeElement.id })");
    const [cw, ch] = win.getContentSize();
    const mb = modalView.getBounds();
    closeModalView();
    await wait(200);
    const active = globalActiveTab();
    const tv = views.get(active.tab.id);
    const tb = tv.getBounds();
    const ua = tv.webContents.getUserAgent();
    const modalOk = info.visible && info.formW > 200 && info.title === 'Novo perfil'
      && mb.x === 0 && mb.y === 0 && mb.width === cw && mb.height === ch && !modalView;
    const layoutOk = tb.x + tb.width === cw;
    const uaOk = /Chrome\/\d+\.0\.0\.0/.test(ua) && !/Electron|Orion/.test(ua);
    console.log('ORION_SMOKE_OK perfis=' + store.state.profiles.length
      + ' paineis=' + PANELS.map(x => x.id).join(',')
      + ' modal=' + (modalOk ? 'ok' : 'FALHOU ' + JSON.stringify({ info, mb, cw, ch }))
      + ' layout=' + (layoutOk ? 'ok' : 'FALHOU ' + JSON.stringify({ tb, cw }))
      + ' ua=' + (uaOk ? 'ok' : 'FALHOU ' + ua)
      + ' cabecalho=' + (headOk ? 'ok' : 'FALHOU ' + JSON.stringify(head)));
  } catch (e) {
    console.log('ORION_SMOKE_FALHOU ' + String(e && e.message || e));
  }
  setTimeout(() => app.quit(), 300);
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
  w.on('resize', () => { if (win === w) { layout(); scheduleLayout(); } });
  for (const ev of ['maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen', 'show'])
    w.on(ev, () => { if (win === w) { layout(); scheduleLayout(); } });
  w.on('focus', () => { win = w; layout(); scheduleLayout(); pushState(); });
  w.on('closed', () => { windows.delete(w); if (win === w) win = [...windows][0] || null; });
  w.webContents.once('did-finish-load', () => {
    const active = globalActiveTab();
    activateTab(active.profile.id, active.tab.id);
    setInterval(sweepDormant, 60 * 1000);
    runUpdateCycle(false);
    setInterval(() => runUpdateCycle(false), CHECK_INTERVAL_MS);
    if (process.env.ORION_SMOKE) runSmoke();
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
