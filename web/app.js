// BDrive entry point: theme bootstrap, public share routing, first-run setup, sign-in and app mount.
import { api } from './api.js';
import {
  h, clear, icon, initTheme, themeButton, applyLogoThemeStyles, avatarEl, toast,
} from './ui.js';

initTheme();
applyLogoThemeStyles();

const root = document.getElementById('root');
const path = window.location.pathname || '/';

if (path.startsWith('/s/')) {
  const token = decodeURIComponent(path.slice(3).split('/')[0] || '');
  import('./share.js').then(({ initSharePage }) => initSharePage(root, token)).catch(renderFatal);
} else {
  boot();
}

async function boot() {
  clear(root);
  root.appendChild(h('div', { className: 'auth-page' }, h('div', { className: 'auth-main' }, h('div', { style: { padding: '40px' } }, h('div', { className: 'spinner dark' })))));
  try {
    const data = await api.bootstrap();
    if (data.setup_required) renderSetup();
    else if (!data.user) renderLogin();
    else {
      const next = new URLSearchParams(window.location.search).get('next');
      if (next && next.startsWith('/s/')) { window.location.href = next; return; }
      if (window.location.search) window.history.replaceState(null, '', '/');
      mountDrive(data);
    }
  } catch (err) {
    renderFatal(err);
  }
}

async function mountDrive(data) {
  clear(root);
  root.appendChild(h('div', { className: 'auth-page' }, h('div', { className: 'auth-main' }, h('div', { style: { padding: '40px' } }, h('div', { className: 'spinner dark' })))));
  try {
    const { initDriveApp } = await import('./drive.js');
    clear(root);
    initDriveApp(root, data);
  } catch (err) {
    renderFatal(err);
  }
}

function authTop(withBack = false) {
  const logo = h('img', { 'data-logo': '1', src: '/static/logo.svg', alt: 'BDrive', style: { height: '32px', width: 'auto' } });
  const left = h('a', { href: '/', style: { display: 'inline-flex', alignItems: 'center', gap: '10px' } }, logo);
  const right = h('div', { className: 'row gap-8' }, withBack ? h('a', { className: 'btn btn-sm btn-ghost', href: '/' }, icon('arrow-left', 16), 'Back') : null, themeButton());
  return h('div', { className: 'auth-top' }, left, right);
}

function authErrorBox() {
  const el = h('div', { className: 'auth-error hidden', role: 'alert' });
  return el;
}
function setAuthError(el, message) {
  clear(el);
  if (!message) { el.classList.add('hidden'); return; }
  el.appendChild(icon('alert-circle', 18));
  el.appendChild(h('span', {}, message));
  el.classList.remove('hidden');
}

function passwordField({ id, label, placeholder, autocomplete, hint = '' }) {
  const input = h('input', { className: 'input', id, type: 'password', placeholder, autocomplete, required: true });
  const toggle = h('button', { className: 'pw-toggle', type: 'button', 'aria-label': 'Show password', title: 'Show password' }, icon('eye', 18));
  toggle.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    clear(toggle); toggle.appendChild(icon(show ? 'eye-off' : 'eye', 18));
    toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  return {
    input,
    el: h('div', { className: 'field' },
      h('label', { className: 'field-label', for: id }, label),
      h('div', { className: 'pw-wrap' }, input, toggle),
      hint ? h('div', { className: 'field-hint' }, hint) : null,
    ),
  };
}

function renderSetup() {
  clear(root);
  const nameInput = h('input', { className: 'input', id: 'setup-name', placeholder: 'Your name', autocomplete: 'name', maxlength: '100', required: true, autofocus: true });
  const emailInput = h('input', { className: 'input', id: 'setup-email', type: 'email', placeholder: 'admin@example.com', autocomplete: 'email', required: true });
  const pw = passwordField({ id: 'setup-password', label: 'Password', placeholder: 'At least 10 characters', autocomplete: 'new-password', hint: 'Use at least 10 characters with at least one letter and one number.' });
  const confirm = passwordField({ id: 'setup-confirm', label: 'Confirm password', placeholder: 'Repeat your password', autocomplete: 'new-password' });
  const err = authErrorBox();
  const submit = h('button', { className: 'btn btn-primary btn-lg btn-block', type: 'submit' }, icon('shield', 18), h('span', {}, 'Create administrator account'));
  const form = h('form', { className: 'auth-form', novalidate: true },
    err,
    h('div', { className: 'field' }, h('label', { className: 'field-label', for: 'setup-name' }, 'Name'), nameInput),
    h('div', { className: 'field' }, h('label', { className: 'field-label', for: 'setup-email' }, 'Email'), emailInput),
    pw.el, confirm.el,
    submit,
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError(err, '');
    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const password = pw.input.value;
    if (!name) { setAuthError(err, 'Enter your name.'); nameInput.focus(); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setAuthError(err, 'Enter a valid email address.'); emailInput.focus(); return; }
    if (password.length < 10) { setAuthError(err, 'Password must be at least 10 characters.'); pw.input.focus(); return; }
    if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) { setAuthError(err, 'Password must include at least one letter and one number.'); pw.input.focus(); return; }
    if (password !== confirm.input.value) { setAuthError(err, 'Passwords do not match.'); confirm.input.focus(); return; }
    submit.disabled = true;
    submit.querySelector('span').textContent = 'Creating account…';
    try {
      const data = await api.setup({ name, email, password });
      toast('Welcome to BDrive! Your instance is ready.', 'success');
      window.history.replaceState(null, '', '/');
      mountDrive(data);
    } catch (ex) {
      setAuthError(err, ex.message || 'Could not create the administrator account.');
      submit.disabled = false;
      submit.querySelector('span').textContent = 'Create administrator account';
    }
  });
  const feature = (iconName, text) => h('div', { className: 'auth-feature' }, icon(iconName, 18), h('span', {}, text));
  const card = h('div', { className: 'auth-card wide' },
    h('div', { className: 'auth-logo-symbol' }, h('img', { src: '/static/symbol.svg', alt: '' })),
    h('h1', { className: 'auth-title' }, 'Welcome to BDrive'),
    h('p', { className: 'auth-sub' }, 'Set up this self-hosted drive by creating the first administrator account. You can add more people and manage quotas from the admin console afterwards.'),
    form,
    h('div', { className: 'auth-features' },
      feature('shield', 'Secure sessions with Argon2id password hashing and server-side access checks.'),
      feature('users', 'Share files and folders with people or through public and restricted links.'),
      feature('history', 'Version history, activity trails, trash recovery and per-user storage quotas.'),
    ),
  );
  const page = h('div', { className: 'auth-page' }, authTop(), h('div', { className: 'auth-main' }, card), h('div', { className: 'auth-foot' }, 'BDrive · Self-hosted cloud storage built with Blood'));
  root.appendChild(page);
  setTimeout(() => nameInput.focus(), 40);
}

function renderLogin() {
  clear(root);
  const next = new URLSearchParams(window.location.search).get('next');
  const emailInput = h('input', { className: 'input', id: 'login-email', type: 'email', placeholder: 'you@example.com', autocomplete: 'username', required: true, autofocus: true });
  const pw = passwordField({ id: 'login-password', label: 'Password', placeholder: 'Your password', autocomplete: 'current-password' });
  const err = authErrorBox();
  const submit = h('button', { className: 'btn btn-primary btn-lg btn-block', type: 'submit' }, h('span', {}, 'Sign in'));
  const form = h('form', { className: 'auth-form', novalidate: true },
    err,
    h('div', { className: 'field' }, h('label', { className: 'field-label', for: 'login-email' }, 'Email'), emailInput),
    pw.el,
    submit,
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError(err, '');
    const email = emailInput.value.trim();
    const password = pw.input.value;
    if (!email || !password) { setAuthError(err, 'Enter your email and password.'); (!email ? emailInput : pw.input).focus(); return; }
    submit.disabled = true;
    submit.querySelector('span').textContent = 'Signing in…';
    try {
      const data = await api.login({ email, password });
      if (next && next.startsWith('/s/')) { window.location.href = next; return; }
      window.history.replaceState(null, '', '/');
      mountDrive(data);
    } catch (ex) {
      setAuthError(err, ex.message || 'Sign in failed.');
      submit.disabled = false;
      submit.querySelector('span').textContent = 'Sign in';
    }
  });
  const card = h('div', { className: 'auth-card' },
    h('div', { className: 'auth-logo-symbol' }, h('img', { src: '/static/symbol.svg', alt: '' })),
    h('h1', { className: 'auth-title' }, 'Sign in to BDrive'),
    h('p', { className: 'auth-sub' }, 'Access your files, shared folders and links from this self-hosted drive.'),
    form,
    next && next.startsWith('/s/') ? h('p', { className: 'share-note', style: { 'text-align': 'center', 'margin-top': '14px' } }, h('a', { href: '/' }, '← Back')) : null,
  );
  const page = h('div', { className: 'auth-page' }, authTop(), h('div', { className: 'auth-main' }, card), h('div', { className: 'auth-foot' }, 'BDrive · Self-hosted cloud storage built with Blood'));
  root.appendChild(page);
  setTimeout(() => emailInput.focus(), 40);
}

function renderFatal(err) {
  clear(root);
  const card = h('div', { className: 'auth-card' },
    h('div', { className: 'auth-logo-symbol' }, h('img', { src: '/static/symbol.svg', alt: '' })),
    h('h1', { className: 'auth-title' }, 'BDrive is unavailable'),
    h('p', { className: 'auth-sub' }, err?.message || 'The server could not be reached. Check that the BDrive service is running and try again.'),
    h('button', { className: 'btn btn-primary btn-lg btn-block', type: 'button', onclick: () => boot() }, icon('refresh', 18), 'Try again'),
  );
  root.appendChild(h('div', { className: 'auth-page' }, authTop(), h('div', { className: 'auth-main' }, card), h('div', { className: 'auth-foot' }, 'BDrive · Self-hosted cloud storage built with Blood')));
}
