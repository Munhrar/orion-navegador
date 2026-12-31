'use strict';
const $ = (id) => document.getElementById(id);
let state = null, editingId = null, editingProfileCount = 1, modalDeleteMode = false, extMsg = '';
let profileSubmitBusy = false, profileRequestId = null;
let dragTabId = null;
let bannerDismissed = null, bannerPhase = 'idle', bannerMsg = '', bannerFor = null, bannerSig = '';
// Modo gaveta: esta mesma página roda numa view ao lado da aba (favoritos,
// histórico, downloads, extensões, config) — abrir não mexe na barra superior.
const urlParams = new URLSearchParams(location.search);
const drawerMode = urlParams.get('drawer');
// Modal roda em view própria no topo da página (ver main.js): aqui só o
// formulário, translúcido sobre a página — nunca escondido atrás dela.
const modalMode = urlParams.get('modal');
const settingsMode = modalMode === 'settings';
let drawer = drawerMode || null;
if (drawerMode) document.body.classList.add('drawer-mode');
if (modalMode) document.body.classList.add('modal-mode');
if (settingsMode) document.body.classList.add('settings-mode');

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
// ×/✎ em aba/perfil arrastável: agir já no pointerdown/mousedown. Esperar o
// click falhava no uso real — o arrasto do pai ou uma re-renderização entre
// apertar e soltar engolia o clique. A trava impede pointerdown+mousedown+
// click do mesmo gesto de executar duas vezes.
function bindPressAction(control, action) {
  let fired = false;
  const fire = (e) => {
    if (e && e.button != null && e.button !== 0) return;
    if (e) { e.preventDefault(); e.stopPropagation(); }
    if (fired) return;
    fired = true;
    action();
  };
  control.draggable = false;
  control.addEventListener('pointerdown', fire);
  control.addEventListener('mousedown', fire);
  control.addEventListener('click', fire);
  control.addEventListener('dragstart', (e) => { e.preventDefault(); e.stopPropagation(); });
  control.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') fire(e);
  });
  return control;
}
// Ícones dos produtos Orion: mesmo desenho/gradiente da marca (roxo→ciano,
// detalhe laranja), um glifo por produto — estilo barra lateral do Brave.
const PANEL_SVG = {
  orion: '<svg viewBox="0 0 24 24"><defs><linearGradient id="og" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b5cf6"/><stop offset="1" stop-color="#06b6d4"/></linearGradient></defs><circle cx="12" cy="12" r="3.2" fill="#f97316"/><ellipse cx="12" cy="12" rx="10" ry="4.2" fill="none" stroke="url(#og)" stroke-width="2" transform="rotate(-24 12 12)"/></svg>',
  merlin: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" fill="#f97316"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l2.5 2.5M16.5 16.5L19 19M19 5l-2.5 2.5M7.5 16.5L5 19" stroke="#06b6d4" stroke-width="2" stroke-linecap="round"/></svg>',
  pdf: '<svg viewBox="0 0 24 24"><path d="M6 2h8l5 5v15H6z" fill="none" stroke="#8b5cf6" stroke-width="2" stroke-linejoin="round"/><path d="M14 2v5h5" fill="none" stroke="#06b6d4" stroke-width="2"/><path d="M9 17c2-4 4-4 6 0" fill="none" stroke="#f97316" stroke-width="2" stroke-linecap="round"/></svg>',
  curriculos: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.4" fill="none" stroke="#06b6d4" stroke-width="2"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" fill="none" stroke="#8b5cf6" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="8" r="1.2" fill="#f97316"/></svg>',
};
const fmtBytes = (n) => !n ? '0 B' : n < 1024 ? n + ' B' : n < 1048576 ? (n/1024).toFixed(1) + ' KB' : (n/1048576).toFixed(1) + ' MB';

function syncChromeHeight() {
  if (drawerMode || modalMode) return; // gaveta/modal não reportam altura
  requestAnimationFrame(() => {
    const left = document.body.classList.contains('vertical-tabs') ? 44 + 220 : 44;
    const h = $('chrome').offsetHeight;
    document.documentElement.style.setProperty('--chrome-h', h + 'px');
    window.orion.setChromeHeight(h, left);
  });
}

function render(s) {
  if (!s || (modalMode && modalMode !== 'menu' && !settingsMode)) return;
  state = s;
  if (settingsMode) { renderSettings(s); if (window.orion.modalReady) window.orion.modalReady().catch(() => {}); return; }
  if (modalMode === 'menu') { if (!menuRendered) { menuRendered = true; toggleMenu(urlParams.get('kind') || 'main'); if (window.orion.modalReady) window.orion.modalReady().catch(() => {}); } return; }
  $('profiles').replaceChildren(...s.profiles.map(p => {
    const b = el('div', 'profile' + (p.id === s.activeProfileId ? ' active' : ''));
    b.setAttribute('role', 'button'); b.tabIndex = 0;
    const onlyProfile = s.profiles.length <= 1;
    b.title = p.name + ' — ' + p.tabCount + ' aba(s), login isolado. '
      + 'O × fecha este perfil (preserva login e dados; reabra no menu … > Perfil). '
      + 'Excluir é opção separada no botão direito do perfil.';
    b.setAttribute('aria-label', 'Perfil ' + p.name);
    if (p.id === s.activeProfileId) b.setAttribute('aria-current', 'true');
    const dot = el('span', 'dot'); dot.style.background = p.color;
    const edit = el('button', 'edit', '✎'); edit.type = 'button';
    edit.title = 'Editar perfil ' + p.name;
    edit.setAttribute('aria-label', edit.title);
    bindPressAction(edit, () => window.orion.openProfileModal(p.id, 'edit'));
    const closeProfile = el('button', 'profile-close', '×'); closeProfile.type = 'button';
    closeProfile.title = onlyProfile
      ? 'Fechar perfil ' + p.name + ' e o Orion (preserva login e dados)'
      : 'Fechar perfil ' + p.name + ' (preserva login e dados)';
    closeProfile.setAttribute('aria-label', closeProfile.title);
    bindPressAction(closeProfile, () =>
      window.orion.closeProfile(p.id).then(render).catch(() => window.orion.getState().then(render).catch(() => {})));
    b.append(dot, el('span', '', p.name), edit, closeProfile);
    b.oncontextmenu = (e) => { e.preventDefault(); window.orion.contextProfile(p.id); };
    b.onclick = () => window.orion.setProfile(p.id).then(render);
    b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault(); window.orion.setProfile(p.id).then(render); } };
    return b;
  }));
  document.body.classList.toggle('vertical-tabs', !!s.verticalTabs);
  if (!dragTabId) { renderTabs(s);
    const act = document.querySelector('.tab.active');
    if (act) act.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  const active = s.tabs.find(t => t.id === s.activeTabId);
  if (document.activeElement !== $('address'))
    $('address').value = active && active.url !== 'about:blank' ? active.url : '';
  $('back').disabled = !s.canBack;
  $('forward').disabled = !s.canForward;
  $('reload').textContent = s.loading ? '…' : '↻';
  $('find-count').textContent = s.findResult ? s.findResult.active + '/' + s.findResult.total : '';
  // Barra lateral de painéis Orion: só o ícone do produto, sem texto
  // (o nome fica no title/aria-label, para leitor de tela e dica ao passar).
  $('sidebar').replaceChildren(...s.panels.map(p => {
    const b = el('button', 'panel-btn' + (s.openPanelId === p.id ? ' active' : '') + (p.kind === 'reserved' ? ' reserved' : ''));
    const icon = el('span', 'panel-icon'); icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = PANEL_SVG[p.id] || PANEL_SVG.orion; // identidade Orion, sem emoji/texto
    b.append(icon);
    b.title = p.name + (p.kind === 'reserved' ? ' — ainda em produção' : ' — abrir painel');
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-pressed', s.openPanelId === p.id ? 'true' : 'false');
    b.onclick = () => window.orion.togglePanel(p.id).then(render);
    return b;
  }));
  for (const b of document.querySelectorAll('#toolbar button')) {
    b.classList.toggle('active', s.openDrawerId === b.dataset.drawer || (b.dataset.drawer === 'settings' && s.openSettings));
    b.setAttribute('aria-pressed', s.openDrawerId === b.dataset.drawer ? 'true' : 'false');
  }
  renderStoreBanner(s);
  renderDupBanner(s);
  renderDrawer();
  syncChromeHeight();
}


// Rede de segurança: nome duplicado já é renomeado na abertura (main);
// se ainda assim surgir duplicado VAZIO (sem login/dados), ele pode ser
// limpo com um clique; perfil com dados nunca é apagado por aqui.
// A faixa fica no cabeçalho e syncChromeHeight() empurra a view da página
// para baixo dela — nunca escondida atrás da página.
let dupDismissed = false, dupBusy = false, dupSig = '';
function renderDupBanner(s) {
  const box = $('dup-banner');
  if (!box || drawerMode || modalMode) return;
  const groups = s.duplicateCleanup || [];
  const total = groups.reduce((n, g) => n + g.removeIds.length, 0);
  const sig = [total, dupDismissed, dupBusy,
    groups.map(g => g.name + ':' + g.removeIds.join(',')).join('|')].join('|');
  if (sig === dupSig && box.hidden === (!total || dupDismissed)) return;
  dupSig = sig;
  if (!total || dupDismissed) { box.hidden = true; syncChromeHeight(); return; }
  const names = groups.map(g => '“' + g.name + '”').join(', ');
  const text = el('span', 'banner-text',
    'Há ' + total + ' perfil(is) duplicado(s) vazio(s) (' + names
    + '), sem login nem dados. Limpar só os vazios? Os perfis com dados ficam.');
  const yes = el('button', 'banner-install', dupBusy ? 'Limpando…' : 'Limpar duplicados vazios');
  yes.disabled = dupBusy;
  yes.onclick = async () => { dupBusy = true; renderDupBanner(state);
    try { render(await window.orion.cleanupDuplicates()); }
    finally { dupBusy = false; if (state) renderDupBanner(state); } };
  const no = el('button', '', 'Agora não');
  no.onclick = () => { dupDismissed = true; dupSig = ''; box.hidden = true; syncChromeHeight(); };
  box.replaceChildren(el('span', 'banner-icon', '👥'), text, yes, no);
  box.hidden = false;
  syncChromeHeight(); // cabeçalho cresce e a página desce: faixa visível
}

// Faixa "Instalar no Orion": na página de uma extensão da loja, um clique
// (com confirmação simples na própria faixa) instala neste perfil — sem
// precisar abrir a gaveta. Dispensável com ×; volta na próxima extensão.
function renderStoreBanner(s) {
  const box = $('store-banner');
  if (drawerMode || !box) return;
  const ext = s.storeExtension;
  if (!ext || (bannerFor && bannerFor !== ext.id)) { bannerPhase = 'idle'; bannerMsg = ''; }
  bannerFor = ext ? ext.id : null;
  const profile = s.profiles.find(x => x.id === s.activeProfileId);
  const sig = [ext && ext.id, ext && ext.installed, bannerDismissed, bannerPhase, bannerMsg,
    profile && profile.name].join('|');
  if (sig === bannerSig) return; // não reconstruir a cada pushState (foco/clique)
  bannerSig = sig;
  if (!ext || (bannerDismissed === ext.id && bannerPhase !== 'installing')) { box.hidden = true; return; }
  const nome = ext.slug ? ext.slug.replace(/-/g, ' ') : 'esta extensão';
  const prof = profile ? profile.name : '';
  const kids = [el('span', 'banner-icon', '🧩')];
  const dismiss = () => { bannerDismissed = ext.id; bannerPhase = 'idle'; bannerSig = ''; renderStoreBanner(state); syncChromeHeight(); };
  if (ext.installed) {
    kids.push(el('span', 'banner-text', '✓ “' + nome + '” já está instalada no perfil ' + prof + '.'));
  } else if (bannerPhase === 'confirm') {
    kids.push(el('span', 'banner-text', 'Instalar “' + nome + '” no perfil ' + prof + '?'));
    const yes = el('button', 'banner-install', 'Instalar');
    yes.onclick = async () => {
      bannerPhase = 'installing'; bannerMsg = ''; bannerSig = ''; renderStoreBanner(state);
      try { render(await window.orion.installCurrentExtension()); bannerPhase = 'idle'; }
      catch (e) { bannerPhase = 'error';
        bannerMsg = 'Não deu: ' + String(e.message || e).replace(/^Error invoking remote method '[^']+': Error: /, ''); }
      bannerSig = ''; renderStoreBanner(state); syncChromeHeight();
    };
    const no = el('button', '', 'Cancelar');
    no.onclick = () => { bannerPhase = 'idle'; bannerSig = ''; renderStoreBanner(state); };
    kids.push(yes, no);
  } else if (bannerPhase === 'installing') {
    kids.push(el('span', 'banner-text', 'Baixando e instalando “' + nome + '” no perfil ' + prof + '…'));
  } else {
    kids.push(el('span', 'banner-text', bannerPhase === 'error' && bannerMsg ? bannerMsg
      : 'Você está na página de “' + nome + '”.'));
    const go = el('button', 'banner-install', 'Instalar no Orion');
    go.title = 'Instala esta extensão no perfil ' + prof + ', sem sair da página';
    go.onclick = () => { bannerPhase = 'confirm'; bannerSig = ''; renderStoreBanner(state); };
    kids.push(go);
  }
  const x = el('button', 'banner-close', '×'); x.title = 'Esconder'; x.setAttribute('aria-label', 'Esconder faixa');
  x.onclick = dismiss;
  kids.push(x);
  box.replaceChildren(...kids);
  box.hidden = false;
}

// Abas agrupáveis: cabeçalho do grupo (nome/cor/contagem) + abas juntas;
// recolher esconde as abas do grupo (a ativa nunca some). Arrastar aba
// para um grupo ou sobre outra aba; menu do botão direito também agrupa.
function tabButton(s, t, group) {
  const b = el('div', 'tab' + (t.id === s.activeTabId ? ' active' : '') + (t.dormant ? ' dormant' : '')
    + (group ? ' in-group' : ''));
  if (group) b.style.setProperty('--gcolor', group.color);
  b.setAttribute('role', 'tab'); b.tabIndex = 0;
  b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); window.orion.setTab(t.id).then(render); } }; b.setAttribute('aria-selected', t.id === s.activeTabId ? 'true' : 'false');
  b.draggable = true;
  b.title = (t.dormant ? 'Dormente (economia de memória) — ' : '') + (t.url || '')
    + ' · Perfil: ' + (t.profileName || '') + (group ? ' · Grupo: ' + group.name : '');
  b.style.setProperty('--pcolor', t.profileColor || '#8b5cf6');
  // Botão de verdade (não span dentro de button arrastável: o clique no ×
  // era engolido pelo arrasto/botão pai e a aba não fechava).
  const close = el('button', 'close', '×'); close.type = 'button';
  close.title = s.tabs.length <= 1 ? 'Fechar aba e o Orion' : 'Fechar aba';
  close.setAttribute('aria-label', close.title + ': ' + (t.title || t.url || ''));
  bindPressAction(close, () =>
    window.orion.closeTab(t.id).then(render).catch(() => window.orion.getState().then(render).catch(() => {})));
  // Ícone da aba: avatar da assistente (Muse) ou favicon do site.
  const iconUrl = t.icon || t.favicon;
  if (iconUrl) {
    const img = el('img', 'tab-icon');
    img.src = iconUrl; img.alt = ''; img.referrerPolicy = 'no-referrer';
    img.onerror = () => { // avatar inacessível: cai para o favicon
      if (t.icon && t.favicon && img.src !== t.favicon) img.src = t.favicon;
      else img.remove();
    };
    b.append(img);
  }
  const pdot = el('span', 'pdot'); pdot.style.background = t.profileColor || '#8b5cf6';
  pdot.title = 'Perfil: ' + (t.profileName || '');
  b.append(pdot,
    el('span', 'tab-title', (t.pinned ? '📌 ' : '') + (t.title || t.url)),
    el('span', 'tab-profile', t.profileName || ''), close);
  b.oncontextmenu = (e) => { e.preventDefault(); window.orion.contextTab(t.id); };
  b.onclick = () => window.orion.setTab(t.id).then(render);
  b.ondragstart = (e) => { dragTabId = t.id; e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', t.id); } catch {} };
  b.ondragend = () => { dragTabId = null; };
  b.ondragover = (e) => { if (dragTabId && dragTabId !== t.id) { e.preventDefault(); b.classList.add('drag-over'); } };
  b.ondragleave = () => b.classList.remove('drag-over');
  b.ondrop = (e) => { e.preventDefault(); b.classList.remove('drag-over');
    if (!dragTabId || dragTabId === t.id) return;
    const dragged = s.tabs.find(x => x.id === dragTabId);
    // soltar sobre aba de um grupo entra no grupo; senão, só reordena
    const job = t.groupId && dragged && dragged.groupId !== t.groupId && dragged.profileId === t.profileId
      ? window.orion.assignTabGroup(dragTabId, t.groupId)
      : window.orion.reorderTab(dragTabId, t.id);
    dragTabId = null; job.then(render); };
  return b;
}
function renderTabs(s) {
  const groups = new Map((s.groups || []).map(g => [g.id, g]));
  const out = [], emitted = new Set();
  for (const t of s.tabs) {
    const g = t.groupId ? groups.get(t.groupId) : null;
    if (g && !emitted.has(g.id)) {
      emitted.add(g.id);
      const members = s.tabs.filter(x => x.groupId === g.id);
      const head = el('button', 'group-head');
      head.title = 'Grupo ' + g.name + ' — clique para ' + (g.collapsed ? 'expandir' : 'recolher')
        + '; botão direito para opções; arraste abas para cá';
      head.style.borderColor = g.color;
      const dot = el('span', 'gdot'); dot.style.background = g.color;
      const gProfile = s.profiles.find(x => x.id === g.profileId);
      head.append(dot, el('span', '', (g.collapsed ? '▸ ' : '▾ ') + g.name
        + (gProfile ? ' · ' + gProfile.name : '')),
        el('span', 'gcount', String(members.length)));
      head.onclick = () => window.orion.toggleGroup(g.id).then(render);
      head.oncontextmenu = (e) => { e.preventDefault(); window.orion.contextGroup(g.id); };
      head.ondragover = (e) => { if (dragTabId) { e.preventDefault(); head.classList.add('drag-over'); } };
      head.ondragleave = () => head.classList.remove('drag-over');
      head.ondrop = (e) => { e.preventDefault(); head.classList.remove('drag-over');
        if (dragTabId) { const id = dragTabId; dragTabId = null;
          const dragged = s.tabs.find(x => x.id === id);
          // grupo é do perfil: aba de outro perfil só reordena, não entra no grupo
          if (dragged && dragged.profileId === g.profileId)
            window.orion.assignTabGroup(id, g.id).then(render); } };
      out.push(head);
    }
    if (g && g.collapsed && t.id !== s.activeTabId) continue;
    out.push(tabButton(s, t, g));
  }
  $('tabs').replaceChildren(...out);
}
let groupEdit = null; // { groupId } renomear | { tabId } novo com a aba | {} novo
function openGroupModal(info) {
  // Do menu … (view própria que fecha ao clicar) delega ao processo
  // principal abrir a view do grupo; só a view 'group' mostra o formulário.
  if (modalMode !== 'group') { window.orion.openGroupModal(info || {}); return; }
  groupEdit = info || {};
  $('group-title').textContent = groupEdit.groupId ? 'Editar grupo' : 'Novo grupo de abas';
  $('group-name').value = groupEdit.name || '';
  $('group-color').value = groupEdit.color || '#f97316';
  $('group-modal').hidden = false;
  if (modalMode && window.orion.modalReady) window.orion.modalReady().catch(() => {});
  $('group-name').focus();
}
const closeGroupModal = () => {
  $('group-modal').hidden = true; groupEdit = null;
  if (modalMode) window.orion.closeModal(modalMode);
};

function listItem(title, sub, actions) {
  const row = el('div', 'row');
  const main = el('div', 'row-main');
  main.append(el('b', '', title), el('small', '', sub));
  row.append(main, ...actions);
  return row;
}
const actBtn = (label, fn, title) => { const b = el('button', 'mini', label); if (title) b.title = title; b.onclick = fn; return b; };

function renderDrawer() {
  const box = $('drawer');
  if (!drawer || !state) { box.hidden = true; return; }
  const oldInput = box.querySelector('.ext-input');
  const savedInput = oldInput ? { value: oldInput.value,
    focused: document.activeElement === oldInput,
    start: oldInput.selectionStart, end: oldInput.selectionEnd } : null;
  box.hidden = false;
  const s = state;
  const head = el('div', 'drawer-head');
  const titles = { bookmarks: '★ Favoritos deste perfil', history: '🕘 Histórico deste perfil',
    downloads: '⬇ Downloads', extensions: '🧩 Extensões deste perfil', settings: '⚙ Perfil e atualização' };
  head.append(el('b', '', titles[drawer]));
  head.append(actBtn('×', () => window.orion.closeDrawer().then(render), 'Fechar'));
  const body = el('div', 'drawer-body');
  if (drawer === 'bookmarks') {
    if (!s.bookmarks.length) body.append(el('p', 'empty', 'Nenhum favorito. Favorite no menu … > Página ou com Ctrl+D.'));
    for (const b of s.bookmarks) body.append(listItem(b.title, b.url, [
      actBtn('Abrir', () => window.orion.openBookmark(b.url).then(render)),
      actBtn('Remover', () => window.orion.removeBookmark(b.url).then(render)),
    ]));
  } else if (drawer === 'history') {
    body.append(actBtn('Limpar histórico', () => window.orion.clearHistory().then(render)));
    if (!s.history.length) body.append(el('p', 'empty', 'Histórico vazio neste perfil.'));
    for (const h of s.history) body.append(listItem(h.title, h.url, [
      actBtn('Abrir', () => window.orion.openBookmark(h.url).then(render)),
    ]));
  } else if (drawer === 'downloads') {
    body.append(actBtn('Limpar concluídos', () => window.orion.clearDownloads().then(render)));
    if (!s.downloads.length) body.append(el('p', 'empty', 'Nenhum download ainda.'));
    for (const d of s.downloads) {
      const pct = d.total ? Math.round(d.received / d.total * 100) : 0;
      const sub = d.state === 'progressing' ? `${fmtBytes(d.received)} de ${fmtBytes(d.total)} (${pct}%)`
        : d.state === 'completed' ? 'Concluído · ' + fmtBytes(d.total)
        : d.state === 'cancelled' ? 'Cancelado' : 'Interrompido';
      const actions = [];
      if (d.state === 'progressing') actions.push(actBtn('Cancelar', () => window.orion.cancelDownload(d.id).then(render)));
      if (d.state === 'completed') {
        actions.push(actBtn('Abrir', () => window.orion.openDownload(d.id)));
        actions.push(actBtn('Pasta', () => window.orion.downloadFolder(d.id)));
      }
      const row = listItem(d.name, sub, actions);
      if (d.state === 'progressing') {
        const bar = el('div', 'bar'); const fill = el('div', 'fill'); fill.style.width = pct + '%';
        bar.append(fill); row.append(bar);
      }
      body.append(row);
    }
  } else if (drawer === 'extensions') {
    const errText = e => 'Não deu: ' + String(e.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '');
    body.append(el('p', 'note', 'Tudo de extensões fica aqui: abra a loja, instale a extensão da página aberta, cole URL/ID ou use um arquivo .crx/.zip. ' +
      'Na página de uma extensão também aparece a faixa “Instalar no Orion” no topo. ' +
      'Aviso honesto: o motor suporta parte das extensões do Chrome — algumas (principalmente as que dependem de APIs exclusivas do Chrome) podem não funcionar.'));
    const storeRow = el('div', 'row');
    storeRow.append(actBtn('🛒 Abrir a Chrome Web Store', () => window.orion.openExtensionStore().then(render),
      'Abre a loja numa aba deste perfil'));
    body.append(storeRow);
    if (s.storeExtension) {
      const nome = s.storeExtension.slug ? s.storeExtension.slug.replace(/-/g, ' ') : 'esta extensão';
      body.append(el('p', 'note', 'Você está na página de “' + nome + '” na loja.'));
      const curRow = el('div', 'row');
      if (s.storeExtension.installed) curRow.append(el('span', 'note', '✓ Já instalada neste perfil.'));
      else curRow.append(actBtn('Instalar esta extensão', async () => {
        extMsg = 'Baixando e instalando…'; render(state);
        try { render(await window.orion.installCurrentExtension()); extMsg = 'Extensão instalada neste perfil.'; }
        catch (e) { extMsg = errText(e); }
        render(state);
      }, 'Instala a extensão da página aberta, neste perfil'));
      body.append(curRow);
    }
    const row = el('div', 'row');
    const input = el('input', 'ext-input'); input.placeholder = 'URL ou ID da extensão na Chrome Web Store';
    const install = actBtn('Instalar', async () => {
      if (!input.value.trim()) { extMsg = 'Cole primeiro o endereço da página da extensão na loja — ou abra a loja pelo botão acima.'; render(state); return; }
      extMsg = 'Baixando e instalando…'; render(state);
      try { render(await window.orion.installExtensionStore(input.value)); extMsg = 'Extensão instalada neste perfil.'; }
      catch (e) { extMsg = errText(e); }
      render(state);
    });
    row.append(input, install,
      actBtn('Arquivo .crx/.zip', async () => {
        try { render(await window.orion.installExtensionFile()); extMsg = 'Extensão instalada neste perfil.'; }
        catch (e) { extMsg = errText(e); }
        render(state);
      }));
    body.append(row);
    if (extMsg) body.append(el('p', 'note', extMsg));
    if (!s.extensions.length) body.append(el('p', 'empty', 'Nenhuma extensão neste perfil.'));
    for (const x of s.extensions) body.append(listItem(x.name, (x.version ? 'v' + x.version + ' · ' : '') + x.source + ' · ' + x.id, [
      actBtn('Remover', () => window.orion.removeExtension(x.id).then(render)),
    ]));
  } else if (drawer === 'settings') {
    const p = s.profiles.find(x => x.id === s.activeProfileId);
    body.append(el('p', 'note', 'Perfil ativo: ' + (p ? p.name : '') + ' · Orion Navegador v' + s.version));
    const label = el('label', 'check');
    const chk = el('input'); chk.type = 'checkbox'; chk.checked = s.trackerBlocking;
    chk.onchange = () => window.orion.setTrackerBlocking(chk.checked).then(render);
    label.append(chk, el('span', '', 'Bloquear rastreadores conhecidos neste perfil (lista embutida)'));
    body.append(label);
    const vlabel = el('label', 'check');
    const vchk = el('input'); vchk.type = 'checkbox'; vchk.checked = !!s.verticalTabs;
    vchk.onchange = () => window.orion.setVerticalTabs(vchk.checked).then(render);
    vlabel.append(vchk, el('span', '', 'Abas verticais (trilho lateral com os grupos)'));
    body.append(vlabel);
    body.append(el('p', 'note', 'Grupos de abas: menu … > Perfil > Novo grupo de abas, botão direito numa aba ou arrastar a aba para um grupo. ' +
      'Cada perfil tem os próprios grupos.'));
    const upd = s.update;
    let updText = 'Atualização: ainda não verificada.';
    if (upd) {
      if (upd.state === 'downloading') updText = 'Baixando a versão ' + upd.latest + ' em segundo plano… ' + (upd.percent || 0) + '%';
      else if (upd.state === 'ready') updText = 'Versão ' + upd.latest + ' pronta para instalar (perfis e logins preservados).';
      else if (upd.state === 'installing') updText = 'Instalando a versão ' + upd.latest + '… o Orion vai fechar e reabrir.';
      else if (upd.state === 'error') updText = 'Falha na atualização: ' + (upd.reason || '');
      else if (upd.available) updText = 'Nova versão disponível: ' + upd.latest;
      else updText = 'Você está na versão mais recente' + (upd.reason ? ' (' + upd.reason + ')' : '') + '.';
    }
    body.append(el('p', 'note', updText));
    const actions = el('div', 'row');
    actions.append(actBtn('Verificar atualizações', () => window.orion.checkUpdate().then(render)));
    if (upd && (upd.state === 'ready' || upd.available))
      actions.append(actBtn('Atualizar agora', () => window.orion.installUpdate().then(render)));
    if (upd && upd.state === 'ready')
      actions.append(actBtn('Adiar 1 hora', () => window.orion.postponeUpdate().then(render)));
    body.append(actions);
    body.append(el('p', 'note', 'Sobre: Orion Navegador — perfis ilimitados e isolados, painéis Orion integrados. ' +
      'Atualização silenciosa preserva perfis, logins e dados.'));
  }
  box.replaceChildren(head, body);
  if (savedInput) {
    const input = box.querySelector('.ext-input');
    if (input) { input.value = savedInput.value;
      if (savedInput.focused) { input.focus();
        try { input.setSelectionRange(savedInput.start, savedInput.end); } catch {} } }
  }
}


// --- Configurações (tela cheia, menu lateral estilo referência, design Orion) ---
// Só seções que funcionam de verdade: sem Senhas/Idiomas (ainda não existem).
let settingsSection = urlParams.get('section') || 'inicio';
let settingsDeleteId = null, settingsMsg = '';
const SETTINGS_SECTIONS = [
  ['perfis', '👤 Perfis'], ['privacidade', '🛡 Privacidade, pesquisa e serviços'],
  ['aparencia', '🎨 Aparência'], ['padrao', '🌐 Navegador padrão'],
  ['inicio', '🏠 Início, página inicial e nova guia'], ['downloads', '⬇ Downloads'],
  ['acessibilidade', '♿ Acessibilidade'], ['sistema', '⚙ Sistema e desempenho'],
  ['extensoes', '🧩 Extensões'], ['sobre', 'ℹ Sobre o Orion Navegador'],
];
function renderSettings(s) {
  const page = $('settings-page'); if (!page) return;
  const oldUrls = page.querySelector('#startup-urls');
  const savedUrls = oldUrls ? { value: oldUrls.value, focused: document.activeElement === oldUrls } : null;
  page.hidden = false;
  const nav = el('nav', 'settings-nav');
  nav.append(el('h1', '', 'Configurações'));
  const search = el('input', 'settings-search'); search.placeholder = 'Pesquisar configurações';
  search.setAttribute('aria-label', 'Pesquisar configurações');
  search.oninput = () => { const q = search.value.toLocaleLowerCase('pt-BR');
    for (const b of nav.querySelectorAll('.settings-nav-item'))
      b.hidden = !!q && !b.textContent.toLocaleLowerCase('pt-BR').includes(q); };
  nav.append(search);
  for (const [id, label] of SETTINGS_SECTIONS) {
    const b = el('button', 'settings-nav-item' + (settingsSection === id ? ' active' : ''), label);
    b.onclick = () => { settingsSection = id; settingsMsg = ''; renderSettings(state); };
    nav.append(b);
  }
  const close = el('button', 'settings-close', '× Fechar');
  close.onclick = () => window.orion.closeModal('settings');
  nav.append(close);
  const body = el('section', 'settings-body');
  const card = (title) => { const c = el('div', 'settings-card');
    if (title) c.append(el('h3', '', title)); body.append(c); return c; };
  const note = (c, t) => c.append(el('p', 'note', t));
  const profile = (s.allProfiles || []).find(x => x.id === s.activeProfileId);
  body.append(el('h2', '', (SETTINGS_SECTIONS.find(x => x[0] === settingsSection) || [])[1] || 'Configurações'));
  if (settingsMsg) body.append(el('p', 'settings-msg', settingsMsg));

  if (settingsSection === 'perfis') {
    const c = card('Perfis');
    note(c, 'Fechar tira o perfil da barra e preserva login e dados. Excluir apaga tudo dele e pede confirmação.');
    for (const p of s.allProfiles || []) {
      const row = el('div', 'row settings-profile');
      const dot = el('span', 'dot'); dot.style.background = p.color;
      const main = el('div', 'row-main');
      main.append(el('b', '', p.name + (p.id === s.activeProfileId ? ' (ativo)' : '')),
        el('small', '', (p.open ? 'Aberto' : 'Fechado') + ' · ' + p.tabCount + ' aba(s) · login isolado'));
      row.append(dot, main);
      if (p.open) row.append(actBtn('Fechar', () => window.orion.closeProfile(p.id).then(render)));
      else row.append(actBtn('Abrir', () => window.orion.reopenProfile(p.id)
        .then(st => { window.orion.closeModal('settings'); render(st); })));
      row.append(actBtn('Editar', () => window.orion.openProfileModal(p.id, 'edit')));
      if (settingsDeleteId === p.id) {
        row.append(actBtn('Confirmar exclusão', () => { settingsDeleteId = null;
          window.orion.deleteProfile(p.id).then(render); }));
        row.append(actBtn('Cancelar', () => { settingsDeleteId = null; renderSettings(state); }));
      } else row.append(actBtn('Excluir', () => { settingsDeleteId = p.id; renderSettings(state); }));
      c.append(row);
    }
    c.append(actBtn('+ Adicionar perfil', () => window.orion.openProfileModal(null, 'edit')));
  } else if (settingsSection === 'inicio') {
    const c = card('Ao inicializar');
    const urlsValue = savedUrls ? savedUrls.value : (s.settings.startupUrls || []).join('\n');
    const radio = (value, label) => {
      const l = el('label', 'check settings-radio');
      const r = el('input'); r.type = 'radio'; r.name = 'startup'; r.value = value;
      r.checked = s.settings.startup === value;
      r.onchange = () => window.orion.setStartup(value,
        (page.querySelector('#startup-urls') || {}).value || urlsValue).then(render);
      l.append(r, el('span', '', label)); c.append(l);
    };
    radio('newtab', 'Abrir a página de nova guia');
    radio('session', 'Abas abertas da sessão anterior');
    radio('custom', 'Abrir sites personalizados');
    note(c, 'Vale na próxima abertura. Abas fixadas e perfis fechados são preservados; login e dados nunca são apagados.');
    const ta = el('textarea', 'startup-urls'); ta.id = 'startup-urls'; ta.rows = 4;
    ta.placeholder = 'Um site por linha, ex.:\nhttps://muse.ai\nhttps://www.google.com';
    ta.value = urlsValue;
    c.append(ta);
    c.append(actBtn('Salvar sites personalizados', () => {
      window.orion.setStartup('custom', ta.value).then(st => {
        settingsMsg = 'Sites salvos. Eles abrem na próxima inicialização.'; render(st); }); }));
    if (savedUrls && savedUrls.focused) ta.focus();
    const c2 = card('Página de nova guia');
    note(c2, 'Nova guia do Orion com favoritos e recentes do perfil ' + (profile ? profile.name : '') + '.');
    c2.append(actBtn('Abrir nova guia agora', () => { window.orion.addTab().then(render);
      window.orion.closeModal('settings').catch(() => {}); })); // ação antes de fechar (idem menu …)
  } else if (settingsSection === 'privacidade') {
    const c = card('Privacidade');
    const l = el('label', 'check'); const chk = el('input'); chk.type = 'checkbox';
    chk.checked = s.trackerBlocking;
    chk.onchange = () => window.orion.setTrackerBlocking(chk.checked).then(render);
    l.append(chk, el('span', '', 'Bloquear rastreadores conhecidos neste perfil'));
    c.append(l);
    note(c, 'Cada perfil tem cookies, histórico, favoritos e extensões isolados dos outros.');
    c.append(actBtn('Limpar histórico deste perfil', () => window.orion.clearHistory()
      .then(st => { settingsMsg = 'Histórico limpo.'; render(st); })));
  } else if (settingsSection === 'aparencia') {
    const c = card('Aparência');
    const l = el('label', 'check'); const chk = el('input'); chk.type = 'checkbox';
    chk.checked = !!s.verticalTabs;
    chk.onchange = () => window.orion.setVerticalTabs(chk.checked).then(render);
    l.append(chk, el('span', '', 'Abas verticais (trilho lateral com os grupos)'));
    c.append(l);
    note(c, 'Cor de cada perfil: Configurações > Perfis > Editar. Tema Orion escuro roxo/laranja/ciano.');
  } else if (settingsSection === 'padrao') {
    const c = card('Navegador padrão');
    note(c, s.defaultBrowser ? 'O Orion já é o navegador padrão para links https.'
      : 'O Orion ainda não é o navegador padrão. O sistema pede a confirmação final.');
    c.append(actBtn('Tornar o Orion o padrão', () => window.orion.defaultBrowser()
      .then(st => { settingsMsg = 'Se o sistema abriu as configurações, escolha o Orion Navegador lá.'; render(st); })));
  } else if (settingsSection === 'downloads') {
    const c = card('Downloads');
    c.append(actBtn('Limpar concluídos', () => window.orion.clearDownloads().then(render)));
    if (!s.downloads.length) note(c, 'Nenhum download ainda.');
    for (const d of s.downloads) c.append(listItem(d.name, d.state, [
      ...(d.state === 'completed' ? [actBtn('Abrir', () => window.orion.openDownload(d.id)),
        actBtn('Pasta', () => window.orion.downloadFolder(d.id))] : []),
      ...(d.state === 'progressing' ? [actBtn('Cancelar', () => window.orion.cancelDownload(d.id).then(render))] : []),
    ]));
  } else if (settingsSection === 'acessibilidade') {
    const c = card('Acessibilidade');
    note(c, 'Zoom da aba atual: ' + Math.round((s.zoom || 1) * 100) + '%');
    const row = el('div', 'row');
    row.append(actBtn('Diminuir zoom', () => window.orion.zoom(-0.1).then(render)),
      actBtn('100%', () => window.orion.zoom(0, true).then(render)),
      actBtn('Aumentar zoom', () => window.orion.zoom(0.1).then(render)));
    c.append(row);
    note(c, 'Foco visível no teclado, alvos grandes e atalhos em Ajuda > Atalhos de teclado.');
  } else if (settingsSection === 'sistema') {
    const c = card('Sistema e desempenho');
    note(c, 'Orion Navegador v' + s.version + ' · abas inativas dormem para economizar memória; a ativa e as fixadas não dormem.');
    const upd = s.update;
    note(c, upd && upd.state === 'ready' ? 'Versão ' + upd.latest + ' pronta para instalar.'
      : upd && upd.available ? 'Nova versão disponível: ' + upd.latest
      : 'Atualização silenciosa preserva perfis, logins e dados.');
    const row = el('div', 'row');
    row.append(actBtn('Verificar atualizações', () => window.orion.checkUpdate().then(render)));
    if (upd && (upd.state === 'ready' || upd.available))
      row.append(actBtn('Atualizar agora', () => window.orion.installUpdate().then(render)));
    c.append(row);
  } else if (settingsSection === 'extensoes') {
    const c = card('Extensões deste perfil');
    note(c, s.extensions.length ? s.extensions.map(x => x.name).join(', ') : 'Nenhuma extensão neste perfil.');
    c.append(actBtn('Gerenciar extensões', () => window.orion.openDrawer('extensions').then(render)));
  } else { // sobre
    const c = card('Sobre');
    note(c, 'Orion Navegador v' + s.version + ' — perfis ilimitados e isolados, uma conta em cada aba, painéis Orion integrados.');
    const row = el('div', 'row');
    row.append(actBtn('Verificar atualizações', () => window.orion.checkUpdate().then(render)),
      actBtn('Atalhos de teclado', () => window.orion.shortcuts()),
      actBtn('Relatar um problema…', () => window.orion.reportProblem()));
    c.append(row);
  }
  page.replaceChildren(nav, body);
}

let profileNameCheckSeq = 0;
async function updateProfileNameNote() {
  const note = $('modal-name-note');
  const seq = ++profileNameCheckSeq;
  const id = editingId;
  const desired = $('modal-name').value.trim() || 'Perfil';
  try {
    const r = await window.orion.checkProfileName(desired, id);
    if (seq !== profileNameCheckSeq || id !== editingId) return;
    note.hidden = !r.duplicate;
    note.textContent = r.duplicate
      ? 'Já existe um perfil chamado “' + r.name + '”. Ao salvar, este será “' + r.suggested + '”.'
      : '';
  } catch { if (seq === profileNameCheckSeq) note.hidden = true; }
}
function profileDeleteWarning(profile) {
  return 'Excluir o perfil “' + profile.name + '” apaga login, cookies, histórico, '
    + 'favoritos, extensões, abas e dados deste perfil. Os outros perfis não são '
    + 'apagados. Não tem volta.';
}
function openModal(profile, action) {
  if (!modalMode) { window.orion.openProfileModal(profile ? profile.id : null, action); return; }
  editingId = profile ? profile.id : null;
  profileSubmitBusy = false;
  profileRequestId = 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  editingProfileCount = profile && profile.profileCount ? profile.profileCount : 1;
  modalDeleteMode = !!(profile && action === 'delete');
  const onlyProfile = editingProfileCount <= 1;
  $('modal-name').value = profile ? profile.name : '';
  $('modal-color').value = profile ? profile.color : '#f97316';
  $('modal-name-field').hidden = modalDeleteMode;
  $('modal-color-field').hidden = modalDeleteMode;
  $('modal-save').hidden = modalDeleteMode;
  $('modal-name-note').hidden = true;
  $('modal-delete').disabled = false;
  $('modal-cancel').textContent = 'Cancelar';
  if (modalDeleteMode && onlyProfile) {
    $('modal-title').textContent = 'Não dá para excluir este perfil';
    $('modal-warn').textContent = 'Este é o único perfil. É preciso manter um perfil no Orion; '
      + 'crie outro antes de excluir este.';
    $('modal-warn').hidden = false;
    $('modal-delete').hidden = true;
    $('modal-cancel').textContent = 'Fechar';
  } else if (modalDeleteMode) {
    $('modal-title').textContent = 'Excluir perfil “' + profile.name + '”?';
    $('modal-warn').textContent = profileDeleteWarning(profile);
    $('modal-warn').hidden = false;
    $('modal-delete').hidden = false;
    $('modal-delete').textContent = 'Excluir perfil';
  } else {
    $('modal-title').textContent = profile ? 'Editar perfil' : 'Novo perfil';
    $('modal-delete').hidden = !profile;
    $('modal-delete').textContent = 'Excluir perfil';
    $('modal-delete').disabled = !!(profile && onlyProfile);
    $('modal-warn').textContent = profile && onlyProfile
      ? 'Este é o único perfil. É preciso manter um perfil no Orion; crie outro antes de excluir este.'
      : profile ? profileDeleteWarning(profile) : '';
    $('modal-warn').hidden = !(profile && onlyProfile);
  }
  $('modal').hidden = false;
  if (modalMode && window.orion.modalReady) window.orion.modalReady().catch(() => {});
  if (modalDeleteMode) $('modal-cancel').focus();
  else { $('modal-name').focus(); updateProfileNameNote(); }
}
const closeModal = () => {
  profileNameCheckSeq++;
  $('modal').hidden = true; editingId = null; modalDeleteMode = false;
  if (modalMode) window.orion.closeModal(modalMode); // remove a view e restaura a tela
};

$('modal-name').addEventListener('input', updateProfileNameNote);
$('modal-cancel').onclick = closeModal;
$('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
$('modal-form').onsubmit = (e) => {
  e.preventDefault();
  if (modalDeleteMode || profileSubmitBusy) return; // clique duplo não cria dois
  profileSubmitBusy = true;
  $('modal-save').disabled = true;
  const name = $('modal-name').value.trim() || 'Perfil';
  const p = editingId ? window.orion.renameProfile(editingId, name, $('modal-color').value)
                      : window.orion.addProfile(name, $('modal-color').value, profileRequestId);
  p.then(s => { closeModal(); render(s); })
   .catch(() => { profileSubmitBusy = false; $('modal-save').disabled = false; });
};
$('modal-delete').onclick = () => {
  if (!editingId || editingProfileCount <= 1) return; // manter um perfil
  if (!modalDeleteMode && $('modal-warn').hidden) {
    $('modal-warn').hidden = false;
    $('modal-delete').textContent = 'Confirmar exclusão';
    return;
  }
  window.orion.deleteProfile(editingId).then(s => { closeModal(); render(s); }).catch(() => { closeModal(); window.orion.getState().then(render).catch(() => {}); });
};
$('add-tab').onclick = () => window.orion.addTab().then(render);
$('group-cancel').onclick = closeGroupModal;
$('group-modal').addEventListener('click', (e) => { if (e.target === $('group-modal')) closeGroupModal(); });
$('group-form').onsubmit = (e) => {
  e.preventDefault();
  const name = $('group-name').value.trim() || 'Grupo';
  const color = $('group-color').value;
  const job = groupEdit && groupEdit.groupId
    ? window.orion.renameGroup(groupEdit.groupId, name, color)
    : window.orion.createGroup(name, color, groupEdit ? groupEdit.tabId : null);
  job.then(s => { closeGroupModal(); render(s); });
};
window.orion.onGroupEdit((info) => openGroupModal(info || {}));
$('back').onclick = () => window.orion.back().then(render);
$('forward').onclick = () => window.orion.forward().then(render);
$('reload').onclick = () => window.orion.reload().then(render);
$('address').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') window.orion.navigate($('address').value).then(render);
});


function openFind() { // só abre com Ctrl+F (ou menu Buscar na página)
  $('find-row').hidden = false; syncChromeHeight();
  window.orion.setFindOpen(true).catch(() => {});
  $('find-input').focus(); $('find-input').select();
}
function closeFind() { // X e Esc: fecha, limpa contador e o destaque na página
  if ($('find-row').hidden) return;
  $('find-row').hidden = true; $('find-count').textContent = '';
  $('find-input').blur(); syncChromeHeight();
  window.orion.stopFind().then(render).catch(() => {});
}
$('find-input').addEventListener('input', () => window.orion.find($('find-input').value, true).then(render));
$('find-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') window.orion.find($('find-input').value, !e.shiftKey).then(render);
  if (e.key === 'Escape') closeFind();
});
$('find-next').onclick = () => window.orion.find($('find-input').value, true).then(render);
$('find-prev').onclick = () => window.orion.find($('find-input').value, false).then(render);
$('find-close').onclick = closeFind;
$('find-row').hidden = true;

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if ((modalMode || drawerMode) && e.key !== 'Escape') return;
  if (mod && k === 't') { e.preventDefault(); window.orion.addTab().then(render); }
  else if (mod && k === 'l') { e.preventDefault(); $('address').focus(); $('address').select(); }
  else if (mod && k === 'f') { e.preventDefault(); openFind(); }
  else if (mod && k === 'd') { e.preventDefault(); window.orion.toggleBookmark().then(render); }
  else if (e.key === 'Escape') {
    if (modalMode === 'profile') closeModal();
    else if (modalMode === 'group') closeGroupModal();
    else if (modalMode === 'menu' || settingsMode) window.orion.closeModal(modalMode);
    else if (drawerMode) window.orion.closeDrawer();
    else if (!$('find-row').hidden) closeFind(); }
});
window.orion.onShortcut((k) => {
  if (k === 'l') { $('address').focus(); $('address').select(); }
  else if (k === 'f') openFind();
  else if (k === 'd') window.orion.toggleBookmark().then(render);
  else if (k === 'escape') closeFind(); // Esc com foco na página (motor avisa)
});

// Menus do cabeçalho: Arquivo, Ajuda e ☰ — desenho próprio Orion, teclado e foco visível.
let openMenuKind = null, menuRendered = false;
// Menu … (três pontinhos, como nos outros navegadores): um lugar só para
// favoritos/histórico/downloads/extensões/configurações — a barra lateral
// fica só com os painéis Orion, sem duplicar. Sem Senhas: ainda não há
// gerenciador de senhas no Orion (não entra item que não funciona).
function toggleMenu(kind) {
  if (modalMode !== 'menu') { window.orion.openMenu('main'); return; }
  const box = $('main-menu');
  if (!box.hidden && openMenuKind === 'main') { box.hidden = true; openMenuKind = null; return; }
  if (!state) return;
  openMenuKind = 'main';
  box.classList.remove('from-menubar');
  box.hidden = false;
  const s = state;
  const close = () => { box.hidden = true; openMenuKind = null; window.orion.closeModal('menu').catch(() => {}); };
  const item = (label, fn, hint, disabled) => {
    const b = el('button', 'menu-item');
    b.setAttribute('role', 'menuitem');
    b.disabled = !!disabled;
    b.append(el('span', '', label));
    if (hint) b.append(el('small', '', hint));
    b.onclick = () => { fn(); close(); }; // ação antes de fechar: fechar destrói esta view e o IPC da ação seria rejeitado
    return b;
  };
  const head = (t) => el('div', 'menu-head', t);
  const openDrawer = (name) => () => window.orion.openDrawer(name).then(render);
  const updateReady = !!(s.update && s.update.state === 'ready');
  // Zoom − % + na mesma linha, sem fechar o menu
  const zoomRow = el('div', 'menu-zoom');
  const zMinus = el('button', 'mini', '−'); zMinus.title = 'Diminuir zoom';
  const zLabel = el('span', '', Math.round((s.zoom || 1) * 100) + '%');
  const zPlus = el('button', 'mini', '+'); zPlus.title = 'Aumentar zoom';
  const zFull = el('button', 'mini', '⛶'); zFull.title = 'Tela cheia (F11)';
  zMinus.onclick = () => window.orion.zoom(-0.1).then(st => { render(st);
    zLabel.textContent = Math.round((st.zoom || 1) * 100) + '%'; });
  zPlus.onclick = () => window.orion.zoom(0.1).then(st => { render(st);
    zLabel.textContent = Math.round((st.zoom || 1) * 100) + '%'; });
  zFull.onclick = () => { window.orion.fullscreen(); close(); };
  zoomRow.append(el('span', '', 'Zoom'), zMinus, zLabel, zPlus, zFull);
  const others = s.tabs.filter(t => t.id !== s.activeTabId);
  // Categorias claras, cada item na sua, sem solto nem duplicado:
  // Guias e janelas · Perfil (perfil+grupos) · Página (favoritar/zoom) ·
  // Ferramentas · Configurações · Ajuda.
  // Categorias com submenu ao lado: lista curta à esquerda, opções da
  // categoria à direita (hover, clique ou foco) — sem rolagem longa.
  const cats = [
    ['Guias e janelas', [
      item('Nova guia', () => window.orion.addTab().then(render), 'Ctrl+T'),
      item('Nova janela', () => window.orion.newWindow().then(render), 'Ctrl+N'),
      item('Nova janela privativa', () => window.orion.newPrivateWindow().then(render), 'sessão efêmera'),
      item((s.verticalTabs ? '✓ ' : '') + 'Guias verticais',
        () => window.orion.setVerticalTabs(!s.verticalTabs).then(render)),
      ...(s.splitTabId
        ? [item('Fechar tela dividida', () => window.orion.splitTab(null).then(render))]
        : others.slice(0, 6).map(t => item('Tela dividida com: ' + (t.title || t.url),
            () => window.orion.splitTab(t.id).then(render)))),
      item('Fechar o Orion', () => window.orion.quit(), 'Ctrl+Q'),
    ]],
    ['Perfil', [
      item('Novo perfil (sem limite)', () => window.orion.openProfileModal(null, 'edit')),
      ...(s.allProfiles || []).filter(p => !p.open).map(p =>
        item('Reabrir perfil: ' + p.name, () => window.orion.reopenProfile(p.id).then(render))),
      ...(s.profiles || []).map(p => item('Nova guia em: ' + p.name,
        () => window.orion.addTab(p.id).then(render))),
      item('Novo grupo de abas', () => openGroupModal({})),
    ]],
    ['Página', [
      item(s.isBookmarked ? '★ Favoritada (clique para remover)' : '☆ Favoritar esta página',
        () => window.orion.toggleBookmark().then(render), 'Ctrl+D'),
      zoomRow,
      item('Imprimir…', () => window.orion.printPage(), 'Ctrl+P'),
      item('Traduzir esta página', () => window.orion.translatePage().then(render)),
      item('Captura de tela', () => window.orion.screenshot().then(render)),
      item('Localizar na página', () => window.orion.openFind(), 'Ctrl+F'),
      item('Salvar página…', () => window.orion.savePage(), 'Ctrl+S'),
    ]],
    ['Ferramentas', [
      item('★ Favoritos', openDrawer('bookmarks')),
      item('🕘 Histórico', openDrawer('history')),
      item('⬇ Downloads', openDrawer('downloads')),
      item('🧩 Extensões', openDrawer('extensions')),
      item('Abrir arquivo…', () => window.orion.openFile().then(render), 'Ctrl+O'),
      item('Excluir dados de navegação', () => window.orion.clearBrowsingData().then(render)),
    ]],
    ['Configurações', [], () => window.orion.openDrawer('settings').then(render)],
    ['Ajuda', [
      item('Sobre o Orion Navegador (v' + s.version + ')', () => window.orion.about()),
      item('Verificar atualizações', () => window.orion.checkUpdate().then(render)),
      item(updateReady ? 'Atualizar agora (v' + s.update.latest + ')' : 'Atualizar agora',
        () => window.orion.installUpdate().then(render), '', !updateReady),
      item('Atalhos de teclado', () => window.orion.shortcuts()),
      item('Relatar um problema…', () => window.orion.reportProblem()),
    ]],
  ];
  const catList = el('div', 'menu-cats'); catList.setAttribute('role', 'menu');
  const sub = el('div', 'menu-sub'); sub.setAttribute('role', 'menu');
  let openCat = 0;
  const showCat = (i) => { openCat = i;
    for (const [j, b] of [...catList.children].entries()) {
      b.classList.toggle('active', j === i);
      b.setAttribute('aria-expanded', j === i ? 'true' : 'false'); }
    sub.replaceChildren(...(cats[i][2]
      ? [el('div', 'menu-direct-note', 'Clique em Configurações para abrir.')]
      : cats[i][1])); };
  cats.forEach(([name, , action], i) => {
    const b = el('button', 'menu-cat');
    b.setAttribute('role', 'menuitem');
    if (!action) b.setAttribute('aria-haspopup', 'menu');
    b.append(el('span', '', name));
    if (!action) b.append(el('small', '', '›'));
    b.onmouseenter = () => showCat(i);
    b.onfocus = () => showCat(i);
    // Configurações abre direto a tela cheia: sem submenu de um item só.
    b.onclick = action ? () => { action(); close(); } : () => showCat(i);
    catList.append(b);
  });
  box.replaceChildren(catList, sub);
  showCat(0);
  const first = box.querySelector('.menu-cat');
  if (first) first.focus();
}
function toggleMainMenu(force) { if (force === false) { $('main-menu').hidden = true; openMenuKind = null; } else toggleMenu('main'); }
$('main-menu-btn').onclick = (e) => { e.stopPropagation(); toggleMenu('main'); };
document.addEventListener('click', (e) => {
  if (modalMode === 'menu' && !$('main-menu').contains(e.target)) window.orion.closeModal('menu');
  else if (!$('main-menu').hidden && !$('main-menu').contains(e.target)) { $('main-menu').hidden = true; openMenuKind = null; }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('main-menu').hidden = true; openMenuKind = null; }
});

if (window.ResizeObserver) new ResizeObserver(() => syncChromeHeight()).observe($('chrome'));
window.orion.onState(render);
window.orion.getState().then(render);
// View do modal: abre o formulário pedido, já preenchido quando é edição.
if (modalMode === 'profile') {
  const id = urlParams.get('id');
  openModal(id ? { id, name: urlParams.get('name') || '', color: urlParams.get('color') || '#f97316',
    profileCount: Number(urlParams.get('count')) || 1 } : null, urlParams.get('action'));
} else if (modalMode === 'group') {
  openGroupModal({ groupId: urlParams.get('groupId') || null, tabId: urlParams.get('tabId') || null,
    name: urlParams.get('name') || '', color: urlParams.get('color') || '#f97316' });
}
