'use strict';
// Lógica pura de perfis/abas (sem Electron) — testável com node puro.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sanitizeIconUrl } = require('./lib');

const COLORS = ['#8b5cf6', '#f97316', '#06b6d4', '#22c55e', '#ec4899', '#eab308', '#3b82f6', '#ef4444'];
const HOME = 'about:blank';

function newId() { return crypto.randomUUID().replace(/-/g, '').slice(0, 16); }

// Cada aba pertence a UM perfil (profileId): várias abas de perfis diferentes
// ficam abertas lado a lado, cada uma na sessão/login do seu perfil.
function makeTab(url, profileId) {
  return { id: newId(), profileId: profileId || null, url: url || HOME, title: 'Nova aba', zoom: 1,
    lastActiveAt: Date.now(), pinned: false, groupId: null, favicon: null, icon: null };
}
function makeGroup(name, color) {
  return { id: newId(), name: String(name || 'Grupo').slice(0, 40),
    color: /^#[0-9a-f]{6}$/i.test(color || '') ? color : COLORS[1], collapsed: false };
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
    bookmarks: [], history: [], extensions: [], trackerBlocking: true, groups: [],
  };
}
function defaultState() {
  const p = makeProfile('Principal', COLORS[0]);
  return { version: 4, profiles: [p], activeProfileId: p.id, tabOrder: [p.tabs[0].id], downloads: [], settings: { verticalTabs: false }, update: { autoUpdate: true, postponedUntil: 0, failedVersion: '', failedAt: 0 } };
}
function sanitize(state) {
  if (!state || !Array.isArray(state.profiles) || !state.profiles.length) return defaultState();
  const seen = new Set();
  state.profiles = state.profiles.filter(p => p && p.id && !seen.has(p.id) && seen.add(p.id));
  for (const p of state.profiles) {
    p.name = String(p.name || 'Perfil').slice(0, 40);
    if (!/^#[0-9a-f]{6}$/i.test(p.color || '')) p.color = COLORS[0];
    if (!Array.isArray(p.tabs)) p.tabs = [];
    p.tabs = p.tabs.filter(t => t && t.id).map(t => ({
      id: String(t.id), profileId: p.id, // dono é o perfil onde a aba está guardada
      url: String(t.url || HOME).slice(0, 4096), title: String(t.title || 'Nova aba').slice(0, 200),
      zoom: Math.min(3, Math.max(0.25, Number(t.zoom) || 1)), lastActiveAt: Number(t.lastActiveAt) || Date.now(), pinned: !!t.pinned,
      groupId: t.groupId ? String(t.groupId).slice(0, 64) : null,
      favicon: sanitizeIconUrl(t.favicon), icon: sanitizeIconUrl(t.icon),
    }));
    const list = (v, max) => Array.isArray(v) ? v.slice(0, max) : [];
    p.bookmarks = list(p.bookmarks, 2000).filter(b => b && b.url).map(b => ({ url: String(b.url).slice(0,4096), title: String(b.title||b.url).slice(0,200), at: Number(b.at)||0 }));
    p.history = list(p.history, 1000).filter(h => h && h.url).map(h => ({ url: String(h.url).slice(0,4096), title: String(h.title||h.url).slice(0,200), at: Number(h.at)||0 }));
    p.extensions = list(p.extensions, 100).filter(e => e && e.id && e.path).map(e => ({ id:String(e.id).slice(0,64), name:String(e.name||e.id).slice(0,120), version:String(e.version||'').slice(0,30), path:String(e.path).slice(0,1024), source:String(e.source||'local').slice(0,30) }));
    p.trackerBlocking = p.trackerBlocking !== false;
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
  if (!state.profiles.some(p => p.id === state.activeProfileId)) state.activeProfileId = state.profiles[0].id;
  // Ordem global da barra: abas de todos os perfis lado a lado.
  if (!state.profiles.some(p => p.tabs.length)) {
    const t = makeTab(HOME, state.profiles[0].id);
    state.profiles[0].tabs.push(t); state.profiles[0].activeTabId = t.id;
  }
  const allIds = state.profiles.flatMap(p => p.tabs.map(t => t.id));
  const idSet = new Set(allIds);
  const order = (Array.isArray(state.tabOrder) ? state.tabOrder : []).filter(id => idSet.has(id));
  for (const id of allIds) if (!order.includes(id)) order.push(id);
  state.tabOrder = [...new Set(order)];
  state.downloads = Array.isArray(state.downloads) ? state.downloads.slice(0, 200).filter(d => d && d.id) : [];
  const u = state.update && typeof state.update === 'object' ? state.update : {};
  state.update = { autoUpdate: u.autoUpdate !== false, postponedUntil: Number(u.postponedUntil)||0,
    failedVersion: String(u.failedVersion||'').slice(0,30), failedAt: Number(u.failedAt)||0 };
  const st = state.settings && typeof state.settings === 'object' ? state.settings : {};
  state.settings = { verticalTabs: !!st.verticalTabs };
  state.version = 4;
  return state;
}

class Store {
  constructor(file) {
    this.file = file;
    this.state = defaultState();
    try { this.state = sanitize(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* primeiro uso */ }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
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
  // Perfis ILIMITADOS: nenhum teto aqui, de propósito.
  addProfile(name, color) {
    const p = makeProfile(name, color || COLORS[this.state.profiles.length % COLORS.length]);
    this.state.profiles.push(p);
    this.state.tabOrder.push(p.tabs[0].id);
    this.state.activeProfileId = p.id;
    this.save();
    return p;
  }
  renameProfile(id, name, color) {
    const p = this.profile(id); if (!p) return null;
    if (name) p.name = String(name).slice(0, 40);
    if (/^#[0-9a-f]{6}$/i.test(color || '')) p.color = color;
    this.save(); return p;
  }
  deleteProfile(id) {
    const i = this.state.profiles.findIndex(p => p.id === id);
    if (i < 0) return null;
    const [removed] = this.state.profiles.splice(i, 1);
    if (!this.state.profiles.length) {
      const np = makeProfile('Principal', COLORS[0]);
      this.state.profiles.push(np); this.state.tabOrder = [np.tabs[0].id];
    }
    if (this.state.activeProfileId === id) {
      const withTab = this.allTabs()[0];
      this.state.activeProfileId = withTab ? withTab.profile.id : this.state.profiles[0].id;
    }
    this._pruneOrder();
    this.save(); return removed;
  }
  setActiveProfile(id) {
    if (!this.profile(id)) return false;
    this.state.activeProfileId = id; this.save(); return true;
  }
  // Nova aba nasce no perfil informado (o ativo, por padrão de quem chama).
  addTab(profileId, url) {
    const p = this.profile(profileId); if (!p) return null;
    const t = makeTab(url, p.id); p.tabs.push(t); p.activeTabId = t.id;
    this.state.tabOrder.push(t.id);
    this.save(); return t;
  }
  closeTab(profileId, tabId) {
    const found = this.findTab(tabId); if (!found) return false;
    const p = found.profile;
    const i = p.tabs.findIndex(t => t.id === tabId);
    const gid = p.tabs[i].groupId;
    p.tabs.splice(i, 1);
    if (gid && !p.tabs.some(t => t.groupId === gid)) p.groups = p.groups.filter(g => g.id !== gid);
    if (p.activeTabId === tabId)
      p.activeTabId = p.tabs.length ? p.tabs[Math.min(i, p.tabs.length - 1)].id : null;
    // Perfil pode ficar sem abas; só recria se não sobrar aba nenhuma no navegador.
    if (!this.state.profiles.some(x => x.tabs.length)) {
      const t = makeTab(HOME, p.id); p.tabs.push(t); p.activeTabId = t.id;
    }
    this._pruneOrder();
    this.save(); return true;
  }
  setActiveTab(profileId, tabId) {
    const found = this.findTab(tabId); if (!found) return false;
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
    if(!this.state.profiles.some(x=>x.tabs.length)) {
      const t=makeTab(HOME,p.id); p.tabs.push(t);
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
function normalizeUrl(input) {
  const s = String(input || '').trim();
  if (!s) return HOME;
  if (/^(https?|about|data):/i.test(s)) return s;
  if (!/\s/.test(s) && /^[^\s]+\.[^\s]{2,}(\/\S*)?$/.test(s)) return 'https://' + s;
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(s);
}

module.exports = { Store, defaultState, sanitize, makeProfile, makeTab, makeGroup, normalizeUrl, COLORS, HOME };
