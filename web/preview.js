// Preview overlay and text editor for BDrive.
import {
  h, icon, typeIcon, fmtBytes, fmtDateTime, clear, toast, showError, spinner,
  openConfirm, openModal, copyText,
} from './ui.js';
import {
  downloadToBlob, downloadAndSave, contentUrl, api, getShareToken,
} from './api.js';

function canEditFile(file) {
  return ['owner', 'admin', 'editor'].includes(file.role);
}

function disposeMedia(root) {
  root.querySelectorAll('video, audio').forEach((m) => {
    try { m.pause(); m.removeAttribute('src'); m.load(); } catch { /* ignore */ }
  });
}

/**
 * Opens the full-screen preview overlay.
 * options: { onClose, onChanged, onDownload, onInfo, shareToken }
 */
export function openPreview(fileInput, options = {}) {
  const file = { ...fileInput };
  const share = options.shareToken || getShareToken();
  const previouslyFocused = document.activeElement;
  let closed = false;
  let objectUrl = null;
  let editorOpen = false;
  let currentText = null;
  let zoom = 1;

  const overlay = h('div', { className: 'preview-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Preview ${file.name}` });
  const header = h('div', { className: 'preview-header' });
  const stage = h('div', { className: 'preview-stage' });
  overlay.appendChild(header);
  overlay.appendChild(stage);

  const close = () => {
    if (closed) return;
    if (editorOpen) return;
    closed = true;
    disposeMedia(overlay);
    if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (previouslyFocused && previouslyFocused.focus) {
      setTimeout(() => { try { previouslyFocused.focus({ preventScroll: true }); } catch { /* ignore */ } }, 0);
    }
    if (options.onClose) options.onClose();
  };

  const onKey = (e) => {
    if (e.key === 'Escape' && !editorOpen && document.querySelectorAll('.modal-backdrop').length === 0) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  const refreshStar = () => {
    const starBtn = header.querySelector('[data-star-btn]');
    if (!starBtn) return;
    clear(starBtn);
    starBtn.appendChild(icon(file.starred ? 'star-filled' : 'star', 19));
    starBtn.classList.toggle('active', Boolean(file.starred));
    starBtn.title = file.starred ? 'Remove from starred' : 'Add to starred';
    starBtn.setAttribute('aria-label', starBtn.title);
    starBtn.style.color = file.starred ? '#ffc247' : '';
  };

  const download = async () => {
    try {
      toast(`Downloading ${file.name}…`, 'info', 1800);
      if (options.onDownload) await options.onDownload(file);
      else await downloadAndSave(file);
    } catch (err) { showError(err); }
  };

  const buildHeader = () => {
    clear(header);
    const closeBtn = h('button', { className: 'btn-icon', type: 'button', title: 'Close preview (Esc)', 'aria-label': 'Close preview' }, icon('close', 22));
    closeBtn.addEventListener('click', close);
    header.appendChild(closeBtn);
    header.appendChild(h('div', { className: 'preview-title-wrap' },
      typeIcon(file, 22),
      h('div', { className: 'col', style: { 'min-width': '0' } },
        h('span', { className: 'preview-title' }, file.name),
        h('span', { className: 'preview-sub' }, `${fmtBytes(file.size)} · ${fmtDateTime(file.updated_at)}`),
      ),
    ));
    const starBtn = h('button', { className: 'btn-icon', type: 'button', dataset: { starBtn: '1' } }, icon('star', 19));
    starBtn.addEventListener('click', async () => {
      try {
        if (options.onToggleStar) {
          const updated = await options.onToggleStar(file);
          if (updated) { file.starred = Boolean(updated.starred); refreshStar(); }
        }
      } catch (err) { showError(err); }
    });
    refreshStar();
    header.appendChild(starBtn);
    const infoBtn = h('button', { className: 'btn-icon hide-sm', type: 'button', title: 'Details', 'aria-label': 'Open details' }, icon('info', 20));
    infoBtn.addEventListener('click', () => { close(); if (options.onInfo) options.onInfo(file); });
    header.appendChild(infoBtn);
    const dl = h('button', { className: 'btn btn-sm btn-primary', type: 'button', title: 'Download' }, icon('download', 17), h('span', { className: 'btn-label' }, 'Download'));
    dl.addEventListener('click', download);
    header.appendChild(dl);
  };

  const setLoading = (label = 'Loading preview…') => {
    clear(stage);
    stage.appendChild(spinner(label, true));
  };

  const showFailure = (message) => {
    clear(stage);
    const box = h('div', { className: 'preview-unsupported' },
      h('div', { className: 'big-type' }, typeIcon(file, 54)),
      h('h3', {}, 'Preview unavailable'),
      h('p', {}, message || 'This file could not be previewed. You can still download it.'),
    );
    const btn = h('button', { className: 'btn btn-primary', type: 'button' }, icon('download', 18), h('span', {}, 'Download'));
    btn.addEventListener('click', download);
    box.appendChild(btn);
    stage.appendChild(box);
  };

  const showUnsupported = () => {
    clear(stage);
    const box = h('div', { className: 'preview-unsupported' },
      h('div', { className: 'big-type' }, typeIcon(file, 54)),
      h('h3', {}, 'No preview for this file type'),
      h('p', {}, 'Download the file to open it with an application on your device.'),
    );
    const btn = h('button', { className: 'btn btn-primary', type: 'button' }, icon('download', 18), h('span', {}, 'Download'));
    btn.addEventListener('click', download);
    box.appendChild(btn);
    stage.appendChild(box);
  };

  const applyZoom = (img) => {
    img.style.transform = `scale(${zoom})`;
    const label = stage.querySelector('.zoom-label');
    if (label) label.textContent = `${Math.round(zoom * 100)}%`;
  };

  const loadImage = async () => {
    setLoading('Loading image…');
    try {
      const blob = await downloadToBlob(file, { share });
      objectUrl = URL.createObjectURL(blob);
      clear(stage);
      zoom = 1;
      const img = h('img', { className: 'preview-image', src: objectUrl, alt: file.name, draggable: 'false' });
      img.addEventListener('dblclick', () => { zoom = zoom === 1 ? 2 : 1; applyZoom(img); });
      stage.appendChild(img);
      const bar = h('div', { className: 'preview-toolbar' });
      const mk = (name, title, fn) => { const b = h('button', { type: 'button', title, 'aria-label': title }, icon(name, 18)); b.addEventListener('click', fn); return b; };
      bar.appendChild(mk('zoom-out', 'Zoom out', () => { zoom = Math.max(0.25, zoom / 1.25); applyZoom(img); }));
      bar.appendChild(h('span', { className: 'zoom-label' }, '100%'));
      bar.appendChild(mk('zoom-in', 'Zoom in', () => { zoom = Math.min(5, zoom * 1.25); applyZoom(img); }));
      bar.appendChild(h('button', { type: 'button', title: 'Reset zoom', 'aria-label': 'Reset zoom' }, icon('maximize', 16), h('span', {}, 'Fit')));
      bar.lastChild.addEventListener('click', () => { zoom = 1; applyZoom(img); });
      stage.appendChild(bar);
    } catch (err) {
      if (err?.name === 'AbortError') return;
      showFailure(err?.message || 'Could not load image data.');
    }
  };

  const loadPdf = async () => {
    setLoading('Loading PDF…');
    try {
      const blob = new Blob([await downloadToBlob(file, { share })], { type: 'application/pdf' });
      objectUrl = URL.createObjectURL(blob);
      clear(stage);
      const frame = h('iframe', { className: 'preview-pdf', src: objectUrl, title: file.name });
      stage.appendChild(frame);
      const bar = h('div', { className: 'preview-toolbar' });
      const openBtn = h('button', { type: 'button', title: 'Open in a new tab' }, icon('external', 17), h('span', {}, 'Open in new tab'));
      openBtn.addEventListener('click', () => window.open(objectUrl, '_blank', 'noopener'));
      bar.appendChild(openBtn);
      stage.appendChild(bar);
    } catch (err) {
      showFailure(err?.message || 'Could not load PDF data.');
    }
  };

  const loadText = async () => {
    if (Number(file.size) > 5 * 1024 * 1024) {
      clear(stage);
      const box = h('div', { className: 'preview-unsupported' },
        h('div', { className: 'big-type' }, typeIcon(file, 54)),
        h('h3', {}, 'Text file is too large to preview'),
        h('p', {}, 'Files larger than 5 MB can be downloaded. Browser editing supports text files up to 900 KB.'),
      );
      const btn = h('button', { className: 'btn btn-primary', type: 'button' }, icon('download', 18), h('span', {}, 'Download'));
      btn.addEventListener('click', download);
      box.appendChild(btn);
      stage.appendChild(box);
      return;
    }
    setLoading('Loading text…');
    try {
      const blob = await downloadToBlob(file, { share });
      currentText = await blob.text();
      clear(stage);
      const wrap = h('div', { className: 'preview-text-wrap' }, h('pre', { className: 'preview-text' }, currentText || ' '));
      stage.appendChild(wrap);
      if (canEditFile(file) && Number(file.size) <= 900000) {
        const bar = h('div', { className: 'preview-toolbar' });
        const editBtn = h('button', { type: 'button', title: 'Edit this file' }, icon('edit', 16), h('span', {}, 'Edit'));
        editBtn.addEventListener('click', () => openEditorFlow());
        bar.appendChild(editBtn);
        const cp = h('button', { type: 'button', title: 'Copy text' }, icon('copy', 16), h('span', {}, 'Copy'));
        cp.addEventListener('click', async () => { const ok = await copyText(currentText || ''); toast(ok ? 'Copied text to clipboard' : 'Could not copy text', ok ? 'success' : 'error'); });
        bar.appendChild(cp);
        stage.appendChild(bar);
      }
    } catch (err) {
      showFailure(err?.message || 'Could not load text data.');
    }
  };

  const openEditorFlow = () => {
    editorOpen = true;
    openEditor(file, currentText ?? '', {
      onSaved: (data) => {
        file.size = data.item.size;
        file.updated_at = data.item.updated_at;
        file.version_count = data.item.version_count;
        currentText = data.text;
        if (options.onChanged) options.onChanged(data.item);
        buildHeader();
        loadText();
      },
      onClose: () => {
        editorOpen = false;
        buildHeader();
      },
    });
  };

  const loadMedia = (kind) => {
    clear(stage);
    const url = contentUrl(file.id, { share });
    let el;
    if (kind === 'video') {
      el = h('video', { className: 'preview-video', controls: true, playsinline: true, preload: 'metadata', src: url });
      stage.appendChild(el);
    } else {
      const wrap = h('div', { className: 'preview-audio-wrap' },
        h('div', { className: 'preview-audio-art' }, icon('music', 50)),
        h('div', { className: 'a-name' }, file.name),
        h('audio', { controls: true, preload: 'metadata', src: url }),
        h('div', { className: 'small', style: { color: '#9aa0ab', 'margin-top': '12px' } }, `Streaming · ${fmtBytes(file.size)}`),
      );
      stage.appendChild(wrap);
      el = wrap.querySelector('audio');
    }
    el.addEventListener('error', () => {
      if (!closed) showFailure('This media format cannot be played in your browser.');
    });
  };

  const load = () => {
    const kind = file.kind === 'folder' ? 'folder' : (file.preview_kind || 'other');
    if (kind === 'image') loadImage();
    else if (kind === 'pdf') loadPdf();
    else if (kind === 'text') loadText();
    else if (kind === 'video' || kind === 'audio') loadMedia(kind);
    else showUnsupported();
  };

  buildHeader();
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  load();

  return { close, overlay, getFile: () => ({ ...file }) };
}

/**
 * Full-screen plain text editor. Saves through POST /api/files/{id}/text, creating a new version.
 */
export function openEditor(file, initialText, { onSaved = null, onClose = null } = {}) {
  const overlay = h('div', { className: 'editor-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Edit ${file.name}` });
  let dirty = false;
  let saving = false;
  let closed = false;
  const status = h('span', { className: 'editor-status' }, 'Saved');
  const textarea = h('textarea', {
    className: 'editor-textarea', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', wrap: 'off',
    'aria-label': `Content of ${file.name}`,
  });
  textarea.value = initialText;

  const markDirty = () => {
    if (!dirty) { dirty = true; status.textContent = 'Unsaved changes'; status.classList.add('dirty'); }
  };
  const markSaved = () => {
    dirty = false; status.textContent = 'Saved'; status.classList.remove('dirty');
  };

  const save = async () => {
    if (saving) return;
    saving = true;
    saveBtn.disabled = true;
    const oldLabel = saveBtn.querySelector('span').textContent;
    saveBtn.querySelector('span').textContent = 'Saving…';
    try {
      const data = await api.saveText(file.id, textarea.value);
      markSaved();
      toast(`Saved version ${data.version_no}`, 'success');
      if (onSaved) onSaved({ ...data, text: textarea.value });
    } catch (err) {
      showError(err);
    } finally {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.querySelector('span').textContent = oldLabel;
    }
  };

  const close = async () => {
    if (closed) return;
    if (dirty) {
      const ok = await openConfirm({ title: 'Discard unsaved changes?', message: 'Your edits have not been saved as a new version.', confirmLabel: 'Discard', danger: true });
      if (!ok) return;
    }
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (onClose) onClose();
  };

  const onKey = (e) => {
    if (e.key === 'Escape' && document.querySelectorAll('.modal-backdrop').length === 0) { e.preventDefault(); e.stopPropagation(); close(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); save(); }
  };

  const closeBtn = h('button', { className: 'btn-icon', type: 'button', title: 'Close editor', 'aria-label': 'Close editor' }, icon('close', 21));
  closeBtn.addEventListener('click', close);
  const saveBtn = h('button', { className: 'btn btn-primary btn-sm', type: 'button', title: 'Save (Ctrl+S)' }, icon('save', 16), h('span', {}, 'Save version'));
  saveBtn.addEventListener('click', save);
  const top = h('div', { className: 'editor-top' },
    closeBtn,
    h('div', { className: 'editor-name' }, typeIcon(file, 22), h('span', { className: 'truncate' }, file.name)),
    status,
    h('div', { className: 'grow' }),
    h('span', { className: 'small muted hide-sm' }, 'Each save creates a version you can restore later.'),
    saveBtn,
  );
  overlay.appendChild(top);
  overlay.appendChild(h('div', { className: 'editor-body' }, textarea));

  textarea.addEventListener('input', markDirty);
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.setRangeText('  ', start, end, 'end');
      markDirty();
    }
  });
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  setTimeout(() => { textarea.focus(); textarea.setSelectionRange(0, 0); textarea.scrollTop = 0; }, 30);
  return { close, overlay };
}

export function closePreview(preview) {
  if (preview) preview.close();
}
