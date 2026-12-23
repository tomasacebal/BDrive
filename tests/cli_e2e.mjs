#!/usr/bin/env node
// End-to-end tests for the native `bdrive` CLI: setup, config files, serve and first login.
// Usage: node tests/cli_e2e.mjs [--binary build/bdrive.exe]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const bi = args.indexOf('--binary');
const binary = resolve(ROOT, bi >= 0 && args[bi + 1] ? args[bi + 1] : (process.platform === 'win32' ? 'build/bdrive.exe' : 'build/bdrive'));
const webDir = join(ROOT, 'web');
if (!existsSync(binary)) { console.error(`Binary not found: ${binary}`); process.exit(2); }

let passed = 0; let failed = 0; const failures = [];
function ok(cond, name, extra = '') {
  if (cond) { passed += 1; console.log(`PASS ${name}`); return; }
  failed += 1; failures.push(name); console.log(`FAIL ${name}${extra ? ` — ${extra}` : ''}`);
}
function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function runCli(cliArgs, cwd = ROOT, env = null) {
  const cleanEnv = { ...process.env };
  for (const key of Object.keys(cleanEnv)) if (key.startsWith('BDRIVE_')) delete cleanEnv[key];
  const r = spawnSync(binary, cliArgs, { cwd, env: env || cleanEnv, encoding: 'utf8', timeout: 30000 });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
async function waitHealth(base, proc, stderrBuf) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`server exited ${proc.exitCode}: ${stderrBuf()}`);
    try { const r = await fetch(base + '/api/health'); if (r.ok) return; } catch { /* retry */ }
    await sleep(120);
  }
  throw new Error(`server not healthy: ${stderrBuf()}`);
}
async function api(base, method, path, { json, body, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  if (method !== 'GET') h['X-BDrive-Request'] = '1';
  let payload = body;
  if (json !== undefined) { payload = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
  const res = await fetch(base + path, { method, headers: h, body: payload });
  const setCookie = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const session = setCookie.map((s) => s.split(';')[0]).find((s) => s.startsWith('bdrive_session='));
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json().catch(() => null) : await res.text().catch(() => '');
  return { status: res.status, data, cookie: session || cookie, headers: res.headers };
}
function cleanBaseEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('BDRIVE_')) delete env[key];
  return env;
}

async function main() {
  console.log('== CLI help/version and validation ==');
  let r = runCli(['version']);
  ok(r.status === 0 && r.stdout.includes('bdrive 0.1.0'), 'version command', JSON.stringify(r));
  r = runCli(['help']);
  ok(r.status === 0 && r.stdout.includes('bdrive setup') && r.stdout.includes('--tunnel'), 'help command prints setup/serve options');
  r = runCli(['nope']);
  ok(r.status === 1 && r.stderr.includes('unknown command'), 'unknown command exits non-zero');
  r = runCli(['setup', '--port', '70000']);
  ok(r.status === 1 && r.stderr.includes('Port must be'), 'invalid port rejected');
  r = runCli(['setup', '--tunnel', 'cloudflare']);
  ok(r.status === 1 && r.stderr.includes('requires --url'), 'cloudflare tunnel without URL rejected');
  r = runCli(['setup', '--tunnel', 'cloudflare', '--url', 'http://drive.example.com']);
  ok(r.status === 1 && r.stderr.includes('https://'), 'cloudflare tunnel with non-HTTPS URL rejected');
  r = runCli(['setup', '--tunnel', 'bogus']);
  ok(r.status === 1 && r.stderr.includes('Tunnel must be'), 'invalid tunnel value rejected');

  console.log('\n== Cloudflare setup profile with JSON output and config auto-load ==');
  const tmp1 = mkdtempSync(join(tmpdir(), 'bdrive-cli-cf-'));
  const envFile1 = join(tmp1, 'bdrive.env');
  const cfFile1 = join(tmp1, 'cloudflared.yml');
  const data1 = join(tmp1, 'data');
  const port1 = await freePort();
  const portOverride = await freePort();
  try {
    const jsonSetup = runCli(['setup', '--port', String(port1), '--data-dir', data1, '--web-dir', webDir,
      '--url', 'https://drive.example.com', '--tunnel', 'cloudflare', '--name', 'CLI Admin', '--email', 'cli-admin@example.com',
      '--env-file', envFile1, '--cloudflared-config', cfFile1, '--json']);
    ok(jsonSetup.status === 0, 'setup cloudflare exits 0', jsonSetup.stderr);
    const info = JSON.parse(jsonSetup.stdout.trim().split('\n').at(-1));
    ok(info.ok === true && info.tunnel === 'cloudflare' && info.deployment_mode === 'cloudflare' && info.cookie_secure === true
      && info.admin.email === 'cli-admin@example.com' && info.admin.password_generated === true
      && /[A-Za-z]/.test(info.admin.password) && /\d/.test(info.admin.password) && info.admin.password.length >= 10,
      'setup JSON includes generated strong password and profile', JSON.stringify(info).slice(0, 300));
    const envText = readFileSync(envFile1, 'utf8');
    ok(envText.includes(`BDRIVE_PORT=${port1}`) && envText.includes('BDRIVE_DEPLOYMENT_MODE=cloudflare')
      && envText.includes('BDRIVE_TUNNEL_MODE=cloudflare') && envText.includes('BDRIVE_PUBLIC_URL=https://drive.example.com')
      && envText.includes('BDRIVE_COOKIE_SECURE=true') && envText.includes(`BDRIVE_DATA_DIR=${data1}`)
      && !envText.includes(info.admin.password), 'env file contains config but not the admin password');
    const cfText = readFileSync(cfFile1, 'utf8');
    ok(cfText.includes('hostname: drive.example.com') && cfText.includes(`service: http://127.0.0.1:${port1}`), 'cloudflared ingress generated with hostname and loopback port');

    // Serve with --config and override port via CLI flag; config profile must load.
    const stderr = [];
    const child = spawn(binary, ['serve', '--config', envFile1, '--port', String(portOverride)], { cwd: tmp1, env: cleanBaseEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', (d) => stderr.push(d.toString()));
    try {
      const base = `http://127.0.0.1:${portOverride}`;
      await waitHealth(base, child, () => stderr.join(''));
      const login = await api(base, 'POST', '/api/login', { json: { email: 'cli-admin@example.com', password: info.admin.password } });
      ok(login.status === 200 && login.cookie, 'cloudflare profile: login via setup-generated password');
      const settings = await api(base, 'GET', '/api/settings', { cookie: login.cookie });
      ok(settings.status === 200 && settings.data.deployment_mode === 'cloudflare' && settings.data.upload_chunk_bytes === 524288
        && settings.data.public_url === 'https://drive.example.com' && settings.data.tunnel_mode === 'cloudflare' && settings.data.can_manage === true,
        'cloudflare profile: env config loaded and CLI port override honored', JSON.stringify(settings.data));
      const setCookie = login.headers.get('set-cookie') || '';
      ok(setCookie.includes('Secure'), 'cloudflare https public URL sets Secure cookie');
      const folder = await api(base, 'POST', '/api/folders', { cookie: login.cookie, json: { name: 'cli-check' } });
      ok(folder.status === 201, 'cloudflare profile: authenticated API works');
    } finally { try { child.kill(); } catch { /* ignore */ } await sleep(200); }

    // Second setup on same data dir must refuse and not rewrite password/config.
    const before = readFileSync(envFile1, 'utf8');
    const second = runCli(['setup', '--port', String(port1), '--data-dir', data1, '--web-dir', webDir, '--url', 'https://drive.example.com', '--tunnel', 'cloudflare', '--env-file', envFile1, '--cloudflared-config', cfFile1, '--json', '--force']);
    ok(second.status !== 0 && second.stderr.includes('already initialized'), 'second setup on initialized data dir refused', `${second.status} ${second.stderr}`);
    ok(readFileSync(envFile1, 'utf8') === before, 'refused setup leaves existing config untouched');

    const noForce = runCli(['setup', '--port', String(port1), '--data-dir', join(tmp1, 'other'), '--web-dir', webDir, '--env-file', envFile1, '--json']);
    ok(noForce.status !== 0 && noForce.stderr.includes('already exists'), 'existing env file refuses overwrite without --force', noForce.stderr);
  } finally { rmSync(tmp1, { recursive: true, force: true }); }

  console.log('\n== Standard setup via text output and auto-loaded ./bdrive.env ==');
  const tmp2 = mkdtempSync(join(tmpdir(), 'bdrive-cli-std-'));
  const data2 = join(tmp2, 'data');
  const port2 = await freePort();
  const envFile2 = join(tmp2, 'bdrive.env');
  try {
    const setup = runCli(['setup', '--port', String(port2), '--host', '127.0.0.1', '--data-dir', data2, '--web-dir', webDir,
      '--url', `http://127.0.0.1:${port2}`, '--tunnel', 'none', '--name', 'Std Admin', '--email', 'std@example.com',
      '--password', 'KnownPass123', '--env-file', envFile2], tmp2);
    ok(setup.status === 0 && setup.stdout.includes('BDrive setup complete') && setup.stdout.includes('KnownPass123')
      && setup.stdout.includes('bdrive serve --config'), 'setup standard prints human summary', `${setup.stdout} ${setup.stderr}`);
    ok(!existsSync(join(tmp2, 'cloudflared-config.yml')), 'standard setup does not write cloudflared config');
    const envText = readFileSync(envFile2, 'utf8');
    ok(envText.includes('BDRIVE_DEPLOYMENT_MODE=standard') && envText.includes('BDRIVE_TUNNEL_MODE=none')
      && envText.includes('BDRIVE_COOKIE_SECURE=false'), 'standard env file has standard profile');

    // Auto-load ./bdrive.env from cwd with no arguments/env vars.
    const stderr = [];
    const child = spawn(binary, [], { cwd: tmp2, env: cleanBaseEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', (d) => stderr.push(d.toString()));
    try {
      const base = `http://127.0.0.1:${port2}`;
      await waitHealth(base, child, () => stderr.join(''));
      const login = await api(base, 'POST', '/api/login', { json: { email: 'std@example.com', password: 'KnownPass123' } });
      ok(login.status === 200 && login.cookie, 'auto-loaded config: login with explicit password');
      const settings = await api(base, 'GET', '/api/settings', { cookie: login.cookie });
      ok(settings.status === 200 && settings.data.deployment_mode === 'standard' && settings.data.tunnel_mode === 'none'
        && settings.data.public_url === `http://127.0.0.1:${port2}` && settings.data.can_manage === true,
        'auto-loaded ./bdrive.env config applied', JSON.stringify(settings.data));
      const cookieText = login.headers.get('set-cookie') || '';
      ok(!cookieText.includes('Secure'), 'standard http public URL does not force Secure cookie');
    } finally { try { child.kill(); } catch { /* ignore */ } await sleep(200); }

    const helpFlag = runCli(['serve', '--help'], tmp2);
    ok(helpFlag.status === 0 && helpFlag.stdout.includes('Serve options'), 'serve --help exits 0');
    const unknownServe = runCli(['serve', '--bogus'], tmp2);
    ok(unknownServe.status === 1 && unknownServe.stderr.includes('Unknown serve option'), 'unknown serve option rejected');
  } finally { rmSync(tmp2, { recursive: true, force: true }); }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) console.log('Failed:', failures.join(', '));
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => { console.error(err); process.exit(2); });
