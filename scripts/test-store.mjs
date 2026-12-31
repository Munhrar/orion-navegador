import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { Store, normalizeUrl } = createRequire(import.meta.url)('../src/main/store.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-test-'));
const file = path.join(dir, 'estado.json');
let n = 0;
const check = (name, fn) => { fn(); n++; console.log('ok -', name); };

const s = new Store(file);
check('começa com 1 perfil', () => assert.equal(s.state.profiles.length, 1));

check('perfis ilimitados: cria 60', () => {
  for (let i = 0; i < 60; i++) s.addProfile('Conta ' + (i + 1));
  assert.equal(s.state.profiles.length, 61);
});
check('ids únicos', () => assert.equal(new Set(s.state.profiles.map(p => p.id)).size, 61));
check('cada perfil tem aba própria', () => {
  assert.ok(s.state.profiles.every(p => p.tabs.length >= 1 && p.tabs.some(t => t.id === p.activeTabId)));
});

check('persistência: recarrega do disco igual', () => {
  const s2 = new Store(file);
  assert.equal(s2.state.profiles.length, 61);
  assert.equal(s2.state.activeProfileId, s.state.activeProfileId);
});
check('renomear e cor', () => {
  const p = s.state.profiles[1];
  s.renameProfile(p.id, 'Muse 2', '#f97316');
  assert.equal(s.profile(p.id).name, 'Muse 2');
  assert.equal(s.profile(p.id).color, '#f97316');
  s.renameProfile(p.id, 'Muse 2', 'cor-invalida');
  assert.equal(s.profile(p.id).color, '#f97316');
});
check('abas: adicionar, fechar, ativa válida', () => {
  const p = s.state.profiles[0];
  const t = s.addTab(p.id, 'https://example.com');
  assert.equal(p.activeTabId, t.id);
  s.closeTab(p.id, t.id);
  assert.ok(p.tabs.some(x => x.id === p.activeTabId));
});
check('excluir perfil mantém os outros', () => {
  const before = s.state.profiles.length;
  s.deleteProfile(s.state.profiles[5].id);
  assert.equal(s.state.profiles.length, before - 1);
  assert.ok(s.activeProfile());
});
check('estado corrompido volta ao padrão', () => {
  fs.writeFileSync(file, '{quebrado');
  assert.equal(new Store(file).state.profiles.length, 1);
});
check('normalizeUrl: domínio, busca e URL pronta', () => {
  assert.equal(normalizeUrl('example.com'), 'https://example.com');
  assert.equal(normalizeUrl('https://example.com/x'), 'https://example.com/x');
  assert.ok(normalizeUrl('orion navegador').startsWith('https://duckduckgo.com/?q='));
  assert.equal(normalizeUrl(''), 'about:blank');
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${n} testes passaram`);

// --- Fase 1 ---
import zlib from 'node:zlib';
const { isTrackerUrl, parseExtensionId, detectStoreExtension, storeBanner, WEBSTORE_URL, extractZip, uniqueFileName, clampZoom, shouldDiscard, compareVersions } =
  createRequire(import.meta.url)('../src/main/lib.js');
const { decideAutoUpdate, pickAsset, assetSha256, buildInstallScript } =
  createRequire(import.meta.url)('../src/main/updater.js');
const { PANELS } = createRequire(import.meta.url)('../src/main/panels.js');

const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-test2-'));
const s3 = new Store(path.join(dir2, 'estado.json'));
const prof = s3.activeProfile();
check('favoritos por perfil: alternar e persistir', () => {
  assert.equal(s3.toggleBookmark(prof.id, 'https://example.com', 'Ex'), true);
  assert.equal(s3.toggleBookmark(prof.id, 'https://example.com', 'Ex'), false);
  s3.toggleBookmark(prof.id, 'https://example.com', 'Ex');
  assert.equal(new Store(path.join(dir2, 'estado.json')).profile(prof.id).bookmarks.length, 1);
});
check('histórico por perfil com teto e limpeza', () => {
  s3.addHistory(prof.id, 'https://a.com', 'A');
  s3.addHistory(prof.id, 'https://a.com', 'A2');
  assert.equal(s3.profile(prof.id).history.length, 1);
  s3.clearHistory(prof.id);
  assert.equal(s3.profile(prof.id).history.length, 0);
});
check('bloqueio de rastreadores ligado por padrão e desligável', () => {
  assert.equal(s3.profile(prof.id).trackerBlocking, true);
  s3.setTrackerBlocking(prof.id, false);
  assert.equal(s3.profile(prof.id).trackerBlocking, false);
});
check('isTrackerUrl: domínio, subdomínio e site normal', () => {
  assert.ok(isTrackerUrl('https://www.google-analytics.com/collect'));
  assert.ok(isTrackerUrl('https://connect.facebook.net/en_US/fbevents.js'));
  assert.ok(!isTrackerUrl('https://example.com/'));
  assert.ok(!isTrackerUrl('não é url'));
});
check('parseExtensionId: URL da loja, ID puro e lixo', () => {
  const id = 'cjpalhdlnbpafiamejdnhcphjbkeiagm';
  assert.equal(parseExtensionId('https://chromewebstore.google.com/detail/ublock-origin/' + id), id);
  assert.equal(parseExtensionId(id), id);
  assert.equal(parseExtensionId('qualquer coisa'), null);
});
check('detectStoreExtension: página da loja (nova e antiga) e o resto não', () => {
  const id = 'cjpalhdlnbpafiamejdnhcphjbkeiagm';
  assert.deepEqual(detectStoreExtension('https://chromewebstore.google.com/detail/ublock-origin/' + id), { id, slug: 'ublock-origin' });
  assert.deepEqual(detectStoreExtension('https://chromewebstore.google.com/detail/ublock-origin/' + id + '?hl=pt-BR'), { id, slug: 'ublock-origin' });
  assert.deepEqual(detectStoreExtension('https://chrome.google.com/webstore/detail/ublock-origin/' + id), { id, slug: 'ublock-origin' });
  assert.equal(detectStoreExtension(WEBSTORE_URL), null);
  assert.equal(detectStoreExtension('https://chromewebstore.google.com/category/extensions'), null);
  assert.equal(detectStoreExtension('https://example.com/detail/ublock-origin/' + id), null);
  assert.equal(detectStoreExtension('https://chromewebstore.google.com/detail/ublock-origin/xyz'), null);
  assert.equal(detectStoreExtension('não é url'), null);
  assert.equal(WEBSTORE_URL, 'https://chromewebstore.google.com/');
});
check('storeBanner: faixa só na página da extensão, um clique com confirmação', () => {
  const ext = { id: 'a'.repeat(32), slug: 'ublock-origin', installed: false };
  assert.deepEqual(storeBanner(ext, null, 'idle'), { mode: 'offer', name: 'ublock origin' });
  assert.equal(storeBanner(ext, null, 'confirm').mode, 'confirm');
  assert.equal(storeBanner(ext, null, 'installing').mode, 'installing');
  assert.equal(storeBanner(ext, null, 'error').mode, 'error');
  assert.equal(storeBanner({ ...ext, installed: true }, null, 'idle').mode, 'installed');
  assert.equal(storeBanner(ext, ext.id, 'idle'), null);            // dispensada
  assert.equal(storeBanner(ext, ext.id, 'installing').mode, 'installing'); // instalando não some
  assert.equal(storeBanner(ext, 'b'.repeat(32), 'idle').mode, 'offer');    // outra extensão volta
  assert.equal(storeBanner(null, null, 'idle'), null);
  assert.equal(storeBanner({ id: '', slug: 'x' }, null, 'idle'), null);
});

check('extractZip: extrai deflate e rejeita fuga de caminho', () => {
  const makeZip = (name, data) => {
    const comp = zlib.deflateRawSync(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(30 + name.length + comp.length, 16);
    return Buffer.concat([local, Buffer.from(name), comp, central, Buffer.from(name), eocd]);
  };
  const dest = path.join(dir2, 'ext');
  assert.equal(extractZip(makeZip('manifest.json', Buffer.from('{"name":"X"}')), dest), 1);
  assert.ok(fs.existsSync(path.join(dest, 'manifest.json')));
  assert.throws(() => extractZip(makeZip('../fuga.txt', Buffer.from('x')), dest), /inseguro/);
});
check('uniqueFileName, clampZoom, shouldDiscard, compareVersions', () => {
  assert.equal(uniqueFileName('/tmp', 'a.pdf', () => false), 'a.pdf');
  assert.equal(uniqueFileName('/tmp', 'a.pdf', p => p.endsWith('a.pdf')), 'a (1).pdf');
  assert.equal(clampZoom(9), 3); assert.equal(clampZoom(0.01), 0.25);
  assert.ok(shouldDiscard({ id: 'x', lastActiveAt: 0 }, 'y', 100000, 1000));
  assert.ok(!shouldDiscard({ id: 'y', lastActiveAt: 0 }, 'y', 100000, 1000));
  assert.ok(compareVersions('0.2.0', '0.1.9') > 0);
  assert.ok(compareVersions('v1.0.0', '1.0.0') === 0);
});
check('abas: fixar, duplicar, fechar outras, mover de perfil', () => {
  const p2 = s3.addProfile('Outro');
  const t = s3.addTab(prof.id, 'https://example.com');
  const copy = s3.duplicateTab(prof.id, t.id);
  assert.equal(copy.url, 'https://example.com');
  s3.updateTab(prof.id, t.id, { pinned: true });
  const removed = s3.closeOtherTabs(prof.id, copy.id);
  assert.ok(removed.length >= 1);
  assert.ok(s3.profile(prof.id).tabs.some(x => x.id === t.id && x.pinned));
  const moved = s3.moveTab(prof.id, p2.id, copy.id);
  assert.ok(s3.profile(p2.id).tabs.some(x => x.id === moved.id));
});
check('atualização: decisão nova/antiga, adiar, falha, desligada', () => {
  const base = { available: true, latest: '0.3.0', autoUpdate: true, downloaded: false,
    postponedUntil: 0, failedVersion: '', failedAt: 0, busyDownload: false, now: 100000000, manual: false };
  assert.equal(decideAutoUpdate({ ...base, available: false }).action, 'none');
  assert.equal(decideAutoUpdate(base).action, 'download');
  assert.equal(decideAutoUpdate({ ...base, downloaded: true }).action, 'install');
  assert.equal(decideAutoUpdate({ ...base, downloaded: true, postponedUntil: base.now + 1000 }).action, 'defer');
  assert.equal(decideAutoUpdate({ ...base, downloaded: true, postponedUntil: base.now + 1000, manual: true }).action, 'install');
  assert.equal(decideAutoUpdate({ ...base, failedVersion: '0.3.0', failedAt: base.now - 1000 }).action, 'defer');
  assert.equal(decideAutoUpdate({ ...base, autoUpdate: false }).action, 'disabled');
  assert.equal(decideAutoUpdate({ ...base, downloaded: true, busyDownload: true }).action, 'defer');
});
check('atualização: asset por plataforma, sha256 e script seguro', () => {
  const assets = [
    { name: 'Orion-Setup-0.3.0.exe', browser_download_url: 'u1', digest: 'sha256:' + 'a'.repeat(64) },
    { name: 'Orion-0.3.0.AppImage', browser_download_url: 'u2' },
  ];
  assert.equal(pickAsset(assets, 'win32').name.endsWith('.exe'), true);
  assert.equal(pickAsset(assets, 'linux').name.endsWith('.AppImage'), true);
  assert.equal(assetSha256(assets[0]), 'a'.repeat(64));
  const win = buildInstallScript({ platform: 'win32', installer: 'C:\\tmp\\Orion-Setup.exe', exePath: 'C:\\Orion\\Orion.exe', pid: 123 });
  assert.ok(win.includes('/S') && win.includes('Get-Process -Id 123'));
  assert.ok(win.includes('atualizacao.log') && win.includes('WaitForExit') && win.includes('reaberto'));
  assert.ok(win.includes('Programs\\Orion Navegador') && win.includes('for ($i = 0; $i -lt 30'));
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.build.nsis.createDesktopShortcut, 'always');
  assert.equal(pkg.build.nsis.createStartMenuShortcut, true);
  assert.equal(pkg.build.nsis.oneClick, false);
  const lin = buildInstallScript({ platform: 'linux', installer: '/tmp/Orion.AppImage', exePath: '', pid: 123, appImagePath: '/home/u/Orion.AppImage' });
  assert.ok(lin.includes('kill -0 123') && lin.includes('mv'));
  assert.equal(buildInstallScript({ platform: 'linux', installer: '/tmp/o.deb', exePath: '', pid: 1, appImagePath: null }), null);
});
check('painéis: só Merlin e reservados', () => {
  const ids = PANELS.map(p => p.id);
  assert.ok(!ids.includes('player') && !ids.includes('email'));
  assert.deepEqual(ids, ['merlin', 'pdf', 'curriculos']);
});
fs.rmSync(dir2, { recursive: true, force: true });
console.log(`\nTotal com Fase 1: ${n} testes passaram`);

// --- Abas agrupáveis ---
const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-test3-'));
const file3 = path.join(dir3, 'estado.json');
const s4 = new Store(file3);
const pa = s4.activeProfile();
const t1 = s4.addTab(pa.id, 'https://a.com');
const t2 = s4.addTab(pa.id, 'https://b.com');
const t3 = s4.addTab(pa.id, 'https://c.com');
check('grupo: criar com nome/cor e aba dentro', () => {
  const g = s4.createGroup(pa.id, 'Estudo', '#06b6d4', t1.id);
  assert.equal(g.name, 'Estudo'); assert.equal(g.color, '#06b6d4');
  assert.equal(s4.profile(pa.id).tabs.find(t => t.id === t1.id).groupId, g.id);
  s4.__g = g;
});
check('grupo: adicionar/remover aba e ordem junta', () => {
  const g = s4.__g;
  s4.assignTabToGroup(pa.id, t3.id, g.id);
  const ids = s4.profile(pa.id).tabs.map(t => t.id);
  assert.ok(Math.abs(ids.indexOf(t1.id) - ids.indexOf(t3.id)) === 1);
  s4.assignTabToGroup(pa.id, t3.id, null);
  assert.equal(s4.profile(pa.id).tabs.find(t => t.id === t3.id).groupId, null);
  assert.equal(s4.assignTabToGroup(pa.id, t3.id, 'grupo-inexistente'), false);
});
check('grupo: renomear, cor inválida ignorada, recolher/expandir', () => {
  const g = s4.__g;
  s4.renameGroup(pa.id, g.id, 'Trabalho', 'lixo');
  assert.equal(s4.group(pa.id, g.id).name, 'Trabalho');
  assert.equal(s4.group(pa.id, g.id).color, '#06b6d4');
  s4.setActiveTab(pa.id, t2.id);
  assert.equal(s4.setGroupCollapsed(pa.id, g.id), true);
  assert.equal(s4.setGroupCollapsed(pa.id, g.id), false);
  // aba ativa dentro do grupo impede recolher (não esconde a ativa)
  s4.setActiveTab(pa.id, t1.id);
  assert.equal(s4.setGroupCollapsed(pa.id, g.id, true), false);
});
check('grupo: persistência e isolamento por perfil', () => {
  const pb = s4.addProfile('Outro');
  assert.equal(s4.profile(pb.id).groups.length, 0);
  const back = new Store(file3);
  assert.equal(back.profile(pa.id).groups.length, 1);
  assert.equal(back.profile(pa.id).groups[0].name, 'Trabalho');
  assert.ok(back.profile(pa.id).tabs.some(t => t.groupId === back.profile(pa.id).groups[0].id));
});
check('grupo: fechar grupo fecha as abas e mantém ativa válida', () => {
  const g = s4.__g;
  s4.assignTabToGroup(pa.id, t2.id, g.id);
  s4.setActiveTab(pa.id, t1.id);
  const removed = s4.closeGroup(pa.id, g.id);
  assert.equal(removed.length, 2);
  assert.equal(s4.profile(pa.id).groups.length, 0);
  assert.ok(s4.profile(pa.id).tabs.some(t => t.id === s4.profile(pa.id).activeTabId));
});
check('grupo: desagrupar mantém abas; grupo vazio some ao fechar última aba', () => {
  const tx = s4.addTab(pa.id, 'https://x.com');
  const g2 = s4.createGroup(pa.id, 'Temp', '#f97316', tx.id);
  s4.ungroup(pa.id, g2.id);
  assert.ok(s4.profile(pa.id).tabs.some(t => t.id === tx.id && !t.groupId));
  const g3 = s4.createGroup(pa.id, 'Temp2', '#f97316', tx.id);
  s4.closeTab(pa.id, tx.id);
  assert.ok(!s4.profile(pa.id).groups.some(g => g.id === g3.id));
});
check('abas verticais: alterna e persiste; reorderTab', () => {
  assert.equal(s4.state.settings.verticalTabs, false);
  s4.setVerticalTabs(true);
  assert.equal(new Store(file3).state.settings.verticalTabs, true);
  const tabs = s4.profile(pa.id).tabs;
  if (tabs.length >= 2) {
    const first = tabs[0].id, second = tabs[1].id;
    s4.reorderTab(pa.id, second, first);
    assert.equal(s4.profile(pa.id).tabs[0].id, second);
  }
});
check('migração: estado antigo sem grupos ganha groups/settings', () => {
  const old = { version: 2, activeProfileId: 'p1', profiles: [{ id: 'p1', name: 'A', color: '#8b5cf6',
    tabs: [{ id: 't1', url: 'https://a.com', title: 'A', groupId: 'fantasma' }], activeTabId: 't1' }] };
  fs.writeFileSync(file3, JSON.stringify(old));
  const migrated = new Store(file3);
  assert.deepEqual(migrated.profile('p1').groups, []);
  assert.equal(migrated.profile('p1').tabs[0].groupId, null);
  assert.equal(migrated.state.settings.verticalTabs, false);
});
fs.rmSync(dir3, { recursive: true, force: true });
console.log(`\nTotal com abas agrupáveis: ${n} testes passaram`);

// --- Aba com perfil próprio + ícone/avatar ---
const { isMuseUrl, chooseAvatarCandidate, pickTabIcon, sanitizeIconUrl } =
  createRequire(import.meta.url)('../src/main/lib.js');
const dir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-test4-'));
const file4 = path.join(dir4, 'estado.json');
const s5 = new Store(file4);
const contas = [s5.activeProfile()];
for (let i = 2; i <= 10; i++) contas.push(s5.addProfile('Muse ' + i));
check('10 abas, 10 perfis, lado a lado na ordem global', () => {
  const tabs = contas.map((p, i) => s5.addTab(p.id, 'https://muse.ai/chat/' + i));
  const all = s5.allTabs();
  assert.equal(new Set(tabs.map(t => t.profileId)).size, 10);
  assert.ok(tabs.every(t => all.some(x => x.tab.id === t.id && x.profile.id === t.profileId)));
  // isolamento de estado: histórico/favoritos não vazam entre perfis
  s5.addHistory(contas[0].id, 'https://muse.ai/a', 'A');
  assert.equal(s5.profile(contas[1].id).history.length, 0);
  s5.__tabs = tabs;
});
check('trocar perfil da aba: mantém posição, limpa avatar e grupo', () => {
  const tab = s5.__tabs[0];
  const g = s5.createGroup(contas[0].id, 'G', '#06b6d4', tab.id);
  s5.updateTab(contas[0].id, tab.id, { icon: 'https://cdn.example/avatar1.png', favicon: 'https://muse.ai/favicon.ico' });
  const orderBefore = [...s5.state.tabOrder];
  const moved = s5.setTabProfile(tab.id, contas[1].id);
  assert.equal(moved.profileId, contas[1].id);
  assert.equal(moved.icon, null); // outra conta, outro avatar
  assert.equal(moved.favicon, 'https://muse.ai/favicon.ico');
  assert.equal(moved.groupId, null);
  assert.deepEqual(s5.state.tabOrder, orderBefore);
  assert.equal(s5.findTab(tab.id).profile.id, contas[1].id);
  assert.equal(s5.setTabProfile(tab.id, 'perfil-inexistente'), null);
  assert.equal(s5.setTabProfile(tab.id, contas[1].id).id, tab.id); // mesmo perfil: no-op
});
check('nova aba nasce no perfil pedido; fechar não recria aba em outro perfil', () => {
  const t = s5.addTab(contas[3].id, 'https://example.com');
  assert.equal(t.profileId, contas[3].id);
  const before = s5.allTabs().length;
  s5.closeTab(contas[3].id, t.id);
  assert.equal(s5.allTabs().length, before - 1);
  // perfil sem abas é válido; persistência mantém aba-perfil e ordem
  const back = new Store(file4);
  assert.deepEqual(back.state.tabOrder, s5.state.tabOrder);
  assert.ok(back.allTabs().every(x => x.tab.profileId === x.profile.id));
});
check('ícone: avatar Muse vence favicon; fora do Muse, favicon', () => {
  const avatar = { src: 'https://cdn.example/avatar-mira.png', alt: 'Mirajane avatar',
    width: 48, height: 48, naturalWidth: 256, inHeader: true, rounded: true };
  const logo = { src: 'https://muse.ai/logo.png', alt: 'logo', width: 32, height: 32, naturalWidth: 64 };
  assert.equal(chooseAvatarCandidate([logo, avatar], 'https://muse.ai/chat'), avatar.src);
  assert.equal(chooseAvatarCandidate([avatar], 'https://example.com/'), null);
  assert.equal(chooseAvatarCandidate([logo], 'https://muse.ai/'), null); // sem avatar: favicon
  assert.ok(isMuseUrl('https://muse.ai/x') && isMuseUrl('https://app.muse.ai/x'));
  assert.ok(!isMuseUrl('https://muse.ai.evil.com/x') && !isMuseUrl('https://example.com'));
  assert.equal(pickTabIcon({ icon: avatar.src, favicon: 'https://muse.ai/favicon.ico' }), avatar.src);
  assert.equal(pickTabIcon({ icon: null, favicon: 'https://muse.ai/favicon.ico' }), 'https://muse.ai/favicon.ico');
  assert.equal(sanitizeIconUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeIconUrl('blob:https://muse.ai/x'), null);
  assert.equal(sanitizeIconUrl('file:///etc/passwd'), null);
});
check('migração v3: abas ganham profileId e ordem global', () => {
  const old = { version: 3, activeProfileId: 'p1', profiles: [
    { id: 'p1', name: 'A', color: '#8b5cf6', tabs: [{ id: 't1', url: 'https://a.com', title: 'A' }], activeTabId: 't1', groups: [] },
    { id: 'p2', name: 'B', color: '#f97316', tabs: [{ id: 't2', url: 'https://b.com', title: 'B' }], activeTabId: 't2', groups: [] }] };
  fs.writeFileSync(file4, JSON.stringify(old));
  const m = new Store(file4);
  assert.equal(m.state.version, 4);
  assert.deepEqual(m.state.tabOrder, ['t1', 't2']);
  assert.equal(m.findTab('t2').tab.profileId, 'p2');
});
fs.rmSync(dir4, { recursive: true, force: true });
console.log(`\nTotal com aba-perfil: ${n} testes passaram`);

// --- Layout barra lateral: painel/gaveta ao lado, barra superior intacta ---
const { computeLayout } = createRequire(import.meta.url)('../src/main/lib.js');
check('layout: sem painel/gaveta, página ocupa área visível abaixo da barra', () => {
  const b = computeLayout({ width: 1280, height: 820, chromeH: 104, contentLeft: 76 });
  assert.deepEqual(b.tab, { x: 76, y: 104, width: 1204, height: 716 });
  assert.equal(b.panel, null); assert.equal(b.drawer, null);
});
check('layout: painel à direita e gaveta à esquerda não mudam chromeH', () => {
  const base = { width: 1280, height: 820, chromeH: 104, contentLeft: 76 };
  const p = computeLayout({ ...base, panelOpen: true });
  assert.equal(p.tab.y, 104); assert.equal(p.panel.y, 104);
  assert.equal(p.panel.x + p.panel.width, 1280);
  assert.equal(p.tab.width, 1204 - 420);
  const d = computeLayout({ ...base, drawerOpen: true });
  assert.equal(d.drawer.x, 76); assert.equal(d.tab.x, 76 + 380);
  assert.equal(d.tab.y, 104);
  const both = computeLayout({ ...base, panelOpen: true, drawerOpen: true });
  assert.equal(both.tab.x, 456); assert.equal(both.tab.width, 404);
  // fechar volta exatamente ao original (nova aba recentraliza na área visível)
  assert.deepEqual(computeLayout(base).tab, { x: 76, y: 104, width: 1204, height: 716 });
});
check('layout: janela estreita encolhe painel/gaveta antes da página', () => {
  const b = computeLayout({ width: 760, height: 600, chromeH: 104, contentLeft: 76, panelOpen: true, drawerOpen: true });
  assert.ok(b.tab.width >= 200, 'página mínima: ' + b.tab.width);
  assert.equal(b.drawer.x + b.drawer.width, b.tab.x);
  assert.equal(b.tab.x + b.tab.width, b.panel.x);
});
check('interface: find oculto de verdade, gaveta fora do cabeçalho, nova aba centrada', () => {
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const nt = fs.readFileSync(new URL('../src/renderer/newtab.html', import.meta.url), 'utf8');
  assert.ok(css.includes('#find-row[hidden]'));
  assert.ok(css.includes('body.drawer-mode'));
  assert.ok(html.indexOf('id="drawer"') > html.indexOf('</header>'));
  assert.ok(nt.includes('text-align: center'));
  assert.ok(nt.includes('margin: 34px auto 0'));
});
console.log(`\nTotal com layout da barra lateral: ${n} testes passaram`);

check('buscar na página: X/Esc fecham, limpa destaque, só abre com Ctrl+F', () => {
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="find-row" hidden'), 'começa fechada');
  assert.ok(css.includes('#find-row[hidden] { display: none !important; }'), 'hidden vence o display:flex');
  assert.ok(app.includes("$('find-close').onclick = closeFind"), 'X fecha');
  assert.ok(app.includes("if (e.key === 'Escape') closeFind();"), 'Esc no campo fecha');
  assert.ok(app.includes("else if (k === 'escape') closeFind();"), 'Esc na página fecha');
  assert.ok(app.includes("$('find-row').hidden = true; $('find-count').textContent = '';"), 'fecha e limpa contador');
  assert.ok(main.includes("stopFindInPage('clearSelection')"), 'limpa destaque');
  assert.ok(main.includes("k === 'escape' && findOpen"), 'motor só captura Esc com busca aberta');
  assert.equal((app.match(/hidden = false/g) || []).length >= 1, true);
  assert.ok(app.includes("mod && k === 'f'"), 'abre com Ctrl+F');
});
console.log(`\nTotal com buscar na página: ${n} testes passaram`);

check('UA Chrome atual: sem Electron/Orion, versão do motor, por plataforma', () => {
  const { chromeUserAgent, chromeClientHints, chromeMajor } =
    createRequire(import.meta.url)('../src/main/lib.js');
  const win = chromeUserAgent({ platform: 'win32', arch: 'x64', chromeVersion: '144.0.7559.59' });
  assert.equal(win, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
    + '(KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36');
  assert.ok(!/Electron|Orion/.test(win), 'sem tokens que disparam "Use o Chrome"');
  assert.ok(chromeUserAgent({ platform: 'linux', arch: 'x64', chromeVersion: '140.1' })
    .includes('(X11; Linux x86_64)'));
  assert.ok(chromeUserAgent({ platform: 'linux', arch: 'arm64', chromeVersion: '140.1' })
    .includes('(X11; Linux aarch64)'));
  assert.ok(chromeUserAgent({ platform: 'darwin', arch: 'arm64', chromeVersion: '140.1' })
    .includes('(Macintosh; Intel Mac OS X 10_15_7)'));
  assert.equal(chromeMajor(''), '131'); // fallback sem versão do motor
  const hints = chromeClientHints('144.0.7559.59');
  assert.ok(hints['sec-ch-ua'].includes('"Google Chrome";v="144"'));
  assert.ok(hints['sec-ch-ua-full-version-list'].includes('"Google Chrome";v="144.0.0.0"'));
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  assert.ok(main.includes('app.userAgentFallback = CHROME_UA'), 'fallback global');
  assert.ok(main.includes('applyChromeIdentity(ses)'), 'UA na sessão do perfil');
  assert.ok(main.includes('wc.setUserAgent(CHROME_UA)'), 'UA na aba antes da carga');
  assert.ok(main.includes('alignClientHints(ses)'), 'client hints alinhados');
});

check('layout: sem painel/gaveta a página encosta na direita (sem faixa escura)', () => {
  for (const width of [1920, 1280, 900, 760]) {
    const b = computeLayout({ width, height: 900, chromeH: 149, contentLeft: 76 });
    assert.equal(b.tab.x + b.tab.width, width, 'largura ' + width);
    assert.equal(b.panel, null); assert.equal(b.drawer, null);
  }
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  assert.ok(main.includes('if (!pv || pv.webContents.isDestroyed()) openPanelId = null'),
    'painel sem view viva não reserva faixa');
  assert.ok(main.includes("for (const ev of ['maximize', 'unmaximize', 'restore'"),
    'relayout ao maximizar/restaurar');
  assert.ok(main.includes('scheduleLayout()'), 'relayout no tick seguinte');
});

check('modal de perfil: view no topo, claro, cancelar/concluir restaura', () => {
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const preload = fs.readFileSync(new URL('../src/main/preload.js', import.meta.url), 'utf8');
  assert.ok(main.includes("openModalView('profile'"), 'modal em view própria');
  assert.ok(main.includes('modalView.setBounds({ x: 0, y: 0, width: w, height: h })'),
    'modal cobre a janela inteira, no topo');
  assert.ok(main.includes('function closeModalView()'), 'fechar remove a view');
  assert.ok(main.includes("on('ui:close-modal'"), 'IPC de fechar');
  assert.ok(preload.includes('openProfileModal'), 'ponte do modal');
  assert.ok(app.includes('window.orion.openProfileModal(profile ? profile.id : null)'),
    '+ Perfil abre o modal do topo, não o escondido atrás da página');
  assert.ok(app.includes("if (modalMode) window.orion.closeModal()"),
    'cancelar/concluir fecha e restaura');
  assert.ok(app.includes("if (e.target === $('modal')) closeModal()"), 'clique fora cancela');
  assert.ok(css.includes('body.modal-mode #modal'), 'fundo translúcido no modo modal');
  assert.ok(main.includes("openModalView('profile', {})"), 'smoke abre o modal de perfil');
  assert.ok(main.includes("modal=' + (modalOk ? 'ok'"), 'smoke confere o modal');
});
check('cabeçalho: perfis, abas em largura toda e endereço em linhas separadas', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const iProf = html.indexOf('id="profiles-row"'), iTabs = html.indexOf('id="tabs-row"'),
    iNav = html.indexOf('id="nav-row"'), iAddr = html.indexOf('id="address"');
  assert.ok(iProf > -1 && iProf < iTabs && iTabs < iNav && iNav < iAddr,
    'ordem: perfis, abas, navegação/endereço');
  const tabsRow = html.slice(iTabs, iNav);
  assert.ok(tabsRow.includes('id="tabs"') && tabsRow.includes('id="add-tab"')
    && tabsRow.indexOf('id="tabs"') < tabsRow.indexOf('id="add-tab"'),
    'botão + no fim da linha de abas');
  assert.ok(!html.slice(iNav).includes('id="tabs"'), 'abas fora da linha do endereço');
  assert.ok(/#tabs \{[^}]*overflow: hidden/.test(css), 'sem scrollbar nas abas');
  assert.ok(/#tabs \{[^}]*flex: 1 1 auto/.test(css), 'abas ocupam a largura toda');
  assert.ok(/\.tab \{[^}]*min-width: 72px/.test(css), 'aba encolhe até mínimo legível');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  assert.ok(main.includes("cabecalho=' + (headOk"), 'smoke confere o cabeçalho');
});
check('menus Arquivo e Ajuda visíveis no cabeçalho, só itens que funcionam', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const preload = fs.readFileSync(new URL('../src/main/preload.js', import.meta.url), 'utf8');
  const prof = html.slice(html.indexOf('id="profiles-row"'), html.indexOf('id="tabs-row"'));
  assert.ok(prof.includes('id="file-menu-btn"') && prof.includes('>Arquivo</button>'), 'botão Arquivo no cabeçalho');
  assert.ok(prof.includes('id="help-menu-btn"') && prof.includes('>Ajuda</button>'), 'botão Ajuda no cabeçalho');
  for (const label of ['Nova aba (perfil da aba atual)', 'Nova janela', 'Abrir arquivo…',
    'Salvar página…', 'Imprimir…', 'Configurações do perfil', 'Sair'])
    assert.ok(app.includes(label), 'Arquivo: ' + label);
  for (const label of ['Sobre o Orion Navegador (v', 'Verificar atualizações', 'Atualizar agora',
    'Atalhos de teclado', 'Relatar um problema…'])
    assert.ok(app.includes(label), 'Ajuda: ' + label);
  for (const ch of ['app:open-file', 'app:save-page', 'app:quit', 'app:shortcuts', 'app:report-problem'])
    assert.ok(main.includes("on('" + ch + "'"), 'IPC real: ' + ch);
  for (const fn of ['openFile', 'savePage', 'quit', 'shortcuts', 'reportProblem'])
    assert.ok(preload.includes(fn), 'ponte: ' + fn);
  assert.ok(app.includes("toggleMenu('file')") && app.includes("toggleMenu('help')")
    && app.includes("toggleMenu('main')"), '☰ continua funcionando');
  assert.ok(main.includes("{ label: 'Arquivo'") && main.includes("{ label: 'Ajuda'"),
    'menus nativos equivalentes mantidos');
});
check('extensões num lugar só: sem botão Loja, gaveta com todas as opções', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  assert.ok(!html.includes('id="store-btn"'), 'sem botão Loja na barra');
  assert.ok(!app.includes("$('store-btn')"), 'sem handler do botão Loja');
  assert.ok(!css.includes('#store-btn'), 'sem CSS do botão Loja');
  assert.ok(html.includes('data-drawer="extensions"'), 'Extensões na barra lateral');
  // Gaveta reúne todas as opções
  for (const label of ['🛒 Abrir a Chrome Web Store', 'Instalar esta extensão',
    'URL ou ID da extensão na Chrome Web Store', 'Arquivo .crx/.zip', 'Remover',
    'Tudo de extensões fica aqui'])
    assert.ok(app.includes(label), 'gaveta: ' + label);
  assert.ok(app.includes('window.orion.openExtensionStore()'), 'abrir loja pela gaveta');
  assert.ok(app.includes('window.orion.installCurrentExtension()'), 'instalar da página atual');
  assert.ok(app.includes('window.orion.installExtensionStore(input.value)'), 'colar URL/ID');
  assert.ok(app.includes('window.orion.installExtensionFile()'), 'arquivo .crx/.zip');
  assert.ok(app.includes('window.orion.removeExtension(x.id)'), 'listar/remover');
  // Menus apontam para a mesma gaveta, sem caminho duplicado para a loja
  assert.equal((app.match(/item\('🧩 Extensões', openDrawer\('extensions'\)\)/g) || []).length, 1,
    'um único item Extensões nos menus do renderer');
  assert.ok(!app.includes("item('🛒 Loja de extensões'"), 'sem item Loja no menu Arquivo');
  assert.ok(main.includes("{ label: 'Extensões…', click: () => setDrawer('extensions') }"),
    'menu nativo Arquivo abre a mesma gaveta');
  assert.ok(!main.includes("label: 'Loja de extensões…'"), 'sem item Loja no menu nativo');
  // Faixa "Instalar no Orion" mantida
  assert.ok(html.includes('id="store-banner"'), 'faixa mantida no cabeçalho');
  assert.ok(app.includes("'Instalar no Orion'"), 'faixa Instalar no Orion mantida');
});
console.log(`\nTotal com UA/layout/modal/cabeçalho/menus/extensões: ${n} testes passaram`);
