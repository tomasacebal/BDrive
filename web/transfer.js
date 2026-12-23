// Motor de transferencias reanudables: chunks configurables, paralelismo, reintentos,
// checksums SHA-256 por chunk, idempotencia y recuperacion tras recargar la pagina.
import {
  initUploadRequest, uploadChunkRequest, completeUploadRequest, uploadStatusRequest,
  abortUploadRequest, settingsRequest, ApiError,
} from './api.js';
import { sha256Hex } from './sha256.js';

const PREFS_KEY = 'bdrive-transfer-prefs-v1';
const IDB_NAME = 'bdrive-pending-uploads-v1';
const IDB_STORE = 'pending';

export const TRANSFER_PROFILES = {
  standard: { deployment_mode: 'standard', upload_chunk_bytes: 786432, upload_parallelism: 2, upload_retry_attempts: 3, upload_retry_base_ms: 300, upload_retry_max_ms: 4000 },
  cloudflare: { deployment_mode: 'cloudflare', upload_chunk_bytes: 524288, upload_parallelism: 4, upload_retry_attempts: 5, upload_retry_base_ms: 500, upload_retry_max_ms: 8000 },
};

let serverSettingsCache = null;
let serverSettingsPromise = null;

export function invalidateServerTransferSettings() {
  serverSettingsCache = null;
  serverSettingsPromise = null;
}

export async function getServerTransferSettings(force = false) {
  if (force) invalidateServerTransferSettings();
  if (serverSettingsCache) return serverSettingsCache;
  if (!serverSettingsPromise) {
    serverSettingsPromise = settingsRequest()
      .then((data) => { serverSettingsCache = data; return data; })
      .catch(() => null)
      .finally(() => { serverSettingsPromise = null; });
  }
  return serverSettingsPromise;
}

export function readLocalTransferPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}

export function writeLocalTransferPrefs(prefs) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

export function clearLocalTransferPrefs() {
  try { localStorage.removeItem(PREFS_KEY); } catch { /* ignore */ }
}

function clampInt(value, lo, hi, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

export async function getEffectiveTransferPrefs(serverOverride = null) {
  const server = serverOverride || await getServerTransferSettings();
  const local = readLocalTransferPrefs();
  const mode = (local?.deployment_mode || server?.deployment_mode || 'standard') === 'cloudflare' ? 'cloudflare' : 'standard';
  const profile = TRANSFER_PROFILES[mode];
  const maxChunk = Number(server?.max_upload_chunk_bytes || 1048576);
  const minChunk = Number(server?.min_upload_chunk_bytes || 65536);
  const chunkDefault = local ? profile.upload_chunk_bytes : (server?.upload_chunk_bytes ?? profile.upload_chunk_bytes);
  const chunk = clampInt(local?.upload_chunk_bytes ?? chunkDefault, minChunk, maxChunk, profile.upload_chunk_bytes);
  const parallelism = clampInt(local?.upload_parallelism ?? (local ? profile.upload_parallelism : (server?.upload_parallelism ?? profile.upload_parallelism)), 1, 8, profile.upload_parallelism);
  const retries = clampInt(local?.upload_retry_attempts ?? (local ? profile.upload_retry_attempts : (server?.upload_retry_attempts ?? profile.upload_retry_attempts)), 0, 10, profile.upload_retry_attempts);
  const baseMs = clampInt(local?.upload_retry_base_ms ?? (local ? profile.upload_retry_base_ms : (server?.upload_retry_base_ms ?? profile.upload_retry_base_ms)), 100, 5000, profile.upload_retry_base_ms);
  const maxMs = clampInt(local?.upload_retry_max_ms ?? (local ? profile.upload_retry_max_ms : (server?.upload_retry_max_ms ?? profile.upload_retry_max_ms)), baseMs, 60000, profile.upload_retry_max_ms);
  return {
    deployment_mode: mode,
    upload_chunk_bytes: chunk,
    upload_parallelism: parallelism,
    upload_retry_attempts: retries,
    upload_retry_base_ms: baseMs,
    upload_retry_max_ms: maxMs,
    max_upload_chunk_bytes: maxChunk,
    min_upload_chunk_bytes: minChunk,
  };
}

function newClientKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID().replace(/-/g, '');
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sleepAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
}

function isRetriableError(err) {
  if (!err || err.name === 'AbortError') return false;
  if (err instanceof ApiError) return err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
  return true;
}

async function withRetry(fn, cfg, signal, onRetry = null) {
  let attempt = 0;
  const maxRetries = cfg.upload_retry_attempts;
  for (;;) {
    try { return await fn(attempt); } catch (err) {
      if (err?.name === 'AbortError' || !isRetriableError(err) || attempt >= maxRetries) throw err;
      const cap = Math.min(cfg.upload_retry_max_ms, cfg.upload_retry_base_ms * (2 ** attempt));
      const delay = Math.max(50, Math.round(cap * (0.75 + Math.random() * 0.5)));
      if (onRetry) onRetry({ attempt: attempt + 1, delay, error: err });
      await sleepAbort(delay, signal);
      attempt += 1;
    }
  }
}

// IndexedDB persistence: guarda el File/Blob y la sesion para reanudar tras un reload.
function idbOpen() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB error'));
  });
}

async function idbRun(mode, makeRequest) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    let request;
    try {
      const tx = db.transaction(IDB_STORE, mode);
      request = makeRequest(tx.objectStore(IDB_STORE));
      tx.oncomplete = () => { db.close(); resolve(request?.result); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('IndexedDB tx error')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('IndexedDB tx aborted')); };
    } catch (err) { db.close(); reject(err); }
  });
}

async function persistPending(record) {
  try { await idbRun('readwrite', (store) => store.put(record)); } catch { /* upload sigue sin persistencia */ }
}

async function removePending(key) {
  try { await idbRun('readwrite', (store) => store.delete(key)); } catch { /* ignore */ }
}

export async function listPendingUploads() {
  try {
    const items = await idbRun('readonly', (store) => store.getAll());
    return (items || []).filter((r) => r && r.key && r.upload_id && r.file).sort((a, b) => Number(a.created_at || 0) - Number(b.created_at || 0));
  } catch { return []; }
}

export async function deletePendingUpload(key) {
  return removePending(key);
}

function chunkLength(size, chunkSize, index) {
  const start = index * chunkSize;
  if (start >= size) return 0;
  return Math.min(chunkSize, size - start);
}

function progressFromSet(size, chunkSize, uploaded) {
  if (size <= 0) return 1;
  let done = 0;
  for (const idx of uploaded) done += chunkLength(size, chunkSize, idx);
  return Math.max(0, Math.min(1, done / size));
}

function abortError() { return new DOMException('Aborted', 'AbortError'); }

/**
 * Sube un archivo con chunks configurables, paralelismo, reintentos y reanudacion.
 * Devuelve { item, version_no, checksum }. Si falla por red conserva la sesion para reintentar.
 */
export async function uploadFile({
  file, parentId = null, fileId = null, onProgress = null, onState = null,
  signal = null, resumeRecord = null, prefs = null,
} = {}) {
  const cfg = prefs || await getEffectiveTransferPrefs();
  const key = resumeRecord?.key || newClientKey();
  const onRetry = ({ attempt, delay, error }) => {
    if (onState) onState({ status: 'retrying', retryAttempt: attempt, delay, message: error?.message || 'Network error' });
  };
  let session = null;
  if (resumeRecord?.upload_id) {
    try {
      const st = await uploadStatusRequest(resumeRecord.upload_id, { signal });
      if (!st.completed && st.name === file.name && Number(st.declared_size) === Number(file.size)
          && (st.parent_id ?? null) === (parentId ?? null) && (st.file_id ?? null) === (fileId ?? null)) {
        session = st;
        if (onState) onState({ status: 'resuming', uploaded: (st.uploaded_chunks || []).length, total: st.chunk_count });
      }
    } catch (err) {
      if (err?.name === 'AbortError') { await removePending(key); throw err; }
    }
  }
  if (!session) {
    let init;
    try {
      init = await withRetry(() => initUploadRequest({
        name: file.name, size: file.size, parent_id: parentId ?? null, file_id: fileId ?? null,
        chunk_size: cfg.upload_chunk_bytes, client_key: key,
      }, { signal }), cfg, signal, onRetry);
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw err;
    }
    if (init.resumed) {
      const st = await withRetry(() => uploadStatusRequest(init.upload_id, { signal }), cfg, signal, onRetry);
      session = st;
    } else {
      session = {
        upload_id: init.upload_id, chunk_size: init.chunk_size, chunk_count: init.chunk_count,
        declared_size: init.declared_size, received: init.received, uploaded_chunks: [],
        completed: init.completed, completed_file_id: null, completed_version_no: null, checksum: '',
      };
    }
    if (onState) onState({ status: 'uploading', uploaded: (session.uploaded_chunks || []).length, total: session.chunk_count, chunkSize: session.chunk_size });
  }
  if (session.completed && session.upload_id) {
    try {
      const done = await completeUploadRequest(session.upload_id, { signal });
      await removePending(key);
      if (onProgress) onProgress(1);
      return done;
    } catch (err) {
      if (err?.name === 'AbortError') { await removePending(key); throw err; }
      throw err;
    }
  }
  await persistPending({
    key, upload_id: session.upload_id, name: file.name, size: file.size, mime: file.type || '',
    last_modified: file.lastModified || 0, parent_id: parentId ?? null, file_id: fileId ?? null,
    chunk_size: session.chunk_size, created_at: resumeRecord?.created_at || Date.now(), file,
  });

  const uploaded = new Set((session.uploaded_chunks || []).map(Number));
  const chunkSize = Number(session.chunk_size);
  const total = Number(session.chunk_count);
  const size = Number(file.size || session.declared_size || 0);
  if (onProgress) onProgress(progressFromSet(size, chunkSize, uploaded));

  const io = new AbortController();
  let userCancelled = false;
  let firstError = null;
  const onOuterAbort = () => { userCancelled = true; io.abort(); };
  if (signal) {
    if (signal.aborted) { await removePending(key); throw abortError(); }
    signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  async function uploadIndex(index) {
    const start = index * chunkSize;
    const end = Math.min(start + chunkSize, size);
    const part = file.slice(start, end);
    const buffer = await part.arrayBuffer();
    if (io.signal.aborted) throw abortError();
    const checksum = await sha256Hex(buffer);
    if (io.signal.aborted) throw abortError();
    await withRetry(() => uploadChunkRequest(session.upload_id, index, part, { checksum, signal: io.signal }), cfg, io.signal, onRetry);
    uploaded.add(index);
    if (onProgress) onProgress(progressFromSet(size, chunkSize, uploaded));
    if (onState) onState({ status: 'uploading', uploaded: uploaded.size, total });
  }

  async function uploadMany(indices) {
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(cfg.upload_parallelism, indices.length || 1));
    const worker = async () => {
      try {
        for (;;) {
          if (io.signal.aborted) {
            if (firstError) throw firstError;
            throw abortError();
          }
          const pos = cursor;
          cursor += 1;
          if (pos >= indices.length) return;
          await uploadIndex(indices[pos]);
        }
      } catch (err) {
        if (!firstError) firstError = err;
        io.abort();
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (firstError) throw firstError;
  }

  try {
    const pending = [];
    for (let i = 0; i < total; i += 1) if (!uploaded.has(i)) pending.push(i);
    await uploadMany(pending);
    let completed = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        completed = await withRetry(() => completeUploadRequest(session.upload_id, { signal: io.signal }), cfg, io.signal, onRetry);
        break;
      } catch (err) {
        if (err?.code === 'integrity_mismatch' && attempt === 0) {
          const st = await uploadStatusRequest(session.upload_id, { signal: io.signal });
          const have = new Set((st.uploaded_chunks || []).map(Number));
          const missing = [];
          for (let i = 0; i < total; i += 1) if (!have.has(i)) missing.push(i);
          await uploadMany(missing);
          continue;
        }
        throw err;
      }
    }
    if (!completed) throw new ApiError('Upload did not complete', 500, 'upload_incomplete');
    await removePending(key);
    if (onProgress) onProgress(1);
    return completed;
  } catch (err) {
    if (userCancelled || err?.name === 'AbortError') {
      try { await abortUploadRequest(session.upload_id); } catch { /* ignore */ }
      await removePending(key);
      throw abortError();
    }
    if (session?.upload_id && !isRetriableError(err)) {
      // Error definitivo (cuota, permisos, integridad): liberar staging y no reintentar tras recargar.
      try { await abortUploadRequest(session.upload_id); } catch { /* ignore */ }
      await removePending(key);
    }
    throw err;
  } finally {
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }
}

export async function cancelPendingUpload(record) {
  if (record?.upload_id) await abortUploadRequest(record.upload_id);
  if (record?.key) await removePending(record.key);
}
