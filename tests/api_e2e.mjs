// End-to-end REST API test for a fresh BDrive instance.
// Usage: node tests/api_e2e.mjs http://127.0.0.1:8080
// The target must be a brand-new instance (first-run setup not completed).

const BASE = (process.argv[2] || process.env.BDRIVE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const results = [];
let failed = 0;

function ok(cond, name, extra = '') {
  if (cond) { results.push(`PASS ${name}`); return; }
  failed += 1;
  results.push(`FAIL ${name}${extra ? ` — ${extra}` : ''}`);
}
function section(name) { results.push(`\n== ${name} ==`); }

function makeClient(cookie = '') {
  const client = {
    cookie,
    async raw(method, path, { json, body, headers = {}, csrf = true, cookie: useCookie = true } = {}) {
      const h = { ...headers };
      if (useCookie && client.cookie) h.Cookie = client.cookie;
      if (csrf && method !== 'GET' && method !== 'HEAD') h['X-BDrive-Request'] = '1';
      let payload = body;
      if (json !== undefined) { payload = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
      const res = await fetch(BASE + path, { method, headers: h, body: payload, redirect: 'manual' });
      const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      for (const sc of setCookies) {
        const pair = sc.split(';')[0];
        if (pair.startsWith('bdrive_session=')) client.cookie = pair.endsWith('=') ? '' : pair;
      }
      const ct = res.headers.get('content-type') || '';
      let data;
      let buf = null;
      if (ct.includes('application/json')) data = await res.json();
      else {
        buf = Buffer.from(await res.arrayBuffer());
        data = ct.startsWith('text/') ? buf.toString('utf8') : buf;
      }
      return { status: res.status, headers: res.headers, data, buf };
    },
    get(path, opts = {}) { return client.raw('GET', path, opts); },
    post(path, json, opts = {}) { return client.raw('POST', path, { json, ...opts }); },
    put(path, body, opts = {}) { return client.raw('PUT', path, { body, ...opts }); },
    patch(path, json, opts = {}) { return client.raw('PATCH', path, { json, ...opts }); },
    del(path, opts = {}) { return client.raw('DELETE', path, opts); },
    async login(email, password) {
      const r = await client.post('/api/login', { email, password });
      if (r.status !== 200) throw new Error(`login failed for ${email}: ${r.status} ${JSON.stringify(r.data)}`);
      return r;
    },
    async upload({ name, content, parentId = null, fileId = null, csrf = true, cookie = true, shareToken = null }) {
      const headers = {};
      if (shareToken) headers['X-BDrive-Share-Token'] = shareToken;
      const initRes = await client.raw('POST', '/api/uploads', { json: { name, size: content.length, parent_id: parentId, file_id: fileId }, headers, csrf, cookie });
      if (initRes.status !== 201) return { stage: 'init', res: initRes };
      const init = initRes.data;
      let offset = 0;
      while (offset < content.length) {
        const end = Math.min(offset + init.chunk_size, content.length);
        const chunk = content.subarray(offset, end);
        const chunkRes = await client.raw('PUT', `/api/uploads/${init.upload_id}/chunk?offset=${offset}`, { body: chunk, headers: { ...headers, 'Content-Type': 'application/octet-stream' }, csrf, cookie });
        if (chunkRes.status !== 200) return { stage: 'chunk', res: chunkRes };
        offset = chunkRes.data.received;
      }
      const compRes = await client.raw('POST', `/api/uploads/${init.upload_id}/complete`, { json: {}, headers, csrf, cookie });
      return { stage: 'complete', res: compRes, init };
    },
  };
  return client;
}

const admin = makeClient();
let anon = makeClient();
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const TEXT_V1 = Buffer.from('Hello BDrive\nVersion one content.\n', 'utf8');
const TEXT_V2 = Buffer.from('Hello BDrive\nVersion two content with more words.\n', 'utf8');

async function main() {
  section('Bootstrap & setup');
  let r = await anon.get('/api/bootstrap');
  ok(r.status === 200 && r.data.setup_required === true, 'fresh instance requires setup', JSON.stringify(r.data));
  r = await admin.post('/api/setup', { name: 'Admin User', email: 'admin@example.com', password: 'Password123' }, { csrf: false });
  ok(r.status === 403 && r.data?.error?.code === 'csrf_failed', 'mutation without CSRF marker is rejected', `${r.status} ${JSON.stringify(r.data)}`);
  r = await admin.post('/api/setup', { name: 'Admin User', email: 'admin@example.com', password: 'Password123' });
  ok(r.status === 201 && r.data.user.role === 'admin' && admin.cookie.startsWith('bdrive_session='), 'first-run setup creates admin and session', `${r.status} ${JSON.stringify(r.data)}`);
  r = await admin.post('/api/setup', { name: 'Second', email: 'second@example.com', password: 'Password123' });
  ok(r.status === 409, 'setup cannot run twice', String(r.status));
  r = await admin.get('/api/bootstrap');
  ok(r.status === 200 && r.data.setup_required === false && r.data.user.email === 'admin@example.com', 'bootstrap returns signed-in user');
  r = await admin.post('/api/logout', {}, { csrf: false, headers: { Origin: 'http://evil.example' } });
  ok(r.status === 403, 'cross-origin mutation blocked', `${r.status}`);
  r = await admin.get('/api/me');
  ok(r.status === 200 && r.data.user.name === 'Admin User', 'GET /api/me works with cookie');

  section('Folders, uploads, content and ranges');
  r = await admin.post('/api/folders', { name: 'Docs' });
  ok(r.status === 201 && r.data.kind === 'folder', 'create folder at root', `${r.status}`);
  const docs = r.data;
  r = await admin.post('/api/folders', { name: 'Sub', parent_id: docs.id });
  ok(r.status === 201 && r.data.parent_id === docs.id, 'create nested folder');
  const sub = r.data;
  r = await admin.post('/api/folders', { name: 'bad/name' });
  ok(r.status === 400, 'invalid folder name rejected');
  r = await admin.post('/api/folders', { name: 'Docs' });
  ok(r.status === 201, 'duplicate folder names are allowed');

  let up = await admin.upload({ name: 'hello.txt', content: TEXT_V1, parentId: docs.id });
  ok(up.res.status === 201 && up.res.data.version_no === 1, 'chunked upload creates file version 1', `${up.res.status} ${JSON.stringify(up.res.data)}`);
  const hello = up.res.data.item;
  ok(hello.size === TEXT_V1.length && hello.version_count === 1 && hello.role === 'owner', 'uploaded metadata is correct');
  up = await admin.upload({ name: 'pixel.png', content: PNG_1X1, parentId: docs.id });
  ok(up.res.status === 201 && up.res.data.item.preview_kind === 'image', 'image classification by extension');
  const png = up.res.data.item;
  up = await admin.upload({ name: 'empty.txt', content: Buffer.alloc(0), parentId: docs.id });
  ok(up.res.status === 201 && up.res.data.item.size === 0, 'zero-byte upload works', `${up.res.status} ${JSON.stringify(up.res.data)}`);
  const emptyFile = up.res.data.item;
  r = await admin.post('/api/uploads', { name: 'bad.txt', size: -1 });
  ok(r.status === 400, 'negative upload size rejected');

  r = await admin.get(`/api/files?parent_id=${docs.id}`);
  ok(r.status === 200 && r.data.items.length === 4 && r.data.parent.id === docs.id && r.data.breadcrumbs.at(-1).id === docs.id, 'list children with breadcrumbs', JSON.stringify(r.data).slice(0, 200));
  r = await admin.get('/api/files?view=my');
  ok(r.status === 200 && r.data.items.some((f) => f.id === docs.id), 'My Drive root lists folder');

  r = await admin.get(`/api/files/${hello.id}/content?offset=0&limit=5`);
  ok(r.status === 206 && Buffer.from(r.buf).toString() === 'Hello' && r.headers.get('content-range') === `bytes 0-4/${TEXT_V1.length}`, 'chunked content returns partial 206 with Content-Range', `${r.status} ${r.headers.get('content-range')}`);
  r = await admin.get(`/api/files/${png.id}/content`);
  ok(r.status === 200 && r.buf.equals(PNG_1X1) && r.headers.get('content-type') === 'image/png', 'binary content round-trips exactly');
  r = await admin.get(`/api/files/${png.id}/content`, { headers: { Range: 'bytes=0-9' } });
  ok(r.status === 206 && r.buf.length === 10 && r.buf.equals(PNG_1X1.subarray(0, 10)), 'HTTP Range request supported');
  r = await admin.get(`/api/files/${png.id}/content`, { headers: { Range: 'bytes=999999-' } });
  ok(r.status === 416, 'unsatisfiable range returns 416');
  r = await admin.get(`/api/files/${emptyFile.id}/content?offset=0&limit=10`);
  ok(r.status === 200 && r.buf.length === 0, 'zero-byte content returns empty body');

  section('Versions, text editing, rename, star, copy, move');
  up = await admin.upload({ name: 'ignored-name.txt', content: TEXT_V2, fileId: hello.id });
  ok(up.res.status === 201 && up.res.data.version_no === 2 && up.res.data.item.name === 'hello.txt', 'replace upload creates version 2 and keeps name', `${up.res.status} ${JSON.stringify(up.res.data)}`);
  r = await admin.get(`/api/files/${hello.id}/versions`);
  ok(r.status === 200 && r.data.items.length === 2 && r.data.items[0].is_current && r.data.items[1].version_no === 1, 'version list ordered newest first');
  const v1 = r.data.items.find((v) => v.version_no === 1);
  const v2 = r.data.items.find((v) => v.version_no === 2);
  r = await admin.get(`/api/files/${hello.id}/content?offset=0&limit=1000&version_id=${v1.id}`);
  ok(r.status === 200 && r.buf.equals(TEXT_V1), 'old version content is downloadable');
  r = await admin.post(`/api/files/${hello.id}/versions/${v1.id}/restore`, {});
  ok(r.status === 200 && r.data.version_count === 3, 'restoring version creates version 3');
  r = await admin.get(`/api/files/${hello.id}/content?offset=0&limit=1000`);
  ok(r.status === 200 && r.buf.length === TEXT_V1.length, 'restored content matches version 1');
  r = await admin.post(`/api/files/${hello.id}/text`, { content: 'Edited in browser' });
  ok(r.status === 200 && r.data.version_no === 4 && r.data.item.size === 17, 'text edit creates a new version', JSON.stringify(r.data));
  r = await admin.get(`/api/files/${hello.id}/content?offset=0&limit=100`);
  ok(r.status === 200 && r.buf.toString() === 'Edited in browser', 'edited text is stored');

  r = await admin.post(`/api/files/${hello.id}/star`, { starred: true });
  ok(r.status === 200 && r.data.starred === true, 'star file');
  r = await admin.get('/api/files?view=starred');
  ok(r.status === 200 && r.data.items.length === 1 && r.data.items[0].id === hello.id, 'starred view lists file');
  r = await admin.get('/api/files?view=recent');
  ok(r.status === 200 && r.data.items.some((f) => f.id === hello.id), 'recent view lists accessed file');
  r = await admin.post(`/api/files/${hello.id}/rename`, { name: 'renamed.md' });
  ok(r.status === 200 && r.data.name === 'renamed.md' && r.data.mime === 'text/markdown', 'rename updates name and mime');
  r = await admin.post(`/api/files/${hello.id}/copy`, { parent_id: sub.id });
  ok(r.status === 201 && r.data.name === 'Copy of renamed.md' && r.data.parent_id === sub.id && r.data.version_count === 1, 'copy creates independent file in destination', `${r.status} ${JSON.stringify(r.data)}`);
  const copied = r.data;
  r = await admin.post(`/api/files/${copied.id}/move`, { parent_id: docs.id });
  ok(r.status === 200 && r.data.parent_id === docs.id, 'move file to another folder');
  r = await admin.post(`/api/files/${docs.id}/move`, { parent_id: sub.id });
  ok(r.status === 400, 'moving folder into its own descendant rejected');
  r = await admin.get('/api/folders');
  ok(r.status === 200 && r.data.items.some((f) => f.id === docs.id) && r.data.items.some((f) => f.id === sub.id), 'editable folders endpoint lists folders');
  r = await admin.post(`/api/files/${docs.id}/copy`, {});
  ok(r.status === 201 && r.data.kind === 'folder' && r.data.name.startsWith('Copy of Docs'), 'folder copy works');
  const docsCopy = r.data;
  r = await admin.get(`/api/files?parent_id=${docsCopy.id}`);
  ok(r.status === 200 && r.data.items.length === 5, 'copied folder contains copied children', `${r.status} ${r.data.items?.length}`);
  r = await admin.del(`/api/files/${docsCopy.id}`);
  ok(r.status === 400, 'permanent delete requires trash first');

  section('Sharing, ACL and roles');
  r = await admin.get('/api/users/directory');
  ok(r.status === 200 && r.data.items.length === 1, 'directory lists enabled users');
  r = await admin.post('/api/users', { name: 'Bob Viewer', email: 'bob@example.com', password: 'Password456', role: 'user', quota_bytes: 2 * 1024 * 1024 });
  ok(r.status === 201 && r.data.role === 'user' && r.data.quota_bytes === 2097152, 'admin creates user with quota', `${r.status} ${JSON.stringify(r.data)}`);
  const bobUser = r.data;
  const bob = makeClient();
  r = await bob.post('/api/login', { email: 'bob@example.com', password: 'wrong-password' });
  ok(r.status === 401, 'wrong password rejected');
  r = await bob.login('bob@example.com', 'Password456');
  ok(r.status === 200 && r.data.quota.limit === 2097152, 'created user can sign in');
  r = await bob.get(`/api/files/${hello.id}`);
  ok(r.status === 403, 'unshared file is hidden from other users', String(r.status));
  r = await bob.get('/api/users');
  ok(r.status === 403, 'non-admin cannot list users');
  r = await bob.get('/api/files?view=shared');
  ok(r.status === 200 && r.data.items.length === 0, 'shared view starts empty for Bob');

  r = await admin.post(`/api/files/${docs.id}/shares`, { email: 'bob@example.com', role: 'viewer' });
  ok(r.status === 200 && r.data.shares.length === 1 && r.data.shares[0].email === 'bob@example.com' && r.data.shares[0].role === 'viewer', 'share folder with user as viewer');
  const shareId = r.data.shares[0].id;
  r = await bob.get('/api/files?view=shared');
  ok(r.status === 200 && r.data.items.some((f) => f.id === docs.id) && !r.data.items.some((f) => f.id === hello.id), 'shared view shows direct folder share only');
  r = await bob.get(`/api/files?parent_id=${docs.id}`);
  ok(r.status === 200 && r.data.items.some((f) => f.id === hello.id) && r.data.parent.role === 'viewer', 'shared folder children visible with inherited viewer role');
  r = await bob.get(`/api/files/${hello.id}/content?offset=0&limit=100`);
  ok(r.status === 200, 'viewer can download shared content');
  r = await bob.post(`/api/files/${hello.id}/rename`, { name: 'hacked.md' });
  ok(r.status === 403, 'viewer cannot rename');
  r = await bob.post(`/api/files/${hello.id}/text`, { content: 'hacked' });
  ok(r.status === 403, 'viewer cannot edit text');
  r = await bob.post(`/api/files/${docs.id}/shares`, { email: 'bob@example.com', role: 'admin' });
  ok(r.status === 403, 'viewer cannot change sharing');
  r = await bob.post('/api/folders', { name: 'Bob folder', parent_id: docs.id });
  ok(r.status === 403, 'viewer cannot create folders in shared folder');

  r = await admin.patch(`/api/shares/${shareId}`, { role: 'editor' });
  ok(r.status === 200 && r.data.shares[0].role === 'editor', 'owner updates share role to editor');
  r = await bob.post(`/api/folders`, { name: 'Bob uploads', parent_id: docs.id });
  ok(r.status === 201 && r.data.owner_id === bobUser.id, 'editor creates folder charged to themselves', `${r.status} ${JSON.stringify(r.data)}`);
  const bobFolder = r.data;
  r = await bob.post(`/api/files/${sub.id}/rename`, { name: 'Sub renamed' });
  ok(r.status === 200 && r.data.name === 'Sub renamed', 'editor can rename inside shared folder');
  r = await bob.post(`/api/files/${docs.id}/trash`, {});
  ok(r.status === 403, 'editor cannot trash shared folder');
  r = await admin.get(`/api/files?parent_id=${bobFolder.id}`);
  ok(r.status === 200, 'folder owner can list children of folder created by editor');
  r = await admin.post(`/api/files/${bobFolder.id}/trash`, {});
  ok(r.status === 200, 'folder owner has admin control over descendant items', String(r.status));
  r = await admin.post(`/api/files/${bobFolder.id}/restore`, {});
  ok(r.status === 200, 'folder owner can restore a trashed descendant');
  r = await admin.post(`/api/files/${bobFolder.id}/trash`, {});
  r = await bob.post(`/api/files/${bobFolder.id}/restore`, {});
  ok(r.status === 200 && r.data.parent_id === docs.id, 'file owner can restore their own trashed item');
  up = await bob.upload({ name: 'bob-shared-note.txt', content: Buffer.from('shared note from bob'), parentId: docs.id });
  ok(up.res.status === 201 && up.res.data.item.owner_id === bobUser.id && up.res.data.item.parent_id === docs.id, 'editor upload into shared folder is owned by editor');
  const bobShared = up.res.data.item;
  r = await admin.get(`/api/search?q=bob-shared-note&owner=others`);
  ok(r.status === 200 && r.data.items.length === 1 && r.data.items[0].id === bobShared.id, 'search finds editor-uploaded file inside own shared folder', JSON.stringify(r.data).slice(0, 200));
  r = await admin.get('/api/files?parent_id=' + docs.id);
  ok(r.status === 200 && r.data.items.some((f) => f.id === bobShared.id), 'folder owner lists editor-uploaded child');

  section('Share links (public, restricted, editor, revocation)');
  r = await admin.post(`/api/files/${hello.id}/link`, { access: 'public', role: 'viewer' });
  ok(r.status === 200 && r.data.link?.token && r.data.link.access === 'public', 'create public viewer link');
  const fileLink = r.data.link.token;
  r = await anon.get(`/api/public/links/${fileLink}`);
  ok(r.status === 200 && r.data.requires_auth === false && r.data.root.id === hello.id && r.data.role === 'viewer', 'anonymous visitor resolves public link');
  r = await anon.get(`/api/files/${hello.id}/content?offset=0&limit=100&share_token=${fileLink}`);
  ok(r.status === 200 && r.buf.toString() === 'Edited in browser', 'anonymous link holder downloads file via share token');
  r = await anon.post('/api/setup', { name: 'x', email: 'x@y.z', password: 'Password123' });
  ok(r.status === 409, 'share tokens do not grant admin/setup access');
  r = await anon.post('/api/folders', { name: 'Anon folder', parent_id: docs.id }, { csrf: false, headers: { 'X-BDrive-Share-Token': fileLink } });
  ok(r.status === 403, 'mutation with link still requires CSRF marker');
  r = await admin.get(`/api/files/${hello.id}/shares`);
  ok(r.status === 200 && r.data.link.token === fileLink, 'owner can read link settings');
  r = await admin.post(`/api/files/${docs.id}/link`, { access: 'public', role: 'editor' });
  ok(r.status === 200 && r.data.link.role === 'editor', 'create public editor folder link');
  const folderLink = r.data.link.token;
  r = await anon.get(`/api/public/links/${folderLink}`);
  ok(r.status === 200 && r.data.root.id === docs.id && r.data.items.length >= 4, 'folder link lists children', `${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
  r = await anon.get(`/api/public/links/${folderLink}?folder_id=${sub.id}`);
  ok(r.status === 200 && r.data.parent_id === sub.id, 'folder link browses nested folder');
  r = await anon.post('/api/uploads', { name: 'anon guest.txt', size: 5, parent_id: docs.id }, { headers: { 'X-BDrive-Share-Token': folderLink } });
  ok(r.status === 201, 'anonymous editor link can start an upload', `${r.status} ${JSON.stringify(r.data)}`);
  if (r.status === 201) {
    const anonUp = r.data;
    r = await anon.put(`/api/uploads/${anonUp.upload_id}/chunk?offset=0`, Buffer.from('guest'), { headers: { 'X-BDrive-Share-Token': folderLink, 'Content-Type': 'application/octet-stream' } });
    ok(r.status === 200 && r.data.received === 5, 'anonymous editor link uploads chunk');
    r = await anon.post(`/api/uploads/${anonUp.upload_id}/complete`, {}, { headers: { 'X-BDrive-Share-Token': folderLink } });
    ok(r.status === 201 && r.data.item.name === 'anon guest.txt' && r.data.item.owner_id === 1, 'anonymous editor upload owned by link owner', `${r.status} ${JSON.stringify(r.data)}`);
    var anonGuestId = r.data?.item?.id;
  }
  r = await anon.post('/api/folders', { name: 'Guest folder', parent_id: docs.id }, { headers: { 'X-BDrive-Share-Token': folderLink } });
  ok(r.status === 201, 'anonymous editor link creates folder inside shared folder');
  r = await anon.post('/api/folders', { name: 'Escape folder' }, { headers: { 'X-BDrive-Share-Token': folderLink } });
  ok(r.status === 401 || r.status === 403, 'link editor cannot create folders in My Drive root', String(r.status));
  up = await admin.upload({ name: 'outside-link.txt', content: Buffer.from('outside'), parentId: null });
  ok(up.res.status === 201, 'upload root file outside the linked folder');
  const outsideLink = up.res.data.item;
  r = await anon.post(`/api/files/${outsideLink.id}/rename`, { name: 'pwned.txt' }, { headers: { 'X-BDrive-Share-Token': folderLink } });
  ok(r.status === 403, 'public folder link cannot edit a root file outside its folder', `${r.status} ${JSON.stringify(r.data)}`);
  r = await admin.get(`/api/files?parent_id=${docs.id}`);
  ok(r.status === 200 && r.data.items.some((f) => f.name === 'renamed.md'), 'link edits inside the linked folder are allowed', JSON.stringify(r.data.items.map((f) => f.name)));
  if (anonGuestId) {
    r = await admin.get('/api/files?view=recent');
    ok(r.status === 200, 'owner reads recent after guest upload');
  }
  r = await admin.del(`/api/files/${docs.id}/link`);
  ok(r.status === 200 && r.data.link === null, 'revoke folder link');
  r = await anon.get(`/api/public/links/${folderLink}`);
  ok(r.status === 404, 'revoked link returns 404');
  r = await admin.post(`/api/files/${docs.id}/link`, { access: 'restricted', role: 'viewer' });
  ok(r.status === 200 && r.data.link.access === 'restricted', 'create restricted link');
  const restricted = r.data.link.token;
  r = await anon.get(`/api/public/links/${restricted}`);
  ok(r.status === 200 && r.data.requires_auth === true && r.data.root === null, 'restricted link prompts anonymous visitor to sign in');
  r = await bob.get(`/api/public/links/${restricted}`);
  ok(r.status === 200 && r.data.requires_auth === false && r.data.root.id === docs.id, 'signed-in user opens restricted link');
  r = await admin.patch('/api/shares/999999', { role: 'viewer' });
  ok(r.status === 404, 'unknown share returns 404');

  section('Trash lifecycle and quota');
  r = await admin.post(`/api/files/${hello.id}/trash`, {});
  ok(r.status === 200 && r.data.trashed === true, 'move file to trash');
  r = await admin.get('/api/files?view=trash');
  ok(r.status === 200 && r.data.items.some((f) => f.id === hello.id), 'trash view lists trashed file');
  r = await bob.get(`/api/files/${hello.id}`);
  ok(r.status === 403 || r.status === 404, 'trashed shared file is hidden from others');
  r = await admin.post(`/api/files/${hello.id}/restore`, {});
  ok(r.status === 200 && r.data.trashed === false && r.data.parent_id === docs.id, 'restore returns file to its folder');
  r = await admin.post(`/api/files/${hello.id}/trash`, {});
  r = await admin.del(`/api/files/${hello.id}`);
  ok(r.status === 204, 'permanent delete after trash');
  r = await admin.get(`/api/files/${hello.id}`);
  ok(r.status === 404, 'permanently deleted file is gone');
  r = await admin.get('/api/me');
  const usedAfter = r.data.quota.used;

  r = await bob.post('/api/uploads', { name: 'too-big.bin', size: 3 * 1024 * 1024 });
  ok(r.status === 413 && r.data.error.code === 'quota_exceeded', 'upload over quota rejected with 413', `${r.status} ${JSON.stringify(r.data)}`);
  r = await admin.patch(`/api/users/${bobUser.id}`, { quota_bytes: 1024 * 1024 });
  ok(r.status === 200 && r.data.quota_bytes === 1048576, 'admin lowers quota to 1 MB');
  const bobPayload = Buffer.alloc(600000, 0x41);
  up = await bob.upload({ name: 'bob-big.txt', content: bobPayload });
  ok(up.res.status === 201, 'upload within remaining quota succeeds', `${up.res.status} ${JSON.stringify(up.res.data)}`);
  const bobBig = up.res.data.item;
  r = await bob.post(`/api/files/${bobBig.id}/copy`, {});
  ok(r.status === 413 && r.data.error.code === 'quota_exceeded', 'copy beyond remaining quota rejected with 413', `${r.status} ${JSON.stringify(r.data)}`);
  r = await bob.post(`/api/files/${bobBig.id}/text`, { content: 'x'.repeat(500000) });
  ok(r.status === 413 && r.data.error.code === 'quota_exceeded', 'text edit beyond remaining quota rejected');
  r = await admin.patch(`/api/users/${bobUser.id}`, { quota_bytes: 1024 * 1024 * 10, role: 'user' });
  ok(r.status === 200 && r.data.quota_bytes === 10485760, 'admin updates quota');

  section('Search, archive, activity and admin');
  r = await admin.get('/api/search?type=image');
  ok(r.status === 200 && r.data.items.some((f) => f.id === png.id) && r.data.items.every((f) => f.preview_kind === 'image'), 'search filters by type');
  up = await admin.upload({ name: 'find-me-unique-123.txt', content: Buffer.from('searchable'), parentId: docs.id });
  const searchable = up.res.data.item;
  r = await admin.get('/api/search?q=find-me-unique');
  ok(r.status === 200 && r.data.items.length === 1 && r.data.items[0].id === searchable.id, 'search by name', JSON.stringify(r.data).slice(0, 200));
  r = await admin.get('/api/search?q=outside-link&trash=exclude');
  ok(r.status === 200 && r.data.items.some((f) => f.id === outsideLink.id), 'search matches root file');
  r = await admin.get('/api/search?q=bob-shared-note&owner=others');
  ok(r.status === 200 && r.data.items.some((f) => f.id === bobShared.id), 'search with owner filter finds shared file');
  r = await admin.get(`/api/files?view=trash`);
  ok(r.status === 200, 'trash listing after permanent delete');
  r = await admin.post(`/api/files/${docs.id}/archive`, {});
  ok(r.status === 201 && r.data.id && r.data.filename === 'Docs.zip' && r.data.size > 100, 'folder archive created', `${r.status} ${JSON.stringify(r.data)}`);
  if (r.status === 201) {
    const archive = r.data;
    let offset = 0; const parts = [];
    while (offset < archive.size) {
      const len = Math.min(2 * 1024 * 1024, archive.size - offset);
      const cr = await admin.get(`/api/archives/${archive.id}/content?offset=${offset}&limit=${len}`);
      if (cr.status !== 200 && cr.status !== 206) { ok(false, 'archive chunk download', String(cr.status)); break; }
      parts.push(cr.buf); offset += cr.buf.length;
      if (!cr.buf.length) break;
    }
    const zipBuf = Buffer.concat(parts);
    ok(zipBuf.length === archive.size && zipBuf[0] === 0x50 && zipBuf[1] === 0x4b, 'archive downloads with ZIP signature');
  }
  r = await bob.get(`/api/archives/not-a-real-archive/content`);
  ok(r.status === 404, 'archive ids are access controlled');
  r = await admin.get(`/api/files/${png.id}/activity`);
  ok(r.status === 200 && r.data.items.length > 0 && r.data.items.some((e) => e.action === 'uploaded'), 'file activity recorded');
  r = await admin.get('/api/activity');
  ok(r.status === 200 && r.data.items.length > 0, 'account activity feed works');
  r = await admin.get('/api/users');
  ok(r.status === 200 && r.data.items.length === 2, 'admin lists users with usage');
  r = await admin.get('/api/admin/overview');
  ok(r.status === 200 && r.data.users === 2 && r.data.files >= 4 && r.data.storage_used > 0, 'admin overview aggregates instance stats', JSON.stringify(r.data).slice(0, 200));
  r = await admin.patch(`/api/users/${bobUser.id}`, { disabled: true });
  ok(r.status === 200 && r.data.disabled === true, 'admin disables user');
  r = await bob.get('/api/me');
  ok(r.status === 401, 'disabled user session is rejected');
  r = await admin.patch(`/api/users/${bobUser.id}`, { disabled: false, role: 'admin' });
  ok(r.status === 200 && r.data.role === 'admin', 'admin re-enables and promotes user');
  r = await admin.del(`/api/users/${bobUser.id}`);
  ok(r.status === 204, 'admin deletes user');
  r = await admin.get('/api/users');
  ok(r.status === 200 && r.data.items.length === 1, 'only admin remains');
  r = await admin.del(`/api/users/${r.data.items[0].id}`);
  ok(r.status === 400, 'admin cannot delete own account');
  r = await admin.patch('/api/me', { name: 'Renamed Admin' });
  ok(r.status === 200 && r.data.user.name === 'Renamed Admin', 'self-service profile update');
  r = await admin.post('/api/logout', {});
  ok(r.status === 200, 'logout succeeds');
  r = await admin.get('/api/me');
  ok(r.status === 401, 'session invalid after logout');
  r = await admin.get('/api/health');
  ok(r.status === 200 && r.data.ok === true, 'health endpoint');

  const passed = results.filter((x) => x.startsWith('PASS')).length;
  for (const line of results) console.log(line);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => { console.error(err); process.exit(2); });
