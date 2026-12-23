// Public and restricted share-link page. Works without an account when the link is public,
// and reuses the regular API with a scoped share token for browsing and editor actions.
import {
  api, setShareToken, downloadToBlob, downloadAndSave, contentUrl, createFolderArchive, downloadArchive,
} from './api.js';
import { uploadFile } from './transfer.js';
import {
  h, clear, icon, typeIcon, fmtBytes, fmtDate, fmtDateTime, timeAgo, avatarEl, toast, showError, spinner,
  themeButton, openPrompt, openContextMenu, openConfirm, copyText, applyLogoThemeStyles, currentTheme,
} from './ui.js';
import { openPreview } from './preview.js';

export function initSharePage(root, token) {
  setShareToken(token);
  applyLogoThemeStyles();
  let state = { info: null, error: null, loading: true, folderId: null, inlinePreviewCleanup: null };
  let loadSeq = 0;

  function signInUrl() {
    return `/?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
  }

  function buildHeader() {
    const dark = currentTheme() === 'dark';
    const logoDark = h('img', { className: 'share-logo', src: dark ? '/static/logo-white.svg' : '/static/logo.svg', alt: 'BDrive' });
    const syncLogo = () => { logoDark.src = currentTheme() === 'dark' ? '/static/logo-white.svg' : '/static/logo.svg'; };
    window.addEventListener('bdrive-theme-change', syncLogo);
    const actions = h('div', { className: 'share-top-actions' }, themeButton('hide-sm'));
    if (state.info?.signed_in) {
      actions.appendChild(h('a', { className: 'btn btn-sm', href: '/' }, icon('drive', 16), 'Open BDrive'));
    } else {
      actions.appendChild(h('a', { className: 'btn btn-sm btn-primary', href: signInUrl() }, 'Sign in'));
    }
    return h('header', { className: 'share-top' }, h('a', { href: '/', 'aria-label': 'BDrive home', style: { display: 'inline-flex' } }, logoDark), actions);
  }

  function cleanupInline() {
    if (state.inlinePreviewCleanup) { state.inlinePreviewCleanup(); state.inlinePreviewCleanup = null; }
  }

  async function load(folderId = null) {
    const seq = ++loadSeq;
    cleanupInline();
    state.loading = true;
    state.error = null;
    render();
    try {
      const info = await api.publicLink(token, folderId);
      if (seq !== loadSeq) return;
      state.info = info;
      state.folderId = folderId;
      state.loading = false;
      render();
    } catch (err) {
      if (seq !== loadSeq) return;
      state.error = err;
      state.info = null;
      state.loading = false;
      render();
    }
  }

  function render() {
    clear(root);
    const page = h('div', { className: 'share-page' });
    page.appendChild(buildHeader());
    const container = h('div', { className: 'share-container' });
    const card = h('div', { className: 'share-card' });
    if (state.loading && !state.info) {
      card.appendChild(h('div', { style: { padding: '60px 20px' } }, spinner('Opening shared item…')));
    } else if (state.error) {
      card.appendChild(buildError(state.error));
    } else if (state.info) {
      if (state.info.requires_auth) card.appendChild(buildRestricted());
      else if (state.info.root?.kind === 'folder') card.appendChild(buildFolderView(state.info));
      else if (state.info.root) card.appendChild(buildFileView(state.info));
      else card.appendChild(buildError({ message: 'This shared item is not available.' }));
    }
    container.appendChild(card);
    container.appendChild(h('div', { className: 'share-footer' }, 'Shared securely with BDrive · Self-hosted cloud storage'));
    page.appendChild(container);
    root.appendChild(page);
  }

  function buildError(err) {
    const wrap = h('div', { className: 'share-signin' });
    wrap.appendChild(h('div', { className: 'signin-icon' }, icon(err.status === 401 ? 'lock' : 'alert-circle', 32)));
    wrap.appendChild(h('h2', {}, err.status === 401 ? 'Sign in to view this item' : 'This link is not available'));
    wrap.appendChild(h('p', {}, err.message || 'The link may be invalid, expired, turned off, or the item may have been deleted.'));
    wrap.appendChild(h('a', { className: 'btn btn-primary', href: err.status === 401 ? signInUrl() : '/' }, err.status === 401 ? 'Sign in' : 'Go to BDrive'));
    return wrap;
  }

  function buildRestricted() {
    const info = state.info;
    const wrap = h('div', { className: 'share-signin' });
    wrap.appendChild(h('div', { className: 'signin-icon' }, icon('lock', 32)));
    wrap.appendChild(h('h2', {}, 'This link is restricted'));
    wrap.appendChild(h('p', {}, 'The owner limited this link to people who are signed in to BDrive. Sign in with your account to continue.'));
    wrap.appendChild(h('div', { className: 'row gap-8', style: { 'justify-content': 'center', 'flex-wrap': 'wrap' } },
      h('a', { className: 'btn btn-primary btn-lg', href: signInUrl() }, icon('user', 18), 'Sign in to continue'),
      h('a', { className: 'btn btn-lg', href: '/' }, 'Go to BDrive'),
    ));
    return wrap;
  }

  function accessPill(info) {
    const label = info.access === 'public' ? 'Anyone with the link' : 'Restricted link';
    return h('span', { className: 'public-link-pill' }, icon(info.access === 'public' ? 'globe' : 'lock', 14), label, ' · ', info.role === 'editor' ? 'Editor' : 'Viewer');
  }

  function buildFileView(info) {
    const file = { ...info.root, role: info.role };
    const wrap = h('div');
    const head = h('div', { className: 'share-file-head' });
    head.appendChild(typeIcon(file, 30));
    head.appendChild(h('div', { className: 'sf-main' },
      h('h1', {}, file.name),
      h('div', { className: 'sf-meta' },
        h('span', {}, `${fmtBytes(file.size)} · Updated ${fmtDate(file.updated_at)}`),
        h('span', { className: 'row gap-4' }, avatarEl({ name: file.owner_name }, 'sm'), h('span', {}, file.owner_name)),
        accessPill(info),
      ),
    ));
    const actions = h('div', { className: 'sf-actions' });
    const dl = h('button', { className: 'btn btn-primary', type: 'button' }, icon('download', 17), 'Download');
    dl.addEventListener('click', async () => {
      try { toast(`Downloading ${file.name}…`, 'info', 1600); await downloadAndSave(file); } catch (err) { showError(err); }
    });
    actions.appendChild(dl);
    const previewBtn = h('button', { className: 'btn', type: 'button' }, icon('eye', 17), 'Open viewer');
    previewBtn.addEventListener('click', () => openFilePreview(file));
    actions.appendChild(previewBtn);
    if (info.role === 'editor') {
      const replaceInput = h('input', { type: 'file', className: 'hidden' });
      const replaceBtn = h('button', { className: 'btn', type: 'button', title: 'Upload a new version of this file' }, icon('upload', 17), 'New version');
      replaceBtn.addEventListener('click', () => replaceInput.click());
      replaceInput.addEventListener('change', async () => {
        const f = replaceInput.files?.[0];
        if (!f) return;
        replaceBtn.disabled = true;
        try {
          await uploadFile({ file: f, fileId: file.id, onProgress: () => {} });
          toast('Uploaded a new version', 'success');
          load(null);
        } catch (err) { showError(err); replaceBtn.disabled = false; }
      });
      const renameBtn = h('button', { className: 'btn btn-icon', type: 'button', title: 'Rename', 'aria-label': 'Rename file' }, icon('edit', 18));
      renameBtn.addEventListener('click', async () => {
        const name = await openPrompt({ title: 'Rename file', label: 'Name', value: file.name, confirmLabel: 'Rename' });
        if (!name || name === file.name) return;
        try { await api.renameFile(file.id, name); toast('Renamed', 'success'); load(null); } catch (err) { showError(err); }
      });
      actions.appendChild(replaceBtn);
      actions.appendChild(renameBtn);
      head.appendChild(replaceInput);
    }
    const copyBtn = h('button', { className: 'btn btn-icon', type: 'button', title: 'Copy link', 'aria-label': 'Copy link' }, icon('link', 18));
    copyBtn.addEventListener('click', async () => { const ok = await copyText(window.location.href); toast(ok ? 'Link copied' : 'Could not copy link', ok ? 'success' : 'error', 1800); });
    actions.appendChild(copyBtn);
    head.appendChild(actions);
    wrap.appendChild(head);

    const previewArea = h('div', { className: 'share-preview-area' }, h('div', { className: 'sp-stage' }, spinner('Loading preview…', false)));
    wrap.appendChild(previewArea);
    renderInlinePreview(previewArea.querySelector('.sp-stage'), file);
    return wrap;
  }

  function openFilePreview(file) {
    openPreview(file, {
      shareToken: token,
      onChanged: () => load(state.folderId),
    });
  }

  function renderInlinePreview(stage, file) {
    clear(stage);
    const kind = file.preview_kind || 'other';
    if (kind === 'video') {
      stage.appendChild(h('video', { controls: true, playsinline: true, preload: 'metadata', src: contentUrl(file.id, { share: token }), style: { 'max-width': '100%', 'max-height': '62vh', 'border-radius': '10px', background: '#000' } }));
      return;
    }
    if (kind === 'audio') {
      stage.appendChild(h('div', { className: 'preview-audio-wrap', style: { background: 'var(--surface)', 'box-shadow': 'none', border: '1px solid var(--border)' } },
        h('div', { className: 'preview-audio-art' }, icon('music', 46)),
        h('div', { className: 'a-name', style: { color: 'var(--text)' } }, file.name),
        h('audio', { controls: true, preload: 'metadata', src: contentUrl(file.id, { share: token }), style: { width: '100%' } }),
      ));
      return;
    }
    if (kind !== 'image' && kind !== 'pdf' && kind !== 'text') {
      stage.appendChild(h('div', { className: 'preview-unsupported', style: { color: 'var(--text-2)' } },
        h('div', { className: 'big-type', style: { background: 'var(--surface)' } }, typeIcon(file, 54)),
        h('h3', { style: { color: 'var(--text)' } }, 'Preview is not available for this type'),
        h('p', {}, 'Download the file to open it with an application on your device.'),
        h('button', { className: 'btn btn-primary', type: 'button', onclick: async () => { try { await downloadAndSave(file); } catch (err) { showError(err); } } }, icon('download', 17), 'Download'),
      ));
      return;
    }
    if (kind === 'text' && Number(file.size) > 5 * 1024 * 1024) {
      stage.appendChild(h('div', { className: 'preview-unsupported', style: { color: 'var(--text-2)' } },
        h('div', { className: 'big-type', style: { background: 'var(--surface)' } }, typeIcon(file, 54)),
        h('h3', { style: { color: 'var(--text)' } }, 'Text file is too large to preview inline'),
        h('p', {}, 'Open the viewer or download the file instead.'),
        h('button', { className: 'btn btn-primary', type: 'button', onclick: () => openFilePreview(file) }, icon('eye', 17), 'Open viewer'),
      ));
      return;
    }
    let objectUrl = null;
    state.inlinePreviewCleanup = () => { if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; } };
    downloadToBlob(file, { share: token }).then(async (blob) => {
      if (state.inlinePreviewCleanup === null) return;
      clear(stage);
      if (kind === 'image') {
        objectUrl = URL.createObjectURL(blob);
        stage.appendChild(h('img', { src: objectUrl, alt: file.name, style: { 'max-height': '62vh', 'max-width': '100%', 'object-fit': 'contain', 'border-radius': '10px' } }));
        if (state.info?.role === 'editor') stage.appendChild(h('button', { className: 'btn btn-sm', type: 'button', style: { position: 'absolute', top: '12px', right: '12px' }, onclick: () => openFilePreview(file) }, icon('edit', 15), 'Edit'));
      } else if (kind === 'pdf') {
        objectUrl = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
        stage.appendChild(h('iframe', { src: objectUrl, title: file.name, style: { width: '100%', height: '62vh', border: '0', 'border-radius': '10px', background: '#fff' } }));
      } else {
        const text = await blob.text();
        const wrap = h('div', { className: 'preview-text-wrap' }, h('pre', { className: 'preview-text' }, text || ' '));
        stage.appendChild(wrap);
      }
      if (kind === 'text' && state.info?.role === 'editor') {
        const bar = h('div', { className: 'row gap-8', style: { 'justify-content': 'center', 'margin-top': '12px' } });
        const btn = h('button', { className: 'btn btn-primary btn-sm', type: 'button' }, icon('edit', 15), 'Edit text');
        btn.addEventListener('click', () => openFilePreview(file));
        bar.appendChild(btn);
        stage.parentElement.appendChild(bar);
      }
    }).catch((err) => {
      clear(stage);
      stage.appendChild(h('div', { className: 'preview-unsupported', style: { color: 'var(--text-2)' } },
        h('h3', { style: { color: 'var(--text)' } }, 'Could not load preview'),
        h('p', {}, err.message || 'Try downloading the file instead.'),
      ));
    });
  }

  function buildFolderView(info) {
    const rootItem = info.root;
    const currentId = info.parent_id ?? rootItem.id;
    const crumbs = info.breadcrumbs || [];
    const currentCrumb = crumbs.length ? crumbs[crumbs.length - 1] : null;
    const displayName = currentId === rootItem.id ? rootItem.name : (currentCrumb?.name || rootItem.name);
    const wrap = h('div');
    const head = h('div', { className: 'share-folder-head' });
    head.appendChild(typeIcon({ kind: 'folder', preview_kind: 'folder' }, 44));
    const sub = h('div', { className: 'sf-sub' }, `${info.items.length} ${info.items.length === 1 ? 'item' : 'items'} · Shared by ${rootItem.owner_name}`);
    const titleBox = h('div', { className: 'grow', style: { 'min-width': '180px' } }, h('h1', {}, displayName), sub, h('div', { className: 'mt-8' }, accessPill(info)));
    head.appendChild(titleBox);
    const actions = h('div', { className: 'sf-actions' });
    const dl = h('button', { className: 'btn btn-primary btn-sm', type: 'button' }, icon('download', 16), 'Download ZIP');
    dl.addEventListener('click', async () => {
      dl.disabled = true;
      try {
        toast('Preparing ZIP download…', 'info', 2200);
        const archive = await createFolderArchive(currentId);
        await downloadArchive(archive);
        toast(`Downloaded ${archive.filename}`, 'success', 2400);
      } catch (err) { showError(err); }
      dl.disabled = false;
    });
    actions.appendChild(dl);
    if (info.role === 'editor') {
      const newBtn = h('button', { className: 'btn btn-sm', type: 'button' }, icon('add', 16), 'New folder');
      newBtn.addEventListener('click', async () => {
        const name = await openPrompt({ title: 'New folder', label: 'Folder name', placeholder: 'Untitled folder', confirmLabel: 'Create' });
        if (!name) return;
        try { await api.createFolder({ name, parent_id: currentId }); toast('Folder created', 'success'); load(currentId); } catch (err) { showError(err); }
      });
      const uploadBtn = h('button', { className: 'btn btn-sm', type: 'button' }, icon('upload', 16), 'Upload files');
      const upInput = h('input', { type: 'file', multiple: true, className: 'hidden' });
      uploadBtn.addEventListener('click', () => upInput.click());
      upInput.addEventListener('change', async () => {
        const files = Array.from(upInput.files || []);
        upInput.value = '';
        if (!files.length) return;
        uploadBtn.disabled = true;
        let done = 0;
        try {
          for (const f of files) {
            toast(`Uploading ${f.name}…`, 'info', 1400);
            await uploadFile({ file: f, parentId: currentId, onProgress: () => {} });
            done += 1;
          }
          toast(`Uploaded ${done} ${done === 1 ? 'file' : 'files'}`, 'success');
          load(currentId);
        } catch (err) { showError(err); uploadBtn.disabled = false; if (done > 0) load(currentId); }
      });
      actions.appendChild(newBtn); actions.appendChild(uploadBtn); actions.appendChild(upInput);
    }
    head.appendChild(actions);
    wrap.appendChild(head);

    // Breadcrumbs for nested shared folders
    const nav = h('div', { className: 'breadcrumbs', style: { padding: '0 24px 10px' } });
    const addCrumb = (label, id, current = false) => {
      const b = h('button', { className: `crumb ${current ? 'current' : ''}`.trim(), type: 'button', disabled: current }, label);
      if (!current) b.addEventListener('click', () => load(id === rootItem.id ? null : id));
      nav.appendChild(b);
    };
    addCrumb(rootItem.name, rootItem.id, currentId === rootItem.id);
    const nested = crumbs.filter((c) => c.id !== rootItem.id);
    for (const c of nested) {
      nav.appendChild(h('span', { className: 'crumb-sep' }, icon('chevron-right', 14)));
      addCrumb(c.name, c.id, c.id === currentId);
    }
    wrap.appendChild(nav);

    if (info.items.length === 0) {
      wrap.appendChild(h('div', { className: 'empty-state', style: { padding: '44px 24px 54px' } },
        h('div', { className: 'empty-illustration' }, icon('folder-open', 48)),
        h('h3', {}, 'This folder is empty'),
        h('p', {}, info.role === 'editor' ? 'Upload files or create a folder to get started.' : 'Nothing has been added to this folder yet.'),
      ));
      return wrap;
    }
    const list = h('div', { className: 'share-folder-list' });
    for (const item of info.items) {
      const row = h('button', { className: 'share-list-row', type: 'button' });
      row.appendChild(typeIcon(item, 28));
      row.appendChild(h('span', { className: 'sl-name', title: item.name }, item.name));
      row.appendChild(h('span', { className: 'sl-meta' }, item.kind === 'folder' ? 'Folder' : fmtBytes(item.size)));
      row.appendChild(h('span', { className: 'sl-meta hide-sm', style: { width: '132px', 'text-align': 'right' } }, fmtDate(item.updated_at)));
      const dl = h('span', { className: 'btn-icon sm', role: 'button', tabindex: '0', title: `Download ${item.name}`, 'aria-label': `Download ${item.name}` }, icon('download', 16));
      dl.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          if (item.kind === 'folder') {
            toast('Preparing ZIP download…', 'info', 1800);
            const archive = await createFolderArchive(item.id);
            await downloadArchive(archive);
          } else {
            await downloadAndSave(item);
          }
        } catch (err) { showError(err); }
      });
      row.appendChild(dl);
      const more = h('span', { className: 'btn-icon sm', role: 'button', tabindex: '0', title: 'More actions', 'aria-label': `More actions for ${item.name}` }, icon('more-vertical', 16));
      more.addEventListener('click', (e) => {
        e.stopPropagation();
        const r = more.getBoundingClientRect();
        const menu = [{ label: item.kind === 'folder' ? 'Open folder' : 'Preview', icon: item.kind === 'folder' ? 'folder-open' : 'eye', onClick: () => { if (item.kind === 'folder') load(item.id); else openFilePreview({ ...item, role: info.role }); } }];
        menu.push({ label: 'Download', icon: 'download', onClick: async () => { try { if (item.kind === 'folder') { const a = await createFolderArchive(item.id); await downloadArchive(a); } else await downloadAndSave(item); } catch (err) { showError(err); } } });
        if (info.role === 'editor') {
          menu.push({ sep: true });
          menu.push({
            label: 'Rename', icon: 'edit', onClick: async () => {
              const name = await openPrompt({ title: `Rename ${item.kind}`, label: 'Name', value: item.name, confirmLabel: 'Rename' });
              if (!name || name === item.name) return;
              try { await api.renameFile(item.id, name); toast('Renamed', 'success'); load(state.folderId ?? currentId); } catch (err) { showError(err); }
            },
          });
        }
        openContextMenu(menu, r.left, r.bottom + 4);
      });
      row.appendChild(more);
      row.addEventListener('click', () => {
        if (item.kind === 'folder') load(item.id);
        else openFilePreview({ ...item, role: info.role });
      });
      list.appendChild(row);
    }
    wrap.appendChild(list);
    wrap.appendChild(h('div', { className: 'share-folder-list', style: { 'padding-top': '0', color: 'var(--muted)', 'font-size': '12px' } },
      h('span', {}, info.role === 'editor' ? 'You can upload, create folders and edit content through this link.' : 'This link is read-only. You can preview and download items.')));
    return wrap;
  }

  load(null);
  window.addEventListener('hashchange', () => { /* share page stays on its folder state */ });
}
