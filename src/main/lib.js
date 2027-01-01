'use strict';
// Funções puras da Fase 1 (sem Electron) — testáveis com node puro.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Lista embutida de domínios de rastreamento/anúncios conhecidos (básica, local).
const TRACKER_DOMAINS = [
  'doubleclick.net','googlesyndication.com','googleadservices.com','google-analytics.com',
  'googletagmanager.com','connect.facebook.net','facebook.net','analytics.twitter.com',
  'ads.twitter.com','amazon-adsystem.com','adnxs.com','adsrvr.org','criteo.com','criteo.net',
  'taboola.com','outbrain.com','scorecardresearch.com','quantserve.com','hotjar.com',
  'mixpanel.com','segment.io','segment.com','amplitude.com','fullstory.com','mouseflow.com',
  'clarity.ms','bat.bing.com','ads.linkedin.com','snap.licdn.com','analytics.tiktok.com',
  'ads.yahoo.com','gemini.yahoo.com','pubmatic.com','rubiconproject.com','openx.net',
  'smartadserver.com','adform.net','yieldmo.com','sharethrough.com','indexww.com',
  'casalemedia.com','33across.com','teads.tv','moatads.com','adsafeprotected.com',
  'doubleverify.com','iasds01.com','serving-sys.com','flashtalking.com','sizmek.com',
  'mathtag.com','bluekai.com','krxd.net','demdex.net','omtrdc.net','everesttech.net',
  'agkn.com','rlcdn.com','exelator.com','turn.com','eyeota.net','lotame.com',
  'addthis.com','sharethis.com','po.st','viglink.com','skimresources.com','sovrn.com',
  'media.net','infolinks.com','propellerads.com','popads.net','adsterra.com','exoclick.com',
  'trafficjunky.net','juicyads.com','hilltopads.net','clickadu.com','pushground.com',
  'onesignal.com','pushwoosh.com','braze.com','iterable.com','customer.io','intercom.io',
  'drift.com','crisp.chat','tawk.to','zdassets.com','newrelic.com','nr-data.net',
  'sentry.io','bugsnag.com','loggly.com','splunkcloud.com','datadoghq.com','pendo.io',
  'heap.io','logrocket.com','smartlook.com','inspectlet.com','crazyegg.com','luckyorange.com',
];
const trackerSet = new Set(TRACKER_DOMAINS);

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}
// true se o host é um rastreador conhecido ou subdomínio dele.
function isTrackerUrl(url) {
  let host = hostOf(url);
  if (!host) return false;
  while (host) {
    if (trackerSet.has(host)) return true;
    const i = host.indexOf('.');
    if (i < 0) return false;
    host = host.slice(i + 1);
  }
  return false;
}

// Extrai o ID (32 letras a-p) de uma URL da Chrome Web Store ou do ID puro.
function parseExtensionId(input) {
  const s = String(input || '').trim();
  if (/^[a-p]{32}$/.test(s)) return s;
  const d = detectStoreExtension(s);
  return d ? d.id : null;
}

const WEBSTORE_URL = 'https://chromewebstore.google.com/';
function webStoreSearchUrl(query) {
  const q = String(query || '').trim().slice(0, 200);
  return q ? WEBSTORE_URL + 'search/' + encodeURIComponent(q) : WEBSTORE_URL;
}
// Buscadores oferecidos nas Configurações (endereço + nova guia).
const SEARCH_ENGINES = {
  duckduckgo: 'https://duckduckgo.com/?q=',
  google: 'https://www.google.com/search?q=',
  bing: 'https://www.bing.com/search?q=',
  brave: 'https://search.brave.com/search?q=',
};
function searchUrl(engine, query) {
  return (SEARCH_ENGINES[engine] || SEARCH_ENGINES.duckduckgo) + encodeURIComponent(String(query || ''));
}
// DNS seguro (DoH): servidores dos provedores oferecidos nas Configurações.
const SECURE_DNS_SERVERS = {
  cloudflare: 'https://cloudflare-dns.com/dns-query',
  google: 'https://dns.google/dns-query',
  quad9: 'https://dns.quad9.net/dns-query',
};
function secureDnsConfig(mode, provider) {
  const m = ['off', 'automatic', 'secure'].includes(mode) ? mode : 'automatic';
  const server = SECURE_DNS_SERVERS[provider] || SECURE_DNS_SERVERS.cloudflare;
  return { secureDnsMode: m, secureDnsServers: m === 'off' ? [] : [server] };
}
// Domínio registrável aproximado (sem lista pública completa): trata os
// sufixos compostos comuns no Brasil e afins (com.br, co.uk...).
function registrableDomain(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h === 'localhost') return h;
  const parts = h.split('.').filter(Boolean);
  if (parts.length <= 2) return h;
  const compound = /^(com|net|org|gov|edu|co|ac|or|ne)\.[a-z]{2}$/.test(parts.slice(-2).join('.'));
  return parts.slice(compound ? -3 : -2).join('.');
}
// Pedido de terceiros: host do pedido fora do domínio da página (referrer).
// Sem referrer legível não dá para afirmar: não bloqueia (login/redirect).
function isThirdPartyRequest(referrer, url) {
  const ref = hostOf(referrer), host = hostOf(url);
  if (!ref || !host) return false;
  return registrableDomain(ref) !== registrableDomain(host);
}

// Identidade de navegação compatível com o Chrome atual: usa a versão real
// do Chromium do motor (process.versions.chrome no processo principal), no
// formato reduzido que o Chrome envia hoje (Chrome/<maior>.0.0.0), sem os
// tokens Electron/Orion que fazem sites (ex.: Google) tratarem o Orion como
// navegador estranho e mostrarem pop-up "Use o Chrome". Cookies/logins das
// sessões não são tocados — só a apresentação muda.
function chromeMajor(chromeVersion) {
  const m = String(chromeVersion || '').match(/^(\d+)/);
  return m ? m[1] : '131';
}
function chromeUserAgent({ platform, arch, chromeVersion } = {}) {
  const major = chromeMajor(chromeVersion);
  let os;
  if (platform === 'win32') os = 'Windows NT 10.0; Win64; x64';
  else if (platform === 'darwin') os = 'Macintosh; Intel Mac OS X 10_15_7';
  else os = 'X11; Linux ' + (arch === 'arm64' ? 'aarch64' : 'x86_64');
  return 'Mozilla/5.0 (' + os + ') AppleWebKit/537.36 (KHTML, like Gecko) Chrome/'
    + major + '.0.0.0 Safari/537.36';
}
// Client Hints alinhados ao UA (só substituem os cabeçalhos que o motor já
// enviaria; nada é acrescentado a requisições que não os levam).
function chromeClientHints(chromeVersion) {
  const major = chromeMajor(chromeVersion);
  return {
    'sec-ch-ua': '"Google Chrome";v="' + major + '", "Chromium";v="' + major + '", "Not_A Brand";v="24"',
    'sec-ch-ua-full-version-list': '"Google Chrome";v="' + major + '.0.0.0", "Chromium";v="'
      + major + '.0.0.0", "Not_A Brand";v="24.0.0.0"',
  };
}

// Detecta se a URL é a página de uma extensão na Chrome Web Store
// (nova: chromewebstore.google.com/detail/<nome>/<id>; antiga:
// chrome.google.com/webstore/detail/<nome>/<id>). Devolve { id, slug } ou null.
function detectStoreExtension(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const parts = u.pathname.split('/').filter(Boolean);
  let rest = null;
  if (u.hostname === 'chromewebstore.google.com' && parts[0] === 'detail') rest = parts.slice(1);
  else if (u.hostname === 'chrome.google.com' && parts[0] === 'webstore' && parts[1] === 'detail') rest = parts.slice(2);
  if (!rest || !rest.length) return null;
  const id = rest[rest.length - 1];
  if (!/^[a-p]{32}$/.test(id)) return null;
  const slug = rest.length > 1 ? rest.slice(0, -1).join('-') : '';
  return { id, slug };
}

// Faixa "Instalar no Orion": aparece só na página de uma extensão da loja,
// sem abrir gaveta. phase: idle|confirm|installing|error|done.
// Devolve { mode, name } ou null (escondida/dispensada).
function storeBanner(ext, dismissedId, phase) {
  if (!ext || !ext.id) return null;
  if (dismissedId && dismissedId === ext.id && phase !== 'installing') return null;
  const name = ext.slug ? ext.slug.replace(/-/g, ' ') : 'esta extensão';
  if (ext.installed) return { mode: 'installed', name };
  const mode = ['confirm', 'installing', 'error'].includes(phase) ? phase : 'offer';
  return { mode, name };
}

// Extrai um .zip (ou .crx, que é zip com cabeçalho) sem dependências.
// Só métodos stored (0) e deflate (8); rejeita caminho que escape do destino.
function extractZip(buffer, destDir) {
  let buf = buffer;
  if (buf.length > 4 && buf.toString('latin1', 0, 4) === 'Cr24') {
    const version = buf.readUInt32LE(4);
    if (version === 3) buf = buf.subarray(12 + buf.readUInt32LE(8));
    else if (version === 2) buf = buf.subarray(16 + buf.readUInt32LE(8) + buf.readUInt32LE(12));
    else throw new Error('versão de .crx não suportada: ' + version);
  }
  // Acha o End Of Central Directory (últimos 64KB).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('arquivo não é um zip/.crx válido');
  const count = buf.readUInt16LE(eocd + 10);
  if (count > 10000) throw new Error('pacote com arquivos demais');
  let totalOut = 0;
  let off = buf.readUInt32LE(eocd + 16);
  const dest = path.resolve(destDir);
  fs.mkdirSync(dest, { recursive: true });
  let files = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('zip corrompido');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    off += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith('/')) continue;
    const target = path.resolve(dest, name);
    if (target !== dest && !target.startsWith(dest + path.sep)) throw new Error('caminho inseguro no pacote: ' + name);
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('zip corrompido');
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) throw new Error('zip corrompido');
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = comp;
    else if (method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error('método de compressão não suportado: ' + method);
    totalOut += data.length;
    if (data.length > 200 * 1048576 || totalOut > 400 * 1048576)
      throw new Error('pacote grande demais ao descompactar');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    files++;
  }
  if (!files) throw new Error('pacote vazio');
  return files;
}

// Nome de arquivo único numa pasta (download sem sobrescrever).
function uniqueFileName(dir, name, exists) {
  let safe = String(name || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '').slice(0, 180).replace(/[. ]+$/, '') || 'download';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safe) || /^\.+$/.test(safe)) safe = '_' + safe;
  const ext = path.extname(safe);
  const base = ext ? safe.slice(0, -ext.length) : safe;
  let candidate = safe;
  for (let i = 1; exists(path.join(dir, candidate)); i++) candidate = `${base} (${i})${ext}`;
  return candidate;
}

function clampZoom(z) { return Math.min(3, Math.max(0.25, Math.round(z * 100) / 100)); }

// Aba dormente: inativa há mais de X ms e não é a ativa.
function shouldDiscard(tab, activeTabId, now, idleMs) {
  return tab.id !== activeTabId && now - (tab.lastActiveAt || 0) > idleMs;
}

// Compara versões semver simples: >0 se a>b.
function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(x => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map(x => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}


// --- Ícone da aba: favicon do site; no Muse, avatar da assistente ---
// Só aceita https ou data:image (nada de blob/file/javascript vindos da página).
function sanitizeIconUrl(url) {
  const s = String(url || '').trim();
  if (!s || s.length > 262144) return null;
  if (/^https:\/\/[^\s]+$/i.test(s)) return s;
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(s)) return s;
  return null;
}
function isMuseUrl(url) {
  const host = hostOf(url);
  return host === 'muse.ai' || host.endsWith('.muse.ai');
}
// Escolhe o avatar entre candidatos coletados do DOM (metadados, sem credenciais).
// Retorna a URL do melhor candidato ou null (aí vale o favicon).
function chooseAvatarCandidate(candidates, pageUrl) {
  if (!isMuseUrl(pageUrl) || !Array.isArray(candidates)) return null;
  let best = null, bestScore = 40; // limiar: sem sinal forte de avatar, fica o favicon
  for (const c of candidates.slice(0, 120)) {
    if (!c) continue;
    const src = sanitizeIconUrl(c.src);
    if (!src) continue;
    const w = Number(c.width) || 0, h = Number(c.height) || 0;
    const nw = Number(c.naturalWidth) || 0;
    if (w > 220 || h > 220 || (w && w < 14) || (h && h < 14)) continue;
    const hint = [c.alt, c.className, c.id, c.ariaLabel, src].join(' ').toLowerCase();
    if (/logo|icon|sprite|emoji|badge|favicon/.test(hint) && !/avatar/.test(hint)) continue;
    let score = 0;
    if (/avatar/.test(hint)) score += 55;
    if (/profile|perfil|foto|photo|picture/.test(hint)) score += 30;
    if (c.inHeader) score += 15;
    if (w && h && Math.abs(w - h) <= Math.max(4, w * 0.2)) score += 15;
    if (w >= 24 && w <= 110) score += 20; else if (w >= 16 && w <= 170) score += 8;
    if (nw >= 48) score += 10;
    if (c.rounded) score += 10;
    if (score > bestScore) { bestScore = score; best = src; }
  }
  return best;
}
// Ícone exibido na aba: avatar coletado (Muse) tem prioridade; senão, favicon.
function pickTabIcon(tab) {
  if (!tab) return null;
  return sanitizeIconUrl(tab.icon) || sanitizeIconUrl(tab.favicon) || null;
}
const GENERIC_NAME=/^(muse|mensagem|menu|nova conversa|your personal ai agent.*|personal ai agent.*|meta ai|início|inicio|buscar|configurações|configuracoes)$/i;
function sanitizeAssistantName(v){const s=String(v||'').trim().replace(/\s+/g,' ');if(!s||s.length>40||GENERIC_NAME.test(s))return null;const w=s.split(' ');if(w.length>3||!w.every(x=>/^[\p{L}][\p{L}'-]*$/u.test(x)))return null;return s;}
function chooseAssistantName(texts){for(const t of texts||[]){const n=sanitizeAssistantName(t);if(n)return n;}return null;}
// Script executado NA página do Muse (só leitura do DOM, nada é enviado para fora):
// coleta metadados das imagens para chooseAvatarCandidate decidir no processo principal.
const AVATAR_PROBE_SCRIPT = `(function () {
  try {
    var out = [];
    var imgs = document.images || [];
    for (var i = 0; i < imgs.length && out.length < 80; i++) {
      var img = imgs[i];
      var src = img.currentSrc || img.src || '';
      if (!src || src.indexOf('blob:') === 0) continue;
      var r = img.getBoundingClientRect ? img.getBoundingClientRect() : { width: 0, height: 0 };
      var el = img, inHeader = false;
      for (var d = 0; d < 6 && el; d++) {
        var tag = (el.tagName || '').toLowerCase();
        if (tag === 'header' || tag === 'nav' || tag === 'aside') { inHeader = true; break; }
        el = el.parentElement;
      }
      var radius = '';
      try { radius = getComputedStyle(img).borderRadius || ''; } catch (e) {}
      out.push({ src: src, alt: img.alt || '', className: String(img.className || ''),
        id: img.id || '', ariaLabel: img.getAttribute ? (img.getAttribute('aria-label') || '') : '',
        width: Math.round(r.width), height: Math.round(r.height),
        naturalWidth: img.naturalWidth || 0, inHeader: inHeader,
        rounded: /50%|999|100%/.test(radius) });
    }
    var texts=[];var els=document.querySelectorAll('header *,[role=banner] *,h1,h2');
    for(var j=0;j<els.length&&texts.length<60;j++){var tx=(els[j].innerText||'').trim();if(tx&&tx.length<=40&&tx.indexOf('\n')<0)texts.push(tx);}
    return {images:out,texts:texts};
  } catch (e) { return {images:[],texts:[]}; }
})()`;


// Layout das views: barra superior (chromeH) nunca muda ao abrir painel/gaveta;
// painel abre à direita e gaveta à esquerda, AO LADO da página — a área visível
// da página encolhe e o conteúdo (nova aba) recentraliza nela. Fechar volta
// exatamente aos bounds originais.
function computeLayout({ width, height, chromeH, contentLeft, panelOpen, drawerOpen }) {
  const w = Math.max(0, width | 0), h = Math.max(0, height | 0);
  const top = Math.min(h, Math.max(0, chromeH | 0));
  const left = Math.min(w, Math.max(0, contentLeft | 0));
  const avail = Math.max(0, w - left);
  const minPage = Math.min(320, avail);
  let panelW = panelOpen ? 420 : 0;
  let drawerW = drawerOpen ? 380 : 0;
  // Janela estreita: painel/gaveta encolhem antes de espremer a página.
  const excess = panelW + drawerW + minPage - avail;
  if (excess > 0) {
    const cutPanel = Math.min(excess, Math.max(0, panelW - 240));
    panelW -= cutPanel;
    drawerW -= Math.min(excess - cutPanel, Math.max(0, drawerW - 240));
    const still = panelW + drawerW + minPage - avail;
    if (still > 0) { panelW = Math.max(0, panelW - still); }
    const still2 = panelW + drawerW + minPage - avail;
    if (still2 > 0) { drawerW = Math.max(0, drawerW - still2); }
  }
  const pageH = Math.max(0, h - top);
  return {
    tab: { x: left + drawerW, y: top, width: Math.max(0, avail - drawerW - panelW), height: pageH },
    drawer: drawerOpen ? { x: left, y: top, width: drawerW, height: pageH } : null,
    panel: panelOpen ? { x: w - panelW, y: top, width: panelW, height: pageH } : null,
  };
}

// Atalho duplicado na área de trabalho (print do Daniel): MSI p/ todos os
// usuários cria em C:\Users\Public\Desktop e o NSIS por usuário em
// %USERPROFILE%\Desktop — mesmo nome, pastas diferentes, Windows mostra os
// dois.
function duplicateDesktopShortcuts({ platform, exePath, userDesktop, publicDesktop, exists } = {}) {
  if (platform !== 'win32' || !userDesktop || !publicDesktop) return [];
  const name = 'Orion Navegador.lnk';
  const user = userDesktop.replace(/[\\/]+$/, '') + '\\' + name;
  const pub = publicDesktop.replace(/[\\/]+$/, '') + '\\' + name;
  if (user.toLowerCase() === pub.toLowerCase()) return [];
  const has = typeof exists === 'function' ? exists : () => false;
  if (!has(user) || !has(pub)) return [];
  // Os dois: remove os dois e o app recria um só (do usuário, apontando
  // para o exe atual) — manter o "certo" pelo caminho não resolvia quando
  // a instalação antiga e a nova coexistiam.
  return [pub, user];
}

const TRACKING_PARAMS=/^(utm_|fbclid$|gclid$|dclid$|msclkid$|mc_cid$|mc_eid$|igshid$|yclid$|_hsenc$|_hsmi$|vero_id$|wickedid$)/i;
function stripTrackingParams(url){try{const u=new URL(url);let changed=false;for(const k of [...u.searchParams.keys()])if(TRACKING_PARAMS.test(k)){u.searchParams.delete(k);changed=true;}return changed?u.toString():url;}catch{return url;}}
function isLocalHost(h){return h==='localhost'||h.endsWith('.local')||/^127\./.test(h)||/^192\.168\./.test(h)||/^10\./.test(h)||/^172\.(1[6-9]|2\d|3[01])\./.test(h)||h==='::1';}
function httpsUpgrade(url){try{const u=new URL(url);if(u.protocol!=='http:'||isLocalHost(u.hostname))return url;u.protocol='https:';return u.toString();}catch{return url;}}
module.exports = { stripTrackingParams, httpsUpgrade, isLocalHost, hostOf, webStoreSearchUrl, SEARCH_ENGINES, searchUrl, SECURE_DNS_SERVERS, secureDnsConfig, registrableDomain, isThirdPartyRequest, duplicateDesktopShortcuts, desktopShortcutPlan, computeLayout, chromeUserAgent, chromeClientHints, chromeMajor, sanitizeIconUrl, isMuseUrl, chooseAvatarCandidate, sanitizeAssistantName, chooseAssistantName, pickTabIcon, AVATAR_PROBE_SCRIPT, TRACKER_DOMAINS, isTrackerUrl, parseExtensionId, detectStoreExtension, storeBanner, WEBSTORE_URL, extractZip, uniqueFileName, clampZoom, shouldDiscard, compareVersions };

// Garantia do atalho (print da 0.3.9: instalou e não apareceu atalho):
// ao abrir a versão instalada, sempre existe exatamente um atalho.
// - nenhum: cria o do usuário apontando para o exe atual;
// - só o do usuário: atualiza o alvo (instalação mudou de pasta);
// - só o público: mantém (já é um só; mexer exigiria admin);
// - os dois: remove o público e atualiza o do usuário (se o público não
//   sair por falta de admin, o main remove o do usuário — continua um só).
function desktopShortcutPlan({ platform, packaged, userDesktop, publicDesktop, exists } = {}) {
  const none = { create: null, remove: [], keep: null };
  if (platform !== 'win32' || !packaged || !userDesktop) return none;
  const name = 'Orion Navegador.lnk';
  const user = userDesktop.replace(/[\\/]+$/, '') + '\\' + name;
  const pub = publicDesktop ? publicDesktop.replace(/[\\/]+$/, '') + '\\' + name : null;
  const has = typeof exists === 'function' ? exists : () => false;
  if (!pub || user.toLowerCase() === pub.toLowerCase())
    return { create: user, remove: [], keep: null };
  const hasUser = has(user), hasPublic = has(pub);
  if (hasUser && hasPublic) return { create: user, remove: [pub], keep: null };
  if (hasPublic) return { create: null, remove: [], keep: pub };
  return { create: user, remove: [], keep: null };
}
