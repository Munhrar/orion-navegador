'use strict';
const electron = require('electron');
const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, dialog, Menu, clipboard } = electron;
const path = require('path');
const fs = require('fs');
const http = require('http');
const { Store, normalizeUrl, duplicateProfileCleanup, isProfileEmpty } = require('./store');
const { isTrackerUrl, parseExtensionId, detectStoreExtension, WEBSTORE_URL, extractZip, uniqueFileName, clampZoom, shouldDiscard,
  isMuseUrl, chooseAvatarCandidate, chooseAssistantName, AVATAR_PROBE_SCRIPT, computeLayout,
  chromeUserAgent, chromeClientHints, chromeMajor, desktopShortcutPlan,
  isThirdPartyRequest, secureDnsConfig, webStoreSearchUrl, stripTrackingParams, httpsUpgrade, hostOf } = require('./lib');
const { PANELS } = require('./panels');
const { checkForUpdate, downloadUpdate, verifyInstaller, installKind, decideAutoUpdate, launchInstaller, CHECK_INTERVAL_MS, POSTPONE_MS } = require('./updater');

const ROOT = path.join(__dirname, '..', '..');
const SIDEBAR_W = 44; // barra lateral estreita estilo Brave, ícones no topo
const PANEL_W = 420;
const DORMANT_MS = 10 * 60 * 1000; // padrão; Configurações > Sistema muda (0 = nunca)
let win = null, store = null;
const windows = new Set();
let chromeH = 102, contentLeft = SIDEBAR_W, openPanelId = null, openDrawerId = null, updateInfo = null, findResult = null, findOpen = false;
let splitTabId = null;
let drawerView = null;  // gaveta (favoritos/histórico/...) em view própria, ao lado da página
let modalView = null;   // modal (perfil/grupo/menu) em view própria NO TOPO de tudo
let modalKind = null;
let modalWatchdog = null; // modal que não confirma renderização é removido (nunca trava a tela)
const views = new Map();       // tabId -> WebContentsView
const panelViews = new Map();  // panelId -> WebContentsView (sob demanda)
const configured = new Set();
const downloadItems = new Map();
const shieldCounts = new Map(); let readerData = null;

const partitionOf = id => { const p = store && store.profile(id);
  return p && p.private ? 'privativo-' + id : 'persist:perfil-' + id; };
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
function alignClientHints(ses, profile) {
  // Um listener só por sessão: Client Hints alinhados ao UA + privacidade
  // do perfil (Não rastrear e cookies de terceiros), lida fresca a cada
  // pedido para valer na hora ao mudar nas Configurações.
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const headers = { ...details.requestHeaders };
    for (const key of Object.keys(headers)) {
      const hint = CHROME_HINTS[key.toLowerCase()];
      if (hint) headers[key] = hint;
    }
    const p = profile && store ? store.profile(profile.id) : null;
    const priv = p && p.privacy;
    if (priv && priv.doNotTrack) { headers.DNT = '1'; headers['Sec-GPC'] = '1'; }
    // Cookie de terceiro não sai: sub-recurso/iframe de outro domínio sem
    // o cabeçalho Cookie. Navegação principal nunca é tocada (login/redirect).
    if (priv && priv.blockThirdPartyCookies && details.resourceType !== 'mainFrame'
        && isThirdPartyRequest(details.referrer, details.url))
      for (const key of Object.keys(headers))
        if (key.toLowerCase() === 'cookie') delete headers[key];
    cb({ requestHeaders: headers });
  });
}

function configureSession(profile) {
  const ses = session.fromPartition(partitionOf(profile.id));
  applyChromeIdentity(ses); // antes de qualquer carga da sessão, toda vez
  if (configured.has(profile.id)) return;
  configured.add(profile.id);
  alignClientHints(ses, profile);
  const askable = new Set(['media', 'geolocation', 'notifications', 'clipboard-read', 'display-capture']);
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    if (!askable.has(permission)) return cb(false);
    const cur = store.profile(profile.id);
    if (cur && cur.privacy && cur.privacy.permissions
        && cur.privacy.permissions[permission] === 'deny') return cb(false);
    let origin = 'este site';
    try { origin = new URL(details.requestingUrl || wc.getURL()).origin; } catch {}
    const names = { media: 'câmera/microfone', geolocation: 'sua localização',
      notifications: 'enviar notificações', 'clipboard-read': 'ler a área de transferência',
      'display-capture': 'compartilhar a tela' };
    dialog.showMessageBox(win, { type: 'question', title: 'Permissão do site',
      message: origin + ' quer ' + (names[permission] || permission) + '.',
      detail: 'Perfil: ' + profile.name + '. Permitir só desta vez?',
      buttons: ['Permitir', 'Negar'], defaultId: 1, cancelId: 1 })
      .then(r => cb(r.response === 0)).catch(() => cb(false));
  });
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  // Bloqueio básico de rastreadores (lista embutida), desligável por perfil.
  ses.webRequest.onBeforeRequest((details, cb) => {
    const p = store.profile(profile.id); const priv = p && p.privacy;
    if (details.resourceType === 'mainFrame' && priv) {
      let url = details.url;
      if (priv.stripTracking) url = stripTrackingParams(url);
      if (priv.forceHttps) url = httpsUpgrade(url);
      if (url !== details.url) return cb({ redirectURL: url });
    }
    const refHost = hostOf(details.referrer);
    const excepted = p && (p.shieldExceptions || []).includes(refHost);
    const block = !!(p && p.trackerBlocking && !excepted && isTrackerUrl(details.url));
    if (block && details.webContentsId) shieldCounts.set(details.webContentsId, (shieldCounts.get(details.webContentsId)||0)+1);
    cb({ cancel: block });
  });
  // Cookie de terceiro não entra: Set-Cookie de sub-recurso/iframe de outro
  // domínio é removido quando o perfil pede (Configurações > Privacidade).
  ses.webRequest.onHeadersReceived((details, cb) => {
    const p = store.profile(profile.id);
    const headers = { ...(details.responseHeaders || {}) };
    if (p && p.privacy && p.privacy.blockThirdPartyCookies
        && details.resourceType !== 'mainFrame'
        && isThirdPartyRequest(details.referrer, details.url))
      for (const key of Object.keys(headers))
        if (key.toLowerCase() === 'set-cookie') delete headers[key];
    cb({ responseHeaders: headers });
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
  let lastPct = -1;
  item.on('updated', (_e, state) => {
    const total = item.getTotalBytes(), received = item.getReceivedBytes();
    const pct = total ? Math.floor(received / total * 100) : 0;
    if (state !== 'interrupted' && pct === lastPct) return; // sem gravar estado a cada chunk
    lastPct = pct;
    store.updateDownload(id, { received, total,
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
  return (found && found.profile.open !== false ? found : null) || store.openTabs()[0] || null;
}
function publicState() {
  const active = globalActiveTab();
  const p = active ? active.profile : store.activeProfile();
  const tab = active ? active.tab : null;
  const view = tab ? views.get(tab.id) : null;
  return {
    version: app.getVersion(), update: updateInfo,
    // Barra mostra só perfis ABERTOS; fechados ficam em allProfiles
    // (Configurações > Perfis e Arquivo > Reabrir perfil).
    profiles: store.state.profiles.filter(x => x.open !== false)
      .map(x => ({ id: x.id, name: x.name, color: x.color, tabCount: x.tabs.length, open: true })),
    allProfiles: store.state.profiles.map(x => ({ id: x.id, name: x.name, color: x.color,
      tabCount: x.tabs.length, open: x.open !== false, private: !!x.private })),
    settings: store.state.settings, splitTabId,
    defaultBrowser: (() => { try { return app.isDefaultProtocolClient('https'); } catch { return false; } })(),
    activeProfileId: p.id,
    // Abas de TODOS os perfis lado a lado; cada uma com cor/nome do seu perfil.
    tabs: store.openTabs().map(({ profile, tab: t }) => ({ ...t,
      profileName: profile.name, profileColor: profile.color,
      dormant: !views.has(t.id) && (!tab || t.id !== tab.id) })),
    groups: store.state.profiles.filter(x => x.open !== false).flatMap(x => (x.groups || []).map(g => ({ ...g, profileId: x.id }))),
    verticalTabs: !!(store.state.settings && store.state.settings.verticalTabs),
    activeTabId: tab ? tab.id : null,
    canBack: !!(view && view.webContents.navigationHistory.canGoBack()),
    canForward: !!(view && view.webContents.navigationHistory.canGoForward()),
    loading: !!(view && view.webContents.isLoading()),
    zoom: tab ? tab.zoom || 1 : 1,
    isBookmarked: !!(tab && p.bookmarks.some(b => b.url === tab.url)),
    bookmarks: p.bookmarks, history: p.history.slice(0, 100),
    notes: p.notes||[], readingList: p.readingList||[], closedTabs: p.closedTabs||[],
    isReading: !!(tab && (p.readingList||[]).some(x=>x.url===tab.url)),
    shield: tab ? { host: hostOf(tab.url), blocked: view?shieldCounts.get(view.webContents.id)||0:0,
      excepted: (p.shieldExceptions||[]).includes(hostOf(tab.url)), https: /^https:/i.test(tab.url||'') } : null,
    muted: !!(view && view.webContents.isAudioMuted()), reader: readerData,
    downloads: store.state.downloads.slice(0, 50).map(({ path: _p, ...d }) => d),
    extensions: p.extensions.map(({ path: _p, ...e }) => e), trackerBlocking: p.trackerBlocking,
    privacy: p.privacy, autoUpdate: store.state.update.autoUpdate !== false,
    // Página de extensão da loja na aba ativa: permite instalar direto.
    storeExtension: (() => { const d = tab && detectStoreExtension(tab.url);
      return d ? { ...d, installed: p.extensions.some(e => e.id === d.id) } : null; })(),
    panels: PANELS.map(x => ({ id: x.id, name: x.name, kind: x.kind, note: x.note })),
    openPanelId, openDrawerId, openSettings: modalKind === 'settings', findResult,
    duplicateCleanup: duplicateProfileCleanup(store.state.profiles),
  };
}
function pushState() {
  const s = publicState();
  for (const w of windows) if (!w.isDestroyed()) w.webContents.send('state:changed', s);
  if (drawerView && !drawerView.webContents.isDestroyed()) drawerView.webContents.send('state:changed', s);
  if (modalView && !modalView.webContents.isDestroyed()) modalView.webContents.send('state:changed', s);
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
  const split = splitTabId && active && splitTabId !== active.tab.id
    ? store.findTab(splitTabId) : null;
  if (splitTabId && !split) splitTabId = null;
  for (const [tabId, view] of views) {
    const isActive = !!active && active.tab.id === tabId;
    const isSplit = !!split && split.tab.id === tabId;
    view.setVisible(!!(isActive || isSplit));
    if (isActive || isSplit) {
      try { win.contentView.addChildView(view); } catch {}
      if (split) { const half = Math.floor(box.tab.width / 2);
        view.setBounds(isActive ? { ...box.tab, width: half }
          : { ...box.tab, x: box.tab.x + half, width: box.tab.width - half }); }
      else view.setBounds(box.tab);
    }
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

const DRAWERS = ['bookmarks', 'history', 'downloads', 'extensions', 'settings', 'notes', 'reading', 'reader', 'shield'];
// Gaveta em WebContentsView própria (mesmo renderer, modo gaveta): abrir não
// expande o cabeçalho nem empurra a barra superior — só ocupa a faixa ao
// lado da página, como os painéis Orion.
function setDrawer(name) {
  if (name === 'settings') { // Configurações é tela cheia, estilo referência
    openDrawerId = null; layout();
    if (modalKind === 'settings') closeModalView(); else openModalView('settings');
    pushState(); return;
  }
  openDrawerId = DRAWERS.includes(name) ? name : null;
  if (openDrawerId && win && !win.isDestroyed()) {
    if (!drawerView || drawerView.webContents.isDestroyed()) {
      drawerView = new WebContentsView({ webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
      }});
      win.contentView.addChildView(drawerView);
      drawerView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      drawerView.webContents.on('will-navigate', (e, url) => {
        if (!url.startsWith('file://')) e.preventDefault(); });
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
  if (modalWatchdog) { clearTimeout(modalWatchdog); modalWatchdog = null; }
  if (!modalView) return;
  const view = modalView; modalView = null; modalKind = null;
  for (const w of windows) { try { w.contentView.removeChildView(view); } catch {} }
  try { view.webContents.close(); } catch { /* já fechada */ }
  layout(); scheduleLayout(); pushState();
  if (win && !win.isDestroyed()) win.webContents.focus();
}
function openModalView(kind, params) {
  if (!win || win.isDestroyed()) return;
  if (modalView && !modalView.webContents.isDestroyed()) {
    if (modalKind === kind && (kind === 'menu' || kind === 'settings')) { closeModalView(); return; } // alterna
    // Qualquer modal anterior sai: modal invisível/travado nunca bloqueia o próximo nem a tela.
    closeModalView();
  }
  modalKind = kind;
  modalView = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, 'preload.js'),
    sandbox: true, contextIsolation: true, nodeIntegration: false,
  }});
  try { modalView.setBackgroundColor('#00000000'); } catch { /* fundo do CSS cobre */ }
  modalView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  modalView.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault(); });
  win.contentView.addChildView(modalView);
  modalView.webContents.once('did-finish-load', () => {
    if (modalView && !modalView.webContents.isDestroyed()) modalView.webContents.focus();
  });
  // Rede de segurança: Esc fecha no processo principal (mesmo se o renderer
  // do modal travar), e modal sem confirmação de renderização em 4s é
  // removido — a interface nunca fica refém de uma view invisível.
  modalView.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') { _e.preventDefault(); closeModalView(); }
  });
  modalView.webContents.on('render-process-gone', () => closeModalView());
  modalView.webContents.on('unresponsive', () => closeModalView());
  modalView.webContents.on('did-fail-load', () => closeModalView());
  if (modalWatchdog) clearTimeout(modalWatchdog);
  const watchdogView = modalView;
  modalWatchdog = setTimeout(() => { if (modalView === watchdogView) closeModalView(); }, 4000);
  modalView.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'),
    { query: { modal: kind, ...(params || {}) } }).catch(() => closeModalView());
  layout(); scheduleLayout();
}

function newTabData(profile) {
  const st = store.state.settings;
  return { profile: profile.name, color: profile.color,
    bookmarks: profile.bookmarks.slice(0, 12), history: profile.history.slice(0, 8),
    theme: st.theme, searchEngine: st.searchEngine,
    showBookmarks: st.newTabBookmarks !== false, showRecents: st.newTabRecents !== false };
}
function loadTabUrl(wc, profile, tab) {
  if (!tab.url || tab.url === 'about:blank') {
    wc.loadFile(newTabFile()).then(() => {
      const data = JSON.stringify(newTabData(profile));
      wc.executeJavaScript(`window.__orionNewTab && window.__orionNewTab(${data})`).catch(() => {});
    }).catch(() => {});
  } else {
    if (/^file:/i.test(tab.url)) allowFileNav.add(wc);
    wc.loadURL(tab.url).catch(() => {}).finally(() => allowFileNav.delete(wc));
  }
}

const avatarProbing = new Set();
const allowFileNav = new WeakSet();
// Coleta o avatar da assistente na página do Muse (só leitura do DOM da aba,
// na sessão do perfil dela; nada é enviado para fora). Sem avatar, fica o favicon.
function probeAvatar(tab) {
  const view = views.get(tab.id);
  if (!view || avatarProbing.has(tab.id) || !isMuseUrl(view.webContents.getURL())) return;
  avatarProbing.add(tab.id);
  view.webContents.executeJavaScript(AVATAR_PROBE_SCRIPT, true)
    .then(result => {
      const found = store.findTab(tab.id); if (!found) return;
      const images = Array.isArray(result) ? result : (result && result.images) || [];
      const icon = chooseAvatarCandidate(images, view.webContents.getURL());
      const name = chooseAssistantName(result && result.texts);
      const patch = {};
      if (icon && icon !== found.tab.icon) patch.icon = icon;
      if (name && name !== found.tab.assistantName) patch.assistantName = name;
      if (Object.keys(patch).length) { store.updateTab(found.profile.id, tab.id, patch); pushState(); }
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
    const isErrorPage = url.startsWith('file://') && url.includes('error.html');
    if (isErrorPage) { pushState(); return; } // mantém a URL que falhou na aba
    const found = store.findTab(tab.id); if (!found) return;
    const patch = { url: isNewTab ? 'about:blank' : url, title: isNewTab ? 'Nova aba' : (wc.getTitle() || tab.title) };
    // Saiu do Muse: avatar não vale mais para esta aba. Mudou de site: favicon antigo sai.
    if (!isMuseUrl(url)) { if(found.tab.icon)patch.icon=null; if(found.tab.assistantName)patch.assistantName=null; }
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
  wc.on('did-finish-load', () => {
    if (/newtab\.html/.test(wc.getURL())) {
      const f = store.findTab(tab.id);
      if (f) wc.executeJavaScript('window.__orionNewTab && window.__orionNewTab('
        + JSON.stringify(newTabData(f.profile)) + ')').catch(() => {});
    }
  });
  wc.on('did-fail-load', (_e, code, desc, validatedURL, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = navegação interrompida pelo usuário
    const found = store.findTab(tab.id); if (!found) return;
    const failed = validatedURL || found.tab.url;
    if (/^file:/i.test(failed) && /newtab\.html|error\.html/.test(failed)) return;
    store.updateTab(found.profile.id, tab.id, { url: failed });
    wc.loadFile(path.join(__dirname, '..', 'renderer', 'error.html'),
      { query: { url: failed, code: String(code), desc: String(desc || '') } }).catch(() => {});
    pushState();
  });
  wc.on('render-process-gone', () => { discardView(tab.id); pushState(); });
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
    else if (/^(mailto|tel):/i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    // Site não navega a aba para arquivo local nem esquemas perigosos.
    if (/^https?:/i.test(url) || url === 'about:blank') return;
    // Arquivo local só quando a própria aba já é arquivo (aberto pelo usuário).
    if (/^file:/i.test(url) && (/^file:/i.test(wc.getURL()) || allowFileNav.has(wc))) return;
    if (/^file:/i.test(url) && /error\.html/.test(url)) return;
    e.preventDefault();
    if (/^(mailto|tel):/i.test(url)) shell.openExternal(url).catch(() => {});
  });
  wc.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    const k = input.key.toLowerCase();
    if (mod && k === 't') { const owner = (store.findTab(tab.id) || {}).profile || profile;
      const t = store.addTab(owner.id); activateTab(owner.id, t.id); }
    else if (mod && input.shift && k === 't') { const o=(store.findTab(tab.id)||{}).profile||profile; const t=store.restoreClosedTab(o.id); if(t)activateTab(o.id,t.id); }
    else if (mod && k === 'w') closeTab(tab.id);
    else if (mod && (k === 'l' || k === 'f' || k === 'd')) { win.webContents.focus(); win.webContents.send('ui:shortcut', k); }
    else if (k === 'escape' && findOpen) { _e.preventDefault(); win.webContents.focus(); win.webContents.send('ui:shortcut', 'escape'); }
    else if (mod && (k === '=' || k === '+')) { const f = store.findTab(tab.id); if (f) setZoom(f.profile.id, tab.id, (f.tab.zoom || 1) + 0.1); }
    else if (mod && k === '-') { const f = store.findTab(tab.id); if (f) setZoom(f.profile.id, tab.id, (f.tab.zoom || 1) - 0.1); }
    else if (mod && k === '0') { const f = store.findTab(tab.id); if (f) setZoom(f.profile.id, tab.id, 1); }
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
  if (found.profile.open === false) store.reopenProfile(found.profile.id);
  if (found.tab.groupId) {
    const g = found.profile.groups.find(x => x.id === found.tab.groupId);
    if (g && g.collapsed) store.setGroupCollapsed(found.profile.id, g.id, false);
  }
  findResult = null;
  const prev = globalActiveTab();
  if (prev && prev.tab.id !== found.tab.id)
    store.updateTab(prev.profile.id, prev.tab.id, { lastActiveAt: Date.now() });
  store.setActiveTab(found.profile.id, found.tab.id);
  store.updateTab(found.profile.id, found.tab.id, { lastActiveAt: Date.now() });
  ensureView(found.profile, found.tab);
  // Pré-carregar vizinhas (opcional, gasta memória): as abas ao lado já
  // carregam escondidas e trocam na hora ao clicar.
  if (store.state.settings.preloadNeighbors) {
    const open = store.openTabs();
    const i = open.findIndex(x => x.tab.id === found.tab.id);
    for (const n of [open[i - 1], open[i + 1]])
      if (n && !views.has(n.tab.id)) { try { ensureView(n.profile, n.tab); } catch {} }
  }
  layout(); pushState();
}
function discardView(tabId) {
  const v = views.get(tabId);
  if (v) { for (const w of windows) { try { w.contentView.removeChildView(v); } catch {} } v.webContents.close(); views.delete(tabId); }
}
// Fechar aba/perfil NUNCA fecha o Orion (relato Daniel 2027-01-01: com
// 1 perfil + 1 aba, o × da aba e o × do perfil fechavam o navegador).
// Sem aba aberta, abre nova guia: no perfil preferido, senão no primeiro
// perfil não privativo (reabrindo-o se fechado). Só o × da janela/Sair fecha.
function ensureOpenTab(preferredProfileId) {
  const open = store.openTabs()[0];
  if (open) { activateTab(open.profile.id, open.tab.id); return true; }
  const p = store.profile(preferredProfileId) && !store.profile(preferredProfileId).private
    ? store.profile(preferredProfileId)
    : store.state.profiles.find(x => !x.private) || store.state.profiles[0];
  if (!p) return false;
  store.reopenProfile(p.id);
  if (!p.tabs.length) store.addTab(p.id);
  const t = p.tabs.find(x => x.id === p.activeTabId) || p.tabs[0];
  activateTab(p.id, t.id);
  return true;
}
function closeTab(tabId) {
  if (splitTabId === tabId) splitTabId = null;
  const found = store.findTab(tabId);
  const ownerId = found ? found.profile.id : store.state.activeProfileId;
  discardView(tabId);
  store.closeTab(ownerId, tabId);
  const owner = store.profile(ownerId);
  const next = (owner && owner.open !== false && owner.activeTabId && store.findTab(owner.activeTabId)) || store.openTabs()[0];
  if (next) activateTab(next.profile.id, next.tab.id);
  else { ensureOpenTab(ownerId); return; }
  layout(); pushState();
}
function activeView() {
  const active = globalActiveTab();
  return views.get(active.tab.id) || ensureView(active.profile, active.tab);
}
// Abas dormentes: descarta a view de abas inativas há muito tempo (RAM),
// de qualquer perfil — abas de outros perfis abertas ao lado continuam vivas
// até dormirem; a ativa e as fixadas nunca dormem.
function sweepDormant(force) {
  const now = Date.now();
  const active = globalActiveTab();
  const minutes = store.state.settings.sleepMinutes;
  const idleMs = force ? 0 : (minutes === 0 ? Infinity : (minutes || 10) * 60 * 1000);
  let slept = 0;
  for (const { tab } of store.openTabs())
    if (views.has(tab.id) && !tab.pinned && !views.get(tab.id).webContents.isCurrentlyAudible() && shouldDiscard(tab, active ? active.tab.id : null, now, idleMs)) {
      discardView(tab.id); slept++;
    }
  // Avatar do Muse pode trocar ao mudar de conversa: reconfere as abas do Muse abertas.
  for (const { tab } of store.openTabs()) if (views.has(tab.id)) probeAvatar(tab);
  layout(); pushState();
  return slept;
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
  view.webContents.loadFile(file, { query: { name: panel.name, theme: store.state.settings.theme } }).catch(() => {});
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
    const panelSes = session.fromPartition('persist:painel-' + panelId);
    applyChromeIdentity(panelSes);
    panelSes.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    panelSes.setPermissionCheckHandler(() => false);
    const view = new WebContentsView({ webPreferences: {
      partition: 'persist:painel-' + panelId, sandbox: true, contextIsolation: true, nodeIntegration: false,
    }});
    panelViews.set(panelId, view);
    win.contentView.addChildView(view);
    try { view.webContents.setUserAgent(CHROME_UA); } catch { /* sessão já cobre */ }
    view.webContents.on('will-navigate', (e, url) => {
      const fromOffline = /panel-offline\.html/.test(view.webContents.getURL());
      if (url.startsWith('orion-panel://') && !fromOffline) { e.preventDefault(); return; }
      if (url.startsWith('orion-panel://retry')) { e.preventDefault(); loadPanelUrl(panel, view); }
      else if (url.startsWith('orion-panel://open-app')) { e.preventDefault(); tryOpenMerlin(); setTimeout(() => loadPanelUrl(panel, view), 2500); }
      else if (panel.url && url.startsWith(panel.url)) return; // dentro do serviço local
      else if (/^file:/i.test(url) && /panel-(offline|reserved)\.html/.test(url)) return;
      else { e.preventDefault();
        if (/^https?:/i.test(url)) { const p = globalActiveTab().profile;
          const t = store.addTab(p.id, url); activateTab(p.id, t.id); } }
    });
    view.webContents.on('did-fail-load', (_e, code, _desc, validatedURL, isMainFrame) => {
      if (isMainFrame && code !== -3 && /^https?:/.test(validatedURL || '')) showPanelOffline(panel, view);
    });
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) { const p = globalActiveTab().profile; const t = store.addTab(p.id, url); activateTab(p.id, t.id); }
      return { action: 'deny' };
    });
    if (panel.kind === 'reserved') view.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'panel-reserved.html'), { query: { name: panel.name, theme: store.state.settings.theme } }).catch(() => {});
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
  if (!buffer || buffer.length > 200 * 1048576) throw new Error('pacote de extensão grande demais');
  const tmp = path.join(app.getPath('userData'), 'extensoes', profile.id, 'tmp-' + Date.now());
  try { extractZip(buffer, tmp); }
  catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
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
  // Pasta nova a cada instalação: a antiga só sai depois que a nova carrega.
  const finalDir = path.join(app.getPath('userData'), 'extensoes', profile.id,
    id + '-' + Date.now().toString(36));
  fs.mkdirSync(path.dirname(finalDir), { recursive: true });
  fs.renameSync(dir, finalDir);
  if (tmp !== dir) fs.rmSync(tmp, { recursive: true, force: true });
  const ext = { id, name, version: String(manifest.version || ''), path: finalDir, source: source.kind };
  configureSession(profile);
  const ses = session.fromPartition(partitionOf(profile.id));
  const previous = profile.extensions.find(e => e.id === id);
  try {
    if (previous && ses.removeExtension) await ses.removeExtension(id).catch(() => {});
    await loadExtensionInto(ses, ext);
  } catch (e) {
    fs.rmSync(finalDir, { recursive: true, force: true });
    if (previous) await loadExtensionInto(ses, previous).catch(() => {});
    throw new Error('o motor não conseguiu carregar esta extensão: ' + e.message);
  }
  store.addExtension(profile.id, ext);
  if (previous && previous.path !== finalDir)
    fs.rmSync(previous.path, { recursive: true, force: true });
  return ext;
}

async function installExtensionFromStore(profile, input) {
  const id = parseExtensionId(input);
  if (!id) throw new Error('não achei a extensão aí. Cole o endereço completo da página dela na Chrome Web Store (ex.: chromewebstore.google.com/detail/nome/…), ou abra a loja pelo botão acima, entre na página da extensão e toque em “Instalar esta extensão”.');
  const url = 'https://clients2.google.com/service/update2/crx?response=redirect'
    + '&prodversion=' + chromeMajor(process.versions.chrome) + '.0.0.0&acceptformat=crx2,crx3'
    + '&x=' + encodeURIComponent('id=' + id + '&installsource=ondemand&uc');
  const res = await fetch(url, { headers: { 'User-Agent': CHROME_UA }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error('a Chrome Web Store recusou o download (HTTP ' + res.status + ')');
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 100) throw new Error('download vazio — confira o ID/URL da extensão');
  return installExtensionFromBuffer(profile, buffer, { kind: 'webstore', id });
}


// --- Atualização silenciosa ---
let downloadedInstaller = null; // { version, path, sha256 } — amarrado à versão
let updateCycleRunning = false;
const updatesDir = () => path.join(app.getPath('userData'), 'updates');
const currentInstallKind = () => installKind({ platform: process.platform,
  exePath: process.execPath, appImagePath: process.env.APPIMAGE || null });
// Resultado da instalação anterior: se a versão esperada não virou a atual,
// marca falha (24h) em vez de entrar em loop de prompt/re-download.
function consumeUpdateResult() {
  try {
    const file = path.join(updatesDir(), 'resultado.json');
    if (!fs.existsSync(file)) return;
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.rmSync(file, { force: true });
    if (r && r.version && r.version !== app.getVersion() && !r.ok)
      store.setUpdate({ failedVersion: String(r.version), failedAt: Date.now() });
  } catch { /* sem resultado legível */ }
}
async function runUpdateCycle(manual) {
  if (updateCycleRunning) return updateInfo;
  updateCycleRunning = true;
  try {
    consumeUpdateResult();
    updateInfo = { ...(updateInfo || {}), state: 'checking', checkedAt: Date.now() };
    pushState();
    const info = await checkForUpdate(app.getVersion(), null, process.platform, currentInstallKind());
    info.checkedAt = Date.now();
    updateInfo = info; buildMenu(); pushState();
    if (!info.available) return updateInfo;
    const u = store.state.update;
    const decide = downloaded => decideAutoUpdate({ available: true, latest: info.latest,
      autoUpdate: u.autoUpdate, downloaded, postponedUntil: u.postponedUntil,
      failedVersion: u.failedVersion, failedAt: u.failedAt,
      busyDownload: store.state.downloads.some(d => d.state === 'progressing'),
      now: Date.now(), manual: !!manual });
    // Reaproveita instalador já baixado (mesma versão + hash confere).
    if (!downloadedInstaller || downloadedInstaller.version !== info.latest) {
      const cached = info.asset && path.join(updatesDir(), path.basename(info.asset.name));
      downloadedInstaller = cached && await verifyInstaller(cached, info.asset.sha256)
        ? { version: info.latest, path: cached, sha256: info.asset.sha256 } : null;
    } else if (!await verifyInstaller(downloadedInstaller.path, downloadedInstaller.sha256)) {
      downloadedInstaller = null; // antivírus apagou/corrompeu: baixa de novo
    }
    let decision = decide(!!downloadedInstaller);
    if (decision.action === 'download') {
      updateInfo = { ...info, state: 'downloading', percent: 0 }; pushState();
      const file = await downloadUpdate(info, updatesDir(), null,
        pct => { updateInfo = { ...updateInfo, percent: pct }; pushState(); });
      downloadedInstaller = { version: info.latest, path: file, sha256: info.asset.sha256 };
      updateInfo = { ...info, state: 'ready' }; buildMenu(); pushState();
      decision = decide(true);
    }
    if (decision.action === 'install') await promptAndInstall(info);
    else if (downloadedInstaller) { updateInfo = { ...info, state: 'ready' }; buildMenu(); pushState(); }
    return updateInfo;
  } catch (e) {
    updateInfo = { ...(updateInfo || {}), state: 'error', reason: String(e && e.message || e) };
    // Erro transitório (rede, release ainda subindo) NÃO bloqueia por 24h.
    if (!e.transient && updateInfo.latest)
      store.setUpdate({ failedVersion: updateInfo.latest, failedAt: Date.now() });
    buildMenu(); pushState();
    return updateInfo;
  } finally { updateCycleRunning = false; }
}
async function promptAndInstall(info) {
  if (!downloadedInstaller || downloadedInstaller.version !== info.latest)
    return runUpdateCycle(true);
  if (!win || win.isDestroyed()) return updateInfo;
  const assisted = process.platform === 'linux' && !process.env.APPIMAGE;
  const r = await dialog.showMessageBox(win, {
    type: 'info', title: 'Atualização do Orion Navegador',
    message: 'A versão ' + info.latest + ' está pronta.',
    detail: assisted
      ? 'O instalador (.deb) vai abrir para você concluir com a senha do sistema. Perfis, logins e dados são preservados.'
      : 'O Orion vai fechar, instalar em silêncio e reabrir. Perfis, logins e dados são preservados.',
    buttons: ['Atualizar agora', 'Adiar 1 hora'], defaultId: 0, cancelId: 1,
  });
  if (r.response === 1) { store.setUpdate({ postponedUntil: Date.now() + POSTPONE_MS }); pushState(); return updateInfo; }
  if (assisted) {
    await shell.openPath(downloadedInstaller.path);
    updateInfo = { ...info, state: 'ready', reason: 'instalador aberto para concluir manualmente' };
    pushState(); return updateInfo;
  }
  updateInfo = { ...info, state: 'installing' }; pushState();
  const ok = await launchInstaller({ platform: process.platform, installer: downloadedInstaller.path,
    exePath: process.execPath, pid: process.pid, appImagePath: process.env.APPIMAGE || null,
    version: info.latest });
  if (!ok) {
    store.setUpdate({ failedVersion: info.latest, failedAt: Date.now() });
    updateInfo = { ...info, state: 'error', reason: 'não consegui iniciar o instalador' };
    buildMenu(); pushState(); return updateInfo;
  }
  setTimeout(() => app.quit(), 400);
  return updateInfo;
}
const CREATOR_URL = 'https://github.com/Munhrar';
const REPO_URL = 'https://github.com/Munhrar/orion-navegador';
function showAbout() {
  dialog.showMessageBox(win, { type: 'info', title: 'Sobre o Orion Navegador',
    message: 'Orion Navegador v' + app.getVersion(),
    detail: 'Criado por Daniel (Munhrar).\n'
      + 'Código aberto e livre, sob a licença MIT — use, copie, modifique e redistribua.\n'
      + 'Navegador com perfis ilimitados e isolados e painéis Orion integrados.\n'
      + 'Motor Chromium (Electron' + (electron.components ? ' castLabs ECS, com Widevine' : '') + ').\n'
      + (updateInfo && updateInfo.available ? 'Nova versão disponível: ' + updateInfo.latest + '.'
        : 'Você está na versão mais recente conhecida.'),
    buttons: ['OK', 'GitHub do criador', 'Repositório'] })
    .then(r => { if (r.response === 1) shell.openExternal(CREATOR_URL);
      else if (r.response === 2) shell.openExternal(REPO_URL); }).catch(() => {});
}


async function openFileDialog() {
  const r = await dialog.showOpenDialog(win, { title: 'Abrir arquivo',
    properties: ['openFile'],
    filters: [{ name: 'Páginas e documentos', extensions: ['html','htm','pdf','txt','md','png','jpg','jpeg','gif','webp','svg','mp4','webm','mp3'] },
      { name: 'Todos os arquivos', extensions: ['*'] }] });
  if (r.canceled || !r.filePaths[0]) return;
  const { profile } = globalActiveTab();
  const t = store.addTab(profile.id, require('url').pathToFileURL(r.filePaths[0]).href);
  activateTab(profile.id, t.id);
}
async function saveCurrentPage() {
  const { tab } = globalActiveTab();
  const r = await dialog.showSaveDialog(win, { defaultPath: String(tab.title || 'pagina').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) + '.html' });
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
      { label: 'Abrir link em nova aba', enabled: /^https?:/i.test(params.linkURL || ''), click: () => { const t = store.addTab(profile.id, params.linkURL); activateTab(profile.id, t.id); } },
      profileSubmenu('Abrir link em outro perfil', p => { if (!/^https?:/i.test(params.linkURL || '')) return; const t = store.addTab(p.id, params.linkURL); activateTab(p.id, t.id); }),
      { label: 'Copiar endereço do link', click: () => clipboard.writeText(params.linkURL) },
      { type: 'separator' });
  }
  if (params.selectionText) items.push(
    { label: 'Copiar', click: () => clipboard.writeText(params.selectionText) },
    { label: 'Pesquisar seleção', click: () => { const t = store.addTab(profile.id, normalizeUrl(params.selectionText)); activateTab(profile.id, t.id); } },
    { type: 'separator' });
  items.push(
    { label: 'Salvar página…', click: async () => {
        const r = await dialog.showSaveDialog(win, { defaultPath: String(tab.title || 'pagina').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) + '.html' });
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
        const next = store.openTabs()[0];
        if (next) activateTab(next.profile.id, next.tab.id); else ensureOpenTab(); } },
  ]).popup({ window: win });
}
function openProfileModal(p, action) {
  openModalView('profile', p ? { id: p.id, name: p.name, color: p.color,
    count: store.state.profiles.length, action: action === 'delete' ? 'delete' : 'edit' } : {});
}
function profileContextMenu(profileId) {
  const p = store.profile(profileId); if (!p) return;
  const only = store.state.profiles.length <= 1;
  Menu.buildFromTemplate([
    { label: 'Usar perfil ' + p.name, click: () => activateTab(p.id, p.activeTabId) },
    { label: 'Nova aba neste perfil', click: () => { const t = store.addTab(p.id); activateTab(p.id, t.id); } },
    { type: 'separator' },
    { label: 'Fechar perfil (preserva login e dados)',
      click: () => closeProfileFully(p.id) },
    { label: 'Editar perfil…', click: () => openProfileModal(p, 'edit') },
    { label: only ? 'Excluir perfil (mantenha um perfil)' : 'Excluir perfil…',
      enabled: !only, click: () => openProfileModal(p, 'delete') },
    { type: 'separator' },
    { label: 'Bloquear rastreadores', type: 'checkbox', checked: p.trackerBlocking,
      click: item => { store.setTrackerBlocking(p.id, item.checked); pushState(); } },
    { label: 'Limpar histórico deste perfil', click: () => { store.clearHistory(p.id); pushState(); } },
  ]).popup({ window: win });
}
// Limpeza com prazo: nunca segura a interface em arquivo travado (Windows).
const comPrazo = (promessa, ms) => Promise.race([
  Promise.resolve(promessa).catch(() => {}),
  new Promise(r => setTimeout(r, ms))]);
// Fechar perfil: descarta as views e sai da barra; sessão/login/dados
// ficam intactos para reabrir depois. NÃO é excluir.
async function closeProfileFully(pid) {
  const p = store.profile(pid); if (!p) return false;
  if (p.private) { // privativo: fechar apaga a sessão efêmera
    if (splitTabId && p.tabs.some(t => t.id === splitTabId)) splitTabId = null;
    await deleteProfileFully(pid);
    const next = store.openTabs()[0];
    if (next) activateTab(next.profile.id, next.tab.id);
    else { ensureOpenTab(pid); return true; }
    layout(); pushState(); return true;
  }
  const tabIds = p.tabs.map(t => t.id);
  if (splitTabId && tabIds.includes(splitTabId)) splitTabId = null;
  if (!store.closeProfile(pid)) return false;
  for (const id of tabIds) discardView(id);
  // Limpar ao fechar o perfil (opcional): cookies/cache/histórico saem e o
  // login deste perfil cai — só com a opção ligada nas Configurações.
  if (p.privacy && p.privacy.clearOnProfileClose) {
    store.clearHistory(pid);
    const ses = session.fromPartition(partitionOf(pid));
    await comPrazo(ses.clearCache(), 2000);
    await comPrazo(ses.clearStorageData(), 2000);
  }
  const next = store.openTabs()[0];
  if (next) activateTab(next.profile.id, next.tab.id);
  else {
    // Único perfil: não fecha o Orion nem reabre idêntico — as abas dele
    // fecham (login/dados ficam) e abre uma nova guia limpa nele.
    for (const id of tabIds) store.closeTab(pid, id);
    ensureOpenTab(pid); return true;
  }
  layout(); pushState(); return true;
}
async function deleteProfileFully(pid) {
  const p = store.profile(pid);
  if (!p || store.state.profiles.length <= 1) return false;
  for (const t of p.tabs) discardView(t.id);
  if (splitTabId && p.tabs.some(t => t.id === splitTabId)) splitTabId = null;
  store.deleteProfile(pid);
  // Limpeza com prazo: clearStorageData/rm em arquivo travado (Windows)
  // pendurava a exclusão e o modal nunca fechava — tela travada. Estado já
  // mudou acima; a limpeza roda com timeout e nunca segura a interface.
  try {
    const ses = session.fromPartition(partitionOf(pid));
    await comPrazo(ses.clearStorageData(), 2000);
    await comPrazo(ses.clearCache(), 2000);
    await comPrazo(fs.promises.rm(path.join(app.getPath('userData'), 'Partitions', 'perfil-' + pid),
      { recursive: true, force: true, maxRetries: 2, retryDelay: 200 }), 3000);
    await comPrazo(fs.promises.rm(path.join(app.getPath('userData'), 'extensoes', pid),
      { recursive: true, force: true, maxRetries: 2, retryDelay: 200 }), 3000);
  } catch { /* já limpo */ }
  configured.delete(pid);
  return true;
}
// Login de verdade? Cookies da partição. Sem cookies = sem login salvo.
async function profileHasLogin(pid) {
  try {
    const cookies = await session.fromPartition(partitionOf(pid)).cookies.get({});
    return cookies.length > 0;
  } catch { return true; } // na dúvida, não apaga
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
      { label: 'Novo perfil (sem limite)', click: () => openProfileModal(null) },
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

const validSender = e => {
  const known = [...windows].some(w => !w.isDestroyed() && e.sender === w.webContents)
    || !!(drawerView && !drawerView.webContents.isDestroyed() && e.sender === drawerView.webContents)
    || !!(modalView && !modalView.webContents.isDestroyed() && e.sender === modalView.webContents);
  const url = (e.senderFrame && e.senderFrame.url) || '';
  return known && /^file:\/\/.*index\.html/.test(url);
};
const str = (v, max) => typeof v === 'string' ? v.slice(0, max) : '';

function registerIpc() {
  const on = (channel, fn) => ipcMain.handle(channel, (e, arg) => {
    if (!validSender(e)) throw new Error('origem inválida');
    return fn(arg && typeof arg === 'object' ? arg : {});
  });
  on('state:get', () => publicState());
  on('ui:chrome-height', ({ height, left }) => {
    chromeH = Math.min(600, Math.max(60, Number(height) || 102));
    contentLeft = Math.min(420, Math.max(0, Number(left) || 0));
    layout(); return publicState(); });
  on('profile:name-check', ({ name, id }) => store.profileNameCheck(str(name, 40) || 'Perfil', str(id, 64) || null));
  const profileAddRequests = new Map();
  on('profile:add', ({ name, color, requestId }) => {
    const rid = str(requestId, 64);
    if (rid && profileAddRequests.has(rid)) return publicState(); // clique duplo/Enter repetido
    const p = store.addProfile(str(name, 40) || 'Novo perfil', str(color, 7));
    if (rid) { profileAddRequests.set(rid, p.id);
      if (profileAddRequests.size > 50) profileAddRequests.delete(profileAddRequests.keys().next().value); }
    activateTab(p.id, p.activeTabId); return publicState(); });
  on('profile:cleanup-duplicates', async () => {
    // Revalida na hora: só sai duplicado vazio E sem login; com dados fica.
    let removed = 0;
    for (const group of duplicateProfileCleanup(store.state.profiles))
      for (const pid of group.removeIds) {
        const p = store.profile(pid);
        if (p && isProfileEmpty(p) && !(await profileHasLogin(pid))
            && await deleteProfileFully(pid)) removed++;
      }
    const next = store.openTabs()[0];
    if (next) activateTab(next.profile.id, next.tab.id); else ensureOpenTab();
    pushState();
    return { ...publicState(), removedDuplicates: removed };
  });
  on('profile:rename', ({ id, name, color }) => { store.renameProfile(str(id, 64), str(name, 40), str(color, 7)); pushState(); return publicState(); });
  on('profile:delete', async ({ id }) => {
    closeModalView(); // modal sai já; limpeza com prazo não segura a tela
    await deleteProfileFully(str(id, 64));
    const next = store.openTabs()[0];
    if (next) activateTab(next.profile.id, next.tab.id); else ensureOpenTab();
    return publicState();
  });
  on('profile:close', async ({ id }) => { await closeProfileFully(str(id, 64)); return publicState(); });
  on('profile:reopen', ({ id }) => { const p = store.reopenProfile(str(id, 64));
    if (p) activateTab(p.id, p.activeTabId); return publicState(); });
  on('settings:startup', ({ mode, urls }) => { store.setStartup(str(mode, 16),
    Array.isArray(urls) ? urls.map(u => str(u, 4096)) : str(urls, 8192));
    pushState(); return publicState(); });
  on('settings:default-browser', () => {
    if (app.isPackaged) { try { app.setAsDefaultProtocolClient('http'); app.setAsDefaultProtocolClient('https'); } catch {} }
    // Windows/Linux pedem confirmação no sistema: abre a tela certa.
    if (process.platform === 'win32') shell.openExternal('ms-settings:defaultapps').catch(() => {});
    pushState(); return publicState(); });
  on('profile:set', ({ id }) => { const p = store.profile(str(id, 64)); if (p) activateTab(p.id, p.activeTabId); return publicState(); });
  on('profile:tracker', ({ on: enabled }) => { store.setTrackerBlocking(globalActiveTab().profile.id, !!enabled); pushState(); return publicState(); });
  on('settings:update', (patch) => {
    const before = store.state.settings;
    store.setSettings(patch);
    const after = store.state.settings;
    if (before.secureDnsMode !== after.secureDnsMode
        || before.secureDnsProvider !== after.secureDnsProvider) applySecureDns();
    buildMenu(); layout(); pushState(); return publicState(); });
  on('profile:privacy', (patch) => {
    store.setPrivacy(globalActiveTab().profile.id, patch);
    pushState(); return publicState(); });
  on('privacy:clear', async ({ kind }) => {
    const p = globalActiveTab().profile;
    const ses = session.fromPartition(partitionOf(p.id));
    const k = str(kind, 16);
    if (k === 'history' || k === 'all') store.clearHistory(p.id);
    if (k === 'cache' || k === 'all') await comPrazo(ses.clearCache(), 5000);
    if (k === 'cookies' || k === 'all')
      await comPrazo(ses.clearStorageData({ storages: ['cookies', 'localstorage',
        'indexdb', 'websql', 'serviceworkers', 'cachestorage', 'shadercache'] }), 5000);
    pushState(); return publicState(); });
  on('update:auto', ({ on: enabled }) => { store.setUpdate({ autoUpdate: !!enabled });
    pushState(); return publicState(); });
  on('system:sleep-now', () => { const slept = sweepDormant(true);
    return { ...publicState(), slept }; });
  on('ext:search-store', ({ query }) => {
    const p = globalActiveTab().profile;
    const t = store.addTab(p.id, webStoreSearchUrl(str(query, 200)));
    activateTab(p.id, t.id); pushState(); return publicState(); });
  on('app:open-link', ({ kind }) => {
    const links = { creator: CREATOR_URL, repo: REPO_URL,
      releases: REPO_URL + '/releases', license: REPO_URL + '/blob/main/LICENSE' };
    const url = links[str(kind, 16)];
    if (url) shell.openExternal(url).catch(() => {});
    return publicState(); });
  on('tab:add', ({ profileId }) => {
    const p = store.profile(str(profileId, 64)) || globalActiveTab().profile;
    const t = store.addTab(p.id); activateTab(p.id, t.id); return publicState(); });
  on('tab:close', ({ tabId }) => { closeTab(str(tabId, 64)); return publicState(); });
  on('tab:set', ({ tabId }) => { activateTab(null, str(tabId, 64)); return publicState(); });
  on('nav:go', async ({ input }) => {
    const { profile: p, tab } = globalActiveTab();
    const url = normalizeUrl(str(input, 4096), store.state.settings.searchEngine);
    // Outra conta Muse nunca herda login: se este perfil já tem aba Muse,
    // oferece perfil novo isolado antes de navegar.
    if (isMuseUrl(url) && !isMuseUrl(tab.url) && p.tabs.some(t=>t.id!==tab.id&&isMuseUrl(t.url))) {
      const r=await dialog.showMessageBox(win,{type:'question',title:'Outra conta Muse?',
        message:'Este perfil já tem uma aba Muse logada.',
        detail:'Perfil novo abre isolado, sem herdar o login. Mesmo login usa a conta atual.',
        buttons:['Perfil novo isolado','Mesmo login','Cancelar'],defaultId:0,cancelId:2}).catch(()=>({response:2}));
      if(r.response===2) return publicState();
      if(r.response===0){const np=store.addProfile('Muse',null);const nt=store.addTab(np.id,url);activateTab(np.id,nt.id);pushState();return publicState();}
    }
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
  on('bookmark:open', ({ url }) => { const u = str(url, 4096); if (!/^https?:/i.test(u)) return publicState(); const p = globalActiveTab().profile; const t = store.addTab(p.id, u); activateTab(p.id, t.id); return publicState(); });
  on('history:clear', () => { store.clearHistory(globalActiveTab().profile.id); pushState(); return publicState(); });
  on('download:open', ({ id }) => { const d = store.state.downloads.find(x => x.id === str(id, 64));
    if (d && d.path && fs.existsSync(d.path)) shell.openPath(d.path); return publicState(); });
  on('download:folder', ({ id }) => { const d = store.state.downloads.find(x => x.id === str(id, 64)); if (d) shell.showItemInFolder(d.path); return publicState(); });
  on('download:cancel', ({ id }) => { const item = downloadItems.get(str(id, 64)); if (item) item.cancel(); return publicState(); });
  on('download:clear', () => { store.clearDownloads(); pushState(); return publicState(); });
  on('panel:toggle', ({ panelId }) => { openPanel(str(panelId, 64)); return publicState(); });
  on('drawer:toggle', ({ name }) => { const n = str(name, 32); if (n === 'settings') setDrawer('settings'); else setDrawer(openDrawerId === n ? null : n); return publicState(); });
  on('drawer:open', ({ name }) => { if (modalKind === 'settings' && str(name, 32) !== 'settings') closeModalView(); setDrawer(str(name, 32)); return publicState(); });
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
    if (ext) {
      const base = path.resolve(app.getPath('userData'), 'extensoes');
      const target = path.resolve(ext.path);
      if (target.startsWith(base + path.sep)) fs.rmSync(target, { recursive: true, force: true });
    }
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
    const next = store.openTabs()[0];
    if (next) activateTab(next.profile.id, next.tab.id); else ensureOpenTab();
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
  on('ui:open-profile-modal', ({ id, action }) => {
    const p = id ? store.profile(str(id, 64)) : null;
    openProfileModal(p, action === 'delete' ? 'delete' : 'edit');
    return publicState(); });
  on('ui:open-group-modal', ({ groupId, tabId }) => {
    const f = groupId ? store.findGroup(str(groupId, 64)) : null;
    openModalView('group', f ? { groupId: f.group.id, name: f.group.name, color: f.group.color }
      : { tabId: str(tabId, 64) });
    return publicState(); });
  on('ui:close-modal', ({ kind }) => {
    // Fechar só a view pedida: o menu manda fechar 'menu' logo depois de
    // mandar abrir Configurações — sem isto, fechava as Configurações.
    if (!kind || modalKind === kind) closeModalView();
    return publicState(); });
  on('ui:modal-ready', () => { if (modalWatchdog) { clearTimeout(modalWatchdog); modalWatchdog = null; } return publicState(); });
  on('ui:open-menu', ({ kind }) => {
    openModalView('menu', { kind: ['file', 'help', 'main'].includes(kind) ? kind : 'main' });
    return publicState(); });
  on('menu:tab', ({ tabId }) => { tabContextMenu(str(tabId, 64)); return publicState(); });
  on('menu:group', ({ groupId }) => { groupContextMenu(str(groupId, 64)); return publicState(); });
  on('menu:profile', ({ id }) => { profileContextMenu(str(id, 64)); return publicState(); });
  on('muse:new-account', () => { const p=store.addProfile('Muse', null); const t=store.addTab(p.id,'https://muse.ai'); activateTab(p.id,t.id); pushState(); return publicState(); });
  on('tab:restore-closed', () => { const a=globalActiveTab(); const t=store.restoreClosedTab(a.profile.id); if(t)activateTab(a.profile.id,t.id); pushState(); return publicState(); });
  on('note:add', ({text}) => { store.addNote(globalActiveTab().profile.id, str(text,5000)); pushState(); return publicState(); });
  on('note:remove', ({id}) => { store.removeNote(globalActiveTab().profile.id, str(id,64)); pushState(); return publicState(); });
  on('reading:toggle', () => { const a=globalActiveTab(); store.toggleReading(a.profile.id,a.tab.url,a.tab.title); pushState(); return publicState(); });
  on('reading:remove', ({url}) => { store.removeReading(globalActiveTab().profile.id,str(url,4096)); pushState(); return publicState(); });
  on('shield:toggle-site', () => { const a=globalActiveTab(); store.toggleShieldException(a.profile.id,hostOf(a.tab.url)); activeView().webContents.reload(); pushState(); return publicState(); });
  on('site:clear-data', async () => { const a=globalActiveTab(); const origin=(()=>{try{return new URL(a.tab.url).origin}catch{return ''}})();
    if(origin){ const ses=session.fromPartition(partitionOf(a.profile.id));
      try{ const cookies=await ses.cookies.get({url:origin}); for(const c of cookies) await ses.cookies.remove(origin,c.name).catch(()=>{}); }catch{}
      await comPrazo(ses.clearStorageData({origin,storages:['localstorage','indexdb','websql','serviceworkers','cachestorage']}),5000).catch(()=>{});
      a.profile.history=a.profile.history.filter(h=>hostOf(h.url)!==hostOf(origin)); store.save(); }
    pushState(); return publicState(); });
  on('page:reader', async () => { const a=globalActiveTab();
    try{ readerData=await activeView().webContents.executeJavaScript("(()=>{const a=document.querySelector('article')||document.querySelector('main')||document.body;const ps=[...a.querySelectorAll('p')].map(p=>p.innerText.trim()).filter(x=>x.length>40);return{title:document.title,url:location.href,text:(ps.length?ps.join('\\n\\n'):a.innerText).slice(0,60000)}})()"); }
    catch{ readerData={title:a.tab.title,url:a.tab.url,text:'Não deu para extrair o texto desta página.'}; }
    setDrawer('reader'); pushState(); return publicState(); });
  on('page:pip', async () => { try{ await activeView().webContents.executeJavaScript("(async()=>{const v=document.querySelector('video');if(!v)throw new Error('sem vídeo');if(document.pictureInPictureElement)await document.exitPictureInPicture();else await v.requestPictureInPicture();})()"); }catch(e){ dialog.showMessageBox(win,{type:'info',title:'Vídeo flutuante',message:'Nenhum vídeo tocando nesta página para flutuar.'}).catch(()=>{}); } return publicState(); });
  on('tab:mute', () => { const v=activeView(); v.webContents.setAudioMuted(!v.webContents.isAudioMuted()); pushState(); return publicState(); });
  on('app:new-window', () => { createWindow(); return publicState(); });
  on('app:new-private-window', () => { createWindow();
    const p = store.addPrivateProfile(); activateTab(p.id, p.activeTabId);
    return publicState(); });
  on('app:find', () => { if (win && !win.isDestroyed()) {
      win.webContents.focus(); win.webContents.send('ui:shortcut', 'f'); }
    return publicState(); });
  on('app:translate', () => { const a = globalActiveTab();
    const url = a && /^https?:/i.test(a.tab.url)
      ? 'https://translate.google.com/translate?sl=auto&tl=pt&u=' + encodeURIComponent(a.tab.url)
      : 'https://translate.google.com/?sl=auto&tl=pt';
    const t = store.addTab(a.profile.id, url); activateTab(a.profile.id, t.id);
    return publicState(); });
  on('app:split', ({ tabId }) => { const id = str(tabId, 64);
    if (!id || splitTabId === id) splitTabId = null;
    else { const f = store.findTab(id);
      if (f && f.profile.open !== false) { splitTabId = id; ensureView(f.profile, f.tab); } }
    layout(); pushState(); return publicState(); });
  on('app:screenshot', async () => { const v = activeView();
    const img = await v.webContents.capturePage();
    const r = await dialog.showSaveDialog(win, { title: 'Salvar captura de tela',
      defaultPath: path.join(app.getPath('downloads'), 'orion-captura.png'),
      filters: [{ name: 'Imagem PNG', extensions: ['png'] }] });
    if (!r.canceled && r.filePath) { fs.writeFileSync(r.filePath, img.toPNG());
      shell.showItemInFolder(r.filePath); }
    return publicState(); });
  on('app:clear-data', async () => { const a = globalActiveTab(); const p = a.profile;
    const r = await dialog.showMessageBox(win, { type: 'warning',
      title: 'Excluir dados de navegação',
      message: 'Excluir dados do perfil ' + p.name + '?',
      detail: 'Histórico e cache: mantém login. Tudo: apaga também cookies e você sai dos sites deste perfil. Favoritos e extensões ficam.',
      buttons: ['Cancelar', 'Histórico e cache', 'Tudo, incl. login'], defaultId: 0, cancelId: 0 });
    if (r.response > 0) { store.clearHistory(p.id);
      const ses = session.fromPartition(partitionOf(p.id));
      try { await ses.clearCache(); if (r.response === 2) await ses.clearStorageData(); } catch {} }
    pushState(); return publicState(); });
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
      + " const t = r('tabs'), nav = r('nav-row'), prof = r('profiles-row');"
      + " const primeira = tabs.querySelector('.tab').getBoundingClientRect();"
      + " const navKids = [...document.getElementById('nav-row').children].map(e => e.id);"
      + " return { ordem: prof.bottom <= nav.top + 1 && nav.top - prof.bottom <= 8,"
      + " mesmaLinha: Math.abs(r('profiles').top - t.top) <= 2,"
      + " soMenu: navKids.join(',') === 'back,forward,reload,address,main-menu-btn',"
      + " semMarca: !document.getElementById('brand') && !document.getElementById('add-profile')"
      + " && !document.getElementById('add-group'),"
      + " largura: t.width, linha: prof.width, semScroll: tabs.scrollWidth <= tabs.clientWidth + 1,"
      + " abaMin: primeira.width, addDepois: r('add-tab').left >= t.right - 1 }; })()");
    const headOk = head.ordem && head.mesmaLinha && head.soMenu && head.semMarca
      && head.semScroll && head.addDepois && head.abaMin >= 70;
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
    // Fluxos principais clicando de verdade: menu Arquivo (view no topo),
    // gaveta de extensões, painel reservado e busca na página.
    openModalView('menu', { kind: 'main' });
    await wait(700);
    const menuInfo = modalView ? await modalView.webContents.executeJavaScript(
      "({ itens: document.querySelectorAll('#main-menu .menu-item').length,"
      + " cats: [...document.querySelectorAll('#main-menu .menu-cat span')].map(e => e.textContent).join('|'),"
      + " visivel: !document.getElementById('main-menu').hidden })") : { itens: 0, cats: '', visivel: false };
    const menuOk = menuInfo.visivel && menuInfo.itens >= 5
      && menuInfo.cats === 'Guias e janelas|Perfil|Página|Ferramentas|Configurações|Ajuda';
    closeModalView(); await wait(150);
    setDrawer('extensions'); await wait(700);
    const drawerOk = !!drawerView && !drawerView.webContents.isDestroyed()
      && drawerView.getBounds().width > 200;
    setDrawer(null);
    openPanel('pdf'); await wait(500);
    const panelOk = openPanelId === 'pdf';
    openPanel('pdf');
    const findOk = await win.webContents.executeJavaScript(
      "document.getElementById('find-close').click();"
      + " document.getElementById('find-row').hidden");
    layout(); await wait(150);
    console.log('ORION_SMOKE_OK perfis=' + store.state.profiles.length
      + ' paineis=' + PANELS.map(x => x.id).join(',')
      + ' modal=' + (modalOk ? 'ok' : 'FALHOU ' + JSON.stringify({ info, mb, cw, ch }))
      + ' layout=' + (layoutOk ? 'ok' : 'FALHOU ' + JSON.stringify({ tb, cw }))
      + ' ua=' + (uaOk ? 'ok' : 'FALHOU ' + ua)
      + ' cabecalho=' + (headOk ? 'ok' : 'FALHOU ' + JSON.stringify(head))
      + ' menu=' + (menuOk ? 'ok' : 'FALHOU ' + JSON.stringify(menuInfo))
      + ' gaveta=' + (drawerOk ? 'ok' : 'FALHOU')
      + ' painel=' + (panelOk ? 'ok' : 'FALHOU')
      + ' busca=' + (findOk ? 'ok' : 'FALHOU'));
  } catch (e) {
    console.log('ORION_SMOKE_FALHOU ' + String(e && e.message || e));
  }
  setTimeout(() => app.quit(), 300);
}

// Atalho na área de trabalho sempre presente (instalador + esta garantia
// ao abrir) e um só: ver desktopShortcutPlan em lib.js.
function ensureDesktopShortcut() {
  try {
    const plan = desktopShortcutPlan({ platform: process.platform,
      packaged: app.isPackaged, userDesktop: app.getPath('desktop'),
      publicDesktop: path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop'),
      exists: f => fs.existsSync(f) });
    let publicGone = true;
    for (const f of plan.remove) {
      try { fs.rmSync(f, { force: true }); } catch { publicGone = false; }
      if (fs.existsSync(f)) publicGone = false;
    }
    if (plan.create && publicGone) {
      shell.writeShortcutLink(plan.create, { target: process.execPath,
        cwd: path.dirname(process.execPath), description: 'Orion Navegador',
        icon: process.execPath, iconIndex: 0 });
    } else if (plan.create && !publicGone) {
      // Público antigo sem permissão para apagar: some o do usuário,
      // continua exatamente um atalho na área de trabalho.
      try { fs.rmSync(plan.create, { force: true }); } catch {}
    }
  } catch { /* atalho nunca impede abrir */ }
}
// Fixar na barra de tarefas: o Windows não deixa o app se fixar sozinho;
// na primeira abertura de cada versão, oferece com a instrução exata.
// "Não mostrar de novo" desliga para as próximas atualizações.
async function offerTaskbarPin() {
  if (process.platform !== 'win32' || !app.isPackaged || process.env.ORION_SMOKE) return;
  const file = path.join(app.getPath('userData'), 'barra-de-tarefas.json');
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch {}
  if (seen.dismissedForever || seen.version === app.getVersion()) return;
  try { fs.writeFileSync(file, JSON.stringify({ ...seen, version: app.getVersion() })); } catch {}
  if (!win || win.isDestroyed()) return;
  const r = await dialog.showMessageBox(win, { type: 'info',
    title: 'Fixar o Orion na barra de tarefas',
    message: 'Quer o Orion sempre à mão na barra de tarefas?',
    detail: 'O Windows exige a sua confirmação: clique com o botão direito '
      + 'no ícone do Orion na barra de tarefas (aqui embaixo, com ele aberto) '
      + 'e escolha “Fixar na barra de tarefas”.\n\n'
      + 'O atalho na área de trabalho já foi criado/atualizado.',
    buttons: ['Entendi', 'Não mostrar de novo'], defaultId: 0, cancelId: 0,
  }).catch(() => ({ response: 0 }));
  if (r.response === 1) {
    try { fs.writeFileSync(file, JSON.stringify(
      { version: app.getVersion(), dismissedForever: true })); } catch {}
  }
}
let startupApplied = false;
function ensureStore() {
  if (!store) store = new Store(path.join(app.getPath('userData'), 'estado.json'));
  return store;
}
// DNS seguro (DoH) das Configurações; aplicado na abertura e ao mudar
// (se o motor só aceitar na abertura, vale na próxima — a tela avisa).
function applySecureDns() {
  try {
    if (!app.configureHostResolver) return false;
    const st = ensureStore().state.settings;
    app.configureHostResolver(secureDnsConfig(st.secureDnsMode, st.secureDnsProvider));
    return true;
  } catch { return false; }
}
function createWindow() {
  // Nova janela de verdade: compartilha perfis/abas; a view da aba ativa
  // acompanha a janela focada (layout move a view para ela).
  ensureStore();
  if (!startupApplied) { startupApplied = true; store.applyStartup(); }
  const w = new BrowserWindow({
    width: 1280, height: 820, minWidth: 760, minHeight: 480,
    title: 'Orion Navegador',
    icon: path.join(ROOT, 'brand', 'orion-navegador-icon-512.png'),
    backgroundColor: '#171221', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  windows.add(w); win = w;
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });
  w.setMenuBarVisibility(false); // Arquivo/Ajuda ficam só no cabeçalho Orion
  buildMenu();
  w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  w.on('resize', () => { if (win === w) { layout(); scheduleLayout(); } });
  for (const ev of ['maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen', 'show'])
    w.on(ev, () => { if (win === w) { layout(); scheduleLayout(); } });
  w.on('focus', () => { win = w; layout(); scheduleLayout(); pushState(); });
  w.on('closed', () => { windows.delete(w);
    if (win === w) { win = [...windows].find(x => !x.isDestroyed()) || null;
      if (win) { layout(); scheduleLayout(); pushState(); } } });
  w.webContents.once('did-finish-load', () => {
    win = w;
    const active = globalActiveTab();
    activateTab(active.profile.id, active.tab.id);
    if (!createWindow.timersStarted) {
      createWindow.timersStarted = true;
      setInterval(sweepDormant, 60 * 1000);
      runUpdateCycle(false);
      setInterval(() => runUpdateCycle(false), CHECK_INTERVAL_MS);
      offerTaskbarPin();
    }
    if (process.env.ORION_SMOKE) runSmoke();
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
// Aceleração de hardware e DNS seguro valem desde a abertura: lê o estado
// antes do ready (só arquivo local, sem janela).
try {
  const st = ensureStore().state.settings;
  if (st.hardwareAcceleration === false) app.disableHardwareAcceleration();
  applySecureDns();
} catch { /* padrão do motor */ }
app.on('second-instance', () => {
  const w = [...windows].find(x => !x.isDestroyed());
  if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
});
app.on('certificate-error', (e, _wc, url, _error, _cert, cb) => {
  e.preventDefault();
  dialog.showMessageBox(win, { type: 'warning', title: 'Certificado inválido',
    message: 'O certificado de ' + url + ' não é confiável.',
    detail: 'Continuar pode expor senhas e dados. Só continue se você conhece este site.',
    buttons: ['Voltar (seguro)', 'Continuar mesmo assim'], defaultId: 0, cancelId: 0 })
    .then(r => cb(r.response === 1)).catch(() => cb(false));
});
app.on('before-quit', () => { try { if (store) store.save(); } catch {} });
app.whenReady().then(async () => {
  ensureDesktopShortcut();
  // Widevine (castLabs ECS): aguarda o CDM quando a API existir; sem ela, segue normal.
  try { if (electron.components && electron.components.whenReady) await electron.components.whenReady(); } catch { /* sem CDM */ }
  registerIpc(); createWindow();
});
app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (e, url) => {
    if (/^(https?|about|file|orion-panel):/i.test(url)) return;
    e.preventDefault();
  });
});
