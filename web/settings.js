// Settings view: deployment profile (Standard / Cloudflare Tunnel) and resumable transfer tuning.
import { api } from './api.js';
import { h, clear, icon, fmtBytes, toast, showError, spinner } from './ui.js';
import {
  TRANSFER_PROFILES, getServerTransferSettings, getEffectiveTransferPrefs,
  writeLocalTransferPrefs, clearLocalTransferPrefs, invalidateServerTransferSettings,
} from './transfer.js';

const CHUNK_OPTIONS = [65536, 131072, 262144, 393216, 524288, 786432, 1048576, 1572864, 2097152, 3145728, 4194304];
const RETRY_DEFAULTS = { standard: { base: 300, max: 4000 }, cloudflare: { base: 500, max: 8000 } };

export async function renderSettingsPage(container, ctx) {
  let token = (renderSettingsPage.token = (renderSettingsPage.token || 0) + 1);
  clear(container);
  container.appendChild(h('div', { className: 'content-inner' }, spinner('Loading settings…')));
  let server;
  let effective;
  try {
    server = await getServerTransferSettings(true);
    if (!server) throw new Error('Could not load server settings');
    effective = await getEffectiveTransferPrefs(server);
  } catch (err) {
    if (token !== renderSettingsPage.token) return;
    clear(container);
    container.appendChild(h('div', { className: 'content-inner' }, h('div', { className: 'empty-state' },
      h('div', { className: 'empty-illustration' }, icon('settings', 50)),
      h('h3', {}, 'Could not load settings'),
      h('p', {}, err.message || 'Try again.'),
    )));
    return;
  }
  if (token !== renderSettingsPage.token) return;

  let mode = effective.deployment_mode;
  let chunkBytes = effective.upload_chunk_bytes;
  let parallelism = effective.upload_parallelism;
  let retries = effective.upload_retry_attempts;
  let retryBase = effective.upload_retry_base_ms;
  let retryMax = effective.upload_retry_max_ms;
  const minChunk = Number(server.min_upload_chunk_bytes || 65536);
  const maxChunk = Number(server.max_upload_chunk_bytes || 1048576);
  const hasLocal = Boolean((() => { try { return localStorage.getItem('bdrive-transfer-prefs-v1'); } catch { return null; } })());

  clear(container);
  const page = h('div', { className: 'settings-page' });

  const applyProfileDefaults = (nextMode) => {
    mode = nextMode;
    const profile = TRANSFER_PROFILES[nextMode];
    chunkBytes = Math.max(minChunk, Math.min(maxChunk, profile.upload_chunk_bytes));
    parallelism = profile.upload_parallelism;
    retries = profile.upload_retry_attempts;
    retryBase = RETRY_DEFAULTS[nextMode].base;
    retryMax = RETRY_DEFAULTS[nextMode].max;
  };

  const profileCards = h('div', { className: 'profile-grid' });
  const chunkSel = h('select', { className: 'select', 'aria-label': 'Upload chunk size' });
  const parallelInput = h('input', { className: 'input', type: 'number', min: '1', max: '8', step: '1', 'aria-label': 'Parallel chunk uploads' });
  const retryInput = h('input', { className: 'input', type: 'number', min: '0', max: '10', step: '1', 'aria-label': 'Retry attempts' });
  const baseInput = h('input', { className: 'input', type: 'number', min: '100', max: '5000', step: '50', 'aria-label': 'Retry base delay in milliseconds' });
  const maxInput = h('input', { className: 'input', type: 'number', min: '100', max: '60000', step: '100', 'aria-label': 'Retry max delay in milliseconds' });
  const infoBox = h('div', { className: 'settings-info' });
  const noteEl = h('p', { className: 'field-hint' });
  const deployBadge = h('span', { className: 'badge primary' }, server.deployment_mode === 'cloudflare' ? 'Instance default: Cloudflare Tunnel' : 'Instance default: Standard');

  function syncInputs() {
    clear(profileCards);
    for (const [key, title, desc, iconName] of [
      ['standard', 'Standard', 'Direct deployment behind Caddy or another TLS reverse proxy. 768 KiB chunks and two parallel uploads by default.', 'drive'],
      ['cloudflare', 'Cloudflare Tunnel', 'Optimized for cloudflared: 512 KiB chunks (well under Cloudflare request limits), four parallel chunks, persistent resume and exponential-backoff retries.', 'cloud'],
    ]) {
      const active = mode === key;
      const card = h('button', { className: `profile-card ${active ? 'active' : ''}`.trim(), type: 'button', 'aria-pressed': active ? 'true' : 'false' },
        h('div', { className: 'profile-icon' }, icon(iconName, 22)),
        h('div', { className: 'profile-copy' }, h('div', { className: 'profile-title' }, title), h('div', { className: 'profile-desc' }, desc)),
        active ? h('span', { className: 'profile-check' }, icon('check-circle', 20)) : null,
      );
      card.addEventListener('click', () => { applyProfileDefaults(key); syncInputs(); });
      profileCards.appendChild(card);
    }
    clear(chunkSel);
    const available = CHUNK_OPTIONS.filter((v) => v >= minChunk && v <= maxChunk);
    if (!available.includes(chunkBytes)) { available.push(chunkBytes); available.sort((a, b) => a - b); }
    for (const v of available) {
      const opt = h('option', { value: String(v) }, `${v % 1024 === 0 ? `${Math.round(v / 1024)} KiB` : `${v} B`}${v === 524288 ? ' · Cloudflare default' : ''}`);
      if (v === chunkBytes) opt.selected = true;
      chunkSel.appendChild(opt);
    }
    parallelInput.value = String(parallelism);
    retryInput.value = String(retries);
    baseInput.value = String(retryBase);
    maxInput.value = String(retryMax);
    const profile = TRANSFER_PROFILES[mode];
    clear(infoBox);
    infoBox.appendChild(h('div', { className: 'settings-info-title' }, icon(mode === 'cloudflare' ? 'globe' : 'shield', 18), mode === 'cloudflare' ? 'Cloudflare Tunnel mode active' : 'Standard mode active'));
    infoBox.appendChild(h('p', {}, mode === 'cloudflare'
      ? 'Uploads are split into chunks far below Cloudflare request body limits. Every chunk carries a SHA-256 checksum, failed chunks retry with exponential backoff and jitter, and sessions survive network drops or page reloads.'
      : 'Uploads use bounded chunks and Range downloads through your reverse proxy. Resumable sessions, integrity verification and configurable parallelism are enabled in both modes.'));
    infoBox.appendChild(h('div', { className: 'settings-facts' },
      h('span', {}, `Public URL: ${server.public_url || 'not configured'}`),
      h('span', {}, `Tunnel: ${server.tunnel_mode === 'cloudflare' ? 'Cloudflare' : 'None'}`),
      h('span', {}, `Recommended chunk: ${fmtBytes(profile.upload_chunk_bytes)}`),
      h('span', {}, `Server request cap: ${fmtBytes(server.server_max_request_bytes)}`),
      h('span', {}, `Cloudflare limit reference: ${fmtBytes(server.cloudflare_request_limit_bytes)}`),
      h('span', {}, `Upload session TTL: ${Math.round(server.upload_ttl_seconds / 3600)} h`),
      h('span', {}, 'Integrity: SHA-256 per chunk + final file'),
    ));
    noteEl.textContent = server.can_manage
      ? 'Save preferences for this browser, or persist them as the instance default for every new browser session.'
      : 'Instance defaults are managed by an administrator. Changes here apply to this browser only.';
    noteEl.textContent = `${noteEl.textContent} ${hasLocal ? 'Local overrides are active.' : 'Currently following instance defaults.'}`;
  }

  chunkSel.addEventListener('change', () => { chunkBytes = Number(chunkSel.value); });
  syncInputs();

  function readForm() {
    const chunk = Number(chunkSel.value);
    const par = Number(parallelInput.value);
    const ret = Number(retryInput.value);
    const b = Number(baseInput.value);
    const m = Number(maxInput.value);
    if (!Number.isFinite(chunk) || chunk < minChunk || chunk > maxChunk) return { error: `Chunk size must be between ${fmtBytes(minChunk)} and ${fmtBytes(maxChunk)}.` };
    if (!Number.isInteger(par) || par < 1 || par > 8) return { error: 'Parallel uploads must be a whole number from 1 to 8.' };
    if (!Number.isInteger(ret) || ret < 0 || ret > 10) return { error: 'Retry attempts must be a whole number from 0 to 10.' };
    if (!Number.isFinite(b) || b < 100 || b > 5000) return { error: 'Retry base delay must be between 100 and 5000 ms.' };
    if (!Number.isFinite(m) || m < b || m > 60000) return { error: 'Retry max delay must be at least the base delay and at most 60000 ms.' };
    return { prefs: { deployment_mode: mode, upload_chunk_bytes: chunk, upload_parallelism: par, upload_retry_attempts: ret, upload_retry_base_ms: b, upload_retry_max_ms: m } };
  }

  const errorEl = h('div', { className: 'field-error hidden mb-12' });
  const saveBtn = h('button', { className: 'btn btn-primary', type: 'button' }, icon('save', 17), h('span', {}, 'Save preferences'));
  const adminBtn = server.can_manage ? h('button', { className: 'btn', type: 'button' }, icon('shield', 17), h('span', {}, 'Save as instance default')) : null;
  const resetBtn = h('button', { className: 'btn btn-ghost', type: 'button' }, icon('rotate-ccw', 16), h('span', {}, 'Reset to instance defaults'));
  resetBtn.disabled = !hasLocal;
  saveBtn.addEventListener('click', () => {
    errorEl.classList.add('hidden');
    const res = readForm();
    if (res.error) { errorEl.textContent = res.error; errorEl.classList.remove('hidden'); return; }
    writeLocalTransferPrefs(res.prefs);
    toast('Transfer preferences saved for this browser', 'success');
    renderSettingsPage(container, ctx);
  });
  resetBtn.addEventListener('click', async () => {
    clearLocalTransferPrefs();
    toast('Following instance defaults', 'success');
    renderSettingsPage(container, ctx);
  });
  if (adminBtn) adminBtn.addEventListener('click', async () => {
    errorEl.classList.add('hidden');
    const res = readForm();
    if (res.error) { errorEl.textContent = res.error; errorEl.classList.remove('hidden'); return; }
    adminBtn.disabled = true;
    try {
      await api.updateSettings(res.prefs);
      clearLocalTransferPrefs();
      invalidateServerTransferSettings();
      toast('Instance transfer defaults updated', 'success');
      renderSettingsPage(container, ctx);
    } catch (err) { adminBtn.disabled = false; showError(err); }
  });

  const tuning = h('div', { className: 'settings-grid' },
    h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Upload chunk size'), chunkSel),
    h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Parallel chunk uploads'), parallelInput),
    h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Retry attempts'), retryInput),
    h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Retry base delay (ms)'), baseInput),
    h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Retry max delay (ms)'), maxInput),
  );

  page.appendChild(h('div', { className: 'settings-head' },
    h('div', {}, h('h2', {}, 'Deployment & transfers'), h('p', { className: 'settings-sub' }, 'Choose how BDrive partitions, verifies and resumes transfers. Chunking stays transparent for every file size.'), h('div', { className: 'mt-8' }, deployBadge)),
  ));
  page.appendChild(h('section', { className: 'settings-section' },
    h('div', { className: 'settings-section-title' }, icon('globe', 18), 'Deployment mode'),
    profileCards, infoBox,
  ));
  page.appendChild(h('section', { className: 'settings-section' },
    h('div', { className: 'settings-section-title' }, icon('settings', 18), 'Transfer tuning'),
    errorEl, tuning, noteEl,
    h('div', { className: 'settings-actions' }, saveBtn, adminBtn, resetBtn),
  ));
  page.appendChild(h('section', { className: 'settings-section' },
    h('div', { className: 'settings-section-title' }, icon('cloud', 18), 'Cloudflare Tunnel checklist'),
    h('ul', { className: 'settings-list' },
      h('li', {}, 'Run cloudflared on the same host or container network as BDrive and route your hostname to BDrive port 8080.'),
      h('li', {}, 'Keep BDRIVE_MAX_REQUEST_BYTES at or below 1 MiB; Cloudflare Tunnel forwards chunked bodies to the origin unchanged.'),
      h('li', {}, 'Use Cloudflare Tunnel mode above to keep chunks at 512 KiB with up to 4 parallel uploads and 5 retry attempts.'),
      h('li', {}, 'Large downloads stream through bounded 2 MiB Range windows (and directly to disk when the File System Access API is available).'),
      h('li', {}, 'Abandoned upload sessions are cleaned automatically when their 24 hour TTL expires.'),
    ),
  ));
  container.appendChild(page);
}
