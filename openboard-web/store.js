// Plank — data layer.
// A SQLite-backed re-implementation of the Plank core (core/src/store.rs, db.rs)
// with the same rules: lanes define status, task ids are KEY-number and never reused,
// every edit is recorded in the task's history, archived tasks stay out of board and search.
'use strict';

const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');

const STATUSES = ['backlog', 'todo', 'doing', 'done'];
const STATUS_LABEL = { backlog: 'Backlog', todo: 'To Do', doing: 'In Progress', done: 'Done' };
const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];
const PRIORITY_LABEL = { none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
const KINDS = ['task', 'bug', 'feature', 'improvement'];
const KIND_LABEL = { task: 'Task', bug: 'Bug', feature: 'Feature', improvement: 'Improvement' };
const PROJECT_COLORS = ['indigo', 'blue', 'teal', 'green', 'orange', 'pink', 'purple', 'red', 'yellow', 'lime', 'emerald', 'fuchsia', 'rose', 'slate'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS project (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  key TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT 'folder',
  color TEXT NOT NULL DEFAULT 'indigo',
  theme_colors TEXT NOT NULL DEFAULT '[]',
  theme_mode TEXT NOT NULL DEFAULT 'auto',
  theme_intensity INTEGER NOT NULL DEFAULT 50,
  theme_grain INTEGER NOT NULL DEFAULT 0,
  next_number INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS lane (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS label (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#8E8E93',
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS module (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS task (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  lane_id TEXT NOT NULL DEFAULT '',
  number INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'backlog',
  priority TEXT NOT NULL DEFAULT 'none',
  due_date TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  kind TEXT NOT NULL DEFAULT 'task',
  module_id TEXT,
  archived_at INTEGER
);
CREATE TABLE IF NOT EXISTS task_label (
  task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  label_id TEXT NOT NULL REFERENCES label(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, label_id)
);
CREATE TABLE IF NOT EXISTS task_change (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  field TEXT NOT NULL,
  old_value TEXT NOT NULL DEFAULT '',
  new_value TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS task_project ON task(project_id);
CREATE INDEX IF NOT EXISTS task_lane ON task(lane_id);
CREATE INDEX IF NOT EXISTS change_task ON task_change(task_id);
CREATE TABLE IF NOT EXISTS app_user(
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE COLLATE NOCASE NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS session(
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS comment(
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES app_user(id) ON DELETE SET NULL,
  body_md TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  edited_at INTEGER
);
CREATE TABLE IF NOT EXISTS watcher(
  task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  PRIMARY KEY(task_id, user_id)
);
`;

// Created after the task-column migration so an existing pre-v2 DB can boot too.
const INDEXES = `
CREATE INDEX IF NOT EXISTS idx_comment_task ON comment(task_id);
CREATE INDEX IF NOT EXISTS idx_watcher_user ON watcher(user_id);
CREATE INDEX IF NOT EXISTS idx_session_user ON session(user_id);
CREATE INDEX IF NOT EXISTS idx_task_assignee ON task(assignee_id);
`;

class ValidationError extends Error {}
class NotFoundError extends Error {}

function invalid(message) { throw new ValidationError(message); }
function notFound(message) { throw new NotFoundError(message); }

// ---- validation, mirroring core/src/model.rs ----

function requiredText(value, field) {
  const text = String(value ?? '').trim();
  if (!text) invalid(`${field} cannot be empty.`);
  return text;
}

function validateDate(value) {
  const text = String(value ?? '');
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) invalid(`'${text}' is not a date in YYYY-MM-DD form.`);
  const [, y, mo, d] = m.map(Number); void y;
  const daysInMonth = mo === 2 ? ((y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28)
    : [4, 6, 9, 11].includes(mo) ? 30 : 31;
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth) invalid(`'${text}' is not a date in YYYY-MM-DD form.`);
  return text;
}

function suggestedKey(name) {
  const words = String(name).split(/[^a-zA-Z0-9]+/).filter(Boolean);
  let raw = words.length === 0 ? '' :
    words.length === 1 ? words[0].slice(0, 3) : words.map(w => w[0]).join('');
  const key = raw.toUpperCase().slice(0, 5);
  return /^[A-Z]/.test(key) ? key : 'PRJ';
}

function normalizedKey(value) {
  const key = String(value ?? '').trim().toUpperCase();
  if (key.length >= 1 && key.length <= 5 && /^[A-Z][A-Z0-9]*$/.test(key)) return key;
  invalid('A project key is 1 to 5 letters or digits and starts with a letter.');
}

function parseStatus(value) {
  const s = String(value ?? '').toLowerCase();
  if (STATUSES.includes(s)) return s;
  invalid(`Unknown status '${value}'. Use one of: ${STATUSES.join(', ')}.`);
}

function parsePriority(value) {
  const p = String(value ?? '').toLowerCase();
  if (PRIORITIES.includes(p)) return p;
  invalid(`Unknown priority '${value}'. Use one of: ${PRIORITIES.join(', ')}.`);
}

function parseKind(value) {
  const k = String(value ?? '').toLowerCase();
  if (KINDS.includes(k)) return k;
  invalid(`Unknown type '${value}'. Use one of: ${KINDS.join(', ')}.`);
}

function id() { return crypto.randomUUID(); }
function now() { return Date.now(); }

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
}

function todayString() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
const EDIT_WINDOW = 15 * 60 * 1000;
const USERNAME_RE = /^[a-z0-9._-]{2,20}$/;

class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    this.migrate();
    this.db.exec(INDEXES);
    this._rev = 0;
    this.ensureSeedProject();
  }

  migrate() {
    const columns = new Set(this.db.prepare('PRAGMA table_info(task)').all().map(c => c.name));
    if (!columns.has('assignee_id')) {
      this.db.exec('ALTER TABLE task ADD COLUMN assignee_id TEXT REFERENCES app_user(id) ON DELETE SET NULL;');
    }
    if (!columns.has('start_date')) {
      this.db.exec('ALTER TABLE task ADD COLUMN start_date TEXT;');
    }
    this.migrateDoneToArchive();
  }

  // CR-1 (soft merge): Done == Archive. Existing `done` tasks become archived
  // (keeps status/completed_at/lane_id for compat + restore). Idempotent.
  migrateDoneToArchive() {
    try {
      const at = now();
      this.db.prepare(
        `UPDATE task SET archived_at = COALESCE(archived_at, ?),
          completed_at = COALESCE(completed_at, ?) WHERE status = 'done' AND archived_at IS NULL`
      ).run(at, at);
    } catch { /* fresh DB without task table yet — SCHEMA exec creates it first */ }
  }

  bump() { this._rev += 1; return this._rev; }
  rev() { return this._rev; }

  // ---- users and sessions ----

  userOut(row) {
    if (!row) return null;
    return {
      id: row.id, username: row.username, display_name: row.display_name,
      is_admin: !!row.is_admin, disabled: !!row.disabled, created_at: row.created_at,
    };
  }

  createUser({ username, display_name, password, is_admin } = {}) {
    const name = String(username ?? '').trim().toLowerCase();
    if (!USERNAME_RE.test(name)) {
      invalid('Username must be 2-20 characters: lowercase letters, digits, dot, dash or underscore.');
    }
    const display = requiredText(display_name, 'Display name');
    const pw = String(password ?? '');
    if (pw.length < 8) invalid('Password must be at least 8 characters.');
    if (this.db.prepare('SELECT 1 FROM app_user WHERE username = ?').get(name)) invalid('Username taken.');
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPassword(pw, salt);
    const userId = id();
    try {
      this.db.prepare(
        `INSERT INTO app_user (id, username, display_name, password_hash, salt, is_admin, disabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`)
        .run(userId, name, display, passwordHash, salt, is_admin ? 1 : 0, now());
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) invalid('Username taken.');
      throw error;
    }
    this.bump();
    return this.userOut(this.db.prepare('SELECT * FROM app_user WHERE id = ?').get(userId));
  }

  verifyUser(username, password) {
    const name = String(username ?? '').trim().toLowerCase();
    const row = this.db.prepare('SELECT * FROM app_user WHERE username = ?').get(name);
    if (!row) invalid('Wrong username or password.');
    const candidate = Buffer.from(hashPassword(password, row.salt), 'hex');
    const known = Buffer.from(row.password_hash, 'hex');
    if (candidate.length !== known.length || !crypto.timingSafeEqual(candidate, known)) {
      invalid('Wrong username or password.');
    }
    if (row.disabled) invalid('This account is disabled.');
    return this.userOut(row);
  }

  createSession(userId) {
    const user = this.db.prepare('SELECT id FROM app_user WHERE id = ?').get(userId);
    if (!user) notFound(`No user '${userId}'.`);
    const token = crypto.randomBytes(32).toString('hex');
    const at = now();
    this.db.prepare('INSERT INTO session (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(token, user.id, at, at + THIRTY_DAYS);
    return token;
  }

  getSession(token) {
    if (!token) return null;
    const row = this.db.prepare('SELECT * FROM session WHERE token = ?').get(String(token));
    if (!row) return null;
    if (row.expires_at <= now()) {
      this.db.prepare('DELETE FROM session WHERE token = ?').run(row.token);
      return null;
    }
    const userRow = this.db.prepare('SELECT * FROM app_user WHERE id = ?').get(row.user_id);
    if (!userRow) {
      this.db.prepare('DELETE FROM session WHERE token = ?').run(row.token);
      return null;
    }
    const expires = now() + THIRTY_DAYS;
    this.db.prepare('UPDATE session SET expires_at = ? WHERE token = ?').run(expires, row.token);
    return {
      token: row.token, user_id: row.user_id, created_at: row.created_at,
      expires_at: expires, user: this.userOut(userRow),
    };
  }

  deleteSession(token) {
    if (!token) return { deleted: false };
    const result = this.db.prepare('DELETE FROM session WHERE token = ?').run(String(token));
    return { deleted: result.changes > 0 };
  }

  userCount() { return this.db.prepare('SELECT COUNT(*) AS n FROM app_user').get().n; }

  listUsers() {
    return this.db.prepare('SELECT * FROM app_user ORDER BY username').all().map(row => this.userOut(row));
  }

  getUserById(userId) {
    return this.userOut(this.db.prepare('SELECT * FROM app_user WHERE id = ?').get(userId));
  }

  getUserByUsername(username) {
    const name = String(username ?? '').trim().toLowerCase();
    return this.userOut(this.db.prepare('SELECT * FROM app_user WHERE username = ?').get(name));
  }

  getUserPublic(userId) {
    const row = this.db.prepare('SELECT id, username, display_name FROM app_user WHERE id = ?').get(userId);
    return row ? { id: row.id, username: row.username, display_name: row.display_name } : null;
  }

  updateUser(userId, patch = {}) {
    const row = this.db.prepare('SELECT * FROM app_user WHERE id = ?').get(userId);
    if (!row) notFound(`No user '${userId}'.`);
    const fields = [];
    const values = [];
    const set = (column, value) => { fields.push(`${column} = ?`); values.push(value); };
    if (patch.display_name !== undefined) set('display_name', requiredText(patch.display_name, 'Display name'));
    if (patch.disabled !== undefined) set('disabled', patch.disabled ? 1 : 0);
    if (patch.password !== undefined) {
      const pw = String(patch.password ?? '');
      if (pw.length < 8) invalid('Password must be at least 8 characters.');
      const salt = crypto.randomBytes(16).toString('hex');
      set('salt', salt);
      set('password_hash', hashPassword(pw, salt));
    }
    if (fields.length) {
      values.push(row.id);
      this.db.prepare(`UPDATE app_user SET ${fields.join(', ')} WHERE id = ?`).run(...values);
      this.bump();
    }
    return this.userOut(this.db.prepare('SELECT * FROM app_user WHERE id = ?').get(row.id));
  }

  // A first project so a fresh server is not an empty screen.
  ensureSeedProject() {
    const count = this.db.prepare('SELECT COUNT(*) AS n FROM project').get().n;
    if (count > 0) return;
    this.createProject({ name: 'My First Project' });
  }

  // ---- reads ----

  projects() {
    const rows = this.db.prepare('SELECT * FROM project ORDER BY sort_order').all();
    return rows.map(p => this.projectOut(p));
  }

  projectOut(p) {
    return {
      id: p.id, name: p.name, notes: p.notes, archived: !!p.archived,
      sort_order: p.sort_order, created_at: p.created_at, key: p.key, icon: p.icon,
      color: p.color, theme_colors: JSON.parse(p.theme_colors || '[]'),
      theme_mode: p.theme_mode, theme_intensity: p.theme_intensity, theme_grain: p.theme_grain,
    };
  }

  lanes() { return this.db.prepare('SELECT * FROM lane ORDER BY project_id, sort_order').all(); }
  labels() { return this.db.prepare('SELECT * FROM label ORDER BY project_id, sort_order').all(); }
  modules() { return this.db.prepare('SELECT * FROM module ORDER BY project_id, sort_order').all(); }

  tasks(includeArchived = true) {
    const where = includeArchived ? '' : 'WHERE archived_at IS NULL';
    const rows = this.db.prepare(`SELECT * FROM task ${where} ORDER BY sort_order`).all();
    return rows.map(t => this.taskOut(t));
  }

  state() {
    return {
      rev: this.rev(),
      projects: this.projects(),
      lanes: this.lanes(),
      labels: this.labels(),
      modules: this.modules(),
      tasks: this.tasks(true),
      users: this.db.prepare('SELECT id, username, display_name, disabled FROM app_user ORDER BY username').all(),
      watchers: this.db.prepare('SELECT task_id, user_id FROM watcher').all(),
    };
  }

  project(idOrKey) {
    let row = this.db.prepare('SELECT * FROM project WHERE id = ?').get(idOrKey);
    if (!row) row = this.db.prepare('SELECT * FROM project WHERE UPPER(key) = ?').get(String(idOrKey).toUpperCase());
    if (!row) notFound(`No project '${idOrKey}'.`);
    return row;
  }

  taskRow(id) {
    const row = this.db.prepare('SELECT * FROM task WHERE id = ?').get(id);
    if (!row) notFound(`No work item '${id}'.`);
    return row;
  }

  lane(projectId, laneId) {
    const l = this.db.prepare('SELECT * FROM lane WHERE id = ? AND project_id = ?').get(laneId, projectId);
    if (!l) notFound(`No lane '${laneId}' in this project.`);
    return l;
  }

  // Resolve a status word ("todo") or lane name ("In Progress") to the project's lane.
  laneForStatus(projectId, value) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const lanes = this.db.prepare('SELECT * FROM lane WHERE project_id = ? ORDER BY sort_order').all(projectId);
    const lower = text.toLowerCase();
    const byStatus = lanes.filter(l => l.status === lower);
    if (byStatus.length) return byStatus[0];
    const byName = lanes.find(l => l.name.toLowerCase() === lower);
    if (byName) return byName;
    invalid(`Unknown status or lane '${value}'. Lanes here: ${lanes.map(l => l.name).join(', ')}.`);
  }

  history(taskId) {
    return this.db.prepare('SELECT * FROM task_change WHERE task_id = ? ORDER BY at DESC, seq DESC').all(taskId);
  }

  labelsOf(taskId) {
    return this.db.prepare(
      `SELECT l.* FROM task_label tl JOIN label l ON l.id = tl.label_id
       WHERE tl.task_id = ? ORDER BY l.sort_order`).all(taskId);
  }

  // ---- writes ----

  record(taskId, field, oldValue, newValue) {
    // Fold a title or notes change into the previous one to the same field within a minute,
    // like the app's record_text, so History shows one entry per edit.
    if (field === 'title' || field === 'notes') {
      const last = this.db.prepare(
        'SELECT * FROM task_change WHERE task_id = ? AND field = ? ORDER BY seq DESC LIMIT 1').get(taskId, field);
      if (last && now() - last.at < 60_000) {
        this.db.prepare('UPDATE task_change SET new_value = ? WHERE seq = ?').run(newValue, last.seq);
        return;
      }
    }
    this.db.prepare('INSERT INTO task_change (task_id, at, field, old_value, new_value) VALUES (?, ?, ?, ?, ?)')
      .run(taskId, now(), field, oldValue ?? '', newValue ?? '');
  }

  createProject({ name, key, icon, color }) {
    const clean = requiredText(name, 'Project name');
    let wanted = key ? normalizedKey(key) : suggestedKey(clean);
    wanted = this.uniqueKey(wanted, null);
    const index = this.db.prepare('SELECT COUNT(*) AS n FROM project').get().n;
    const row = {
      id: id(), name: clean, notes: '', archived: 0, sort_order: index + 1, created_at: now(),
      key: wanted, icon: String(icon || '').trim() || 'folder',
      color: PROJECT_COLORS.includes(color) ? color : PROJECT_COLORS[index % PROJECT_COLORS.length],
      theme_colors: '[]', theme_mode: 'auto', theme_intensity: 50, theme_grain: 0, next_number: 1,
    };
    this.db.prepare(
      `INSERT INTO project (id, name, notes, archived, sort_order, created_at, key, icon, color,
        theme_colors, theme_mode, theme_intensity, theme_grain, next_number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row.id, row.name, row.notes, row.archived, row.sort_order, row.created_at, row.key,
        row.icon, row.color, row.theme_colors, row.theme_mode, row.theme_intensity, row.theme_grain, row.next_number);
    this.createLane(row.id, 'Backlog', 'backlog');
    this.createLane(row.id, 'To Do', 'todo');
    this.createLane(row.id, 'In Progress', 'doing');
    // CR-1 soft merge: no Done lane for new projects. Legacy Done lanes are
    // kept in DB (compat/export) but hidden in UI. Done tasks auto-archive.
    this.bump();
    return this.projectOut(this.project(row.id));
  }

  uniqueKey(wanted, keepId) {
    const taken = new Set(this.db.prepare('SELECT id, key FROM project').all()
      .filter(p => p.id !== keepId).map(p => p.key.toUpperCase()));
    if (!taken.has(wanted.toUpperCase())) return wanted;
    for (let n = 2; ; n += 1) {
      const candidate = (wanted.slice(0, 4) + n);
      if (!taken.has(candidate.toUpperCase())) return candidate;
    }
  }

  createLane(projectId, name, status) {
    const clean = requiredText(name, 'Lane name');
    const st = STATUSES.includes(status) ? status : parseStatus(status);
    if (st === 'backlog') {
      const existing = this.db.prepare("SELECT COUNT(*) AS n FROM lane WHERE project_id = ? AND status = 'backlog'")
        .get(projectId).n;
      if (existing) invalid('A project has one Backlog lane.');
    }
    const max = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM lane WHERE project_id = ?').get(projectId).m;
    const rowId = id();
    this.db.prepare('INSERT INTO lane (id, project_id, name, status, sort_order) VALUES (?, ?, ?, ?, ?)')
      .run(rowId, projectId, clean, st, max + 1);
    this.bump();
    return this.db.prepare('SELECT * FROM lane WHERE id = ?').get(rowId);
  }

  // The three protected default lanes for a project: the Backlog lane, the
  // oldest To Do lane and the oldest In Progress lane (by sort_order). This
  // survives renames and extra lanes sharing the same status. When a status is
  // missing, fill up to three defaults from the lowest sort_order lanes.
  isDefaultLane(projectId, laneId) {
    const lanes = this.db.prepare('SELECT * FROM lane WHERE project_id = ? ORDER BY sort_order').all(projectId);
    const defaults = new Set();
    for (const status of ['backlog', 'todo', 'doing']) {
      const match = lanes.find(l => l.status === status);
      if (match) defaults.add(match.id);
    }
    if (defaults.size < 3) {
      for (const l of lanes) {
        if (defaults.size >= 3) break;
        defaults.add(l.id);
      }
    }
    return defaults.has(laneId);
  }

  updateLane(lid, patch = {}) {
    const row = this.db.prepare('SELECT * FROM lane WHERE id = ?').get(lid);
    if (!row) notFound(`No lane '${lid}'.`);
    if (this.isDefaultLane(row.project_id, lid)) invalid('Default lanes cannot be renamed.');
    // Status is immutable; only the display name changes.
    const name = requiredText(patch.name, 'Lane name');
    this.db.prepare('UPDATE lane SET name = ? WHERE id = ?').run(name, lid);
    this.bump();
    return this.db.prepare('SELECT * FROM lane WHERE id = ?').get(lid);
  }

  deleteLane(lid) {
    const row = this.db.prepare('SELECT * FROM lane WHERE id = ?').get(lid);
    if (!row) notFound(`No lane '${lid}'.`);
    if (this.isDefaultLane(row.project_id, lid)) invalid('Default lanes cannot be deleted.');
    // Legacy/hidden Done lanes stay for compat/export.
    if (row.status === 'done') invalid('Done lanes cannot be deleted.');
    // Same fallback order as restoreTask: backlog lane, oldest To Do, then the
    // first visible (non-Done) lane.
    const fallback = this.db.prepare(
      `SELECT * FROM lane WHERE project_id = ? AND status != 'done' AND id != ? ORDER BY
         CASE status WHEN 'backlog' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END, sort_order LIMIT 1`
    ).get(row.project_id, lid);
    if (!fallback) invalid('Cannot delete the last lane.');
    const tasks = this.db.prepare('SELECT * FROM task WHERE lane_id = ? ORDER BY sort_order').all(lid);
    let order = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM task WHERE lane_id = ?')
      .get(fallback.id).m;
    const move = this.db.prepare(
      'UPDATE task SET lane_id = ?, status = ?, sort_order = ? WHERE id = ?');
    for (const task of tasks) {
      order += 1;
      move.run(fallback.id, fallback.status, order, task.id);
      this.record(task.id, 'status', row.name, fallback.name);
    }
    this.db.prepare('DELETE FROM lane WHERE id = ?').run(lid);
    this.bump();
    return { ok: true, moved: tasks.length };
  }

  updateProject(pid, patch) {
    const row = this.project(pid);
    const fields = [];
    const values = [];
    const set = (column, value) => { fields.push(`${column} = ?`); values.push(value); };
    if (patch.name !== undefined) set('name', requiredText(patch.name, 'Project name'));
    if (patch.key !== undefined) {
      const wanted = this.uniqueKey(normalizedKey(patch.key), row.id);
      set('key', wanted);
    }
    if (patch.icon !== undefined) set('icon', String(patch.icon).trim());
    if (patch.color !== undefined && PROJECT_COLORS.includes(patch.color)) set('color', patch.color);
    if (patch.notes !== undefined) set('notes', String(patch.notes));
    if (patch.archived !== undefined) set('archived', patch.archived ? 1 : 0);
    if (patch.theme_colors !== undefined) {
      const colors = patch.theme_colors;
      if (!Array.isArray(colors) || colors.length > 3) invalid('A theme has at most 3 colors.');
      for (const c of colors) if (!/^#[0-9A-F]{6}$/i.test(c)) invalid(`'${c}' is not a #RRGGBB color.`);
      set('theme_colors', JSON.stringify(colors.map(c => c.toUpperCase())));
    }
    if (patch.theme_mode !== undefined) {
      if (!['auto', 'light', 'dark'].includes(patch.theme_mode)) invalid("Theme mode is 'auto', 'light' or 'dark'.");
      set('theme_mode', patch.theme_mode);
    }
    if (patch.theme_intensity !== undefined) set('theme_intensity', Math.min(100, Math.max(0, Number(patch.theme_intensity) || 0)));
    if (patch.theme_grain !== undefined) set('theme_grain', Math.min(100, Math.max(0, Number(patch.theme_grain) || 0)));
    if (fields.length) {
      values.push(row.id);
      this.db.prepare(`UPDATE project SET ${fields.join(', ')} WHERE id = ?`).run(...values);
      this.bump();
    }
    return this.projectOut(this.project(row.id));
  }

  createLabel({ project_id, name, color }) {
    const row = this.project(project_id);
    const clean = requiredText(name, 'Label name');
    this.assertUniqueName(row.id, 'label', clean);
    const hex = /^#[0-9A-F]{6}$/i.test(String(color || '')) ? color : '#8E8E93';
    const max = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM label WHERE project_id = ?').get(row.id).m;
    const rowId = id();
    this.db.prepare('INSERT INTO label (id, project_id, name, color, sort_order) VALUES (?, ?, ?, ?, ?)')
      .run(rowId, row.id, clean, hex, max + 1);
    this.bump();
    return this.db.prepare('SELECT * FROM label WHERE id = ?').get(rowId);
  }

  updateLabel(lid, patch) {
    const row = this.db.prepare('SELECT * FROM label WHERE id = ?').get(lid);
    if (!row) notFound(`No label '${lid}'.`);
    const name = patch.name !== undefined ? requiredText(patch.name, 'Label name') : row.name;
    if (name !== row.name) this.assertUniqueName(row.project_id, 'label', name, lid);
    this.db.prepare('UPDATE label SET name = ?, color = COALESCE(?, color) WHERE id = ?')
      .run(name, patch.color ?? null, lid);
    this.bump();
    return this.db.prepare('SELECT * FROM label WHERE id = ?').get(lid);
  }

  deleteLabel(lid) {
    const row = this.db.prepare('SELECT * FROM label WHERE id = ?').get(lid);
    if (!row) notFound(`No label '${lid}'.`);
    this.db.prepare('DELETE FROM label WHERE id = ?').run(lid);
    this.bump();
    return { deleted: lid };
  }

  createModule({ project_id, name, description }) {
    const row = this.project(project_id);
    const clean = requiredText(name, 'Module name');
    this.assertUniqueName(row.id, 'module', clean);
    const max = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM module WHERE project_id = ?').get(row.id).m;
    const rowId = id();
    this.db.prepare('INSERT INTO module (id, project_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)')
      .run(rowId, row.id, clean, String(description || ''), max + 1);
    this.bump();
    return this.db.prepare('SELECT * FROM module WHERE id = ?').get(rowId);
  }

  updateModule(mid, patch) {
    const row = this.db.prepare('SELECT * FROM module WHERE id = ?').get(mid);
    if (!row) notFound(`No module '${mid}'.`);
    const name = patch.name !== undefined ? requiredText(patch.name, 'Module name') : row.name;
    if (name !== row.name) this.assertUniqueName(row.project_id, 'module', name, mid);
    this.db.prepare('UPDATE module SET name = ?, description = COALESCE(?, description) WHERE id = ?')
      .run(name, patch.description ?? null, mid);
    this.bump();
    return this.db.prepare('SELECT * FROM module WHERE id = ?').get(mid);
  }

  deleteModule(mid) {
    const row = this.db.prepare('SELECT * FROM module WHERE id = ?').get(mid);
    if (!row) notFound(`No module '${mid}'.`);
    this.db.prepare('UPDATE task SET module_id = NULL WHERE module_id = ?').run(mid);
    this.db.prepare('DELETE FROM module WHERE id = ?').run(mid);
    this.bump();
    return { deleted: mid };
  }

  assertUniqueName(projectId, table, name, keepId = null) {
    const rows = this.db.prepare(`SELECT id, name FROM ${table} WHERE project_id = ?`).all(projectId);
    if (rows.some(r => r.id !== keepId && r.name.toLowerCase() === name.toLowerCase())) {
      invalid(`A ${table} called '${name}' already exists in this project.`);
    }
  }

  // ---- work items ----

  resolveAssignee(userId) {
    const row = this.db.prepare('SELECT * FROM app_user WHERE id = ?').get(userId);
    if (!row || row.disabled) notFound(`No active user '${userId}'.`);
    return row;
  }

  createTask({ project_id, title, notes, status, lane_id, priority, type, kind, due, due_date,
    start_date, assignee_id, labels, label_ids, module_id, top, user_id, creator_id }) {
    const project = this.project(project_id);
    const clean = requiredText(title, 'Title');
    const lane = lane_id ? this.lane(project.id, lane_id) : this.laneForStatus(project.id, status || 'backlog');
    const dueValue = due_date || due ? validateDate(due_date || due) : null;
    const startValue = start_date ? validateDate(start_date) : null;
    if (startValue && dueValue && startValue > dueValue) invalid('Start date cannot be after due date.');
    const assignee = assignee_id ? this.resolveAssignee(assignee_id) : null;
    const number = project.next_number;
    const max = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM task WHERE lane_id = ?')
      .get(lane.id).m;
    const taskId = id();
    const createdAt = now();
    // CR-1: Done == Archive. Creating directly into a Done lane archives immediately.
    const isDone = lane.status === 'done';
    this.db.prepare(
      `INSERT INTO task (id, project_id, lane_id, number, title, notes, status, priority, due_date,
        sort_order, created_at, completed_at, archived_at, kind, module_id, assignee_id, start_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(taskId, project.id, lane.id, number, clean, String(notes || ''), lane.status,
        priority !== undefined ? parsePriority(priority) : 'none',
        dueValue, top ? -1 : max + 1, createdAt,
        isDone ? createdAt : null, isDone ? createdAt : null,
        kind !== undefined ? parseKind(kind) : (type !== undefined ? parseKind(type) : 'task'),
        module_id || null, assignee ? assignee.id : null, startValue);
    this.db.prepare('UPDATE project SET next_number = next_number + 1 WHERE id = ?').run(project.id);
    this.setLabels(taskId, project.id, label_ids ?? labels ?? []);
    if (assignee) {
      this.db.prepare('INSERT OR IGNORE INTO watcher (task_id, user_id) VALUES (?, ?)').run(taskId, assignee.id);
    }
    const creator = user_id ?? creator_id;
    if (creator && this.db.prepare('SELECT 1 FROM app_user WHERE id = ?').get(creator)) {
      this.db.prepare('INSERT OR IGNORE INTO watcher (task_id, user_id) VALUES (?, ?)').run(taskId, creator);
    }
    this.record(taskId, 'created', '', `${taskId}`);
    this.bump();
    return this.taskOut(this.taskRow(taskId));
  }

  taskOut(row) {
    return {
      ...row,
      label_ids: this.labelsOf(row.id).map(l => l.id),
      completed_at: row.completed_at ?? null,
      due_date: row.due_date ?? null,
      start_date: row.start_date ?? null,
      assignee_id: row.assignee_id ?? null,
      module_id: row.module_id ?? null,
      archived_at: row.archived_at ?? null,
      comment_count: this.db.prepare('SELECT COUNT(*) AS n FROM comment WHERE task_id = ?').get(row.id).n,
      watcher_count: this.db.prepare('SELECT COUNT(*) AS n FROM watcher WHERE task_id = ?').get(row.id).n,
    };
  }

  setLabels(taskId, projectId, ids) {
    const wanted = ids.map(String);
    const valid = new Set(this.db.prepare('SELECT id FROM label WHERE project_id = ?').all(projectId).map(r => r.id));
    for (const lid of wanted) {
      if (!valid.has(lid)) {
        const names = this.db.prepare('SELECT name FROM label WHERE project_id = ? ORDER BY sort_order').all(projectId)
          .map(r => r.name);
        invalid(`Unknown label '${lid}'. Labels here: ${names.join(', ') || 'none'}.`);
      }
    }
    this.db.prepare('DELETE FROM task_label WHERE task_id = ?').run(taskId);
    const ins = this.db.prepare('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)');
    for (const lid of wanted) ins.run(taskId, lid);
  }

  displayStatus(row) {
    const lane = this.db.prepare('SELECT * FROM lane WHERE id = ?').get(row.lane_id);
    return lane ? lane.name : STATUS_LABEL[row.status];
  }

  updateTask(tid, patch) {
    const row = this.taskRow(tid);
    const project = this.project(row.project_id);
    const updates = [];
    const values = [];
    const set = (column, value) => { updates.push(`${column} = ?`); values.push(value); };

    // Resolve dates and assignee up front so an invalid combination never leaves partial history.
    let nextDue = row.due_date ?? null;
    let dueTouched = false;
    if (patch.no_due) { nextDue = null; dueTouched = true; }
    else if (patch.due_date !== undefined) { nextDue = patch.due_date ? validateDate(patch.due_date) : null; dueTouched = true; }
    else if (patch.due !== undefined) { nextDue = patch.due ? validateDate(patch.due) : null; dueTouched = true; }

    let nextStart = row.start_date ?? null;
    let startTouched = false;
    if (patch.no_start) { nextStart = null; startTouched = true; }
    else if (patch.start_date !== undefined) { nextStart = patch.start_date ? validateDate(patch.start_date) : null; startTouched = true; }

    if (nextStart && nextDue && nextStart > nextDue) invalid('Start date cannot be after due date.');

    let nextAssignee = row.assignee_id ?? null;
    let assigneeTouched = false;
    if (patch.no_assignee) { nextAssignee = null; assigneeTouched = true; }
    else if (patch.assignee_id !== undefined) {
      nextAssignee = patch.assignee_id ? this.resolveAssignee(patch.assignee_id).id : null;
      assigneeTouched = true;
    }

    if (patch.title !== undefined) {
      const clean = requiredText(patch.title, 'Title');
      if (clean !== row.title) { set('title', clean); this.record(tid, 'title', row.title, clean); }
    }
    if (patch.notes !== undefined) {
      const text = String(patch.notes);
      if (text !== row.notes) { set('notes', text); this.record(tid, 'notes', row.notes, text); }
    }
    if (patch.lane_id !== undefined || patch.status !== undefined) {
      const lane = patch.lane_id !== undefined ? this.lane(project.id, patch.lane_id)
        : this.laneForStatus(project.id, patch.status);
      if (lane.id !== row.lane_id) {
        const at = now();
        set('lane_id', lane.id);
        set('status', lane.status);
        // CR-1: Done == Archive. Moving to a Done lane archives immediately.
        if (lane.status === 'done') {
          set('completed_at', at);
          if (!row.archived_at) set('archived_at', at);
        } else if (!row.archived_at) {
          set('completed_at', null);
        }
        this.record(tid, 'status', this.displayStatus(row), lane.name);
        if (lane.status === 'done' && !row.archived_at) this.record(tid, 'archived', this.displayStatus(row), 'Archived');
      }
    }
    if (patch.priority !== undefined) {
      const p = parsePriority(patch.priority);
      if (p !== row.priority) { set('priority', p); this.record(tid, 'priority', PRIORITY_LABEL[row.priority], PRIORITY_LABEL[p]); }
    }
    if (patch.kind !== undefined || patch.type !== undefined) {
      const k = parseKind(patch.kind ?? patch.type);
      if (k !== row.kind) { set('kind', k); this.record(tid, 'type', KIND_LABEL[row.kind], KIND_LABEL[k]); }
    }
    if (dueTouched && nextDue !== (row.due_date ?? null)) {
      set('due_date', nextDue);
      this.record(tid, 'due date', row.due_date || 'No due date', nextDue || 'No due date');
    }
    if (startTouched && nextStart !== (row.start_date ?? null)) {
      set('start_date', nextStart);
      this.record(tid, 'start date', row.start_date || '–', nextStart || '–');
    }
    if (assigneeTouched && nextAssignee !== (row.assignee_id ?? null)) {
      set('assignee_id', nextAssignee);
      const oldName = row.assignee_id
        ? (this.db.prepare('SELECT display_name FROM app_user WHERE id = ?').get(row.assignee_id)?.display_name || '–')
        : '–';
      const newName = nextAssignee
        ? (this.db.prepare('SELECT display_name FROM app_user WHERE id = ?').get(nextAssignee)?.display_name || '–')
        : '–';
      this.record(tid, 'assignee', oldName, newName);
      if (nextAssignee) {
        this.db.prepare('INSERT OR IGNORE INTO watcher (task_id, user_id) VALUES (?, ?)').run(tid, nextAssignee);
      }
    }
    if (patch.module_id !== undefined) {
      let next = patch.module_id;
      if (next) {
        const mod = this.db.prepare('SELECT * FROM module WHERE id = ? AND project_id = ?').get(next, project.id);
        if (!mod) notFound(`No module '${next}' in this project.`);
      } else next = null;
      if (next !== row.module_id) {
        set('module_id', next);
        const name = next ? this.db.prepare('SELECT name FROM module WHERE id = ?').get(next).name : 'None';
        const old = row.module_id ? this.db.prepare('SELECT name FROM module WHERE id = ?').get(row.module_id)?.name || '' : 'None';
        this.record(tid, 'module', old, name);
      }
    }
    if (patch.label_ids !== undefined || patch.labels !== undefined) {
      const ids = patch.label_ids ?? patch.labels;
      const before = this.labelsOf(tid).map(l => l.name).join(', ') || 'None';
      this.setLabels(tid, project.id, ids);
      const after = this.labelsOf(tid).map(l => l.name).join(', ') || 'None';
      if (before !== after) this.record(tid, 'labels', before, after);
    }
    if (updates.length) {
      values.push(tid);
      this.db.prepare(`UPDATE task SET ${updates.join(', ')} WHERE id = ?`).run(...values);
      this.bump();
    }
    return this.taskOut(this.taskRow(tid));
  }

  // Put the lane's tasks in the given order, accepting cards dragged from other lanes.
  reorder(laneId, taskIds) {
    const lane = this.db.prepare('SELECT * FROM lane WHERE id = ?').get(laneId);
    if (!lane) notFound(`No lane '${laneId}'.`);
    const setOrder = this.db.prepare(
      'UPDATE task SET sort_order = ?, lane_id = ?, status = ?, completed_at = ?, archived_at = ? WHERE id = ?');
    taskIds.forEach((taskId, index) => {
      const row = this.db.prepare('SELECT * FROM task WHERE id = ?').get(String(taskId));
      // Ignore unknown ids and tasks from another project rather than crossing project boundaries.
      if (!row || row.project_id !== lane.project_id) return;
      const changedLane = row.lane_id !== lane.id;
      let completedAt = row.completed_at ?? null;
      let archivedAt = row.archived_at ?? null;
      if (changedLane) {
        // CR-1: Done == Archive. Single timestamp for both fields.
        const at = now();
        if (lane.status === 'done') {
          completedAt = at;
          archivedAt = archivedAt ?? at;
        } else if (!archivedAt) {
          completedAt = null;
        }
      }
      setOrder.run(index, lane.id, changedLane ? lane.status : row.status, completedAt, archivedAt, row.id);
      if (changedLane) this.record(row.id, 'status', this.displayStatus(row), lane.name);
      if (changedLane && lane.status === 'done' && !row.archived_at) this.record(row.id, 'archived', this.displayStatus(row), 'Archived');
    });
    this.bump();
    return this.tasks(false).filter(t => t.lane_id === laneId);
  }

  archiveTask(tid) {
    const row = this.taskRow(tid);
    if (!row.archived_at) {
      const at = now();
      const completed = row.completed_at ?? at;
      this.db.prepare('UPDATE task SET archived_at = ?, completed_at = ? WHERE id = ?').run(at, completed, tid);
      this.record(tid, 'archived', this.displayStatus(row), 'Archived');
      this.bump();
    }
    return this.taskOut(this.taskRow(tid));
  }

  restoreTask(tid) {
    const row = this.taskRow(tid);
    if (row.archived_at) {
      // Ensure the original lane still exists and is visible (not Done).
      // Fallback: todo lane → first non-done lane → first lane.
      let lane = null;
      try { lane = this.db.prepare('SELECT * FROM lane WHERE id = ?').get(row.lane_id); } catch { lane = null; }
      const sameProject = lane && lane.project_id === row.project_id;
      const laneHidden = lane && lane.status === 'done';
      if (!sameProject || laneHidden) {
        const todo = this.db.prepare(
          `SELECT * FROM lane WHERE project_id = ? AND status = 'todo' ORDER BY sort_order LIMIT 1`
        ).get(row.project_id);
        const firstVisible = this.db.prepare(
          `SELECT * FROM lane WHERE project_id = ? AND status != 'done' ORDER BY sort_order LIMIT 1`
        ).get(row.project_id);
        const firstAny = this.db.prepare(
          `SELECT * FROM lane WHERE project_id = ? ORDER BY sort_order LIMIT 1`
        ).get(row.project_id);
        lane = todo || firstVisible || firstAny || lane;
        if (lane) {
          this.db.prepare('UPDATE task SET archived_at = NULL, lane_id = ?, status = ? WHERE id = ?')
            .run(lane.id, lane.status, tid);
          this.record(tid, 'restored', 'Archived', lane.name);
          this.bump();
          return this.taskOut(this.taskRow(tid));
        }
      }
      this.db.prepare('UPDATE task SET archived_at = NULL WHERE id = ?').run(tid);
      const label = lane ? lane.name : 'Board';
      this.record(tid, 'restored', 'Archived', label);
      this.bump();
    }
    return this.taskOut(this.taskRow(tid));
  }

  deleteTask(tid, yes) {
    if (!yes) invalid('Delete for good needs { yes: true }. Prefer archive.');
    const row = this.taskRow(tid);
    this.db.prepare('DELETE FROM task WHERE id = ?').run(tid);
    this.bump();
    return { deleted: row.id };
  }

  // ---- comments and watchers ----

  commentOut(c) {
    const author = c.author_id && c.username
      ? { id: c.author_id, username: c.username, display_name: c.display_name }
      : { id: null, username: 'deleted', display_name: 'Deleted user' };
    return {
      id: c.id, task_id: c.task_id, author, body_md: c.body_md,
      created_at: c.created_at, edited_at: c.edited_at ?? null,
    };
  }

  commentRow(commentId) {
    return this.db.prepare(
      `SELECT c.*, u.username AS username, u.display_name AS display_name
       FROM comment c LEFT JOIN app_user u ON u.id = c.author_id WHERE c.id = ?`).get(commentId);
  }

  createComment(taskId, authorId, body_md) {
    this.taskRow(taskId);
    if (!this.db.prepare('SELECT 1 FROM app_user WHERE id = ?').get(authorId)) {
      notFound(`No user '${authorId}'.`);
    }
    const body = String(body_md ?? '').trim();
    if (!body) invalid('Comment cannot be empty.');
    if (body.length > 5000) invalid('Comment must be 5000 characters or fewer.');
    const commentId = id();
    this.db.prepare(
      'INSERT INTO comment (id, task_id, author_id, body_md, created_at, edited_at) VALUES (?, ?, ?, ?, ?, NULL)')
      .run(commentId, taskId, authorId, body, now());
    this.db.prepare('INSERT OR IGNORE INTO watcher (task_id, user_id) VALUES (?, ?)').run(taskId, authorId);
    this.bump();
    return this.commentOut(this.commentRow(commentId));
  }

  listComments(taskId) {
    const rows = this.db.prepare(
      `SELECT c.*, u.username AS username, u.display_name AS display_name
       FROM comment c LEFT JOIN app_user u ON u.id = c.author_id
       WHERE c.task_id = ? ORDER BY c.created_at, c.id`).all(taskId);
    return rows.map(c => this.commentOut(c));
  }

  updateComment(commentId, authorId, body_md) {
    const row = this.commentRow(commentId);
    if (!row) notFound(`No comment '${commentId}'.`);
    if (row.author_id !== authorId) invalid('Not your comment.');
    const body = String(body_md ?? '').trim();
    if (!body) invalid('Comment cannot be empty.');
    if (body.length > 5000) invalid('Comment must be 5000 characters or fewer.');
    if (now() - row.created_at > EDIT_WINDOW) invalid('Edit window expired.');
    this.db.prepare('UPDATE comment SET body_md = ?, edited_at = ? WHERE id = ?').run(body, now(), commentId);
    this.bump();
    return this.commentOut(this.commentRow(commentId));
  }

  deleteComment(commentId) {
    const row = this.db.prepare('SELECT * FROM comment WHERE id = ?').get(commentId);
    if (!row) notFound(`No comment '${commentId}'.`);
    this.db.prepare('DELETE FROM comment WHERE id = ?').run(commentId);
    this.bump();
    return { deleted: commentId };
  }

  setWatch(taskId, userId) {
    this.taskRow(taskId);
    if (!this.db.prepare('SELECT 1 FROM app_user WHERE id = ?').get(userId)) {
      notFound(`No user '${userId}'.`);
    }
    const result = this.db.prepare('INSERT OR IGNORE INTO watcher (task_id, user_id) VALUES (?, ?)').run(taskId, userId);
    if (result.changes) this.bump();
    return { watching: true };
  }

  clearWatch(taskId, userId) {
    const result = this.db.prepare('DELETE FROM watcher WHERE task_id = ? AND user_id = ?').run(taskId, userId);
    if (result.changes) this.bump();
    return { watching: false };
  }

  isWatching(taskId, userId) {
    if (!taskId || !userId) return false;
    return !!this.db.prepare('SELECT 1 FROM watcher WHERE task_id = ? AND user_id = ?').get(taskId, userId);
  }

  // ---- search: every word must match somewhere, qualifiers pre-parsed ----

  search(query, limit = 20, { userId } = {}) {
    const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const words = [];
    let assigneeId;
    let watchingOnly = false;
    let overdueOnly = false;
    let hasQualifier = false;
    for (const token of tokens) {
      if (token.startsWith('assignee:')) {
        const value = token.slice('assignee:'.length);
        if (!value) { words.push(token); continue; }
        hasQualifier = true;
        let wanted;
        if (value === 'me') {
          if (!userId) return [];
          const me = this.db.prepare('SELECT username FROM app_user WHERE id = ?').get(userId);
          if (!me) return [];
          const target = this.db.prepare('SELECT id FROM app_user WHERE username = ?').get(me.username);
          if (!target) return [];
          wanted = target.id;
        } else {
          const target = this.db.prepare('SELECT id FROM app_user WHERE username = ?').get(value);
          if (!target) return [];
          wanted = target.id;
        }
        if (assigneeId !== undefined && assigneeId !== wanted) return [];
        assigneeId = wanted;
        continue;
      }
      if (token === 'is:watching') { hasQualifier = true; watchingOnly = true; continue; }
      if (token === 'is:overdue') { hasQualifier = true; overdueOnly = true; continue; }
      words.push(token);
    }
    if (!words.length && !hasQualifier) return [];
    if (watchingOnly && !userId) return [];

    const rows = this.db.prepare("SELECT * FROM task WHERE archived_at IS NULL AND status != 'done'").all();
    const projectMap = new Map(this.db.prepare('SELECT id, name, key FROM project').all().map(p => [p.id, p]));
    const moduleMap = new Map(this.db.prepare('SELECT id, name FROM module').all().map(m => [m.id, m.name]));
    const userMap = new Map(this.db.prepare('SELECT id, username, display_name FROM app_user').all().map(u => [u.id, u]));
    const labelMap = new Map();
    for (const r of this.db.prepare(
      'SELECT tl.task_id, l.name FROM task_label tl JOIN label l ON l.id = tl.label_id').all()) {
      const names = labelMap.get(r.task_id) || [];
      names.push(String(r.name).toLowerCase());
      labelMap.set(r.task_id, names);
    }
    const commentMap = new Map();
    for (const r of this.db.prepare('SELECT task_id, body_md FROM comment').all()) {
      commentMap.set(r.task_id, `${commentMap.get(r.task_id) || ''} ${String(r.body_md || '').toLowerCase()}`);
    }
    const watched = watchingOnly
      ? new Set(this.db.prepare('SELECT task_id FROM watcher WHERE user_id = ?').all(userId).map(r => r.task_id))
      : null;
    const today = todayString();
    const scored = [];

    for (const row of rows) {
      if (assigneeId !== undefined && (row.assignee_id ?? null) !== assigneeId) continue;
      if (watchingOnly && !watched.has(row.id)) continue;
      if (overdueOnly && !(row.due_date && row.due_date < today)) continue;

      const project = projectMap.get(row.project_id) || { name: '', key: '' };
      const assignee = row.assignee_id ? userMap.get(row.assignee_id) : null;
      const idText = `${project.key}-${row.number}`.toLowerCase();
      const title = String(row.title || '').toLowerCase();
      const titleWords = title.split(/\s+/).filter(Boolean);
      const notes = String(row.notes || '').toLowerCase();
      const labels = (labelMap.get(row.id) || []).join(' ');
      const moduleName = row.module_id ? String(moduleMap.get(row.module_id) || '').toLowerCase() : '';
      const assigneeText = assignee
        ? `${assignee.display_name || ''} ${assignee.username || ''}`.toLowerCase() : '';
      const commentText = commentMap.get(row.id) || '';
      const startDate = String(row.start_date || '').toLowerCase();

      let score = 0;
      let all = true;
      let anyTaskLevel = false;
      for (const word of words) {
        let best = 0;
        let taskLevel = false;
        if (idText === word) { best = Math.max(best, 100); taskLevel = true; }
        else if (idText.startsWith(word)) { best = Math.max(best, 80); taskLevel = true; }
        if (title.startsWith(word)) { best = Math.max(best, 40); taskLevel = true; }
        if (titleWords.some(w => w.startsWith(word))) { best = Math.max(best, 30); taskLevel = true; }
        if (title.includes(word)) { best = Math.max(best, 20); taskLevel = true; }
        if (labels.includes(word)) { best = Math.max(best, 12); taskLevel = true; }
        if (moduleName.includes(word)) best = Math.max(best, 10);
        if (assigneeText.includes(word)) { best = Math.max(best, 6); taskLevel = true; }
        if (notes.includes(word)) { best = Math.max(best, 6); taskLevel = true; }
        if (commentText.includes(word)) { best = Math.max(best, 3); taskLevel = true; }
        if (project.name && String(project.name).toLowerCase().includes(word)) best = Math.max(best, 1);
        if (startDate.includes(word)) { best = Math.max(best, 2); taskLevel = true; }
        if (!best) { all = false; break; }
        score += best;
        if (taskLevel) anyTaskLevel = true;
      }
      if (!all) continue;
      if (words.length && !anyTaskLevel) continue;
      score += 5; // Done excluded above; all active tasks rank equally (legacy +5 kept)
      scored.push({ task: row, score, project_key: project.key });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if ((b.task.created_at || 0) !== (a.task.created_at || 0)) return (b.task.created_at || 0) - (a.task.created_at || 0);
      return (b.task.number || 0) - (a.task.number || 0);
    });
    return scored.slice(0, limit).map(s => ({ ...this.taskOut(s.task), project_key: s.project_key }));
  }

  // ---- export and import, in Plank's own file format (accepts legacy OpenBoard files) ----

  exportUser(row) {
    return { id: row.id, username: row.username, display_name: row.display_name, created_at: row.created_at };
  }

  exportAll(onlyProjectId = null) {
    const keep = pid => !onlyProjectId || pid === onlyProjectId;
    const allTasks = this.tasks(true).filter(t => keep(t.project_id));
    const taskIds = new Set(allTasks.map(t => t.id));
    const usersById = new Map(
      this.db.prepare('SELECT id, username, display_name, created_at FROM app_user ORDER BY username').all()
        .map(u => [u.id, u]));
    const rawComments = this.db.prepare('SELECT * FROM comment').all().filter(c => taskIds.has(c.task_id));
    const rawWatchers = this.db.prepare('SELECT * FROM watcher').all().filter(w => taskIds.has(w.task_id));

    let users;
    if (onlyProjectId) {
      const referenced = new Set();
      for (const t of allTasks) if (t.assignee_id) referenced.add(t.assignee_id);
      for (const c of rawComments) if (c.author_id) referenced.add(c.author_id);
      for (const w of rawWatchers) referenced.add(w.user_id);
      users = [...referenced].filter(uid => usersById.has(uid))
        .map(uid => usersById.get(uid))
        .sort((a, b) => a.username.localeCompare(b.username))
        .map(u => this.exportUser(u));
    } else {
      users = [...usersById.values()].map(u => this.exportUser(u));
    }

    return {
      format: 'plank',
      version: 9,
      exported_at: now(),
      projects: this.projects().filter(p => keep(p.id)),
      lanes: this.lanes().filter(l => keep(l.project_id)),
      labels: this.labels().filter(l => keep(l.project_id)),
      cycles: [],
      modules: this.modules().filter(m => keep(m.project_id)),
      tasks: allTasks.map(t => ({
        id: t.id, project_id: t.project_id, lane_id: t.lane_id, number: t.number,
        title: t.title, notes: t.notes, status: t.status, priority: t.priority, kind: t.kind,
        due_date: t.due_date ?? null, start_date: t.start_date ?? null,
        assignee_id: t.assignee_id ?? null,
        assignee_username: t.assignee_id && usersById.has(t.assignee_id)
          ? usersById.get(t.assignee_id).username : null,
        label_ids: t.label_ids, module_id: t.module_id ?? null, sort_order: t.sort_order,
        created_at: t.created_at, completed_at: t.completed_at ?? null, archived_at: t.archived_at ?? null,
      })),
      comments: rawComments.map(c => ({
        id: c.id, task_id: c.task_id,
        author_username: c.author_id && usersById.has(c.author_id) ? usersById.get(c.author_id).username : null,
        body_md: c.body_md, created_at: c.created_at, edited_at: c.edited_at ?? null,
      })),
      watchers: rawWatchers.filter(w => usersById.has(w.user_id))
        .map(w => ({ task_id: w.task_id, username: usersById.get(w.user_id).username })),
      pins: [],
      history: this.db.prepare(
        'SELECT task_id, at, field, old_value, new_value FROM task_change ORDER BY at, seq').all()
        .filter(h => taskIds.has(h.task_id)),
      users,
    };
  }

  importAll(json, mode = 'replace') {
    let file;
    try { file = typeof json === 'string' ? JSON.parse(json) : json; }
    catch { invalid('This is not a Plank export file (bad JSON).'); }
    if (!file || (file.format !== 'plank' && file.format !== 'openboard') || !Array.isArray(file.projects)) {
      invalid('This is not a Plank export file.');
    }
    if (Number(file.version) > 9) invalid(`This file is from a newer Plank (format version ${file.version}).`);

    const warnings = [];
    const userRows = this.db.prepare('SELECT id, username FROM app_user').all();
    const usersByName = new Map(userRows.map(u => [u.username.toLowerCase(), u.id]));
    const usersById = new Map(userRows.map(u => [u.id, u.username]));
    const resolveUser = (username, label) => {
      if (!username) return null;
      const found = usersByName.get(String(username).trim().toLowerCase());
      if (!found) {
        warnings.push(`Unknown ${label || 'user'} '${username}'; skipped.`);
        return null;
      }
      return found;
    };
    const safeDate = (value, label) => {
      if (!value) return null;
      try { return validateDate(value); }
      catch {
        warnings.push(`Invalid ${label} '${value}'; cleared.`);
        return null;
      }
    };

    if (mode === 'replace') {
      this.db.exec('DELETE FROM comment; DELETE FROM watcher; DELETE FROM task_change; DELETE FROM task_label; DELETE FROM task; DELETE FROM label; DELETE FROM module; DELETE FROM lane; DELETE FROM project;');
    }
    let projects = 0, tasks = 0;
    const laneIdMap = new Map();

    for (const [index, p] of file.projects.entries()) {
      let key = /^[A-Z][A-Z0-9]{0,4}$/.test(String(p.key || '')) ? p.key : suggestedKey(p.name || 'Project');
      key = this.uniqueKey(key, p.id);
      const exists = this.db.prepare('SELECT 1 FROM project WHERE id = ?').get(p.id);
      const row = {
        id: p.id || id(), name: requiredText(p.name, 'Project name'), notes: p.notes || '',
        archived: p.archived ? 1 : 0, sort_order: p.sort_order ?? index + 1,
        created_at: p.created_at || now(), key, icon: String(p.icon || '').trim() || 'folder',
        color: PROJECT_COLORS.includes(p.color) ? p.color : PROJECT_COLORS[index % PROJECT_COLORS.length],
        theme_colors: JSON.stringify(Array.isArray(p.theme_colors) ? p.theme_colors.slice(0, 3) : []),
        theme_mode: ['auto', 'light', 'dark'].includes(p.theme_mode) ? p.theme_mode : 'auto',
        theme_intensity: Math.min(100, Math.max(0, p.theme_intensity ?? 50)),
        theme_grain: Math.min(100, Math.max(0, p.theme_grain ?? 0)),
        next_number: 1,
      };
      if (exists) {
        this.db.prepare(
          `UPDATE project SET name=?, notes=?, archived=?, sort_order=?, created_at=?, key=?, icon=?, color=?,
            theme_colors=?, theme_mode=?, theme_intensity=?, theme_grain=? WHERE id = ?`)
          .run(row.name, row.notes, row.archived, row.sort_order, row.created_at, row.key, row.icon, row.color,
            row.theme_colors, row.theme_mode, row.theme_intensity, row.theme_grain, row.id);
      } else {
        this.db.prepare(
          `INSERT INTO project (id, name, notes, archived, sort_order, created_at, key, icon, color,
            theme_colors, theme_mode, theme_intensity, theme_grain, next_number)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(row.id, row.name, row.notes, row.archived, row.sort_order, row.created_at, row.key, row.icon,
            row.color, row.theme_colors, row.theme_mode, row.theme_intensity, row.theme_grain, row.next_number);
      }
      projects += 1;
    }

    // Lanes: bring each project up to the file's lanes, or defaults for old files.
    for (const l of file.lanes || []) {
      if (!this.db.prepare('SELECT 1 FROM project WHERE id = ?').get(l.project_id)) {
        invalid(`Lane '${l.name}' belongs to a project that is not in the file.`);
      }
      if (!STATUSES.includes(l.status)) continue;
      this.db.prepare(
        `INSERT INTO lane (id, project_id, name, status, sort_order) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = excluded.status, sort_order = excluded.sort_order`)
        .run(l.id || id(), l.project_id, requiredText(l.name, 'Lane name'), l.status, l.sort_order ?? 0);
      laneIdMap.set(l.id, l.id);
    }
    for (const pid of new Set((file.projects || []).map(p => p.id))) {
      if (this.db.prepare('SELECT COUNT(*) AS n FROM lane WHERE project_id = ?').get(pid).n === 0) {
        this.createLane(pid, 'Backlog', 'backlog');
        this.createLane(pid, 'To Do', 'todo');
        this.createLane(pid, 'In Progress', 'doing');
      }
    }

    for (const label of file.labels || []) {
      if (!this.db.prepare('SELECT 1 FROM project WHERE id = ?').get(label.project_id)) continue;
      this.db.prepare(
        `INSERT INTO label (id, project_id, name, color, sort_order) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color, sort_order = excluded.sort_order`)
        .run(label.id || id(), label.project_id, requiredText(label.name, 'Label name'), label.color || '#8E8E93', label.sort_order ?? 0);
    }
    for (const m of file.modules || []) {
      if (!this.db.prepare('SELECT 1 FROM project WHERE id = ?').get(m.project_id)) continue;
      this.db.prepare(
        `INSERT INTO module (id, project_id, name, description, sort_order) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, sort_order = excluded.sort_order`)
        .run(m.id || id(), m.project_id, requiredText(m.name, 'Module name'), m.description || '', m.sort_order ?? 0);
    }

    const laneByStatus = {};
    for (const lane of this.db.prepare('SELECT * FROM lane ORDER BY sort_order').all()) {
      laneByStatus[`${lane.project_id}:${lane.status}`] ??= lane.id;
    }

    for (const t of file.tasks || []) {
      if (!this.db.prepare('SELECT 1 FROM project WHERE id = ?').get(t.project_id)) continue;
      const laneId = laneIdMap.has(t.lane_id) ? t.lane_id : laneByStatus[`${t.project_id}:${t.status}`]
        || laneByStatus[`${t.project_id}:backlog`];
      if (!laneId) continue;
      const status = this.db.prepare('SELECT status FROM lane WHERE id = ?').get(laneId).status;
      const project = this.db.prepare('SELECT * FROM project WHERE id = ?').get(t.project_id);
      const number = t.number || project.next_number;
      const nextNumber = Math.max(project.next_number, number + 1);
      this.db.prepare('UPDATE project SET next_number = ? WHERE id = ?').run(nextNumber, project.id);

      let assigneeId = null;
      if (t.assignee_username) {
        assigneeId = resolveUser(t.assignee_username, 'assignee');
      } else if (t.assignee_id) {
        assigneeId = usersById.has(t.assignee_id) ? t.assignee_id : null;
        if (!assigneeId) warnings.push(`Unknown assignee id '${t.assignee_id}'; cleared.`);
      }
      let startDate = safeDate(t.start_date, 'start date');
      const dueDate = t.due_date || null;
      if (startDate && dueDate && startDate > dueDate) {
        warnings.push(`Start date '${startDate}' is after due date '${dueDate}'; cleared.`);
        startDate = null;
      }

      const taskId = t.id || id();
      const exists = this.db.prepare('SELECT 1 FROM task WHERE id = ?').get(taskId);
      // CR-1 soft merge: legacy `done` tasks become archived on import.
      const importNow = now();
      const archivedAt = t.archived_at || (status === 'done' ? importNow : null);
      const completedAt = status === 'done' ? (t.completed_at || importNow) : null;
      const params = [
        t.project_id, laneId, number, requiredText(t.title, 'Title'), t.notes || '', status,
        PRIORITIES.includes(t.priority) ? t.priority : 'none', dueDate, t.sort_order ?? 0,
        t.created_at || importNow, completedAt,
        KINDS.includes(t.kind) ? t.kind : 'task', t.module_id || null, archivedAt,
        assigneeId, startDate,
      ];
      if (exists) {
        this.db.prepare(
          `UPDATE task SET project_id=?, lane_id=?, number=?, title=?, notes=?, status=?, priority=?, due_date=?,
            sort_order=?, created_at=?, completed_at=?, kind=?, module_id=?, archived_at=?, assignee_id=?, start_date=?
           WHERE id = ?`)
          .run(...params, taskId);
      } else {
        this.db.prepare(
          `INSERT INTO task (id, project_id, lane_id, number, title, notes, status, priority, due_date,
            sort_order, created_at, completed_at, kind, module_id, archived_at, assignee_id, start_date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(taskId, ...params);
      }
      const labels = Array.isArray(t.label_ids) ? t.label_ids : [];
      this.db.prepare('DELETE FROM task_label WHERE task_id = ?').run(taskId);
      const ins = this.db.prepare('INSERT OR IGNORE INTO task_label (task_id, label_id) VALUES (?, ?)');
      for (const lid of labels) ins.run(taskId, lid);
      tasks += 1;
    }

    for (const c of file.comments || []) {
      if (!this.db.prepare('SELECT 1 FROM task WHERE id = ?').get(c.task_id)) continue;
      const body = String(c.body_md ?? '');
      if (!body.trim()) { warnings.push('Empty comment skipped.'); continue; }
      const authorId = resolveUser(c.author_username, 'comment author');
      this.db.prepare(
        `INSERT INTO comment (id, task_id, author_id, body_md, created_at, edited_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET task_id=excluded.task_id, author_id=excluded.author_id,
           body_md=excluded.body_md, created_at=excluded.created_at, edited_at=excluded.edited_at`)
        .run(c.id || id(), c.task_id, authorId, body, c.created_at || now(), c.edited_at ?? null);
    }

    for (const w of file.watchers || []) {
      if (!this.db.prepare('SELECT 1 FROM task WHERE id = ?').get(w.task_id)) continue;
      const watcherId = resolveUser(w.username, 'watcher');
      if (!watcherId) continue;
      this.db.prepare('INSERT OR IGNORE INTO watcher (task_id, user_id) VALUES (?, ?)').run(w.task_id, watcherId);
    }

    for (const c of file.history || []) {
      if (!this.db.prepare('SELECT 1 FROM task WHERE id = ?').get(c.task_id)) continue;
      this.db.prepare(
        'INSERT INTO task_change (task_id, at, field, old_value, new_value) VALUES (?, ?, ?, ?, ?)')
        .run(c.task_id, c.at || now(), c.field || '', c.old_value || '', c.new_value || '');
    }
    this.bump();
    return { projects, tasks, warnings };
  }
}

module.exports = { Store, ValidationError, NotFoundError, STATUS_LABEL, PRIORITY_LABEL, KIND_LABEL };
