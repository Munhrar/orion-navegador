'use strict';
// Lógica pura de perfis/abas (sem Electron) — testável com node puro.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sanitizeIconUrl, searchUrl } = require('./lib');

const COLORS = ['#8b5cf6', '#f97316', '#06b6d4', '#22c55e', '#ec4899', '#eab308', '#3b82f6', '#ef4444'];
const HOME = 'about:blank';

function newId() { return crypto.randomUUID().replace(/-/g, '').slice(0, 16); }

// Cada aba pertence a UM perfil (profileId): várias abas de perfis diferentes
// ficam abertas lado a lado, cada uma na sessão/login do seu perfil.
function makeTab(url, profileId) {
  return { id: newId(), profileId: profileId || null, url: url || HOME, title: 'Nova aba', zoom: 1,
    lastActiveAt: Date.now(), pinned: false, groupId: null, favicon: null, icon: null, assistantName: null };
}
function makeGroup(name, color) {
  return { id: newId(), name: String(name || 'Grupo').slice(0, 40),
    color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : COLORS[1], collapsed: false };
}
// Nome de perfil único: criar/renomear nunca gera outro "2" igual.
// Numérico avança na sequência (2 -> 3 -> 4, "Muse 2" -> "Muse 3");
// nome comum ganha sufixo ("Novo perfil" -> "Novo perfil (2)").
// Perfis antigos já duplicados são renomeados na abertura (ver
// dedupeProfileNames), preservando id, login e todos os dados.
function cleanProfileName(name) {
  return String(name || 'Perfil').trim().replace(/\s+/g, ' ').slice(0, 40).trim() || 'Perfil';
}
function profileNameKey(name) { return cleanProfileName(name).toLocaleLowerCase('pt-BR'); }
function uniqueProfileName(name, profiles, excludeId) {
  const desired = cleanProfileName(name);
  const taken = new Set((profiles || [])
    .filter(p => p && p.id !== excludeId)
    .map(p => profileNameKey(p.name)));
  if (!taken.has(profileNameKey(desired))) return desired;
  let base = desired, separator = ' (', suffix = ')', next = 2;
  const parenthesized = desired.match(/^(.*?)\s*\((\d{1,9})\)$/);
  const trailing = desired.match(/^(.*\S)\s+(\d{1,9})$/);
  if (parenthesized) {
    base = parenthesized[1].trim() || 'Perfil';
    next = Number(parenthesized[2]) + 1;
  } else if (/^\d{1,9}$/.test(desired)) {
    base = ''; separator = ''; suffix = '';
    next = Number(desired) + 1;
  } else if (trailing) {
    base = trailing[1].trim(); separator = ' '; suffix = '';
    next = Number(trailing[2]) + 1;
  }
  for (;;) {
    const tail = separator + next + suffix;
    const candidate = (base.slice(0, Math.max(0, 40 - tail.length)).trimEnd() + tail).trim();
    if (!taken.has(profileNameKey(candidate))) return candidate;
    next++;
  }
}
// Migração na abertura: nome repetido (estado antigo, ex. Principal, 1,
// 2, 2, 3) é renomeado na hora para nome único — o primeiro mantém o nome,
// os seguintes avançam (segundo "2" vira "4", pulando o "3" que já existe).
// Só o nome muda: id (sessão/login), abas, histórico, favoritos e
// extensões ficam intactos. Nada é apagado e não depende de faixa/clique.
function dedupeProfileNames(profiles) {
  const seen = new Set();
  const renamed = [];
  for (const p of profiles || []) {
    if (!p) continue;
    p.name = cleanProfileName(p.name);
    p.open = p.open !== false; // fechado = fora da barra, dados/login intactos
    const key = profileNameKey(p.name);
    if (!seen.has(key)) { seen.add(key); continue; }
    const from = p.name;
    p.name = uniqueProfileName(p.name, profiles, p.id);
    seen.add(profileNameKey(p.name));
    renamed.push({ id: p.id, from, to: p.name });
  }
  return renamed;
}
function cleanStartupUrls(urls) {
  const list = Array.isArray(urls) ? urls : String(urls || '').split(/\n+/);
  return [...new Set(list.map(u => String(u || '').trim()).filter(Boolean)
    .filter(u => !/^[a-z][a-z0-9+.-]*:/i.test(u) || /^https?:/i.test(u))
    .map(u => normalizeUrl(u.slice(0, 4096)))
    .filter(u => /^https?:/i.test(u) && !/duckduckgo\.com\/\?q=/.test(u)))].slice(0, 20);
}
const PERMISSION_KEYS = ['media', 'geolocation', 'notifications', 'clipboard-read', 'display-capture'];
function defaultPrivacy() {
  return { blockThirdPartyCookies: true, doNotTrack: true, forceHttps: true, stripTracking: true, clearOnProfileClose: false,
    permissions: Object.fromEntries(PERMISSION_KEYS.map(k => [k, 'ask'])) };
}
function cleanPrivacy(raw) {
  const d = defaultPrivacy();
  const r = raw && typeof raw === 'object' ? raw : {};
  const perms = r.permissions && typeof r.permissions === 'object' ? r.permissions : {};
  return { blockThirdPartyCookies: r.blockThirdPartyCookies !== false, doNotTrack: r.doNotTrack !== false,
    forceHttps: r.forceHttps !== false, stripTracking: r.stripTracking !== false,
    clearOnProfileClose: !!r.clearOnProfileClose,
    permissions: Object.fromEntries(PERMISSION_KEYS.map(k =>
      [k, perms[k] === 'deny' ? 'deny' : 'ask'])) };
}
// Configurações globais validadas: valor fora da lista volta ao padrão,
// nunca quebra a abertura nem finge opção que não existe.
function cleanSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const pick = (v, list, dflt) => list.includes(v) ? v : dflt;
  return {
    verticalTabs: !!r.verticalTabs,
    startup: pick(r.startup, ['newtab', 'session', 'custom'], 'session'),
    startupUrls: cleanStartupUrls(r.startupUrls),
    theme: pick(r.theme, ['dark', 'light', 'system'], 'dark'),
    density: pick(r.density, ['comfortable', 'compact'], 'comfortable'),
    fontScale: pick(Number(r.fontScale), [90, 100, 110, 125], 100),
    // Lateral auto-hide (pedido Daniel 2027-01-01): some sozinha, aparece
    // no hover da borda e com painel aberto. Fixada só se ele fixar.
    sidebarPinned: r.sidebarPinned === true,
    newTabBookmarks: r.newTabBookmarks !== false,
    newTabRecents: r.newTabRecents !== false,
    searchEngine: pick(r.searchEngine, ['duckduckgo', 'google', 'bing', 'brave'], 'duckduckgo'),
    secureDnsMode: pick(r.secureDnsMode, ['off', 'automatic', 'secure'], 'automatic'),
    secureDnsProvider: pick(r.secureDnsProvider, ['cloudflare', 'google', 'quad9'], 'cloudflare'),
    sleepMinutes: pick(Number(r.sleepMinutes), [0, 5, 10, 30, 60], 10),
    hardwareAcceleration: r.hardwareAcceleration !== false,
    preloadNeighbors: !!r.preloadNeighbors,
  };
}
function makeProfile(name, color) {
  const id = newId();
  const tab = makeTab(HOME, id);
  return {
    id,
    name: String(name || 'Perfil').slice(0, 40),
    color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : COLORS[0],
    createdAt: Date.now(),
    tabs: [tab],
    activeTabId: tab.id,
    bookmarks: [], history: [], extensions: [], notes: [], readingList: [], closedTabs: [], shieldExceptions: [], trackerBlocking: true, privacy: defaultPrivacy(), groups: [], open: true,
  };
}
function defaultState() {
  const p = makeProfile('Principal', COLORS[0]);
  return { version: 4, profiles: [p], activeProfileId: p.id, tabOrder: [p.tabs[0].id], downloads: [], settings: cleanSettings({}), update: { autoUpdate: true, postponedUntil: 0, failedVersion: '', failedAt: 0 } };
}
function sanitize(state) {
  if (!state || !Array.isArray(state.profiles) || !state.profiles.length) return defaultState();
  const seen = new Set();
  state.profiles = state.profiles.filter(p => p && !p.private && /^[a-zA-Z0-9_-]{1,64}$/.test(String(p.id || ''))
    && !seen.has(p.id) && seen.add(p.id));
  if (!state.profiles.length) return defaultState();
  // Nome duplicado de estado antigo some já na abertura, renomeando os
  // repetidos (dados/login preservados) — sem depender de faixa na tela.
  dedupeProfileNames(state.profiles);
  const seenTabs = new Set();
  for (const p of state.profiles) {
    p.name = cleanProfileName(p.name);
    if (!/^#[0-9a-f]{6}$/i.test(p.color || '')) p.color = COLORS[0];
    if (!Array.isArray(p.tabs)) p.tabs = [];
    p.tabs = p.tabs.filter(t => t && t.id && !seenTabs.has(String(t.id)) && seenTabs.add(String(t.id))).map(t => ({
      id: String(t.id), profileId: p.id, // dono é o perfil onde a aba está guardada
      url: /^(https?:|file:)/i.test(String(t.url || '')) || t.url === HOME ? String(t.url).slice(0, 4096) : HOME, title: String(t.title || 'Nova aba').slice(0, 200),
      zoom: Math.min(3, Math.max(0.25, Number(t.zoom) || 1)), lastActiveAt: Number(t.lastActiveAt) || Date.now(), pinned: !!t.pinned,
      groupId: t.groupId ? String(t.groupId).slice(0, 64) : null,
      favicon: sanitizeIconUrl(t.favicon), icon: sanitizeIconUrl(t.icon), assistantName: t.assistantName?String(t.assistantName).slice(0,40):null,
    }));
    const list = (v, max) => Array.isArray(v) ? v.slice(0, max) : [];
    p.bookmarks = list(p.bookmarks, 2000).filter(b => b && /^https?:/i.test(String(b.url || ''))).map(b => ({ url: String(b.url).slice(0,4096), title: String(b.title||b.url).slice(0,200), at: Number(b.at)||0 }));
    p.history = list(p.history, 1000).filter(h => h && /^https?:/i.test(String(h.url || ''))).map(h => ({ url: String(h.url).slice(0,4096), title: String(h.title||h.url).slice(0,200), at: Number(h.at)||0 }));
    p.extensions = list(p.extensions, 100).filter(e => e && e.id && e.path).map(e => ({ id:String(e.id).slice(0,64), name:String(e.name||e.id).slice(0,120), version:String(e.version||'').slice(0,30), path:String(e.path).slice(0,1024), source:String(e.source||'local').slice(0,30) }));
    p.notes=list(p.notes,500).filter(n=>n&&n.id).map(n=>({id:String(n.id).slice(0,64),text:String(n.text||'').slice(0,5000),at:Number(n.at)||0}));
    p.readingList=list(p.readingList,1000).filter(b=>b&&/^https?:/i.test(String(b.url||''))).map(b=>({url:String(b.url).slice(0,4096),title:String(b.title||b.url).slice(0,200),at:Number(b.at)||0,read:!!b.read}));
    p.closedTabs=list(p.closedTabs,50).filter(b=>b&&/^(https?:|file:)/i.test(String(b.url||''))).map(b=>({url:String(b.url).slice(0,4096),title:String(b.title||b.url).slice(0,200),at:Number(b.at)||0}));
    p.shieldExceptions=list(p.shieldExceptions,500).map(x=>String(x).toLowerCase().slice(0,253)).filter(Boolean);
    p.trackerBlocking = p.trackerBlocking !== false;
    p.privacy = cleanPrivacy(p.privacy);
    const gseen = new Set();
    p.groups = (Array.isArray(p.groups) ? p.groups : [])
      .filter(g => g && g.id && !gseen.has(g.id) && gseen.add(g.id)).slice(0, 500)
      .map(g => ({ id: String(g.id).slice(0, 64), name: String(g.name || 'Grupo').slice(0, 40),
        color: /^#[0-9a-f]{6}$/i.test(g.color || '') ? g.color : COLORS[1], collapsed: !!g.collapsed }));
    const gids = new Set(p.groups.map(g => g.id));
    for (const t of p.tabs) if (t.groupId && !gids.has(t.groupId)) t.groupId = null;
    p.groups = p.groups.filter(g => p.tabs.some(t => t.groupId === g.id));
    if (!p.tabs.some(t => t.id === p.activeTabId)) p.activeTabId = p.tabs.length ? p.tabs[0].id : null;
  }
  if (!state.profiles.some(p => p.open)) state.profiles[0].open = true;
  const activeP = state.profiles.find(p => p.id === state.activeProfileId);
  if (!activeP || !activeP.open) state.activeProfileId = state.profiles.find(p => p.open).id;
  // Ordem global da barra: abas de todos os perfis lado a lado.
  if (!state.profiles.some(p => p.open && p.tabs.length)) {
    const firstOpen = state.profiles.find(p => p.open);
    const t = makeTab(HOME, firstOpen.id);
    firstOpen.tabs.push(t); firstOpen.activeTabId = t.id;
  }
  const allIds = state.profiles.flatMap(p => p.tabs.map(t => t.id));
  const idSet = new Set(allIds);
  const order = (Array.isArray(state.tabOrder) ? state.tabOrder : []).filter(id => idSet.has(id));
  for (const id of allIds) if (!order.includes(id)) order.push(id);
  state.tabOrder = [...new Set(order)];
  state.downloads = (Array.isArray(state.downloads) ? state.downloads : []).slice(0, 200)
    .filter(d => d && d.id).map(d => ({ id: String(d.id).slice(0, 64),
      profileId: String(d.profileId || '').slice(0, 64), name: String(d.name || 'download').slice(0, 200),
      path: String(d.path || '').slice(0, 1024), url: String(d.url || '').slice(0, 4096),
      total: Number(d.total) || 0, received: Number(d.received) || 0,
      // Download "em andamento" ao abrir = o app fechou no meio: interrompido,
      // senão ele bloqueava a atualização silenciosa para sempre.
      state: d.state === 'progressing' ? 'interrupted'
        : ['completed', 'cancelled', 'interrupted'].includes(d.state) ? d.state : 'interrupted',
      at: Number(d.at) || 0 }));
  const u = state.update && typeof state.update === 'object' ? state.update : {};
  state.update = { autoUpdate: u.autoUpdate !== false, postponedUntil: Number(u.postponedUntil)||0,
    failedVersion: String(u.failedVersion||'').slice(0,30), failedAt: Number(u.failedAt)||0 };
  state.settings = cleanSettings(state.settings);
  state.version = 4;
  return state;
}

// Perfil "vazio" pelo estado: sem favoritos/histórico/extensões e só aba
// em branco. Login (cookies) é conferido no main antes de limpar.
function isProfileEmpty(p) {
  return p && !(p.bookmarks || []).length && !(p.history || []).length
    && !(p.extensions || []).length
    && (p.tabs || []).every(t => !t.url || t.url === HOME);
}
// Grupos de nome repetido: mantém o primeiro COM dados (ou o primeiro) e
// marca só os vazios extras como limpáveis. Com dados nunca entra na lista.
function duplicateProfileCleanup(profiles) {
  const groups = new Map();
  for (const p of profiles || []) {
    const key = profileNameKey(p.name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const out = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const keep = group.find(p => !isProfileEmpty(p)) || group[0];
    const remove = group.filter(p => p !== keep && isProfileEmpty(p));
    if (remove.length) out.push({ name: keep.name, keepId: keep.id,
      removeIds: remove.map(p => p.id) });
  }
  return out;
}

class Store {
  constructor(file) {
    this.file = file;
    this.state = defaultState();
    this.renamedProfiles = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const before = new Map((Array.isArray(raw && raw.profiles) ? raw.profiles : [])
        .filter(p => p && p.id).map(p => [String(p.id), String(p.name || '')]));
      this.state = sanitize(raw);
      // Migração gravada na hora: o estado em disco já abre sem duplicado
      // na próxima vez, mesmo se o app fechar sem nenhuma outra ação.
      this.renamedProfiles = this.state.profiles
        .filter(p => before.has(p.id) && before.get(p.id) !== p.name)
        .map(p => ({ id: p.id, from: before.get(p.id), to: p.name }));
      if (this.renamedProfiles.length) { try { this.save(); } catch { /* nome já vale em memória */ } }
    } catch {
      try { if (fs.existsSync(file) && fs.statSync(file).size > 0)
        fs.copyFileSync(file, file + '.corrompido-' + Date.now()); } catch { /* sem backup */ }
    }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp-' + process.pid;
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeSync(fd, JSON.stringify(this.state, null, 2)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.file); // atômico: nunca corrompe o estado
  }
  profile(id) { return this.state.profiles.find(p => p.id === id) || null; }
  // Todas as abas (de todos os perfis) na ordem da barra.
  allTabs() {
    const byId = new Map();
    for (const p of this.state.profiles) for (const t of p.tabs) byId.set(t.id, { profile: p, tab: t });
    const out = [];
    for (const id of this.state.tabOrder || []) if (byId.has(id)) { out.push(byId.get(id)); byId.delete(id); }
    for (const v of byId.values()) out.push(v);
    return out;
  }
  openTabs() { return this.allTabs().filter(x => x.profile.open !== false); }
  findTab(tabId) { return this.allTabs().find(x => x.tab.id === tabId) || null; }
  findGroup(groupId) {
    for (const p of this.state.profiles) { const g = p.groups.find(x => x.id === groupId); if (g) return { profile: p, group: g }; }
    return null;
  }
  _pruneOrder() {
    const ids = new Set(this.state.profiles.flatMap(p => p.tabs.map(t => t.id)));
    this.state.tabOrder = (this.state.tabOrder || []).filter(id => ids.has(id));
    for (const id of ids) if (!this.state.tabOrder.includes(id)) this.state.tabOrder.push(id);
  }
  _syncNested() {
    const pos = new Map((this.state.tabOrder || []).map((id, i) => [id, i]));
    for (const p of this.state.profiles) p.tabs.sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0));
  }
  activeProfile() { return this.profile(this.state.activeProfileId); }
  // Conferência para o formulário avisar antes de salvar.
  profileNameCheck(name, excludeId) {
    const desired = cleanProfileName(name);
    const suggested = uniqueProfileName(desired, this.state.profiles, excludeId || null);
    return { name: desired, suggested, duplicate: suggested !== desired };
  }
  // Perfis ILIMITADOS: nenhum teto aqui, de propósito.
  addProfile(name, color) {
    const p = makeProfile(uniqueProfileName(name, this.state.profiles),
      color || COLORS[this.state.profiles.length % COLORS.length]);
    this.state.profiles.push(p);
    this.state.tabOrder.push(p.tabs[0].id);
    this.state.activeProfileId = p.id;
    this.save();
    return p;
  }
  renameProfile(id, name, color) {
    const p = this.profile(id); if (!p) return null;
    if (name) p.name = uniqueProfileName(name, this.state.profiles, p.id);
    if (/^#[0-9a-f]{6}$/i.test(color || '')) p.color = color;
    this.save(); return p;
  }
  deleteProfile(id) {
    // Sempre manter ao menos um perfil: o último não pode ser excluído.
    if (this.state.profiles.length <= 1) return null;
    const i = this.state.profiles.findIndex(p => p.id === id);
    if (i < 0) return null;
    const [removed] = this.state.profiles.splice(i, 1);
    if (this.state.activeProfileId === id) {
      const withTab = this.openTabs()[0];
      this.state.activeProfileId = withTab ? withTab.profile.id : this.state.profiles[0].id;
    }
    this._pruneOrder();
    this.save(); return removed;
  }
  // Fechar perfil NÃO exclui: sai da barra/abas, login e dados ficam,
  // e ele pode ser reaberto depois. Excluir é deleteProfile (separado).
  closeProfile(id) {
    const p = this.profile(id); if (!p || p.open === false) return null;
    p.open = false;
    if (this.state.activeProfileId === id) {
      const next = this.openTabs()[0];
      // Sem outro perfil aberto, mantém o id: fechar o único perfil fecha o
      // Orion (main) e a abertura seguinte reabre este perfil (sanitize).
      if (next) this.state.activeProfileId = next.profile.id;
    }
    this.save(); return p;
  }
  // Janela privativa: perfil efêmero, sessão em memória (main usa partição
  // sem persist:), some ao fechar e nunca é restaurado na abertura.
  addPrivateProfile() {
    const p = makeProfile(uniqueProfileName('Privativo', this.state.profiles), '#111827');
    p.private = true;
    this.state.profiles.push(p); this.state.tabOrder.push(p.tabs[0].id);
    this.state.activeProfileId = p.id; this.save(); return p;
  }
  reopenProfile(id) {
    const p = this.profile(id); if (!p) return null;
    p.open = true;
    if (!p.tabs.length) { const t = makeTab(HOME, p.id); p.tabs.push(t); p.activeTabId = t.id; this.state.tabOrder.push(t.id); }
    this.state.activeProfileId = p.id;
    this.save(); return p;
  }
  setStartup(mode, urls) {
    const clean = cleanStartupUrls(urls);
    this.state.settings.startup = ['newtab', 'session', 'custom'].includes(mode) ? mode : 'session';
    if (urls != null) this.state.settings.startupUrls = clean;
    this.save(); return this.state.settings;
  }
  // "Ao inicializar" (como no Edge): sessão anterior restaura as abas;
  // nova guia/sites personalizados trocam as abas não fixadas dos perfis
  // ABERTOS (fixadas e perfis fechados ficam intactos, login/dados também).
  applyStartup() {
    const { startup, startupUrls } = this.state.settings;
    if (startup === 'session') return false;
    const active = this.activeProfile();
    for (const p of this.state.profiles) {
      if (p.open === false) continue;
      p.tabs = p.tabs.filter(t => t.pinned);
      p.groups = p.groups.filter(g => p.tabs.some(t => t.groupId === g.id));
      if (!p.tabs.some(t => t.id === p.activeTabId)) p.activeTabId = p.tabs.length ? p.tabs[0].id : null;
    }
    const urls = startup === 'custom' && startupUrls.length ? startupUrls : [HOME];
    const fresh = urls.map(u => makeTab(u, active.id));
    active.tabs.push(...fresh); active.activeTabId = fresh[0].id;
    this._pruneOrder();
    this.save(); return true;
  }
  setActiveProfile(id) {
    const p = this.profile(id); if (!p) return false;
    p.open = true;
    this.state.activeProfileId = id; this.save(); return true;
  }
  // Nova aba nasce no perfil informado (o ativo, por padrão de quem chama).
  addTab(profileId, url) {
    const p = this.profile(profileId); if (!p) return null;
    p.open = true;
    const t = makeTab(url, p.id); p.tabs.push(t); p.activeTabId = t.id;
    this.state.tabOrder.push(t.id);
    this.save(); return t;
  }
  closeTab(profileId, tabId) {
    const found = this.findTab(tabId); if (!found) return false;
    const p = found.profile;
    const i = p.tabs.findIndex(t => t.id === tabId);
    const gid = p.tabs[i].groupId;
    if(/^(https?:|file:)/i.test(p.tabs[i].url||'')){p.closedTabs=p.closedTabs||[];p.closedTabs.unshift({url:p.tabs[i].url,title:p.tabs[i].title,at:Date.now()});p.closedTabs=p.closedTabs.slice(0,50);}
    p.tabs.splice(i, 1);
    if (gid && !p.tabs.some(t => t.groupId === gid)) p.groups = p.groups.filter(g => g.id !== gid);
    if (p.activeTabId === tabId)
      p.activeTabId = p.tabs.length ? p.tabs[Math.min(i, p.tabs.length - 1)].id : null;
    // Não recria uma "Nova aba" idêntica ao fechar a última: isso fazia o ×
    // parecer quebrado. Sem aba aberta, o main fecha o Orion; na abertura
    // seguinte, sanitize cria a aba inicial de novo.
    this._pruneOrder();
    this.save(); return true;
  }
  restoreClosedTab(profileId){const p=this.profile(profileId);if(!p||!(p.closedTabs||[]).length)return null;const c=p.closedTabs.shift();const t=this.addTab(p.id,c.url);t.title=c.title;this.save();return t;}
  addNote(profileId,text){const p=this.profile(profileId);if(!p||!String(text||'').trim())return null;const n={id:newId(),text:String(text).trim().slice(0,5000),at:Date.now()};p.notes.unshift(n);this.save();return n;}
  removeNote(profileId,id){const p=this.profile(profileId);if(p){p.notes=p.notes.filter(n=>n.id!==id);this.save();}}
  toggleReading(profileId,url,title){const p=this.profile(profileId);if(!p||!/^https?:/i.test(url||''))return false;const i=p.readingList.findIndex(x=>x.url===url);if(i>=0)p.readingList.splice(i,1);else p.readingList.unshift({url:String(url).slice(0,4096),title:String(title||url).slice(0,200),at:Date.now(),read:false});this.save();return i<0;}
  removeReading(profileId,url){const p=this.profile(profileId);if(p){p.readingList=p.readingList.filter(x=>x.url!==url);this.save();}}
  toggleShieldException(profileId,host){const p=this.profile(profileId);if(!p||!host)return false;const h=String(host).toLowerCase();const i=p.shieldExceptions.indexOf(h);if(i>=0)p.shieldExceptions.splice(i,1);else p.shieldExceptions.push(h);this.save();return i<0;}
  setActiveTab(profileId, tabId) {
    const found = this.findTab(tabId); if (!found) return false;
    found.profile.open = true;
    found.profile.activeTabId = tabId;
    this.state.activeProfileId = found.profile.id; // perfil ativo = perfil da aba ativa
    this.save(); return true;
  }
  updateTab(profileId, tabId, patch) {
    const p = this.profile(profileId); if (!p) return;
    const t = p.tabs.find(x => x.id === tabId); if (!t) return;
    if (patch.url) t.url = String(patch.url).slice(0, 4096);
    if (patch.title) t.title = String(patch.title).slice(0, 200);
    if (patch.zoom) t.zoom = Math.min(3, Math.max(0.25, Number(patch.zoom) || 1));
    if (patch.lastActiveAt) t.lastActiveAt = Number(patch.lastActiveAt);
    if (patch.pinned != null) t.pinned = !!patch.pinned;
    if ('favicon' in patch) t.favicon = sanitizeIconUrl(patch.favicon);
    if ('icon' in patch) t.icon = sanitizeIconUrl(patch.icon);
    if ('assistantName' in patch) t.assistantName = patch.assistantName?String(patch.assistantName).slice(0,40):null;
    this.save();
  }

  duplicateTab(profileId, tabId) {
    const found=this.findTab(tabId); if(!found) return null;
    const { profile: p, tab: t } = found;
    const copy=makeTab(t.url, p.id); copy.title=t.title; copy.zoom=t.zoom||1;
    copy.favicon=t.favicon; copy.icon=t.icon; copy.groupId=t.groupId;
    p.tabs.splice(p.tabs.indexOf(t)+1,0,copy); p.activeTabId=copy.id;
    const oi=this.state.tabOrder.indexOf(t.id);
    this.state.tabOrder.splice(oi<0?this.state.tabOrder.length:oi+1,0,copy.id);
    this._syncNested();
    this.save(); return copy;
  }
  closeOtherTabs(profileId, tabId) {
    const p=this.profile(profileId); if(!p) return [];
    const removed=p.tabs.filter(t=>t.id!==tabId && !t.pinned);
    p.tabs=p.tabs.filter(t=>t.id===tabId || t.pinned);
    p.groups=p.groups.filter(g=>p.tabs.some(t=>t.groupId===g.id));
    if(!p.tabs.some(t=>t.id===p.activeTabId)) p.activeTabId=tabId;
    this._pruneOrder();
    this.save(); return removed;
  }
  // Troca o perfil da aba: ela passa a viver na sessão/login do novo perfil
  // (quem chama descarta a view e recarrega). Avatar é limpo: outra conta,
  // outro avatar — será coletado de novo na página.
  setTabProfile(tabId, toId) {
    const found=this.findTab(tabId), to=this.profile(toId);
    if(!found||!to) return null;
    const { profile: from, tab } = found;
    if (from===to) return tab;
    const i=from.tabs.findIndex(t=>t.id===tabId);
    from.tabs.splice(i,1);
    const gid=tab.groupId; tab.groupId=null; tab.icon=null; tab.profileId=to.id;
    if (gid && !from.tabs.some(t=>t.groupId===gid)) from.groups=from.groups.filter(g=>g.id!==gid);
    if (from.activeTabId===tabId)
      from.activeTabId=from.tabs.length?from.tabs[Math.min(i,from.tabs.length-1)].id:null;
    to.open = true;
    to.tabs.push(tab); to.activeTabId=tab.id;
    this.state.activeProfileId=to.id;
    this._syncNested(); // posição na barra global não muda
    this.save(); return tab;
  }
  moveTab(fromId, toId, tabId) { return this.setTabProfile(tabId, toId); }
  group(profileId, groupId) { const p=this.profile(profileId); return p ? p.groups.find(g=>g.id===groupId)||null : null; }
  createGroup(profileId, name, color, tabId) {
    const p=this.profile(profileId); if(!p) return null;
    const g=makeGroup(name, color || COLORS[(p.groups.length+1)%COLORS.length]);
    p.groups.push(g);
    if (tabId) { const t=p.tabs.find(x=>x.id===tabId); if(t) t.groupId=g.id; }
    if (!p.tabs.some(t=>t.groupId===g.id)) { const t=p.tabs.find(x=>x.id===p.activeTabId)||p.tabs[0]; if(t) t.groupId=g.id; }
    this.save(); return g;
  }
  renameGroup(profileId, groupId, name, color) {
    const g=this.group(profileId,groupId); if(!g) return null;
    if (name) g.name=String(name).slice(0,40);
    if (/^#[0-9a-f]{6}$/i.test(color||'')) g.color=color;
    this.save(); return g;
  }
  setGroupCollapsed(profileId, groupId, collapsed) {
    const p=this.profile(profileId), g=this.group(profileId,groupId); if(!g) return false;
    g.collapsed = collapsed==null ? !g.collapsed : !!collapsed;
    // aba ativa nunca fica escondida num grupo recolhido
    if (g.collapsed) { const act=p.tabs.find(t=>t.id===p.activeTabId); if(act && act.groupId===g.id) g.collapsed=false; }
    this.save(); return g.collapsed;
  }
  assignTabToGroup(profileId, tabId, groupId) {
    const p=this.profile(profileId); if(!p) return false;
    const t=p.tabs.find(x=>x.id===tabId); if(!t) return false;
    if (groupId && !p.groups.some(g=>g.id===groupId)) return false;
    const old=t.groupId; t.groupId=groupId||null;
    if (old && !p.tabs.some(x=>x.groupId===old)) p.groups=p.groups.filter(g=>g.id!==old);
    // mantém as abas do grupo juntas na ordem global da barra
    if (t.groupId) {
      this.state.tabOrder=this.state.tabOrder.filter(id=>id!==t.id);
      let last=-1;
      this.state.tabOrder.forEach((id,i)=>{ const f=this.findTab(id); if(f&&f.tab.groupId===t.groupId) last=i; });
      this.state.tabOrder.splice(last+1,0,t.id);
      this._syncNested();
      const g=p.groups.find(x=>x.id===t.groupId); if(g) g.collapsed=false;
    }
    this.save(); return true;
  }
  // Fecha o grupo inteiro; devolve as abas fechadas (para descartar as views).
  closeGroup(profileId, groupId) {
    const p=this.profile(profileId); if(!p) return [];
    const removed=p.tabs.filter(t=>t.groupId===groupId);
    p.tabs=p.tabs.filter(t=>t.groupId!==groupId);
    p.groups=p.groups.filter(g=>g.id!==groupId);
    if(!this.state.profiles.some(x=>x.open!==false && x.tabs.length)) {
      const owner = p.open!==false ? p : this.state.profiles.find(x=>x.open!==false);
      const t=makeTab(HOME,owner.id); owner.tabs.push(t); owner.activeTabId=t.id;
    }
    if(!p.tabs.some(t=>t.id===p.activeTabId)) p.activeTabId=p.tabs.length?p.tabs[0].id:null;
    this._pruneOrder();
    this.save(); return removed;
  }
  // Desagrupa sem fechar abas.
  ungroup(profileId, groupId) {
    const p=this.profile(profileId); if(!p) return false;
    for (const t of p.tabs) if(t.groupId===groupId) t.groupId=null;
    p.groups=p.groups.filter(g=>g.id!==groupId);
    this.save(); return true;
  }
  reorderTab(profileId, tabId, targetTabId) {
    if (!this.findTab(tabId) || !this.findTab(targetTabId) || tabId===targetTabId) return false;
    this.state.tabOrder=this.state.tabOrder.filter(id=>id!==tabId);
    this.state.tabOrder.splice(this.state.tabOrder.indexOf(targetTabId),0,tabId);
    this._syncNested();
    this.save(); return true;
  }
  setVerticalTabs(on) { this.state.settings.verticalTabs=!!on; this.save(); return this.state.settings.verticalTabs; }
  toggleBookmark(profileId, url, title) {
    const p = this.profile(profileId); if (!p || !url) return false;
    const i = p.bookmarks.findIndex(b => b.url === url);
    if (i >= 0) p.bookmarks.splice(i, 1);
    else p.bookmarks.unshift({ url: String(url).slice(0,4096), title: String(title||url).slice(0,200), at: Date.now() });
    this.save(); return i < 0;
  }
  removeBookmark(profileId, url) { const p=this.profile(profileId); if(!p) return; p.bookmarks=p.bookmarks.filter(b=>b.url!==url); this.save(); }
  addHistory(profileId, url, title) {
    const p = this.profile(profileId); if (!p || !/^https?:/i.test(url||'')) return;
    if (p.history[0] && p.history[0].url === url) { p.history[0].title = String(title||url).slice(0,200); }
    else p.history.unshift({ url: String(url).slice(0,4096), title: String(title||url).slice(0,200), at: Date.now() });
    p.history = p.history.slice(0, 1000); this.save();
  }
  clearHistory(profileId) { const p=this.profile(profileId); if(p){p.history=[];this.save();} }
  setTrackerBlocking(profileId, on) { const p=this.profile(profileId); if(p){p.trackerBlocking=!!on;this.save();} }
  setPrivacy(profileId, patch) {
    const p = this.profile(profileId); if (!p) return null;
    const cur = cleanPrivacy(p.privacy);
    const next = { ...cur, ...(patch && typeof patch === 'object' ? patch : {}),
      permissions: { ...cur.permissions,
        ...((patch && patch.permissions) || {}) } };
    p.privacy = cleanPrivacy(next); this.save(); return p.privacy;
  }
  setSettings(patch) {
    this.state.settings = cleanSettings({ ...this.state.settings,
      ...(patch && typeof patch === 'object' ? patch : {}) });
    this.save(); return this.state.settings;
  }
  addExtension(profileId, ext) {
    const p=this.profile(profileId); if(!p) return;
    p.extensions = p.extensions.filter(e => e.id !== ext.id); p.extensions.push(ext); this.save();
  }
  removeExtension(profileId, extId) { const p=this.profile(profileId); if(p){p.extensions=p.extensions.filter(e=>e.id!==extId);this.save();} }
  addDownload(d) { this.state.downloads.unshift(d); this.state.downloads=this.state.downloads.slice(0,200); this.save(); }
  updateDownload(id, patch) { const d=this.state.downloads.find(x=>x.id===id); if(d){Object.assign(d,patch);this.save();} }
  setUpdate(patch) { Object.assign(this.state.update, patch); this.save(); }
  clearDownloads() { this.state.downloads=this.state.downloads.filter(d=>d.state==='progressing'); this.save(); }
}

// Texto digitado -> URL ou busca.
function normalizeUrl(input, searchEngine) {
  const s = String(input || '').trim();
  if (!s) return HOME;
  if (/^https?:/i.test(s)) return s;
  if (s === 'about:blank') return s;
  if (!/\s/.test(s) && /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/\S*)?$/i.test(s))
    return 'http://' + s;
  if (!/\s/.test(s) && /^[^\s]+\.[^\s]{2,}(\/\S*)?$/.test(s)) return 'https://' + s;
  return searchUrl(searchEngine, s);
}

module.exports = { Store, defaultState, sanitize, makeProfile, makeTab, makeGroup, normalizeUrl, cleanSettings, cleanPrivacy, defaultPrivacy, PERMISSION_KEYS,
  isProfileEmpty, duplicateProfileCleanup,
  cleanProfileName, uniqueProfileName, dedupeProfileNames, COLORS, HOME };
