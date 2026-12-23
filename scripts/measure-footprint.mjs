#!/usr/bin/env node
// Measures BDrive deployment footprint: binary/web asset sizes, idle RSS/CPU, DB size and upload disk overhead.
// Usage: node scripts/measure-footprint.mjs [--binary build/bdrive.exe] [--idle-seconds 5] [--json-out docs/benchmarks/footprint-current.json]
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, platform, cpus, totalmem, release } from 'node:os';
import { join, resolve, dirname, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const binary = resolve(ROOT, arg('--binary', platform() === 'win32' ? 'build/bdrive.exe' : 'build/bdrive'));
const idleSec = Number(arg('--idle-seconds', '5'));
const jsonOut = arg('--json-out', null);
if (!existsSync(binary)) { console.error(`Binary not found: ${binary}`); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function walk(dir) {
  let out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out = out.concat(walk(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}
function webBreakdown(dir) {
  const files = walk(dir).map((full) => ({ path: relative(dir, full).replaceAll('\\', '/'), size: statSync(full).size }));
  const groups = {};
  for (const f of files) {
    const top = f.path.startsWith('static/') ? 'static' : f.path.endsWith('.css') ? 'css' : f.path.endsWith('.html') ? 'html' : 'js';
    if (!groups[top]) groups[top] = { files: 0, bytes: 0 };
    groups[top].files += 1; groups[top].bytes += f.size;
  }
  return { total_files: files.length, total_bytes: files.reduce((a, f) => a + f.size, 0), by_group: groups, files: args.includes('--list-files') ? files : undefined };
}
function dirUsage(dir) {
  if (!existsSync(dir)) return { files: 0, bytes: 0 };
  const files = walk(dir);
  return { files: files.length, bytes: files.reduce((a, f) => a + statSync(f).size, 0) };
}
function readStats(pid) {
  try {
    if (platform() === 'win32') {
      const cmd = `$p = Get-Process -Id ${pid} -ErrorAction Stop; [pscustomobject]@{ cpu = $p.CPU; rss = $p.WorkingSet64; peak = $p.PeakWorkingSet64 } | ConvertTo-Json -Compress`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', timeout: 8000 }).trim();
      const j = JSON.parse(out);
      return { available: true, cpuSeconds: Number(j.cpu || 0), rssBytes: Number(j.rss || 0), peakRssBytes: Number(j.peak || j.rss || 0) };
    }
    if (platform() === 'linux') {
      const stat = execFileSync('cat', [`/proc/${pid}/stat`], { encoding: 'utf8' }).trim().split(' ');
      const ticks = Number(stat[13]) + Number(stat[14]);
      const status = execFileSync('cat', [`/proc/${pid}/status`], { encoding: 'utf8' });
      const rss = Number((status.match(/VmRSS:\s+(\d+)/) || [0, 0])[1]) * 1024;
      const peak = Number((status.match(/VmHWM:\s+(\d+)/) || [0, rss / 1024])[1]) * 1024;
      return { available: true, cpuSeconds: ticks / 100, rssBytes: rss, peakRssBytes: peak };
    }
  } catch { /* ignore */ }
  return { available: false, cpuSeconds: 0, rssBytes: 0, peakRssBytes: 0 };
}
function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
}
function mib(bytes, digits = 2) { return +(bytes / 1024 ** 2).toFixed(digits); }

async function main() {
  const binaryBytes = statSync(binary).size;
  const web = webBreakdown(join(ROOT, 'web'));
  const result = {
    timestamp: new Date().toISOString(),
    binary: binary.replace(ROOT, '.'),
    machine: { platform: platform(), os: `${platform()} ${release()}`, cpu: cpus()[0]?.model?.trim() || 'unknown', logical_cpus: cpus().length, memory_gib: +(totalmem() / 1024 ** 3).toFixed(2), node: process.version },
    footprint: {
      server_binary_bytes: binaryBytes,
      server_binary_mib: mib(binaryBytes),
      web_assets_files: web.total_files,
      web_assets_bytes: web.total_bytes,
      web_assets_mib: mib(web.total_bytes),
      web_assets_by_group: web.by_group,
      deploy_payload_bytes: binaryBytes + web.total_bytes,
      deploy_payload_mib: mib(binaryBytes + web.total_bytes),
    },
    ok: false,
  };
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'bdrive-footprint-'));
  const env = { ...process.env, BDRIVE_HOST: '127.0.0.1', BDRIVE_PORT: String(port), BDRIVE_DATA_DIR: dataDir, BDRIVE_WEB_DIR: join(ROOT, 'web') };
  delete env.BDRIVE_COOKIE_SECURE; delete env.BDRIVE_DEPLOYMENT_MODE; delete env.BDRIVE_ENV_FILE;
  const proc = spawn(binary, [], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'pipe'] });
  const stderr = []; proc.stderr.on('data', (d) => stderr.push(d.toString()));
  const base = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 15000;
    for (;;) {
      if (proc.exitCode !== null) throw new Error(`server exited: ${stderr.join('')}`);
      try { const r = await fetch(base + '/api/health'); if (r.ok) break; } catch { /* retry */ }
      if (Date.now() > deadline) throw new Error('server not healthy');
      await sleep(100);
    }
    await sleep(1000);
    let s0 = readStats(proc.pid);
    const idleStart = Date.now();
    await sleep(idleSec * 1000);
    let s1 = readStats(proc.pid);
    const idleWall = (Date.now() - idleStart) / 1000;
    result.idle = {
      measured_seconds: +idleWall.toFixed(2),
      rss_mib: s1.available ? mib(s1.rssBytes) : null,
      peak_rss_mib: s1.available ? mib(s1.peakRssBytes) : null,
      cpu_seconds_consumed: s1.available ? +(s1.cpuSeconds - s0.cpuSeconds).toFixed(3) : null,
      cpu_utilization_percent: s1.available ? +(((s1.cpuSeconds - s0.cpuSeconds) / idleWall) * 100).toFixed(2) : null,
    };
    // Setup admin and measure fresh data files.
    const setup = await fetch(base + '/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BDrive-Request': '1' }, body: JSON.stringify({ name: 'Footprint Admin', email: 'footprint@example.com', password: 'Password123' }) });
    if (setup.status !== 201) throw new Error(`setup failed ${setup.status}`);
    const cookie = (setup.headers.getSetCookie ? setup.headers.getSetCookie() : []).map((s) => s.split(';')[0]).find((s) => s.startsWith('bdrive_session='));
    const fresh = dirUsage(dataDir);
    result.storage = {
      fresh_data_files: fresh.files,
      fresh_data_bytes: fresh.bytes,
      fresh_data_kib: +(fresh.bytes / 1024).toFixed(1),
      fresh_database_kib: +(statSync(join(dataDir, 'bdrive.db')).size / 1024).toFixed(1),
    };
    // Upload 1 MiB to measure blob + DB/WAL disk overhead.
    const size = 1024 * 1024;
    const payload = randomBytes(size);
    const initRes = await fetch(base + '/api/uploads', { method: 'POST', headers: { Cookie: cookie, 'X-BDrive-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'footprint-1mib.bin', size, parent_id: null }) });
    if (initRes.status !== 201) throw new Error(`upload init ${initRes.status}`);
    const init = await initRes.json();
    let offset = 0;
    while (offset < size) {
      const end = Math.min(offset + init.chunk_size, size);
      const res = await fetch(base + `/api/uploads/${init.upload_id}/chunk?offset=${offset}`, { method: 'PUT', headers: { Cookie: cookie, 'X-BDrive-Request': '1', 'Content-Type': 'application/octet-stream' }, body: payload.subarray(offset, end) });
      if (res.status !== 200) throw new Error(`chunk ${res.status}`);
      offset = (await res.json()).received;
    }
    const done = await fetch(base + `/api/uploads/${init.upload_id}/complete`, { method: 'POST', headers: { Cookie: cookie, 'X-BDrive-Request': '1', 'Content-Type': 'application/json' }, body: '{}' });
    if (done.status !== 201) throw new Error(`complete ${done.status}`);
    const afterUpload = dirUsage(dataDir);
    const blobsDir = join(dataDir, 'blobs');
    const blobFiles = readdirSync(blobsDir).map((name) => statSync(join(blobsDir, name)).size);
    const s2 = readStats(proc.pid);
    result.storage.after_1mib_upload = {
      file_bytes: size,
      data_files: afterUpload.files,
      data_bytes: afterUpload.bytes,
      data_kib: +(afterUpload.bytes / 1024).toFixed(1),
      data_growth_bytes: afterUpload.bytes - fresh.bytes,
      data_growth_mib: mib(afterUpload.bytes - fresh.bytes, 3),
      blob_count: blobFiles.length,
      blob_bytes: blobFiles.reduce((a, b) => a + b, 0),
      database_kib: +(statSync(join(dataDir, 'bdrive.db')).size / 1024).toFixed(1),
      wal_kib: existsSync(join(dataDir, 'bdrive.db-wal')) ? +(statSync(join(dataDir, 'bdrive.db-wal')).size / 1024).toFixed(1) : 0,
      peak_rss_after_upload_mib: s2.available ? mib(s2.peakRssBytes) : null,
    };
    result.ok = true;
  } catch (err) {
    result.error = String(err?.stack || err);
    if (stderr.length) result.server_stderr_tail = stderr.join('').slice(-800);
  } finally {
    try { proc.kill(); } catch { /* ignore */ }
    await sleep(250);
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(JSON.stringify(result, null, 2));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
main().catch((e) => { console.error(e); process.exit(2); });
