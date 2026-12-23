// BDrive main application: shell, navigation, file views, selection, uploads, sharing and details.
import {
  api, downloadToBlob, downloadAndSave, downloadArchive, createFolderArchive,
  contentUrl, sharePageUrl,
} from './api.js';
import { uploadFile, listPendingUploads, cancelPendingUpload, deletePendingUpload } from './transfer.js';
import {
  h, clear, icon, typeIcon, fmtBytes, fmtDate, fmtDateTime, timeAgo, avatarEl, toast, showError,
  openModal, openConfirm, openPrompt, openContextMenu, openAnchoredMenu, openUserMenu, dismissMenus,
  copyText, themeButton, logoImg, currentTheme, toggleTheme, debounce, spinner, appendChildrenTo,
  closeAllModals,
} from './ui.js';
import { renderSettingsPage } from './settings.js';

const enc = encodeURIComponent;

let previewModulePromise = null;
function loadPreviewModule() {
  if (!previewModulePromise) previewModulePromise = import('./preview.js');
  return previewModulePromise;
}

const VIEW_META = {
  my: { title: 'My Drive', icon: 'drive', emptyTitle: 'Your drive is empty', emptyText: 'Drop files anywhere on this page or use the New button to upload your first file.', emptyIcon: 'upload-cloud' },
  shared: { title: 'Shared with me', icon: 'users', emptyTitle: 'Nothing shared with you yet', emptyText: 'Files and folders that other people share with you will appear here.', emptyIcon: 'users' },
  recent: { title: 'Recent', icon: 'clock', emptyTitle: 'No recent files', emptyText: 'Files you preview, download, upload or edit will show up here for quick access.', emptyIcon: 'clock' },
  starred: { title: 'Starred', icon: 'star', emptyTitle: 'No starred items', emptyText: 'Star important files and folders to keep them within easy reach.', emptyIcon: 'star' },
  trash: { title: 'Trash', icon: 'trash', emptyTitle: 'Trash is empty', emptyText: 'Items you move to trash appear here. You can restore them or delete them forever.', emptyIcon: 'trash' },
  search: { title: 'Search results', icon: 'search', emptyTitle: 'No matching items', emptyText: 'Try different keywords or loosen your filters.', emptyIcon: 'search' },
  folder: { title: 'Folder', icon: 'folder', emptyTitle: 'This folder is empty', emptyText: 'Drop files here or use the New button to add something to this folder.', emptyIcon: 'folder-open' },
  admin: { title: 'Admin console', icon: 'shield', emptyTitle: '', emptyText: '', emptyIcon: 'shield' },
  settings: { title: 'Settings', icon: 'settings', emptyTitle: '', emptyText: '', emptyIcon: 'settings' },
};

const SORT_LABELS = { name: 'Name', modified: 'Last modified', size: 'Size', type: 'Type' };

export function initDriveApp(root, bootstrap) {
  const state = {
    user: bootstrap.user,
    quota: bootstrap.quota,
    view: 'my',
    folderId: null,
    parent: null,
    breadcrumbs: [],
    items: [],
    loading: true,
    error: null,
    selection: new Set(),
    lastSelectedIndex: -1,
    viewMode: readPref('bdrive-view', 'list') === 'grid' ? 'grid' : 'list',
    sortKey: readPref('bdrive-sort', 'name'),
    sortDir: readPref('bdrive-dir', 'asc') === 'desc' ? 'desc' : 'asc',
    typeFilter: 'any',
    searchParams: emptySearchParams(),
    detailsId: null,
    detailsTab: 'details',
    detailsData: null,
    detailsLoading: false,
    uploads: [],
    uploadsCollapsed: false,
    clipboard: null,
    sidebarOpen: false,
    adminRefresh: 0,
  };
  let loadSeq = 0;
  let topbarRefs = null;
  let sidebarRefs = null;
  let lastRenderedIds = [];
  let lastRenderedItems = [];
  const viewCache = new Map();
  const VIEW_CACHE_TTL = 30000;
  let quotaInFlight = null;
  let quotaTimer = null;
  let adminLoadSeq = 0;
  let virtualList = null;
  let virtualGrid = null;
  let virtualRaf = 0;
  let headerCheckbox = null;
  let detailsObjectUrl = null;
  let detailedImageFor = null;
  let directoryCache = null;
  let searchDebounceTimer = null;
  let dropOverlay = null;
  let dragDepth = 0;

  // ---------------------------------------------------------------------------
  // Small helpers

  function readPref(key, fallback) {
    try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
  }
  function writePref(key, value) {
    try { localStorage.setItem(key, value); } catch { /* ignore */ }
  }
  function emptySearchParams() {
    return { q: '', type: '', owner: '', modified: '', starred: '', trash: '', min_size: '', max_size: '' };
  }
  function currentTargetParent() {
    if (state.view === 'folder' && state.folderId) return state.folderId;
    return null;
  }
  function canEditItem(item) {
    return ['owner', 'admin', 'editor'].includes(item.role);
  }
  function canManageItem(item) {
    return ['owner', 'admin'].includes(item.role);
  }
  function selectedItems() {
    return state.items.filter((it) => state.selection.has(it.id));
  }
  function viewTitle() {
    if (state.view === 'folder') return state.parent?.name || 'Folder';
    return VIEW_META[state.view]?.title || 'BDrive';
  }
  function searchParamsToQuery(params = state.searchParams) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== '' && v !== null && v !== undefined) sp.set(k, String(v));
    return sp.toString();
  }
  function parseHash() {
    const raw = window.location.hash.replace(/^#\/?/, '');
    const [pathPart, queryPart] = raw.split('?');
    const seg = pathPart.split('/').filter(Boolean);
    const params = Object.fromEntries(new URLSearchParams(queryPart || ''));
    if (seg[0] === 'folder' && seg[1]) return { view: 'folder', folderId: Number(seg[1]), params: {} };
    if (['shared', 'recent', 'starred', 'trash', 'admin', 'settings'].includes(seg[0])) return { view: seg[0], folderId: null, params: {} };
    if (seg[0] === 'search') return { view: 'search', folderId: null, params: { ...emptySearchParams(), ...params } };
    return { view: 'my', folderId: null, params: {} };
  }
  function navigate(hash) {
    if (window.location.hash === hash) applyHash();
    else window.location.hash = hash;
  }

  // ---------------------------------------------------------------------------
  // Shell

  const appShell = h('div', { className: 'app-shell' });
  const topbar = buildTopbar();
  const sidebar = buildSidebar();
  const sidebarOverlay = h('div', { className: 'sidebar-overlay' });
  sidebarOverlay.addEventListener('click', () => setSidebarOpen(false));
  const mainArea = h('main', { className: 'main-area', id: 'main-content' });
  const contextBar = h('div', { className: 'context-bar' });
  const toolbar = h('div', { className: 'toolbar', role: 'toolbar', 'aria-label': 'File actions' });
  const filterRow = h('div', { className: 'filter-chip-row hidden' });
  const contentScroll = h('div', { className: 'content-scroll', id: 'content-scroll' });
  const contentArea = h('div', { className: 'content-area' });
  contentScroll.appendChild(contentArea);
  mainArea.appendChild(contextBar);
  mainArea.appendChild(toolbar);
  mainArea.appendChild(filterRow);
  mainArea.appendChild(contentScroll);
  const detailsHost = h('div', { className: 'details-host', style: { display: 'contents' } });
  const appBody = h('div', { className: 'app-body' });
  appBody.appendChild(sidebar);
  appBody.appendChild(mainArea);
  appBody.appendChild(detailsHost);
  const uploadHost = h('div', { id: 'upload-host' });
  appShell.appendChild(topbar);
  appShell.appendChild(sidebarOverlay);
  appShell.appendChild(appBody);
  appShell.appendChild(uploadHost);
  root.appendChild(appShell);

  const fileInput = h('input', { type: 'file', multiple: true, className: 'hidden', 'aria-hidden': 'true' });
  const folderInput = h('input', { type: 'file', multiple: true, className: 'hidden', webkitdirectory: '', 'aria-hidden': 'true' });
  document.body.appendChild(fileInput);
  document.body.appendChild(folderInput);
  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    if (files.length) uploadLocalFiles(files);
  });
  folderInput.addEventListener('change', () => {
    const files = Array.from(folderInput.files || []);
    folderInput.value = '';
    if (files.length) {
      const entries = files.map((f) => ({ file: f, path: (f.webkitRelativePath || f.name).split('/').slice(0, -1) }));
      uploadEntries(entries);
    }
  });

  function buildTopbar() {
    const menuBtn = h('button', { className: 'btn-icon mobile-menu-btn', type: 'button', 'aria-label': 'Open navigation' }, icon('menu', 22));
    menuBtn.addEventListener('click', () => setSidebarOpen(true));
    const brand = h('a', { className: 'brand', href: '#/drive', 'aria-label': 'BDrive home' }, logoImg());
    brand.addEventListener('click', (e) => { e.preventDefault(); navigate('#/drive'); });
    const searchInput = h('input', {
      className: 'search-input', type: 'search', placeholder: 'Search in BDrive', autocomplete: 'off',
      'aria-label': 'Search files and folders', spellcheck: 'false',
    });
    const clearBtn = h('button', { className: 'search-clear hidden', type: 'button', 'aria-label': 'Clear search' }, icon('close', 17));
    const filterBtn = h('button', { className: 'search-filter-btn', type: 'button', title: 'Advanced search filters', 'aria-label': 'Advanced search filters' }, icon('filter', 17), h('span', { className: 'label' }, 'Filters'));
    const searchbar = h('div', { className: 'searchbar', role: 'search' }, icon('search', 19, 'search-icon'), searchInput, clearBtn, filterBtn);
    const themeBtn = themeButton('hide-sm');
    const helpBtn = h('button', { className: 'btn-icon', type: 'button', title: 'Keyboard shortcuts', 'aria-label': 'Keyboard shortcuts' }, icon('help', 21));
    helpBtn.addEventListener('click', openShortcutsModal);
    const userBtn = h('button', { className: 'user-btn', type: 'button', 'aria-label': 'Account menu', title: state.user.name }, avatarEl(state.user));
    userBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openUserMenu(userBtn, state.user, {
        isAdmin: state.user.role === 'admin',
        theme: () => { toggleTheme(); renderChrome(); },
        account: openAccountModal,
        settings: () => navigate('#/settings'),
        admin: () => navigate('#/admin'),
        shortcuts: openShortcutsModal,
        logout: doLogout,
      });
    });

    const updateSearchUi = () => {
      clearBtn.classList.toggle('hidden', searchInput.value.length === 0);
      const activeCount = activeFilterCount();
      filterBtn.classList.toggle('has-filters', activeCount > 0);
      filterBtn.classList.toggle('active', state.view === 'search' && window.innerWidth > 860);
    };
    searchInput.addEventListener('input', () => {
      updateSearchUi();
      clearTimeout(searchDebounceTimer);
      const q = searchInput.value.trim();
      searchDebounceTimer = setTimeout(() => {
        if (q.length === 0) {
          if (state.view === 'search' && !hasActiveSearchFilters()) navigate('#/drive');
          return;
        }
        state.searchParams = { ...emptySearchParams(), ...(state.view === 'search' ? state.searchParams : {}), q };
        navigate(`#/search?${searchParamsToQuery()}`);
      }, 450);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(searchDebounceTimer);
        const q = searchInput.value.trim();
        state.searchParams = { ...emptySearchParams(), ...(state.view === 'search' ? state.searchParams : {}), q };
        if (q.length === 0 && !hasActiveSearchFilters()) {
          if (state.view !== 'my') navigate('#/drive');
        } else {
          navigate(`#/search?${searchParamsToQuery()}`);
        }
      } else if (e.key === 'Escape') {
        searchInput.blur();
      }
    });
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      clearTimeout(searchDebounceTimer);
      updateSearchUi();
      if (state.view === 'search') {
        state.searchParams = emptySearchParams();
        navigate('#/drive');
      }
      searchInput.focus();
    });
    filterBtn.addEventListener('click', openSearchFiltersModal);
    topbarRefs = { searchInput, clearBtn, filterBtn, updateSearchUi, userBtn };
    return h('header', { className: 'topbar' }, menuBtn, brand, searchbar, h('div', { className: 'topbar-spacer' }), h('div', { className: 'topbar-actions' }, themeBtn, helpBtn, userBtn));
  }
  function buildSidebar() {
    const closeMobile = h('button', { className: 'btn-icon', type: 'button', 'aria-label': 'Close navigation' }, icon('close', 20));
    closeMobile.addEventListener('click', () => setSidebarOpen(false));
    const head = h('div', { className: 'sidebar-head-mobile' }, h('span', { className: 'strong' }, 'Menu'), closeMobile);
    const newBtn = h('button', { className: 'new-btn', type: 'button' }, icon('add', 20), h('span', {}, 'New'));
    newBtn.addEventListener('click', (e) => { e.stopPropagation(); openNewMenu(newBtn); });
    const newWrap = h('div', { className: 'new-btn-wrap' }, newBtn);
    const nav = h('nav', { className: 'nav-list', 'aria-label': 'Drive' });
    const navItems = [
      { key: 'my', label: 'My Drive', icon: 'drive' },
      { key: 'shared', label: 'Shared with me', icon: 'users' },
      { key: 'recent', label: 'Recent', icon: 'clock' },
      { key: 'starred', label: 'Starred', icon: 'star' },
      { key: 'trash', label: 'Trash', icon: 'trash' },
    ];
    for (const it of navItems) {
      const btn = h('button', { className: 'nav-item', type: 'button', dataset: { nav: it.key } }, icon(it.icon, 19), h('span', {}, it.label), h('span', { className: 'count hidden' }));
      btn.addEventListener('click', () => {
        setSidebarOpen(false);
        if (it.key === 'my') navigate('#/drive'); else navigate(`#/${it.key}`);
      });
      nav.appendChild(btn);
    }
    const divider = h('div', { className: 'nav-divider' });
    const extraNav = h('div', { className: 'nav-list' });
    const activityBtn = h('button', { className: 'nav-item', type: 'button', dataset: { nav: 'activity' } }, icon('history', 19), h('span', {}, 'Activity'));
    activityBtn.addEventListener('click', () => { setSidebarOpen(false); openActivityModal(); });
    extraNav.appendChild(activityBtn);
    const settingsBtn = h('button', { className: 'nav-item', type: 'button', dataset: { nav: 'settings' } }, icon('settings', 19), h('span', {}, 'Settings'));
    settingsBtn.addEventListener('click', () => { setSidebarOpen(false); navigate('#/settings'); });
    extraNav.appendChild(settingsBtn);
    const adminBtn = h('button', { className: 'nav-item', type: 'button', dataset: { nav: 'admin' } }, icon('shield', 19), h('span', {}, 'Admin console'));
    adminBtn.addEventListener('click', () => { setSidebarOpen(false); navigate('#/admin'); });
    if (state.user.role === 'admin') extraNav.appendChild(adminBtn);
    const storageCard = h('div', { className: 'storage-card' });
    const footer = h('div', { className: 'sidebar-footer' }, storageCard);
    const scroll = h('div', { className: 'sidebar-scroll' }, head, newWrap, nav, divider, extraNav);
    const sidebarEl = h('aside', { className: 'sidebar', 'aria-label': 'Primary navigation' }, scroll, footer);
    sidebarRefs = { nav, extraNav, storageCard, adminBtn, settingsBtn };
    return sidebarEl;
  }
  function setSidebarOpen(open) {
    state.sidebarOpen = Boolean(open);
    appShell.classList.toggle('sidebar-open', state.sidebarOpen);
  }

  function renderSidebarChrome() {
    sidebarRefs.nav.querySelectorAll('.nav-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.nav === state.view || (el.dataset.nav === 'my' && state.view === 'folder'));
    });
    sidebarRefs.extraNav.querySelectorAll('.nav-item').forEach((el) => {
      el.classList.toggle('active', el.dataset.nav === state.view && ['admin', 'settings'].includes(el.dataset.nav));
    });
    const q = state.quota || { used: 0, limit: 0, percent: 0 };
    clear(sidebarRefs.storageCard);
    const pct = Math.max(0, Math.min(100, Number(q.percent || 0)));
    const bar = h('div', { className: 'storage-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(pct)) }, h('span', { style: { width: `${pct}%` } }));
    if (pct >= 100) bar.firstChild.style.background = 'var(--danger)';
    sidebarRefs.storageCard.appendChild(h('div', { className: 'storage-title' }, icon('cloud', 17), h('span', {}, 'Storage')));
    sidebarRefs.storageCard.appendChild(bar);
    sidebarRefs.storageCard.appendChild(h('div', { className: 'storage-text' }, `${fmtBytes(q.used)} of ${fmtBytes(q.limit)} used`));
    const link = h('button', { className: 'storage-link', type: 'button' }, pct >= 90 ? 'Storage almost full' : 'Manage storage');
    link.addEventListener('click', openStorageModal);
    sidebarRefs.storageCard.appendChild(link);
  }

  async function refreshQuota() {
    if (quotaInFlight) return quotaInFlight;
    quotaInFlight = (async () => {
      try {
        const data = await api.me();
        state.user = data.user;
        state.quota = data.quota;
        renderSidebarChrome();
      } catch (err) {
        if (err.status === 401) window.location.reload();
      } finally {
        quotaInFlight = null;
      }
    })();
    return quotaInFlight;
  }
  function scheduleQuotaRefresh() {
    clearTimeout(quotaTimer);
    quotaTimer = setTimeout(() => { refreshQuota(); }, 220);
  }

  // ---------------------------------------------------------------------------
  // Chrome rendering

  function renderChrome() {
    if (topbarRefs) {
      const inSearch = state.view === 'search';
      if (inSearch) topbarRefs.searchInput.value = state.searchParams.q || '';
      else if (document.activeElement !== topbarRefs.searchInput) topbarRefs.searchInput.value = '';
      topbarRefs.updateSearchUi();
    }
    renderSidebarChrome();
    renderContextBar();
    renderToolbar();
    renderFilterRow();
  }

  function renderContextBar() {
    clear(contextBar);
    const meta = VIEW_META[state.view] || VIEW_META.my;
    let title = viewTitle();
    if (state.view === 'search' && state.searchParams.q) title = `Search: “${state.searchParams.q}”`;
    contextBar.appendChild(h('div', { className: 'context-left' },
      h('div', { className: 'context-heading' },
        h('h1', { className: 'context-title' }, title),
        state.view === 'folder' ? renderBreadcrumbs() : h('div', { className: 'context-subtitle' }, viewSubtitle()),
      ),
    ));
    const actions = h('div', { className: 'context-actions' });
    const refreshBtn = h('button', { className: 'btn-icon', type: 'button', title: 'Refresh', 'aria-label': 'Refresh' }, icon('refresh', 19));
    refreshBtn.addEventListener('click', () => loadView({ force: true }));
    actions.appendChild(refreshBtn);
    if (state.view !== 'admin' && state.view !== 'settings') {
      const detailsBtn = h('button', { className: `btn-icon ${state.detailsId ? 'active' : ''}`.trim(), type: 'button', title: 'Details panel', 'aria-label': 'Toggle details panel' }, icon('panel-right', 19));
      detailsBtn.addEventListener('click', () => {
        if (state.detailsId) closeDetails();
        else {
          const items = selectedItems();
          const target = items[0] || state.items[0];
          if (target) openDetails(target.id); else toast('Select an item to see its details', 'info');
        }
      });
      actions.appendChild(detailsBtn);
    }
    if (state.view === 'my' && state.items.length > 0) {
      const newBtn = h('button', { className: 'btn btn-primary btn-sm context-new-btn', type: 'button' }, icon('add', 16), h('span', { className: 'label' }, 'New'));
      newBtn.addEventListener('click', (e) => { e.stopPropagation(); openNewMenu(newBtn); });
      actions.appendChild(newBtn);
    }
    contextBar.appendChild(actions);
  }

  function viewSubtitle() {
    switch (state.view) {
      case 'my': return 'All your files and folders';
      case 'shared': return 'Files and folders others shared with you';
      case 'recent': return 'Recently opened and edited files';
      case 'starred': return 'Items you marked with a star';
      case 'trash': return 'Items stay here until you delete them forever';
      case 'search': return 'Search across everything you can access';
      case 'admin': return 'Users, storage and instance activity';
      case 'settings': return 'Deployment mode, resumable transfers and limits';
      default: return '';
    }
  }

  function renderBreadcrumbs() {
    const nav = h('nav', { className: 'breadcrumbs', 'aria-label': 'Breadcrumb' });
    const addCrumb = (label, hash, current = false) => {
      const b = h('button', { className: `crumb ${current ? 'current' : ''}`.trim(), type: 'button', disabled: current, title: label }, label);
      if (!current && hash) b.addEventListener('click', () => navigate(hash));
      nav.appendChild(b);
    };
    addCrumb('My Drive', '#/drive', state.view === 'my');
    const crumbs = state.breadcrumbs || [];
    crumbs.forEach((c, idx) => {
      nav.appendChild(h('span', { className: 'crumb-sep' }, icon('chevron-right', 14)));
      const current = idx === crumbs.length - 1;
      addCrumb(c.name, `#/folder/${c.id}`, current);
    });
    return nav;
  }

  function renderToolbar() {
    clear(toolbar);
    if (state.view === 'admin' || state.view === 'settings') { toolbar.classList.add('hidden'); return; }
    toolbar.classList.remove('hidden');
    const selected = selectedItems();
    const left = h('div', { className: 'toolbar-left selection-actions' });
    const right = h('div', { className: 'toolbar-right' });
    if (selected.length > 0) {
      const allStarred = selected.every((it) => it.starred);
      const canTrash = selected.every((it) => canManageItem(it));
      left.appendChild(h('span', { className: 'selection-label' }, `${selected.length} selected`));
      const mk = (label, iconName, onClick, { danger = false, title = '', disabled = false, cls = '' } = {}) => {
        const b = h('button', { className: `btn btn-ghost btn-sm ${danger ? 'danger' : ''} ${cls}`.trim(), type: 'button', title: title || label, 'aria-label': title || label, disabled }, icon(iconName, 17), h('span', {}, label));
        b.addEventListener('click', onClick);
        return b;
      };
      left.appendChild(mk('Download', 'download', () => downloadSelected(), { title: 'Download selected' }));
      if (state.view === 'trash') {
        left.appendChild(mk('Restore', 'rotate-ccw', () => restoreSelected(), { title: 'Restore from trash' }));
        left.appendChild(mk('Delete forever', 'trash-2', () => deleteSelectedPermanent(), { danger: true, title: 'Delete forever', cls: 'primary-danger-action' }));
      } else {
        if (selected.length === 1) {
          left.appendChild(mk('Share', 'share', () => openShareModal(selected[0]), { title: 'Share' }));
          left.appendChild(mk('Rename', 'edit', () => renameSelected(), { title: 'Rename (F2)' }));
        }
        left.appendChild(mk('Move', 'move', () => openMoveModal(selected), { title: 'Move to folder' }));
        left.appendChild(mk('Copy', 'copy', () => copySelected(), { title: 'Make a copy' }));
        left.appendChild(mk(allStarred ? 'Unstar' : 'Star', allStarred ? 'star-filled' : 'star', () => starSelected(!allStarred), { title: allStarred ? 'Remove star' : 'Add star' }));
        if (canTrash) left.appendChild(mk('Trash', 'trash', () => trashSelected(), { danger: true, title: 'Move to trash (Delete)' }));
      }
      const clearBtn = h('button', { className: 'btn btn-ghost btn-sm', type: 'button', title: 'Clear selection (Esc)', 'aria-label': 'Clear selection' }, icon('close', 17));
      clearBtn.addEventListener('click', clearSelection);
      left.appendChild(clearBtn);
    } else {
      const count = visibleItems().length;
      left.appendChild(h('span', { className: 'small muted', style: { 'padding-left': '2px' } }, state.loading ? 'Loading…' : `${count} ${count === 1 ? 'item' : 'items'}`));
    }
    // Sort control
    const sortSel = h('select', { className: 'select select-sm', 'aria-label': 'Sort by' });
    for (const [k, label] of Object.entries(SORT_LABELS)) {
      const opt = h('option', { value: k }, `Sort: ${label}`);
      if (state.sortKey === k) opt.selected = true;
      sortSel.appendChild(opt);
    }
    sortSel.addEventListener('change', () => { state.sortKey = sortSel.value; writePref('bdrive-sort', state.sortKey); renderToolbar(); renderContent(); });
    const dirBtn = h('button', { className: 'btn-icon sm', type: 'button', title: state.sortDir === 'asc' ? 'Ascending order' : 'Descending order', 'aria-label': 'Toggle sort direction' }, icon(state.sortDir === 'asc' ? 'chevron-down' : 'chevron-up', 17));
    if (!['chevron-up'].includes('chevron-up')) { /* icon fallback handled below */ }
    // Use available icon set: show arrow-like indicator via text + chevron-down/up drawn with CSS-free inline SVG.
    clear(dirBtn);
    dirBtn.appendChild(dirSvg(state.sortDir));
    dirBtn.addEventListener('click', () => { state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc'; writePref('bdrive-dir', state.sortDir); renderToolbar(); renderContent(); });
    const sortWrap = h('div', { className: 'sort-wrap' }, sortSel, dirBtn);
    const typeSel = h('select', { className: 'select select-sm', 'aria-label': 'Filter by type', style: { width: 'auto' } });
    const typeOptions = [['any', 'All types'], ['folder', 'Folders'], ['document', 'Documents'], ['image', 'Images'], ['video', 'Videos'], ['audio', 'Audio'], ['pdf', 'PDFs'], ['text', 'Text'], ['archive', 'Archives'], ['other', 'Other']];
    for (const [v, l] of typeOptions) {
      const opt = h('option', { value: v }, l);
      if (state.typeFilter === v) opt.selected = true;
      typeSel.appendChild(opt);
    }
    typeSel.addEventListener('change', () => { state.typeFilter = typeSel.value; renderContent(); });
    const toggle = h('div', { className: 'view-toggle', role: 'group', 'aria-label': 'View mode' });
    const listBtn = h('button', { type: 'button', title: 'List view', 'aria-label': 'List view', className: state.viewMode === 'list' ? 'active' : '' }, icon('list', 18));
    const gridBtn = h('button', { type: 'button', title: 'Grid view', 'aria-label': 'Grid view', className: state.viewMode === 'grid' ? 'active' : '' }, icon('grid', 18));
    listBtn.addEventListener('click', () => { state.viewMode = 'list'; writePref('bdrive-view', 'list'); renderToolbar(); renderContent(); });
    gridBtn.addEventListener('click', () => { state.viewMode = 'grid'; writePref('bdrive-view', 'grid'); renderToolbar(); renderContent(); });
    toggle.appendChild(listBtn); toggle.appendChild(gridBtn);
    right.appendChild(sortWrap);
    right.appendChild(typeSel);
    right.appendChild(toggle);
    toolbar.appendChild(left);
    toolbar.appendChild(right);
  }

  function dirSvg(dir) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '16'); svg.setAttribute('height', '16');
    svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = dir === 'asc' ? '<path d="M12 19V5m-6 6 6-6 6 6"/>' : '<path d="M12 5v14m6-6-6 6-6-6"/>';
    return svg;
  }

  function activeFilterCount() {
    return Object.entries(state.searchParams).filter(([k, v]) => k !== 'q' && v !== '' && v !== null && v !== undefined).length;
  }
  function hasActiveSearchFilters() {
    return activeFilterCount() > 0;
  }

  function renderFilterRow() {
    clear(filterRow);
    if (state.view !== 'search' || activeFilterCount() === 0) {
      filterRow.classList.add('hidden');
      return;
    }
    filterRow.classList.remove('hidden');
    const p = state.searchParams;
    const addChip = (label, onRemove) => {
      const x = h('button', { type: 'button', 'aria-label': `Remove filter ${label}` }, icon('close', 13));
      x.addEventListener('click', onRemove);
      filterRow.appendChild(h('span', { className: 'chip active' }, h('span', {}, label), x));
    };
    const removeAndRun = (key) => { state.searchParams = { ...state.searchParams, [key]: '' }; navigate(`#/search?${searchParamsToQuery()}`); };
    const typeNames = { folder: 'Folders', document: 'Documents', image: 'Images', video: 'Videos', audio: 'Audio', pdf: 'PDFs', text: 'Text', archive: 'Archives', other: 'Other' };
    if (p.type) addChip(`Type: ${typeNames[p.type] || p.type}`, () => removeAndRun('type'));
    if (p.owner) addChip(`Owner: ${p.owner === 'me' ? 'Me' : 'Others'}`, () => removeAndRun('owner'));
    if (p.modified) addChip(`Modified: ${{ today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', year: 'Last year' }[p.modified] || p.modified}`, () => removeAndRun('modified'));
    if (p.starred) addChip(p.starred === 'yes' ? 'Starred' : 'Not starred', () => removeAndRun('starred'));
    if (p.trash) addChip(`Trash: ${{ only: 'Only', include: 'Included' }[p.trash] || p.trash}`, () => removeAndRun('trash'));
    if (p.min_size || p.max_size) addChip(`Size: ${p.min_size ? `≥ ${fmtBytes(p.min_size)}` : ''}${p.min_size && p.max_size ? ' · ' : ''}${p.max_size ? `≤ ${fmtBytes(p.max_size)}` : ''}`, () => { state.searchParams = { ...state.searchParams, min_size: '', max_size: '' }; navigate(`#/search?${searchParamsToQuery()}`); });
    const clearAll = h('button', { className: 'chip', type: 'button' }, icon('close', 13), h('span', {}, 'Clear filters'));
    clearAll.addEventListener('click', () => {
      const q = state.searchParams.q;
      state.searchParams = { ...emptySearchParams(), q };
      if (q) navigate(`#/search?${searchParamsToQuery()}`); else navigate('#/drive');
    });
    filterRow.appendChild(clearAll);
  }

  // ---------------------------------------------------------------------------
  // Loading and content

  function visibleItems() {
    let list = state.items.slice();
    if (state.typeFilter !== 'any') {
      list = list.filter((it) => {
        if (state.typeFilter === 'folder') return it.kind === 'folder';
        if (it.kind !== 'file') return false;
        const pk = it.preview_kind;
        if (state.typeFilter === 'file') return true;
        if (state.typeFilter === 'document') return pk === 'document' || pk === 'text';
        return pk === state.typeFilter;
      });
    }
    const dir = state.sortDir === 'asc' ? 1 : -1;
    const key = state.sortKey;
    list.sort((a, b) => {
      if ((a.kind === 'folder') !== (b.kind === 'folder')) return a.kind === 'folder' ? -1 : 1;
      let cmp = 0;
      if (key === 'name') cmp = String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' });
      else if (key === 'modified') cmp = Number(a.updated_at) - Number(b.updated_at);
      else if (key === 'size') cmp = Number(a.size) - Number(b.size);
      else if (key === 'type') {
        const at = a.kind === 'folder' ? '' : `${a.preview_kind}`;
        const bt = b.kind === 'folder' ? '' : `${b.preview_kind}`;
        cmp = at.localeCompare(bt) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' });
      }
      if (cmp === 0) cmp = Number(a.id) - Number(b.id);
      return cmp * dir;
    });
    return list;
  }

  function currentCacheKey() {
    if (state.view === 'folder') return `folder:${state.folderId}`;
    if (state.view === 'search') return `search:${searchParamsToQuery()}`;
    return `view:${state.view}`;
  }
  function clearViewCache() { viewCache.clear(); }
  function putViewCache(key, data) {
    viewCache.delete(key);
    viewCache.set(key, { items: data.items || [], parent: data.parent || null, breadcrumbs: data.breadcrumbs || [], ts: Date.now() });
    while (viewCache.size > 24) viewCache.delete(viewCache.keys().next().value);
  }
  function applyViewData(data) {
    state.items = data.items || [];
    state.parent = data.parent || null;
    state.breadcrumbs = data.breadcrumbs || [];
    state.loading = false;
    state.error = null;
  }

  async function loadView({ quiet = false, force = false } = {}) {
    const seq = ++loadSeq;
    closeDetails();
    state.selection = new Set();
    state.lastSelectedIndex = -1;
    state.error = null;
    if (state.view === 'admin' || state.view === 'settings') {
      state.loading = false;
      state.items = [];
      renderChrome();
      renderContent();
      return;
    }
    const cacheKey = currentCacheKey();
    if (!quiet && !force) {
      const cached = viewCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < VIEW_CACHE_TTL) {
        applyViewData(cached);
        pruneSelection();
        renderChrome();
        renderContent();
        return;
      }
    }
    if (!quiet) {
      state.loading = true;
      state.items = [];
      renderChrome();
      renderContent();
    }
    try {
      let data;
      if (state.view === 'folder') data = await api.listFiles({ parent_id: state.folderId });
      else if (state.view === 'search') {
        const params = { ...state.searchParams };
        if (params.q === '') delete params.q;
        data = await api.search(params);
      } else data = await api.listFiles({ view: state.view });
      if (seq !== loadSeq) return;
      putViewCache(cacheKey, data);
      applyViewData(data);
    } catch (err) {
      if (seq !== loadSeq) return;
      state.loading = false;
      state.error = err;
      state.items = [];
    }
    if (seq !== loadSeq) return;
    pruneSelection();
    renderChrome();
    renderContent();
  }

  async function refreshCurrent({ quiet = true } = {}) {
    if (state.view === 'admin') {
      state.adminRefresh += 1;
      renderContent();
      return;
    }
    if (state.view === 'settings') {
      renderContent();
      return;
    }
    if (quiet) {
      // Reload data without swapping in a loading skeleton.
      clearViewCache();
      const seq = ++loadSeq;
      try {
        let data;
        if (state.view === 'folder') data = await api.listFiles({ parent_id: state.folderId });
        else if (state.view === 'search') {
          const params = { ...state.searchParams };
          if (params.q === '') delete params.q;
          data = await api.search(params);
        } else data = await api.listFiles({ view: state.view });
        if (seq !== loadSeq) return;
        putViewCache(currentCacheKey(), data);
        applyViewData(data);
        pruneSelection();
        renderChrome();
        renderContent();
        if (state.detailsId) loadDetailsData();
        scheduleQuotaRefresh();
      } catch (err) {
        if (err.status === 401) window.location.reload();
        else if (seq === loadSeq) { showError(err); }
      }
      return;
    }
    await loadView();
  }

  function pruneSelection() {
    const valid = new Set(state.items.map((it) => it.id));
    for (const id of Array.from(state.selection)) if (!valid.has(id)) state.selection.delete(id);
  }

  function resetVirtual() {
    virtualList = null;
    virtualGrid = null;
    headerCheckbox = null;
    if (virtualRaf) { cancelAnimationFrame(virtualRaf); virtualRaf = 0; }
  }
  function scheduleVirtualPaint() {
    if (virtualRaf || (!virtualList && !virtualGrid)) return;
    virtualRaf = requestAnimationFrame(() => {
      virtualRaf = 0;
      if (virtualList) paintVirtualList();
      if (virtualGrid) paintVirtualGrid();
    });
  }

  function renderContent() {
    clear(contentArea);
    resetVirtual();
    if (state.view === 'admin') {
      const seq = ++adminLoadSeq;
      contentArea.appendChild(h('div', { className: 'content-inner' }, spinner('Loading admin console…')));
      import('./admin.js').then(({ renderAdminPage }) => {
        if (state.view !== 'admin' || seq !== adminLoadSeq) return;
        renderAdminPage(contentArea, {
          currentUser: state.user,
          refreshKey: state.adminRefresh,
          onUsersChanged: async () => { await refreshQuota(); },
        });
      }).catch(showError);
      return;
    }
    if (state.view === 'settings') {
      renderSettingsPage(contentArea, { currentUser: state.user });
      return;
    }
    if (state.loading) {
      const wrap = h('div', { className: 'content-inner' }, h('div', { className: 'loading-state' }, h('div', { className: 'skeleton row-sk' }), h('div', { className: 'skeleton row-sk' }), h('div', { className: 'skeleton row-sk' }), h('div', { className: 'skeleton row-sk' })));
      contentArea.appendChild(wrap);
      lastRenderedIds = [];
      lastRenderedItems = [];
      return;
    }
    if (state.error) {
      const isFolder = state.view === 'folder';
      const box = h('div', { className: 'content-inner' },
        h('div', { className: 'empty-state' },
          h('div', { className: 'empty-illustration' }, icon(state.error.status === 403 ? 'lock' : 'alert-circle', 50)),
          h('h3', {}, state.error.status === 403 ? 'You do not have access to this item' : state.error.status === 404 ? 'Item not found' : 'Something went wrong'),
          h('p', {}, state.error.message || 'The request could not be completed.'),
          isFolder ? h('button', { className: 'btn btn-primary', type: 'button', onclick: () => navigate('#/drive') }, icon('arrow-left', 17), 'Back to My Drive') : null,
          h('button', { className: 'btn', type: 'button', onclick: () => loadView({ force: true }) }, icon('refresh', 17), 'Try again'),
        ),
      );
      contentArea.appendChild(box);
      lastRenderedIds = [];
      lastRenderedItems = [];
      return;
    }
    const items = visibleItems();
    lastRenderedIds = items.map((it) => it.id);
    lastRenderedItems = items;
    // Banners
    if (state.view === 'shared') {
      contentArea.appendChild(h('div', { className: 'drive-banner' }, icon('info', 18), h('span', { className: 'grow' }, 'Items shared with you by other people. Open a shared folder to see everything inside it.')));
    } else if (state.view === 'recent') {
      contentArea.appendChild(h('div', { className: 'drive-banner' }, icon('info', 18), h('span', { className: 'grow' }, 'Only files you opened, uploaded, edited or downloaded are shown here.')));
    } else if (state.view === 'trash') {
      const hasItems = state.items.length > 0;
      const banner = h('div', { className: 'drive-banner warn' }, icon('trash', 18), h('span', { className: 'grow' }, 'Items in trash stay here until you restore them or delete them forever.'),
        hasItems ? h('button', { className: 'btn btn-sm', type: 'button' }, icon('trash-2', 15), 'Empty trash') : null);
      if (hasItems) banner.querySelector('button').addEventListener('click', emptyTrash);
      contentArea.appendChild(banner);
    }
    if (state.view === 'search' && items.length > 0) {
      contentArea.appendChild(h('div', { className: 'drive-banner' }, icon('search', 18), h('span', { className: 'grow' }, `${state.items.length} ${state.items.length === 1 ? 'result' : 'results'} found${state.searchParams.q ? ` for “${state.searchParams.q}”` : ''}`),
        h('button', { className: 'btn btn-sm', type: 'button' }, icon('filter', 15), 'Edit filters')));
      contentArea.lastChild.querySelector('button').addEventListener('click', openSearchFiltersModal);
    }
    if (items.length === 0) {
      const meta = VIEW_META[state.view] || VIEW_META.my;
      const hasFilter = state.typeFilter !== 'any' || (state.view === 'search' && activeFilterCount() > 0);
      const empty = h('div', { className: 'content-inner' },
        h('div', { className: 'empty-state' },
          h('div', { className: 'empty-illustration' }, icon(hasFilter ? 'search' : meta.emptyIcon, 52)),
          h('h3', {}, hasFilter ? 'No items match these filters' : meta.emptyTitle),
          h('p', {}, hasFilter ? 'Try changing the type filter or loosening your search filters.' : meta.emptyText),
          hasFilter && state.view === 'search' ? h('button', { className: 'btn btn-primary', type: 'button', onclick: openSearchFiltersModal }, icon('filter', 17), 'Edit filters') : null,
          !hasFilter && state.view === 'my' ? h('button', { className: 'btn btn-primary', type: 'button', onclick: () => fileInput.click() }, icon('upload', 17), 'Upload files') : null,
        ),
      );
      contentArea.appendChild(empty);
      return;
    }
    if (state.viewMode === 'grid') renderGrid(items);
    else renderList(items);
  }

  function selectAllState(items) {
    let checked = 0;
    for (const it of items) if (state.selection.has(it.id)) checked += 1;
    return { checked, all: checked > 0 && checked === items.length, some: checked > 0 && checked < items.length };
  }

  function makeHeaderCheckbox(items) {
    const st = selectAllState(items);
    const cb = h('input', { type: 'checkbox', className: 'file-check', 'aria-label': 'Select all items' });
    cb.checked = st.all;
    cb.indeterminate = st.some;
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      if (cb.checked) items.forEach((it) => state.selection.add(it.id));
      else state.selection.clear();
      state.lastSelectedIndex = cb.checked && items.length ? 0 : -1;
      renderToolbar();
      syncSelectionDom();
    });
    headerCheckbox = cb;
    return cb;
  }

  function sortedIndicator(key) {
    if (state.sortKey !== key) return null;
    const s = h('span', { className: 'muted', style: { display: 'inline-flex' } });
    s.appendChild(dirSvg(state.sortDir === 'asc' ? 'asc' : 'desc'));
    return s;
  }

  const VIRTUAL_ROW_HEIGHT = 51;
  const VIRTUAL_LIST_MIN = 150;
  const VIRTUAL_CARD_HEIGHT = 176;
  const VIRTUAL_GRID_GAP = 12;
  const VIRTUAL_GRID_MIN = 120;

  function renderList(items) {
    const showOwner = state.view !== 'trash';
    const table = h('table', { className: 'file-table' });
    const thead = h('thead', {}, h('tr', {},
      h('th', { className: 'col-check' }, makeHeaderCheckbox(items)),
      h('th', { className: 'col-name sortable', dataset: { sort: 'name' } }, h('span', { className: 'th-inner' }, 'Name', sortedIndicator('name'))),
      showOwner ? h('th', { className: 'col-owner sortable', dataset: { sort: 'type' } }, h('span', { className: 'th-inner' }, 'Owner')) : null,
      h('th', { className: 'col-modified sortable', dataset: { sort: 'modified' } }, h('span', { className: 'th-inner' }, 'Last modified', sortedIndicator('modified'))),
      h('th', { className: 'col-size sortable', dataset: { sort: 'size' } }, h('span', { className: 'th-inner' }, 'Size', sortedIndicator('size'))),
      h('th', { className: 'col-actions' }, h('span', { className: 'sr-only' }, 'Actions')),
    ));
    thead.querySelectorAll('th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (state.sortKey === key) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        else { state.sortKey = key; state.sortDir = 'asc'; }
        writePref('bdrive-sort', state.sortKey); writePref('bdrive-dir', state.sortDir);
        renderToolbar(); renderContent();
      });
    });
    const tbody = h('tbody');
    table.appendChild(thead);
    table.appendChild(tbody);
    const wrap = h('div', { className: 'content-inner' }, table);
    contentArea.appendChild(wrap);
    if (items.length > VIRTUAL_LIST_MIN) {
      virtualList = {
        items, showOwner, tbody, wrap, headHeight: 42,
        cols: showOwner ? 6 : 5, lastKey: '',
      };
      paintVirtualList();
      return;
    }
    items.forEach((item, index) => tbody.appendChild(buildRow(item, index, items, showOwner)));
  }

  function paintVirtualList() {
    const v = virtualList;
    if (!v) return;
    const viewport = contentScroll.getBoundingClientRect();
    const wrapRect = v.wrap.getBoundingClientRect();
    const rowHeight = VIRTUAL_ROW_HEIGHT;
    const offset = viewport.top - wrapRect.top - v.headHeight;
    const firstVisible = Math.max(0, Math.floor(offset / rowHeight));
    const visibleRows = Math.ceil(Math.max(200, viewport.height) / rowHeight) + 1;
    const start = Math.max(0, Math.min(v.items.length, firstVisible - 6));
    const end = Math.max(start, Math.min(v.items.length, firstVisible + visibleRows + 8));
    const key = `${start}:${end}:${v.showOwner ? 1 : 0}`;
    if (key === v.lastKey) return;
    v.lastKey = key;
    clear(v.tbody);
    if (start > 0) {
      v.tbody.appendChild(h('tr', { className: 'virtual-spacer', style: { height: `${start * rowHeight}px` }, 'aria-hidden': 'true' }, h('td', { colSpan: String(v.cols) })));
    }
    for (let i = start; i < end; i += 1) v.tbody.appendChild(buildRow(v.items[i], i, v.items, v.showOwner));
    if (end < v.items.length) {
      v.tbody.appendChild(h('tr', { className: 'virtual-spacer', style: { height: `${(v.items.length - end) * rowHeight}px` }, 'aria-hidden': 'true' }, h('td', { colSpan: String(v.cols) })));
    }
  }

  function buildRow(item, index, items, showOwner) {
    const selected = state.selection.has(item.id);
    const tr = h('tr', { className: `file-row ${selected ? 'selected' : ''}`.trim(), dataset: { id: String(item.id) }, tabindex: '0', 'aria-selected': selected ? 'true' : 'false' });
    const cb = h('input', { type: 'checkbox', className: 'file-check', 'aria-label': `Select ${item.name}` });
    cb.checked = selected;
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => { toggleSelection(item.id, { toggle: true, index }); });
    tr.appendChild(h('td', { className: 'col-check' }, cb));
    const nameWrap = h('div', { className: 'name-cell' }, typeIcon(item, 27), h('span', { className: 'file-name', title: item.name }, item.name), item.starred ? h('span', { className: 'star-indicator', title: 'Starred' }, icon('star-filled', 14)) : null, item.shared && state.view !== 'trash' ? h('span', { className: 'shared-indicator', title: 'Shared' }, icon('users', 14)) : null);
    tr.appendChild(h('td', { className: 'col-name' }, nameWrap));
    if (showOwner) {
      tr.appendChild(h('td', { className: 'col-owner' }, h('div', { className: 'owner-cell' }, avatarEl({ name: item.owner_name, email: `${item.owner_id}` }, 'sm'), h('span', {}, item.is_owner ? 'me' : item.owner_name))));
    }
    tr.appendChild(h('td', { className: 'col-modified', title: fmtDateTime(item.updated_at) }, fmtDate(item.updated_at)));
    tr.appendChild(h('td', { className: 'col-size size-cell' }, item.kind === 'folder' ? '—' : fmtBytes(item.size)));
    const starBtn = h('button', { className: `btn-icon sm row-action-btn ${item.starred ? 'starred' : ''}`.trim(), type: 'button', title: item.starred ? 'Remove star' : 'Add star', 'aria-label': item.starred ? 'Remove star' : 'Add star', style: item.starred ? { color: '#e0a100' } : {} }, icon(item.starred ? 'star-filled' : 'star', 17));
    starBtn.disabled = !state.user;
    starBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleStar(item, !item.starred); });
    const moreBtn = h('button', { className: 'btn-icon sm row-action-btn', type: 'button', title: 'More actions', 'aria-label': `More actions for ${item.name}` }, icon('more-vertical', 18));
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = moreBtn.getBoundingClientRect();
      if (!state.selection.has(item.id)) { state.selection = new Set([item.id]); state.lastSelectedIndex = index; renderToolbar(); syncSelectionDom(); }
      openItemMenu(item, r.left, r.bottom + 4, true, index);
    });
    tr.appendChild(h('td', { className: 'col-actions' }, h('div', { className: 'row', style: { 'justify-content': 'center', gap: '2px' } }, starBtn, moreBtn)));
    tr.addEventListener('click', (e) => {
      if (e.target.closest('button, input, a')) return;
      toggleSelection(item.id, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey, index });
    });
    tr.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, input, a')) return;
      openItem(item);
    });
    tr.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!state.selection.has(item.id)) { state.selection = new Set([item.id]); state.lastSelectedIndex = index; renderToolbar(); syncSelectionDom(); } openItemMenu(item, e.clientX, e.clientY, false, index); });
    tr.addEventListener('keydown', (e) => {
      if (e.target !== tr) return;
      if (e.key === 'Enter') { e.preventDefault(); openItem(item); }
      else if (e.key === ' ') { e.preventDefault(); toggleSelection(item.id, { toggle: true, index }); }
      else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); const r = tr.getBoundingClientRect(); openItemMenu(item, r.left + 80, r.top + 20, false, index); }
    });
    return tr;
  }

  function buildCard(item, index, items) {
    const selected = state.selection.has(item.id);
    const card = h('div', { className: `file-card ${selected ? 'selected' : ''}`.trim(), dataset: { id: String(item.id) }, tabindex: '0', role: 'button', 'aria-label': `${item.kind === 'folder' ? 'Folder' : 'File'} ${item.name}` });
    const thumb = h('div', { className: 'card-thumb' });
    const isImage = item.kind === 'file' && item.preview_kind === 'image' && Number(item.size) <= 4 * 1024 * 1024 && Number(item.size) > 0;
    if (isImage && item.role) {
      const img = h('img', { src: contentUrl(item.id), alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
      img.addEventListener('error', () => { img.remove(); thumb.appendChild(h('span', { className: 'thumb-icon' }, typeIcon(item, 58))); });
      thumb.appendChild(img);
    } else {
      thumb.appendChild(h('span', { className: 'thumb-icon' }, typeIcon(item, 58)));
    }
    const cb = h('input', { type: 'checkbox', className: 'file-check card-check', 'aria-label': `Select ${item.name}` });
    cb.checked = selected;
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => toggleSelection(item.id, { toggle: true, index }));
    const starBtn = h('button', { className: `card-star-btn ${item.starred ? 'starred' : ''}`.trim(), type: 'button', title: item.starred ? 'Remove star' : 'Add star', 'aria-label': item.starred ? 'Remove star' : 'Add star' }, icon(item.starred ? 'star-filled' : 'star', 16));
    starBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleStar(item, !item.starred); });
    thumb.appendChild(cb); thumb.appendChild(starBtn);
    const meta = item.kind === 'folder' ? `Folder${item.shared ? ' · Shared' : ''}` : `${fmtBytes(item.size)} · ${fmtDate(item.updated_at)}`;
    const moreBtn = h('button', { className: 'card-more', type: 'button', title: 'More actions', 'aria-label': `More actions for ${item.name}` }, icon('more-vertical', 17));
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = moreBtn.getBoundingClientRect();
      if (!state.selection.has(item.id)) { state.selection = new Set([item.id]); state.lastSelectedIndex = index; renderToolbar(); syncSelectionDom(); }
      openItemMenu(item, r.left, r.bottom + 4, true, index);
    });
    const body = h('div', { className: 'card-body' }, h('span', { className: 'card-icon' }, typeIcon(item, 19)), h('div', { className: 'card-text' }, h('div', { className: 'card-name', title: item.name }, item.name), h('div', { className: 'card-meta' }, meta)), moreBtn);
    card.appendChild(thumb); card.appendChild(body);
    card.addEventListener('click', (e) => { if (e.target.closest('button, input')) return; toggleSelection(item.id, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey, index }); });
    card.addEventListener('dblclick', (e) => { if (e.target.closest('button, input')) return; openItem(item); });
    card.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!state.selection.has(item.id)) { state.selection = new Set([item.id]); state.lastSelectedIndex = index; renderToolbar(); syncSelectionDom(); } openItemMenu(item, e.clientX, e.clientY, false, index); });
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); openItem(item); } else if (e.key === ' ') { e.preventDefault(); toggleSelection(item.id, { toggle: true, index }); } });
    return card;
  }

  function renderGrid(items) {
    if (items.length > VIRTUAL_GRID_MIN) {
      const grid = h('div', { className: 'file-grid virtual' });
      contentArea.appendChild(h('div', { className: 'content-inner flush' }, grid));
      virtualGrid = { items, grid, cols: 0, cardWidth: 0, startRow: -1, endRow: -1, lastKey: '' };
      paintVirtualGrid();
      return;
    }
    const grid = h('div', { className: 'file-grid' });
    items.forEach((item, index) => grid.appendChild(buildCard(item, index, items)));
    contentArea.appendChild(h('div', { className: 'content-inner flush' }, grid));
  }

  function paintVirtualGrid() {
    const v = virtualGrid;
    if (!v) return;
    const gap = VIRTUAL_GRID_GAP;
    const gridWidth = Math.max(200, v.grid.clientWidth || contentScroll.clientWidth || 800);
    const innerWidth = Math.max(120, gridWidth - 8);
    const cols = Math.max(1, Math.floor((innerWidth + gap) / (190 + gap)));
    const cardWidth = (innerWidth - (cols - 1) * gap) / cols;
    const stride = VIRTUAL_CARD_HEIGHT + gap;
    const rows = Math.ceil(v.items.length / cols);
    const totalHeight = Math.max(190, rows * stride - gap + 8);
    if (Number(v.grid.style.height.replace('px', '')) !== totalHeight) v.grid.style.height = `${totalHeight}px`;
    const viewport = contentScroll.getBoundingClientRect();
    const gridRect = v.grid.getBoundingClientRect();
    const offset = Math.max(0, viewport.top - gridRect.top);
    const firstRow = Math.max(0, Math.floor(offset / stride));
    const visibleRows = Math.ceil(Math.max(200, viewport.height) / stride) + 1;
    const startRow = Math.max(0, Math.min(rows, firstRow - 2));
    const endRow = Math.max(startRow, Math.min(rows, firstRow + visibleRows + 2));
    const key = `${cols}:${startRow}:${endRow}:${Math.round(cardWidth)}`;
    if (key === v.lastKey) return;
    v.lastKey = key;
    v.cols = cols; v.cardWidth = cardWidth; v.startRow = startRow; v.endRow = endRow;
    clear(v.grid);
    for (let r = startRow; r < endRow; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const index = r * cols + c;
        if (index >= v.items.length) break;
        const card = buildCard(v.items[index], index, v.items);
        card.style.width = `${cardWidth}px`;
        card.style.left = `${4 + c * (cardWidth + gap)}px`;
        card.style.top = `${4 + r * stride}px`;
        v.grid.appendChild(card);
      }
    }
  }

  function syncSelectionDom() {
    contentArea.querySelectorAll('.file-row[data-id], .file-card[data-id]').forEach((el) => {
      const id = Number(el.dataset.id);
      const selected = state.selection.has(id);
      el.classList.toggle('selected', selected);
      if (el.classList.contains('file-row')) el.setAttribute('aria-selected', selected ? 'true' : 'false');
      const cb = el.querySelector('.file-check');
      if (cb) cb.checked = selected;
    });
    if (headerCheckbox) {
      const st = selectAllState(lastRenderedItems);
      headerCheckbox.checked = st.all;
      headerCheckbox.indeterminate = st.some;
    }
  }

  // ---------------------------------------------------------------------------
  // Selection & item actions

  function toggleSelection(id, { toggle = false, range = false, index = -1 } = {}) {
    if (range && state.lastSelectedIndex >= 0 && index >= 0) {
      const [a, b] = state.lastSelectedIndex < index ? [state.lastSelectedIndex, index] : [index, state.lastSelectedIndex];
      for (let i = a; i <= b; i += 1) {
        const it = lastRenderedItems[i];
        if (!it) continue;
        if (toggle && state.selection.has(it.id) && i !== index) continue;
        state.selection.add(it.id);
      }
      state.lastSelectedIndex = index;
    } else if (toggle) {
      if (state.selection.has(id)) state.selection.delete(id); else state.selection.add(id);
      state.lastSelectedIndex = index;
    } else {
      state.selection = new Set([id]);
      state.lastSelectedIndex = index;
    }
    renderToolbar();
    syncSelectionDom();
  }

  function clearSelection() {
    state.selection = new Set();
    state.lastSelectedIndex = -1;
    renderToolbar();
    syncSelectionDom();
  }

  function openItem(item) {
    if (item.kind === 'folder') {
      if (state.view === 'trash') { openDetails(item.id); return; }
      navigate(`#/folder/${item.id}`);
      return;
    }
    openFile(item);
  }

  function openFile(item) {
    loadPreviewModule().then(({ openPreview }) => {
      openPreview(item, {
        onToggleStar: async (f) => {
          const updated = await api.starFile(f.id, !f.starred);
          patchLocalItem(updated);
          if (state.view === 'starred' && !updated.starred) refreshCurrent();
          else { renderToolbar(); renderContent(); }
          if (state.detailsId === updated.id) loadDetailsData();
          return updated;
        },
        onInfo: (f) => openDetails(f.id),
        onChanged: () => { refreshCurrent(); },
      });
    }).catch(showError);
  }

  function patchLocalItem(updated) {
    const idx = state.items.findIndex((x) => x.id === updated.id);
    if (idx >= 0) state.items[idx] = { ...state.items[idx], ...updated };
    if (state.detailsId === updated.id && state.detailsData) state.detailsData.detail.item = { ...state.detailsData.detail.item, ...updated };
    clearViewCache();
  }

  async function toggleStar(item, value) {
    try {
      const updated = await api.starFile(item.id, value);
      patchLocalItem(updated);
      if (state.view === 'starred' && !value) { refreshCurrent(); return; }
      renderToolbar(); renderContent();
      if (state.detailsId === item.id) renderDetails();
    } catch (err) { showError(err); }
  }

  async function starSelected(value) {
    const items = selectedItems();
    if (!items.length) return;
    try {
      for (const item of items) {
        const updated = await api.starFile(item.id, value);
        patchLocalItem(updated);
      }
      toast(value ? 'Added to starred' : 'Removed from starred', 'success', 2000);
      if (state.view === 'starred' && !value) refreshCurrent(); else { renderToolbar(); renderContent(); }
    } catch (err) { showError(err); }
  }

  async function renameSelected() {
    const items = selectedItems();
    if (items.length !== 1) return;
    const item = items[0];
    const name = await openPrompt({
      title: item.kind === 'folder' ? 'Rename folder' : 'Rename file', label: 'Name', value: item.name, confirmLabel: 'Rename',
      validate: (v) => validateName(v),
    });
    if (name === null || name === item.name) return;
    try {
      await api.renameFile(item.id, name);
      toast(`Renamed to “${name}”`, 'success', 2200);
      await refreshCurrent();
      if (state.detailsId === item.id) loadDetailsData();
    } catch (err) { showError(err); }
  }

  function validateName(v) {
    if (!v) return 'Name cannot be empty';
    if (new TextEncoder().encode(v).length > 200) return 'Name cannot exceed 200 bytes';
    if (v === '.' || v === '..') return 'This name is reserved';
    if (/[\\/:*?"<>|]/.test(v)) return 'Name cannot contain \\ / : * ? " < > |';
    return '';
  }

  async function trashSelected() {
    const items = selectedItems();
    if (!items.length) return;
    const allowed = items.filter((it) => canManageItem(it));
    if (!allowed.length) { toast('You need administrator permission on an item to move it to trash', 'error'); return; }
    const skipped = items.length - allowed.length;
    const ok = await openConfirm({
      title: allowed.length === 1 ? `Move “${allowed[0].name}” to trash?` : `Move ${allowed.length} items to trash?`,
      message: `${skipped ? `${skipped} item(s) without permission will be skipped. ` : ''}You can restore items from Trash later.`,
      confirmLabel: 'Move to trash', danger: true, iconName: 'trash',
    });
    if (!ok) return;
    try {
      for (const it of allowed) await api.trashFile(it.id);
      toast(allowed.length === 1 ? 'Moved to trash' : `${allowed.length} items moved to trash`, 'success');
      state.selection = new Set();
      await refreshCurrent();
    } catch (err) { showError(err); }
  }

  async function restoreSelected() {
    const items = selectedItems();
    if (!items.length) return;
    try {
      for (const it of items) await api.restoreFile(it.id);
      toast(items.length === 1 ? 'Restored from trash' : `${items.length} items restored`, 'success');
      state.selection = new Set();
      await refreshCurrent();
    } catch (err) { showError(err); }
  }

  async function deleteSelectedPermanent() {
    const items = selectedItems();
    if (!items.length) return;
    const ok = await openConfirm({
      title: items.length === 1 ? `Delete “${items[0].name}” forever?` : `Delete ${items.length} items forever?`,
      message: 'This permanently removes the items, their versions and stored content. This cannot be undone.',
      confirmLabel: 'Delete forever', danger: true, iconName: 'trash-2',
    });
    if (!ok) return;
    try {
      for (const it of items) await api.deleteFile(it.id);
      toast(items.length === 1 ? 'Deleted forever' : `${items.length} items deleted forever`, 'success');
      state.selection = new Set();
      await refreshCurrent();
    } catch (err) { showError(err); }
  }

  async function emptyTrash() {
    const ok = await openConfirm({
      title: 'Empty trash?', message: 'All items in your trash will be permanently deleted, including every version. This cannot be undone.',
      confirmLabel: 'Empty trash', danger: true, iconName: 'trash-2',
    });
    if (!ok) return;
    try {
      await api.emptyTrash();
      toast('Trash emptied', 'success');
      await refreshCurrent();
    } catch (err) { showError(err); }
  }

  async function copySelected() {
    const items = selectedItems();
    if (!items.length) return;
    try {
      for (const item of items) await api.copyFile(item.id, item.parent_id ?? null);
      toast(items.length === 1 ? `Created a copy of “${items[0].name}”` : `Created ${items.length} copies`, 'success');
      await refreshCurrent();
    } catch (err) { showError(err); }
  }

  async function downloadItem(item) {
    if (item.kind === 'folder') {
      toast(`Preparing ZIP for “${item.name}”…`, 'info', 2200);
      const archive = await createFolderArchive(item.id);
      await downloadArchive(archive);
      toast(`Downloaded ${archive.filename}`, 'success', 2400);
    } else {
      await downloadAndSave(item);
    }
  }

  async function downloadSelected() {
    const items = selectedItems();
    if (!items.length) return;
    try {
      for (const item of items) await downloadItem(item);
    } catch (err) { showError(err); }
  }

  async function openMoveModal(items) {
    const targets = items.filter((it) => canEditItem(it));
    if (!targets.length) { toast('You do not have permission to move the selected items', 'error'); return; }
    let folders;
    try { folders = (await api.editableFolders()).items || []; } catch (err) { showError(err); return; }
    const byId = new Map(folders.map((f) => [f.id, f]));
    const childrenOf = (pid) => folders.filter((f) => (f.parent_id ?? null) === pid);
    const blocked = new Set();
    for (const t of targets) {
      if (t.kind !== 'folder') continue;
      blocked.add(t.id);
      let changed = true;
      while (changed) {
        changed = false;
        for (const f of folders) {
          if (!blocked.has(f.id) && f.parent_id !== null && blocked.has(f.parent_id)) { blocked.add(f.id); changed = true; }
        }
      }
    }
    let browse = null; // folder id we're browsing (null = My Drive root)
    const crumbsEl = h('div', { className: 'move-crumbs' });
    const treeEl = h('div', { className: 'move-tree' });
    const chosenLabel = h('span', { className: 'small muted' });
    let chosen = null; // destination folder id
    const renderTree = () => {
      clear(treeEl); clear(crumbsEl);
      const chain = [];
      let cur = browse;
      while (cur !== null && byId.has(cur)) { const f = byId.get(cur); chain.unshift(f); cur = f.parent_id ?? null; }
      const addCrumb = (label, target) => {
        const b = h('button', { className: 'crumb', type: 'button' }, label);
        b.addEventListener('click', () => { browse = target; renderTree(); });
        crumbsEl.appendChild(b);
      };
      addCrumb('My Drive', null);
      chain.forEach((f) => { crumbsEl.appendChild(h('span', { className: 'crumb-sep' }, icon('chevron-right', 13))); addCrumb(f.name, f.id); });
      const rootRow = h('button', { className: `move-item ${chosen === null ? 'selected' : ''}`.trim(), type: 'button' }, icon('drive', 18), h('span', {}, 'My Drive'), h('span', { className: 'm-owner' }, 'root'));
      rootRow.addEventListener('click', () => { if (browse === null) chosen = null; else { browse = null; } renderTree(); });
      if (browse === null) treeEl.appendChild(rootRow);
      const kids = childrenOf(browse);
      if (kids.length === 0) treeEl.appendChild(h('div', { className: 'details-empty' }, 'No subfolders here. You can move items into this location.'));
      for (const f of kids) {
        const isBlocked = blocked.has(f.id);
        const row = h('button', { className: `move-item ${chosen === f.id ? 'selected' : ''} ${isBlocked ? 'disabled' : ''}`.trim(), type: 'button', disabled: isBlocked, title: isBlocked ? 'Cannot move a folder into itself' : f.name },
          icon('folder-filled', 18), h('span', { className: 'truncate' }, f.name), f.is_owner ? null : h('span', { className: 'm-owner' }, 'shared'),
          childrenOf(f.id).length > 0 ? h('span', { className: 'icon chev', style: { display: 'inline-flex', 'margin-left': isBlocked ? 'auto' : '8px' } }, icon('chevron-right', 16)) : null);
        row.addEventListener('click', () => {
          if (isBlocked) return;
          if (chosen === f.id) { browse = f.id; chosen = f.id; renderTree(); }
          else { chosen = f.id; renderTree(); }
        });
        row.addEventListener('dblclick', () => { if (!isBlocked) { browse = f.id; renderTree(); } });
        // A small enter button makes drilling into a folder discoverable on touch devices.
        if (childrenOf(f.id).length > 0 && !isBlocked) {
          const enter = h('span', { className: 'btn-icon sm', role: 'button', title: `Open ${f.name}`, 'aria-label': `Open ${f.name}`, style: { 'margin-left': '4px' } }, icon('chevron-right', 16));
          enter.addEventListener('click', (e) => { e.stopPropagation(); chosen = f.id; browse = f.id; renderTree(); });
          row.appendChild(enter);
        }
        treeEl.appendChild(row);
      }
      chosenLabel.textContent = chosen === null ? 'Destination: My Drive' : `Destination: /${pathOf(chosen)}`;
      const wasSel = chosen === null;
      rootRow.classList.toggle('selected', wasSel && browse === null);
    };
    const pathOf = (id) => {
      const names = [];
      let cur = id;
      while (cur !== null && byId.has(cur)) { const f = byId.get(cur); names.unshift(f.name); cur = f.parent_id ?? null; }
      return names.join(' / ');
    };
    renderTree();
    const body = h('div', {},
      h('p', { className: 'modal-text mb-12' }, targets.length === 1 ? `Choose a destination folder for “${targets[0].name}”.` : `Choose a destination folder for ${targets.length} selected items.`),
      crumbsEl, treeEl,
      h('div', { className: 'row mt-12' }, chosenLabel),
    );
    const cancel = h('button', { className: 'btn', type: 'button' }, 'Cancel');
    const moveBtn = h('button', { className: 'btn btn-primary', type: 'button' }, icon('move', 17), h('span', {}, 'Move here'));
    const modal = openModal({ title: 'Move items', content: body, footer: [cancel, moveBtn], size: 'modal-md' });
    cancel.addEventListener('click', () => modal.close());
    moveBtn.addEventListener('click', async () => {
      moveBtn.disabled = true;
      try {
        for (const t of targets) await api.moveFile(t.id, chosen);
        modal.close();
        toast(targets.length === 1 ? `Moved “${targets[0].name}”` : `${targets.length} items moved`, 'success');
        state.selection = new Set();
        await refreshCurrent();
      } catch (err) { moveBtn.disabled = false; showError(err); }
    });
  }

  // Context menus
  function openItemMenu(item, x, y, fromRow, index) {
    const items = state.selection.has(item.id) ? selectedItems() : [item];
    const multi = items.length > 1;
    const menu = [];
    if (!multi) {
      menu.push({ label: item.kind === 'folder' ? 'Open folder' : 'Preview', icon: item.kind === 'folder' ? 'folder-open' : 'eye', onClick: () => openItem(item) });
      menu.push({ label: 'Download', icon: 'download', onClick: () => downloadSelected() });
    } else {
      menu.push({ label: `Download ${items.length} items`, icon: 'download', onClick: () => downloadSelected() });
    }
    if (state.view === 'trash') {
      menu.push({ sep: true });
      menu.push({ label: 'Restore', icon: 'rotate-ccw', onClick: () => restoreSelected() });
      menu.push({ label: 'Delete forever', icon: 'trash-2', danger: true, onClick: () => deleteSelectedPermanent() });
    } else {
      if (!multi) {
        menu.push({ label: 'Share', icon: 'share', onClick: () => openShareModal(item) });
      }
      const editable = items.filter(canEditItem);
      if (editable.length) {
        menu.push({ sep: true });
        if (!multi) {
          menu.push({ label: 'Rename', icon: 'edit', onClick: () => renameSelected() });
          menu.push({ label: 'Open details', icon: 'info', onClick: () => openDetails(item.id) });
        }
        menu.push({ label: 'Move to…', icon: 'move', onClick: () => openMoveModal(items) });
        menu.push({ label: multi ? `Make ${items.length} copies` : 'Make a copy', icon: 'copy', onClick: () => copySelected() });
        const allStarred = items.every((it) => it.starred);
        menu.push({ label: allStarred ? 'Remove star' : 'Add star', icon: allStarred ? 'star-filled' : 'star', onClick: () => starSelected(!allStarred) });
      }
      const trashable = items.filter(canManageItem);
      if (trashable.length) {
        menu.push({ sep: true });
        menu.push({ label: 'Move to trash', icon: 'trash', danger: true, onClick: () => trashSelected() });
      }
    }
    openContextMenu(menu, x, y);
  }

  function openBackgroundMenu(x, y) {
    if (state.view === 'admin' || state.loading) return;
    const items = [
      { label: 'New folder', icon: 'folder', onClick: () => createNewFolder() },
      { label: 'Upload files', icon: 'upload', onClick: () => fileInput.click() },
      { label: 'Upload folder', icon: 'upload-cloud', onClick: () => folderInput.click() },
    ];
    if (state.clipboard && ['my', 'folder'].includes(state.view)) {
      items.push({ sep: true }, { label: `Paste ${state.clipboard.items.length} item(s)`, icon: 'copy', onClick: () => pasteClipboard() });
    }
    openContextMenu(items, x, y);
  }

  function openNewMenu(anchor) {
    const items = [
      { label: 'New folder', icon: 'folder', onClick: () => createNewFolder() },
      { label: 'Upload files', icon: 'upload', onClick: () => fileInput.click() },
      { label: 'Upload folder', icon: 'upload-cloud', onClick: () => folderInput.click() },
    ];
    if (state.clipboard) items.push({ sep: true }, { label: `Paste ${state.clipboard.items.length} item(s)`, icon: 'copy', onClick: () => pasteClipboard() });
    openAnchoredMenu(anchor, items);
  }

  async function createNewFolder() {
    const name = await openPrompt({ title: 'New folder', label: 'Folder name', placeholder: 'Untitled folder', confirmLabel: 'Create', validate: validateName });
    if (name === null) return;
    try {
      await api.createFolder({ name, parent_id: currentTargetParent() });
      toast(`Created folder “${name}”`, 'success');
      await refreshCurrent();
    } catch (err) { showError(err); }
  }

  async function pasteClipboard() {
    if (!state.clipboard || !['my', 'folder'].includes(state.view)) return;
    const dest = currentTargetParent();
    const { mode, items } = state.clipboard;
    try {
      for (const it of items) {
        if (mode === 'cut') await api.moveFile(it.id, dest);
        else await api.copyFile(it.id, dest);
      }
      toast(mode === 'cut' ? `Moved ${items.length} item(s) here` : `Pasted ${items.length} item(s)`, 'success');
      if (mode === 'cut') state.clipboard = null;
      await refreshCurrent();
    } catch (err) { showError(err); }
  }

  // ---------------------------------------------------------------------------
  // Share modal

  async function openShareModal(file) {
    let info;
    try { info = await api.getShares(file.id); } catch (err) { showError(err); return; }
    let dir = [];
    if (info.can_manage) {
      if (directoryCache) dir = directoryCache;
      else {
        try { dir = (await api.directory()).items || []; directoryCache = dir; } catch { dir = []; }
      }
    }
    const body = h('div');
    const modal = openModal({ title: `Share “${file.name}”`, content: body, size: 'modal-lg' });
    const render = () => {
      clear(body);
      body.appendChild(buildShareContent(info, dir, () => modal.close(), render, async () => {
        try { info = await api.getShares(file.id); render(); } catch (err) { showError(err); }
      }));
      if (state.detailsId === file.id) loadDetailsData();
    };
    render();
  }

  function buildShareContent(info, directory, close, rerender, reload) {
    const wrap = h('div');
    const ownerRow = h('div', { className: 'share-user-row' },
      avatarEl({ name: info.owner_name, email: info.owner_email }, 'sm'),
      h('div', { className: 'su-main' }, h('div', { className: 'su-name' }, `${info.owner_name} (you)`), h('div', { className: 'su-email' }, info.owner_email)),
      h('span', { className: 'badge primary' }, 'Owner'),
    );
    if (!info.can_manage) {
      wrap.appendChild(h('div', { className: 'share-section' },
        h('div', { className: 'share-section-title' }, icon('users', 18), 'People with access'),
        h('div', { className: 'share-user-list' }, ownerRow),
        h('p', { className: 'share-note' }, `You have ${info.role} access. Only the owner or an administrator can change who has access.`),
      ));
      return wrap;
    }
    // Add people
    const emailInput = h('input', { className: 'input', type: 'email', placeholder: 'Add people by email', autocomplete: 'off', 'aria-label': 'Email address' });
    const suggestions = h('div', { className: 'suggestions hidden' });
    const roleSel = h('select', { className: 'select', 'aria-label': 'Permission for new people', style: { width: '128px', flex: 'none' } },
      h('option', { value: 'viewer' }, 'Viewer'), h('option', { value: 'editor' }, 'Editor'), h('option', { value: 'admin' }, 'Admin'));
    const addBtn = h('button', { className: 'btn btn-primary', type: 'button' }, 'Share');
    const showSuggestions = () => {
      const q = emailInput.value.trim().toLowerCase();
      const matches = directory.filter((u) => u.id !== info.owner_id && (u.email.toLowerCase().includes(q) || u.name.toLowerCase().includes(q))).slice(0, 6);
      clear(suggestions);
      if (matches.length === 0 || document.activeElement !== emailInput) { suggestions.classList.add('hidden'); return; }
      for (const u of matches) {
        const b = h('button', { className: 'suggestion', type: 'button' }, avatarEl(u, 'sm'), h('div', { className: 'col' }, h('span', { className: 's-name' }, u.name), h('span', { className: 's-email' }, u.email)));
        b.addEventListener('mousedown', (e) => { e.preventDefault(); emailInput.value = u.email; suggestions.classList.add('hidden'); });
        suggestions.appendChild(b);
      }
      suggestions.classList.remove('hidden');
    };
    emailInput.addEventListener('input', showSuggestions);
    emailInput.addEventListener('focus', showSuggestions);
    emailInput.addEventListener('blur', () => setTimeout(() => suggestions.classList.add('hidden'), 120));
    const submitAdd = async () => {
      const email = emailInput.value.trim();
      if (!email) { emailInput.focus(); return; }
      addBtn.disabled = true;
      try {
        info = await api.addShare(info.file_id, email, roleSel.value);
        emailInput.value = '';
        suggestions.classList.add('hidden');
        toast(`Shared with ${email}`, 'success', 2200);
        reload();
      } catch (err) { showError(err); addBtn.disabled = false; }
    };
    addBtn.addEventListener('click', submitAdd);
    emailInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitAdd(); } });
    const addRow = h('div', { className: 'share-add-row' },
      h('div', { className: 'input-wrap' }, emailInput, suggestions),
      roleSel, addBtn,
    );
    const userList = h('div', { className: 'share-user-list' }, ownerRow);
    for (const s of info.shares) {
      const sel = h('select', { className: 'select select-sm', 'aria-label': `Permission for ${s.name}` });
      for (const [val, label] of [['viewer', 'Viewer'], ['editor', 'Editor'], ['admin', 'Admin']]) { const o = h('option', { value: val }, label); if (s.role === val) o.selected = true; sel.appendChild(o); }
      sel.addEventListener('change', async () => { try { info = await api.updateShare(s.id, sel.value); toast(`Updated access for ${s.name}`, 'success', 2000); reload(); } catch (err) { showError(err); sel.value = s.role; } });
      const rm = h('button', { className: 'btn-icon sm', type: 'button', title: `Remove ${s.name}`, 'aria-label': `Remove ${s.name}` }, icon('close', 17));
      rm.addEventListener('click', async () => { try { info = await api.removeShare(s.id); toast(`Removed access for ${s.name}`, 'success', 2000); reload(); } catch (err) { showError(err); } });
      userList.appendChild(h('div', { className: 'share-user-row' }, avatarEl(s, 'sm'), h('div', { className: 'su-main' }, h('div', { className: 'su-name' }, s.name), h('div', { className: 'su-email' }, s.email)), sel, rm));
    }
    wrap.appendChild(h('div', { className: 'share-section' },
      h('div', { className: 'share-section-title' }, icon('users', 18), 'People with access'),
      addRow,
      userList,
      h('p', { className: 'share-note' }, 'People need a BDrive account. Viewers can preview and download, editors can change content, and admins can also manage sharing and trash.'),
    ));

    // Link sharing
    const linkSection = h('div', { className: 'share-section' });
    linkSection.appendChild(h('div', { className: 'share-section-title' }, icon('link', 18), 'General access'));
    const applyLink = async (patch) => {
      const cur = info.link || { access: 'restricted', role: 'viewer', expires_at: null };
      const days = patch.expires_in_days !== undefined ? patch.expires_in_days : (cur.expires_at ? Math.max(1, Math.ceil((cur.expires_at - Date.now()) / 86400000)) : null);
      try {
        info = await api.saveLink(info.file_id, {
          access: patch.access ?? cur.access,
          role: patch.role ?? cur.role,
          expires_in_days: days,
        });
        reload();
      } catch (err) { showError(err); }
    };
    if (!info.link) {
      const createBtn = h('button', { className: 'btn btn-soft', type: 'button' }, icon('link', 17), 'Create link');
      createBtn.addEventListener('click', () => applyLink({ access: 'restricted', role: 'viewer', expires_in_days: null }));
      linkSection.appendChild(h('p', { className: 'share-note', style: { 'margin-top': '0', 'margin-bottom': '10px' } }, 'Create a link that opens this item on a branded BDrive page. Links are restricted to signed-in users by default.'));
      linkSection.appendChild(createBtn);
    } else {
      const link = info.link;
      const url = sharePageUrl(link.token);
      const urlText = h('span', { className: 'link-text', title: url }, url);
      const copyBtn = h('button', { className: 'btn btn-soft btn-sm', type: 'button' }, icon('copy', 15), 'Copy link');
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(url);
        toast(ok ? 'Link copied to clipboard' : 'Could not copy link', ok ? 'success' : 'error', 2200);
      });
      linkSection.appendChild(h('div', { className: 'share-link-box' }, icon('link', 17), urlText, copyBtn));
      const accessGrid = h('div', { className: 'access-grid' });
      const mkAccess = (value, iconName, title, desc) => {
        const b = h('button', { className: `access-option ${link.access === value ? 'active' : ''}`.trim(), type: 'button' }, icon(iconName, 19), h('div', {}, h('div', { className: 'ao-title' }, title), h('div', { className: 'ao-desc' }, desc)));
        b.addEventListener('click', () => applyLink({ access: value }));
        return b;
      };
      accessGrid.appendChild(mkAccess('restricted', 'lock', 'Restricted', 'Only people signed in to this BDrive can open the link.'));
      accessGrid.appendChild(mkAccess('public', 'globe', 'Anyone with the link', 'No sign-in required. Anyone who has the URL can view or edit.'));
      linkSection.appendChild(accessGrid);
      const permSel = h('select', { className: 'select select-sm', 'aria-label': 'Link permission' });
      for (const [val, label] of [['viewer', 'Viewer — can view and download'], ['editor', 'Editor — can edit content']]) { const o = h('option', { value: val }, label); if (link.role === val) o.selected = true; permSel.appendChild(o); }
      permSel.addEventListener('change', () => applyLink({ role: permSel.value }));
      const expSel = h('select', { className: 'select select-sm', 'aria-label': 'Link expiry' });
      const expOptions = [[0, 'Never expires'], [1, 'Expires in 1 day'], [7, 'Expires in 7 days'], [30, 'Expires in 30 days']];
      expSel.appendChild(h('option', { value: 'keep' }, link.expires_at ? `Expires ${fmtDate(link.expires_at, { relative: false })}` : 'Never expires'));
      for (const [days, label] of expOptions.slice(1)) expSel.appendChild(h('option', { value: String(days) }, label));
      expSel.addEventListener('change', () => { if (expSel.value !== 'keep') applyLink({ expires_in_days: Number(expSel.value) }); });
      const revokeBtn = h('button', { className: 'btn btn-sm btn-ghost danger', type: 'button', style: { color: 'var(--danger)' } }, icon('trash', 15), 'Remove link');
      revokeBtn.addEventListener('click', async () => {
        const ok = await openConfirm({ title: 'Remove share link?', message: 'Anyone using the current link will lose access immediately.', confirmLabel: 'Remove link', danger: true });
        if (!ok) return;
        try { info = await api.revokeLink(info.file_id); toast('Link removed', 'success'); reload(); } catch (err) { showError(err); }
      });
      linkSection.appendChild(h('div', { className: 'share-perm-row' }, permSel, expSel, revokeBtn));
      linkSection.appendChild(h('p', { className: 'share-note' }, link.access === 'public' ? 'Anyone with this link can open it. Share it only with people you trust.' : 'Recipients must sign in to BDrive before the link opens.'));
    }
    wrap.appendChild(linkSection);
    return wrap;
  }

  // ---------------------------------------------------------------------------
  // Details panel

  function openDetails(id, tab = 'details') {
    state.detailsId = id;
    state.detailsTab = tab;
    state.detailsData = null;
    renderDetails();
    renderToolbar();
    loadDetailsData();
  }

  function closeDetails() {
    state.detailsId = null;
    state.detailsTab = 'details';
    state.detailsData = null;
    if (detailsObjectUrl) { URL.revokeObjectURL(detailsObjectUrl); detailsObjectUrl = null; }
    detailedImageFor = null;
    renderDetails();
  }

  async function loadDetailsData() {
    const id = state.detailsId;
    if (!id) { renderDetails(); return; }
    state.detailsLoading = true;
    renderDetails();
    try {
      const [detail, shares, versions, activity] = await Promise.all([
        api.getFile(id),
        api.getShares(id).catch(() => null),
        api.versions(id).catch(() => null),
        api.fileActivity(id).catch(() => null),
      ]);
      if (state.detailsId !== id) return;
      state.detailsData = { detail, shares, versions: versions?.items || [], activity: activity?.items || [] };
      state.detailsLoading = false;
      renderDetails();
    } catch (err) {
      if (state.detailsId !== id) return;
      state.detailsLoading = false;
      state.detailsData = { error: err };
      renderDetails();
    }
  }

  function renderDetails() {
    clear(detailsHost);
    if (!state.detailsId) {
      if (detailsObjectUrl) { URL.revokeObjectURL(detailsObjectUrl); detailsObjectUrl = null; }
      return;
    }
    const panel = h('aside', { className: 'details-panel', 'aria-label': 'Item details' });
    const closeBtn = h('button', { className: 'btn-icon', type: 'button', title: 'Close details', 'aria-label': 'Close details' }, icon('close', 20));
    closeBtn.addEventListener('click', () => { closeDetails(); renderToolbar(); renderContent(); });
    panel.appendChild(h('div', { className: 'details-handle' }));
    panel.appendChild(h('div', { className: 'details-head' }, h('h2', {}, 'Details'), closeBtn));
    const data = state.detailsData;
    if (!data || state.detailsLoading) {
      panel.appendChild(h('div', { className: 'loading-state' }, h('div', { className: 'skeleton row-sk' }), h('div', { className: 'skeleton row-sk' }), h('div', { className: 'skeleton row-sk' })));
      detailsHost.appendChild(panel);
      return;
    }
    if (data.error) {
      panel.appendChild(h('div', { className: 'details-empty' }, data.error.message || 'Could not load details.'));
      detailsHost.appendChild(panel);
      return;
    }
    const item = data.detail.item;
    const preview = h('div', { className: 'details-preview' });
    if (item.kind === 'file' && item.preview_kind === 'image' && Number(item.size) <= 8 * 1024 * 1024 && Number(item.size) > 0) {
      if (detailedImageFor === item.id && detailsObjectUrl) {
        preview.appendChild(h('img', { src: detailsObjectUrl, alt: item.name }));
      } else {
        preview.appendChild(h('span', { className: 'big-icon' }, typeIcon(item, 40)));
        if (detailedImageFor !== item.id) {
          detailedImageFor = item.id;
          downloadToBlob(item).then((blob) => {
            if (state.detailsId !== item.id) return;
            if (detailsObjectUrl) URL.revokeObjectURL(detailsObjectUrl);
            detailsObjectUrl = URL.createObjectURL(blob);
            fetchDetailsImage(item.id);
          }).catch(() => { /* keep icon */ });
        }
      }
    } else {
      preview.appendChild(h('span', { className: 'big-icon' }, typeIcon(item, 40)));
    }
    panel.appendChild(preview);
    // precompute image node insertion helper by replacing preview content when blob arrives
    function fetchDetailsImage(id) {
      if (state.detailsId !== id || !detailsObjectUrl) return;
      const p = detailsHost.querySelector('.details-preview');
      if (p) { clear(p); p.appendChild(h('img', { src: detailsObjectUrl, alt: item.name })); }
    }
    panel.appendChild(h('div', { className: 'details-name' }, item.name));
    const kindLabel = item.kind === 'folder' ? 'Folder' : (item.preview_kind === 'other' ? (item.mime || 'File') : item.preview_kind.charAt(0).toUpperCase() + item.preview_kind.slice(1));
    panel.appendChild(h('div', { className: 'details-sub' }, `${kindLabel}${item.kind === 'file' ? ` · ${fmtBytes(item.size)}` : ''} · ${roleLabel(item.role)}`));
    const tabs = h('div', { className: 'details-tabs', role: 'tablist' });
    for (const [key, label] of [['details', 'Details'], ['activity', 'Activity'], ['versions', 'Versions']]) {
      const b = h('button', { className: `tab-btn ${state.detailsTab === key ? 'active' : ''}`.trim(), type: 'button', role: 'tab', 'aria-selected': state.detailsTab === key ? 'true' : 'false' }, label);
      b.addEventListener('click', () => { state.detailsTab = key; renderDetails(); });
      tabs.appendChild(b);
    }
    panel.appendChild(tabs);
    const body = h('div', { className: 'details-body' });
    if (state.detailsTab === 'details') renderDetailsTab(body, item, data, closeBtn);
    else if (state.detailsTab === 'activity') renderActivityTab(body, data.activity);
    else renderVersionsTab(body, item, data.versions);
    panel.appendChild(body);
    detailsHost.appendChild(panel);
  }

  function roleLabel(role) {
    return { owner: 'Owner', admin: 'Admin access', editor: 'Editor access', viewer: 'Viewer access', none: 'No access' }[role] || role || '';
  }

  function renderDetailsTab(body, item, data, closeBtn) {
    const detail = data.detail;
    const versions = data.versions || [];
    const current = versions.find((v) => v.is_current);
    const location = ['My Drive', ...(detail.breadcrumbs || []).slice(0, -1).map((c) => c.name)].join(' / ');
    const metaList = h('div', { className: 'meta-list' });
    const meta = h('div', { className: 'details-section' }, h('div', { className: 'details-section-title' }, 'Properties'), metaList);
    const addMeta = (k, v, mono = false) => {
      const val = h('div', { className: `v ${mono ? 'mono' : ''}`.trim() }, v);
      metaList.appendChild(h('div', { className: 'meta-row' }, h('span', { className: 'k' }, k), val));
    };
    addMeta('Type', item.kind === 'folder' ? 'Folder' : (item.mime || kindLabelOf(item)));
    if (item.kind === 'file') addMeta('Size', `${fmtBytes(item.size)} (${Number(item.size).toLocaleString()} bytes)`);
    addMeta('Owner', detail.owner_email ? `${item.owner_name} · ${detail.owner_email}` : item.owner_name);
    addMeta('Location', location);
    addMeta('Modified', fmtDateTime(item.updated_at));
    addMeta('Created', fmtDateTime(item.created_at));
    if (item.kind === 'file' && current?.checksum) addMeta('Checksum', current.checksum, true);
    if (item.kind === 'file') addMeta('Versions', String(versions.length));
    if (item.trashed) addMeta('Trashed', item.trashed_at ? fmtDateTime(item.trashed_at) : 'Yes');
    body.appendChild(meta);

    // Sharing summary
    const shareBox = h('div', { className: 'details-section' });
    shareBox.appendChild(h('div', { className: 'details-section-title' }, 'Sharing'));
    if (data.shares) {
      const s = data.shares;
      const avatars = h('div', { className: 'share-avatars' }, avatarEl({ name: s.owner_name, email: s.owner_email }, 'sm'));
      for (const p of s.shares) avatars.appendChild(avatarEl(p, 'sm'));
      const summary = s.link ? (s.link.access === 'public' ? 'Anyone with the link' : 'Restricted link') : (s.shares.length ? `${s.shares.length} ${s.shares.length === 1 ? 'person' : 'people'} with access` : 'Private');
      shareBox.appendChild(h('div', { className: 'share-summary-row' }, h('div', { className: 'row gap-8' }, avatars, h('span', { className: 'small strong' }, summary))));
      if (s.can_manage) {
        const shareBtn = h('button', { className: 'btn btn-soft btn-sm', type: 'button' }, icon('share', 15), 'Manage access');
        shareBtn.addEventListener('click', () => openShareModal(item));
        shareBox.appendChild(h('div', { className: 'details-actions' }, shareBtn));
      } else {
        shareBox.appendChild(h('div', { className: 'small muted' }, `Shared with you as ${roleLabel(s.role)}`));
      }
    } else {
      shareBox.appendChild(h('div', { className: 'small muted' }, 'Sharing information is not available for this item.'));
    }
    body.appendChild(shareBox);

    // Actions
    const actions = h('div', { className: 'details-actions' });
    const mk = (label, iconName, fn, cls = 'btn btn-sm') => { const b = h('button', { className: cls, type: 'button' }, icon(iconName, 15), h('span', {}, label)); b.addEventListener('click', fn); return b; };
    actions.appendChild(mk('Download', 'download', () => downloadSelected(), 'btn btn-primary btn-sm'));
    if (item.kind === 'file') {
      actions.appendChild(mk(item.starred ? 'Unstar' : 'Star', item.starred ? 'star-filled' : 'star', () => toggleStar(item, !item.starred)));
    }
    if (['my', 'folder', 'shared', 'recent', 'starred', 'search'].includes(state.view) && canEditItem(item)) {
      actions.appendChild(mk('Share', 'share', () => openShareModal(item)));
      actions.appendChild(mk('Move', 'move', () => openMoveModal([item])));
    }
    if (state.view === 'trash') {
      actions.appendChild(mk('Restore', 'rotate-ccw', () => { restoreSelected(); closeDetails(); }));
      const del = mk('Delete forever', 'trash-2', () => { deleteSelectedPermanent(); closeDetails(); }, 'btn btn-sm');
      del.style.color = 'var(--danger)';
      actions.appendChild(del);
    }
    body.appendChild(actions);
  }

  function kindLabelOf(item) {
    return item.preview_kind ? item.preview_kind.charAt(0).toUpperCase() + item.preview_kind.slice(1) : 'File';
  }

  function activityIcon(action) {
    if (action.includes('folder')) return 'folder';
    if (action.includes('upload')) return 'upload';
    if (action.includes('edit')) return 'edit';
    if (action.includes('rename')) return 'edit';
    if (action.includes('move')) return 'move';
    if (action.includes('cop')) return 'copy';
    if (action.includes('trash')) return 'trash';
    if (action.includes('restore')) return 'rotate-ccw';
    if (action.includes('delet')) return 'trash-2';
    if (action.includes('share') || action.includes('link')) return 'share';
    return 'history';
  }

  function renderActivityTab(body, activity) {
    if (!activity || activity.length === 0) {
      body.appendChild(h('div', { className: 'details-empty' }, 'No activity recorded for this item yet.'));
      return;
    }
    const list = h('div', { className: 'activity-list' });
    for (const ev of activity) {
      list.appendChild(h('div', { className: 'activity-item' },
        avatarEl({ name: ev.actor_name || 'BDrive' }, 'sm'),
        h('div', { className: 'grow' }, h('div', { className: 'activity-text' }, h('strong', {}, ev.actor_name || 'Someone'), ' ', ev.detail || ev.action), h('div', { className: 'activity-time', title: fmtDateTime(ev.created_at) }, timeAgo(ev.created_at))),
      ));
    }
    body.appendChild(h('div', { className: 'details-section' }, h('div', { className: 'details-section-title' }, 'Recent activity'), list));
  }

  function renderVersionsTab(body, item, versions) {
    if (item.kind !== 'file') {
      body.appendChild(h('div', { className: 'details-empty' }, 'Folders do not keep version history.'));
      return;
    }
    if (!versions || versions.length === 0) {
      body.appendChild(h('div', { className: 'details-empty' }, 'No versions are available.'));
      return;
    }
    const list = h('div', { className: 'version-list' });
    const editable = canEditItem(item);
    for (const v of versions) {
      const actions = h('div', { className: 'v-actions' });
      const dl = h('button', { className: 'btn-icon sm', type: 'button', title: `Download version ${v.version_no}`, 'aria-label': `Download version ${v.version_no}` }, icon('download', 16));
      dl.addEventListener('click', async () => {
        try { await downloadAndSave(item, { versionId: v.id, filename: `${item.name} (v${v.version_no})` }); } catch (err) { showError(err); }
      });
      actions.appendChild(dl);
      if (!v.is_current && editable) {
        const rs = h('button', { className: 'btn-icon sm', type: 'button', title: `Restore version ${v.version_no}`, 'aria-label': `Restore version ${v.version_no}` }, icon('rotate-ccw', 16));
        rs.addEventListener('click', async () => {
          const ok = await openConfirm({ title: `Restore version ${v.version_no}?`, message: 'The current content stays in version history. The restored content is saved as a new version.', confirmLabel: 'Restore version' });
          if (!ok) return;
          try {
            await api.restoreVersion(item.id, v.id);
            toast(`Version ${v.version_no} restored as a new version`, 'success');
            await refreshCurrent();
            loadDetailsData();
          } catch (err) { showError(err); }
        });
        actions.appendChild(rs);
      }
      list.appendChild(h('div', { className: `version-item ${v.is_current ? 'current' : ''}`.trim() },
        h('div', { className: 'type-icon text', style: { width: '28px', height: '28px' } }, icon('file-text', 22)),
        h('div', { className: 'grow', style: { 'min-width': '0' } },
          h('div', { className: 'row gap-4 wrap' }, h('span', { className: 'v-num' }, `Version ${v.version_no}`), v.is_current ? h('span', { className: 'badge primary' }, 'Current') : null),
          h('div', { className: 'v-meta' }, `${fmtBytes(v.size)} · ${fmtDate(v.created_at)}${v.created_by_name ? ` · ${v.created_by_name}` : ''}`),
        ),
        actions,
      ));
    }
    body.appendChild(h('div', { className: 'details-section' }, h('div', { className: 'details-section-title' }, 'Version history'), list));
  }

  // ---------------------------------------------------------------------------
  // Uploads

  let uploadKeySeq = 0;
  const scheduleUploadRefresh = debounce(() => { refreshCurrent(); }, 350);

  function targetFolderLabel() {
    return state.view === 'folder' ? (state.parent?.name || 'current folder') : 'My Drive';
  }

  function uploadLocalFiles(files) {
    const parentId = currentTargetParent();
    const entries = files.map((file) => ({ file, parentId }));
    enqueueUploads(entries);
  }

  async function uploadEntries(entries) {
    // entries: [{ file, path: [folder names...] }]
    const rootParent = currentTargetParent();
    const created = new Map(); // path prefix -> folder id
    const queued = [];
    try {
      for (const entry of entries) {
        const dirs = entry.path || [];
        let parent = rootParent;
        let prefix = '';
        for (const dir of dirs) {
          prefix += `${dir}/`;
          const key = `${parent ?? 'root'}|${prefix}`;
          if (!created.has(key)) {
            const res = await api.createFolder({ name: dir, parent_id: parent });
            created.set(key, res.id);
          }
          parent = created.get(key);
        }
        queued.push({ file: entry.file, parentId: parent });
      }
    } catch (err) {
      showError(err);
      if (queued.length === 0) return;
    }
    if (created.size > 0) scheduleUploadRefresh();
    enqueueUploads(queued);
  }

  function enqueueUploads(entries) {
    if (!entries.length) return;
    for (const e of entries) {
      uploadKeySeq += 1;
      state.uploads.push({
        key: uploadKeySeq, name: e.file.name, size: e.file.size, file: e.file,
        parentId: e.parentId ?? null, fileId: e.fileId ?? null, resumeRecord: e.resumeRecord || null,
        progress: 0, status: 'queued', error: '', note: e.resumeRecord ? 'Resuming…' : '', controller: null,
      });
    }
    state.uploadsCollapsed = false;
    renderUploadPanel();
    pumpUploads();
  }

  async function restorePendingUploads() {
    try {
      const pending = await listPendingUploads();
      if (!pending.length) return;
      const entries = [];
      for (const rec of pending) {
        let file = rec.file;
        if (!(file instanceof Blob)) continue;
        if (!(file instanceof File)) file = new File([file], rec.name, { type: rec.mime || '', lastModified: rec.last_modified || Date.now() });
        entries.push({ file, parentId: rec.parent_id ?? null, fileId: rec.file_id ?? null, resumeRecord: rec });
      }
      if (entries.length) enqueueUploads(entries);
    } catch { /* ignore restore errors */ }
  }

  function pumpUploads() {
    const active = state.uploads.filter((u) => u.status === 'uploading').length;
    const slots = Math.max(0, 2 - active);
    const next = state.uploads.filter((u) => u.status === 'queued').slice(0, slots);
    for (const entry of next) startUpload(entry);
  }

  async function startUpload(entry) {
    entry.status = 'uploading';
    entry.controller = new AbortController();
    renderUploadPanel();
    try {
      const done = await uploadFile({
        file: entry.file,
        parentId: entry.parentId,
        fileId: entry.fileId,
        resumeRecord: entry.resumeRecord || null,
        signal: entry.controller.signal,
        onProgress: (p) => { entry.progress = p; updateUploadRow(entry); },
        onState: (st) => {
          if (st.status === 'retrying') entry.note = `Retry ${st.retryAttempt} in ${Math.max(0, Math.round(st.delay))} ms…`;
          else if (st.status === 'resuming') entry.note = 'Resuming…';
          else entry.note = '';
          updateUploadRow(entry);
        },
      });
      entry.status = 'done';
      entry.progress = 1;
      entry.note = '';
      entry.result = done;
      entry.resumeRecord = null;
      scheduleUploadRefresh();
    } catch (err) {
      if (err?.name === 'AbortError') { entry.status = 'canceled'; entry.error = 'Canceled'; entry.note = ''; }
      else { entry.status = 'error'; entry.error = err?.message || 'Upload failed'; entry.note = ''; }
    }
    renderUploadPanel();
    pumpUploads();
  }

  function cancelUpload(entry) {
    if (entry.status === 'uploading' && entry.controller) entry.controller.abort();
    else if (entry.status === 'queued') {
      entry.status = 'canceled';
      if (entry.resumeRecord) cancelPendingUpload(entry.resumeRecord);
      entry.resumeRecord = null;
    }
    renderUploadPanel();
  }

  function dismissUpload(entry) {
    entry.dismissed = true;
    if (entry.resumeRecord) { deletePendingUpload(entry.resumeRecord.key); entry.resumeRecord = null; }
    renderUploadPanel();
  }
  function clearFinishedUploads() {
    state.uploads = state.uploads.filter((u) => ['queued', 'uploading'].includes(u.status));
    renderUploadPanel();
  }

  function renderUploadPanel() {
    clear(uploadHost);
    const visible = state.uploads.filter((u) => !u.dismissed);
    if (visible.length === 0) return;
    const active = visible.filter((u) => ['queued', 'uploading'].includes(u.status));
    const errors = visible.filter((u) => u.status === 'error').length;
    const done = visible.filter((u) => u.status === 'done').length;
    let title = '';
    if (active.length > 0) title = `Uploading ${active.length} ${active.length === 1 ? 'item' : 'items'}`;
    else if (errors > 0) title = `${errors} upload${errors === 1 ? '' : 's'} failed`;
    else title = `${done} upload${done === 1 ? '' : 's'} complete`;
    const collapseBtn = h('button', { className: 'btn-icon sm', type: 'button', title: state.uploadsCollapsed ? 'Expand uploads' : 'Collapse uploads', 'aria-label': 'Toggle upload panel' }, icon(state.uploadsCollapsed ? 'chevron-down' : 'chevron-up', 18));
    collapseBtn.addEventListener('click', () => { state.uploadsCollapsed = !state.uploadsCollapsed; renderUploadPanel(); });
    const closeBtn = h('button', { className: 'btn-icon sm', type: 'button', title: active.length ? 'Hide panel (uploads continue)' : 'Close uploads', 'aria-label': 'Close upload panel' }, icon('close', 18));
    closeBtn.addEventListener('click', () => {
      if (active.length === 0) { state.uploads = []; renderUploadPanel(); }
      else { state.uploadsCollapsed = true; renderUploadPanel(); }
    });
    const head = h('div', { className: 'upload-head' }, h('h3', {}, icon('upload-cloud', 18), h('span', {}, title)), h('div', { className: 'row', style: { gap: '2px' } }, collapseBtn, closeBtn));
    const list = h('div', { className: `upload-list ${state.uploadsCollapsed ? 'collapsed' : ''}`.trim() });
    for (const u of visible) list.appendChild(buildUploadRow(u));
    const panel = h('div', { className: 'upload-panel', role: 'region', 'aria-label': 'Uploads' }, head, list);
    uploadHost.appendChild(panel);
  }

  function buildUploadRow(u) {
    const statusEl = h('span', {});
    const barEl = h('span', { style: { width: `${Math.round((u.progress || 0) * 100)}%` } });
    const actionBtn = h('button', { className: 'u-action', type: 'button', title: u.status === 'uploading' || u.status === 'queued' ? 'Cancel upload' : 'Dismiss', 'aria-label': 'Cancel or dismiss' }, icon(u.status === 'uploading' || u.status === 'queued' ? 'close' : 'close', 16));
    actionBtn.addEventListener('click', () => { if (u.status === 'uploading' || u.status === 'queued') cancelUpload(u); else dismissUpload(u); });
    const row = h('div', { className: `upload-item ${u.status}`.trim(), dataset: { uploadKey: String(u.key) } },
      h('div', { className: 'u-icon' }, typeIcon({ kind: 'file', preview_kind: 'other', name: u.name }, 22)),
      h('div', { className: 'u-main' },
        h('div', { className: 'u-name', title: u.name }, u.name),
        h('div', { className: 'u-progress-info' },
          h('div', { className: 'upload-progress' }, barEl),
          h('div', { className: 'u-status' }, h('span', { className: 'u-state' }), h('span', { className: 'u-pct' })),
        ),
      ),
      actionBtn,
    );
    if (u.status === 'done') { row.querySelector('.upload-progress').classList.add('hidden'); row.querySelector('.u-state').textContent = 'Uploaded'; row.querySelector('.u-pct').textContent = ''; }
    else if (u.status === 'error') { row.querySelector('.u-state').textContent = u.error || 'Upload failed'; row.querySelector('.u-pct').textContent = ''; row.querySelector('.upload-progress').classList.add('hidden'); }
    else if (u.status === 'canceled') { row.querySelector('.u-state').textContent = 'Canceled'; row.querySelector('.u-pct').textContent = ''; row.querySelector('.upload-progress').classList.add('hidden'); }
    else if (u.status === 'queued') { row.querySelector('.u-state').textContent = u.note || 'Waiting…'; row.querySelector('.u-pct').textContent = fmtBytes(u.size); }
    else { row.querySelector('.u-state').textContent = u.note || `${fmtBytes(Math.round((u.size || 0) * (u.progress || 0)))} of ${fmtBytes(u.size)}`; row.querySelector('.u-pct').textContent = `${Math.round((u.progress || 0) * 100)}%`; }
    return row;
  }

  function updateUploadRow(u) {
    const row = uploadHost.querySelector(`[data-upload-key="${u.key}"]`);
    if (!row) return;
    const bar = row.querySelector('.upload-progress > span');
    if (bar) bar.style.width = `${Math.round((u.progress || 0) * 100)}%`;
    const stateEl = row.querySelector('.u-state');
    const pctEl = row.querySelector('.u-pct');
    if (stateEl) stateEl.textContent = u.note || `${fmtBytes(Math.round((u.size || 0) * (u.progress || 0)))} of ${fmtBytes(u.size)}`;
    if (pctEl) pctEl.textContent = `${Math.round((u.progress || 0) * 100)}%`;
  }

  // Drag & drop
  function hasFiles(e) {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  }
  function showDropOverlay() {
    if (dropOverlay) return;
    dropOverlay = h('div', { className: 'drop-overlay' },
      h('div', { className: 'drop-card' },
        h('div', { className: 'drop-icon' }, icon('upload-cloud', 38)),
        h('h3', {}, 'Drop to upload'),
        h('p', {}, `Files and folders will be uploaded to ${targetFolderLabel()}.`),
      ),
    );
    document.body.appendChild(dropOverlay);
  }
  function hideDropOverlay() {
    if (dropOverlay) { dropOverlay.remove(); dropOverlay = null; }
    dragDepth = 0;
  }
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e) || document.querySelector('.modal-backdrop, .preview-overlay, .editor-overlay')) return;
    e.preventDefault();
    dragDepth += 1;
    showDropOverlay();
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!dropOverlay) return;
    if (e.relatedTarget === null) { dragDepth -= 1; if (dragDepth <= 0) hideDropOverlay(); }
  });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hideDropOverlay();
    if (document.querySelector('.modal-backdrop, .preview-overlay, .editor-overlay')) return;
    try {
      const entries = await collectDroppedFiles(e.dataTransfer);
      if (entries.length) await uploadEntries(entries);
    } catch (err) { showError(err); }
  });

  async function collectDroppedFiles(dt) {
    const items = Array.from(dt.items || []);
    const out = [];
    let usedEntries = false;
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      if (entry) { usedEntries = true; await walkEntry(entry, [], out); }
    }
    if (!usedEntries || out.length === 0) {
      for (const f of Array.from(dt.files || [])) out.push({ file: f, path: [] });
    }
    return out;
  }

  async function walkEntry(entry, path, out) {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      out.push({ file, path });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const all = [];
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        all.push(...batch);
      }
      for (const child of all) await walkEntry(child, [...path, entry.name], out);
    }
  }

  // ---------------------------------------------------------------------------
  // Modals: filters, account, storage, activity, shortcuts

  function readSearchFiltersFromDom(fields) {
    const out = { q: state.searchParams.q };
    out.type = fields.type.value === 'any' ? '' : fields.type.value;
    out.owner = fields.owner.value === 'any' ? '' : fields.owner.value;
    out.modified = fields.modified.value === 'any' ? '' : fields.modified.value;
    out.starred = fields.starred.value === 'any' ? '' : fields.starred.value;
    out.trash = fields.trash.value === 'exclude' ? '' : fields.trash.value;
    const minMb = fields.min.value.trim();
    const maxMb = fields.max.value.trim();
    out.min_size = minMb !== '' && Number(minMb) > 0 ? String(Math.round(Number(minMb) * 1024 * 1024)) : '';
    out.max_size = maxMb !== '' && Number(maxMb) > 0 ? String(Math.round(Number(maxMb) * 1024 * 1024)) : '';
    if (out.min_size && out.max_size && Number(out.min_size) > Number(out.max_size)) {
      return { error: 'Minimum size cannot be greater than maximum size' };
    }
    return { params: out };
  }

  function openSearchFiltersModal() {
    const p = state.searchParams;
    const mkSelect = (label, value, options) => {
      const sel = h('select', { className: 'select', 'aria-label': label });
      for (const [v, l] of options) { const o = h('option', { value: v }, l); if (value === v) o.selected = true; sel.appendChild(o); }
      return h('div', { className: 'field' }, h('label', { className: 'field-label' }, label), sel);
    };
    const typeSel = mkSelect('Type', p.type || 'any', [['any', 'Any type'], ['folder', 'Folders'], ['document', 'Documents'], ['image', 'Images'], ['video', 'Videos'], ['audio', 'Audio'], ['pdf', 'PDFs'], ['text', 'Text'], ['archive', 'Archives'], ['other', 'Other']]);
    const ownerSel = mkSelect('Owner', p.owner || 'any', [['any', 'Anyone'], ['me', 'Owned by me'], ['others', 'Shared by others']]);
    const modSel = mkSelect('Modified', p.modified || 'any', [['any', 'Any time'], ['today', 'Last 24 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['year', 'Last year']]);
    const starSel = mkSelect('Starred', p.starred || 'any', [['any', 'Any'], ['yes', 'Starred'], ['no', 'Not starred']]);
    const trashSel = mkSelect('Trash', p.trash || 'exclude', [['exclude', 'Exclude trashed items'], ['include', 'Include trashed items'], ['only', 'Only trashed items']]);
    const minInput = h('input', { className: 'input', type: 'number', min: '0', step: '0.1', placeholder: 'Any', value: p.min_size ? String(Math.round((Number(p.min_size) / 1048576) * 100) / 100) : '' });
    const maxInput = h('input', { className: 'input', type: 'number', min: '0', step: '0.1', placeholder: 'Any', value: p.max_size ? String(Math.round((Number(p.max_size) / 1048576) * 100) / 100) : '' });
    const errEl = h('div', { className: 'field-error hidden mb-12' });
    const body = h('div', {},
      h('p', { className: 'modal-text mb-12' }, 'Narrow your search with file properties. Filters combine with the text in the search bar.'),
      errEl,
      h('div', { className: 'form-grid' },
        h('div', {}, typeSel), h('div', {}, ownerSel),
        h('div', {}, modSel), h('div', {}, starSel),
        h('div', {}, trashSel),
        h('div', { className: 'row gap-8', style: { 'align-items': 'flex-start' } },
          h('div', { className: 'field grow' }, h('label', { className: 'field-label' }, 'Min size (MB)'), minInput),
          h('div', { className: 'field grow' }, h('label', { className: 'field-label' }, 'Max size (MB)'), maxInput),
        ),
      ),
      h('p', { className: 'field-hint' }, 'Tip: press Enter in the search bar after changing filters. Size values are in megabytes (1 MB = 1,048,576 bytes).'),
    );
    const cancel = h('button', { className: 'btn', type: 'button' }, 'Cancel');
    const reset = h('button', { className: 'btn btn-ghost', type: 'button', style: { 'margin-right': 'auto' } }, 'Reset');
    const apply = h('button', { className: 'btn btn-primary', type: 'button' }, 'Apply filters');
    const modal = openModal({ title: 'Advanced search', content: body, footer: [reset, cancel, apply], size: 'modal-lg' });
    cancel.addEventListener('click', () => modal.close());
    reset.addEventListener('click', () => { typeSel.querySelector('select').value = 'any'; ownerSel.querySelector('select').value = 'any'; modSel.querySelector('select').value = 'any'; starSel.querySelector('select').value = 'any'; trashSel.querySelector('select').value = 'exclude'; minInput.value = ''; maxInput.value = ''; });
    apply.addEventListener('click', () => {
      const res = readSearchFiltersFromDom({ type: typeSel.querySelector('select'), owner: ownerSel.querySelector('select'), modified: modSel.querySelector('select'), starred: starSel.querySelector('select'), trash: trashSel.querySelector('select'), min: minInput, max: maxInput });
      if (res.error) { errEl.textContent = res.error; errEl.classList.remove('hidden'); return; }
      state.searchParams = res.params;
      modal.close();
      const q = searchParamsToQuery();
      navigate(q ? `#/search?${q}` : '#/drive');
    });
  }

  function openAccountModal() {
    const nameInput = h('input', { className: 'input', value: state.user.name, autocomplete: 'name', maxlength: '100' });
    const curPw = h('input', { className: 'input', type: 'password', placeholder: 'Current password', autocomplete: 'current-password' });
    const newPw = h('input', { className: 'input', type: 'password', placeholder: 'New password (min 10 chars)', autocomplete: 'new-password' });
    const confirmPw = h('input', { className: 'input', type: 'password', placeholder: 'Confirm new password', autocomplete: 'new-password' });
    const body = h('div', {},
      h('div', { className: 'settings-card mb-12' },
        h('h4', {}, 'Profile'),
        h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Display name'), nameInput),
        h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Email'), h('input', { className: 'input', value: state.user.email, disabled: true })),
      ),
      h('div', { className: 'settings-card' },
        h('h4', {}, 'Change password'),
        h('p', { className: 'field-hint mb-12' }, 'Leave these blank to keep your current password. Changing it signs out your other sessions.'),
        h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Current password'), curPw),
        h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'New password'), newPw),
        h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Confirm new password'), confirmPw),
      ),
    );
    const cancel = h('button', { className: 'btn', type: 'button' }, 'Cancel');
    const save = h('button', { className: 'btn btn-primary', type: 'button' }, 'Save changes');
    const modal = openModal({ title: 'Account settings', content: body, footer: [cancel, save], size: 'modal-md' });
    cancel.addEventListener('click', () => modal.close());
    save.addEventListener('click', async () => {
      const name = nameInput.value.trim();
      if (!name) { toast('Display name cannot be empty', 'error'); nameInput.focus(); return; }
      const changingPw = Boolean(newPw.value || confirmPw.value || curPw.value);
      if (changingPw) {
        if (newPw.value !== confirmPw.value) { toast('New passwords do not match', 'error'); return; }
        if (newPw.value.length < 10) { toast('Password must be at least 10 characters', 'error'); return; }
      }
      save.disabled = true;
      try {
        const payload = { name, current_password: curPw.value || '', new_password: changingPw ? newPw.value : null };
        const data = await api.updateMe(payload);
        state.user = data.user; state.quota = data.quota;
        if (topbarRefs?.userBtn) {
          topbarRefs.userBtn.title = data.user.name;
          topbarRefs.userBtn.setAttribute('aria-label', `Account menu for ${data.user.name}`);
          clear(topbarRefs.userBtn);
          topbarRefs.userBtn.appendChild(avatarEl(data.user));
        }
        toast(changingPw ? 'Profile and password updated' : 'Profile updated', 'success');
        modal.close();
        renderChrome();
      } catch (err) { showError(err); save.disabled = false; }
    });
  }

  function openStorageModal() {
    const q = state.quota || { used: 0, limit: 0, available: 0, percent: 0, file_count: 0, max_file_bytes: 0 };
    const pct = Math.max(0, Math.min(100, Number(q.percent || 0)));
    const body = h('div', {},
      h('div', { className: 'row gap-12 mb-16' },
        h('div', { className: 'modal-icon', style: { margin: '0' } }, icon('cloud', 24)),
        h('div', {}, h('div', { className: 'strong', style: { 'font-size': '18px' } }, `${fmtBytes(q.used)} of ${fmtBytes(q.limit)} used`), h('div', { className: 'small muted' }, `${pct.toFixed(1)}% of your storage quota`)),
      ),
      h('div', { className: 'storage-bar', style: { height: '10px', 'margin-bottom': '16px' } }, h('span', { style: { width: `${pct}%` } })),
      h('div', { className: 'meta-list' },
        h('div', { className: 'meta-row' }, h('span', { className: 'k' }, 'Used'), h('span', { className: 'v' }, fmtBytes(q.used))),
        h('div', { className: 'meta-row' }, h('span', { className: 'k' }, 'Available'), h('span', { className: 'v' }, fmtBytes(q.available))),
        h('div', { className: 'meta-row' }, h('span', { className: 'k' }, 'Files'), h('span', { className: 'v' }, String(q.file_count ?? 0))),
        h('div', { className: 'meta-row' }, h('span', { className: 'k' }, 'Max file size'), h('span', { className: 'v' }, fmtBytes(q.max_file_bytes))),
      ),
      h('p', { className: 'share-note' }, 'Storage is counted per owner and includes every version of active and trashed files. Deleting a file forever frees its storage. Administrators can change quotas in the Admin console.'),
    );
    const close = h('button', { className: 'btn btn-primary', type: 'button' }, 'Close');
    const modal = openModal({ title: 'Storage', content: body, footer: [close], size: 'modal-sm' });
    close.addEventListener('click', () => modal.close());
  }

  async function openActivityModal() {
    const body = h('div', { style: { 'min-height': '180px' } }, spinner('Loading activity…'));
    const close = h('button', { className: 'btn btn-primary', type: 'button' }, 'Close');
    const modal = openModal({ title: 'Activity', content: body, footer: [close], size: 'modal-lg' });
    close.addEventListener('click', () => modal.close());
    try {
      const data = await api.activity(100);
      clear(body);
      const items = data.items || [];
      if (!items.length) { body.appendChild(h('div', { className: 'details-empty' }, 'No activity yet. Actions on files and folders will appear here.')); return; }
      const list = h('div', { className: 'activity-list' });
      for (const ev of items) {
        const row = h('div', { className: 'activity-item' },
          avatarEl({ name: ev.actor_name || 'BDrive' }, 'sm'),
          h('div', { className: 'grow' },
            h('div', { className: 'activity-text' }, h('strong', {}, ev.actor_name || 'Someone'), ' ', ev.detail || ev.action),
            h('div', { className: 'activity-time', title: fmtDateTime(ev.created_at) }, timeAgo(ev.created_at)),
          ),
        );
        if (ev.file_id && !ev.action.startsWith('user_') && !ev.action.startsWith('instance_')) {
          row.style.cursor = 'pointer';
          row.addEventListener('click', () => { modal.close(); openDetails(ev.file_id); });
        }
        list.appendChild(row);
      }
      body.appendChild(list);
    } catch (err) { clear(body); body.appendChild(h('div', { className: 'details-empty' }, err.message || 'Could not load activity.')); }
  }

  function openShortcutsModal() {
    const rows = [
      ['Ctrl / ⌘ + A', 'Select all items'],
      ['Ctrl / ⌘ + C', 'Copy selected items to BDrive clipboard'],
      ['Ctrl / ⌘ + X', 'Cut selected items (move on paste)'],
      ['Ctrl / ⌘ + V', 'Paste into the current folder'],
      ['Delete', 'Move selected items to trash'],
      ['Shift + Delete', 'Delete forever (in Trash)'],
      ['F2', 'Rename the selected item'],
      ['Enter', 'Open the selected folder or preview a file'],
      ['Ctrl / ⌘ + D', 'Star or unstar selected items'],
      ['Ctrl / ⌘ + F', 'Focus the search bar'],
      ['Ctrl / ⌘ + Shift + N', 'Create a new folder'],
      ['Esc', 'Clear selection or close panels'],
      ['?', 'Show this shortcut guide'],
    ];
    const body = h('div', { className: 'meta-list' });
    for (const [k, d] of rows) body.appendChild(h('div', { className: 'meta-row' }, h('span', { className: 'k', style: { width: '172px', flex: 'none' } }, h('span', { className: 'badge muted', style: { 'font-family': 'var(--mono)' } }, k)), h('span', { className: 'v' }, d)));
    const close = h('button', { className: 'btn btn-primary', type: 'button' }, 'Got it');
    const modal = openModal({ title: 'Keyboard shortcuts', content: body, footer: [close], size: 'modal-md' });
    close.addEventListener('click', () => modal.close());
  }

  async function doLogout() {
    try { await api.logout(); } catch { /* ignore */ }
    window.location.replace('/');
  }

  // ---------------------------------------------------------------------------
  // Routing & keyboard

  function applyHash() {
    const route = parseHash();
    state.view = route.view;
    state.folderId = route.folderId;
    if (route.view === 'search') state.searchParams = { ...emptySearchParams(), ...route.params };
    else if (route.view !== 'search') { state.searchParams = emptySearchParams(); }
    state.typeFilter = 'any';
    setSidebarOpen(false);
    loadView();
  }

  function isTypingTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }
  function overlayOpen() {
    return Boolean(document.querySelector('.modal-backdrop, .preview-overlay, .editor-overlay'));
  }

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    if (mod && key.toLowerCase() === 'f') { e.preventDefault(); topbarRefs.searchInput.focus(); topbarRefs.searchInput.select(); return; }
    if (overlayOpen()) return;
    if (key === 'Escape') {
      if (document.querySelector('.context-menu, .menu')) { dismissMenus(); return; }
      if (state.selection.size > 0) { e.preventDefault(); clearSelection(); return; }
      if (state.detailsId) { e.preventDefault(); closeDetails(); renderToolbar(); renderContent(); return; }
      if (state.sidebarOpen) setSidebarOpen(false);
      if (isTypingTarget(e.target)) e.target.blur();
      return;
    }
    if (isTypingTarget(e.target)) return;
    if (state.view === 'admin' || state.view === 'settings') return;
    if (mod && key.toLowerCase() === 'a') {
      if (state.loading || lastRenderedIds.length === 0) return;
      e.preventDefault();
      state.selection = new Set(lastRenderedIds);
      renderToolbar(); syncSelectionDom();
      return;
    }
    if (key === 'Delete' || key === 'Backspace') {
      if (state.selection.size === 0) return;
      e.preventDefault();
      if (state.view === 'trash' || e.shiftKey) deleteSelectedPermanent(); else trashSelected();
      return;
    }
    if (key === 'F2') { if (state.selection.size === 1) { e.preventDefault(); renameSelected(); } return; }
    if (key === 'Enter') {
      const items = selectedItems();
      if (items.length === 1) { e.preventDefault(); openItem(items[0]); }
      return;
    }
    if (mod && key.toLowerCase() === 'c') {
      const items = selectedItems();
      if (items.length === 0) return;
      e.preventDefault();
      state.clipboard = { mode: 'copy', items: items.map((it) => ({ ...it })) };
      toast(`Copied ${items.length} item(s)`, 'info', 1600);
      return;
    }
    if (mod && key.toLowerCase() === 'x') {
      const items = selectedItems();
      if (items.length === 0) return;
      e.preventDefault();
      state.clipboard = { mode: 'cut', items: items.map((it) => ({ ...it })) };
      toast(`Cut ${items.length} item(s) — paste into a folder`, 'info', 1800);
      return;
    }
    if (mod && key.toLowerCase() === 'v') {
      if (!state.clipboard) return;
      if (!['my', 'folder'].includes(state.view)) { toast('Open a folder in My Drive to paste', 'info'); return; }
      e.preventDefault(); pasteClipboard();
      return;
    }
    if (mod && key.toLowerCase() === 'd') {
      if (state.selection.size === 0) return;
      e.preventDefault();
      const items = selectedItems();
      starSelected(!items.every((it) => it.starred));
      return;
    }
    if (mod && e.shiftKey && key.toLowerCase() === 'n') { e.preventDefault(); createNewFolder(); return; }
    if (key === '?') { e.preventDefault(); openShortcutsModal(); }
  });

  // Background context menu and empty-area click clearing selection.
  contentScroll.addEventListener('scroll', scheduleVirtualPaint, { passive: true });
  window.addEventListener('resize', scheduleVirtualPaint);
  contentScroll.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.file-row, .file-card, button, input, .admin-page, .settings-page, .details-panel')) return;
    e.preventDefault();
    openBackgroundMenu(e.clientX, e.clientY);
  });
  contentScroll.addEventListener('click', (e) => {
    if (state.selection.size === 0) return;
    if (e.target.closest('.file-row, .file-card, .details-panel, button, input, a, .admin-page, .settings-page')) return;
    clearSelection();
  });

  window.addEventListener('hashchange', applyHash);

  // Initial paint
  renderChrome();
  renderUploadPanel();
  if (!window.location.hash) window.location.hash = '#/drive';
  else applyHash();
  setTimeout(() => { restorePendingUploads(); }, 0);

  return { state, navigate, loadView, refreshQuota };
}
