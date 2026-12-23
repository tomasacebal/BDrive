#!/usr/bin/env node
// Reproducible BDrive benchmark: throughput, API latency, concurrency, directory ops and resource use.
// Usage: node scripts/benchmark.mjs --binary build/bdrive.exe --label current [--json-out results.json]
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, platform, cpus, totalmem, release } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name, fallback = null) {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const binary = resolve(ROOT, argValue('--binary', platform() === 'win32' ? 'build/bdrive.exe' : 'build/bdrive'));
const label = argValue('--label', 'current');
const jsonOut = argValue('--json-out', null);
const iterations = Number(argValue('--iterations', '15'));
const dirItems = Number(argValue('--dir-items', '1000'));
if (!existsSync(binary)) { console.error(`Binary not found: ${binary}`); process.exit(2); }

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolvePort(p)); });
    srv.on('error', reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}
function summarize(values) {
  if (!values.length) return { n: 0, mean_ms: 0, p50_ms: 0, p95_ms: 0, p99_ms: 0, max_ms: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
  return {
    n: sorted.length,
    mean_ms: +mean.toFixed(3),
    p50_ms: +percentile(sorted, 50).toFixed(3),
    p95_ms: +percentile(sorted, 95).toFixed(3),
    p99_ms: +percentile(sorted, 99).toFixed(3),
    max_ms: +sorted[sorted.length - 1].toFixed(3),
  };
}

function readStats(pid) {
  try {
    if (platform() === 'win32') {
      const cmd = `$p = Get-Process -Id ${pid} -ErrorAction Stop; [pscustomobject]@{ cpu = $p.CPU; rss = $p.WorkingSet64; peak = $p.PeakWorkingSet64 } | ConvertTo-Json -Compress`;
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' }).trim();
      const j = JSON.parse(out);
      return { cpuSeconds: Number(j.cpu || 0), rssBytes: Number(j.rss || 0), peakRssBytes: Number(j.peak || j.rss || 0) };
    }
    if (platform() === 'linux') {
      const stat = execFileSync('cat', [`/proc/${pid}/stat`], { encoding: 'utf8' }).trim().split(' ');
      const ticks = Number(stat[13]) + Number(stat[14]);
      const status = execFileSync('cat', [`/proc/${pid}/status`], { encoding: 'utf8' });
      const rssKb = Number((status.match(/VmRSS:\s+(\d+)/) || [0, 0])[1]);
      const peakKb = Number((status.match(/VmHWM:\s+(\d+)/) || [0, rssKb])[1]);
      return { cpuSeconds: ticks / 100, rssBytes: rssKb * 1024, peakRssBytes: peakKb * 1024 };
    }
  } catch { /* ignore sampling errors */ }
  return { cpuSeconds: 0, rssBytes: 0, peakRssBytes: 0 };
}

class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  headers(extra = {}, mutation = false) {
    const h = { ...extra };
    if (this.cookie) h.Cookie = this.cookie;
    if (mutation) h['X-BDrive-Request'] = '1';
    return h;
  }
  async raw(method, path, { json, body, headers = {}, csrf = true, parse = true } = {}) {
    const h = this.headers(headers, csrf && method !== 'GET' && method !== 'HEAD');
    let payload = body;
    if (json !== undefined) { payload = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
    const t0 = performance.now();
    const res = await fetch(this.base + path, { method, headers: h, body: payload, redirect: 'manual' });
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const pair = sc.split(';')[0];
      if (pair.startsWith('bdrive_session=')) this.cookie = pair.endsWith('=') ? '' : pair;
    }
    let data = null;
    if (parse) {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) data = await res.json().catch(() => null);
      else data = Buffer.from(await res.arrayBuffer());
    } else await res.arrayBuffer();
    return { status: res.status, headers: res.headers, data, ms: performance.now() - t0 };
  }
  get(path, opts) { return this.raw('GET', path, opts); }
  post(path, json, opts = {}) { return this.raw('POST', path, { json, ...opts }); }
  put(path, body, opts = {}) { return this.raw('PUT', path, { body, ...opts }); }
  patch(path, json, opts = {}) { return this.raw('PATCH', path, { json, ...opts }); }
}

async function startServer() {
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'bdrive-bench-'));
  const env = { ...process.env, BDRIVE_HOST: '127.0.0.1', BDRIVE_PORT: String(port), BDRIVE_DATA_DIR: dataDir, BDRIVE_WEB_DIR: join(ROOT, 'web') };
  delete env.BDRIVE_COOKIE_SECURE; delete env.BDRIVE_DEPLOYMENT_MODE;
  const stderr = [];
  const proc = spawn(binary, [], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr.on('data', (d) => stderr.push(d.toString()));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  let healthy = false;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`Server exited early: ${stderr.join('')}`);
    try { const r = await fetch(base + '/api/health'); if (r.ok) { healthy = true; break; } } catch { /* retry */ }
    await sleep(100);
  }
  if (!healthy) { proc.kill(); throw new Error('Server did not become healthy'); }
  return { proc, port, base, dataDir };
}

async function legacyUpload(client, name, payload, parentId = null) {
  const init = await client.post('/api/uploads', { name, size: payload.length, parent_id: parentId });
  if (init.status !== 201) throw new Error(`init failed ${init.status} ${JSON.stringify(init.data)}`);
  const { upload_id, chunk_size } = init.data;
  let offset = 0;
  const chunkMs = [];
  while (offset < payload.length) {
    const end = Math.min(offset + chunk_size, payload.length);
    const res = await client.put(`/api/uploads/${upload_id}/chunk?offset=${offset}`, payload.subarray(offset, end), { headers: { 'Content-Type': 'application/octet-stream' } });
    if (res.status !== 200) throw new Error(`chunk failed ${res.status}`);
    chunkMs.push(res.ms);
    offset = res.data.received;
  }
  const done = await client.post(`/api/uploads/${upload_id}/complete`, {});
  if (done.status !== 201) throw new Error(`complete failed ${done.status} ${JSON.stringify(done.data)}`);
  return { item: done.data.item, chunkMs };
}

async function parallelUpload(client, name, payload, parentId = null) {
  const chunkSize = 524288;
  const init = await client.post('/api/uploads', { name, size: payload.length, parent_id: parentId, chunk_size: chunkSize, client_key: createHash('sha256').update(name + payload.length).digest('hex').slice(0, 24) });
  if (init.status !== 201) throw new Error(`parallel init failed ${init.status} ${JSON.stringify(init.data)}`);
  const { upload_id, chunk_count } = init.data;
  let next = 0;
  const workers = Array.from({ length: 4 }, async () => {
    for (;;) {
      const idx = next; next += 1;
      if (idx >= chunk_count) return;
      const start = idx * chunkSize;
      const part = payload.subarray(start, Math.min(start + chunkSize, payload.length));
      const hash = createHash('sha256').update(part).digest('hex');
      for (let attempt = 0; attempt <= 4; attempt += 1) {
        const res = await client.put(`/api/uploads/${upload_id}/chunk?index=${idx}`, part, { headers: { 'Content-Type': 'application/octet-stream', 'X-BDrive-Chunk-SHA256': hash } });
        if (res.status === 200) break;
        if (attempt === 4) throw new Error(`parallel chunk failed ${res.status}`);
      }
    }
  });
  await Promise.all(workers);
  const done = await client.post(`/api/uploads/${upload_id}/complete`, {});
  if (done.status !== 201) throw new Error(`parallel complete failed ${done.status} ${JSON.stringify(done.data)}`);
  return { item: done.data.item };
}

async function downloadRanges(client, fileId, size, chunk = 2 * 1024 * 1024) {
  const hash = createHash('sha256');
  let offset = 0;
  while (offset < size) {
    const len = Math.min(chunk, size - offset);
    const res = await fetch(`${client.base}/api/files/${fileId}/content?offset=${offset}&limit=${len}`, { headers: client.headers() });
    if (res.status !== 200 && res.status !== 206) throw new Error(`download failed ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    hash.update(buf);
    offset += buf.length;
    if (!buf.length) break;
  }
  return { hash: hash.digest('hex'), bytes: offset };
}

function machineInfo() {
  return {
    platform: platform(),
    os: platform() === 'win32' ? `Windows ${release()}` : `${platform()} ${release()}`,
    cpu: cpus()[0]?.model?.trim() || 'unknown',
    logical_cpus: cpus().length,
    memory_gib: +(totalmem() / 1024 ** 3).toFixed(2),
    node: process.version,
  };
}

async function main() {
  const server = await startServer();
  const { proc, base } = server;
  const client = new Client(base);
  const result = {
    label, binary: binary.replace(ROOT, '.'), timestamp: new Date().toISOString(), machine: machineInfo(),
    parameters: { directory_items: dirItems, latency_iterations: iterations, upload_sizes_mib: [1, 16, 64], download_chunk_kib: 2048 },
    uploads: {}, downloads: {}, directory_ops: {}, concurrency: {}, resources: {},
  };
  const initialStats = readStats(proc.pid);
  try {
    // Setup admin and benchmark folder.
    let r = await client.post('/api/setup', { name: 'Bench Admin', email: 'bench@example.com', password: 'Password123' });
    if (r.status !== 201) throw new Error(`setup failed ${r.status}`);
    const settingsProbe = await client.get('/api/settings');
    result.supports_settings = settingsProbe.status === 200;
    result.supports_parallel_chunks = settingsProbe.status === 200;
    r = await client.post('/api/folders', { name: 'bench-dir' });
    if (r.status !== 201) throw new Error('folder creation failed');
    const benchDir = r.data.id;
    const setupStart = performance.now();
    for (let i = 0; i < dirItems; i += 1) {
      const name = `item-${String(i).padStart(4, '0')}`;
      const res = await client.post('/api/folders', { name, parent_id: benchDir });
      if (res.status !== 201) throw new Error(`seed folder ${i} failed ${res.status}`);
    }
    result.directory_ops.seed_ms = +(performance.now() - setupStart).toFixed(1);

    // Throughput: sequential chunked upload / ranged download across file sizes.
    const fileSizes = [1, 16, 64];
    const uploaded = {};
    const workloadStart = performance.now();
    for (const mib of fileSizes) {
      const payload = randomBytes(mib * 1024 * 1024);
      const expected = createHash('sha256').update(payload).digest('hex');
      const t0 = performance.now();
      const timed = await legacyUpload(client, `bench-${mib}mb.bin`, payload);
      const sec = (performance.now() - t0) / 1000;
      result.uploads[`${mib}MiB`] = {
        bytes: payload.length,
        seconds: +sec.toFixed(3),
        throughput_mib_s: +(mib / sec).toFixed(2),
        chunk_latency_ms: summarize(timed.chunkMs),
      };
      uploaded[mib] = { item: timed.item, expected };
      const d0 = performance.now();
      const dl = await downloadRanges(client, timed.item.id, payload.length);
      const dsec = (performance.now() - d0) / 1000;
      if (dl.hash !== expected || dl.bytes !== payload.length) throw new Error('download checksum mismatch');
      result.downloads[`${mib}MiB`] = {
        bytes: payload.length, seconds: +dsec.toFixed(3), throughput_mib_s: +(mib / dsec).toFixed(2),
      };
    }
    if (result.supports_parallel_chunks) {
      await client.patch('/api/settings', { deployment_mode: 'cloudflare' });
      const mib = 64;
      const payload = randomBytes(mib * 1024 * 1024);
      const t0 = performance.now();
      const up = await parallelUpload(client, 'bench-parallel-64mb.bin', payload);
      const sec = (performance.now() - t0) / 1000;
      const expected = createHash('sha256').update(payload).digest('hex');
      const d0 = performance.now();
      const dl = await downloadRanges(client, up.item.id, payload.length);
      const dsec = (performance.now() - d0) / 1000;
      if (dl.hash !== expected) throw new Error('parallel upload checksum mismatch');
      result.uploads['64MiB_cloudflare_parallel'] = { bytes: payload.length, seconds: +sec.toFixed(3), throughput_mib_s: +(mib / sec).toFixed(2), chunks: Math.ceil(payload.length / 524288) };
      result.downloads['64MiB_after_parallel'] = { bytes: payload.length, seconds: +dsec.toFixed(3), throughput_mib_s: +(mib / dsec).toFixed(2) };
    }

    // Latency samples for main API operations.
    const ops = {
      list_directory: `/api/files?parent_id=${benchDir}`,
      search_directory: '/api/search?q=item-0500',
      root_listing: '/api/files?view=my',
      session_info: '/api/me',
      health: '/api/health',
      range_206: `/api/files/${uploaded[1].item.id}/content`,
    };
    for (const [name, path] of Object.entries(ops)) {
      const samples = [];
      // Warmup once (also verifies status).
      let warm;
      if (name === 'range_206') warm = await fetch(base + path, { headers: { ...client.headers(), Range: 'bytes=0-65535' } });
      else warm = await fetch(base + path, { headers: client.headers() });
      if (!warm.ok && warm.status !== 206) throw new Error(`warmup ${name} failed ${warm.status}`);
      await warm.arrayBuffer();
      for (let i = 0; i < iterations; i += 1) {
        const t0 = performance.now();
        const res = name === 'range_206'
          ? await fetch(base + path, { headers: { ...client.headers(), Range: 'bytes=0-65535' } })
          : await fetch(base + path, { headers: client.headers() });
        await res.arrayBuffer();
        if (res.status >= 400) throw new Error(`${name} failed ${res.status}`);
        samples.push(performance.now() - t0);
      }
      result.directory_ops[name] = summarize(samples);
    }

    // Concurrent requests against the large directory.
    const concurrency = 12;
    const tConc = performance.now();
    const concResults = await Promise.all(Array.from({ length: concurrency }, async () => {
      const res = await fetch(`${base}/api/files?parent_id=${benchDir}`, { headers: client.headers() });
      return { status: res.status, bytes: (await res.arrayBuffer()).byteLength };
    }));
    const concSec = (performance.now() - tConc) / 1000;
    if (concResults.some((x) => x.status !== 200)) throw new Error('concurrent listing failed');
    result.concurrency = { clients: concurrency, operation: 'list_directory', wall_seconds: +concSec.toFixed(3), requests_per_second: +(concurrency / concSec).toFixed(2) };

    // Resources.
    const endStats = readStats(proc.pid);
    result.resources = {
      peak_rss_mib: +((endStats.peakRssBytes || endStats.rssBytes) / 1024 ** 2).toFixed(1),
      final_rss_mib: +(endStats.rssBytes / 1024 ** 2).toFixed(1),
      server_cpu_seconds: +(endStats.cpuSeconds - initialStats.cpuSeconds).toFixed(3),
      workload_seconds: +((performance.now() - workloadStart) / 1000).toFixed(3),
    };
    result.ok = true;
  } catch (err) {
    result.ok = false; result.error = String(err?.stack || err);
  } finally {
    try { proc.kill(); } catch { /* ignore */ }
    await sleep(300);
    try { rmSync(server.dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(JSON.stringify(result, null, 2));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}

main().catch((err) => { console.error(err); process.exit(2); });
