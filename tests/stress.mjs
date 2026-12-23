#!/usr/bin/env node
// Sustained mixed-load stress test for BDrive.
// Boots the built binary on a fresh temp data dir, runs concurrent upload/download/list/search
// workers, verifies SHA-256 integrity, no 5xx, memory/CPU bounds, race handling and cleanup.
//
// Usage: node tests/stress.mjs [--binary build/bdrive.exe] [--duration 12] [--workers 12]
//        [--seed-items 120] [--max-rss-mib 192] [--json-out docs/benchmarks/stress-current.json]
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, platform, cpus, totalmem, release } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argValue(name, fallback = null) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const binary = resolve(ROOT, argValue('--binary', platform() === 'win32' ? 'build/bdrive.exe' : 'build/bdrive'));
const durationSec = Number(argValue('--duration', '12'));
const workerCount = Math.max(4, Number(argValue('--workers', '12')));
const seedItems = Math.max(20, Number(argValue('--seed-items', '120')));
const maxRssMiB = Number(argValue('--max-rss-mib', '192'));
const jsonOut = argValue('--json-out', null);
if (!existsSync(binary)) { console.error(`Binary not found: ${binary}`); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }
function freePort() {
  return new Promise((resolvePort, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolvePort(p)); });
    s.on('error', reject);
  });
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
  } catch { /* stats unavailable */ }
  return { available: false, cpuSeconds: 0, rssBytes: 0, peakRssBytes: 0 };
}
function summary(values) {
  if (!values.length) return { n: 0, p50_ms: 0, p95_ms: 0, p99_ms: 0, max_ms: 0 };
  const s = [...values].sort((a, b) => a - b);
  const pct = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
  return { n: s.length, p50_ms: +pct(50).toFixed(2), p95_ms: +pct(95).toFixed(2), p99_ms: +pct(99).toFixed(2), max_ms: +s[s.length - 1].toFixed(2) };
}

class Http {
  constructor(base) { this.base = base; this.cookie = ''; }
  head(method, extra = {}) {
    const h = { ...extra };
    if (this.cookie) h.Cookie = this.cookie;
    if (method !== 'GET' && method !== 'HEAD') h['X-BDrive-Request'] = '1';
    return h;
  }
  async fetch(method, path, { json, body, headers = {} } = {}) {
    const h = this.head(method, headers);
    let payload = body;
    if (json !== undefined) { payload = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
    const t0 = performance.now();
    const res = await fetch(this.base + path, { method, headers: h, body: payload, signal: AbortSignal.timeout(60000) });
    const ms = performance.now() - t0;
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const pair = sc.split(';')[0];
      if (pair.startsWith('bdrive_session=')) this.cookie = pair.endsWith('=') ? '' : pair;
    }
    return { res, ms };
  }
  async json(method, path, opts = {}) {
    const { res, ms } = await this.fetch(method, path, opts);
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json().catch(() => null) : await res.text().catch(() => '');
    return { status: res.status, data, ms, headers: res.headers };
  }
  async bytes(path, headers = {}) {
    const { res, ms } = await this.fetch('GET', path, { headers });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, ms, headers: res.headers, buf };
  }
}

async function startServer() {
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'bdrive-stress-'));
  const env = { ...process.env, BDRIVE_HOST: '127.0.0.1', BDRIVE_PORT: String(port), BDRIVE_DATA_DIR: dataDir, BDRIVE_WEB_DIR: join(ROOT, 'web') };
  delete env.BDRIVE_COOKIE_SECURE; delete env.BDRIVE_DEPLOYMENT_MODE; delete env.BDRIVE_MAX_REQUEST_BYTES;
  const stderr = [];
  const proc = spawn(binary, [], { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr.on('data', (d) => stderr.push(d.toString()));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`Server exited early: ${stderr.join('')}`);
    try { const r = await fetch(base + '/api/health'); if (r.ok) return { proc, base, dataDir, stderr }; } catch { /* retry */ }
    await sleep(100);
  }
  proc.kill();
  throw new Error('Server did not become healthy');
}

async function main() {
  const server = await startServer();
  const { proc, base, dataDir } = server;
  const http = new Http(base);
  const statsStart = readStats(proc.pid);
  const startedAt = Date.now();
  const result = {
    ok: false,
    timestamp: new Date().toISOString(),
    binary: binary.replace(ROOT, '.'),
    machine: { platform: platform(), os: `${platform()} ${release()}`, cpu: cpus()[0]?.model?.trim() || 'unknown', logical_cpus: cpus().length, memory_gib: +(totalmem() / 1024 ** 3).toFixed(2), node: process.version },
    parameters: { duration_s: durationSec, workers: workerCount, seed_items: seedItems, max_rss_mib: maxRssMiB, file_sizes_bytes: [16384, 131072, 524288, 1572864] },
    counts: {}, latency_ms: {}, errors: {}, integrity: {}, cleanup: {}, resources: {},
  };
  const unexpected = [];
  const serverErrors = [];
  const metrics = { upload_init: [], upload_chunk: [], upload_complete: [], download: [], list: [], search: [], range: [] };
  const pool = [];
  let stressDir = 0;
  let benchDir = 0;
  let chunkSize = 524288;

  async function expectOk(label, method, path, opts, metric) {
    let r;
    try { r = await http.json(method, path, opts); } catch (err) {
      const e = `${label}: network error ${err?.message || err}`; unexpected.push(e); serverErrors.push(e); throw new Error(e);
    }
    if (r.ms !== undefined && metric) metrics[metric].push(r.ms);
    if (r.status >= 500) {
      const e = `${label}: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`;
      unexpected.push(e); serverErrors.push(e); throw new Error(e);
    }
    if (r.status < 200 || r.status >= 300) {
      const e = `${label}: unexpected HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`;
      unexpected.push(e); throw new Error(e);
    }
    return r;
  }

  try {
    // Setup and deterministic seed for directory/search pressure.
    let r = await http.json('POST', '/api/setup', { json: { name: 'Stress Admin', email: 'stress@example.com', password: 'Password123' } });
    if (r.status !== 201) throw new Error(`setup failed: ${r.status}`);
    const patch = await http.json('PATCH', '/api/settings', { json: { deployment_mode: 'cloudflare' } });
    if (patch.status === 200) chunkSize = Number(patch.data.upload_chunk_bytes) || chunkSize;
    let created = await expectOk('create stress folder', 'POST', '/api/folders', { json: { name: 'stress-root' } });
    stressDir = created.data.id;
    created = await expectOk('create bench folder', 'POST', '/api/folders', { json: { name: 'stress-seed' } });
    benchDir = created.data.id;
    for (let i = 0; i < seedItems; i += 1) {
      await expectOk('seed folder', 'POST', '/api/folders', { json: { name: `seed-${String(i).padStart(4, '0')}`, parent_id: benchDir } });
    }

    const deadline = Date.now() + durationSec * 1000;
    let stop = false;
    const counts = { uploaded_files: 0, downloaded_files: 0, lists: 0, searches: 0, chunk_uploads: 0, range_206: 0 };
    const workerErrors = [];
    const sizes = [16384, 131072, 524288, 1572864];
    const uploadWorkers = Math.max(1, Math.floor(workerCount / 4));
    const downloadWorkers = Math.max(1, Math.floor(workerCount / 4));
    const listWorkers = Math.max(1, Math.floor(workerCount / 4));
    const searchWorkers = Math.max(1, workerCount - uploadWorkers - downloadWorkers - listWorkers);

    async function uploadOne(workerId, fileSeq) {
      const size = sizes[(workerId + fileSeq) % sizes.length];
      const payload = randomBytes(size);
      const expected = sha256(payload);
      const name = `stress-${workerId}-${fileSeq}-${randomBytes(4).toString('hex')}.bin`;
      const key = randomBytes(12).toString('hex');
      const init = await expectOk('upload init', 'POST', '/api/uploads', {
        json: { name, size, parent_id: stressDir, chunk_size: chunkSize, client_key: key, checksum: expected },
      }, 'upload_init');
      if (init.status !== 201 || init.data.chunk_count !== Math.ceil(size / chunkSize)) throw new Error(`bad upload init ${JSON.stringify(init.data)}`);
      const uploadId = init.data.upload_id;
      const chunkCount = init.data.chunk_count;
      let nextChunk = 0;
      async function chunkWorker() {
        for (;;) {
          const idx = nextChunk; nextChunk += 1;
          if (idx >= chunkCount) return;
          const start = idx * chunkSize;
          const part = payload.subarray(start, Math.min(start + chunkSize, size));
          const hash = sha256(part);
          const res = await http.json('PUT', `/api/uploads/${uploadId}/chunk?index=${idx}`, {
            body: part, headers: { 'Content-Type': 'application/octet-stream', 'X-BDrive-Chunk-SHA256': hash },
          });
          if (res.ms !== undefined) metrics.upload_chunk.push(res.ms);
          if (res.status !== 200) {
            const e = `chunk upload ${uploadId}[${idx}] HTTP ${res.status} ${JSON.stringify(res.data)}`;
            unexpected.push(e); throw new Error(e);
          }
          counts.chunk_uploads += 1;
        }
      }
      await Promise.all(Array.from({ length: Math.min(2, chunkCount) }, () => chunkWorker()));
      const done = await expectOk('upload complete', 'POST', `/api/uploads/${uploadId}/complete`, { json: {} }, 'upload_complete');
      if (done.status !== 201 || done.data.checksum !== expected || done.data.item.size !== size || done.data.version_no !== 1) {
        throw new Error(`integrity mismatch on complete for ${name}: ${JSON.stringify(done.data).slice(0, 300)}`);
      }
      pool.push({ id: done.data.item.id, name, size, sha: expected });
      counts.uploaded_files += 1;
      return done.data.item;
    }

    async function downloadOne() {
      const entry = pool[Math.floor(Math.random() * pool.length)];
      const windows = Math.max(1, Math.ceil(entry.size / (2 * 1024 * 1024)));
      const hash = createHash('sha256');
      let offset = 0;
      let total = 0;
      for (let w = 0; w < windows; w += 1) {
        const len = Math.min(2 * 1024 * 1024, entry.size - offset);
        const res = await http.bytes(`/api/files/${entry.id}/content?offset=${offset}&limit=${len}`);
        if (res.ms !== undefined) metrics.download.push(res.ms);
        if (res.status !== 200 && res.status !== 206) {
          const e = `download ${entry.id} HTTP ${res.status}`; unexpected.push(e); throw new Error(e);
        }
        hash.update(res.buf);
        total += res.buf.length;
        offset += len;
      }
      if (total !== entry.size || hash.digest('hex') !== entry.sha) {
        throw new Error(`download integrity mismatch for ${entry.name} (${total}/${entry.size})`);
      }
      counts.downloaded_files += 1;
    }

    async function rangeCheck() {
      if (pool.length === 0) return;
      const entry = pool[Math.floor(Math.random() * pool.length)];
      const res = await http.bytes(`/api/files/${entry.id}/content`, { Range: 'bytes=0-65535' });
      if (res.ms !== undefined) metrics.range.push(res.ms);
      const wantLen = Math.min(65536, entry.size);
      const cr = res.headers.get('content-range') || '';
      if (res.status !== 206 || res.buf.length !== wantLen || !cr.startsWith(`bytes 0-${wantLen - 1}/`)) {
        const e = `range invalid for ${entry.id}: ${res.status} len=${res.buf.length} cr=${cr}`; unexpected.push(e); throw new Error(e);
      }
      counts.range_206 += 1;
    }

    async function uploadWorker(id) {
      let seq = 0;
      try {
        while (!stop && Date.now() < deadline) {
          seq += 1;
          await uploadOne(id, seq);
        }
      } catch (err) { workerErrors.push(`upload-${id}: ${err.message}`); stop = true; }
    }
    async function downloadWorker(id) {
      try {
        let iter = 0;
        while (!stop && Date.now() < deadline) {
          iter += 1;
          if (pool.length === 0) { await sleep(20); continue; }
          await downloadOne();
          if (iter % 3 === 0) await rangeCheck();
        }
      } catch (err) { workerErrors.push(`download-${id}: ${err.message}`); stop = true; }
    }
    async function listWorker(id) {
      try {
        let iter = 0;
        while (!stop && Date.now() < deadline) {
          iter += 1;
          const target = (iter + id) % 2 === 0 ? stressDir : benchDir;
          const res = await expectOk('list', 'GET', `/api/files?parent_id=${target}`, {}, 'list');
          if (!Array.isArray(res.data.items)) throw new Error('list response has no items array');
          if (target === benchDir && res.data.items.length < seedItems) throw new Error(`seed listing truncated: ${res.data.items.length}`);
          if (target === stressDir && pool.length > 0) {
            const sample = pool[Math.floor(Math.random() * pool.length)];
            if (!res.data.items.some((it) => it.id === sample.id)) throw new Error(`completed file ${sample.name} missing from listing`);
          }
          counts.lists += 1;
        }
      } catch (err) { workerErrors.push(`list-${id}: ${err.message}`); stop = true; }
    }
    async function searchWorker(id) {
      try {
        let iter = 0;
        while (!stop && Date.now() < deadline) {
          iter += 1;
          const q = (iter + id) % 2 === 0 ? 'stress-' : 'seed-00';
          const res = await expectOk('search', 'GET', `/api/search?q=${encodeURIComponent(q)}`, {}, 'search');
          if (!Array.isArray(res.data.items)) throw new Error('search response has no items array');
          if (q === 'stress-' && res.data.items.some((it) => !String(it.name).includes('stress-'))) throw new Error('search returned non-matching item');
          counts.searches += 1;
        }
      } catch (err) { workerErrors.push(`search-${id}: ${err.message}`); stop = true; }
    }

    const workers = [];
    for (let i = 0; i < uploadWorkers; i += 1) workers.push(uploadWorker(i + 1));
    for (let i = 0; i < downloadWorkers; i += 1) workers.push(downloadWorker(i + 1));
    for (let i = 0; i < listWorkers; i += 1) workers.push(listWorker(i + 1));
    for (let i = 0; i < searchWorkers; i += 1) workers.push(searchWorker(i + 1));
    const loadStart = Date.now();
    await Promise.all(workers);
    const loadWall = (Date.now() - loadStart) / 1000;
    stop = true;
    if (workerErrors.length) unexpected.push(...workerErrors);
    result.counts = { ...counts, total_http: Object.values(metrics).reduce((a, b) => a + b.length, 0) + 4 };
    result.latency_ms = Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, summary(v)]));

    // Race: two different chunks for the same slot -> one 200, one 409, never 5xx.
    const raceSize = chunkSize;
    const raceName = `race-conflict-${randomBytes(4).toString('hex')}.bin`;
    const raceInit = await expectOk('race init', 'POST', '/api/uploads', { json: { name: raceName, size: raceSize, parent_id: stressDir, chunk_size: raceSize, client_key: randomBytes(12).toString('hex') } });
    const raceId = raceInit.data.upload_id;
    const bodyA = randomBytes(raceSize); const bodyB = randomBytes(raceSize);
    const raceResults = await Promise.all([bodyA, bodyB].map((buf) => http.json('PUT', `/api/uploads/${raceId}/chunk?index=0`, {
      body: buf, headers: { 'Content-Type': 'application/octet-stream', 'X-BDrive-Chunk-SHA256': sha256(buf) },
    })));
    const raceStatuses = raceResults.map((x) => x.status).sort((a, b) => a - b);
    if (raceStatuses[0] !== 200 || raceStatuses[1] !== 409) unexpected.push(`chunk race expected [200,409], got [${raceStatuses}]`);
    if (raceResults.some((x) => x.status >= 500)) serverErrors.push(`chunk race 5xx [${raceResults.map((x) => x.status)}]`);
    const raceAbort = await http.json('DELETE', `/api/uploads/${raceId}`);
    if (raceAbort.status !== 204) unexpected.push(`race abort returned ${raceAbort.status}`);
    result.errors.chunk_conflict_race = { statuses: raceStatuses, expected: [200, 409] };

    // Race: concurrent identical completion calls are idempotent and create one file.
    const idemName = `race-idempotent-${randomBytes(4).toString('hex')}.bin`;
    const idemInit = await expectOk('idempotent init', 'POST', '/api/uploads', { json: { name: idemName, size: 5, parent_id: stressDir, chunk_size: chunkSize, client_key: randomBytes(12).toString('hex') } });
    const idemId = idemInit.data.upload_id;
    const hello = Buffer.from('hello');
    await expectOk('idempotent chunk', 'PUT', `/api/uploads/${idemId}/chunk?index=0`, { body: hello, headers: { 'Content-Type': 'application/octet-stream', 'X-BDrive-Chunk-SHA256': sha256(hello) } });
    const completes = await Promise.all(Array.from({ length: 5 }, () => http.json('POST', `/api/uploads/${idemId}/complete`, { json: {} })));
    const completeStatuses = completes.map((x) => x.status);
    const ids = new Set(completes.map((x) => x.data?.item?.id));
    if (completeStatuses.some((s) => s !== 201) || ids.size !== 1 || completes.some((x) => x.data?.checksum !== sha256(hello))) {
      unexpected.push(`concurrent complete failed: statuses=${completeStatuses} ids=${[...ids]}`);
    }
    result.errors.idempotent_complete_race = { statuses: completeStatuses, distinct_file_ids: ids.size };
    pool.push({ id: [...ids][0], name: idemName, size: 5, sha: sha256(hello) });

    // Expected validation errors: 4xx, never 5xx.
    const errorChecks = [];
    const badChunk = await http.json('PUT', `/api/uploads/${idemId}/chunk?index=0`, { body: Buffer.from('hello'), headers: { 'Content-Type': 'application/octet-stream', 'X-BDrive-Chunk-SHA256': '0'.repeat(64) } });
    errorChecks.push({ case: 'completed upload chunk', status: badChunk.status, ok: badChunk.status === 409 });
    const missingFile = await http.json('GET', '/api/files/999999999/content');
    errorChecks.push({ case: 'unknown file', status: missingFile.status, ok: missingFile.status === 404 });
    const invalidInit = await http.json('POST', '/api/uploads', { json: { name: 'invalid.bin', size: -5 } });
    errorChecks.push({ case: 'negative upload size', status: invalidInit.status, ok: invalidInit.status === 400 });
    const anon = new Http(base);
    const unauth = await anon.json('GET', '/api/me');
    errorChecks.push({ case: 'unauthenticated me', status: unauth.status, ok: unauth.status === 401 });
    if (errorChecks.some((x) => x.status >= 500 || !x.ok)) unexpected.push(`validation error checks failed: ${JSON.stringify(errorChecks)}`);
    result.errors.validation = errorChecks;

    // Abandoned upload cleanup: staging blob removed, session gone from active list.
    const blobsDir = join(dataDir, 'blobs');
    const blobsBefore = readdirSync(blobsDir).length;
    const abandonedName = `abandoned-${randomBytes(4).toString('hex')}.bin`;
    const abInit = await expectOk('abandon init', 'POST', '/api/uploads', { json: { name: abandonedName, size: raceSize, parent_id: stressDir, chunk_size: raceSize, client_key: randomBytes(12).toString('hex') } });
    const abId = abInit.data.upload_id;
    const abChunk = randomBytes(raceSize);
    await expectOk('abandon chunk', 'PUT', `/api/uploads/${abId}/chunk?index=0`, { body: abChunk, headers: { 'Content-Type': 'application/octet-stream', 'X-BDrive-Chunk-SHA256': sha256(abChunk) } });
    const activeBefore = await expectOk('active uploads before abort', 'GET', '/api/uploads');
    const seenBefore = activeBefore.data.items.some((u) => u.upload_id === abId);
    const abDel = await http.json('DELETE', `/api/uploads/${abId}`);
    const abGet = await http.json('GET', `/api/uploads/${abId}`);
    const activeAfter = await expectOk('active uploads after abort', 'GET', '/api/uploads');
    const seenAfter = activeAfter.data.items.some((u) => u.upload_id === abId);
    const blobsAfter = readdirSync(blobsDir).length;
    const cleanupOk = seenBefore && abDel.status === 204 && abGet.status === 404 && !seenAfter && activeAfter.data.items.length === 0 && blobsAfter === blobsBefore;
    if (!cleanupOk) unexpected.push(`abandoned cleanup failed: before=${seenBefore} del=${abDel.status} get=${abGet.status} after=${seenAfter} active=${activeAfter.data.items.length} blobs=${blobsBefore}->${blobsAfter}`);
    result.cleanup = { active_seen_before_abort: seenBefore, abort_status: abDel.status, get_after_abort: abGet.status, active_uploads_remaining: activeAfter.data.items.length, blobs_before: blobsBefore, blobs_after: blobsAfter, ok: cleanupOk };

    // Final listing: all completed files are visible, once each, with no aborted uploads.
    const finalList = await expectOk('final listing', 'GET', `/api/files?parent_id=${stressDir}`);
    const names = finalList.data.items.map((x) => x.name);
    const expectedNames = new Set(pool.map((x) => x.name));
    const missing = [...expectedNames].filter((n) => !names.includes(n));
    const duplicates = names.filter((n, i) => names.indexOf(n) !== i);
    const unexpectedNames = names.filter((n) => !expectedNames.has(n));
    if (missing.length || duplicates.length || unexpectedNames.length) unexpected.push(`final listing mismatch missing=${missing.length} dup=${duplicates.length} unexpected=${unexpectedNames.length}`);
    result.integrity = {
      uploaded_files_verified: counts.uploaded_files,
      downloaded_files_verified: counts.downloaded_files,
      range_206_verified: counts.range_206,
      final_files_in_stress_folder: names.length,
      expected_final_files: expectedNames.size,
      missing_files: missing.length,
      duplicate_names: duplicates.length,
      unexpected_items: unexpectedNames.length,
      ok: missing.length === 0 && duplicates.length === 0 && unexpectedNames.length === 0,
    };

    // Resource and latency gates.
    const statsEnd = readStats(proc.pid);
    const elapsed = (Date.now() - startedAt) / 1000;
    const peakRssMiB = statsEnd.available ? +((statsEnd.peakRssBytes || statsEnd.rssBytes) / 1024 ** 2).toFixed(1) : null;
    const finalRssMiB = statsEnd.available ? +(statsEnd.rssBytes / 1024 ** 2).toFixed(1) : null;
    const cpuSeconds = statsEnd.available ? +(statsEnd.cpuSeconds - statsStart.cpuSeconds).toFixed(3) : null;
    const cpuUtilPct = statsEnd.available && elapsed > 0 ? +((cpuSeconds / elapsed) * 100).toFixed(1) : null;
    result.resources = {
      peak_rss_mib: peakRssMiB,
      final_rss_mib: finalRssMiB,
      max_rss_mib_limit: maxRssMiB,
      server_cpu_seconds: cpuSeconds,
      elapsed_seconds: +elapsed.toFixed(2),
      load_wall_seconds: +loadWall.toFixed(2),
      cpu_utilization_percent: cpuUtilPct,
      stats_available: statsEnd.available,
    };
    if (statsEnd.available) {
      if (peakRssMiB > maxRssMiB) unexpected.push(`peak RSS ${peakRssMiB} MiB exceeds limit ${maxRssMiB} MiB`);
      if (finalRssMiB > maxRssMiB) unexpected.push(`final RSS ${finalRssMiB} MiB exceeds limit ${maxRssMiB} MiB`);
      if (cpuSeconds > elapsed * 1.5 + 5) unexpected.push(`server CPU ${cpuSeconds}s unusually high for ${elapsed}s elapsed`);
    }
    const minUploads = Math.max(3, Math.floor(durationSec / 3));
    const minDownloads = Math.max(3, Math.floor(durationSec / 3));
    const minLists = Math.max(5, durationSec);
    const minSearches = Math.max(5, durationSec);
    if (counts.uploaded_files < minUploads) unexpected.push(`too few uploads completed: ${counts.uploaded_files} < ${minUploads}`);
    if (counts.downloaded_files < minDownloads) unexpected.push(`too few downloads verified: ${counts.downloaded_files} < ${minDownloads}`);
    if (counts.lists < minLists) unexpected.push(`too few list operations: ${counts.lists} < ${minLists}`);
    if (counts.searches < minSearches) unexpected.push(`too few search operations: ${counts.searches} < ${minSearches}`);
    for (const key of ['list', 'search']) {
      const p95 = result.latency_ms[key]?.p95_ms || 0;
      if (p95 > 5000) unexpected.push(`${key} p95 ${p95} ms exceeds 5000 ms`);
    }
    result.errors.unexpected = unexpected;
    result.errors.server_5xx = serverErrors;
    result.ok = unexpected.length === 0 && serverErrors.length === 0;
  } catch (err) {
    result.errors.unexpected = [...unexpected, `fatal: ${err?.stack || err}`];
    result.ok = false;
  } finally {
    try { proc.kill(); } catch { /* ignore */ }
    await sleep(250);
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(JSON.stringify(result, null, 2));
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}

main().catch((err) => { console.error(err); process.exit(2); });
