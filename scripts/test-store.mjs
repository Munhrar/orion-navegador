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
    { name: 'OrionNavegador-Setup-0.3.0.exe', browser_download_url: 'u1', digest: 'sha256:' + 'a'.repeat(64) },
    { name: 'OrionNavegador-0.3.0.AppImage', browser_download_url: 'u2' },
  ];
  assert.equal(pickAsset(assets, 'win32', '0.3.0', 'nsis').name.endsWith('.exe'), true);
  assert.equal(pickAsset(assets, 'linux', '0.3.0', 'appimage').name.endsWith('.AppImage'), true);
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
  // Fundo único: qualquer aba/painel interno mesma cor sólida, sem diferença/faixa
  assert.ok(nt.includes('background: #171221;'));
  assert.ok(nt.includes('background: #f4f1fb;'));
  for (const f of ['panel-reserved.html', 'panel-offline.html', 'error.html']) {
    const p = fs.readFileSync(new URL('../src/renderer/' + f, import.meta.url), 'utf8');
    assert.ok(p.includes('background:#171221') || p.includes('background: #171221;'), f + ' sem fundo único Orion');
    assert.ok(!p.includes('radial-gradient'), f + ' com gradiente que cria faixa');
    assert.ok(!p.includes('#17102b'), f + ' com cor de fundo divergente');
  }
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
  assert.ok(main.includes('alignClientHints(ses, profile)'), 'client hints alinhados (+ privacidade do perfil)');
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
  assert.ok(app.includes('window.orion.openProfileModal(profile ? profile.id : null, action)'),
    '+ Perfil abre o modal do topo, não o escondido atrás da página');
  assert.ok(app.includes("if (modalMode) window.orion.closeModal(modalMode)"),
    'cancelar/concluir fecha e restaura');
  assert.ok(app.includes("if (e.target === $('modal')) closeModal()"), 'clique fora cancela');
  assert.ok(css.includes('body.modal-mode #modal'), 'fundo translúcido no modo modal');
  assert.ok(main.includes("openModalView('profile', {})"), 'smoke abre o modal de perfil');
  assert.ok(main.includes("modal=' + (modalOk ? 'ok'"), 'smoke confere o modal');
});
check('cabeçalho compacto: perfis+abas na mesma linha, endereço logo abaixo, só … ao lado', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const iProf = html.indexOf('id="profiles-row"'), iNav = html.indexOf('id="nav-row"');
  const topRow = html.slice(iProf, iNav), navRow = html.slice(iNav, html.indexOf('id="store-banner"'));
  assert.ok(topRow.includes('id="profiles"') && topRow.includes('id="tabs"')
    && topRow.includes('id="add-tab"'), 'perfis, abas e + na mesma linha');
  assert.ok(!html.includes('id="tabs-row"'), 'sem linha separada de abas (espaço vazio some)');
  assert.ok(!html.includes('id="brand"') && !topRow.includes('icon.png'),
    'sem logo/nome Orion na barra (já está na barra de título)');
  assert.ok(!html.includes('id="add-profile"') && !html.includes('id="add-group"'),
    '+ Perfil e Grupo saíram da barra (menu … > Perfil)');
  assert.deepEqual([...navRow.matchAll(/id="([^"]+)"/g)].map(m => m[1]),
    ['nav-row', 'back', 'forward', 'reload', 'address', 'main-menu-btn'],
    'ao lado do endereço, só o …');
  assert.ok(!html.includes('id="star"') && !html.includes('id="zoom-'),
    'favorito/zoom fora da barra (menu … > Página)');
  assert.ok(/#tabs \{[^}]*overflow-x: auto/.test(css) && css.includes('#tabs::-webkit-scrollbar'),
    'abas roláveis sem scrollbar visível');
  assert.ok(/#profiles \{[^}]*max-width: 42%/.test(css), 'perfis não espremem as abas');
  assert.ok(/\.tab \{[^}]*min-width: 72px/.test(css), 'aba encolhe até mínimo legível');
  assert.ok(css.includes('padding: 6px 10px 6px 52px'), 'cabeçalho compacto');
  assert.ok(main.includes("cabecalho=' + (headOk"), 'smoke confere o cabeçalho');
  assert.ok(main.includes('mesmaLinha') && main.includes('soMenu') && main.includes('semMarca'),
    'smoke confere mesma linha, só … e sem marca');
  // Painéis Orion: menores, mais para cima, só ícone, sem texto
  assert.ok(!app.includes('panel-label') && app.includes('PANEL_SVG[p.id]'),
    'painel só com ícone Orion (SVG da marca), sem letra/emoji');
  assert.ok(css.includes('#sidebar { position: fixed; left: 0; top: 0; bottom: 0; width: 44px'),
    'lateral estreita estilo Brave');
  assert.ok(/\.panel-btn, #toolbar button \{ width: 34px; height: 34px/.test(css),
    'botão de painel menor (34x34)');
  assert.ok(css.includes('padding: 8px 5px'), 'ícones empilhados no topo da lateral');
  assert.ok(main.includes('const SIDEBAR_W = 44;'), 'layout usa a lateral estreita');
});
check('menu … no cabeçalho (sem Arquivo/Ajuda), só itens que funcionam', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const preload = fs.readFileSync(new URL('../src/main/preload.js', import.meta.url), 'utf8');
  const prof = html.slice(html.indexOf('id="profiles-row"'), html.indexOf('id="tabs-row"'));
  assert.ok(!html.includes('file-menu-btn') && !html.includes('help-menu-btn'),
    'sem botões Arquivo/Ajuda no cabeçalho');
  assert.ok(html.includes('id="main-menu-btn"') && html.includes('>…</button>'),
    'botão … (três pontinhos) no cabeçalho');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  assert.ok(/#main-menu-btn \{[^}]*width: 34px; height: 34px; min-width: 34px; min-height: 34px;[^}]*padding: 0;/.test(css),
    'botão … 34×34, proporcional aos demais botões da barra (não gigante)');
  for (const label of ['Nova guia', 'Nova janela', 'Nova janela privativa', '★ Favoritos',
    '🕘 Histórico', '⬇ Downloads', '🧩 Extensões',
    'Excluir dados de navegação', 'Imprimir…', 'Traduzir esta página', 'Tela dividida',
    'Captura de tela', 'Localizar na página', 'Configurações',
    'Fechar o Orion', 'Abrir arquivo…', 'Salvar página…',
    'Novo perfil (sem limite)', 'Novo grupo de abas', 'Favoritar esta página'])
    assert.ok(app.includes(label), 'menu …: ' + label);
  assert.ok(!app.includes("item('Senhas'"), 'sem Senhas: ainda não há gerenciador');
  for (const ch of ['app:open-file', 'app:save-page', 'app:quit', 'app:shortcuts', 'app:report-problem',
    'app:new-window', 'app:new-private-window', 'app:clear-data', 'app:translate',
    'app:split', 'app:screenshot', 'app:find'])
    assert.ok(main.includes("on('" + ch + "'"), 'IPC real: ' + ch);
  for (const fn of ['openFile', 'savePage', 'quit', 'shortcuts', 'reportProblem', 'newWindow', 'newPrivateWindow', 'clearBrowsingData', 'translatePage', 'splitTab', 'screenshot', 'openFind'])
    assert.ok(preload.includes(fn), 'ponte: ' + fn);
  assert.ok(app.includes("toggleMenu('main')"), '… abre o menu');
  assert.ok(!html.includes('id="toolbar"'), 'sem duplicar favoritos/histórico/downloads/extensões/config na lateral');
  assert.ok(main.includes('setMenuBarVisibility(false)'),
    'menu nativo escondido: só o … no cabeçalho');
});
check('menu … por categorias: cada item na categoria certa, sem duplicar', () => {
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const menu = app.slice(app.indexOf("['Guias e janelas', ["), app.indexOf('const first =', app.indexOf("['Guias e janelas', [")));
  const cats = [...menu.matchAll(/\['([^']+)', \[/g)].map(m => m[1]);
  assert.deepEqual(cats, ['Guias e janelas', 'Perfil', 'Página', 'Ferramentas', 'Configurações', 'Ajuda'],
    'categorias na ordem');
  const seg = (a, b) => menu.slice(menu.indexOf("['" + a + "', ["), b ? menu.indexOf("['" + b + "', [") : undefined);
  const guias = seg('Guias e janelas', 'Perfil'), perfil = seg('Perfil', 'Página'),
    pagina = seg('Página', 'Ferramentas'), ferr = seg('Ferramentas', 'Configurações'),
    conf = seg('Configurações', 'Ajuda'), ajuda = seg('Ajuda', null);
  for (const t of ['Nova guia', 'Nova janela privativa', 'Guias verticais', 'Tela dividida', 'Fechar o Orion'])
    assert.ok(guias.includes(t), 'Guias e janelas: ' + t);
  for (const t of ['Novo perfil (sem limite)', 'Reabrir perfil: ', 'Nova guia em: ', 'Novo grupo de abas'])
    assert.ok(perfil.includes(t), 'Perfil: ' + t);
  for (const t of ['Favoritar esta página', 'zoomRow', 'Imprimir…', 'Traduzir esta página',
    'Captura de tela', 'Localizar na página', 'Salvar página…'])
    assert.ok(pagina.includes(t), 'Página: ' + t);
  for (const t of ['★ Favoritos', '🕘 Histórico', '⬇ Downloads', '🧩 Extensões',
    'Abrir arquivo…', 'Excluir dados de navegação'])
    assert.ok(ferr.includes(t), 'Ferramentas: ' + t);
  assert.ok(conf.includes("['Configurações', [], () => window.orion.openDrawer('settings')"), 'Configurações é ação direta, sem submenu');
  for (const t of ['Sobre o Orion Navegador', 'Verificar atualizações', 'Atualizar agora',
    'Atalhos de teclado', 'Relatar um problema…'])
    assert.ok(ajuda.includes(t), 'Ajuda: ' + t);
  assert.ok(!menu.includes('el(\'hr\')'), 'sem item solto separado por linha: tudo em categoria');
  const labels = [...menu.matchAll(/item\('([^']+)'/g)].map(m => m[1]);
  assert.equal(new Set(labels).size, labels.length, 'nenhum item duplicado no menu');
  assert.ok(app.includes("if (modalMode !== 'group') { window.orion.openGroupModal"),
    'Novo grupo pelo menu abre a view do grupo (não a que está fechando)');
  // Regressão 0.3.7: item do menu fechava a view ANTES da ação; o IPC da
  // ação (Configurações etc.) saía de remetente destruído e era rejeitado.
  assert.ok(app.includes('b.onclick = () => { fn(); close(); }'),
    'item do menu … executa a ação antes de fechar a view');
  assert.ok(!app.includes('close(); fn();'), 'nunca fechar o menu antes da ação');
  assert.ok(app.includes("b.onclick = action ? () => { action(); close(); }"),
    'clicar em Configurações abre direto a tela cheia');
  assert.ok(!app.includes("item('⚙ Configurações'"), 'sem submenu de um item só');
  assert.ok(app.includes("window.orion.closeModal('menu')"),
    'fechar o menu não fecha as Configurações recém-abertas');
});
check('extensões num lugar só: sem botão Loja, gaveta com todas as opções', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  assert.ok(!html.includes('id="store-btn"'), 'sem botão Loja na barra');
  assert.ok(!app.includes("$('store-btn')"), 'sem handler do botão Loja');
  assert.ok(!css.includes('#store-btn'), 'sem CSS do botão Loja');
  assert.ok(!html.includes('data-drawer='), 'gavetas só pelo menu …, sem duplicar na lateral');
  // Gaveta reúne todas as opções
  for (const label of ['Abrir a Chrome Web Store', 'Pesquisar extensão na Chrome Web Store', 'Instalar esta extensão',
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
    'Extensões uma vez só, no menu …');
  assert.ok(!app.includes("item('🛒 Loja de extensões'"), 'sem item Loja duplicado');
  assert.ok(main.includes("{ label: 'Extensões…', click: () => setDrawer('extensions') }"),
    'menu nativo Arquivo abre a mesma gaveta');
  assert.ok(!main.includes("label: 'Loja de extensões…'"), 'sem item Loja no menu nativo');
  // Faixa "Instalar no Orion" mantida
  assert.ok(html.includes('id="store-banner"'), 'faixa mantida no cabeçalho');
  assert.ok(app.includes("'Instalar no Orion'"), 'faixa Instalar no Orion mantida');
});
check('nome de perfil único: criar/renomear numera, antigos duplicados renomeiam na abertura', () => {
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-test3-'));
  const file3 = path.join(dir3, 'estado.json');
  const u = new Store(file3); // Principal
  assert.equal(u.addProfile('1').name, '1');
  assert.equal(u.addProfile('2').name, '2');
  assert.equal(u.addProfile('2').name, '3'); // 2 já existe -> próximo livre
  assert.equal(u.addProfile('2').name, '4'); // 2 e 3 existem
  assert.equal(u.addProfile('Muse 2').name, 'Muse 2');
  assert.equal(u.addProfile('  Muse   2 ').name, 'Muse 3');
  assert.equal(u.addProfile('Novo perfil').name, 'Novo perfil');
  assert.equal(u.addProfile('Novo perfil').name, 'Novo perfil (2)');
  assert.equal(u.addProfile('novo PERFIL').name, 'novo PERFIL (3)');
  assert.deepEqual(u.profileNameCheck('2'), { name: '2', suggested: '5', duplicate: true });
  const one = u.state.profiles.find(p => p.name === '1');
  assert.equal(u.profileNameCheck('1', one.id).duplicate, false); // ele mesmo não conflita
  assert.equal(u.renameProfile(one.id, '2').name, '5'); // renomear p/ existente numera
  assert.equal(u.renameProfile(one.id, '5').name, '5'); // manter o próprio nome
  assert.equal(new Set(u.state.profiles.map(p => p.name.toLowerCase())).size,
    u.state.profiles.length, 'nenhum nome duplicado novo');
  // Estado antigo com duplicados: renomeia na abertura, nada é apagado
  const legacy = JSON.parse(fs.readFileSync(file3, 'utf8'));
  legacy.profiles[1].name = '2'; legacy.profiles[2].name = '2';
  const legacyIds = legacy.profiles.map(p => p.id);
  fs.writeFileSync(file3, JSON.stringify(legacy));
  const back = new Store(file3);
  assert.equal(back.state.profiles.length, legacy.profiles.length);
  assert.deepEqual(back.state.profiles.map(p => p.id), legacyIds, 'ninguém apagado');
  assert.equal(back.state.profiles.filter(p => p.name === '2').length, 1,
    'duplicado antigo renomeado já na abertura');
  assert.equal(new Set(back.state.profiles.map(p => p.name.toLowerCase())).size,
    back.state.profiles.length, 'todos os nomes únicos ao abrir');
  assert.equal(back.addProfile('2').name, '6', 'novo não vira outro duplicado');
  fs.rmSync(dir3, { recursive: true, force: true });
  // Formulário avisa antes de salvar, com o nome que será usado
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const preload = fs.readFileSync(new URL('../src/main/preload.js', import.meta.url), 'utf8');
  assert.ok(html.includes('id="modal-name-note"'), 'aviso no formulário de perfil');
  assert.ok(app.includes('window.orion.checkProfileName(desired, id)'), 'formulário confere o nome');
  assert.ok(app.includes('Já existe um perfil chamado'), 'aviso claro de duplicado');
  assert.ok(app.includes('Ao salvar, este será'), 'aviso mostra o nome numerado');
  assert.ok(main.includes("on('profile:name-check'"), 'IPC de conferência');
  assert.ok(preload.includes('checkProfileName'), 'ponte de conferência');
});
check('× em aba fecha aba; × em perfil FECHA perfil; excluir é separado e confirma', () => {
  const dir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-test4-'));
  const file4 = path.join(dir4, 'estado.json');
  const d = new Store(file4); // Principal (único)
  const principal = d.state.profiles[0];
  assert.equal(d.deleteProfile(principal.id), null, 'último perfil não exclui');
  assert.equal(d.state.profiles.length, 1);
  assert.equal(d.profile(principal.id).name, 'Principal');
  const dois = d.addProfile('2');
  const tres = d.addProfile('3');
  const abaDois = dois.tabs[0].id, abaTres = tres.tabs[0].id;
  d.setActiveProfile(dois.id);
  assert.equal(d.deleteProfile(dois.id).id, dois.id);
  assert.deepEqual(d.state.profiles.map(p => p.name), ['Principal', '3'],
    'só o perfil excluído some da barra');
  assert.ok(d.profile(tres.id), 'outro perfil preservado');
  assert.ok(d.allTabs().some(x => x.tab.id === abaTres), 'aba do outro perfil preservada');
  assert.ok(!d.allTabs().some(x => x.tab.id === abaDois), 'abas do excluído somem');
  assert.ok(d.activeProfile() && d.activeProfile().id !== dois.id, 'ativo válido após excluir');
  assert.equal(d.deleteProfile(tres.id).id, tres.id);
  assert.equal(d.deleteProfile(principal.id), null, 'de novo: manter um perfil');
  assert.equal(d.state.profiles.length, 1);
  // Fechar != excluir: sai da barra, dados ficam, reabre depois
  const fechado = d.addProfile('Fechável');
  d.addHistory(fechado.id, 'https://exemplo.com/', 'Exemplo');
  d.setActiveProfile(fechado.id);
  assert.equal(d.closeProfile(fechado.id).id, fechado.id);
  assert.equal(d.profile(fechado.id).open, false, 'fechado fora da barra');
  assert.ok(!d.openTabs().some(x => x.profile.id === fechado.id), 'abas do fechado somem da barra');
  assert.equal(d.profile(fechado.id).history.length, 1, 'dados preservados ao fechar');
  assert.notEqual(d.activeProfile().id, fechado.id, 'ativo troca ao fechar o ativo');
  assert.equal(d.reopenProfile(fechado.id).open, true, 'reabre depois');
  assert.ok(d.openTabs().some(x => x.profile.id === fechado.id), 'abas voltam ao reabrir');
  assert.equal(new Store(file4).profile(fechado.id).open, true, 'aberto/fechado persiste');
  fs.rmSync(dir4, { recursive: true, force: true });
  // Interface: × visível na aba e no perfil, sem confundir os dois
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const preload = fs.readFileSync(new URL('../src/main/preload.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes("el('button', 'close', '×')"), '× visível em cada aba');
  assert.ok(app.includes("close.title = s.tabs.length <= 1 ? 'Fechar aba e o Orion' : 'Fechar aba'"), '× da aba fecha a aba');
  assert.ok(app.includes('window.orion.closeTab(t.id)'), '× da aba chama fechar aba');
  assert.ok(app.includes("el('button', 'profile-close', '×')"), '× visível em cada perfil');
  assert.ok(app.includes("'Fechar perfil ' + p.name"), '× do perfil fecha o perfil');
  assert.ok(app.includes('window.orion.closeProfile(p.id)'), '× do perfil chama fechar, não excluir');
  assert.ok(!app.includes("closeProfile.onclick = (e) => { e.stopPropagation();\n      window.orion.openProfileModal(p.id, 'delete')"),
    '× do perfil NÃO abre exclusão');
  assert.ok(app.includes('O × fecha este perfil (preserva login e dados'),
    'não confunde fechar com excluir');
  assert.ok(main.includes("'Fechar perfil (preserva login e dados)'"), 'menu do perfil tem Fechar');
  assert.ok(preload.includes('closeProfile') && preload.includes('reopenProfile'), 'pontes fechar/reabrir');
  assert.ok(css.includes('.profile .profile-close'), '× do perfil estilizado/visível');
  assert.ok(css.includes('.tab .close:hover'), '× da aba visível com hover');
  // Confirmação explica o que apaga e que os outros ficam
  assert.ok(app.includes('Excluir perfil “'), 'confirmação nomeia o perfil');
  assert.ok(app.includes('apaga login, cookies, histórico'), 'confirmação lista os dados apagados');
  assert.ok(app.includes('Os outros perfis não são'), 'confirmação preserva os outros');
  assert.ok(html.includes('Os outros perfis não são apagados'), 'aviso no modal');
  assert.ok(app.includes('window.orion.deleteProfile(editingId)'), 'confirmar exclui de verdade');
  // Último perfil: aviso claro e trava em todas as camadas
  assert.ok(app.includes('É preciso manter um perfil'), 'aviso de manter um perfil');
  assert.ok(app.includes('o Orion continua aberto'), '× do perfil não fecha o Orion');
  assert.ok(app.includes('editingProfileCount <= 1'), 'modal trava o último perfil');
  assert.ok(main.includes('store.state.profiles.length <= 1'), 'IPC trava o último perfil');
  assert.ok(main.includes("'Excluir perfil…'"), 'menu do perfil tem Excluir perfil');
  assert.ok(main.includes("'Editar perfil…'"), 'menu do perfil tem Editar perfil');
  assert.ok(preload.includes('openProfileModal: (id, action)'), 'ponte leva a ação do modal');
});
console.log(`\nTotal com UA/layout/modal/cabeçalho/menus/extensões/nomes únicos/fechar perfil: ${n} testes passaram`);


// --- Auditoria profunda (antes de enviar) ---
check('auditoria: URL digitada não vira esquema perigoso; localhost funciona', () => {
  assert.ok(normalizeUrl('data:text/html,<script>1</script>').startsWith('https://duckduckgo.com/'));
  assert.ok(normalizeUrl('javascript:alert(1)').startsWith('https://duckduckgo.com/'));
  assert.ok(normalizeUrl('file:///etc/passwd').startsWith('https://duckduckgo.com/'));
  assert.equal(normalizeUrl('localhost:8973'), 'http://localhost:8973');
  assert.equal(normalizeUrl('127.0.0.1:8080/x'), 'http://127.0.0.1:8080/x');
});
check('auditoria: ID de extensão só da loja ou puro', () => {
  const { parseExtensionId } = createRequire(import.meta.url)('../src/main/lib.js');
  const id = 'a'.repeat(32);
  assert.equal(parseExtensionId(id), id);
  assert.equal(parseExtensionId('https://chromewebstore.google.com/detail/nome/' + id), id);
  assert.equal(parseExtensionId('https://evil.example/' + id), null);
  assert.equal(parseExtensionId('texto com ' + id + ' no meio'), null);
});
check('auditoria: download em andamento ao abrir vira interrompido; aba duplicada some', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-audit-'));
  const f = path.join(d, 'estado.json');
  const st = new Store(f); st.save();
  const tabId = st.state.profiles[0].tabs[0].id;
  const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
  raw.profiles.push({ ...raw.profiles[0], id: 'outro', tabs: raw.profiles[0].tabs });
  raw.downloads = [{ id: 'd1', name: 'x.zip', path: '/tmp/x.zip', state: 'progressing', total: 10, received: 5 }];
  fs.writeFileSync(f, JSON.stringify(raw));
  const st2 = new Store(f);
  assert.equal(st2.state.downloads[0].state, 'interrupted');
  assert.equal(st2.allTabs().filter(x => x.tab.id === tabId).length, 1);
  fs.writeFileSync(f, '{quebrado');
  new Store(f);
  assert.ok(fs.readdirSync(d).some(x => x.includes('.corrompido-')), 'backup do estado corrompido');
  fs.rmSync(d, { recursive: true, force: true });
});
check('auditoria: updater exige asset exato, resultado e sem reabertura dupla', () => {
  const { installKind, expectedAssetName } = createRequire(import.meta.url)('../src/main/updater.js');
  assert.equal(expectedAssetName('0.3.4', 'win32', 'msi'), 'OrionNavegador-Setup-0.3.4.msi');
  assert.equal(installKind({ platform: 'linux', appImagePath: null }), 'deb');
  assert.equal(installKind({ platform: 'linux', appImagePath: '/x.AppImage' }), 'appimage');
  assert.equal(installKind({ platform: 'win32', exePath: 'C:\\Program Files\\Orion Navegador\\Orion Navegador.exe' }), 'msi');
  const win = buildInstallScript({ platform: 'win32', version: '0.3.4',
    installer: 'C:\\Users\\José\\updates\\OrionNavegador-Setup-0.3.4.exe',
    exePath: 'C:\\Users\\José\\Orion.exe', pid: 7 });
  assert.ok(win.includes('resultado.json') && win.includes('if ($ok)'));
  assert.ok(!win.includes('\nRemove-Item'), 'não apaga instalador em falha');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.build.nsis.runAfterFinish, false, 'launcher reabre; instalador não duplica');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  assert.ok(main.includes('requestSingleInstanceLock'), 'instância única');
  assert.ok(main.includes('updateCycleRunning'), 'ciclo de atualização sem concorrência');
  assert.ok(main.includes('downloadedInstaller.version !== info.latest'), 'instalador amarrado à versão');
  assert.ok(main.includes('consumeUpdateResult'), 'falha de instalação registrada');
});
check('updater MSI: caminho com espaço vai entre aspas (não abre ajuda do msiexec)', () => {
  const msi = buildInstallScript({ platform: 'win32', version: '0.3.6',
    installer: 'C:\\Users\\danie\\AppData\\Roaming\\Orion Navegador\\updates\\OrionNavegador-Setup-0.3.6.msi',
    exePath: 'C:\\Program Files\\Orion Navegador\\Orion Navegador.exe', pid: 7 });
  assert.ok(msi.includes(`('/i "' + 'C:\\Users\\danie\\AppData\\Roaming\\Orion Navegador\\updates\\OrionNavegador-Setup-0.3.6.msi' + '" /qn /norestart`),
    'msiexec recebe /i "<caminho com espaço>" /qn');
  assert.ok(!msi.includes(`-ArgumentList '/i',`), 'sem array sem aspas');
});
check('auditoria: interface — CSP de ícones, menu no topo, gaveta preserva digitação', () => {
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  assert.ok(html.includes('img-src') && html.includes('https:'), 'favicon/avatar https liberados na CSP');
  assert.ok(app.includes("window.orion.openMenu('main')"), 'menu abre em view no topo, não atrás da página');
  assert.ok(main.includes("openModalView('menu'"), 'menu na view do topo');
  assert.ok(app.includes('savedInput'), 'gaveta preserva o que foi digitado');
  assert.ok(app.includes('bindPressAction') && app.includes("e.key === 'Enter' || e.key === ' '"), '×/✎ acionáveis por teclado');
  assert.ok(fs.existsSync(new URL('../src/renderer/error.html', import.meta.url)), 'página de erro existe');
  assert.ok(main.includes('did-fail-load'), 'falha de navegação mostra erro, não branco');
  assert.ok(main.includes('certificate-error'), 'certificado inválido pergunta');
});
console.log(`\nTotal com auditoria profunda: ${n} testes passaram`);


check('print do Daniel: Principal, 1, 2, 2, 3 — segundo 2 vira 4 na abertura, dados intactos', () => {
  const { duplicateProfileCleanup, isProfileEmpty, makeProfile } =
    createRequire(import.meta.url)('../src/main/store.js');
  // Estado igual ao print, com dados/login nos DOIS "2": era por isso que
  // nenhuma faixa aparecia (a limpeza só oferecia duplicado vazio).
  const mk = (name, url) => { const p = makeProfile(name);
    if (url) { p.tabs[0].url = url;
      p.history = [{ url, title: 'Muse', at: 1 }];
      p.bookmarks = [{ url, title: 'Muse', at: 1 }]; } return p; };
  const profiles = [mk('Principal'), mk('1', 'https://muse.ai/'),
    mk('2', 'https://muse.ai/'), mk('2', 'https://muse.ai/'), mk('3')];
  assert.deepEqual(duplicateProfileCleanup(profiles), [],
    'causa do print: com dados nos dois, a faixa nunca era oferecida');
  const dirP = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-print-'));
  const fileP = path.join(dirP, 'estado.json');
  fs.writeFileSync(fileP, JSON.stringify({ version: 4, profiles,
    activeProfileId: profiles[1].id,
    tabOrder: profiles.map(p => p.tabs[0].id), downloads: [], settings: {}, update: {} }));
  const opened = new Store(fileP);
  assert.deepEqual(opened.state.profiles.map(p => p.name),
    ['Principal', '1', '2', '4', '3'], 'segundo "2" vira "4" já na abertura');
  assert.deepEqual(opened.state.profiles.map(p => p.id),
    profiles.map(p => p.id), 'ids (sessão/login) preservados, ninguém apagado');
  const renamed = opened.state.profiles[3];
  assert.equal(renamed.tabs[0].url, 'https://muse.ai/', 'aba do renomeado intacta');
  assert.equal(renamed.history.length, 1, 'histórico intacto');
  assert.equal(renamed.bookmarks.length, 1, 'favoritos intactos');
  assert.deepEqual(opened.renamedProfiles,
    [{ id: profiles[3].id, from: '2', to: '4' }]);
  // Migração gravada em disco: reabrir já vem sem duplicado.
  const onDisk = JSON.parse(fs.readFileSync(fileP, 'utf8'));
  assert.deepEqual(onDisk.profiles.map(p => p.name),
    ['Principal', '1', '2', '4', '3'], 'estado em disco já corrigido');
  assert.deepEqual(new Store(fileP).state.profiles.map(p => p.name),
    ['Principal', '1', '2', '4', '3'], 'reabertura estável, sem renomear de novo');
  fs.rmSync(dirP, { recursive: true, force: true });
  // Rede de segurança da faixa (duplicado vazio) continua existindo.
  const doisVazio = makeProfile('2');
  const doisComLogin = mk('2', 'https://muse.ai/');
  const groups = duplicateProfileCleanup([doisVazio, doisComLogin]);
  assert.equal(groups[0].keepId, doisComLogin.id, 'mantém o 2 com dados/login');
  assert.deepEqual(groups[0].removeIds, [doisVazio.id], 'só o 2 vazio sai');
  assert.equal(isProfileEmpty(doisComLogin), false);
  // Origem fechada: submit travado, requestId idempotente, modal no topo.
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  assert.ok(app.includes('profileSubmitBusy'), 'clique duplo não cria dois perfis');
  assert.ok(app.includes('profileRequestId'), 'requestId por formulário');
  assert.ok(main.includes('profileAddRequests.has(rid)'), 'IPC idempotente');
  assert.ok(app.includes("window.orion.openProfileModal(null, 'edit')"), '+ Perfil abre modal no topo');
  assert.ok(main.includes('profileHasLogin'), 'login conferido antes de limpar');
  assert.ok(main.includes('isProfileEmpty(p) && !(await profileHasLogin(pid))'),
    'limpeza revalida vazio + sem login');
  // Se a faixa existir, ela aparece de verdade: no cabeçalho, empurrando a
  // view da página para baixo (syncChromeHeight), nunca atrás dela.
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  assert.ok(html.indexOf('id="dup-banner"') < html.indexOf('</header>'),
    'faixa dentro do cabeçalho, acima da página');
  const dupFn = app.slice(app.indexOf('function renderDupBanner'),
    app.indexOf('// Faixa "Instalar no Orion"'));
  assert.ok(dupFn.includes('box.hidden = false;\n  syncChromeHeight()'),
    'ao mostrar a faixa, a página desce junto');
  assert.ok(css.includes('#dup-banner[hidden] { display: none !important; }'),
    'hidden da faixa vence o display flex');
});
check('menus sem duplicar: só o … no cabeçalho, lateral só painéis Orion', () => {
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.equal((html.match(/id="main-menu-btn"/g) || []).length, 1);
  assert.ok(!html.includes('file-menu-btn') && !html.includes('help-menu-btn'));
  assert.ok(main.includes('setMenuBarVisibility(false)'), 'menu nativo não aparece duplicado');
  assert.ok(main.includes('autoHideMenuBar: true'), 'barra nativa escondida (só atalhos)');
  assert.ok(!app.includes('fileItems') && !app.includes('helpItems'),
    'sem menus Arquivo/Ajuda separados');
  assert.ok(!html.includes('id="toolbar"'), 'lateral sem duplicar o menu …');
});
console.log(`\nTotal com duplicados/menus: ${n} testes passaram`);

check('ao inicializar: nova guia / sessão anterior / sites personalizados', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-start-'));
  const file = path.join(dir, 'estado.json');
  const st = new Store(file);
  const a = st.state.profiles[0];
  st.addTab(a.id, 'https://exemplo.com/velha');
  const pin = st.addTab(a.id, 'https://exemplo.com/fixada'); pin.pinned = true; st.save();
  const fechado = st.addProfile('Fechado');
  st.addTab(fechado.id, 'https://exemplo.com/do-fechado');
  st.closeProfile(fechado.id); st.setActiveProfile(a.id);
  // sessão anterior: nada muda
  st.setStartup('session'); assert.equal(st.applyStartup(), false);
  assert.ok(st.profile(a.id).tabs.some(t => t.url.includes('/velha')), 'sessão restaura abas');
  // nova guia: troca não fixadas, mantém fixada e perfil fechado
  st.setStartup('newtab'); assert.equal(st.applyStartup(), true);
  assert.ok(st.profile(a.id).tabs.some(t => t.pinned), 'fixada preservada');
  assert.ok(!st.profile(a.id).tabs.some(t => t.url.includes('/velha')), 'aba da sessão sai');
  assert.ok(st.profile(a.id).tabs.some(t => t.url === 'about:blank'), 'nova guia abre');
  assert.ok(st.profile(fechado.id).tabs.some(t => t.url.includes('do-fechado')), 'fechado intacto');
  // sites personalizados: normaliza, deduplica e abre na ordem
  st.setStartup('custom', 'muse.ai\nhttps://www.google.com\nmuse.ai\njavascript:alert(1)');
  assert.deepEqual(st.state.settings.startupUrls,
    ['https://muse.ai', 'https://www.google.com'], 'sites limpos sem esquema perigoso');
  st.applyStartup();
  const urls = st.profile(a.id).tabs.filter(t => !t.pinned).map(t => t.url);
  assert.deepEqual(urls, ['https://muse.ai', 'https://www.google.com'], 'sites abrem ao inicializar');
  assert.equal(new Store(file).state.settings.startup, 'custom', 'escolha persiste');
  fs.rmSync(dir, { recursive: true, force: true });
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  for (const t of ['Ao inicializar', 'Abrir a página de nova guia',
    'Abas abertas da sessão anterior', 'Abrir sites personalizados',
    'Início, página inicial e nova guia', 'Navegador padrão', 'Acessibilidade',
    'Sistema e desempenho', 'Reabrir perfil: '])
    assert.ok(app.includes(t), 'Configurações tem: ' + t);
  assert.ok(!app.includes("'🔑 Senhas'") && !app.includes("'🌐 Idiomas'"),
    'sem seção que não funciona (Senhas/Idiomas fora)');
  assert.ok(html.includes('id="settings-page"'), 'tela de Configurações');
  assert.ok(css.includes('.settings-nav') && css.includes('grid-template-columns: 300px 1fr'),
    'menu lateral estilo referência');
  assert.ok(main.includes("openModalView('settings')"), 'Configurações em tela cheia');
  assert.ok(main.includes('store.applyStartup()'), 'startup aplicado ao abrir');
});
console.log('Total final com fechar/reabrir perfil + ao inicializar + Configurações: ok');

check('janela privativa: perfil efêmero some ao fechar e não restaura', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-priv-'));
  const file = path.join(dir, 'estado.json');
  const st = new Store(file);
  const priv = st.addPrivateProfile();
  assert.equal(priv.private, true);
  assert.equal(st.activeProfile().id, priv.id);
  const back = new Store(file);
  assert.ok(!back.profile(priv.id), 'privativo não volta na abertura');
  assert.ok(back.state.profiles.length >= 1, 'perfil normal continua');
  fs.rmSync(dir, { recursive: true, force: true });
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  assert.ok(main.includes("'privativo-' + id"), 'sessão privativa em memória, sem persist:');
});
console.log('Total final com menu … + privativa: ok');

check('fechar/excluir perfil nunca trava: limpeza com prazo, modal com watchdog e Esc', () => {
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  // Reproduz o travamento do print: clearStorageData/rmSync sem prazo
  // seguravam a exclusão e o modal nunca fechava.
  assert.ok(!main.includes('await ses.clearStorageData(); await ses.clearCache();'),
    'limpeza de sessão não é aguardada sem prazo');
  assert.ok(main.includes('comPrazo(ses.clearStorageData(), 2000)'), 'clearStorageData com timeout');
  assert.ok(!main.includes("fs.rmSync(path.join(app.getPath('userData'), 'Partitions'"),
    'rm síncrono não bloqueia o processo principal');
  assert.ok(main.includes('closeModalView(); // modal sai já'), 'modal fecha antes da limpeza');
  assert.ok(main.includes('modalWatchdog = setTimeout'), 'watchdog remove modal invisível/travado');
  assert.ok(main.includes("input.key === 'Escape'") && main.includes('before-input-event'),
    'Esc fecha o modal no processo principal');
  assert.ok(main.includes("on('ui:modal-ready'"), 'renderer confirma renderização');
  assert.ok(app.includes('window.orion.modalReady()'), 'modal confirma que apareceu');
  assert.ok(app.includes('.catch(() => { closeModal();'), 'excluir destrava mesmo com erro');
  // Fechar o perfil ATIVO (caso do print) troca o ativo e não trava o estado.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-fechar-'));
  const st = new Store(path.join(dir, 'estado.json'));
  const p1 = st.addProfile('1'); st.addProfile('3'); st.setActiveProfile(p1.id);
  assert.equal(st.closeProfile(p1.id).id, p1.id, 'fecha o perfil ativo');
  assert.notEqual(st.state.activeProfileId, p1.id, 'ativo passa para outro perfil aberto');
  assert.ok(st.openTabs().length >= 1, 'sempre sobra aba aberta');
  fs.rmSync(dir, { recursive: true, force: true });
});
console.log('Total final com anti-travamento fechar/excluir perfil: ok');

check('atalho duplicado: MSI/NSIS mesmo escopo+nome e limpeza do antigo', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  // Mesmo escopo (por usuário) e mesmo nome => mesmo .lnk, sobrescreve.
  assert.equal(pkg.build.msi.perMachine, false);
  assert.equal(pkg.build.nsis.perMachine, false);
  assert.equal(pkg.build.msi.shortcutName, 'Orion Navegador');
  assert.equal(pkg.build.nsis.shortcutName, pkg.build.msi.shortcutName);
  assert.equal(pkg.build.msi.createDesktopShortcut, 'always');
  assert.equal(pkg.build.nsis.createDesktopShortcut, 'always');
  // GUID do MSI é derivado deterministicamente do appId: appId nunca muda.
  assert.equal(pkg.build.appId, 'com.orion.navegador');
  const nsh = fs.readFileSync(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  assert.ok(nsh.includes('customInstall') && nsh.includes('SetShellVarContext all')
    && nsh.includes('Delete "$DESKTOP\\Orion Navegador.lnk"')
    && nsh.includes('SetShellVarContext current'), 'NSIS apaga o atalho público antigo');
  const { duplicateDesktopShortcuts } = createRequire(import.meta.url)('../src/main/lib.js');
  const base = { platform: 'win32', userDesktop: 'C:\\Users\\danie\\Desktop',
    publicDesktop: 'C:\\Users\\Public\\Desktop', exists: () => true };
  const both = ['C:\\Users\\Public\\Desktop\\Orion Navegador.lnk',
    'C:\\Users\\danie\\Desktop\\Orion Navegador.lnk'];
  assert.deepEqual(duplicateDesktopShortcuts({ ...base,
    exePath: 'C:\\Program Files\\Orion Navegador\\Orion Navegador.exe' }), both,
    'os dois saem; app recria um só');
  assert.deepEqual(duplicateDesktopShortcuts({ ...base,
    exePath: 'C:\\Users\\danie\\AppData\\Local\\Programs\\orion\\Orion Navegador.exe' }), both,
    'idem NSIS');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  assert.ok(main.includes('shell.writeShortcutLink'), 'app recria atalho único p/ o exe atual');
  assert.ok(nsh.includes('EnumRegKey') && nsh.includes('msiexec /x'),
    'NSIS desinstala registro MSI antigo');
  assert.deepEqual(duplicateDesktopShortcuts({ ...base, exePath: 'C:\\Program Files\\x.exe',
    exists: f => f.includes('Public') }), [], 'um só atalho: não mexe');
  assert.deepEqual(duplicateDesktopShortcuts({ ...base, platform: 'linux',
    exePath: '/usr/bin/orion' }), [], 'Linux: nada');
});

check('refino 0.3.9: submenu, × da aba, lateral Brave', () => {
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  assert.ok(app.includes("el('div', 'menu-cats')") && app.includes("el('div', 'menu-sub')")
    && app.includes('b.onmouseenter = () => showCat(i)'), 'categorias com submenu ao lado');
  assert.ok(css.includes('grid-template-columns: 190px 1fr'), 'submenu ao lado da categoria');
  assert.ok(app.includes("const b = el('div', 'tab'"), 'aba não é button arrastável');
  assert.ok(app.includes("const close = el('button', 'close', '×')")
    && app.includes('bindPressAction(close,'), '× da aba é botão de verdade e fecha');
  // 0.3.16: Merlin mantém marca própria; demais painéis = ícone oficial Orion.
  assert.ok(app.includes("merlin: '<svg"), 'Merlin mantém marca Merlin');
  assert.ok(!app.includes("pdf: '<svg") && !app.includes("curriculos: '<svg"),
    'pdf/currículos sem glifo próprio');
  assert.ok(app.includes("img.src = 'icon.png'"), 'demais painéis com identidade Orion oficial');
  const icon = fs.readFileSync(new URL('../src/renderer/icon.png', import.meta.url));
  const brand = fs.readFileSync(new URL('../brand/orion-navegador-icon-128.png', import.meta.url));
  assert.ok(icon.equals(brand), 'icon.png é o ícone oficial de brand/');
  assert.ok(app.includes('b.title = p.name'), 'tooltip com nome do painel mantido');
});

check('0.3.10: clique real no ×, última aba/perfil, atalho garantido, Configurações direto', () => {
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const preload = fs.readFileSync(new URL('../src/main/preload.js', import.meta.url), 'utf8');
  const nsh = fs.readFileSync(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  // Simula o gesto real numa aba arrastável: pointerdown -> mousedown ->
  // dragstart -> click. A ação tem que rodar UMA vez, já no apertar.
  const src = app.slice(app.indexOf('function bindPressAction'),
    app.indexOf('\n}\n', app.indexOf('function bindPressAction')) + 3);
  const bindPressAction = new Function(src + '; return bindPressAction;')();
  class FakeControl {
    constructor() { this.handlers = {}; this.draggable = true; }
    addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); }
    dispatch(type, button = 0) {
      const e = { button, prevented: false, stopped: false,
        preventDefault() { this.prevented = true; },
        stopPropagation() { this.stopped = true; } };
      for (const fn of this.handlers[type] || []) fn(e);
      return e;
    }
  }
  for (const gesto of [['pointerdown', 'mousedown', 'dragstart', 'click'],
                       ['mousedown', 'click'], ['click']]) {
    const ctl = new FakeControl(); let vezes = 0;
    bindPressAction(ctl, () => vezes++);
    assert.equal(ctl.draggable, false, '× nunca arrasta');
    for (const type of gesto) {
      const e = ctl.dispatch(type);
      assert.ok(e.prevented && e.stopped, type + ' não vaza para a aba/perfil pai');
    }
    assert.equal(vezes, 1, 'gesto ' + gesto.join('+') + ' fecha uma vez só');
  }
  const ctlK = new FakeControl(); let vezesK = 0;
  bindPressAction(ctlK, () => vezesK++);
  ctlK.dispatch('keydown'); // sem key: não dispara
  for (const fn of ctlK.handlers.keydown) fn({ key: 'Enter',
    preventDefault() {}, stopPropagation() {} });
  ctlK.dispatch('click');
  assert.equal(vezesK, 1, 'Enter fecha uma vez só');
  const ctlR = new FakeControl(); let vezesR = 0;
  bindPressAction(ctlR, () => vezesR++);
  ctlR.dispatch('pointerdown', 2); ctlR.dispatch('mousedown', 2);
  assert.equal(vezesR, 0, 'botão direito não fecha');
  assert.ok(app.includes('bindPressAction(close,') && app.includes('bindPressAction(closeProfile,'),
    '× da aba e do perfil usam o clique à prova de arrasto');
  // Última aba: fecha sem recriar idêntica; próxima abertura recria.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-ultima-'));
  const file = path.join(dir, 'estado.json');
  const st = new Store(file);
  const prof = st.state.profiles[0], tab = prof.tabs[0];
  assert.equal(st.closeTab(prof.id, tab.id), true);
  assert.equal(st.openTabs().length, 0, 'última aba fecha de verdade, sem clone');
  const back = new Store(file);
  assert.equal(back.openTabs().length, 1, 'próxima abertura recria a aba inicial');
  // Único perfil aberto: fecha (preserva dados); próxima abertura reabre.
  back.addHistory(back.state.profiles[0].id, 'https://exemplo.com/', 'Exemplo');
  assert.ok(back.closeProfile(back.state.profiles[0].id), 'único perfil fecha');
  assert.equal(back.openTabs().length, 0);
  const back2 = new Store(file);
  assert.equal(back2.state.profiles[0].open, true, 'perfil reabre na próxima abertura');
  assert.equal(back2.state.profiles[0].history.length, 1, 'dados preservados');
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(main.includes('function ensureOpenTab(') && !main.includes('quitIfNoOpenTabs'),
    'fechar aba/perfil nunca fecha o Orion: abre nova guia');
  // Simula o fallback: última aba fechada -> nova guia no mesmo perfil.
  const st2 = new Store(file);
  const prof2 = st2.state.profiles[0];
  st2.closeTab(prof2.id, prof2.tabs[0].id);
  assert.equal(st2.openTabs().length, 0);
  st2.reopenProfile(prof2.id);
  if (!prof2.tabs.length) st2.addTab(prof2.id);
  assert.equal(st2.openTabs().length, 1, 'nova guia aberta, app continua');
  // Atalho garantido e único, em todos os estados da área de trabalho.
  const { desktopShortcutPlan } = createRequire(import.meta.url)('../src/main/lib.js');
  const base = { platform: 'win32', packaged: true,
    userDesktop: 'C:\\Users\\danie\\Desktop',
    publicDesktop: 'C:\\Users\\Public\\Desktop' };
  const user = 'C:\\Users\\danie\\Desktop\\Orion Navegador.lnk';
  const pub = 'C:\\Users\\Public\\Desktop\\Orion Navegador.lnk';
  assert.deepEqual(desktopShortcutPlan({ ...base, exists: () => false }),
    { create: user, remove: [], keep: null }, 'nenhum atalho: cria');
  assert.deepEqual(desktopShortcutPlan({ ...base, exists: f => f === user }),
    { create: user, remove: [], keep: null }, 'só do usuário: atualiza alvo');
  assert.deepEqual(desktopShortcutPlan({ ...base, exists: f => f === pub }),
    { create: null, remove: [], keep: pub }, 'só público: mantém um só');
  assert.deepEqual(desktopShortcutPlan({ ...base, exists: () => true }),
    { create: user, remove: [pub], keep: null }, 'dois: fica o do usuário');
  assert.deepEqual(desktopShortcutPlan({ ...base, packaged: false, exists: () => false }),
    { create: null, remove: [], keep: null }, 'dev não cria atalho');
  assert.ok(main.includes('ensureDesktopShortcut()')
    && main.includes('shell.writeShortcutLink(plan.create'), 'app garante o atalho ao abrir');
  assert.ok(nsh.includes('CreateShortcut "$DESKTOP\\Orion Navegador.lnk"')
    && nsh.indexOf('CreateShortcut "$DESKTOP') > nsh.indexOf('msiexec /x'),
    'instalador recria o atalho depois de limpar os antigos');
  assert.ok(main.includes('offerTaskbarPin()')
    && main.includes('Fixar na barra de tarefas')
    && main.includes('Não mostrar de novo'), 'oferece fixar na barra com instrução');
  // Configurações direto + fechar menu não fecha a tela recém-aberta.
  assert.ok(app.includes("['Configurações', [], () => window.orion.openDrawer('settings')"),
    'Configurações sem submenu intermediário');
  assert.ok(preload.includes("closeModal: (kind) => inv('ui:close-modal', { kind:"),
    'ponte leva qual view fechar');
  assert.ok(main.includes('if (!kind || modalKind === kind) closeModalView();'),
    'main só fecha a view pedida');
});

check('0.3.11: privacidade, aparência, sistema, extensões, ícones e MIT', () => {
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  const preload = fs.readFileSync(new URL('../src/main/preload.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const license = fs.readFileSync(new URL('../LICENSE', import.meta.url), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const { isThirdPartyRequest, secureDnsConfig, webStoreSearchUrl, searchUrl } =
    createRequire(import.meta.url)('../src/main/lib.js');
  // Configurações validadas e persistentes; valor inválido volta ao padrão.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-0311-'));
  const file = path.join(dir, 'estado.json');
  const st = new Store(file);
  assert.equal(st.state.settings.theme, 'dark');
  assert.equal(st.state.settings.sleepMinutes, 10);
  st.setSettings({ theme: 'light', density: 'compact', fontScale: 110,
    sidebarPinned: true, searchEngine: 'google', secureDnsMode: 'secure',
    secureDnsProvider: 'quad9', sleepMinutes: 30, preloadNeighbors: true,
    hardwareAcceleration: false, newTabRecents: false });
  const back = new Store(file);
  assert.equal(back.state.settings.theme, 'light');
  assert.equal(back.state.settings.secureDnsProvider, 'quad9');
  assert.equal(back.state.settings.sleepMinutes, 30);
  assert.equal(back.state.settings.sidebarPinned, true);
  back.setSettings({ theme: 'neon', sleepMinutes: 7, fontScale: 999, searchEngine: 'x' });
  assert.equal(back.state.settings.theme, 'dark', 'tema inválido volta ao padrão');
  assert.equal(back.state.settings.sleepMinutes, 10);
  assert.equal(back.state.settings.fontScale, 100);
  assert.equal(back.state.settings.searchEngine, 'duckduckgo');
  // Privacidade por perfil persiste e não vaza para o outro perfil.
  const p1 = back.state.profiles[0];
  const p2 = back.addProfile('Outro');
  back.setPrivacy(p1.id, { blockThirdPartyCookies: true, doNotTrack: true,
    clearOnProfileClose: true, permissions: { media: 'deny', geolocation: 'talvez' } });
  const back2 = new Store(file);
  assert.equal(back2.profile(p1.id).privacy.blockThirdPartyCookies, true);
  assert.equal(back2.profile(p1.id).privacy.permissions.media, 'deny');
  assert.equal(back2.profile(p1.id).privacy.permissions.geolocation, 'ask', 'permissão inválida vira Perguntar');
  assert.equal(back2.profile(p2.id).privacy.blockThirdPartyCookies, true, 'padrão ligado por perfil'); back2.setPrivacy(p2.id,{blockThirdPartyCookies:false}); assert.equal(back2.profile(p1.id).privacy.blockThirdPartyCookies,true,'privacidade é por perfil');
  fs.rmSync(dir, { recursive: true, force: true });
  // Cookies de terceiros: outro domínio sim, subdomínio do mesmo site não.
  assert.equal(isThirdPartyRequest('https://loja.com.br/pagina', 'https://ads.doubleclick.net/x'), true);
  assert.equal(isThirdPartyRequest('https://www.loja.com.br/', 'https://cdn.loja.com.br/a.js'), false);
  assert.equal(isThirdPartyRequest('', 'https://ads.doubleclick.net/x'), false, 'sem referrer não bloqueia login');
  assert.deepEqual(secureDnsConfig('secure', 'cloudflare'),
    { secureDnsMode: 'secure', secureDnsServers: ['https://cloudflare-dns.com/dns-query'] });
  assert.deepEqual(secureDnsConfig('off', 'google'), { secureDnsMode: 'off', secureDnsServers: [] });
  assert.equal(webStoreSearchUrl('bloqueador de anúncios'),
    'https://chromewebstore.google.com/search/bloqueador%20de%20an%C3%BAncios');
  assert.equal(webStoreSearchUrl(''), 'https://chromewebstore.google.com/');
  assert.ok(normalizeUrl('orion navegador', 'google').startsWith('https://www.google.com/search?q='));
  assert.ok(searchUrl('brave', 'x y').startsWith('https://search.brave.com/search?q=x%20y'));
  // Main aplica de verdade: DNT, cookie de terceiro fora/dentro, permissão
  // negada, limpar dados, DoH, hardware, dormir configurável e pré-carga.
  for (const trecho of ["headers.DNT = '1'", 'blockThirdPartyCookies',
      "key.toLowerCase() === 'set-cookie'", "permissions[permission] === 'deny'",
      "on('privacy:clear'", "on('settings:update'", "on('profile:privacy'",
      'app.configureHostResolver(secureDnsConfig(', 'app.disableHardwareAcceleration()',
      "on('system:sleep-now'", 'preloadNeighbors', "state: 'checking'", 'checkedAt',
      "on('ext:search-store'", 'webStoreSearchUrl(str(query, 200))',
      "on('app:open-link'", 'clearOnProfileClose'])
    assert.ok(main.includes(trecho), 'main: ' + trecho);
  for (const trecho of ['updateSettings:', 'setPrivacy:', 'clearPrivacy:',
      'sleepNow:', 'searchExtensionStore:', 'openLink:', 'setAutoUpdate:'])
    assert.ok(preload.includes(trecho), 'preload: ' + trecho);
  // Configurações sem emoji, ícones SVG por seção (Acessibilidade = órbita).
  const sections = app.slice(app.indexOf('const SETTINGS_SECTIONS'),
    app.indexOf('];', app.indexOf('const SETTINGS_SECTIONS')));
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(sections), 'seções sem emoji');
  for (const id of ['perfis', 'privacidade', 'aparencia', 'padrao', 'inicio',
      'downloads', 'acessibilidade', 'sistema', 'extensoes', 'sobre'])
    assert.ok(app.includes(id + ': svgIcon('), 'ícone SVG: ' + id);
  assert.ok(app.includes('pessoa em órbita Orion'), 'acessibilidade no contexto do navegador');
  for (const trecho of ['Bloquear cookies de terceiros', 'Não rastrear',
      'Limpar cookies, cache e histórico ao fechar este perfil',
      'Permissões de sites', 'DNS seguro (DoH)', 'Seguir o sistema',
      'Densidade', 'Tamanho da fonte da interface', 'Fixar barra lateral de painéis Orion',
      'Dormir abas inativas depois de', 'Dormir abas inativas agora',
      'Pré-carregar as abas vizinhas', 'Aceleração de hardware',
      'Pesquisar extensão na Chrome Web Store', 'Pesquisar na loja',
      'Extensões instaladas neste perfil', 'Criado por Daniel (Munhrar)',
      'Código aberto e livre, sob a licença MIT', 'GitHub do criador'])
    assert.ok(app.includes(trecho), 'configurações: ' + trecho);
  assert.ok(css.includes('body.theme-light') && css.includes('body.density-compact')
    && css.includes('body.no-sidebar') && css.includes('--font-scale'), 'aparência no CSS');
  // Barra lateral (0.3.16): Merlin com marca real; demais painéis com
  // ícone oficial Orion, identificados pelo tooltip.
  assert.ok(app.includes('M312 692 V362 L512 578 L712 362 V692'), 'M real do Merlin');
  assert.ok(app.includes("img.src = 'icon.png'"), 'demais painéis: identidade Orion oficial');
  assert.ok(app.includes("b.title = p.name"), 'tooltip com o nome do serviço');
  // Licença MIT de verdade, criador e versão.
  assert.ok(license.startsWith('MIT License'));
  assert.ok(license.includes('Copyright (c) 2026 Daniel (Munhrar)'));
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.version, '0.4.0');
  assert.ok(pkg.build.files.includes('LICENSE'), 'licença vai no pacote');
});

check('0.4.0: escudo, leitor, notas, leitura, PiP e Muse isolado', () => {
  const { stripTrackingParams, httpsUpgrade, chooseAssistantName } = createRequire(import.meta.url)('../src/main/lib.js');
  assert.equal(stripTrackingParams('https://x.com/?a=1&utm_source=y&fbclid=z'), 'https://x.com/?a=1');
  assert.equal(httpsUpgrade('http://x.com/'), 'https://x.com/');
  assert.equal(httpsUpgrade('http://127.0.0.1:8973/'), 'http://127.0.0.1:8973/');
  assert.equal(chooseAssistantName(['Mensagem','Mirajane']), 'Mirajane');
  assert.equal(chooseAssistantName(['Your Personal AI Agent from Meta']), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-0317-'));
  const st = new Store(path.join(dir,'estado.json')); const p = st.state.profiles[0];
  assert.equal(p.privacy.forceHttps, true); assert.equal(p.privacy.stripTracking, true);
  st.addNote(p.id,'oi'); assert.equal(p.notes.length,1);
  st.toggleReading(p.id,'https://x.com/','X'); assert.equal(p.readingList.length,1);
  const t=st.addTab(p.id,'https://muse.ai'); st.closeTab(p.id,t.id);
  assert.equal(st.restoreClosedTab(p.id).url,'https://muse.ai');
  assert.equal(st.toggleShieldException(p.id,'x.com'),true);
  fs.rmSync(dir,{recursive:true,force:true});
  const app=fs.readFileSync(new URL('../src/renderer/app.js',import.meta.url),'utf8');
  const main=fs.readFileSync(new URL('../src/main/main.js',import.meta.url),'utf8');
  for(const s of ['sidebar-toggle','Nova conta Muse (perfil novo)','Escudo deste site','Modo leitor','Lista de leitura','Vídeo flutuante (PiP)','Reabrir aba fechada','Guias e janelas','Configurações']) assert.ok(app.includes(s),s);
  for(const s of ["on('muse:new-account'","Outra conta Muse?","on('page:pip'","on('site:clear-data'","Sec-GPC"]) assert.ok(main.includes(s),s);
});

check('0.4.0 lateral auto-hide: hover/painel aparece, idle some, fixa', () => {
  const { cleanSettings } = createRequire(import.meta.url)('../src/main/store.js');
  assert.equal(cleanSettings({}).sidebarPinned, false, 'padrão: auto-hide, não fixada');
  assert.equal(cleanSettings({ sidebarPinned: true }).sidebarPinned, true);
  assert.equal(cleanSettings({ showSidebar: true }).sidebarPinned, false,
    'estado antigo não fixa a lateral');
  const app = fs.readFileSync(new URL('../src/renderer/app.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  for (const s of ['sidebarVisible', 'sidebarHover', 'sidebarFocus', 'openPanelId',
      "addEventListener('mouseenter', sidebarShow)",
      "addEventListener('mouseleave', sidebarScheduleHide)",
      'sidebarPinned:!pinned', 'Fixar barra lateral'])
    assert.ok(app.includes(s), 'auto-hide: ' + s);
  assert.ok(html.includes('<body class="no-sidebar">'), 'abre recolhida, sem flash');
  assert.ok(css.includes('body.no-sidebar #sidebar { width: 14px'), 'faixa fina na borda');
  assert.ok(css.includes('#sidebar { transition: width'), 'transição suave');
});
