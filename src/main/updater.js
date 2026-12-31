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
function pickAsset(assets, platform) {
  const list = (assets || []).filter(a => a && a.name && a.browser_download_url);
  const byExt = ext => list.find(a => a.name.toLowerCase().endsWith(ext));
  if (platform === 'win32') return byExt('.exe') || byExt('.msi') || null;
  if (platform === 'linux') return byExt('.appimage') || byExt('.deb') || null;
  if (platform === 'darwin') return byExt('.dmg') || byExt('.zip') || null;
  return null;
}

function assetSha256(asset) {
  const d = String((asset && asset.digest) || '');
  const m = d.match(/sha256:([0-9a-f]{64})/i);
  return m ? m[1].toLowerCase() : null;
}

async function checkForUpdate(currentVersion, fetchFn, platform) {
  const doFetch = fetchFn || fetch;
  try {
    const res = await doFetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { 'User-Agent': 'Orion-Navegador', Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return { available: false, state: 'idle', reason: 'sem release publicada (HTTP ' + res.status + ')' };
    const data = await res.json();
    const latest = String(data.tag_name || '').replace(/^v/, '');
    const asset = pickAsset(data.assets, platform || process.platform);
    return {
      available: !!latest && compareVersions(latest, currentVersion) > 0,
      state: 'idle', latest, url: data.html_url || `https://github.com/${REPO}/releases`,
      asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size || 0, sha256: assetSha256(asset) } : null,
    };
  } catch (e) {
    return { available: false, state: 'error', reason: String(e && e.message || e) };
  }
}

// Baixa o instalador para <userData>/updates conferindo tamanho e SHA-256.
// Nunca toca em perfis/logins (ficam fora dessa pasta).
async function downloadUpdate(info, updatesDir, fetchFn, onProgress) {
  if (!info.asset) throw new Error('release sem instalador para esta plataforma');
  const doFetch = fetchFn || fetch;
  fs.mkdirSync(updatesDir, { recursive: true });
  const dest = path.join(updatesDir, path.basename(info.asset.name));
  const tmp = dest + '.part';
  const res = await doFetch(info.asset.url, { headers: { 'User-Agent': 'Orion-Navegador' } });
  if (!res.ok || !res.body) throw new Error('download recusado (HTTP ' + res.status + ')');
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(tmp);
  let received = 0;
  const total = info.asset.size || Number(res.headers.get('content-length')) || 0;
  for await (const chunk of res.body) {
    hash.update(chunk); received += chunk.length;
    if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
    if (onProgress && total) onProgress(Math.round(received / total * 100));
  }
  await new Promise((resolve, reject) => out.end(err => err ? reject(err) : resolve()));
  if (total && received !== total) { fs.rmSync(tmp, { force: true }); throw new Error('download incompleto'); }
  if (info.asset.sha256 && hash.digest('hex') !== info.asset.sha256) {
    fs.rmSync(tmp, { force: true });
    throw new Error('SHA-256 não confere — arquivo descartado');
  }
  fs.renameSync(tmp, dest);
  return dest;
}

const psQuote = s => "'" + String(s).replace(/'/g, "''") + "'";
const shQuote = s => "'" + String(s).replace(/'/g, "'\\''") + "'";

// Script que espera o Orion fechar, instala em silêncio e reabre.
// Só apaga o instalador temporário; perfis/logins (userData) nunca são tocados.
function buildInstallScript({ platform, installer, exePath, pid, appImagePath, logPath }) {
  const log = logPath || path.join(path.dirname(installer), 'atualizacao.log');
  if (platform === 'win32') {
    const isMsi = installer.toLowerCase().endsWith('.msi');
    const installerName = path.win32.basename(installer).replace(/\.exe$/i, '');
    const run = isMsi
      ? `$p = Start-Process msiexec.exe -ArgumentList '/i', ${psQuote(installer)}, '/qn', '/norestart' -PassThru; $p.WaitForExit(); Log ('msiexec saiu com ' + $p.ExitCode)`
      : `$p = Start-Process ${psQuote(installer)} -ArgumentList '/S' -PassThru; $p.WaitForExit(); Log ('instalador saiu com ' + $p.ExitCode)`;
    return [
      `$ErrorActionPreference = 'Continue'`,
      `$log = ${psQuote(log)}`,
      `function Log($m) { try { Add-Content -LiteralPath $log -Value ((Get-Date -Format o) + ' ' + $m) } catch {} }`,
      `Log 'launcher iniciado; aguardando o Orion fechar'`,
      `$deadline = (Get-Date).AddMinutes(2)`,
      `while ((Get-Process -Id ${pid} -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 400 }`,
      `try { ${run} } catch { Log ('erro no instalador: ' + $_.Exception.Message) }`,
      // NSIS assistido pode gerar processo filho: espera ele sumir antes de reabrir/apagar.
      `$deadline = (Get-Date).AddMinutes(5)`,
      `while ((Get-Process -Name ${psQuote(installerName)} -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }`,
      `$candidates = @(${psQuote(exePath)}, (Join-Path $env:LOCALAPPDATA 'Programs\\Orion Navegador\\Orion Navegador.exe'), (Join-Path $env:ProgramFiles 'Orion Navegador\\Orion Navegador.exe'))`,
      `$opened = $false`,
      `for ($i = 0; $i -lt 30 -and -not $opened; $i++) { foreach ($exe in $candidates) { if ($exe -and (Test-Path -LiteralPath $exe)) { try { Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe); Log ('reaberto: ' + $exe); $opened = $true; break } catch { Log ('falha ao reabrir ' + $exe + ': ' + $_.Exception.Message) } } }; if (-not $opened) { Start-Sleep -Seconds 1 } }`,
      `if (-not $opened) { Log 'ERRO: executável não encontrado para reabrir' }`,
      `Remove-Item -LiteralPath ${psQuote(installer)} -Force -ErrorAction SilentlyContinue`,
      `Log 'launcher concluído'`,
    ].join('\n');
  }
  if (platform === 'linux' && appImagePath) {
    return [
      '#!/bin/sh',
      `log=${shQuote(log)}; echo "$(date -Is) launcher iniciado" >> "$log" 2>/dev/null`,
      `while kill -0 ${pid} 2>/dev/null; do sleep 0.4; done`,
      `cp ${shQuote(installer)} ${shQuote(appImagePath + '.new')} && chmod +x ${shQuote(appImagePath + '.new')} && mv ${shQuote(appImagePath + '.new')} ${shQuote(appImagePath)}`,
      `rm -f ${shQuote(installer)}`,
      `nohup ${shQuote(appImagePath)} >>"$log" 2>&1 &`,
      `echo "$(date -Is) reaberto: ${appImagePath}" >> "$log" 2>/dev/null`,
    ].join('\n');
  }
  return null;
}

function launchInstaller(opts) {
  const script = buildInstallScript(opts);
  if (!script) return false;
  if (opts.platform === 'win32') {
    const file = path.join(path.dirname(opts.installer), 'instalar-atualizacao.ps1');
    fs.writeFileSync(file, script);
    // cmd start desvincula do processo pai: o launcher sobrevive ao app.quit().
    spawn('cmd.exe', ['/c', 'start', '', '/min', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', file],
      { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else {
    const file = path.join(path.dirname(opts.installer), 'instalar-atualizacao.sh');
    fs.writeFileSync(file, script, { mode: 0o755 });
    spawn('/bin/sh', [file], { detached: true, stdio: 'ignore' }).unref();
  }
  return true;
}

module.exports = { REPO, CHECK_INTERVAL_MS, POSTPONE_MS, decideAutoUpdate, pickAsset, assetSha256,
  checkForUpdate, downloadUpdate, buildInstallScript, launchInstaller };
