// Admin console: instance overview, user management and recent audit activity.
import { api } from './api.js';
import {
  h, clear, icon, avatarEl, fmtBytes, fmtDate, fmtDateTime, timeAgo, toast, showError,
  openModal, openConfirm, spinner,
} from './ui.js';

const GB = 1024 * 1024 * 1024;
let renderToken = 0;

export async function renderAdminPage(container, ctx) {
  const token = ++renderToken;
  clear(container);
  container.appendChild(h('div', { className: 'content-inner' }, spinner('Loading admin overview…')));
  let overview;
  let users;
  try {
    const [overviewData, usersData] = await Promise.all([api.adminOverview(), api.adminUsers()]);
    overview = overviewData;
    users = usersData.items || [];
  } catch (err) {
    if (token !== renderToken) return;
    clear(container);
    container.appendChild(h('div', { className: 'content-inner' }, h('div', { className: 'empty-state' },
      h('div', { className: 'empty-illustration' }, icon('shield', 50)),
      h('h3', {}, err.status === 403 ? 'Administrator access required' : 'Could not load admin data'),
      h('p', {}, err.message || 'Try again.'),
    )));
    return;
  }
  if (token !== renderToken) return;
  clear(container);
  const page = h('div', { className: 'admin-page' });
  const reload = () => renderAdminPage(container, ctx);

  // Stats
  const stats = [
    ['Users', overview.users, 'Registered accounts', 'users'],
    ['Files', overview.files, 'Across all drives', 'file'],
    ['Folders', overview.folders, 'Nested containers', 'folder'],
    ['Storage used', fmtBytes(overview.storage_used), 'All versions included', 'hard-drive'],
    ['Trashed items', overview.trashed_files, 'Waiting in trash', 'trash'],
    ['Active links', overview.active_links, 'Public or restricted', 'link'],
  ];
  const statGrid = h('div', { className: 'stat-grid' });
  for (const [label, value, note, iconName] of stats) {
    statGrid.appendChild(h('div', { className: 'stat-card' },
      h('div', { className: 'stat-label' }, icon(iconName, 15), h('span', {}, label)),
      h('div', { className: 'stat-value' }, String(value)),
      h('div', { className: 'stat-note' }, note),
    ));
  }
  page.appendChild(statGrid);

  // Users section
  const addBtn = h('button', { className: 'btn btn-primary btn-sm', type: 'button' }, icon('user-plus', 16), 'Add user');
  addBtn.addEventListener('click', () => openUserModal(null, ctx.currentUser, async () => { await ctx.onUsersChanged?.(); reload(); }));
  const section = h('div', { className: 'admin-section' });
  section.appendChild(h('div', { className: 'admin-section-head' },
    h('h3', {}, icon('users', 18), `Users (${users.length})`),
    addBtn,
  ));
  const tableWrap = h('div', { className: 'admin-table-wrap' });
  const table = h('table', { className: 'admin-table' });
  table.appendChild(h('thead', {}, h('tr', {},
    h('th', {}, 'Account'), h('th', {}, 'Role'), h('th', {}, 'Storage'), h('th', {}, 'Status'), h('th', {}, 'Last sign-in'), h('th', { style: { 'text-align': 'right' } }, 'Actions'),
  )));
  const tbody = h('tbody');
  for (const u of users) {
    const pct = u.quota_bytes > 0 ? Math.min(100, (u.used_bytes / u.quota_bytes) * 100) : 100;
    const editBtn = h('button', { className: 'btn-icon sm', type: 'button', title: `Edit ${u.name}`, 'aria-label': `Edit ${u.name}` }, icon('edit', 17));
    editBtn.addEventListener('click', () => openUserModal(u, ctx.currentUser, async () => { await ctx.onUsersChanged?.(); reload(); }));
    const delBtn = h('button', { className: 'btn-icon sm', type: 'button', title: u.id === ctx.currentUser.id ? 'You cannot delete your own account' : `Delete ${u.name}`, 'aria-label': `Delete ${u.name}`, disabled: u.id === ctx.currentUser.id }, icon('trash', 17));
    delBtn.addEventListener('click', async () => {
      const ok = await openConfirm({
        title: `Delete ${u.name}?`,
        message: `Deleting ${u.email} permanently removes their files, versions, shares and links. This cannot be undone.`,
        confirmLabel: 'Delete user', danger: true, iconName: 'trash-2',
      });
      if (!ok) return;
      try {
        await api.adminDeleteUser(u.id);
        toast(`Deleted ${u.email}`, 'success');
        await ctx.onUsersChanged?.();
        reload();
      } catch (err) { showError(err); }
    });
    const tr = h('tr', {},
      h('td', {}, h('div', { className: 'u-cell' }, avatarEl(u, 'sm'), h('div', {}, h('div', { className: 'name' }, `${u.name}${u.id === ctx.currentUser.id ? ' (you)' : ''}`), h('div', { className: 'email' }, u.email)))),
      h('td', {}, h('span', { className: `badge ${u.role === 'admin' ? 'primary' : 'muted'}` }, u.role === 'admin' ? 'Administrator' : 'User')),
      h('td', {}, h('div', { className: 'small' }, `${fmtBytes(u.used_bytes)} / ${fmtBytes(u.quota_bytes)}`), h('div', { className: 'quota-bar' }, h('span', { style: { width: `${pct}%` } }))),
      h('td', {}, u.disabled ? h('span', { className: 'badge danger' }, 'Disabled') : h('span', { className: 'badge success' }, 'Active')),
      h('td', { title: u.last_login_at ? fmtDateTime(u.last_login_at) : '' }, u.last_login_at ? fmtDate(u.last_login_at) : 'Never'),
      h('td', {}, h('div', { className: 'actions' }, editBtn, delBtn)),
    );
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  section.appendChild(tableWrap);
  page.appendChild(section);

  // Recent activity
  const act = h('div', { className: 'admin-section' });
  act.appendChild(h('div', { className: 'admin-section-head' }, h('h3', {}, icon('history', 18), 'Recent activity')));
  const actList = h('div', { className: 'admin-activity' });
  if (!overview.recent_activity || overview.recent_activity.length === 0) {
    actList.appendChild(h('div', { className: 'details-empty' }, 'No activity has been recorded yet.'));
  } else {
    for (const ev of overview.recent_activity) {
      actList.appendChild(h('div', { className: 'activity-item' },
        avatarEl({ name: ev.actor_name || 'BDrive' }, 'sm'),
        h('div', { className: 'grow' },
          h('div', { className: 'activity-text' }, h('strong', {}, ev.actor_name || 'System'), ' ', ev.detail || ev.action),
          h('div', { className: 'activity-time', title: fmtDateTime(ev.created_at) }, timeAgo(ev.created_at)),
        ),
      ));
    }
  }
  act.appendChild(actList);
  page.appendChild(act);
  container.appendChild(page);
}

function openUserModal(existing, currentUser, onDone) {
  const isEdit = Boolean(existing);
  const nameInput = h('input', { className: 'input', value: existing?.name || '', placeholder: 'Full name', maxlength: '100', autocomplete: 'off' });
  const emailInput = h('input', { className: 'input', type: 'email', value: existing?.email || '', placeholder: 'name@example.com', autocomplete: 'off', disabled: isEdit });
  const pwInput = h('input', { className: 'input', type: 'password', placeholder: isEdit ? 'Leave blank to keep current password' : 'At least 10 characters with a number', autocomplete: 'new-password' });
  const roleSel = h('select', { className: 'select' }, h('option', { value: 'user' }, 'User'), h('option', { value: 'admin' }, 'Administrator'));
  roleSel.value = existing?.role || 'user';
  const quotaInput = h('input', { className: 'input', type: 'number', min: '1', step: '0.5', value: existing ? String(Math.round((existing.quota_bytes / GB) * 100) / 100) : '15' });
  const errorEl = h('div', { className: 'field-error hidden mb-12' });
  const body = h('div', {},
    errorEl,
    h('div', { className: 'form-grid' },
      h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Name'), nameInput),
      h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Email'), emailInput),
      h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Role'), roleSel),
      h('div', { className: 'field' }, h('label', { className: 'field-label' }, 'Storage quota (GB)'), quotaInput),
      h('div', { className: 'field full' }, h('label', { className: 'field-label' }, isEdit ? 'Reset password' : 'Temporary password'), pwInput),
    ),
    h('p', { className: 'field-hint' }, isEdit ? 'Changing a password signs that user out of all sessions. At least one enabled administrator must remain.' : 'Share the temporary password with the user through a secure channel. They can change it in Account settings.'),
  );
  const cancel = h('button', { className: 'btn', type: 'button' }, 'Cancel');
  const save = h('button', { className: 'btn btn-primary', type: 'button' }, isEdit ? 'Save changes' : 'Create user');
  const modal = openModal({ title: isEdit ? `Edit ${existing.name}` : 'Add user', content: body, footer: [cancel, save], size: 'modal-md' });
  cancel.addEventListener('click', () => modal.close());
  save.addEventListener('click', async () => {
    errorEl.classList.add('hidden');
    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const password = pwInput.value;
    const quotaGb = Number(quotaInput.value);
    const fail = (msg) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };
    if (!name) return fail('Name is required');
    if (!isEdit) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Enter a valid email address');
      if (password.length < 10) return fail('Password must be at least 10 characters');
    }
    if (!Number.isFinite(quotaGb) || quotaGb < 1 || quotaGb > 1000000) return fail('Quota must be between 1 GB and 1,000,000 GB');
    if (isEdit && password && password.length < 10) return fail('New password must be at least 10 characters');
    save.disabled = true;
    try {
      const quotaBytes = Math.round(quotaGb * GB);
      if (isEdit) {
        const payload = { name, role: roleSel.value, quota_bytes: quotaBytes };
        if (password) payload.new_password = password;
        await api.adminUpdateUser(existing.id, payload);
        toast(`Updated ${name}`, 'success');
      } else {
        await api.adminCreateUser({ name, email, password, role: roleSel.value, quota_bytes: quotaBytes });
        toast(`Created account for ${email}`, 'success');
      }
      modal.close();
      await onDone();
      if (isEdit && existing.id === currentUser.id) {
        setTimeout(() => window.location.reload(), 300);
      }
    } catch (err) {
      save.disabled = false;
      fail(err.message || 'Could not save the user');
    }
  });
  setTimeout(() => nameInput.focus(), 40);
}
