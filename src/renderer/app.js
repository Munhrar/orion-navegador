'use strict';
const $ = (id) => document.getElementById(id);
let state = null, editingId = null, extMsg = '';
let bannerDismissed = null, bannerPhase = 'idle', bannerMsg = '', bannerFor = null, bannerSig = '';
// Modo gaveta: esta mesma página roda numa view ao lado da aba (favoritos,
// histórico, downloads, extensões, config) — abrir não mexe na barra superior.
const urlParams = new URLSearchParams(location.search);
const drawerMode = urlParams.get('drawer');
// Modal roda em view própria no topo da página (ver main.js): aqui só o
// formulário, translúcido sobre a página — nunca escondido atrás dela.
const modalMode = urlParams.get('modal');
let drawer = drawerMode || null;
if (drawerMode) document.body.classList.add('drawer-mode');
if (modalMode) document.body.classList.add('modal-mode');

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmtBytes = (n) => !n ? '0 B' : n < 1024 ? n + ' B' : n < 1048576 ? (n/1024).toFixed(1) + ' KB' : (n/1048576).toFixed(1) + ' MB';

function syncChromeHeight() {
  if (drawerMode || modalMode) return; // gaveta/modal não reportam altura
  requestAnimationFrame(() => {
    const left = document.body.classList.contains('vertical-tabs') ? 76 + 220 : 76;
    const h = $('chrome').offsetHeight;
    document.documentElement.style.setProperty('--chrome-h', h + 'px');
    window.orion.setChromeHeight(h, left);
  });
}

function render(s) {
  if (!s || modalMode) return; // modal só mostra o formulário
  state = s;
  $('profiles').replaceChildren(...s.profiles.map(p => {
    const b = el('button', 'profile' + (p.id === s.activeProfileId ? ' active' : ''));
    b.title = p.name + ' — ' + p.tabCount + ' aba(s), login isolado';
    const dot = el('span', 'dot'); dot.style.background = p.color;
    const edit = el('span', 'edit', '✎'); edit.title = 'Editar perfil';
    edit.onclick = (e) => { e.stopPropagation(); openModal(p); };
    b.append(dot, el('span', '', p.name), edit);
    b.oncontextmenu = (e) => { e.preventDefault(); window.orion.contextProfile(p.id); };
    b.onclick = () => window.orion.setProfile(p.id).then(render);
    return b;
  }));
  document.body.classList.toggle('vertical-tabs', !!s.verticalTabs);
  renderTabs(s);
  const active = s.tabs.find(t => t.id === s.activeTabId);
  if (document.activeElement !== $('address'))
    $('address').value = active && active.url !== 'about:blank' ? active.url : '';
  $('back').disabled = !s.canBack;
  $('forward').disabled = !s.canForward;
  $('reload').textContent = s.loading ? '…' : '↻';
  $('star').textContent = s.isBookmarked ? '★' : '☆';
  $('star').classList.toggle('on', s.isBookmarked);
  $('zoom-label').textContent = Math.round((s.zoom || 1) * 100) + '%';
  $('find-count').textContent = s.findResult ? s.findResult.active + '/' + s.findResult.total : '';
  // Barra lateral de painéis Orion
  const shortName = { merlin: 'Merlin', pdf: 'PDF Edit', curriculos: 'Currículos' };
  $('sidebar').replaceChildren(...s.panels.map(p => {
    const b = el('button', 'panel-btn' + (s.openPanelId === p.id ? ' active' : '') + (p.kind === 'reserved' ? ' reserved' : ''));
    b.append(el('span', 'panel-icon', p.icon), el('span', 'panel-label', shortName[p.id] || p.name));
    b.title = p.name + (p.kind === 'reserved' ? ' — ainda em produção' : ' — abrir painel');
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-pressed', s.openPanelId === p.id ? 'true' : 'false');
    b.onclick = () => window.orion.togglePanel(p.id).then(render);
    return b;
  }));
  for (const b of document.querySelectorAll('#toolbar button')) {
    b.classList.toggle('active', s.openDrawerId === b.dataset.drawer);
    b.setAttribute('aria-pressed', s.openDrawerId === b.dataset.drawer ? 'true' : 'false');
  }
  renderStoreBanner(s);
  renderDrawer();
  syncChromeHeight();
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
let dragTabId = null;
function tabButton(s, t, group) {
  const b = el('button', 'tab' + (t.id === s.activeTabId ? ' active' : '') + (t.dormant ? ' dormant' : '')
    + (group ? ' in-group' : ''));
  if (group) b.style.setProperty('--gcolor', group.color);
  b.setAttribute('role', 'tab');
  b.draggable = true;
  b.title = (t.dormant ? 'Dormente (economia de memória) — ' : '') + (t.url || '')
    + ' · Perfil: ' + (t.profileName || '') + (group ? ' · Grupo: ' + group.name : '');
  b.style.setProperty('--pcolor', t.profileColor || '#8b5cf6');
  const close = el('span', 'close', '×'); close.title = 'Fechar aba';
  close.onclick = (e) => { e.stopPropagation(); window.orion.closeTab(t.id).then(render); };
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
  if (!modalMode) { window.orion.openGroupModal(info || {}); return; }
  groupEdit = info || {};
  $('group-title').textContent = groupEdit.groupId ? 'Editar grupo' : 'Novo grupo de abas';
  $('group-name').value = groupEdit.name || '';
  $('group-color').value = groupEdit.color || '#f97316';
  $('group-modal').hidden = false;
  $('group-name').focus();
}
const closeGroupModal = () => {
  $('group-modal').hidden = true; groupEdit = null;
  if (modalMode) window.orion.closeModal();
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
  box.hidden = false;
  const s = state;
  const head = el('div', 'drawer-head');
  const titles = { bookmarks: '★ Favoritos deste perfil', history: '🕘 Histórico deste perfil',
    downloads: '⬇ Downloads', extensions: '🧩 Extensões deste perfil', settings: '⚙ Perfil e atualização' };
  head.append(el('b', '', titles[drawer]));
  head.append(actBtn('×', () => window.orion.closeDrawer().then(render), 'Fechar'));
  const body = el('div', 'drawer-body');
  if (drawer === 'bookmarks') {
    if (!s.bookmarks.length) body.append(el('p', 'empty', 'Nenhum favorito. Use a estrela ☆ na barra de endereço.'));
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
    body.append(el('p', 'note', 'Grupos de abas: botão "▦ Grupo", botão direito numa aba ou arrastar a aba para um grupo. ' +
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
}

function openModal(profile) {
  if (!modalMode) { window.orion.openProfileModal(profile ? profile.id : null); return; }
  editingId = profile ? profile.id : null;
  $('modal-title').textContent = profile ? 'Editar perfil' : 'Novo perfil';
  $('modal-name').value = profile ? profile.name : '';
  $('modal-color').value = profile ? profile.color : '#f97316';
  $('modal-delete').hidden = !profile;
  $('modal-warn').hidden = true;
  $('modal-delete').textContent = 'Excluir perfil';
  $('modal').hidden = false;
  $('modal-name').focus();
}
const closeModal = () => {
  $('modal').hidden = true; editingId = null;
  if (modalMode) window.orion.closeModal(); // remove a view e restaura a tela
};

$('add-profile').onclick = () => openModal(null);
$('modal-cancel').onclick = closeModal;
$('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
$('modal-form').onsubmit = (e) => {
  e.preventDefault();
  const name = $('modal-name').value.trim() || 'Perfil';
  const p = editingId ? window.orion.renameProfile(editingId, name, $('modal-color').value)
                      : window.orion.addProfile(name, $('modal-color').value);
  p.then(s => { closeModal(); render(s); });
};
$('modal-delete').onclick = () => {
  if ($('modal-warn').hidden) { $('modal-warn').hidden = false; $('modal-delete').textContent = 'Confirmar exclusão'; return; }
  window.orion.deleteProfile(editingId).then(s => { closeModal(); render(s); });
};
$('add-tab').onclick = () => window.orion.addTab().then(render);
$('add-group').onclick = () => openGroupModal({});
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
$('star').onclick = () => window.orion.toggleBookmark().then(render);
$('zoom-in').onclick = () => window.orion.zoom(0.1).then(render);
$('zoom-out').onclick = () => window.orion.zoom(-0.1).then(render);
$('zoom-label').onclick = () => window.orion.zoom(0, true).then(render);
$('address').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') window.orion.navigate($('address').value).then(render);
});
for (const b of document.querySelectorAll('#toolbar button'))
  b.onclick = () => window.orion.toggleDrawer(b.dataset.drawer).then(render);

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
  if (mod && k === 't') { e.preventDefault(); window.orion.addTab().then(render); }
  else if (mod && k === 'l') { e.preventDefault(); $('address').focus(); $('address').select(); }
  else if (mod && k === 'f') { e.preventDefault(); openFind(); }
  else if (mod && k === 'd') { e.preventDefault(); window.orion.toggleBookmark().then(render); }
  else if (e.key === 'Escape') {
    if (modalMode === 'profile') closeModal();
    else if (modalMode === 'group') closeGroupModal();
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
let openMenuKind = null;
function toggleMenu(kind) {
  const box = $('main-menu');
  if (!box.hidden && openMenuKind === kind) { box.hidden = true; openMenuKind = null; return; }
  openMenuKind = kind;
  box.classList.toggle('from-menubar', kind !== 'main');
  box.hidden = false;
  const s = state;
  const item = (label, fn, hint, disabled) => {
    const b = el('button', 'menu-item');
    b.setAttribute('role', 'menuitem');
    b.disabled = !!disabled;
    b.append(el('span', '', label));
    if (hint) b.append(el('small', '', hint));
    b.onclick = () => { box.hidden = true; openMenuKind = null; fn(); };
    return b;
  };
  const openDrawer = (name) => () => window.orion.openDrawer(name).then(render);
  const updateReady = !!(s.update && s.update.state === 'ready');
  const fileItems = () => [
    item('Nova aba (perfil da aba atual)', () => window.orion.addTab().then(render), 'Ctrl+T'),
    ...s.profiles.map(p => item('Nova aba em: ' + p.name,
      () => window.orion.addTab(p.id).then(render))),
    item('Nova janela', () => window.orion.newWindow(), 'Ctrl+N'),
    item('Novo perfil (sem limite)', () => openModal(null)),
    item('Novo grupo de abas', () => openGroupModal({})),
    el('hr'),
    item('Abrir arquivo…', () => window.orion.openFile().then(render), 'Ctrl+O'),
    item('Salvar página…', () => window.orion.savePage(), 'Ctrl+S'),
    item('Imprimir…', () => window.orion.printPage(), 'Ctrl+P'),
    el('hr'),
    item('🧩 Extensões', openDrawer('extensions')),
    item('⚙ Configurações do perfil', openDrawer('settings')),
    el('hr'),
    item('Sair', () => window.orion.quit(), 'Ctrl+Q'),
  ];
  const helpItems = () => [
    item('Sobre o Orion Navegador (v' + s.version + ')', () => window.orion.about()),
    item('Verificar atualizações', () => window.orion.checkUpdate().then(render)),
    item(updateReady ? 'Atualizar agora (v' + s.update.latest + ')' : 'Atualizar agora',
      () => window.orion.installUpdate().then(render), '', !updateReady),
    el('hr'),
    item('Atalhos de teclado', () => window.orion.shortcuts()),
    item('Relatar um problema…', () => window.orion.reportProblem()),
  ];
  const mainItems = () => [
    ...fileItems().slice(0, -2),
    el('hr'),
    item('★ Favoritos', openDrawer('bookmarks')),
    item('🕘 Histórico', openDrawer('history')),
    item('⬇ Downloads', openDrawer('downloads')),
    el('hr'),
    item((s.verticalTabs ? '✓ ' : '') + 'Abas verticais',
      () => window.orion.setVerticalTabs(!s.verticalTabs).then(render)),
    item('Zoom: ' + Math.round((s.zoom || 1) * 100) + '%  (+ / − / 100%)', () => {}, ''),
    item('Buscar na página', openFind, 'Ctrl+F'),
    item('Tela cheia', () => window.orion.fullscreen(), 'F11'),
    el('hr'),
    ...helpItems(),
  ];
  box.replaceChildren(...(kind === 'file' ? fileItems() : kind === 'help' ? helpItems() : mainItems()));
  const first = box.querySelector('.menu-item:not(:disabled)');
  if (first) first.focus();
}
function toggleMainMenu(force) { if (force === false) { $('main-menu').hidden = true; openMenuKind = null; } else toggleMenu('main'); }
$('file-menu-btn').onclick = (e) => { e.stopPropagation(); toggleMenu('file'); };
$('help-menu-btn').onclick = (e) => { e.stopPropagation(); toggleMenu('help'); };
$('main-menu-btn').onclick = (e) => { e.stopPropagation(); toggleMenu('main'); };
document.addEventListener('click', (e) => {
  if (!$('main-menu').hidden && !$('main-menu').contains(e.target)) { $('main-menu').hidden = true; openMenuKind = null; }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('main-menu').hidden = true; openMenuKind = null; }
});

window.orion.onState(render);
window.orion.getState().then(render);
// View do modal: abre o formulário pedido, já preenchido quando é edição.
if (modalMode === 'profile') {
  const id = urlParams.get('id');
  openModal(id ? { id, name: urlParams.get('name') || '', color: urlParams.get('color') || '#f97316' } : null);
} else if (modalMode === 'group') {
  openGroupModal({ groupId: urlParams.get('groupId') || null, tabId: urlParams.get('tabId') || null,
    name: urlParams.get('name') || '', color: urlParams.get('color') || '#f97316' });
}
