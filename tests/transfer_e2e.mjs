// End-to-end tests for resumable/parallel uploads, integrity, idempotency and settings.
// Usage: node tests/transfer_e2e.mjs http://127.0.0.1:8080   (target must be a fresh instance)
import { createHash } from 'node:crypto';

const BASE = (process.argv[2] || process.env.BDRIVE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
let passed = 0;
let failed = 0;
const failures = [];
function ok(cond, name, extra = '') {
  if (cond) { passed += 1; console.log(`PASS ${name}`); return; }
  failed += 1; failures.push(name);
  console.log(`FAIL ${name}${extra ? ` — ${extra}` : ''}`);
}
function section(name) { console.log(`\n== ${name} ==`); }
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

function makeClient() {
  const client = {
    cookie: '',
    async raw(method, path, { json, body, headers = {}, csrf = true } = {}) {
      const h = { ...headers };
      if (client.cookie) h.Cookie = client.cookie;
      if (csrf && method !== 'GET' && method !== 'HEAD') h['X-BDrive-Request'] = '1';
      let payload = body;
      if (json !== undefined) { payload = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
      const res = await fetch(BASE + path, { method, headers: h, body: payload, redirect: 'manual' });
      const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      for (const sc of setCookies) {
        const pair = sc.split(';')[0];
        if (pair.startsWith('bdrive_session=')) client.cookie = pair.endsWith('=') ? '' : pair;
      }
      const ct = res.headers.get('content-type') || '';
      let data = null; let buf = null;
      if (ct.includes('application/json')) data = await res.json();
      else { buf = Buffer.from(await res.arrayBuffer()); data = ct.startsWith('text/') ? buf.toString('utf8') : buf; }
      return { status: res.status, headers: res.headers, data, buf };
    },
    get(path, opts) { return client.raw('GET', path, opts); },
    post(path, json, opts = {}) { return client.raw('POST', path, { json, ...opts }); },
    patch(path, json, opts = {}) { return client.raw('PATCH', path, { json, ...opts }); },
    put(path, body, opts = {}) { return client.raw('PUT', path, { body, ...opts }); },
    del(path, opts) { return client.raw('DELETE', path, opts); },
  };
  return client;
}

function chunkOf(payload, chunkSize, index) {
  const start = index * chunkSize;
  return payload.subarray(start, Math.min(start + chunkSize, payload.length));
}

async function putChunk(client, uploadId, index, part, { checksum = sha(part), includeChecksum = true } = {}) {
  const headers = { 'Content-Type': 'application/octet-stream' };
  if (includeChecksum) headers['X-BDrive-Chunk-SHA256'] = checksum;
  return client.put(`/api/uploads/${uploadId}/chunk?index=${index}`, part, { headers });
}

const admin = makeClient();
const anon = makeClient();

async function main() {
  section('Setup & settings');
  let r = await admin.post('/api/setup', { name: 'Admin User', email: 'admin@example.com', password: 'Password123' });
  ok(r.status === 201 && admin.cookie, 'setup admin', `${r.status} ${JSON.stringify(r.data)}`);
  r = await anon.get('/api/settings');
  ok(r.status === 200 && r.data.deployment_mode === 'standard' && r.data.upload_chunk_bytes === 786432 && r.data.can_manage === false, 'anonymous can read public transfer settings', JSON.stringify(r.data));
  r = await admin.get('/api/settings');
  ok(r.status === 200 && r.data.can_manage === true && r.data.max_upload_chunk_bytes >= 524288 && r.data.checksum_algorithm === 'sha256', 'admin settings expose capabilities');
  r = await admin.patch('/api/settings', { deployment_mode: 'cloudflare' });
  ok(r.status === 200 && r.data.deployment_mode === 'cloudflare' && r.data.upload_chunk_bytes === 524288 && r.data.upload_parallelism === 4 && r.data.upload_retry_attempts === 5, 'PATCH cloudflare profile applies defaults', JSON.stringify(r.data));
  r = await admin.patch('/api/settings', { upload_chunk_bytes: 1024 });
  ok(r.status === 400, 'chunk size below minimum rejected', `${r.status}`);
  r = await admin.patch('/api/settings', { upload_chunk_bytes: 262144, upload_parallelism: 3, upload_retry_base_ms: 250, upload_retry_max_ms: 2000 });
  ok(r.status === 200 && r.data.upload_chunk_bytes === 262144 && r.data.upload_parallelism === 3, 'PATCH custom transfer tuning persists', JSON.stringify(r.data));
  r = await admin.patch('/api/settings', { upload_retry_base_ms: 3000, upload_retry_max_ms: 1000 });
  ok(r.status === 400, 'retry max lower than base rejected');

  r = await admin.post('/api/users', { name: 'Bob', email: 'bob@example.com', password: 'Password456', role: 'user', quota_bytes: 50 * 1024 * 1024 });
  ok(r.status === 201, 'create non-admin user');
  const bob = makeClient();
  await bob.post('/api/login', { email: 'bob@example.com', password: 'Password456' });
  r = await bob.patch('/api/settings', { deployment_mode: 'standard' });
  ok(r.status === 403, 'non-admin cannot change instance defaults', `${r.status}`);

  section('Parallel out-of-order upload, checksums and idempotency');
  const payload = Buffer.alloc(1_300_000);
  for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + 7) & 255;
  const chunkSize = 524288;
  const expectedHash = sha(payload);
  r = await admin.post('/api/uploads', { name: 'parallel.bin', size: payload.length, chunk_size: chunkSize, client_key: 'parallel-key-1', checksum: expectedHash });
  ok(r.status === 201 && r.data.chunk_size === chunkSize && r.data.chunk_count === 3 && r.data.resumed === false, 'init upload with Cloudflare chunk size', `${r.status} ${JSON.stringify(r.data)}`);
  const init = r.data;
  r = await admin.post('/api/uploads', { name: 'parallel.bin', size: payload.length, chunk_size: chunkSize, client_key: 'parallel-key-1', checksum: expectedHash });
  ok(r.status === 201 && r.data.upload_id === init.upload_id && r.data.resumed === true, 'repeated init with client_key is idempotent', JSON.stringify(r.data));
  r = await admin.get(`/api/uploads/${init.upload_id}`);
  ok(r.status === 200 && r.data.uploaded_chunks.length === 0 && r.data.chunk_count === 3, 'upload status starts empty');

  const part2 = chunkOf(payload, chunkSize, 2);
  r = await putChunk(admin, init.upload_id, 2, part2);
  ok(r.status === 200 && r.data.chunk_index === 2 && r.data.received === part2.length, 'out-of-order final chunk accepted with checksum', `${r.status} ${JSON.stringify(r.data)}`);
  r = await admin.get(`/api/uploads/${init.upload_id}`);
  ok(r.status === 200 && r.data.uploaded_chunks.length === 1 && r.data.uploaded_chunks[0] === 2, 'status reports uploaded chunk indices', JSON.stringify(r.data.uploaded_chunks));
  r = await putChunk(admin, init.upload_id, 2, part2);
  ok(r.status === 200 && r.data.received === part2.length, 'duplicate identical chunk is idempotent');
  r = await putChunk(admin, init.upload_id, 2, Buffer.from('different bytes'));
  ok(r.status === 409 && r.data?.error?.code === 'chunk_conflict', 'conflicting chunk at stored index returns 409', `${r.status}`);
  r = await putChunk(admin, init.upload_id, 0, chunkOf(payload, chunkSize, 0), { checksum: '0'.repeat(64) });
  ok(r.status === 400 && r.data?.error?.code === 'chunk_checksum_mismatch', 'bad client chunk checksum rejected', `${r.status}`);
  r = await putChunk(admin, init.upload_id, 3, Buffer.from('x'));
  ok(r.status === 400, 'out-of-range chunk index rejected');

  const [c0, c1] = await Promise.all([
    putChunk(admin, init.upload_id, 0, chunkOf(payload, chunkSize, 0)),
    putChunk(admin, init.upload_id, 1, chunkOf(payload, chunkSize, 1)),
  ]);
  ok(c0.status === 200 && c1.status === 200, 'parallel chunk uploads both succeed');
  r = await admin.get(`/api/uploads/${init.upload_id}`);
  ok(r.status === 200 && r.data.received === payload.length && r.data.uploaded_chunks.length === 3, 'received bytes reach declared size before complete');
  r = await admin.post(`/api/uploads/${init.upload_id}/complete`, {});
  ok(r.status === 201 && r.data.checksum === expectedHash && r.data.version_no === 1 && r.data.item.size === payload.length, 'complete verifies whole-file checksum and creates file', `${r.status} ${JSON.stringify(r.data).slice(0, 240)}`);
  const parallelFile = r.data.item;
  r = await admin.post(`/api/uploads/${init.upload_id}/complete`, {});
  ok(r.status === 201 && r.data.item.id === parallelFile.id && r.data.version_no === 1, 'completed upload is idempotent on retry');
  r = await admin.get('/api/files?view=my');
  ok(r.status === 200 && r.data.items.filter((x) => x.name === 'parallel.bin').length === 1, 'idempotent complete does not duplicate file');
  r = await admin.get(`/api/files/${parallelFile.id}/content?offset=0&limit=${payload.length}`);
  ok(r.status === 200 && r.headers.get('x-bdrive-file-size') === String(payload.length) && Buffer.compare(r.buf, payload) === 0, 'downloaded parallel file matches original bytes');
  r = await admin.get(`/api/files/${parallelFile.id}/content`, { headers: { Range: 'bytes=100-199' } });
  ok(r.status === 206 && r.headers.get('content-range') === `bytes 100-199/${payload.length}` && Buffer.compare(r.buf, payload.subarray(100, 200)) === 0, 'Range request on reconstructed file matches bytes');

  section('Resume, failure recovery and version replacement');
  const resumeData = Buffer.alloc(1_000_000, 0x5a);
  r = await admin.post('/api/uploads', { name: 'resume.bin', size: resumeData.length, chunk_size: 262144, client_key: 'resume-key-1' });
  ok(r.status === 201 && r.data.chunk_count === 4, 'init resumable upload');
  const rs = r.data;
  await putChunk(admin, rs.upload_id, 0, chunkOf(resumeData, 262144, 0));
  await putChunk(admin, rs.upload_id, 2, chunkOf(resumeData, 262144, 2));
  r = await admin.get('/api/uploads');
  ok(r.status === 200 && r.data.items.some((u) => u.upload_id === rs.upload_id && u.uploaded_chunks.includes(0) && u.uploaded_chunks.includes(2)), 'active uploads list supports resume discovery', JSON.stringify(r.data).slice(0, 300));
  r = await admin.post('/api/uploads', { name: 'resume.bin', size: resumeData.length, chunk_size: 262144, client_key: 'resume-key-1' });
  ok(r.status === 201 && r.data.upload_id === rs.upload_id && r.data.resumed === true && r.data.received === 524288, 're-init with same key resumes existing session', JSON.stringify(r.data));
  r = await admin.get(`/api/uploads/${rs.upload_id}`);
  ok(r.data.uploaded_chunks.length === 2 && r.data.received === 524288, 'resume status keeps uploaded chunk set');
  await Promise.all([
    putChunk(admin, rs.upload_id, 1, chunkOf(resumeData, 262144, 1)),
    putChunk(admin, rs.upload_id, 3, chunkOf(resumeData, 262144, 3)),
  ]);
  r = await admin.post(`/api/uploads/${rs.upload_id}/complete`, {});
  ok(r.status === 201 && r.data.item.name === 'resume.bin' && r.data.checksum === sha(resumeData), 'resumed upload completes correctly');
  const resumeFile = r.data.item;

  const replacementBytes = Buffer.from('v2data');
  r = await admin.post('/api/uploads', { name: 'ignored.bin', size: replacementBytes.length, file_id: resumeFile.id, client_key: 'replace-key-1' });
  ok(r.status === 201, 'init replacement version');
  await putChunk(admin, r.data.upload_id, 0, replacementBytes);
  r = await admin.post(`/api/uploads/${r.data.upload_id}/complete`, {});
  ok(r.status === 201 && r.data.item.id === resumeFile.id && r.data.item.name === 'resume.bin' && r.data.version_no === 2 && r.data.item.version_count === 2, 'new upload version preserves file identity', JSON.stringify(r.data).slice(0, 220));

  r = await admin.post('/api/uploads', { name: 'bad-checksum.bin', size: 5, client_key: 'bad-key-1', checksum: sha(Buffer.from('other')) });
  ok(r.status === 201, 'init upload with expected whole-file checksum');
  await putChunk(admin, r.data.upload_id, 0, Buffer.from('hello'));
  const badId = r.data.upload_id;
  r = await admin.post(`/api/uploads/${badId}/complete`, {});
  ok(r.status === 422 && r.data?.error?.code === 'checksum_mismatch', 'whole-file checksum mismatch rejected', `${r.status} ${JSON.stringify(r.data)}`);
  r = await admin.del(`/api/uploads/${badId}`);
  ok(r.status === 204, 'abort failed upload session');
  r = await admin.get(`/api/uploads/${badId}`);
  ok(r.status === 404, 'aborted session is gone');

  section('Zero-byte, limits and cleanup semantics');
  r = await admin.post('/api/uploads', { name: 'empty-parallel.txt', size: 0, chunk_size: 65536, client_key: 'zero-key-1' });
  ok(r.status === 201 && r.data.chunk_count === 0, 'zero-byte parallel upload init');
  r = await admin.post(`/api/uploads/${r.data.upload_id}/complete`, {});
  ok(r.status === 201 && r.data.item.size === 0 && r.data.checksum === sha(Buffer.alloc(0)), 'zero-byte upload completes with empty SHA-256');
  r = await admin.post('/api/uploads', { name: 'tiny.bin', size: 10, chunk_size: 1024 });
  ok(r.status === 400, 'chunk size below server minimum rejected');
  r = await admin.post('/api/uploads', { name: 'huge.bin', size: 10, chunk_size: 64 * 1024 * 1024 });
  ok(r.status === 400, 'chunk size above server maximum rejected');
  r = await admin.post('/api/uploads', { name: 'parallel.bin', size: 123, chunk_size: 524288, client_key: 'parallel-key-1' });
  ok(r.status === 409 && r.data?.error?.code === 'idempotency_conflict', 'reused idempotency key with different size rejected', `${r.status}`);
  r = await anon.post('/api/uploads', { name: 'x.bin', size: 1 });
  ok(r.status === 401 || r.status === 403, 'anonymous init without link token rejected');

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) console.log('Failed:', failures.join(', '));
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => { console.error(err); process.exit(2); });
