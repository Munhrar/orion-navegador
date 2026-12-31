'use strict';
// Atualização silenciosa do Orion Navegador (padrão Merlin Driver).
// FONTE ÚNICA DE CONFIGURAÇÃO: troque REPO quando o repositório existir.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { compareVersions } = require('./lib');

const REPO = 'Munhrar/orion-navegador';
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const POSTPONE_MS = 60 * 60 * 1000;
const FAILURE_RETRY_MS = 24 * 60 * 60 * 1000;

// Decisão pura (testável): o que fazer com uma atualização conhecida.
function decideAutoUpdate(i) {
  if (!i.available) return { action: 'none', reason: 'Sem versão nova.' };
  if (i.autoUpdate === false) return { action: 'disabled', reason: 'Atualização automática desligada.' };
  if (i.failedVersion === i.latest && i.now - (i.failedAt || 0) < FAILURE_RETRY_MS && !i.manual)
    return { action: 'defer', reason: 'A instalação desta versão falhou; nova tentativa automática em 24h ou manual no menu.' };
  if (!i.downloaded) return { action: 'download', reason: 'Baixar em segundo plano.' };
  if (i.postponedUntil > i.now && !i.manual) return { action: 'defer', reason: 'Instalação adiada pelo usuário.' };
  if (i.busyDownload) return { action: 'defer', reason: 'Aguardando o download atual terminar.' };
  return { action: 'install', reason: 'Pronta para instalar.' };
}

// Escolhe o instalador da plataforma entre os assets da release.
function expectedAssetName(version, platform, kind) {
  if (platform === 'win32') return 'OrionNavegador-Setup-' + version + (kind === 'msi' ? '.msi' : '.exe');
  if (platform === 'linux') return 'OrionNavegador-' + version + (kind === 'deb' ? '.deb' : '.AppImage');
  return null;
}
function pickAsset(assets, platform, version, kind) {
  const list = (assets || []).filter(a => a && a.name && a.browser_download_url
    && (!a.state || a.state === 'uploaded'));
  const exact = expectedAssetName(version, platform, kind);
  if (exact) return list.find(a => a.name === exact) || null;
  const byExt = ext => list.find(a => a.name.toLowerCase().endsWith(ext));
  if (platform === 'win32') return byExt('.exe') || byExt('.msi') || null;
  if (platform === 'linux') return byExt('.appimage') || byExt('.deb') || null;
  if (platform === 'darwin') return byExt('.dmg') || byExt('.zip') || null;
  return null;
}
// Como o Orion foi instalado: decide o formato da atualização para não
// criar uma segunda instalação ao lado (MSI x NSIS, .deb x AppImage).
function installKind({ platform, exePath, appImagePath } = {}) {
  if (platform === 'linux') return appImagePath ? 'appimage' : 'deb';
  if (platform === 'win32')
    return /^.:\\Program Files/i.test(String(exePath || '')) ? 'msi' : 'nsis';
  return null;
}

function assetSha256(asset) {
  const d = String((asset && asset.digest) || '');
  const m = d.match(/sha256:([0-9a-f]{64})/i);
  return m ? m[1].toLowerCase() : null;
}

async function checkForUpdate(currentVersion, fetchFn, platform, kind) {
  const doFetch = fetchFn || fetch;
  try {
    const res = await doFetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { 'User-Agent': 'Orion-Navegador', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return { available: false, state: 'idle', transient: true,
      reason: res.status === 403 || res.status === 429
        ? 'GitHub limitou as consultas por agora (HTTP ' + res.status + ')'
        : 'sem release publicada (HTTP ' + res.status + ')' };
    const data = await res.json();
    const latest = String(data.tag_name || '').replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+$/.test(latest))
      return { available: false, state: 'idle', transient: true, reason: 'tag de release fora do padrão vX.Y.Z' };
    const asset = pickAsset(data.assets, platform || process.platform, latest, kind);
    return {
      available: !!latest && compareVersions(latest, currentVersion) > 0,
      state: 'idle', latest, url: data.html_url || `https://github.com/${REPO}/releases`,
      asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size || 0, sha256: assetSha256(asset) } : null,
    };
  } catch (e) {
    return { available: false, state: 'error', transient: true, reason: String(e && e.message || e) };
  }
}

// Baixa o instalador para <userData>/updates conferindo tamanho e SHA-256.
// Nunca toca em perfis/logins (ficam fora dessa pasta).
async function downloadUpdate(info, updatesDir, fetchFn, onProgress) {
  if (!info.asset) { const e = new Error('release ainda sem instalador para esta plataforma');
    e.transient = true; throw e; }
  if (!info.asset.sha256) { const e = new Error('release sem SHA-256 do instalador — não vou instalar sem conferir');
    e.transient = true; throw e; }
  let assetUrl;
  try { assetUrl = new URL(info.asset.url); } catch { throw new Error('URL do instalador inválida'); }
  if (assetUrl.protocol !== 'https:' || !/(^|\.)github\.com$|(^|\.)githubusercontent\.com$/.test(assetUrl.hostname))
    throw new Error('URL do instalador fora do GitHub — recusado');
  const doFetch = fetchFn || fetch;
  fs.mkdirSync(updatesDir, { recursive: true });
  const dest = path.join(updatesDir, path.basename(info.asset.name));
  const tmp = dest + '.part-' + process.pid + '-' + Date.now();
  const res = await doFetch(info.asset.url, { headers: { 'User-Agent': 'Orion-Navegador' },
    signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!res.ok || !res.body) { const e = new Error('download recusado (HTTP ' + res.status + ')');
    e.transient = true; throw e; }
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(tmp);
  let received = 0;
  const total = info.asset.size || Number(res.headers.get('content-length')) || 0;
  try {
    for await (const chunk of res.body) {
      received += chunk.length;
      if (total && received > total) throw new Error('download maior que o anunciado — descartado');
      if (received > 600 * 1048576) throw new Error('instalador grande demais — descartado');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((resolve, reject) => {
        out.once('drain', resolve); out.once('error', reject); });
      if (onProgress && total) onProgress(Math.round(received / total * 100));
    }
    await new Promise((resolve, reject) => out.end(err => err ? reject(err) : resolve()));
  } catch (e) {
    out.destroy();
    fs.rmSync(tmp, { force: true });
    if (!e.transient && /fetch|network|socket|timeout|abort/i.test(String(e.message || e))) e.transient = true;
    throw e;
  }
  if (!total || received !== total) { fs.rmSync(tmp, { force: true });
    const e = new Error('download incompleto'); e.transient = true; throw e; }
  if (hash.digest('hex') !== info.asset.sha256) {
    fs.rmSync(tmp, { force: true });
    throw new Error('SHA-256 não confere — arquivo descartado');
  }
  fs.renameSync(tmp, dest);
  return dest;
}

// Confere um instalador já baixado (cache entre aberturas/adiamentos).
async function verifyInstaller(file, sha256) {
  try {
    if (!file || !sha256 || !fs.existsSync(file)) return false;
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex') === sha256;
  } catch { return false; }
}

const psQuote = s => "'" + String(s).replace(/'/g, "''") + "'";
const shQuote = s => "'" + String(s).replace(/'/g, "'\\''") + "'";

// Script que espera o Orion fechar, instala em silêncio e reabre.
// Só apaga o instalador temporário; perfis/logins (userData) nunca são tocados.
function buildInstallScript({ platform, installer, exePath, pid, appImagePath, logPath, version, resultPath }) {
  const pathFor = platform === 'win32' ? path.win32 : path;
  const log = logPath || pathFor.join(pathFor.dirname(installer), 'atualizacao.log');
  const result = resultPath || pathFor.join(pathFor.dirname(installer), 'resultado.json');
  const safePid = Math.max(1, parseInt(pid, 10) || 1);
  if (platform === 'win32') {
    const isMsi = installer.toLowerCase().endsWith('.msi');
    const installerName = path.win32.basename(installer).replace(/\.exe$/i, '');
    // ArgumentList em array é juntado com espaços SEM aspas: caminho com
    // espaço (userData "...\Orion Navegador\updates\...msi") quebrava o
    // msiexec, que abria a ajuda em vez de instalar. Aspas embutidas aqui.
    const msiLog = path.win32.join(path.win32.dirname(installer), 'msiexec.log');
    const run = isMsi
      ? `$p = Start-Process msiexec.exe -ArgumentList ('/i "' + ${psQuote(installer)} + '" /qn /norestart /L*v "' + ${psQuote(msiLog)} + '"') -PassThru; $p.WaitForExit(); $code = $p.ExitCode; Log ('msiexec saiu com ' + $code)`
      : `$p = Start-Process -FilePath ${psQuote(installer)} -ArgumentList '/S' -PassThru; $p.WaitForExit(); $code = $p.ExitCode; Log ('instalador saiu com ' + $code)`;
    return [
      `$ErrorActionPreference = 'Continue'`,
      `$log = ${psQuote(log)}`,
      `function Log($m) { try { Add-Content -LiteralPath $log -Value ((Get-Date -Format o) + ' ' + $m) } catch {} }`,
      `Log 'launcher iniciado; aguardando o Orion fechar'`,
      `$deadline = (Get-Date).AddMinutes(2)`,
      `while ((Get-Process -Id ${safePid} -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 400 }`,
      `$code = -1`,
      `try { ${run} } catch { Log ('erro no instalador: ' + $_.Exception.Message) }`,
      // NSIS assistido pode gerar processo filho: espera ele sumir antes de reabrir/apagar.
      `$deadline = (Get-Date).AddMinutes(5)`,
      `while ((Get-Process -Name ${psQuote(installerName)} -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }`,
      `$candidates = @(${psQuote(exePath)}, (Join-Path $env:LOCALAPPDATA 'Programs\\Orion Navegador\\Orion Navegador.exe'), (Join-Path $env:ProgramFiles 'Orion Navegador\\Orion Navegador.exe'))`,
      `$opened = $false`,
      `for ($i = 0; $i -lt 30 -and -not $opened; $i++) { foreach ($exe in $candidates) { if ($exe -and (Test-Path -LiteralPath $exe)) { try { Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe); Log ('reaberto: ' + $exe); $opened = $true; break } catch { Log ('falha ao reabrir ' + $exe + ': ' + $_.Exception.Message) } } }; if (-not $opened) { Start-Sleep -Seconds 1 } }`,
      `if (-not $opened) { Log 'ERRO: executável não encontrado para reabrir' }`,
      `$ok = ($code -eq 0 -or $code -eq 3010 -or $code -eq 1641) -and $opened`,
      `try { @{ version = ${psQuote(version || '')}; ok = [bool]$ok; exitCode = $code; at = (Get-Date -Format o) } | ConvertTo-Json | Set-Content -LiteralPath ${psQuote(result)} -Encoding UTF8 } catch {}`,
      `if ($ok) { Remove-Item -LiteralPath ${psQuote(installer)} -Force -ErrorAction SilentlyContinue } else { Log 'instalação NÃO confirmada; instalador mantido para diagnóstico' }`,
      `Log 'launcher concluído'`,
    ].join('\n');
  }
  if (platform === 'linux' && appImagePath) {
    return [
      '#!/bin/sh',
      `log=${shQuote(log)}; result=${shQuote(result)}; echo "$(date -Is) launcher iniciado" >> "$log" 2>/dev/null`,
      `n=0; while kill -0 ${safePid} 2>/dev/null && [ $n -lt 300 ]; do sleep 0.4; n=$((n+1)); done`,
      `ok=0`,
      `if cp ${shQuote(installer)} ${shQuote(appImagePath + '.new')} && chmod +x ${shQuote(appImagePath + '.new')}; then`,
      `  cp ${shQuote(appImagePath)} ${shQuote(appImagePath + '.bak')} 2>/dev/null || true`,
      `  if mv ${shQuote(appImagePath + '.new')} ${shQuote(appImagePath)}; then ok=1; fi`,
      `fi`,
      `printf '{"version":"%s","ok":%s,"at":"%s"}' ${shQuote(version || '')} "$([ $ok = 1 ] && echo true || echo false)" "$(date -Is)" > "$result" 2>/dev/null`,
      `if [ $ok = 1 ]; then rm -f ${shQuote(installer)}; else echo "$(date -Is) ERRO ao substituir o AppImage; versão antiga mantida" >> "$log" 2>/dev/null; rm -f ${shQuote(appImagePath + '.new')}; fi`,
      `nohup ${shQuote(appImagePath)} >>"$log" 2>&1 &`,
      `echo "$(date -Is) reaberto: ${appImagePath}" >> "$log" 2>/dev/null`,
    ].join('\n');
  }
  return null;
}

function launchInstaller(opts) {
  const script = buildInstallScript(opts);
  if (!script) return Promise.resolve(false);
  return new Promise(resolve => {
    let child;
    try {
      if (opts.platform === 'win32') {
        const file = path.join(path.dirname(opts.installer), 'instalar-atualizacao.ps1');
        // BOM: PowerShell 5.1 lê UTF-8 sem BOM como ANSI e corrompe acentos.
        fs.writeFileSync(file, '\ufeff' + script, 'utf8');
        child = spawn('cmd.exe', ['/c', 'start', '', '/min', 'powershell.exe', '-NoProfile',
          '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', file],
          { detached: true, stdio: 'ignore', windowsHide: true });
      } else {
        const file = path.join(path.dirname(opts.installer), 'instalar-atualizacao.sh');
        fs.writeFileSync(file, script, { mode: 0o755 });
        child = spawn('/bin/sh', [file], { detached: true, stdio: 'ignore' });
      }
    } catch { return resolve(false); }
    let done = false;
    child.once('error', () => { if (!done) { done = true; resolve(false); } });
    child.once('spawn', () => { if (!done) { done = true; child.unref(); resolve(true); } });
    setTimeout(() => { if (!done) { done = true; try { child.unref(); } catch {} resolve(true); } }, 3000);
  });
}

module.exports = { REPO, CHECK_INTERVAL_MS, POSTPONE_MS, decideAutoUpdate, pickAsset, expectedAssetName, installKind, assetSha256,
  checkForUpdate, downloadUpdate, verifyInstaller, buildInstallScript, launchInstaller };
