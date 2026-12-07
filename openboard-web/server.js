// Plank — a small HTTP server: static frontend plus a JSON API.
// Run:  node --experimental-sqlite server.js   (or: npm start)
// Data: ./data/plank.sqlite, or set PLANK_STORE (OPENBOARD_* still accepted for migration).
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Store, ValidationError, NotFoundError } = require('./store');

// ---- .env loading (zero deps) ------------------------------------------------
// Reads `openboard-web/.env` then repo-root `.env` (first file wins).
// Docker Compose already injects these, this is for bare-metal `npm start`.
// Real environment variables always win over file values.
function loadDotEnv() {
  for (const file of [path.join(__dirname, '.env'), path.join(__dirname, '..', '.env')]) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); }
    catch { continue; }
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      let key = trimmed.slice(0, eq).trim();
      if (key.startsWith('export ')) key = key.slice(7).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] !== undefined) continue;
      let val = trimmed.slice(eq + 1).trim();
      if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
        val = val.slice(1, -1);
      } else {
        const hash = val.indexOf(' #');
        if (hash !== -1) val = val.slice(0, hash).trim();
      }
      process.env[key] = val;
    }
  }
}

loadDotEnv();

const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.PLANK_DATA || process.env.OPENBOARD_DATA || path.join(__dirname, 'data');
let STORE_PATH = process.env.PLANK_STORE || process.env.OPENBOARD_STORE || path.join(DATA_DIR, 'plank.sqlite');
// Migrate an existing OpenBoard data file in place instead of starting empty.
if (STORE_PATH.endsWith('plank.sqlite') && !fs.existsSync(STORE_PATH)) {
  const legacyPath = path.join(DATA_DIR, 'openboard.sqlite');
  if (fs.existsSync(legacyPath)) {
    STORE_PATH = legacyPath;
    console.log(`Migrating legacy data file: ${legacyPath}`);
  }
}

fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
const store = new Store(STORE_PATH);

// ---- default admin seed from env (.env) ------------------------------------
// Only when the DB has zero users. Afterwards the vars are ignored.
// Set ADMIN_USERNAME + ADMIN_PASSWORD (+ optional ADMIN_DISPLAY_NAME).
function seedAdminFromEnv() {
  const username = (process.env.ADMIN_USERNAME || '').trim();
  const password = process.env.ADMIN_PASSWORD || '';
  const displayName = (process.env.ADMIN_DISPLAY_NAME || '').trim() || username;
  if (!username && !password) return; // not configured — use the setup form
  if (store.userCount() !== 0) return; // DB already set up
  if (!username || !password) {
    console.error('ADMIN seed skipped: set both ADMIN_USERNAME and ADMIN_PASSWORD to seed the default admin.');
    return;
  }
  try {
    const user = store.createUser({ username, display_name: displayName, password, is_admin: true });
    console.log(`Seeded admin '${user.username}' from ADMIN_USERNAME.`);
  } catch (error) {
    console.error(`ADMIN seed failed: ${error.message || error} (fix .env and restart with an empty DB, or use the setup form)`);
  }
}

seedAdminFromEnv();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => {
      chunks.push(chunk);
      if (chunk.length > 25_000_000) reject(new Error('Body too large.'));
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// ---- cookies + auth helpers ----------------------------------------------

function parseCookies(req) {
  // Reads every cookie, so both plank_session and legacy mb_session are available.
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(value); }
    catch { out[key] = value; }
  }
  return out;
}

function sessionCookie(token, maxAge) {
  let cookie = `plank_session=${token}; HttpOnly; Path=/; SameSite=Lax`;
  if (maxAge !== undefined) cookie += `; Max-Age=${maxAge}`;
  if (process.env.COOKIE_SECURE === '1') cookie += '; Secure';
  return cookie;
}

function publicUser(user) {
  return {
    id: user.id, username: user.username, display_name: user.display_name,
    is_admin: !!user.is_admin,
  };
}

// Returns { token, user } for a valid, non-expired session of an active user.
function authenticate(req) {
  const cookies = parseCookies(req);
  const token = cookies.plank_session || cookies.mb_session; // mb_session is the legacy name
  if (!token) return null;
  const session = store.getSession(token);
  if (!session || !session.user || session.user.disabled) return null;
  return { token, user: publicUser(session.user) };
}

// ---- login rate limit (in-memory, per IP) --------------------------------

const LOGIN_WINDOW = 60_000;
const LOGIN_MAX = 10;
const loginAttempts = new Map();

function allowLogin(ip) {
  const at = Date.now();
  const recent = (loginAttempts.get(ip) || []).filter(t => at - t < LOGIN_WINDOW);
  if (recent.length >= LOGIN_MAX) {
    loginAttempts.set(ip, recent);
    return false;
  }
  recent.push(at);
  loginAttempts.set(ip, recent);
  return true;
}

// ---- first-user registration (count + insert in one transaction) ---------

function registerFirstUser(fields) {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    if (store.userCount() !== 0) {
      store.db.exec('ROLLBACK');
      return null;
    }
    const user = store.createUser({ ...fields, is_admin: true });
    store.db.exec('COMMIT');
    return user;
  } catch (error) {
    try { store.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw error;
  }
}

// ---- daily backup --------------------------------------------------------

function pad2(n) { return String(n).padStart(2, '0'); }

function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function backupOncePerDay() {
  const dir = path.join(DATA_DIR, 'backups');
  const file = path.join(dir, `plank-${localDate()}.json`);
  if (fs.existsSync(file)) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(store.exportAll(), null, 2));
  const files = fs.readdirSync(dir)
    .filter(name => /^(plank|openboard)-\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort();
  while (files.length > 7) {
    const oldest = files.shift();
    fs.unlinkSync(path.join(dir, oldest));
  }
}

try { backupOncePerDay(); }
catch (error) { console.error(`Backup failed: ${error.message || error}`); }

// ---- API -----------------------------------------------------------------

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...path]
  parts.shift();
  const method = req.method;
  const key = `${method} /${parts.join('/')}`;

  const noStore = url.pathname.startsWith('/api/auth/') || url.pathname === '/api/me'
    || url.pathname === '/api/users' || url.pathname.startsWith('/api/users/');
  const reply = (status, data, headers = {}) =>
    send(res, status, data, noStore ? { 'Cache-Control': 'no-store', ...headers } : headers);

  let body = {};
  if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
    const raw = await readBody(req);
    try { body = raw ? JSON.parse(raw) : {}; }
    catch { return reply(400, { error: 'The request body is not JSON.' }); }
  }

  const ok = (data, headers) => reply(200, data, headers);
  const expect = (obj, fields) => {
    for (const f of fields) {
      if (obj[f] === undefined) throw new ValidationError(`'${f}' is required.`);
    }
  };

  // Public routes; everything else under /api needs a session.
  const isPublic = key === 'GET /health' || key === 'POST /auth/login' || key === 'POST /auth/register';
  if (!isPublic) {
    const auth = authenticate(req);
    if (!auth) return reply(401, { error: 'Login required.' });
    req.user = auth.user;
    req.sessionToken = auth.token;
  }

  try {
    switch (true) {
      // ---- public ----
      case key === 'GET /health': return ok({ ok: true, users: store.userCount() });

      case key === 'POST /auth/register': {
        const user = registerFirstUser(body);
        if (!user) return reply(403, { error: 'Setup already complete.' });
        const token = store.createSession(user.id);
        return ok({ user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
      }

      case key === 'POST /auth/login': {
        const ip = req.socket.remoteAddress || 'unknown';
        if (!allowLogin(ip)) return reply(429, { error: 'Too many attempts.' });
        let user;
        try {
          user = store.verifyUser(body.username, body.password);
        } catch (error) {
          if (error instanceof ValidationError) {
            return reply(/disabled/i.test(error.message) ? 403 : 400, { error: error.message });
          }
          throw error;
        }
        const token = store.createSession(user.id);
        return ok({ user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
      }

      // ---- session ----
      case key === 'GET /me': return ok({ user: req.user });
      case key === 'POST /auth/logout': {
        store.deleteSession(req.sessionToken);
        return ok({ ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
      }

      // ---- admin users ----
      case key === 'GET /users': {
        if (!req.user.is_admin) return reply(403, { error: 'Admin only.' });
        return ok({ users: store.listUsers() });
      }
      case key === 'POST /users': {
        if (!req.user.is_admin) return reply(403, { error: 'Admin only.' });
        expect(body, ['username', 'display_name', 'password']);
        return ok({ user: store.createUser(body) });
      }
      case parts.length === 2 && parts[0] === 'users' && method === 'PATCH': {
        if (!req.user.is_admin) return reply(403, { error: 'Admin only.' });
        return ok({ user: store.updateUser(parts[1], body) });
      }

      // ---- state ----
      case key === 'GET /state': return ok(store.state());
      case key === 'GET /rev': return ok({ rev: store.rev() });

      // ---- projects / lanes / labels / modules ----
      case key === 'POST /projects': {
        expect(body, ['name']);
        return ok(store.createProject(body));
      }
      case parts.length === 2 && parts[0] === 'projects' && method === 'PATCH': {
        return ok(store.updateProject(parts[1], body));
      }
      case key === 'POST /lanes': {
        expect(body, ['project_id', 'name']);
        return ok(store.createLane(body.project_id, body.name, body.status || 'todo'));
      }
      case parts.length === 2 && parts[0] === 'lanes' && method === 'PATCH': return ok(store.updateLane(parts[1], body));
      case parts.length === 2 && parts[0] === 'lanes' && method === 'DELETE': return ok(store.deleteLane(parts[1]));
      case key === 'POST /labels': {
        expect(body, ['project_id', 'name']);
        return ok(store.createLabel(body));
      }
      case parts.length === 2 && parts[0] === 'labels' && method === 'PATCH': return ok(store.updateLabel(parts[1], body));
      case parts.length === 2 && parts[0] === 'labels' && method === 'DELETE': return ok(store.deleteLabel(parts[1]));
      case key === 'POST /modules': {
        expect(body, ['project_id', 'name']);
        return ok(store.createModule(body));
      }
      case parts.length === 2 && parts[0] === 'modules' && method === 'PATCH': return ok(store.updateModule(parts[1], body));
      case parts.length === 2 && parts[0] === 'modules' && method === 'DELETE': return ok(store.deleteModule(parts[1]));

      // ---- tasks ----
      case key === 'POST /tasks': {
        expect(body, ['project_id', 'title']);
        return ok(store.createTask({ ...body, user_id: req.user.id }));
      }
      case parts.length === 2 && parts[0] === 'tasks' && method === 'PATCH': {
        const task = store.updateTask(parts[1], body);
        return ok({ ...task, rev: store.rev() });
      }
      case parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'archive' && method === 'POST': return ok(store.archiveTask(parts[1]));
      case parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'restore' && method === 'POST': return ok(store.restoreTask(parts[1]));
      case parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'history' && method === 'GET': return ok(store.history(parts[1]));
      case parts.length === 2 && parts[0] === 'tasks' && method === 'DELETE':
        return ok(store.deleteTask(parts[1], body.yes ?? url.searchParams.get('yes') === '1'));
      case key === 'POST /reorder': {
        expect(body, ['lane_id', 'task_ids']);
        return ok(store.reorder(body.lane_id, body.task_ids));
      }

      // ---- comments ----
      case parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'comments' && method === 'GET':
        return ok(store.listComments(parts[1]));
      case parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'comments' && method === 'POST':
        return ok(store.createComment(parts[1], req.user.id, body.body_md));
      case parts.length === 2 && parts[0] === 'comments' && method === 'PATCH': {
        try {
          return ok(store.updateComment(parts[1], req.user.id, body.body_md));
        } catch (error) {
          if (error instanceof ValidationError && /not your|not the author|expired/i.test(error.message)) {
            return reply(403, { error: error.message });
          }
          throw error;
        }
      }
      case parts.length === 2 && parts[0] === 'comments' && method === 'DELETE': {
        const row = store.commentRow(parts[1]);
        if (!row) return reply(404, { error: `No comment '${parts[1]}'.` });
        if (row.author_id !== req.user.id && !req.user.is_admin) {
          return reply(403, { error: 'Not your comment.' });
        }
        return ok(store.deleteComment(parts[1]));
      }

      // ---- watchers ----
      case parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'watch' && method === 'POST':
        return ok(store.setWatch(parts[1], req.user.id));
      case parts.length === 3 && parts[0] === 'tasks' && parts[2] === 'watch' && method === 'DELETE':
        return ok(store.clearWatch(parts[1], req.user.id));

      // ---- search ----
      case key === 'GET /search':
        return ok({ results: store.search(url.searchParams.get('q') || '', Number(url.searchParams.get('limit') || 20), { userId: req.user.id }) });

      // ---- export / import ----
      case key === 'GET /export': {
        const project = url.searchParams.get('project');
        const pid = project ? store.project(project).id : null;
        const data = store.exportAll(pid);
        const name = pid ? `plank-${store.project(pid).key.toLowerCase()}` : 'plank';
        return reply(200, JSON.stringify(data, null, 2), {
          'Content-Disposition': `attachment; filename="${name}-export.json"`,
        });
      }
      case key === 'POST /import': {
        expect(body, ['json']);
        const summary = store.importAll(body.json, body.mode === 'merge' ? 'merge' : 'replace');
        return ok({ ...summary, state: store.state() });
      }

      default: return reply(404, { error: `No route ${key}.` });
    }
  } catch (error) {
    if (error instanceof NotFoundError) return reply(404, { error: error.message });
    if (error instanceof ValidationError) return reply(400, { error: error.message });
    console.error(error);
    return reply(500, { error: String(error.message || error) });
  }
}

function serveStatic(req, res, url) {
  let file = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  file = path.normalize(file).replace(/^(\.\.[/\\])+/, '');
  let full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    full = path.join(PUBLIC_DIR, 'index.html'); // the app handles its own views
  }
  const type = MIME[path.extname(full)] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type });
  res.end(fs.readFileSync(full));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return await api(req, res, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405); return res.end();
    }
    return serveStatic(req, res, url);
  } catch (error) {
    console.error(error);
    res.writeHead(500);
    res.end('Server error');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Plank running at http://${HOST}:${PORT}`);
  console.log(`Data file: ${STORE_PATH}`);
});
