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
  const m = s.match(/[a-p]{32}/);
  return m ? m[0] : null;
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
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = comp;
    else if (method === 8) data = zlib.inflateRawSync(comp);
    else throw new Error('método de compressão não suportado: ' + method);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    files++;
  }
  if (!files) throw new Error('pacote vazio');
  return files;
}

// Nome de arquivo único numa pasta (download sem sobrescrever).
function uniqueFileName(dir, name, exists) {
  const safe = String(name || 'download').replace(/[\\/:*?"<>|]/g, '_').slice(0, 180) || 'download';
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

module.exports = { TRACKER_DOMAINS, isTrackerUrl, parseExtensionId, extractZip, uniqueFileName, clampZoom, shouldDiscard, compareVersions };
