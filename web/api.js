// BDrive API client: same-origin credentials, CSRF marker, share-link scope, chunked transfers.

let shareToken = null;

export function setShareToken(token) {
  shareToken = token || null;
}

export function getShareToken() {
  return shareToken;
}

export class ApiError extends Error {
  constructor(message, status = 0, code = 'error', requiresAuth = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requiresAuth = requiresAuth;
  }
}

function authHeaders(extra = {}, mutation = false) {
  const headers = { ...extra };
  if (mutation) headers['X-BDrive-Request'] = '1';
  if (shareToken) headers['X-BDrive-Share-Token'] = shareToken;
  return headers;
}

async function request(method, path, options = {}) {
  const { body, rawBody, headers = {}, signal } = options;
  const mutation = method !== 'GET' && method !== 'HEAD';
  const init = { method, credentials: 'same-origin', headers: authHeaders(headers, mutation), signal };
  if (rawBody !== undefined) {
    init.body = rawBody;
    if (!init.headers['Content-Type']) init.headers['Content-Type'] = 'application/octet-stream';
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError('Network error. Check your connection and try again.', 0, 'network_error');
  }
  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    try { data = await res.json(); } catch { data = null; }
  } else {
    try { data = await res.text(); } catch { data = null; }
  }
  if (!res.ok) {
    const errObj = (data && typeof data === 'object' && data.error) ? data.error : {};
    const message = errObj.message || (typeof data === 'string' && data && data.length < 200 ? data : 'Request failed');
    throw new ApiError(message, res.status, errObj.code || 'http_error', Boolean(errObj.requires_auth));
  }
  return data;
}

const enc = encodeURIComponent;

function qs(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const api = {
  // auth & account
  bootstrap: () => request('GET', '/api/bootstrap'),
  setup: (data) => request('POST', '/api/setup', { body: data }),
  login: (data) => request('POST', '/api/login', { body: data }),
  logout: () => request('POST', '/api/logout'),
  me: () => request('GET', '/api/me'),
  updateMe: (data) => request('PATCH', '/api/me', { body: data }),
  directory: () => request('GET', '/api/users/directory'),

  // drive
  listFiles: (params = {}) => request('GET', `/api/files${qs(params)}`),
  getFile: (id) => request('GET', `/api/files/${id}`),
  createFolder: (data) => request('POST', '/api/folders', { body: data }),
  renameFile: (id, name) => request('POST', `/api/files/${id}/rename`, { body: { name } }),
  starFile: (id, starred) => request('POST', `/api/files/${id}/star`, { body: { starred } }),
  moveFile: (id, parentId) => request('POST', `/api/files/${id}/move`, { body: { parent_id: parentId ?? null } }),
  copyFile: (id, parentId) => request('POST', `/api/files/${id}/copy`, { body: { parent_id: parentId ?? null } }),
  trashFile: (id) => request('POST', `/api/files/${id}/trash`),
  restoreFile: (id) => request('POST', `/api/files/${id}/restore`),
  deleteFile: (id) => request('DELETE', `/api/files/${id}`),
  emptyTrash: () => request('POST', '/api/trash/empty'),
  editableFolders: () => request('GET', '/api/folders'),
  search: (params) => request('GET', `/api/search${qs(params)}`),

  // versions & text
  versions: (id) => request('GET', `/api/files/${id}/versions`),
  restoreVersion: (id, versionId) => request('POST', `/api/files/${id}/versions/${versionId}/restore`),
  saveText: (id, content) => request('POST', `/api/files/${id}/text`, { body: { content } }),

  // sharing
  getShares: (id) => request('GET', `/api/files/${id}/shares`),
  addShare: (id, email, role) => request('POST', `/api/files/${id}/shares`, { body: { email, role } }),
  updateShare: (shareId, role) => request('PATCH', `/api/shares/${shareId}`, { body: { role } }),
  removeShare: (shareId) => request('DELETE', `/api/shares/${shareId}`),
  saveLink: (id, data) => request('POST', `/api/files/${id}/link`, { body: data }),
  revokeLink: (id) => request('DELETE', `/api/files/${id}/link`),

  // activity & admin
  fileActivity: (id) => request('GET', `/api/files/${id}/activity`),
  activity: (limit = 100) => request('GET', `/api/activity${qs({ limit })}`),
  adminOverview: () => request('GET', '/api/admin/overview'),
  adminUsers: () => request('GET', '/api/users'),
  adminCreateUser: (data) => request('POST', '/api/users', { body: data }),
  adminUpdateUser: (id, data) => request('PATCH', `/api/users/${id}`, { body: data }),
  adminDeleteUser: (id) => request('DELETE', `/api/users/${id}`),
  settings: () => request('GET', '/api/settings'),
  updateSettings: (data) => request('PATCH', '/api/settings', { body: data }),
  publicLink: (token, folderId = null) => request('GET', `/api/public/links/${enc(token)}${qs({ folder_id: folderId })}`),
};

// URLs used by media elements and chunked downloads.

export function contentUrl(fileId, { versionId = null, share = null, download = false } = {}) {
  const params = {};
  if (versionId) params.version_id = versionId;
  if (share) params.share_token = share;
  if (download) params.download = 1;
  return `/api/files/${fileId}/content${qs(params)}`;
}

export function archiveContentUrl(archiveId) {
  const params = {};
  if (shareToken) params.share_token = shareToken;
  return `/api/archives/${enc(archiveId)}/content${qs(params)}`;
}

export function sharePageUrl(token) {
  return `${window.location.origin}/s/${enc(token)}`;
}

function withDownloadSignal(options) {
  const { signal } = options || {};
  if (signal) return { signal };
  if (typeof AbortController === 'function') return { signal: new AbortController().signal };
  return {};
}

async function fetchChunk(url, { signal, share } = {}) {
  const headers = {};
  if (share || shareToken) headers['X-BDrive-Share-Token'] = share || shareToken;
  const res = await fetch(url, { credentials: 'same-origin', headers, signal });
  if (!res.ok) {
    let msg = 'Download failed';
    let code = 'download_failed';
    try { const j = await res.json(); msg = j?.error?.message || msg; code = j?.error?.code || code; } catch { /* ignore */ }
    const err = new ApiError(msg, res.status, code);
    err.retryable = res.status === 408 || res.status === 429 || res.status >= 500;
    throw err;
  }
  return res;
}

function isRetriableDownload(err) {
  if (!err || err.name === 'AbortError') return false;
  if (err instanceof ApiError) return err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500 || err.retryable === true;
  return true;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    }
  });
}

async function fetchChunkWithRetry(url, opts, attempts = 3) {
  let lastErr = null;
  for (let i = 0; i <= attempts; i += 1) {
    try { return await fetchChunk(url, opts); } catch (err) {
      lastErr = err;
      if (!isRetriableDownload(err) || i >= attempts) throw err;
      await wait(Math.min(4000, 350 * (2 ** i)), opts?.signal);
    }
  }
  throw lastErr;
}

function fileContentUrl(file, { versionId = null, share = null, offset = null, limit = null } = {}) {
  let url = `/api/files/${file.id}/content`;
  const params = [];
  if (offset !== null) params.push(`offset=${offset}`);
  if (limit !== null) params.push(`limit=${limit}`);
  if (versionId) params.push(`version_id=${versionId}`);
  if (share) params.push(`share_token=${enc(share)}`);
  if (params.length) url += `?${params.join('&')}`;
  return url;
}

/**
 * Downloads any file (or a specific version) in bounded 2 MiB Range windows and assembles a Blob.
 * Works for files far larger than a single HTTP response window; each window is retried.
 */
export async function downloadToBlob(file, { versionId = null, onProgress = null, signal = null, share = null } = {}) {
  const size = Number(file.size || 0);
  const chunk = 2 * 1024 * 1024;
  const parts = [];
  if (size === 0) {
    const res = await fetchChunkWithRetry(fileContentUrl(file, { versionId, share, offset: 0, limit: 1 }), { signal, share });
    parts.push(await res.blob());
    if (onProgress) onProgress(1);
    return new Blob(parts, { type: file.mime || 'application/octet-stream' });
  }
  let offset = 0;
  while (offset < size) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const len = Math.min(chunk, size - offset);
    const res = await fetchChunkWithRetry(fileContentUrl(file, { versionId, share, offset, limit: len }), { signal, share });
    const buf = await res.arrayBuffer();
    parts.push(buf);
    offset += buf.byteLength;
    if (buf.byteLength === 0) break;
    if (onProgress) onProgress(Math.min(1, offset / size));
  }
  const type = file.mime && file.mime !== 'text/html' ? file.mime : (file.mime === 'text/html' ? 'text/plain' : 'application/octet-stream');
  return new Blob(parts, { type });
}

export async function downloadText(file, { versionId = null, onProgress = null, share = null } = {}) {
  const blob = await downloadToBlob(file, { versionId, onProgress, share });
  return blob.text();
}

async function streamRangesToWritable({ size, urlFor, writable, onProgress = null, signal = null }) {
  const chunk = 2 * 1024 * 1024;
  if (size === 0) {
    const res = await fetchChunkWithRetry(urlFor(0, 1), { signal });
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 0) await writable.write(new Uint8Array(buf));
    if (onProgress) onProgress(1);
    return;
  }
  let offset = 0;
  while (offset < size) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const len = Math.min(chunk, size - offset);
    const res = await fetchChunkWithRetry(urlFor(offset, len), { signal });
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) break;
    await writable.write(new Uint8Array(buf));
    offset += buf.byteLength;
    if (onProgress) onProgress(Math.min(1, offset / size));
  }
}

async function tryStreamToFilePicker({ filename, size, urlFor, onProgress, signal }) {
  if (size <= 8 * 1024 * 1024 || typeof window.showSaveFilePicker !== 'function') return false;
  let handle;
  try {
    handle = await window.showSaveFilePicker({ suggestedName: filename });
  } catch (err) {
    if (err?.name === 'AbortError') return true;
    return false;
  }
  let writable;
  try {
    writable = await handle.createWritable();
    await streamRangesToWritable({ size, urlFor, writable, onProgress, signal });
    await writable.close();
    return true;
  } catch (err) {
    try { await writable?.abort?.(); } catch { /* ignore */ }
    throw err;
  }
}

export async function downloadAndSave(file, { versionId = null, onProgress = null, filename = null, signal = null, share = null } = {}) {
  const size = Number(file.size || 0);
  const name = filename || file.name || 'download';
  const streamed = await tryStreamToFilePicker({
    filename: name,
    size,
    signal,
    onProgress,
    urlFor: (offset, limit) => fileContentUrl(file, { versionId, share, offset, limit }),
  });
  if (streamed) return;
  const blob = await downloadToBlob(file, { versionId, onProgress, signal, share });
  saveBlob(blob, name);
}

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
}

export async function createFolderArchive(folderId) {
  return request('POST', `/api/files/${folderId}/archive`);
}

export async function downloadArchive(archive, { onProgress = null, signal = null } = {}) {
  const size = Number(archive.size || 0);
  const params = shareToken ? `&share_token=${enc(shareToken)}` : '';
  const urlFor = (offset, limit) => `/api/archives/${enc(archive.id)}/content?offset=${offset}&limit=${limit}${params}`;
  const streamed = await tryStreamToFilePicker({
    filename: archive.filename || 'download.zip',
    size,
    signal,
    onProgress,
    urlFor,
  });
  if (streamed) return;
  const parts = [];
  await streamRangesToWritable({
    size,
    urlFor,
    signal,
    onProgress,
    writable: { write: async (chunk) => { parts.push(chunk.slice().buffer); } },
  });
  const blob = new Blob(parts, { type: 'application/zip' });
  saveBlob(blob, archive.filename || 'download.zip');
}

export function settingsRequest() {
  return request('GET', '/api/settings');
}

// Low-level upload endpoints used by transfer.js. Every call is same-origin and CSRF-marked.
export function initUploadRequest(payload, { signal } = {}) {
  return request('POST', '/api/uploads', { body: payload, signal });
}

export function uploadChunkRequest(uploadId, index, rawBody, { checksum = '', signal } = {}) {
  const headers = { 'Content-Type': 'application/octet-stream' };
  if (checksum) headers['X-BDrive-Chunk-SHA256'] = checksum;
  return request('PUT', `/api/uploads/${enc(uploadId)}/chunk?index=${index}`, { rawBody, headers, signal });
}

export function completeUploadRequest(uploadId, { signal } = {}) {
  return request('POST', `/api/uploads/${enc(uploadId)}/complete`, { signal });
}

export function uploadStatusRequest(uploadId, { signal } = {}) {
  return request('GET', `/api/uploads/${enc(uploadId)}`, { signal });
}

export function activeUploadsRequest({ signal } = {}) {
  return request('GET', '/api/uploads', { signal });
}

export function abortUploadRequest(uploadId) {
  return request('DELETE', `/api/uploads/${enc(uploadId)}`).catch(() => null);
}
