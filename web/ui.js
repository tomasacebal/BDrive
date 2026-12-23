// BDrive UI primitives: DOM builder, icon set, formatting, modals, menus and toasts.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'className' || key === 'class') {
        el.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : String(value);
      } else if (key === 'text') {
        el.textContent = String(value);
      } else if (key === 'dataset') {
        for (const [dk, dv] of Object.entries(value)) {
          if (dv !== null && dv !== undefined) el.dataset[dk] = String(dv);
        }
      } else if (key === 'style' && typeof value === 'object') {
        for (const [sk, sv] of Object.entries(value)) {
          if (sv !== null && sv !== undefined) el.style.setProperty(sk, String(sv));
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'value' && (tag === 'input' || tag === 'textarea' || tag === 'select')) {
        el.value = value ?? '';
      } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'multiple' || key === 'required' || key === 'readOnly' || key === 'autofocus') {
        if (value) el.setAttribute(key === 'readOnly' ? 'readonly' : key, '');
        if (key === 'checked' || key === 'disabled' || key === 'selected') el[key] = Boolean(value);
      } else if (key === 'html') {
        // Only ever called with static, trusted markup (icons).
        el.innerHTML = value;
      } else {
        el.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

// Icons — static trusted SVG path data only.
const ICONS = {
  add: '<path d="M12 5v14M5 12h14"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  'chevron-left': '<path d="m15 6-6 6 6 6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-up': '<path d="m6 15 6-6 6 6"/>',
  'arrow-left': '<path d="M19 12H5m6-6-6 6 6 6"/>',
  'more-vertical': '<circle cx="12" cy="5" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none"/>',
  'more-horizontal': '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.2h7.5A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"/>',
  'folder-filled': '<path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.9c.6 0 1.1.2 1.5.6L12 7h6.8A2.2 2.2 0 0 1 21 9.2v8.6A2.2 2.2 0 0 1 18.8 20H5.2A2.2 2.2 0 0 1 3 17.8Z" fill="currentColor" stroke="none"/><path d="M3 9.2h18v1.1H3z" fill="rgba(255,255,255,.25)" stroke="none"/>',
  'folder-open': '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.2h7.5A2.5 2.5 0 0 1 21 9.7V11H6.8a2 2 0 0 0-1.9 1.4L3 19Z"/><path d="M5.2 12.3A1.8 1.8 0 0 1 7 11h14l-2.2 7.7a1.8 1.8 0 0 1-1.7 1.3H5z"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
  'file-text': '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h6M9 9h2"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m21 15-4.5-4.5L6 20"/>',
  video: '<rect x="3" y="5" width="14" height="14" rx="2.5"/><path d="m17 10 4-2.5v9L17 14Z"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  pdf: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="M8.4 16.8c1.4-.6 2.2-2.6 2.8-4.4.4-1.2.3-2.1-.2-2.3-.7-.2-1 .8-.8 2.2.3 2.1 1.5 4.2 3 4.4 1.1.1 1.6-.6 1.2-1.2-.5-.8-2.1-.6-3.6-.2-1.1.3-2 .8-2.4 1.5"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9.5A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V9M10 13h4"/>',
  'file-code': '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M10 12l-2 2.5 2 2.5M14 12l2 2.5-2 2.5"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5"/><path d="M4 16v2.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V16"/>',
  'upload-cloud': '<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4.25 4.25 0 0 1-.5 8.46"/><path d="M12 12v9m-4-5 4-4 4 4"/>',
  download: '<path d="M12 4v12m-5-5 5 5 5-5"/><path d="M4 17v1.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V17"/>',
  cloud: '<path d="M7 18.5a4.5 4.5 0 0 1-.7-8.95A6 6 0 0 1 18 9.2a4.65 4.65 0 0 1-.6 9.3Z"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 5.2a3 3 0 0 1 0 5.8M17.5 14.3c2.1.8 3.5 2.8 3.5 5.2"/>',
  user: '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20.5c.8-3.7 3.8-6 7.5-6s6.7 2.3 7.5 6"/>',
  'user-plus': '<circle cx="9" cy="8" r="3.4"/><path d="M2.5 20.5c.7-3.5 3.3-5.8 6.5-5.8s5.8 2.3 6.5 5.8M19 8v6m-3-3h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  history: '<path d="M3 12a9 9 0 1 0 2.6-6.3L3 8.3"/><path d="M3 4v4.5h4.5M12 7.5V12l3 2"/>',
  star: '<path d="m12 3.6 2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 17l-5.25 2.75 1-5.85L3.5 9.75l5.9-.85Z"/>',
  'star-filled': '<path d="m12 3.6 2.6 5.3 5.9.85-4.25 4.15 1 5.85L12 17l-5.25 2.75 1-5.85L3.5 9.75l5.9-.85Z" fill="currentColor"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.2A1.8 1.8 0 0 0 9.1 21h5.8a1.8 1.8 0 0 0 1.8-1.8L17.5 7M10 11v6M14 11v6"/>',
  'trash-2': '<path d="M4 7h16M10 11v6M14 11v6M6.5 7l.8 12.2A1.8 1.8 0 0 0 9.1 21h5.8a1.8 1.8 0 0 0 1.8-1.8L17.5 7M9 7V4.5h6V7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  share: '<circle cx="18" cy="5.5" r="2.6"/><circle cx="6" cy="12" r="2.6"/><circle cx="18" cy="18.5" r="2.6"/><path d="m8.4 10.8 7.2-4M8.4 13.2l7.2 4"/>',
  link: '<path d="M10 13.5a4.2 4.2 0 0 0 6 0l3-3a4.24 4.24 0 0 0-6-6l-1.5 1.5"/><path d="M14 10.5a4.2 4.2 0 0 0-6 0l-3 3a4.24 4.24 0 0 0 6 6l1.5-1.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.9 5.6 3.9 9s-1.4 6.5-3.9 9c-2.5-2.5-3.9-5.6-3.9-9S9.5 5.5 12 3Z"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7M12 14.5v2.5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M3 3l18 18M10.6 6A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.6 16.6 0 0 1-3.3 4.1M6.3 7.4A16.4 16.4 0 0 0 2.5 12S6 18.5 12 18.5c1.5 0 2.9-.4 4.2-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  edit: '<path d="M4 20h4.2L19.5 8.7a2.1 2.1 0 0 0 0-3L18.3 4.5a2.1 2.1 0 0 0-3 0L4 15.8Z"/><path d="m13.8 6 4.2 4.2"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.2"/><path d="M16 8V6.2A2.2 2.2 0 0 0 13.8 4H6.2A2.2 2.2 0 0 0 4 6.2v7.6A2.2 2.2 0 0 0 6.2 16H8"/>',
  move: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.2h7.5A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"/><path d="M9 14h7m-3-3 3 3-3 3"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.8 5.4-5.6"/>',
  alert: '<path d="M12 3.5 2.8 19.5h18.4Z"/><path d="M12 9v4.5M12 16.8h.01"/>',
  'alert-circle': '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V13M12 16.5h.01"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.3 9.2a2.8 2.8 0 1 1 4.4 2.3c-.9.6-1.7 1.1-1.7 2.5M12 17h.01"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.2 13.5a7.8 7.8 0 0 0 0-3l1.7-1.3-1.8-3.1-2 .8a7.7 7.7 0 0 0-2.6-1.5L14.1 3h-4.2l-.4 2.4a7.7 7.7 0 0 0-2.6 1.5l-2-.8-1.8 3.1 1.7 1.3a7.8 7.8 0 0 0 0 3l-1.7 1.3 1.8 3.1 2-.8a7.7 7.7 0 0 0 2.6 1.5l.4 2.4h4.2l.4-2.4a7.7 7.7 0 0 0 2.6-1.5l2 .8 1.8-3.1Z"/>',
  shield: '<path d="M12 3 4.5 6v5.4c0 4.5 3.1 7.9 7.5 9.6 4.4-1.7 7.5-5.1 7.5-9.6V6Z"/><path d="m9 12 2.2 2.2 4-4.2"/>',
  'log-out': '<path d="M10 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20H10M9 12h11m-4-4 4 4-4 4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2.2M19.3 12h2.2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
  moon: '<path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 8.2A7 7 0 0 1 18.8 9M5.2 15a7 7 0 0 0 12.7.8"/>',
  'rotate-ccw': '<path d="M3 12a9 9 0 1 0 2.6-6.3L3 8.3"/><path d="M3 4v4.5h4.5"/>',
  save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M7 3v6h8V3M7 21v-7h10v7"/>',
  maximize: '<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>',
  'zoom-in': '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2M8 11h6M11 8v6"/>',
  'zoom-out': '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2M8 11h6"/>',
  'panel-right': '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>',
  home: '<path d="m3 11 9-7.5 9 7.5"/><path d="M5.5 9.5V20h13V9.5M10 20v-5.5h4V20"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/>',
  'hard-drive': '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M5.5 13 8 5.5h8L18.5 13M7 16.5h.01M10.5 16.5h.01"/>',
  play: '<path d="M8 5.5v13l11-6.5Z"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M10 5H6.5A2.5 2.5 0 0 0 4 7.5v10A2.5 2.5 0 0 0 6.5 20h10a2.5 2.5 0 0 0 2.5-2.5V14"/>',
  drive: '<path d="M9 3.5h6l6 10.5-3 5.5H6l-3-5.5Z"/><path d="M9 3.5 6 10l3 5.5M15 3.5 18 10l-3 5.5M6 10h12"/>',
  'file-plus': '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M12 11v6M9 14h6"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7 14h10"/>',
  mouse: '<rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 7v4"/>',
  listChecks: '<path d="m3.5 6.5 1.5 1.5 3-3M3.5 12.5 5 14l3-3M3.5 18.5 5 20l3-3M11 6.5h9M11 12.5h9M11 18.5h9"/>',
  'rotate-cw': '<path d="M21 12a9 9 0 1 1-2.6-6.3L21 8.3"/><path d="M21 4v4.5h-4.5"/>',
};

export function icon(name, size = 20, extraClass = '') {
  const def = ICONS[name] || ICONS.file;
  const filled = name.endsWith('-filled') || name === 'folder-filled' || name === 'play';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', filled ? 'currentColor' : 'none');
  svg.setAttribute('stroke', filled ? 'none' : 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `icon ${extraClass}`.trim());
  svg.innerHTML = def;
  return svg;
}

const KIND_ICON = {
  folder: 'folder-filled',
  image: 'image',
  video: 'video',
  audio: 'music',
  pdf: 'pdf',
  text: 'file-text',
  document: 'file-text',
  archive: 'archive',
  other: 'file',
};

export function typeIcon(item, size = 28) {
  const kind = item.kind === 'folder' ? 'folder' : (item.preview_kind || 'other');
  const name = KIND_ICON[kind] || 'file';
  const span = h('span', { className: `type-icon ${kind}`, 'aria-hidden': 'true' });
  span.appendChild(icon(name, size));
  return span;
}

export function iconForKind(kind, size = 28) {
  return typeIcon({ kind: kind === 'folder' ? 'folder' : 'file', preview_kind: kind }, size);
}

// Formatting helpers
export function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  const digits = i === 0 ? 0 : (v >= 100 ? 0 : v >= 10 ? 1 : 2);
  return `${v.toFixed(digits)} ${units[i]}`;
}

export function fmtDate(ms, { relative = true } = {}) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (relative) {
    if (diff >= 0 && diff < 60_000) return 'Just now';
    if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  }
  const sameDay = d.toDateString() === now.toDateString();
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return relative ? `Today, ${time}` : time;
  if (d.toDateString() === yest.toDateString()) return `Yesterday, ${time}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function fmtDateTime(ms) {
  if (!ms) return '—';
  return new Date(Number(ms)).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function timeAgo(ms) {
  if (!ms) return '—';
  const diff = Math.max(0, Date.now() - Number(ms));
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} d ago`;
  return fmtDate(ms, { relative: false });
}

export function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function avatarColor(seed) {
  const s = String(seed || '');
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  return `c${(Math.abs(hash) % 6) + 1}`;
}

export function avatarEl(user, size = '') {
  const name = typeof user === 'string' ? user : (user?.name || user?.email || '?');
  const seed = typeof user === 'string' ? user : (user?.email || user?.id || name);
  return h('span', { className: `avatar ${size} ${avatarColor(seed)}`, title: name, 'aria-hidden': 'true' }, initials(name));
}

export function debounce(fn, wait = 200) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall back */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

// Theme
export function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

export function setTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('bdrive-theme', t); } catch { /* ignore */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#17171B' : '#DE1436');
  window.dispatchEvent(new CustomEvent('bdrive-theme-change', { detail: t }));
}

export function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('bdrive-theme'); } catch { /* ignore */ }
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  setTheme(saved || (prefersDark ? 'dark' : 'light'));
}

export function toggleTheme() {
  setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
}

export function themeButton(extraClass = '') {
  const btn = h('button', { className: `btn-icon ${extraClass}`.trim(), type: 'button', title: 'Toggle dark mode', 'aria-label': 'Toggle dark mode' });
  const render = () => { clear(btn); btn.appendChild(icon(currentTheme() === 'dark' ? 'sun' : 'moon', 20)); };
  btn.addEventListener('click', () => { toggleTheme(); render(); });
  window.addEventListener('bdrive-theme-change', render);
  render();
  return btn;
}

export function logoImg({ className = 'brand-logo', alt = 'BDrive' } = {}) {
  const wrap = document.createDocumentFragment();
  wrap.appendChild(h('img', { className: `${className} brand-logo-light brand-wordmark`, src: '/static/logo.svg', alt }));
  wrap.appendChild(h('img', { className: `${className} brand-logo-dark brand-wordmark`, src: '/static/logo-white.svg', alt: '' }));
  wrap.appendChild(h('img', { className: 'brand-symbol', src: '/static/symbol.svg', alt }));
  return wrap;
}

export function themeLogo(height = 30, cls = '') {
  return h('span', { className: cls, style: { display: 'inline-flex', 'align-items': 'center' } },
    h('img', { className: 'logo-light-only', src: '/static/logo.svg', alt: 'BDrive', style: { height: `${height}px`, width: 'auto' } }),
    h('img', { className: 'logo-dark-only', src: '/static/logo-white.svg', alt: '', style: { height: `${height}px`, width: 'auto' } }),
  );
}

export function applyLogoThemeStyles() {
  // Auth and share pages use a single logo image; swap its source when theme changes.
  const update = () => {
    const dark = currentTheme() === 'dark';
    document.querySelectorAll('img[data-logo]').forEach((img) => {
      img.src = dark ? '/static/logo-white.svg' : '/static/logo.svg';
    });
  };
  window.addEventListener('bdrive-theme-change', update);
  update();
}

// Toasts
export function toast(message, type = 'info', timeout = 3600) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const name = type === 'error' ? 'alert-circle' : type === 'success' ? 'check-circle' : 'info';
  const el = h('div', { className: `toast ${type}`, role: type === 'error' ? 'alert' : 'status' });
  el.appendChild(icon(name, 18));
  el.appendChild(h('span', {}, message));
  while (root.children.length >= 3) root.firstElementChild.remove();
  root.appendChild(el);
  const remove = () => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 220);
  };
  const timer = setTimeout(remove, timeout);
  el.addEventListener('click', () => { clearTimeout(timer); remove(); });
}

export function showError(err) {
  const msg = err?.message || 'Something went wrong';
  toast(msg, 'error', 5000);
}

// Modal infrastructure
const modalStack = [];

export function openModal({ title = '', content = null, body = null, footer = null, size = '', dismissible = true, onClose = null, className = '' }) {
  const previouslyFocused = document.activeElement;
  const titleId = `modal-title-${Math.random().toString(36).slice(2, 8)}`;
  const backdrop = h('div', { className: 'modal-backdrop' });
  const modal = h('div', { className: `modal ${size} ${className}`.trim(), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1' });
  const closeBtn = h('button', { className: 'btn-icon', type: 'button', 'aria-label': 'Close dialog' }, icon('close', 20));
  const head = h('div', { className: 'modal-head' }, h('h2', { className: 'modal-title', id: titleId }, title), closeBtn);
  const bodyEl = h('div', { className: 'modal-body' });
  if (content) bodyEl.appendChild(content);
  if (body) appendChildren(bodyEl, [body]);
  modal.appendChild(head);
  modal.appendChild(bodyEl);
  let footEl = null;
  if (footer) {
    footEl = h('div', { className: 'modal-foot' });
    appendChildren(footEl, [footer]);
    modal.appendChild(footEl);
  }
  backdrop.appendChild(modal);
  let closed = false;
  const entry = { close: null, backdrop };
  const close = (result) => {
    if (closed) return;
    closed = true;
    const idx = modalStack.indexOf(entry);
    if (idx >= 0) modalStack.splice(idx, 1);
    document.removeEventListener('keydown', onKeydown, true);
    backdrop.remove();
    if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
      setTimeout(() => { try { previouslyFocused.focus({ preventScroll: true }); } catch { /* ignore */ } }, 0);
    }
    if (onClose) onClose(result);
  };
  const onKeydown = (e) => {
    if (modalStack[modalStack.length - 1] !== entry) return;
    if (e.key === 'Escape' && dismissible) { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') {
      const focusables = Array.from(modal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) { e.preventDefault(); modal.focus(); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  entry.close = close;
  closeBtn.addEventListener('click', () => close());
  if (dismissible) {
    backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });
  }
  document.addEventListener('keydown', onKeydown, true);
  document.body.appendChild(backdrop);
  modalStack.push(entry);
  setTimeout(() => {
    const target = modal.querySelector('[autofocus], input:not([type="hidden"]):not([disabled]), textarea, select, button.btn-primary, button');
    if (target) target.focus();
    else modal.focus();
  }, 20);
  return { close, el: modal, bodyEl, head, backdrop, setTitle: (t) => { head.querySelector('.modal-title').textContent = t; } };
}

export function openConfirm({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, iconName = null }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => { if (!done) { done = true; resolve(val); } };
    const body = h('div', {},
      h('div', { className: `modal-icon ${danger ? 'danger' : ''}` }, icon(iconName || (danger ? 'alert' : 'help'), 24)),
      h('p', { className: 'modal-text' }, message),
    );
    const cancel = h('button', { className: 'btn', type: 'button' }, cancelLabel);
    const ok = h('button', { className: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'button' }, confirmLabel);
    const m = openModal({ title, content: body, footer: [cancel, ok], size: 'modal-sm', onClose: () => finish(false) });
    cancel.addEventListener('click', () => { finish(false); m.close(); });
    ok.addEventListener('click', () => { finish(true); m.close(true); });
    setTimeout(() => ok.focus(), 30);
  });
}

export function openPrompt({ title, label, value = '', placeholder = '', hint = '', confirmLabel = 'Save', type = 'text', validate = null }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => { if (!done) { done = true; resolve(val); } };
    const input = h('input', { className: 'input', type, value, placeholder, autocomplete: 'off', spellcheck: 'false' });
    const error = h('div', { className: 'field-error hidden' });
    const body = h('div', { className: 'field' },
      h('label', { className: 'field-label' }, h('span', { className: 'sr-only' }, label), label),
      input,
      hint ? h('div', { className: 'field-hint' }, hint) : null,
      error,
    );
    const cancel = h('button', { className: 'btn', type: 'button' }, 'Cancel');
    const ok = h('button', { className: 'btn btn-primary', type: 'button' }, confirmLabel);
    const submit = () => {
      const v = input.value.trim();
      if (validate) {
        const msg = validate(v);
        if (msg) { error.textContent = msg; error.classList.remove('hidden'); input.focus(); return; }
      }
      finish(v);
      m.close(true);
    };
    const m = openModal({ title, content: body, footer: [cancel, ok], size: 'modal-sm', onClose: () => finish(null) });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    input.addEventListener('input', () => error.classList.add('hidden'));
    cancel.addEventListener('click', () => { finish(null); m.close(); });
    ok.addEventListener('click', submit);
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

// Menus
let activeMenu = null;
function closeActiveMenu() {
  if (activeMenu) {
    activeMenu.remove();
    activeMenu = null;
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('keydown', onMenuKey, true);
    window.removeEventListener('resize', closeActiveMenu);
    window.removeEventListener('scroll', closeActiveMenu, true);
  }
}
function onDocMouseDown(e) {
  if (activeMenu && !activeMenu.contains(e.target)) closeActiveMenu();
}
function onMenuKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeActiveMenu(); } }

export function openContextMenu(items, x, y, { className = 'context-menu' } = {}) {
  closeActiveMenu();
  const menu = h('div', { className, role: 'menu' });
  for (const item of items) {
    if (!item) continue;
    if (item.sep) { menu.appendChild(h('div', { className: 'context-sep', role: 'separator' })); continue; }
    const btn = h('button', { className: `context-item ${item.danger ? 'danger' : ''}`.trim(), type: 'button', role: 'menuitem', disabled: Boolean(item.disabled) });
    if (item.icon) btn.appendChild(icon(item.icon, 17));
    btn.appendChild(h('span', {}, item.label));
    btn.addEventListener('click', (e) => { e.stopPropagation(); closeActiveMenu(); if (item.onClick) item.onClick(); });
    menu.appendChild(btn);
  }
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = x;
  let top = y;
  if (left + rect.width > vw - 8) left = Math.max(8, x - rect.width);
  if (top + rect.height > vh - 8) top = Math.max(8, vh - rect.height - 8);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
  activeMenu = menu;
  setTimeout(() => {
    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onMenuKey, true);
    window.addEventListener('resize', closeActiveMenu);
    window.addEventListener('scroll', closeActiveMenu, true);
  }, 0);
  return menu;
}

export function openAnchoredMenu(anchor, items, { align = 'left' } = {}) {
  const r = anchor.getBoundingClientRect();
  const x = align === 'right' ? r.right : r.left;
  const y = r.bottom + 6;
  const menu = openContextMenu(items, x, y);
  if (align === 'right') {
    const mr = menu.getBoundingClientRect();
    if (x - mr.width < 8) menu.style.left = '8px';
  }
  return menu;
}

export function dismissMenus() { closeActiveMenu(); }

export function closeAllModals() {
  while (modalStack.length > 0) {
    const entry = modalStack[modalStack.length - 1];
    if (entry && entry.close) entry.close();
    else break;
  }
}

export function openUserMenu(anchor, user, actions) {
  const head = h('div', { className: 'menu-head' },
    avatarEl(user, 'lg'),
    h('div', { className: 'col' },
      h('span', { className: 'name' }, user.name),
      h('span', { className: 'email' }, user.email),
    ),
  );
  const items = [
    { label: 'Account settings', icon: 'settings', onClick: actions.account },
    { label: 'Transfer & deployment settings', icon: 'cloud', onClick: actions.settings },
    { label: currentTheme() === 'dark' ? 'Light mode' : 'Dark mode', icon: currentTheme() === 'dark' ? 'sun' : 'moon', onClick: actions.theme },
    { label: 'Keyboard shortcuts', icon: 'keyboard', onClick: actions.shortcuts },
  ];
  if (actions.isAdmin) items.push({ label: 'Admin console', icon: 'shield', onClick: actions.admin });
  const menu = h('div', { className: 'menu', role: 'menu' });
  menu.appendChild(head);
  for (const it of items) {
    const b = h('button', { className: 'menu-item', type: 'button', role: 'menuitem' }, icon(it.icon, 18), h('span', {}, it.label));
    b.addEventListener('click', () => { dismissMenus(); it.onClick(); });
    menu.appendChild(b);
  }
  menu.appendChild(h('div', { className: 'menu-sep' }));
  const logout = h('button', { className: 'menu-item danger', type: 'button', role: 'menuitem' }, icon('log-out', 18), h('span', {}, 'Sign out'));
  logout.addEventListener('click', () => { dismissMenus(); actions.logout(); });
  menu.appendChild(logout);
  // Use anchoring helper by creating a temporary proxy menu: simply position fixed.
  dismissMenus();
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const mr = menu.getBoundingClientRect();
  let left = r.right - mr.width;
  if (left < 8) left = 8;
  menu.style.left = `${left}px`;
  menu.style.top = `${r.bottom + 8}px`;
  // Register as active menu so outside clicks close it.
  // eslint-disable-next-line no-use-before-define
  window.dispatchEvent(new CustomEvent('bdrive-menu-open', { detail: menu }));
  const close = (e) => {
    if (e.type === 'mousedown' && menu.contains(e.target)) return;
    if (e.type === 'keydown' && e.key !== 'Escape') return;
    menu.remove();
    document.removeEventListener('mousedown', close, true);
    document.removeEventListener('keydown', close, true);
    window.removeEventListener('resize', close);
  };
  setTimeout(() => {
    document.addEventListener('mousedown', close, true);
    document.addEventListener('keydown', close, true);
    window.addEventListener('resize', close);
  }, 0);
  return menu;
}

export function spinner(label = 'Loading…', dark = false) {
  return h('div', { className: 'preview-loading', style: dark ? {} : { color: 'var(--muted)' } },
    h('div', { className: `spinner ${dark ? '' : 'dark'}`.trim() }),
    h('span', {}, label),
  );
}

export function appendChildrenTo(parent, ...children) {
  appendChildren(parent, children);
  return parent;
}
