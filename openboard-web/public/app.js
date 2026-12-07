// Plank — the whole frontend: auth, sidebar, board, task panel, search, everything.
'use strict';

// ---------- storage helpers (backward-compatible key migration) ----------

function lsGet(newK, oldK) { return localStorage.getItem(newK) ?? localStorage.getItem(oldK); }

const LS_DARK = 'plank-dark', LS_ACCENT = 'plank-accent';

// ---------- state ----------

const EMPTY_DATA = () => ({
  projects: [], lanes: [], labels: [], modules: [], tasks: [], users: [], watchers: [], rev: 0,
});

const S = {
  data: EMPTY_DATA(),
  projectId: null,      // null = Home / global views
  view: 'overview',     // overview | board | list | modules | labels | home | timeline | archive | users | login | setup
  taskId: null,
  me: null,             // {id,username,display_name,is_admin}
  filters: { label: null, module: null, assignee: '', watching: false, overdue: false },
  timeline: { days: 28, anchor: -7, groupBy: 'project', assignee: '', projectFilter: '', overdueOnly: false, _scrollLeft: 0, _scrollTop: 0 },
  homeBoard: { projectFilter: '', overdueOnly: false },
  archiveFilters: { project: '', assignee: '', overdue: false },
  dark: lsGet(LS_DARK, 'ob-dark') || 'system',   // 'system' | '1' (dark) | '0' (light)
  accent: lsGet(LS_ACCENT, 'ob-accent') || 'cyan',
  panelTab: 'details',
  searchIndex: 0,
  adminUsers: null,
};

const COLOR_TOKENS = {
  cyan: '#00ADE6', indigo: '#6E5BF0', blue: '#3D8BF2', teal: '#5FD3C6', green: '#34C759',
  orange: '#E6A23C', pink: '#F25BA0', purple: '#A855F7', red: '#D0453A',
  yellow: '#EAB308', lime: '#84CC16', emerald: '#10B981', fuchsia: '#D946EF', rose: '#F43F5E', slate: '#64748B',
};
// Accent/project picker order: hue-sorted rainbow (red → rose), neutrals last.
// COLOR_TOKENS stays the source of truth; this only controls display order.
const ACCENT_ORDER = ['red', 'orange', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'blue', 'indigo', 'purple', 'fuchsia', 'pink', 'rose', 'slate'];
function accentEntries() {
  const rest = Object.keys(COLOR_TOKENS).filter(k => !ACCENT_ORDER.includes(k)).sort();
  return [...ACCENT_ORDER, ...rest].map(name => [name, COLOR_TOKENS[name]]).filter(([, hex]) => hex);
}
// Label palette: deliberately larger than the accent picker (15) so labels can
// stay distinct across a project. Must stay hex-only — backend stores #RRGGBB.
// Sorted in rainbow hue order (bright → dark within each hue), neutrals last.
const LABEL_COLORS = [
  '#EF4444', '#B91C1C', '#D0453A', '#9A3412', '#EA580C', '#F97316', '#E6A23C', '#CA8A04', '#FBBF24', '#EAB308', '#A3E635', '#84CC16',
  '#4D7C0F', '#34C759', '#4ADE80', '#15803D', '#10B981', '#5FD3C6', '#0D9488', '#22D3EE', '#0E7490', '#00ADE6', '#0EA5E9', '#60A5FA',
  '#3D8BF2', '#1D4ED8', '#6E5BF0', '#7C3AED', '#A855F7', '#D946EF', '#EC4899', '#F25BA0', '#F43F5E', '#64748B', '#475569', '#8E8E93',
];
const STATUS_COLORS = { backlog: '#A0A0A6', todo: '#3D8BF2', doing: '#E6A23C', done: '#34C759' };
const ICON_EMOJI = {
  folder: '📁', hammer: '🔨', globe: '🌐', briefcase: '💼', house: '🏠', wrench: '🔧',
  pencil: '✏️', book: '📚', rocket: '🚀', flag: '🏁', heart: '❤️', cart: '🛒',
  chart: '📈', bolt: '⚡', gear: '⚙️', star: '⭐', camera: '📷', music: '🎵',
};
const TYPE_ICONS = { task: '○', bug: '●', feature: '◇', improvement: '↗' };
const PRIORITY_LABEL = { none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
const KIND_LABEL = { task: 'Task', bug: 'Bug', feature: 'Feature', improvement: 'Improvement' };
const FILTER_KEY = 'plank-filters';

const $ = sel => document.querySelector(sel);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const todayStr = () => new Date().toISOString().slice(0, 10);
function weekStr() { const d = new Date(); d.setDate(d.getDate() + 7); return d.toISOString().slice(0, 10); }
function fmtTime(ts) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ---------- filters (persisted) ----------

function loadFilters() {
  try {
    const f = JSON.parse(lsGet(FILTER_KEY, 'ob-filters') || '{}');
    S.filters.assignee = f.assignee || '';
    S.filters.watching = !!f.watching;
    S.filters.overdue = !!f.overdue;
  } catch { /* ignore */ }
}
function saveFilters() {
  localStorage.setItem(FILTER_KEY, JSON.stringify({
    assignee: S.filters.assignee, watching: S.filters.watching, overdue: S.filters.overdue,
  }));
  localStorage.removeItem('ob-filters');
}

// ---------- timeline prefs (persisted) ----------

const TL_KEY = 'plank-timeline';
function loadTimeline() {
  try {
    const t = JSON.parse(lsGet(TL_KEY, 'ob-timeline') || '{}');
    if (typeof t.days === 'number' && [14, 28, 42, 56].includes(t.days)) S.timeline.days = t.days;
    if (typeof t.anchor === 'number' && isFinite(t.anchor)) S.timeline.anchor = Math.max(-365, Math.min(365, t.anchor));
    if (['project', 'assignee'].includes(t.groupBy)) S.timeline.groupBy = t.groupBy;
    if (typeof t.assignee === 'string') S.timeline.assignee = t.assignee;
    if (typeof t.projectFilter === 'string') S.timeline.projectFilter = t.projectFilter;
    S.timeline.overdueOnly = !!t.overdueOnly;
    // legacy hideDone ignored (Done == Archive, no Done lane)
  } catch { /* ignore */ }
}
function saveTimeline() {
  try {
    localStorage.setItem(TL_KEY, JSON.stringify({
      days: S.timeline.days, anchor: S.timeline.anchor, groupBy: S.timeline.groupBy,
      assignee: S.timeline.assignee, projectFilter: S.timeline.projectFilter,
      overdueOnly: S.timeline.overdueOnly,
    }));
    localStorage.removeItem('ob-timeline');
  } catch { /* ignore */ }
}

// ---------- home board prefs (persisted) ----------

const HB_KEY = 'plank-home-board';
function loadHomeBoard() {
  try {
    const hb = JSON.parse(lsGet(HB_KEY, 'ob-home-board') || '{}');
    if (typeof hb.projectFilter === 'string') S.homeBoard.projectFilter = hb.projectFilter;
    if (typeof hb.overdueOnly === 'boolean') S.homeBoard.overdueOnly = hb.overdueOnly;
    // CR-3: legacy mode/hideDone ignored (Sections removed, Done == Archive).
  } catch { /* ignore */ }
}
function saveHomeBoard() {
  try {
    localStorage.setItem(HB_KEY, JSON.stringify({
      projectFilter: S.homeBoard.projectFilter,
      overdueOnly: S.homeBoard.overdueOnly,
    }));
    localStorage.removeItem('ob-home-board');
  } catch { /* ignore */ }
}

// ---------- archive filters (persisted) ----------
const ARCH_KEY = 'plank-archive-filters';
function loadArchiveFilters() {
  try {
    const f = JSON.parse(localStorage.getItem(ARCH_KEY) || '{}');
    if (typeof f.project === 'string') S.archiveFilters.project = f.project;
    if (typeof f.assignee === 'string') S.archiveFilters.assignee = f.assignee;
    if (typeof f.overdue === 'boolean') S.archiveFilters.overdue = f.overdue;
  } catch { /* ignore */ }
}
function saveArchiveFilters() {
  try { localStorage.setItem(ARCH_KEY, JSON.stringify(S.archiveFilters)); } catch { /* ignore */ }
}

// ---------- nav (persisted: view + project across reloads) ----------

const NAV_KEY = 'plank-nav';
const RESTORABLE_VIEWS = ['home', 'myboard', 'timeline', 'archive', 'users', 'overview', 'board', 'list', 'modules', 'labels'];
function saveNav() {
  if (!S.me) return;
  try {
    const view = (S.view === 'myboard') ? 'home' : S.view;
    localStorage.setItem(NAV_KEY, JSON.stringify({ view, projectId: S.projectId }));
    localStorage.removeItem('ob-nav');
  } catch { /* ignore */ }
}
function goLastHome() {
  S.projectId = null;
  S.view = 'home';
  render();
}
function restoreNav() {
  S.view = 'home';
  try {
    const n = JSON.parse(lsGet(NAV_KEY, 'ob-nav') || '{}');
    if (RESTORABLE_VIEWS.includes(n.view)) S.view = n.view;
    if (S.view === 'myboard') S.view = 'home'; // CR-3: myboard merged into home
    if (typeof n.projectId === 'string') S.projectId = n.projectId;
    if (S.view === 'users' && !(S.me && S.me.is_admin)) S.view = 'home';
    if (['home', 'myboard', 'timeline', 'archive', 'users'].includes(S.view)) S.projectId = null;
  } catch { /* ignore */ }
}

// ---------- api ----------

let authLoop = false;
function onUnauthorized() {
  if (!S.me || S.view === 'login' || S.view === 'setup') return;
  if (authLoop) return;
  authLoop = true;
  S.me = null;
  S.taskId = null;
  S.projectId = null;
  S.view = 'login';
  render();
  setTimeout(() => { authLoop = false; }, 600);
}

async function api(path, options = {}) {
  const res = await fetch('/api' + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) { onUnauthorized(); throw new Error(json.error || 'Login required.'); }
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

async function postJson(path, body) {
  const res = await fetch('/api' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

let toastTimer;
function toast(message, error = false) {
  const node = $('#toast');
  if (!node) return;
  node.textContent = message;
  node.classList.toggle('error', error);
  node.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('hidden'), 3200);
}
function fail(error) { toast(error.message || String(error), true); }

// ---------- derived helpers ----------

const activeProjects = () => S.data.projects.filter(p => !p.archived);
const project = () => S.data.projects.find(p => p.id === S.projectId);
const lanesOf = pid => S.data.lanes.filter(l => l.project_id === pid).sort((a, b) => a.sort_order - b.sort_order);
const labelsOf = pid => S.data.labels.filter(l => l.project_id === pid).sort((a, b) => a.sort_order - b.sort_order);
const modulesOf = pid => S.data.modules.filter(m => m.project_id === pid).sort((a, b) => a.sort_order - b.sort_order);
const tasksOf = (pid, includeArchived = false) => S.data.tasks.filter(t => t.project_id === pid && (includeArchived || !t.archived_at));
const taskById = tid => S.data.tasks.find(t => t.id === tid);
const labelById = lid => S.data.labels.find(l => l.id === lid);
const moduleById = mid => S.data.modules.find(m => m.id === mid);
const userById = uid => (S.data.users || []).find(u => u.id === uid) || null;
const activeUsers = () => (S.data.users || []).filter(u => !u.disabled);
const taskDisplayId = t => {
  const p = S.data.projects.find(p => p.id === t.project_id);
  return `${p ? p.key : 'PRJ'}-${t.number}`;
};

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
function userColor(u) {
  const keys = Object.keys(COLOR_TOKENS);
  let h = 0;
  for (const ch of String((u && u.username) || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLOR_TOKENS[keys[h % keys.length]];
}
function assigneeBadge(t) {
  const b = el('span', 'assignee-badge');
  if (!t.assignee_id) {
    b.classList.add('unassigned');
    b.textContent = '–';
    b.title = 'Unassigned';
    return b;
  }
  const u = userById(t.assignee_id);
  if (!u) {
    b.classList.add('unassigned');
    b.textContent = '–';
    b.title = 'Unknown user (disabled)';
    return b;
  }
  b.textContent = initials(u.display_name);
  b.title = `${u.display_name} (@${u.username})${u.disabled ? ' (disabled)' : ''}`;
  b.style.background = userColor(u);
  return b;
}

function isWatching(tid) {
  return !!S.me && (S.data.watchers || []).some(w => w.task_id === tid && w.user_id === S.me.id);
}

function applyDueClass(t, chip) {
  if (!t.due_date || t.archived_at) return chip;
  const today = todayStr();
  if (t.due_date < today) chip.classList.add('overdue');
  else if (t.due_date <= weekStr()) chip.classList.add('due-soon');
  return chip;
}

function applyTheme() {
  const dark = S.dark === '1' ||
    (S.dark !== '0' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  document.body.classList.toggle('dark', dark);
  const accent = COLOR_TOKENS[S.accent] || COLOR_TOKENS.cyan;
  const p = project();
  const proj = (p && COLOR_TOKENS[p.color]) || accent;
  const root = document.documentElement.style;
  root.setProperty('--accent', accent);
  root.setProperty('--accent-2', accent);
  root.setProperty('--proj-color', proj);
  // --ctx = context accent: the open project's color inside a project,
  // otherwise the global accent. Project-scoped surfaces read --ctx.
  root.setProperty('--ctx', proj);
}

// ---------- rendering: shell ----------

function renderSidebar() {
  const list = $('#project-list');
  list.innerHTML = '';
  for (const p of activeProjects()) {
    const btn = el('button', 'project-item' + (p.id === S.projectId ? ' active' : ''));
    const icon = el('span', 'project-icon', projectIconOf(p));
    btn.appendChild(icon);
    btn.appendChild(el('span', null, p.name));
    btn.appendChild(el('span', 'project-key', p.key));
    btn.onclick = () => selectProject(p.id);
    list.appendChild(btn);
  }
  $('#btn-home').classList.toggle('active', S.projectId === null && (S.view === 'home' || S.view === 'myboard'));
  const tl = $('#btn-timeline');
  if (tl) tl.classList.toggle('active', S.view === 'timeline');
  const ub = $('#btn-users');
  if (ub) ub.classList.toggle('active', S.view === 'users');
}

function projectIconOf(p) { return ICON_EMOJI[p.icon] || (p.icon && p.icon.length <= 4 ? p.icon : '📁'); }

function renderTabs() {
  const tabs = $('#tabs');
  tabs.innerHTML = '';
  if (S.view === 'users') return;
  if (project()) {
    for (const [key, label] of [['overview', 'Overview'], ['board', 'Board'], ['list', 'List'], ['modules', 'Modules'], ['labels', 'Labels']]) {
      const btn = el('button', 'tab' + (S.view === key ? ' active' : ''), label);
      btn.onclick = () => { S.view = key; render(); };
      tabs.appendChild(btn);
    }
    return;
  }
  // CR-3: Home is now a single My Board view (Sections removed). No tabs for global views.
}

function renderTopbar() {
  const p = project();
  const usersView = S.view === 'users';
  const timelineView = S.view === 'timeline';
  const archiveView = S.view === 'archive';
  const homeView = S.view === 'home' || S.view === 'myboard';
  const title = $('#project-title');
  const label = usersView ? 'Settings / Users'
    : timelineView ? 'Timeline'
    : archiveView ? 'Archive'
    : homeView ? 'My Board'
    : (p ? `${projectIconOf(p)} ${p.name}` : 'My Board');
  title.textContent = label;
  $('#btn-new-task').style.display = (p && !usersView) ? '' : 'none';
  const ps = $('#btn-project-settings');
  if (ps) ps.style.display = (p && !usersView) ? '' : 'none';
  $('#btn-search').style.display = S.me ? '' : 'none';
  const bs = $('#btn-shortcuts');
  if (bs) bs.style.display = S.me ? '' : 'none';
}

function renderUserBox() {
  const name = $('#me-name');
  if (name) name.textContent = S.me ? S.me.display_name : '';
  const lo = $('#btn-logout');
  if (lo) lo.style.display = S.me ? '' : 'none';
  const ub = $('#btn-users');
  if (ub) ub.style.display = (S.me && S.me.is_admin) ? '' : 'none';
  const tb = $('#btn-theme');
  if (tb) {
    tb.title = 'Theme: ' + (S.dark === 'system' ? 'System' : S.dark === '1' ? 'Dark' : 'Light');
    const holder = tb.querySelector('.icon');
    if (holder) holder.innerHTML = themeIconSvg();
  }
}

// Theme toggle icon follows the current setting (Iris-style 16px outline,
// currentColor stroke): sun = light, moon = dark, monitor = follow system.
function themeIconSvg() {
  if (S.dark === '1') {
    return '<svg viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>';
  }
  if (S.dark === '0') {
    return '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  }
  return '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>';
}

function render() {
  applyTheme();
  if (S.view === 'login' || S.view === 'setup') return renderAuth();
  saveNav();
  $('#auth-screen').classList.add('hidden');
  $('#app').classList.remove('hidden');
  renderSidebar();
  renderUserBox();
  renderTopbar();
  renderTabs();
  renderContent();
  renderTaskPanel();
}

function renderContent() {
  const content = $('#content');
  content.innerHTML = '';
  content.classList.toggle('timeline-view', S.view === 'timeline');
  if (S.view === 'home' || S.view === 'myboard') { S.projectId = null; S.view = 'home'; return renderHome(content); }
  if (S.view === 'timeline') { S.projectId = null; return renderTimeline(content); }
  if (S.view === 'archive') return renderArchive(content);
  if (S.view === 'users') return renderUsers(content);
  if (!project()) { S.projectId = null; S.view = 'home'; return renderHome(content); }
  if (S.view === 'overview') return renderOverview(content);
  if (S.view === 'board') return renderBoard(content);
  if (S.view === 'list') return renderList(content);
  if (S.view === 'modules') return renderModules(content);
  if (S.view === 'labels') return renderLabels(content);
}

function selectProject(pid) {
  S.projectId = pid;
  if (!['board', 'list', 'modules', 'labels', 'overview'].includes(S.view)) S.view = 'board';
  S.taskId = null;
  S.filters.label = null;
  S.filters.module = null;
  render();
}

function selectTask(tid) {
  S.taskId = tid;
  render();
  const card = document.querySelector(`.card[data-id="${tid}"]`);
  if (card) card.scrollIntoView({ block: 'nearest' });
}

// ---------- cards ----------

function visibleTasks() {
  const p = project();
  if (!p) return [];
  // Done == Archive: tasksOf already excludes archived; also exclude legacy done.
  let tasks = tasksOf(p.id).filter(t => t.status !== 'done');
  if (S.filters.label) tasks = tasks.filter(t => (t.label_ids || []).includes(S.filters.label));
  if (S.filters.module) tasks = tasks.filter(t => t.module_id === S.filters.module);
  if (S.filters.assignee) {
    if (S.filters.assignee === 'me') tasks = tasks.filter(t => S.me && t.assignee_id === S.me.id);
    else if (S.filters.assignee === 'none') tasks = tasks.filter(t => !t.assignee_id);
    else tasks = tasks.filter(t => t.assignee_id === S.filters.assignee);
  }
  if (S.filters.watching) tasks = tasks.filter(t => isWatching(t.id));
  if (S.filters.overdue) tasks = tasks.filter(t => t.due_date && t.due_date < todayStr());
  return tasks;
}

function dateRangeText(t) {
  if (t.start_date && t.due_date) return `${t.start_date} – ${t.due_date}`;
  if (t.start_date) return `Start ${t.start_date}`;
  if (t.due_date) return `Due ${t.due_date}`;
  return '';
}

function cardNode(t, draggable = true) {
  const card = el('div', 'card' + (t.id === S.taskId ? ' selected' : ''));
  card.dataset.id = t.id;
  card.draggable = draggable;

  const top = el('div', 'card-top');
  top.appendChild(el('span', 'type-ico', TYPE_ICONS[t.kind] || '◻︎'));
  top.appendChild(el('span', 'card-id', taskDisplayId(t)));
  if (t.priority !== 'none') {
    const bars = el('span', `prio-bars prio-${t.priority}`);
    const on = { low: 1, medium: 2, high: 2, urgent: 3 }[t.priority] || 1;
    for (let i = 0; i < 3; i++) {
      const bar = el('i');
      if (i < on) bar.classList.add('on');
      bars.appendChild(bar);
    }
    top.appendChild(bars);
  }
  const badge = assigneeBadge(t);
  badge.classList.add('card-assignee');
  top.appendChild(badge);
  card.appendChild(top);

  const title = el('div', 'card-title', t.title + (t.archived_at ? ' (archived)' : ''));
  card.appendChild(title);

  const meta = el('div', 'card-meta');
  for (const lid of (t.label_ids || [])) {
    const label = labelById(lid);
    if (!label) continue;
    const chip = el('span', 'chip');
    const dot = el('span', 'dot');
    dot.style.background = label.color;
    chip.appendChild(dot);
    chip.appendChild(el('span', null, label.name));
    meta.appendChild(chip);
  }
  if (t.module_id) {
    const m = moduleById(t.module_id);
    if (m) meta.appendChild(el('span', 'chip', m.name));
  }
  if (t.start_date || t.due_date) {
    const chip = el('span', 'chip date-chip', dateRangeText(t));
    if (t.due_date && !t.archived_at) applyDueClass(t, chip);
    meta.appendChild(chip);
  }
  if (t.watcher_count > 0) {
    const chip = el('span', 'chip eye-chip');
    const icon = el('span', 'icon');
    icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/></svg>';
    chip.appendChild(icon);
    chip.appendChild(el('span', null, String(t.watcher_count)));
    meta.appendChild(chip);
  }
  if (meta.children.length) card.appendChild(meta);

  card.onclick = () => { selectTask(t.id); openPanel(); };
  return card;
}

// ---------- filters bar ----------

function renderFilterBar() {
  const row = el('div', 'toolbar-row filter-bar');

  const field = el('label', 'filter-field');
  field.appendChild(el('span', 'filter-label', 'Assignee'));
  const sel = document.createElement('select');
  const opts = [['', 'All'], ['me', 'Me'], ['none', 'Unassigned'],
    ...activeUsers().map(u => [u.id, u.display_name])];
  for (const [val, text] of opts) { const o = el('option', null, text); o.value = val; sel.appendChild(o); }
  sel.value = S.filters.assignee;
  sel.onchange = () => { S.filters.assignee = sel.value; saveFilters(); render(); };
  field.appendChild(sel);
  row.appendChild(field);

  const watchBtn = el('button', 'ghost-btn toggle' + (S.filters.watching ? ' on' : ''), 'Watching');
  watchBtn.onclick = () => { S.filters.watching = !S.filters.watching; saveFilters(); render(); };
  row.appendChild(watchBtn);

  const overBtn = el('button', 'ghost-btn toggle' + (S.filters.overdue ? ' on' : ''), 'Overdue');
  overBtn.onclick = () => { S.filters.overdue = !S.filters.overdue; saveFilters(); render(); };
  row.appendChild(overBtn);

  if (S.filters.label) {
    const label = labelById(S.filters.label);
    const note = el('span', 'filter-note', `Label: ${label ? label.name : ''} ×`);
    note.onclick = () => { S.filters.label = null; render(); };
    row.appendChild(note);
  }
  if (S.filters.module) {
    const m = moduleById(S.filters.module);
    const note = el('span', 'filter-note', `Module: ${m ? m.name : ''} ×`);
    note.onclick = () => { S.filters.module = null; render(); };
    row.appendChild(note);
  }
  return row;
}

// ---------- board ----------

// Default lanes mirror the backend rule: backlog, oldest todo, oldest doing.
// Names are ignored (users may rename them); sort_order decides the oldest.
function isDefaultLane(lane, allLanes) {
  const lanes = allLanes || lanesOf(lane.project_id);
  if (!lanes.every(l => l.status)) {
    return lanes.slice(0, 3).some(l => l.id === lane.id);
  }
  const defaults = [
    lanes.find(l => l.status === 'backlog'),
    lanes.find(l => l.status === 'todo'),
    lanes.find(l => l.status === 'doing'),
  ].filter(Boolean);
  return defaults.some(l => l.id === lane.id);
}

function renderBoard(content) {
  const p = project();
  const board = el('div', 'board');
  const GEAR_SVG = '<span class="icon"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.5a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.5h4l.4-2.5a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z"/></svg></span>';
  const TRASH_SVG = '<span class="icon"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6.5 7l.7 12a2 2 0 0 0 2 1.9h5.6a2 2 0 0 0 2-1.9l.7-12"/><path d="M10 11v6M14 11v6"/></svg></span>';

  content.appendChild(renderFilterBar());

  const tasks = visibleTasks();
  // CR-1: hide legacy Done lanes (kept in DB for compat, never shown).
  const projectLanes = lanesOf(p.id).filter(l => l.status !== 'done');
  for (const lane of projectLanes) {
    const laneTasks = tasks.filter(t => t.lane_id === lane.id)
      .sort((a, b) => a.sort_order - b.sort_order);
    const laneEl = el('div', 'lane');
    laneEl.dataset.lane = lane.id;

    const header = el('div', 'lane-header');
    const dot = el('span', 'lane-status-dot');
    dot.style.background = STATUS_COLORS[lane.status];
    header.appendChild(dot);
    header.appendChild(el('span', 'lane-name', lane.name));
    header.appendChild(el('span', 'lane-count', laneTasks.length));

    if (!isDefaultLane(lane, projectLanes)) {
      const actions = el('div', 'label-actions');
      actions.style.marginLeft = 'auto';
      const edit = document.createElement('button');
      edit.className = 'icon-btn';
      edit.title = 'Edit lane';
      edit.setAttribute('aria-label', `Edit lane ${lane.name}`);
      edit.innerHTML = GEAR_SVG;
      edit.onclick = e => { e.stopPropagation(); openEditLane(lane.id); };
      const del = document.createElement('button');
      del.className = 'icon-btn danger-btn';
      del.title = 'Delete lane';
      del.setAttribute('aria-label', `Delete lane ${lane.name}`);
      del.innerHTML = TRASH_SVG;
      del.onclick = async e => {
        e.stopPropagation();
        const count = tasksOf(p.id).filter(t => t.lane_id === lane.id).length;
        if (!confirm(`Delete lane '${lane.name}'? Its ${count} items move to Backlog.`)) return;
        try {
          await api(`/lanes/${lane.id}`, { method: 'DELETE' });
          await refresh();
          toast('Lane deleted.');
        } catch (err) { fail(err); }
      };
      actions.append(edit, del);
      header.appendChild(actions);
    }
    laneEl.appendChild(header);

    const body = el('div', 'lane-body');
    for (const t of laneTasks) body.appendChild(cardNode(t));
    if (!laneTasks.length) body.appendChild(el('div', 'lane-drop-hint', 'Drop items here'));

    // Drag & drop between lanes, in the lane's own order.
    body.addEventListener('dragover', e => {
      e.preventDefault();
      laneEl.classList.add('drag-over');
    });
    body.addEventListener('dragleave', () => laneEl.classList.remove('drag-over'));
    body.addEventListener('drop', async e => {
      e.preventDefault();
      laneEl.classList.remove('drag-over');
      const tid = e.dataTransfer.getData('text/plain');
      if (!tid) return;
      const beforeIds = [...body.querySelectorAll('.card')].map(c => c.dataset.id);
      const sameLane = taskById(tid)?.lane_id === lane.id;
      const others = [...body.querySelectorAll('.card')].filter(c => c.dataset.id !== tid);
      const ids = others.map(c => c.dataset.id);
      let index = ids.length;
      for (let i = 0; i < others.length; i++) {
        const rect = others[i].getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) { index = i; break; }
      }
      ids.splice(index, 0, tid);
      const samePosition = sameLane && beforeIds.indexOf(tid) === index;
      try {
        await api('/reorder', { method: 'POST', body: { lane_id: lane.id, task_ids: ids } });
        await refresh();
        if (!samePosition) toast(`Moved to ${lane.name}`);
      } catch (err) { fail(err); }
    });

    body.appendChild(addCardButton(lane));
    laneEl.appendChild(body);
    board.appendChild(laneEl);
  }

  const addLane = el('button', 'add-card', '+ New lane');
  addLane.style.minWidth = '140px';
  addLane.onclick = () => openNewLane();
  board.appendChild(addLane);

  content.appendChild(board);
  bindCardDrag();
}

function addCardButton(lane) {
  const btn = el('button', 'add-card', '+ Add item');
  btn.onclick = () => openNewTask(lane.id);
  return btn;
}

function bindCardDrag() {
  ensureArchiveTray();
  document.querySelectorAll('.card[draggable="true"]').forEach(card => {
    card.addEventListener('dragstart', e => {
      e.dataTransfer.setData('text/plain', card.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
      window._archiveDragId = card.dataset.id;
      window._archiveDragCard = card;
      showArchiveTray();
      requestAnimationFrame(() => card.classList.add('dragging'));
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      if (!window._archiveDropHappened) hideArchiveTray();
      window._archiveDropHappened = false;
      window._archiveDragId = null;
      window._archiveDragCard = null;
    });
  });
}

// ---------- CR-1: archive tray (reveal on drag, postcard submit) ----------
let _trayBound = false;
function ensureArchiveTray() {
  const tray = $('#archive-tray');
  if (!tray || _trayBound) return;
  _trayBound = true;
  tray.addEventListener('dragover', e => {
    if (!window._archiveDragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    tray.classList.add('drag-over');
  });
  tray.addEventListener('dragleave', () => tray.classList.remove('drag-over'));
  tray.addEventListener('drop', async e => {
    e.preventDefault();
    tray.classList.remove('drag-over');
    const tid = window._archiveDragId || e.dataTransfer.getData('text/plain');
    const card = window._archiveDragCard;
    // Capture the real target BEFORE hiding the tray (hidden = display:none → zero rect).
    const targetRect = (document.querySelector('#btn-archive') || tray).getBoundingClientRect();
    window._archiveDropHappened = true;
    if (!tid) { hideArchiveTray(); return; }
    await archiveWithPostcard(tid, card, targetRect);
    window._archiveDragId = null;
    window._archiveDragCard = null;
  });
}
function showArchiveTray() {
  const tray = $('#archive-tray');
  if (!tray) return;
  tray.classList.remove('drag-over');
  tray.classList.remove('hidden');
  tray.setAttribute('aria-hidden', 'false');
}
function hideArchiveTray() {
  const tray = $('#archive-tray');
  if (!tray) return;
  tray.classList.remove('drag-over');
  tray.classList.add('hidden');
  tray.setAttribute('aria-hidden', 'true');
}
function resolveArchiveTargetRect() {
  const btn = document.querySelector('#btn-archive');
  if (btn) return btn.getBoundingClientRect();
  const tray = $('#archive-tray');
  // Only measure the tray when it is actually visible; a hidden tray has a zero rect.
  if (tray && getComputedStyle(tray).visibility !== 'hidden' && tray.getClientRects().length) {
    return tray.getBoundingClientRect();
  }
  return { left: window.innerWidth - 100, top: window.innerHeight / 2, width: 0, height: 0 };
}
async function archiveWithPostcard(tid, cardEl, targetRect) {
  const t = taskById(tid);
  const layer = $('#postcard-layer');
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const doApi = async () => {
    try {
      await api(`/tasks/${tid}/archive`, { method: 'POST' });
      await refresh();
      const tray = $('#archive-tray');
      if (tray) { tray.classList.remove('hidden'); tray.classList.add('bump'); setTimeout(() => { tray.classList.add('hidden'); tray.classList.remove('bump'); }, 600); }
      toast(`📮 ${t ? taskDisplayId(t) : 'Task'} submitted to Archive`);
    } catch (err) { fail(err); }
  };
  if (!layer || reduceMotion || !cardEl) { hideArchiveTray(); await doApi(); return; }
  try {
    const r = cardEl.getBoundingClientRect();
    const tr = targetRect || resolveArchiveTargetRect();
    const fly = document.createElement('div');
    fly.className = 'postcard-fly';
    const proj = t ? S.data.projects.find(p => p.id === t.project_id) : null;
    fly.innerHTML = `<div class="pc-stamp">${proj ? projectIconOf(proj) : '📁'}</div>` +
      `<div class="pc-id">${t ? taskDisplayId(t) : ''} · POSTCARD</div>` +
      `<div class="pc-title">${esc(t ? t.title : 'Archived')}</div>` +
      `<div class="pc-postmark">Submitted ${new Date().toISOString().slice(0, 10)} → Archive ✈️</div>`;
    fly.style.left = r.left + 'px';
    fly.style.top = r.top + 'px';
    layer.appendChild(fly);
    const dx = (tr.left + tr.width / 2) - (r.left + r.width / 2);
    const dy = (tr.top + tr.height / 2) - (r.top + r.height / 2);
    requestAnimationFrame(() => {
      fly.style.transform = `translate(${dx}px, ${dy}px) rotate(8deg) scale(.55)`;
      fly.style.opacity = '.15';
    });
    // Hide the tray only once the postcard is in flight, not before measuring the target.
    setTimeout(hideArchiveTray, 120);
    await new Promise(res => setTimeout(res, 620));
    fly.remove();
  } catch { /* fall through to API */ }
  await doApi();
}

// ---------- list ----------

function taskTableNode(tasks, { showProject = false, showActions = false } = {}) {
  // CR-4: shared List/Archive table. Fixed layout so widths stay consistent across projects;
  // Title flexes and truncates with ... (full text in tooltip).
  const table = el('table', 'list-table' + (showProject ? ' has-project' : ''));
  const head = el('tr');
  const cols = [
    ['ID', 'col-id'], ['Title', 'col-title'], ['Owner', 'col-owner'],
  ];
  if (showProject) cols.push(['Project', 'col-project']);
  cols.push(['Lane', 'col-lane'], ['Type', 'col-type']);
  // Archive (showActions) drops Priority + Labels to fit horizontally; List keeps them.
  if (!showActions) cols.push(['Priority', 'col-priority']);
  cols.push(['Start', 'col-date'], ['Due', 'col-date']);
  if (!showActions) cols.push(['Labels', 'col-labels']);
  if (showActions) cols.push(['Archived', 'col-archived'], ['Actions', 'col-actions']);
  for (const [h, cls] of cols) head.appendChild(el('th', cls, h));
  const thead = el('thead'); thead.appendChild(head); table.appendChild(thead);
  const tbody = el('tbody');
  for (const t of tasks) {
    const row = el('tr');
    row.appendChild(el('td', 'card-id col-id', taskDisplayId(t)));
    // td stays a table-cell; flex lives on inner wrapper so border-collapse is preserved.
    const title = el('td', 'col-title title-cell');
    const titleInner = el('div', 'title-cell-inner');
    titleInner.appendChild(el('span', 'type-ico', TYPE_ICONS[t.kind] || '◻︎'));
    const name = el('span', 'ellipsis', t.title);
    name.title = t.title;
    titleInner.appendChild(name);
    title.appendChild(titleInner);
    title.title = t.title;
    row.appendChild(title);
    const owner = el('td', 'col-owner');
    owner.appendChild(assigneeBadge(t));
    row.appendChild(owner);
    if (showProject) {
      const p = S.data.projects.find(p => p.id === t.project_id);
      const pc = el('td', 'col-project', p ? `${projectIconOf(p)} ${p.name}` : '');
      pc.title = p ? p.name : '';
      row.appendChild(pc);
    }
    const lane = S.data.lanes.find(l => l.id === t.lane_id);
    const laneTd = el('td', 'col-lane', lane ? lane.name : '');
    laneTd.title = lane ? lane.name : '';
    row.appendChild(laneTd);
    row.appendChild(el('td', 'col-type', KIND_LABEL[t.kind]));
    // Archive (showActions) omits Priority + Labels cells to match header.
    if (!showActions) row.appendChild(el('td', 'col-priority', PRIORITY_LABEL[t.priority]));
    row.appendChild(el('td', 'card-id col-date', t.start_date || ''));
    row.appendChild(el('td', 'card-id col-date', t.due_date || ''));
    if (!showActions) {
      const labels = el('td', 'col-labels');
      for (const lid of (t.label_ids || [])) {
        const l = labelById(lid);
        if (!l) continue;
        const chip = el('span', 'chip');
        const dot = el('span', 'dot');
        dot.style.background = l.color;
        chip.appendChild(dot);
        chip.appendChild(el('span', null, l.name));
        labels.appendChild(chip);
      }
      row.appendChild(labels);
    }
    if (showActions) {
      row.appendChild(el('td', 'card-id col-date col-archived', t.archived_at ? fmtTime(t.archived_at) : ''));
      const act = el('td', 'col-actions');
      act.style.whiteSpace = 'nowrap';
      const restore = el('button', 'ghost-btn', 'Restore');
      restore.style.padding = '4px 10px';
      restore.onclick = async e => {
        e.stopPropagation();
        try { await api(`/tasks/${t.id}/restore`, { method: 'POST' }); await refresh(); toast(`Restored ${taskDisplayId(t)}`); }
        catch (err) { fail(err); }
      };
      const del = el('button', 'ghost-btn', 'Delete');
      del.style.padding = '4px 10px';
      del.style.marginLeft = '6px';
      del.onclick = async e => {
        e.stopPropagation();
        if (!confirm(`Delete ${taskDisplayId(t)} “${t.title}” for good? This cannot be undone.`)) return;
        try { await api(`/tasks/${t.id}?yes=1`, { method: 'DELETE' }); await refresh(); toast(`Deleted ${taskDisplayId(t)}`); }
        catch (err) { fail(err); }
      };
      act.appendChild(restore);
      act.appendChild(del);
      row.appendChild(act);
    }
    row.onclick = () => { selectTask(t.id); openPanel(); };
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  return table;
}

function renderList(content) {
  const p = project();
  content.appendChild(renderFilterBar());
  const tasks = visibleTasks().sort((a, b) =>
    a.lane_id === b.lane_id ? a.sort_order - b.sort_order : laneOrder(p.id, a.lane_id) - laneOrder(p.id, b.lane_id));
  if (!tasks.length) return emptyState(content, 'No work items yet', 'Add the first one from the board or + New item.');
  const wrap = el('div', 'list-wrap');
  wrap.appendChild(taskTableNode(tasks, { showProject: false, showActions: false }));
  content.appendChild(wrap);
}

function laneOrder(pid, laneId) {
  return lanesOf(pid).findIndex(l => l.id === laneId);
}

// ---------- overview ----------

function renderOverview(content) {
  const p = project();
  // CR-1: Done == Archive. Progress counts archived as done (legacy done kept for compat).
  const all = tasksOf(p.id, true);
  const done = all.filter(t => t.archived_at || t.status === 'done');
  // tasksOf excludes archived; also exclude legacy done so open == visible board.
  const tasks = tasksOf(p.id).filter(t => t.status !== 'done');
  const open = tasks;
  const today = todayStr();
  const week = weekStr();
  const overdue = open.filter(t => t.due_date && t.due_date < today);
  const dueWeek = open.filter(t => t.due_date && t.due_date >= today && t.due_date <= week);
  const doing = open.filter(t => t.status === 'doing');

  const grid = el('div', 'overview-grid');
  grid.appendChild(overviewCard('Progress', `${done.length} of ${all.length} done`, all.length ? done.length / all.length : 0));
  grid.appendChild(overviewCard('In Progress', `${doing.length} items`, null, doing));
  grid.appendChild(overviewCard('Overdue', `${overdue.length} items`, null, overdue));
  grid.appendChild(overviewCard('Due this week', `${dueWeek.length} items`, null, dueWeek));
  content.appendChild(grid);

  // By-assignee breakdown: every non-archived task lands in exactly one bucket.
  const users = activeUsers();
  const counts = new Map(users.map(u => [u.id, 0]));
  let unassigned = 0;
  for (const t of tasks) {
    if (t.assignee_id && counts.has(t.assignee_id)) counts.set(t.assignee_id, counts.get(t.assignee_id) + 1);
    else unassigned += 1;
  }
  const byAssignee = el('div', 'overview-card');
  byAssignee.style.marginTop = '14px';
  byAssignee.appendChild(el('h3', null, 'By assignee'));
  for (const u of users) {
    const row = el('div', 'mini-task');
    row.appendChild(assigneeBadge({ assignee_id: u.id }));
    row.appendChild(el('span', 'mini-title', u.display_name));
    row.appendChild(el('span', 'label-count', `${counts.get(u.id)}`));
    row.onclick = () => { S.filters.assignee = u.id; S.view = 'board'; render(); };
    byAssignee.appendChild(row);
  }
  {
    const row = el('div', 'mini-task');
    row.appendChild(assigneeBadge({ assignee_id: null }));
    row.appendChild(el('span', 'mini-title', 'Unassigned'));
    row.appendChild(el('span', 'label-count', `${unassigned}`));
    row.onclick = () => { S.filters.assignee = 'none'; S.view = 'board'; render(); };
    byAssignee.appendChild(row);
  }
  content.appendChild(byAssignee);

  const labelStats = el('div', 'overview-card');
  labelStats.style.marginTop = '14px';
  labelStats.appendChild(el('h3', null, 'Labels'));
  for (const l of labelsOf(p.id)) {
    const withLabelAll = all.filter(t => (t.label_ids || []).includes(l.id));
    const withLabel = tasks.filter(t => (t.label_ids || []).includes(l.id));
    const lDone = withLabelAll.filter(t => t.archived_at || t.status === 'done');
    const row = el('div', 'mini-task');
    const dot = el('span', 'label-dot');
    dot.style.background = l.color;
    row.appendChild(dot);
    row.appendChild(el('span', null, l.name));
    row.appendChild(el('span', 'label-count', `${lDone.length}/${withLabelAll.length} done`));
    row.onclick = () => { S.filters.label = l.id; S.view = 'board'; render(); };
    labelStats.appendChild(row);
  }
  content.appendChild(labelStats);
}

function overviewCard(title, subtitle, ratio, tasks) {
  const card = el('div', 'overview-card');
  card.appendChild(el('h3', null, title));
  card.appendChild(el('div', 'overview-num', subtitle.split(' ')[0]));
  card.appendChild(el('div', 'hint', subtitle));
  if (ratio !== null && ratio !== undefined) {
    const bar = el('div', 'progress-bar');
    const fill = el('i');
    fill.style.width = `${Math.round(ratio * 100)}%`;
    bar.appendChild(fill);
    card.appendChild(bar);
  }
  if (tasks) {
    for (const t of tasks.slice(0, 5)) {
      const row = el('div', 'mini-task');
      row.appendChild(assigneeBadge(t));
      row.appendChild(el('span', 'card-id', taskDisplayId(t)));
      row.appendChild(el('span', 'mini-title', t.title));
      row.onclick = () => { selectTask(t.id); openPanel(); };
      card.appendChild(row);
    }
    if (tasks.length > 5) card.appendChild(el('div', 'hint', `…and ${tasks.length - 5} more`));
  }
  return card;
}

// ---------- modules & labels ----------

function renderModules(content) {
  const p = project();
  const row = el('div', 'toolbar-row');
  const add = el('button', 'ghost-btn', '+ New module');
  add.onclick = () => openNewModule();
  row.appendChild(add);
  content.appendChild(row);

  const GEAR_SVG = '<span class="icon"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.5a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.5h4l.4-2.5a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z"/></svg></span>';
  const TRASH_SVG = '<span class="icon"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6.5 7l.7 12a2 2 0 0 0 2 1.9h5.6a2 2 0 0 0 2-1.9l.7-12"/><path d="M10 11v6M14 11v6"/></svg></span>';

  const grid = el('div', 'module-grid');
  const allModules = modulesOf(p.id);
  if (!allModules.length) {
    emptyState(content, 'No modules yet', 'Create the first module to group work items.');
    return;
  }
  for (const m of allModules) {
    const card = el('div', 'module-card');
    card.onclick = () => { S.filters.module = m.id; S.view = 'board'; render(); };
    const head = el('div', 'module-head');
    head.appendChild(el('h3', null, m.name));
    const actions = el('div', 'label-actions');
    const edit = document.createElement('button');
    edit.className = 'icon-btn';
    edit.title = `Edit '${m.name}' (name and description)`;
    edit.setAttribute('aria-label', `Edit module ${m.name}`);
    edit.innerHTML = GEAR_SVG;
    edit.onclick = e => { e.stopPropagation(); openEditModule(m.id); };
    const del = document.createElement('button');
    del.className = 'icon-btn danger-btn';
    del.title = 'Delete module';
    del.setAttribute('aria-label', `Delete module ${m.name}`);
    del.innerHTML = TRASH_SVG;
    del.onclick = async e => {
      e.stopPropagation();
      if (!confirm(`Delete module '${m.name}'? Its items stay but lose the module.`)) return;
      try { await api(`/modules/${m.id}`, { method: 'DELETE' }); await refresh(); }
      catch (err) { fail(err); }
    };
    actions.append(edit, del);
    head.appendChild(actions);
    card.appendChild(head);
    card.appendChild(el('p', null, m.description || ' '));
    const tasksAll = tasksOf(p.id, true).filter(t => t.module_id === m.id);
    const done = tasksAll.filter(t => t.archived_at || t.status === 'done').length;
    const bar = el('div', 'progress-bar');
    const fill = el('i');
    fill.style.width = tasksAll.length ? `${Math.round(done / tasksAll.length * 100)}%` : '0%';
    bar.appendChild(fill);
    card.appendChild(bar);
    card.appendChild(el('div', 'card-id', `${done}/${tasksAll.length} done · click to filter`));
    grid.appendChild(card);
  }
  content.appendChild(grid);
}

function openEditModule(mid) {
  const m = moduleById(mid);
  if (!m) return;
  modal(`
    <h2>Edit module</h2>
    <div class="form-row"><label>Name</label><input type="text" id="md-edit-name" maxlength="60"></div>
    <div class="form-row"><label>Description</label><input type="text" id="md-edit-desc"></div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-save">Save</button>
    </div>`);
  const nameInput = $('#md-edit-name');
  nameInput.value = m.name;
  $('#md-edit-desc').value = m.description || '';
  const submit = async () => {
    const name = nameInput.value.trim();
    if (!name) { toast('A name is required.', true); return; }
    try {
      await api(`/modules/${m.id}`, { method: 'PATCH', body: { name, description: $('#md-edit-desc').value } });
      closeModal();
      await refresh();
      toast('Module saved.');
    } catch (err) { fail(err); }
  };
  $('#m-save').onclick = submit;
  $('#m-cancel').onclick = closeModal;
  nameInput.focus();
  nameInput.select();
  nameInput.onkeydown = e => { if (e.key === 'Enter') submit(); };
}

function renderLabels(content) {
  const p = project();
  const row = el('div', 'toolbar-row');
  const add = el('button', 'ghost-btn', '+ New label');
  add.onclick = () => openNewLabel();
  row.appendChild(add);
  content.appendChild(row);

  const GEAR_SVG = '<span class="icon"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.5a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.5h4l.4-2.5a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z"/></svg></span>';
  const TRASH_SVG = '<span class="icon"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6.5 7l.7 12a2 2 0 0 0 2 1.9h5.6a2 2 0 0 0 2-1.9l.7-12"/><path d="M10 11v6M14 11v6"/></svg></span>';

  const allLabels = labelsOf(p.id);
  if (!allLabels.length) {
    emptyState(content, 'No labels yet', 'Create the first label to organize work items.');
    return;
  }
  const list = el('div', 'labels-list');
  for (const l of allLabels) {
    const item = el('div', 'label-row');
    const dot = el('span', 'label-dot');
    dot.style.background = l.color;
    item.appendChild(dot);
    item.appendChild(el('span', 'label-name', l.name));
    const tasks = tasksOf(p.id).filter(t => (t.label_ids || []).includes(l.id));
    item.appendChild(el('span', 'label-count', `${tasks.length} items`));
    const actions = el('div', 'label-actions');
    const settings = document.createElement('button');
    settings.className = 'icon-btn';
    settings.title = `Edit '${l.name}' (name and color)`;
    settings.setAttribute('aria-label', `Edit label ${l.name}`);
    settings.innerHTML = GEAR_SVG;
    settings.onclick = () => openEditLabel(l.id);
    const del = document.createElement('button');
    del.className = 'icon-btn danger-btn';
    del.title = 'Delete label';
    del.setAttribute('aria-label', `Delete label ${l.name}`);
    del.innerHTML = TRASH_SVG;
    del.onclick = async () => {
      if (!confirm(`Delete label '${l.name}' from its items?`)) return;
      try { await api(`/labels/${l.id}`, { method: 'DELETE' }); await refresh(); }
      catch (err) { fail(err); }
    };
    actions.append(settings, del);
    item.appendChild(actions);
    list.appendChild(item);
  }
  content.appendChild(list);
}

function openEditLabel(lid) {
  const l = labelById(lid);
  if (!l) return;
  modal(`
    <h2>Edit label</h2>
    <div class="form-row"><label>Name</label><input type="text" id="lb-edit-name" maxlength="60"></div>
    <div class="form-row"><label>Color</label><div class="color-swatches wrap" id="lb-edit-colors"></div></div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-save">Save</button>
    </div>`);
  const nameInput = $('#lb-edit-name');
  nameInput.value = l.name;
  const getColor = labelColorSwatches($('#lb-edit-colors'), l.color);
  const submit = async () => {
    const name = nameInput.value.trim();
    if (!name) { toast('A name is required.', true); return; }
    try {
      await api(`/labels/${l.id}`, { method: 'PATCH', body: { name, color: getColor() } });
      closeModal();
      await refresh();
      toast('Label saved.');
    } catch (err) { fail(err); }
  };
  $('#m-save').onclick = submit;
  $('#m-cancel').onclick = closeModal;
  nameInput.focus();
  nameInput.select();
  nameInput.onkeydown = e => { if (e.key === 'Enter') submit(); };
}

// ---------- home & archive ----------

function renderHome(content) {
  if (!S.me) return emptyState(content, 'Sign in to see your board', 'Log in to see the work assigned to you.');
  // CR-3: Home is now My Board only (Sections removed). Unified Me-board.
  // Legacy S.view='myboard' kept for back-compat, mapped to home.
  if (S.view === 'myboard') S.view = 'home';
  content.appendChild(renderHomeToolbar());
  return renderHomeBoard(content);
}

// ---------- home: my board (all projects, unified statuses) ----------
// CR-1 soft merge: no Done column. Done == Archive (archived tasks hidden).
const HOME_COLUMNS = [['backlog', 'Backlog'], ['todo', 'To Do'], ['doing', 'In Progress']];
const HOME_PRIO_RANK = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

function renderHomeToolbar() {
  const hb = S.homeBoard;
  const bar = el('div', 'toolbar-row home-board-toolbar');

  const field = el('label', 'filter-field');
  field.appendChild(el('span', 'filter-label', 'Project'));
  const sel = document.createElement('select');
  const opts = [['', 'All projects'], ...activeProjects().map(p => [p.id, `${projectIconOf(p)} ${p.name}`])];
  for (const [value, text] of opts) { const o = el('option', null, text); o.value = value; sel.appendChild(o); }
  sel.value = hb.projectFilter;
  sel.onchange = () => { hb.projectFilter = sel.value; saveHomeBoard(); render(); };
  field.appendChild(sel);
  bar.appendChild(field);

  const overBtn = el('button', 'ghost-btn toggle' + (hb.overdueOnly ? ' on' : ''), 'Overdue');
  overBtn.onclick = () => { hb.overdueOnly = !hb.overdueOnly; saveHomeBoard(); render(); };
  bar.appendChild(overBtn);

  bar.appendChild(el('span', 'myboard-count', `${homeBoardTasks().length} items`));

  return bar;
}

function homeBoardTasks() {
  const hb = S.homeBoard;
  const today = todayStr();
  // CR-3: only assigned to current active user. Done excluded (== Archive).
  let tasks = S.data.tasks.filter(t => !t.archived_at && t.status !== 'done' && S.me && t.assignee_id === S.me.id);
  if (hb.projectFilter) tasks = tasks.filter(t => t.project_id === hb.projectFilter);
  if (hb.overdueOnly) tasks = tasks.filter(t => t.due_date && t.due_date < today);
  return tasks;
}

function homeBoardSort(a, b) {
  const today = todayStr();
  const aOverdue = a.due_date && a.due_date < today ? 0 : 1;
  const bOverdue = b.due_date && b.due_date < today ? 0 : 1;
  if (aOverdue !== bOverdue) return aOverdue - bOverdue;
  if (a.due_date !== b.due_date) {
    if (!a.due_date) return 1;
    if (!b.due_date) return -1;
    return a.due_date < b.due_date ? -1 : 1;
  }
  const aPrio = HOME_PRIO_RANK[a.priority] ?? 4;
  const bPrio = HOME_PRIO_RANK[b.priority] ?? 4;
  if (aPrio !== bPrio) return aPrio - bPrio;
  return (b.created_at || 0) - (a.created_at || 0);
}

function homeBoardCard(t) {
  const wrap = el('div', 'home-board-card');

  // Single project line: dot + name only. ID lives in cardNode, lane lives in column header.
  const project = S.data.projects.find(p => p.id === t.project_id);
  const ctx = el('div', 'global-card-project');
  const dot = el('span', 'project-dot');
  dot.style.background = (project && COLOR_TOKENS[project.color]) || 'var(--accent)';
  ctx.appendChild(dot);
  ctx.appendChild(el('span', 'project-name', project ? `${projectIconOf(project)} ${project.name}` : 'Unknown project'));
  wrap.appendChild(ctx);

  wrap.appendChild(cardNode(t));
  return wrap;
}

function bindHomeColumnDrop(laneEl, body, status) {
  body.addEventListener('dragover', e => {
    e.preventDefault();
    laneEl.classList.add('drag-over');
  });
  body.addEventListener('dragleave', () => laneEl.classList.remove('drag-over'));
  body.addEventListener('drop', async e => {
    e.preventDefault();
    laneEl.classList.remove('drag-over');
    const tid = e.dataTransfer.getData('text/plain');
    if (!tid) return;
    const dragged = taskById(tid);
    if (!dragged) return;

    const lanes = lanesOf(dragged.project_id).filter(l => l.status !== 'done');
    const targetLane = lanes.find(l => l.status === status) || lanes[0];
    if (!targetLane) return;

    const beforeIds = [...body.querySelectorAll('.card')].map(c => c.dataset.id);
    const others = [...body.querySelectorAll('.card')].filter(c => c.dataset.id !== tid);
    let index = others.length;
    for (let i = 0; i < others.length; i++) {
      const rect = others[i].getBoundingClientRect();
      if (e.clientY < rect.top + rect.height / 2) { index = i; break; }
    }

    // Reorder against every task in the target lane, not just my own cards,
    // so a drag here never wipes someone else's ordering.
    const laneTasks = tasksOf(dragged.project_id)
      .filter(t => t.lane_id === targetLane.id && t.id !== tid)
      .sort((a, b) => a.sort_order - b.sort_order);
    const ids = laneTasks.map(t => t.id);
    const insertAt = Math.min(index, ids.length);
    ids.splice(insertAt, 0, tid);
    const samePosition = dragged.lane_id === targetLane.id && beforeIds.indexOf(tid) === insertAt;
    try {
      await api('/reorder', { method: 'POST', body: { lane_id: targetLane.id, task_ids: ids } });
      await refresh();
      if (!samePosition) toast(`Moved to ${targetLane.name}`);
    } catch (err) { fail(err); }
  });
}

function renderHomeBoard(content) {
  const tasks = homeBoardTasks();
  if (!tasks.length) return emptyState(content, 'No items on your board', 'Assign work to yourself, or adjust the filters above.');

  const board = el('div', 'board global-board');
  for (const [status, label] of HOME_COLUMNS) {
    const columnTasks = tasks.filter(t => t.status === status).sort(homeBoardSort);
    const laneEl = el('div', 'lane');
    laneEl.dataset.status = status;

    const header = el('div', 'lane-header');
    const dot = el('span', 'lane-status-dot');
    dot.style.background = STATUS_COLORS[status];
    header.appendChild(dot);
    header.appendChild(el('span', 'lane-name', label));
    header.appendChild(el('span', 'lane-count', columnTasks.length));
    laneEl.appendChild(header);

    const body = el('div', 'lane-body');
    for (const t of columnTasks) body.appendChild(homeBoardCard(t));
    if (!columnTasks.length) body.appendChild(el('div', 'lane-drop-hint', 'Drop items here'));
    bindHomeColumnDrop(laneEl, body, status);
    laneEl.appendChild(body);
    board.appendChild(laneEl);
  }
  content.appendChild(board);
  bindCardDrag();
}

function renderArchive(content) {
  // CR-4: Archive mirrors List UI/behaviour (global table + filters + open/restore/delete).
  const f = S.archiveFilters;
  const bar = el('div', 'toolbar-row');
  const projField = el('label', 'filter-field');
  projField.appendChild(el('span', 'filter-label', 'Project'));
  const projSel = document.createElement('select');
  for (const [v, text] of [['', 'All projects'], ...activeProjects().map(p => [p.id, `${projectIconOf(p)} ${p.name}`])]) {
    const o = el('option', null, text); o.value = v; projSel.appendChild(o);
  }
  projSel.value = f.project || '';
  projSel.onchange = () => { f.project = projSel.value; saveArchiveFilters(); render(); };
  projField.appendChild(projSel);
  bar.appendChild(projField);

  const aField = el('label', 'filter-field');
  aField.appendChild(el('span', 'filter-label', 'Assignee'));
  const aSel = document.createElement('select');
  for (const [v, text] of [['', 'All'], ['me', 'Me'], ['none', 'Unassigned'], ...activeUsers().map(u => [u.id, u.display_name])]) {
    const o = el('option', null, text); o.value = v; aSel.appendChild(o);
  }
  aSel.value = f.assignee || '';
  aSel.onchange = () => { f.assignee = aSel.value; saveArchiveFilters(); render(); };
  aField.appendChild(aSel);
  bar.appendChild(aField);

  const overBtn = el('button', 'ghost-btn toggle' + (f.overdue ? ' on' : ''), 'Overdue');
  overBtn.onclick = () => { f.overdue = !f.overdue; saveArchiveFilters(); render(); };
  bar.appendChild(overBtn);
  content.appendChild(bar);

  const today = todayStr();
  let archived = S.data.tasks.filter(t => t.archived_at);
  if (f.project) archived = archived.filter(t => t.project_id === f.project);
  if (f.assignee) {
    if (f.assignee === 'me') archived = archived.filter(t => S.me && t.assignee_id === S.me.id);
    else if (f.assignee === 'none') archived = archived.filter(t => !t.assignee_id);
    else archived = archived.filter(t => t.assignee_id === f.assignee);
  }
  if (f.overdue) archived = archived.filter(t => t.due_date && t.due_date < today);
  archived.sort((a, b) => (b.archived_at || 0) - (a.archived_at || 0));

  if (!archived.length) return emptyState(content, 'Archive is empty', 'Done work lands here. Drag a card to the 📮 tray, or use Archive in the task panel.');
  content.appendChild(el('div', 'hint', `${archived.length} archived · click a row to open, Restore to bring back, Delete for good.`));
  const wrap = el('div', 'list-wrap');
  wrap.appendChild(taskTableNode(archived, { showProject: true, showActions: true }));
  content.appendChild(wrap);
}

// ---------- cross-project timeline (Gantt) ----------

const TL_DAY_W = 44;
const TL_LABEL_W = 250;

function tlParse(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
}
function tlTodayUTC() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
function tlAddDays(d, n) {
  const c = new Date(d);
  c.setUTCDate(c.getUTCDate() + n);
  return c;
}
function tlToStr(d) { return d.toISOString().slice(0, 10); }
function tlDiff(a, b) { return Math.round((b - a) / 86400000); }

function timelineWindow() {
  const today = tlTodayUTC();
  const start = tlAddDays(today, S.timeline.anchor);
  const days = S.timeline.days;
  const endExcl = tlAddDays(start, days);
  return { today, start, days, endExcl, startStr: tlToStr(start), endStr: tlToStr(tlAddDays(endExcl, -1)) };
}

function taskBarRange(t) {
  const s = t.start_date || t.due_date;
  const e = t.due_date || t.start_date;
  if (!s || !e) return null;
  return s <= e ? { s, e } : { s: e, e: s };
}

function timelineFiltered() {
  const tl = S.timeline;
  const today = todayStr();
  // CR-1: Done == Archive. Archived excluded; legacy done kept for compat but hidden.
  let tasks = S.data.tasks.filter(t => !t.archived_at && t.status !== 'done');
  if (tl.overdueOnly) tasks = tasks.filter(t => t.due_date && t.due_date < today);
  if (tl.assignee) {
    if (tl.assignee === 'me') tasks = tasks.filter(t => S.me && t.assignee_id === S.me.id);
    else if (tl.assignee === 'none') tasks = tasks.filter(t => !t.assignee_id);
    else tasks = tasks.filter(t => t.assignee_id === tl.assignee);
  }
  if (tl.projectFilter) tasks = tasks.filter(t => t.project_id === tl.projectFilter);
  return tasks;
}

function openTimelineTask(tid) {
  S.taskId = tid;
  document.querySelectorAll('.tl-row.selected').forEach(n => n.classList.remove('selected'));
  const row = document.querySelector(`.tl-row[data-id="${tid}"]`);
  if (row) row.classList.add('selected');
  renderTaskPanel();
  openPanel();
}

// CR-2: draggable bars — move whole bar, resize via edges. Snap to day, PATCH on drop.
function bindTlBarDrag(bar, handleL, handleR, task, range, win) {
  const startDate = tlParse(range.s);
  const endDate = tlParse(range.e);
  let mode = null, startX = 0, moved = false, curS = range.s, curE = range.e;

  const preview = (ns, ne) => {
    curS = ns; curE = ne;
    const cs = ns < win.startStr ? win.startStr : ns;
    const ce = ne > win.endStr ? win.endStr : ne;
    const off = tlDiff(win.start, tlParse(cs));
    const span = tlDiff(tlParse(cs), tlParse(ce)) + 1;
    bar.style.left = (off * TL_DAY_W + 3) + 'px';
    bar.style.width = Math.max(12, span * TL_DAY_W - 6) + 'px';
    bar.title = `${taskDisplayId(task)} · ${task.title}\n${ns} → ${ne}`;
    bar.classList.add('tl-preview');
  };

  const onMove = e => {
    if (!mode) return;
    const dx = e.clientX - startX;
    const delta = Math.round(dx / TL_DAY_W);
    if (delta !== 0) moved = true;
    if (mode === 'move') {
      const ns = tlToStr(tlAddDays(startDate, delta));
      const ne = tlToStr(tlAddDays(endDate, delta));
      preview(ns, ne);
    } else if (mode === 'resize-l') {
      let ns = tlToStr(tlAddDays(startDate, delta));
      if (ns > curE) ns = curE;
      preview(ns, curE);
    } else if (mode === 'resize-r') {
      let ne = tlToStr(tlAddDays(endDate, delta));
      if (ne < curS) ne = curS;
      preview(curS, ne);
    }
  };

  const onUp = async e => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window._tlDragging = false;
    bar.classList.remove('tl-dragging', 'tl-preview');
    if (e && e.pointerId !== undefined && bar.hasPointerCapture && bar.hasPointerCapture(e.pointerId)) {
      try { bar.releasePointerCapture(e.pointerId); } catch {}
    }
    if (!moved) return; // treat as click — row handler opens panel
    window._tlMoved = true;
    setTimeout(() => { window._tlMoved = false; }, 50);
    if (curS === range.s && curE === range.e) return;
    try {
      window._tlDragging = true;
      await patchTask(task.id, { start_date: curS, due_date: curE });
      toast(`Moved ${taskDisplayId(task)} → ${curS} → ${curE}`);
    } catch (err) {
      fail(err);
      await refresh();
    } finally {
      window._tlDragging = false;
    }
  };

  const onDown = (m, e) => {
    e.stopPropagation();
    e.preventDefault();
    mode = m; startX = e.clientX; moved = false;
    curS = range.s; curE = range.e;
    window._tlDragging = true;
    window._tlMoved = false;
    bar.classList.add('tl-dragging');
    try { bar.setPointerCapture(e.pointerId); } catch {}
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  bar.addEventListener('pointerdown', e => {
    if (e.target === handleL) return; // handled below
    if (e.target === handleR) return;
    onDown('move', e);
  });
  handleL.addEventListener('pointerdown', e => onDown('resize-l', e));
  handleR.addEventListener('pointerdown', e => onDown('resize-r', e));
}

function renderTimeline(content) {
  const tl = S.timeline;
  const win = timelineWindow();
  const allTasks = timelineFiltered();
  const scheduled = [];
  const unscheduled = [];
  for (const t of allTasks) {
    const r = taskBarRange(t);
    if (!r) { unscheduled.push(t); continue; }
    if (r.e < win.startStr || r.s > win.endStr) continue; // outside window
    scheduled.push({ t, r });
  }
  scheduled.sort((a, b) => a.r.s < b.r.s ? -1 : a.r.s > b.r.s ? 1 : (a.t.number - b.t.number));

  // ---- toolbar ----
  const bar = el('div', 'toolbar-row tl-toolbar');

  const navGroup = el('div', 'tl-nav');
  const prev = el('button', 'ghost-btn', '‹');
  prev.title = 'Previous week';
  prev.onclick = () => { tl.anchor = Math.max(-365, tl.anchor - Math.max(7, Math.round(tl.days / 2))); saveTimeline(); tl._scrollLeft = 0; render(); };
  const todayBtn = el('button', 'ghost-btn', 'Today');
  todayBtn.onclick = () => { tl.anchor = -Math.round(tl.days / 4); saveTimeline(); tl._scrollLeft = 0; render(); };
  const next = el('button', 'ghost-btn', '›');
  next.title = 'Next week';
  next.onclick = () => { tl.anchor = Math.min(365, tl.anchor + Math.max(7, Math.round(tl.days / 2))); saveTimeline(); tl._scrollLeft = 0; render(); };
  navGroup.append(prev, todayBtn, next);
  bar.appendChild(navGroup);

  const mkSelect = (label, value, opts, onChange) => {
    const field = el('label', 'filter-field');
    field.appendChild(el('span', 'filter-label', label));
    const sel = document.createElement('select');
    for (const [v, text] of opts) { const o = el('option', null, text); o.value = v; sel.appendChild(o); }
    sel.value = value;
    sel.onchange = () => { onChange(sel.value); saveTimeline(); tl._scrollLeft = 0; render(); };
    field.appendChild(sel);
    return field;
  };

  bar.appendChild(mkSelect('Range', String(tl.days),
    [['14', '2 weeks'], ['28', '4 weeks'], ['42', '6 weeks'], ['56', '8 weeks']],
    v => { tl.days = +v; tl.anchor = -Math.round(tl.days / 4); }));

  bar.appendChild(mkSelect('Group', tl.groupBy,
    [['project', 'Project'], ['assignee', 'Person']],
    v => { tl.groupBy = v; }));

  // Person filter = "look at another user's timeline" (optional, All by default)
  bar.appendChild(mkSelect('Person', tl.assignee,
    [['', 'Everyone'], ['me', 'Me'], ['none', 'Unassigned'],
     ...activeUsers().map(u => [u.id, u.display_name])],
    v => { tl.assignee = v; }));

  const projOpts = [['', 'All projects'], ...activeProjects().map(p => [p.id, `${projectIconOf(p)} ${p.name}`])];
  bar.appendChild(mkSelect('Project', tl.projectFilter || '', projOpts, v => { tl.projectFilter = v; }));

  const overBtn = el('button', 'ghost-btn toggle' + (tl.overdueOnly ? ' on' : ''), 'Overdue');
  overBtn.onclick = () => { tl.overdueOnly = !tl.overdueOnly; saveTimeline(); render(); };
  bar.appendChild(overBtn);

  content.appendChild(bar);

  const rangeLabel = el('div', 'card-id tl-range-label',
    `${win.startStr} → ${win.endStr} · ${scheduled.length} scheduled · ${unscheduled.length} unscheduled`);
  content.appendChild(rangeLabel);

  if (!scheduled.length && !unscheduled.length) {
    return emptyState(content, 'Nothing on the timeline', 'Add start / due dates to tasks, or clear the filters.');
  }

  // ---- groups ----
  let groups = [];
  if (tl.groupBy === 'assignee') {
    const users = activeUsers();
    const byUser = new Map(users.map(u => [u.id, []]));
    const un = [];
    for (const { t, r } of scheduled) {
      if (t.assignee_id && byUser.has(t.assignee_id)) byUser.get(t.assignee_id).push({ t, r });
      else un.push({ t, r });
    }
    for (const u of users) {
      const items = byUser.get(u.id) || [];
      if (items.length || !tl.assignee || tl.assignee === u.id || tl.assignee === 'me' && S.me && u.id === S.me.id) {
        if (items.length) groups.push({ key: u.id, label: u.display_name, user: u, items });
      }
    }
    if (un.length) groups.push({ key: '__un__', label: 'Unassigned', user: null, items: un });
    // When filtering to a specific person, drop empty groups already handled; ensure at least one group.
    if (tl.assignee && !groups.length) groups = [];
  } else {
    const pmap = new Map(activeProjects().map(p => [p.id, p]));
    const byProj = new Map();
    for (const { t, r } of scheduled) {
      if (!byProj.has(t.project_id)) byProj.set(t.project_id, []);
      byProj.get(t.project_id).push({ t, r });
    }
    const ordered = [...byProj.entries()].sort((a, b) => {
      const pa = pmap.get(a[0]), pb = pmap.get(b[0]);
      return (pa ? pa.sort_order : 999) - (pb ? pb.sort_order : 999);
    });
    for (const [pid, items] of ordered) {
      const p = pmap.get(pid) || S.data.projects.find(x => x.id === pid);
      groups.push({ key: pid, label: p ? p.name : 'Unknown', project: p, items });
    }
  }

  const scroll = el('div', 'tl-scroll');
  const inner = el('div', 'tl-inner');
  inner.style.width = (TL_LABEL_W + win.days * TL_DAY_W) + 'px';

  // header
  const head = el('div', 'tl-head');
  const corner = el('div', 'tl-corner', groups.length ? `${groups.length} group${groups.length === 1 ? '' : 's'}` : '');
  head.appendChild(corner);
  const daysHead = el('div', 'tl-days-head');
  const todayS = todayStr();
  for (let i = 0; i < win.days; i++) {
    const d = tlAddDays(win.start, i);
    const s = tlToStr(d);
    const dow = d.getUTCDay();
    const cell = el('div', 'tl-day-head' + (s === todayS ? ' today' : '') + ((dow === 0 || dow === 6) ? ' weekend' : ''));
    const wd = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][dow];
    cell.appendChild(el('div', 'tl-dow', wd));
    cell.appendChild(el('div', 'tl-mday', String(d.getUTCDate())));
    if (d.getUTCDate() === 1) cell.appendChild(el('div', 'tl-month', d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })));
    daysHead.appendChild(cell);
  }
  head.appendChild(daysHead);
  inner.appendChild(head);

  const todayIdx = tlDiff(win.start, win.today);
  const todayLeft = todayIdx >= 0 && todayIdx < win.days ? (todayIdx * TL_DAY_W + TL_DAY_W / 2) : null;

  for (const g of groups) {
    const gh = el('div', 'tl-group');
    const glab = el('div', 'tl-group-label');
    if (tl.groupBy === 'assignee') {
      glab.appendChild(assigneeBadge({ assignee_id: g.user ? g.user.id : null }));
      glab.appendChild(el('span', 'tl-group-name', g.label + (g.user ? ` (@${g.user.username})` : '')));
    } else {
      const p = g.project;
      glab.appendChild(el('span', null, p ? projectIconOf(p) : '📁'));
      glab.appendChild(el('span', 'tl-group-name', g.label));
      if (p) {
        const dot = el('span', 'dot');
        dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${COLOR_TOKENS[p.color] || 'var(--accent)'}`;
        glab.appendChild(dot);
      }
    }
    glab.appendChild(el('span', 'label-count', `${g.items.length}`));
    gh.appendChild(glab);
    inner.appendChild(gh);

    for (const { t, r } of g.items) {
      const row = el('div', 'tl-row' + (t.id === S.taskId ? ' selected' : ''));
      row.dataset.id = t.id;

      const lab = el('div', 'tl-label');
      lab.appendChild(assigneeBadge(t));
      const txt = el('div', 'tl-label-text');
      txt.appendChild(el('div', 'tl-label-id', taskDisplayId(t)));
      const titleDiv = el('div', 'tl-label-title', t.title);
      titleDiv.title = t.title;
      txt.appendChild(titleDiv);
      lab.appendChild(txt);
      const p = S.data.projects.find(x => x.id === t.project_id);
      if (tl.groupBy === 'assignee' && p) lab.appendChild(el('span', 'project-key', p.key));
      row.appendChild(lab);

      const track = el('div', 'tl-track');
      // weekend shading
      for (let i = 0; i < win.days; i++) {
        const d = tlAddDays(win.start, i);
        const dow = d.getUTCDay();
        if (dow === 0 || dow === 6) {
          const w = el('div', 'tl-weekend');
          w.style.left = (i * TL_DAY_W) + 'px';
          w.style.width = TL_DAY_W + 'px';
          track.appendChild(w);
        }
      }
      if (todayLeft !== null) {
        const line = el('div', 'tl-today-line');
        line.style.left = todayLeft + 'px';
        track.appendChild(line);
      }
      const cs = r.s < win.startStr ? win.startStr : r.s;
      const ce = r.e > win.endStr ? win.endStr : r.e;
      const off = tlDiff(win.start, tlParse(cs));
      const span = tlDiff(tlParse(cs), tlParse(ce)) + 1;
      const b = el('div', 'tl-bar');
      b.dataset.id = t.id;
      b.style.left = (off * TL_DAY_W + 3) + 'px';
      b.style.width = Math.max(12, span * TL_DAY_W - 6) + 'px';
      const proj = S.data.projects.find(x => x.id === t.project_id);
      b.style.background = COLOR_TOKENS[proj ? proj.color : ''] || 'var(--accent)';
      if (t.due_date && t.due_date < todayS) b.classList.add('overdue');
      if (r.s < win.startStr) b.classList.add('cut-l');
      if (r.e > win.endStr) b.classList.add('cut-r');
      b.title = `${taskDisplayId(t)} · ${t.title}\n${r.s} → ${r.e} · drag to move, edges to resize`;
      b.appendChild(el('span', 'tl-bar-text', t.title));
      const hl = el('div', 'tl-handle l');
      hl.title = 'Drag to change start date';
      const hr = el('div', 'tl-handle r');
      hr.title = 'Drag to change due date';
      b.appendChild(hl);
      b.appendChild(hr);
      track.appendChild(b);
      bindTlBarDrag(b, hl, hr, t, r, win);

      row.appendChild(track);
      row.onclick = () => {
        if (window._tlMoved) { window._tlMoved = false; return; }
        openTimelineTask(t.id);
      };
      inner.appendChild(row);
    }
  }

  scroll.appendChild(inner);
  content.appendChild(scroll);
  // restore scroll (preserve across poll refreshes); default to today in view
  requestAnimationFrame(() => {
    if (tl._scrollLeft) scroll.scrollLeft = tl._scrollLeft;
    else if (todayLeft !== null) scroll.scrollLeft = Math.max(0, TL_LABEL_W + todayLeft - scroll.clientWidth * 0.35);
    if (tl._scrollTop) scroll.scrollTop = tl._scrollTop;
  });
  scroll.onscroll = () => { tl._scrollLeft = scroll.scrollLeft; tl._scrollTop = scroll.scrollTop; };

  // ---- unscheduled tray ----
  if (unscheduled.length) {
    const tray = el('div', 'overview-card tl-tray');
    tray.appendChild(el('h3', null, `Unscheduled · ${unscheduled.length} (no start / due date)`));
    for (const t of unscheduled.slice(0, 30)) {
      const row = el('div', 'mini-task');
      row.appendChild(assigneeBadge(t));
      row.appendChild(el('span', 'card-id', taskDisplayId(t)));
      row.appendChild(el('span', 'mini-title', t.title));
      const p = S.data.projects.find(x => x.id === t.project_id);
      if (p) row.appendChild(el('span', 'label-count', p.name));
      row.onclick = () => openTimelineTask(t.id);
      tray.appendChild(row);
    }
    if (unscheduled.length > 30) tray.appendChild(el('div', 'hint', `…and ${unscheduled.length - 30} more — set dates in Details`));
    content.appendChild(tray);
  }
}

function emptyState(content, title, subtitle) {
  const node = el('div', 'empty-state');
  node.appendChild(el('div', 'big', '○'));
  node.appendChild(el('div', null, title));
  node.appendChild(el('div', 'hint', subtitle));
  content.appendChild(node);
}

// ---------- task panel ----------

function openPanel() {
  if (!S.taskId) return;
  $('#task-panel').classList.add('open');
  document.body.classList.add('panel-open');
}

function closePanel() {
  S.taskId = null;
  $('#task-panel').classList.remove('open');
  document.body.classList.remove('panel-open');
  render();
}

let saveTimer;
// quiet = the edit came from typing (title or notes): update data without
// rebuilding the panel, so the caret and undo stack survive the save.
async function patchTask(tid, body, { quiet = false } = {}) {
  const updated = await api(`/tasks/${tid}`, { method: 'PATCH', body });
  const index = S.data.tasks.findIndex(x => x.id === tid);
  if (index >= 0) S.data.tasks[index] = updated;
  if (updated.rev !== undefined) S.data.rev = updated.rev;
  if (quiet) {
    renderSidebar();
    renderTopbar();
    renderTabs();
    renderContent();
  } else {
    render();
  }
  return updated;
}

function renderTaskPanel() {
  const panel = $('#task-panel');
  const t = S.taskId ? taskById(S.taskId) : null;
  if (!t) { panel.classList.remove('open'); return; }
  panel.classList.add('open');
  // The panel follows the task's own project, not the current view, so notes
  // and toggles keep the right color when opened from Home/Timeline/Search.
  const tp = S.data.projects.find(x => x.id === t.project_id);
  panel.style.setProperty('--ctx', (tp && COLOR_TOKENS[tp.color]) || COLOR_TOKENS[S.accent] || COLOR_TOKENS.cyan);
  panel.querySelectorAll('.glass-tab').forEach(btn =>
    btn.classList.toggle('active', btn.dataset.panelTab === S.panelTab));
  const commentTab = panel.querySelector('.glass-tab[data-panel-tab="comments"]');
  if (commentTab) commentTab.textContent = `Comments (${t.comment_count || 0})`;
  const body = $('#panel-body');
  body.innerHTML = '';
  if (S.panelTab === 'history') return renderHistory(body, t);
  if (S.panelTab === 'comments') return renderComments(body, t);
  renderDetails(body, t);
}

function renderHistory(body, t) {
  api(`/tasks/${t.id}/history`).then(changes => {
    if (S.taskId !== t.id || S.panelTab !== 'history') return;
    body.innerHTML = '';
    if (!changes.length) { body.appendChild(el('div', 'palette-empty', 'No changes yet.')); return; }
    const list = el('div', 'history-list');
    for (const c of changes) {
      const entry = el('div', 'history-entry');
      entry.appendChild(el('span', 'history-time', fmtTime(c.at)));
      entry.appendChild(el('span', 'history-field', c.field));
      const vals = el('span', 'history-val');
      vals.appendChild(el('span', null, c.old_value || '—'));
      vals.appendChild(el('span', 'history-arrow', '→'));
      vals.appendChild(el('span', null, c.new_value || '—'));
      entry.appendChild(vals);
      list.appendChild(entry);
    }
    body.appendChild(list);
  }).catch(err => {
    if (S.taskId === t.id) { body.innerHTML = ''; body.appendChild(el('div', 'palette-empty', err.message)); }
  });
}

// ---- comments ----

function authorLabel(c) {
  if (!c.author) return 'Unknown user (disabled)';
  return `${c.author.display_name} (@${c.author.username})`;
}

function commentNode(t, c) {
  const wrap = el('div', 'comment');
  const head = el('div', 'comment-head');
  head.appendChild(el('span', 'comment-author', authorLabel(c)));
  head.appendChild(el('span', 'comment-time', fmtTime(c.created_at) + (c.edited_at ? ' · edited' : '')));
  wrap.appendChild(head);

  const bodyEl = el('div', 'md-preview comment-body');
  bodyEl.innerHTML = markdown(c.body_md);
  wrap.appendChild(bodyEl);

  const own = !!(c.author && S.me && c.author.id === S.me.id);
  const canEdit = own && (Date.now() - c.created_at <= 15 * 60 * 1000);
  const canDelete = own || (S.me && S.me.is_admin);
  if (canEdit || canDelete) {
    const actions = el('div', 'comment-actions');
    if (canEdit) {
      const edit = el('button', 'icon-btn', 'Edit');
      edit.onclick = () => {
        const ta = document.createElement('textarea');
        ta.className = 'comment-edit';
        ta.value = c.body_md;
        const save = el('button', 'ghost-btn', 'Save');
        const cancel = el('button', 'ghost-btn', 'Cancel');
        const bar = el('div', 'comment-edit-actions');
        bar.append(save, cancel);
        bodyEl.innerHTML = '';
        bodyEl.append(ta, bar);
        cancel.onclick = () => renderTaskPanel();
        save.onclick = async () => {
          const body_md = ta.value.trim();
          if (!body_md) { toast('Comment cannot be empty.', true); return; }
          try { await api(`/comments/${c.id}`, { method: 'PATCH', body: { body_md } }); renderTaskPanel(); }
          catch (err) { fail(err); }
        };
        ta.focus();
      };
      actions.appendChild(edit);
    }
    if (canDelete) {
      const del = el('button', 'icon-btn danger-btn', 'Delete');
      del.onclick = async () => {
        if (!confirm('Delete this comment for good?')) return;
        try { await api(`/comments/${c.id}`, { method: 'DELETE' }); await refresh(); }
        catch (err) { fail(err); }
      };
      actions.appendChild(del);
    }
    wrap.appendChild(actions);
  }
  return wrap;
}

function commentComposer(t) {
  const wrap = el('div', 'comment-composer');
  const ta = document.createElement('textarea');
  ta.className = 'comment-input';
  ta.placeholder = 'Write a comment… (⌘↵ to post)';
  const btn = el('button', 'primary-btn', 'Post');
  const post = async () => {
    const body_md = ta.value.trim();
    if (!body_md) return;
    try {
      await api(`/tasks/${t.id}/comments`, { method: 'POST', body: { body_md } });
      // optimism: posting auto-watches; rev poll/refresh reconciles.
      if (S.me && !isWatching(t.id)) {
        S.data.watchers.push({ task_id: t.id, user_id: S.me.id });
        t.watcher_count = (t.watcher_count || 0) + 1;
      }
      ta.value = '';
      await refresh();
    } catch (err) { fail(err); }
  };
  ta.onkeydown = e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); post(); }
  };
  btn.onclick = post;
  wrap.append(ta, btn);
  return wrap;
}

function renderComments(body, t) {
  body.innerHTML = '';
  body.appendChild(el('div', 'hint', 'Loading comments…'));
  api(`/tasks/${t.id}/comments`).then(comments => {
    if (S.taskId !== t.id || S.panelTab !== 'comments') return;
    body.innerHTML = '';
    const list = el('div', 'comment-list');
    if (!comments.length) list.appendChild(el('div', 'palette-empty', 'No comments yet.'));
    for (const c of comments) list.appendChild(commentNode(t, c));
    body.appendChild(list);
    body.appendChild(commentComposer(t));
  }).catch(err => {
    if (S.taskId === t.id) { body.innerHTML = ''; body.appendChild(el('div', 'palette-empty', err.message)); }
  });
}

// ---- watchers ----

async function toggleWatch(t) {
  const watching = isWatching(t.id);
  try {
    const res = await api(`/tasks/${t.id}/watch`, { method: watching ? 'DELETE' : 'POST' });
    if (res.watching) {
      if (!isWatching(t.id)) S.data.watchers.push({ task_id: t.id, user_id: S.me.id });
      t.watcher_count = (t.watcher_count || 0) + 1;
    } else {
      S.data.watchers = S.data.watchers.filter(w => !(w.task_id === t.id && w.user_id === S.me.id));
      t.watcher_count = Math.max(0, (t.watcher_count || 0) - 1);
    }
    render();
  } catch (err) { fail(err); }
}

// ---- details ----

function renderDetails(body, t) {
  const p = project() || S.data.projects.find(x => x.id === t.project_id);
  body.appendChild(el('div', 'task-id-label', taskDisplayId(t) + (t.archived_at ? ' · archived' : '')));

  const title = el('input', 'task-title-input');
  title.value = t.title;
  title.oninput = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      if (title.value.trim() && title.value !== t.title) {
        try { await patchTask(t.id, { title: title.value }, { quiet: true }); } catch (err) { fail(err); }
      }
    }, 800);
  };
  title.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(saveTimer); title.dispatchEvent(new Event('blur')); } };
  title.onblur = async () => {
    clearTimeout(saveTimer);
    if (title.value.trim() && title.value !== t.title) {
      try { await patchTask(t.id, { title: title.value }, { quiet: true }); } catch (err) { fail(err); }
    }
  };
  body.appendChild(title);

  const props = el('div', 'prop-grid');
  props.appendChild(propSelect('Lane', lanesOf(p.id).map(l => [l.id, l.name]), t.lane_id,
    async v => patchTask(t.id, { lane_id: v })));
  props.appendChild(propSelect('Priority', Object.entries(PRIORITY_LABEL), t.priority,
    async v => patchTask(t.id, { priority: v })));
  props.appendChild(propSelect('Type', Object.entries(KIND_LABEL), t.kind,
    async v => patchTask(t.id, { type: v })));
  props.appendChild(propSelect('Module', [['', 'None'], ...modulesOf(p.id).map(m => [m.id, m.name])], t.module_id || '',
    async v => patchTask(t.id, { module_id: v || null })));

  // Assignee
  const userOpts = [['', 'Unassigned'], ...activeUsers().map(u => [u.id, `${u.display_name} (@${u.username})`])];
  if (t.assignee_id && !activeUsers().some(u => u.id === t.assignee_id)) userOpts.push([t.assignee_id, 'Disabled user']);
  props.appendChild(propSelect('Assignee', userOpts, t.assignee_id || '',
    async v => patchTask(t.id, v ? { assignee_id: v } : { no_assignee: true })));

  // Start date
  const startRow = el('div', 'prop-row');
  startRow.appendChild(el('span', 'prop-label', 'Start date'));
  const start = document.createElement('input');
  start.type = 'date';
  start.value = t.start_date || '';
  start.onchange = async () => {
    try { await patchTask(t.id, start.value ? { start_date: start.value } : { no_start: true }); }
    catch (err) { fail(err); }
  };
  startRow.appendChild(start);
  const startClear = el('button', 'icon-btn', '×');
  startClear.title = 'Clear start date';
  startClear.onclick = async () => {
    try { await patchTask(t.id, { no_start: true }); } catch (err) { fail(err); }
  };
  startRow.appendChild(startClear);
  props.appendChild(startRow);

  // Due date
  const dueRow = el('div', 'prop-row');
  dueRow.appendChild(el('span', 'prop-label', 'Due date'));
  const due = document.createElement('input');
  due.type = 'date';
  due.value = t.due_date || '';
  due.onchange = async () => {
    try { await patchTask(t.id, due.value ? { due_date: due.value } : { no_due: true }); }
    catch (err) { fail(err); }
  };
  dueRow.appendChild(due);
  const dueClear = el('button', 'icon-btn', '×');
  dueClear.title = 'Clear due date';
  dueClear.onclick = async () => {
    try { await patchTask(t.id, { no_due: true }); } catch (err) { fail(err); }
  };
  dueRow.appendChild(dueClear);
  props.appendChild(dueRow);

  // Watcher toggle
  const watchRow = el('div', 'prop-row');
  watchRow.appendChild(el('span', 'prop-label', 'Watching'));
  const watching = isWatching(t.id);
  const watchBtn = el('button', 'ghost-btn toggle' + (watching ? ' on' : ''), watching ? 'Watching' : 'Watch');
  watchBtn.onclick = () => toggleWatch(t);
  watchRow.appendChild(watchBtn);
  if (t.watcher_count > 0) watchRow.appendChild(el('span', 'hint', `${t.watcher_count} watcher${t.watcher_count === 1 ? '' : 's'}`));
  props.appendChild(watchRow);

  const labelRow = el('div', 'prop-row');
  labelRow.appendChild(el('span', 'prop-label', 'Labels'));
  const toggles = el('div', 'label-toggles');
  for (const l of labelsOf(p.id)) {
    const btn = el('button', 'label-toggle' + ((t.label_ids || []).includes(l.id) ? ' on' : ''));
    btn.style.setProperty('--lc', l.color);
    const dot = el('span', 'dot');
    dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${l.color}`;
    btn.appendChild(dot);
    btn.appendChild(el('span', null, l.name));
    btn.onclick = async () => {
      const ids = (t.label_ids || []).includes(l.id) ? t.label_ids.filter(x => x !== l.id) : [...(t.label_ids || []), l.id];
      try { await patchTask(t.id, { label_ids: ids }); } catch (err) { fail(err); }
    };
    toggles.appendChild(btn);
  }
  if (!labelsOf(p.id).length) toggles.appendChild(el('span', 'hint', 'No labels in this project yet.'));
  labelRow.appendChild(toggles);
  props.appendChild(labelRow);
  body.appendChild(props);

  // Notes: Markdown, edit and preview.
  const notes = el('div', 'notes-area');
  const tools = el('div', 'notes-tools');
  const editBtn = el('button', 'icon-btn', 'Edit');
  const prevBtn = el('button', 'icon-btn', 'Preview');
  const editor = el('textarea', 'notes-editor');
  const preview = el('div', 'md-preview hidden');
  editor.value = t.notes || '';
  editor.placeholder = 'Notes, Markdown:\n## Heading\n- [ ] a checklist item\n**bold** and *italic*';
  let previewing = false;
  const showPreview = on => {
    previewing = on;
    preview.innerHTML = markdown(on ? editor.value : '');
    preview.classList.toggle('hidden', !on);
    editor.classList.toggle('hidden', on);
  };
  editBtn.onclick = () => { showPreview(false); editor.focus(); };
  prevBtn.onclick = () => showPreview(!previewing);
  editor.oninput = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try { await patchTask(t.id, { notes: editor.value }, { quiet: true }); } catch (err) { fail(err); }
    }, 900);
  };
  tools.append(editBtn, prevBtn);
  notes.append(tools, editor, preview);
  body.appendChild(notes);

  const actions = el('div', 'panel-actions');
  const archive = el('button', 'ghost-btn', t.archived_at ? 'Restore' : 'Archive');
  archive.onclick = async () => {
    try {
      await api(`/tasks/${t.id}/${t.archived_at ? 'restore' : 'archive'}`, { method: 'POST' });
      toast(`${t.archived_at ? 'Restored' : 'Archived'} ${taskDisplayId(t)}`);
      closePanel();
      await refresh();
    } catch (err) { fail(err); }
  };
  const del = el('button', 'ghost-btn danger-btn', 'Delete');
  del.onclick = async () => {
    if (!confirm(`Delete ${taskDisplayId(t)} for good? No undo — archive instead when unsure.`)) return;
    try { await api(`/tasks/${t.id}?yes=1`, { method: 'DELETE' }); toast(`Deleted ${taskDisplayId(t)}`); closePanel(); await refresh(); }
    catch (err) { fail(err); }
  };
  actions.append(archive, del);
  body.appendChild(actions);
}

function propSelect(label, options, value, onchange) {
  const row = el('div', 'prop-row');
  row.appendChild(el('span', 'prop-label', label));
  const select = document.createElement('select');
  for (const [val, text] of options) {
    const opt = el('option', null, text);
    opt.value = val;
    select.appendChild(opt);
  }
  select.value = value;
  select.onchange = async () => {
    try { await onchange(select.value); } catch (err) { fail(err); }
  };
  row.appendChild(select);
  return row;
}

// ---------- modals ----------

function modal(html) {
  const box = $('#modal');
  box.innerHTML = html;
  $('#modal-overlay').classList.remove('hidden');
  return box;
}
function closeModal() { $('#modal-overlay').classList.add('hidden'); }

function openShortcuts() {
  const box = modal(`
    <h2>Keyboard shortcuts</h2>
    <table class="shortcut-table">
      <tbody>
        <tr><td><kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd></td><td>Open the search palette</td></tr>
        <tr><td><kbd>⌘N</kbd> / <kbd>Ctrl+N</kbd> / <kbd>Ctrl+/</kbd> / <kbd>Alt+N</kbd></td><td>New work item</td></tr>
        <tr><td><kbd>⌘0</kbd> / <kbd>Ctrl+0</kbd></td><td>Go to Home</td></tr>
        <tr><td><kbd>⌘S</kbd> / <kbd>Ctrl+S</kbd></td><td>Toggle the sidebar</td></tr>
        <tr><td><kbd>Esc</kbd></td><td>Close the dialog or task panel</td></tr>
        <tr><td><kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd></td><td>Post a comment</td></tr>
        <tr><td><kbd>Enter</kbd></td><td>Save the task title</td></tr>
        <tr><td><kbd>↑</kbd> / <kbd>↓</kbd> then <kbd>Enter</kbd></td><td>Move through and open search results</td></tr>
      </tbody>
    </table>
    <div class="modal-actions"><button class="ghost-btn" id="m-close-shortcuts">Close</button></div>`);
  const close = box.querySelector('#m-close-shortcuts');
  if (close) close.onclick = closeModal;
}

function colorSwatches(container, selected) {
  let color = selected || 'cyan';
  accentEntries().forEach(([name, hex]) => {
    const sw = el('button', 'swatch' + (name === color ? ' on' : ''));
    sw.style.background = hex;
    sw.title = name;
    sw.onclick = () => {
      color = name;
      container.querySelectorAll('.swatch').forEach(s => s.classList.remove('on'));
      sw.classList.add('on');
    };
    container.appendChild(sw);
  });
  return () => color;
}

// Label colors are raw hex (not token names). Renders the expanded LABEL_COLORS
// grid; if the label has a legacy custom hex, it is prepended so the current
// value stays visible instead of appearing unselected.
function labelColorSwatches(container, selectedHex) {
  const norm = s => String(s || '').toUpperCase();
  let color = norm(selectedHex) || LABEL_COLORS[0];
  const inList = LABEL_COLORS.some(h => norm(h) === color);
  const palette = inList ? LABEL_COLORS : [color, ...LABEL_COLORS];
  // Guard: ignore non-hex legacy values, fall back to first swatch.
  if (!/^#[0-9A-F]{6}$/.test(color)) color = LABEL_COLORS[0];
  for (const hex of palette) {
    const sw = el('button', 'swatch' + (norm(hex) === color ? ' on' : ''));
    sw.style.background = hex;
    sw.title = hex;
    sw.setAttribute('aria-label', `Label color ${hex}`);
    sw.onclick = () => {
      color = hex;
      container.querySelectorAll('.swatch').forEach(s => s.classList.remove('on'));
      sw.classList.add('on');
    };
    container.appendChild(sw);
  }
  return () => color;
}

function openNewTask(laneId) {
  const p = project();
  if (!p) { toast('Select a project first, then create a task.'); return; }
  const box = modal(`
    <h2>New work item</h2>
    <div class="form-row"><label>Title</label><input type="text" id="f-title" placeholder="Short title, detail goes in notes"></div>
    <div class="form-2col">
      <div class="form-row"><label>Lane</label><select id="f-lane"></select></div>
      <div class="form-row"><label>Type</label><select id="f-kind"></select></div>
    </div>
    <div class="form-2col">
      <div class="form-row"><label>Priority</label><select id="f-priority"></select></div>
      <div class="form-row"><label>Assignee</label><select id="f-assignee"></select></div>
    </div>
    <div class="form-2col">
      <div class="form-row"><label>Start date</label><input type="date" id="f-start"></div>
      <div class="form-row"><label>Due date</label><input type="date" id="f-due"></div>
    </div>
    <div class="form-row"><label>Module</label><select id="f-module"></select></div>
    <div class="form-row"><label>Labels</label><div class="label-toggles" id="f-labels"></div></div>
    <div class="form-row"><label>Notes (Markdown)</label><textarea id="f-notes" rows="3"></textarea></div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-create">Create</button>
    </div>`);
  const lanes = lanesOf(p.id);
  for (const l of lanes) {
    const opt = el('option', null, l.name); opt.value = l.id;
    $('#f-lane').appendChild(opt);
  }
  $('#f-lane').value = laneId || lanes.find(l => l.status === 'todo')?.id || lanes[0]?.id;
  for (const [v, text] of Object.entries(KIND_LABEL)) { const o = el('option', null, text); o.value = v; $('#f-kind').appendChild(o); }
  for (const [v, text] of Object.entries(PRIORITY_LABEL)) { const o = el('option', null, text); o.value = v; $('#f-priority').appendChild(o); }
  { const o = el('option', null, 'Unassigned'); o.value = ''; $('#f-assignee').appendChild(o); }
  for (const u of activeUsers()) { const o = el('option', null, `${u.display_name} (@${u.username})`); o.value = u.id; $('#f-assignee').appendChild(o); }
  const mods = modulesOf(p.id);
  { const o = el('option', null, 'None'); o.value = ''; $('#f-module').appendChild(o); }
  for (const m of mods) { const o = el('option', null, m.name); o.value = m.id; $('#f-module').appendChild(o); }
  const chosen = new Set();
  for (const l of labelsOf(p.id)) {
    const btn = el('button', 'label-toggle');
    btn.style.setProperty('--lc', l.color);
    const dot = el('span', 'dot');
    dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${l.color}`;
    btn.appendChild(dot);
    btn.appendChild(el('span', null, l.name));
    btn.onclick = () => {
      if (chosen.has(l.id)) { chosen.delete(l.id); btn.classList.remove('on'); }
      else { chosen.add(l.id); btn.classList.add('on'); }
    };
    $('#f-labels').appendChild(btn);
  }
  const submit = async () => {
    const titleText = $('#f-title').value.trim();
    if (!titleText) { toast('A title is required.', true); return; }
    try {
      const task = await api('/tasks', {
        method: 'POST',
        body: {
          project_id: p.id, title: titleText, lane_id: $('#f-lane').value,
          kind: $('#f-kind').value, priority: $('#f-priority').value,
          assignee_id: $('#f-assignee').value || null,
          start_date: $('#f-start').value || null,
          due_date: $('#f-due').value || null, module_id: $('#f-module').value || null,
          label_ids: [...chosen], notes: $('#f-notes').value,
        },
      });
      closeModal();
      await refresh();
      selectTask(task.id);
      openPanel();
    } catch (err) { fail(err); }
  };
  $('#m-create').onclick = submit;
  $('#m-cancel').onclick = closeModal;
  $('#f-title').focus();
  $('#f-title').onkeydown = e => { if (e.key === 'Enter') submit(); };
}

function openNewProject() {
  modal(`
    <h2>New project</h2>
    <div class="form-row"><label>Name</label><input type="text" id="p-name" placeholder="Website"></div>
    <div class="form-2col">
      <div class="form-row"><label>Key (task ids)</label><input type="text" id="p-key" placeholder="WEB" maxlength="5" style="text-transform:uppercase"></div>
      <div class="form-row"><label>Icon (emoji)</label><input type="text" id="p-icon" placeholder="📁" maxlength="4"></div>
    </div>
    <div class="form-row"><label>Color</label><div class="color-swatches" id="p-colors"></div></div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-create">Create</button>
    </div>`);
  const getColor = colorSwatches($('#p-colors'), 'cyan');
  const submit = async () => {
    const name = $('#p-name').value.trim();
    if (!name) { toast('A name is required.', true); return; }
    try {
      const p = await api('/projects', { method: 'POST', body: { name, key: $('#p-key').value.trim(), icon: $('#p-icon').value.trim(), color: getColor() } });
      closeModal();
      await refresh();
      selectProject(p.id);
    } catch (err) { fail(err); }
  };
  $('#m-create').onclick = submit;
  $('#m-cancel').onclick = closeModal;
  $('#p-name').focus();
  $('#p-name').onkeydown = e => { if (e.key === 'Enter') submit(); };
}

function openProjectSettings() {
  const p = project();
  if (!p) return;
  modal(`
    <h2>Project settings</h2>
    <div class="form-row"><label>Name</label><input type="text" id="ps-name"></div>
    <div class="form-2col">
      <div class="form-row"><label>Key (task ids)</label><input type="text" id="ps-key" maxlength="5" style="text-transform:uppercase"></div>
      <div class="form-row"><label>Icon (emoji)</label><input type="text" id="ps-icon" maxlength="4"></div>
    </div>
    <div class="form-row"><label>Color</label><div class="color-swatches" id="ps-colors"></div></div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-save">Save</button>
    </div>`);
  $('#ps-name').value = p.name;
  $('#ps-key').value = p.key;
  $('#ps-icon').value = p.icon || '';
  const getColor = colorSwatches($('#ps-colors'), p.color);
  const submit = async () => {
    const name = $('#ps-name').value.trim();
    if (!name) { toast('A name is required.', true); return; }
    try {
      await api(`/projects/${p.id}`, { method: 'PATCH', body: {
        name, key: $('#ps-key').value.trim(), icon: $('#ps-icon').value.trim(), color: getColor(),
      } });
      closeModal();
      await refresh();
      toast('Project saved.');
    } catch (err) { fail(err); }
  };
  $('#m-save').onclick = submit;
  $('#m-cancel').onclick = closeModal;
}

function openAppearance() {
  modal(`
    <h2>Appearance</h2>
    <div class="form-row"><label>Theme</label><select id="ap-dark">
      <option value="system">System</option>
      <option value="0">Light</option>
      <option value="1">Dark</option>
    </select></div>
    <div class="form-row"><label>Accent</label><div class="color-swatches" id="ap-colors"></div></div>
    <div class="modal-actions">
      <button class="primary-btn" id="m-save">Done</button>
    </div>`);
  $('#ap-dark').value = S.dark === '1' ? '1' : S.dark === '0' ? '0' : 'system';
  $('#ap-dark').onchange = () => {
    S.dark = $('#ap-dark').value;
    localStorage.setItem(LS_DARK, S.dark);
    localStorage.removeItem('ob-dark');
    applyTheme();
    renderUserBox();
  };
  const wrap = $('#ap-colors');
  accentEntries().forEach(([name, hex]) => {
    const sw = el('button', 'swatch' + (name === S.accent ? ' on' : ''));
    sw.style.background = hex;
    sw.title = name;
    sw.onclick = () => {
      S.accent = name;
      localStorage.setItem(LS_ACCENT, name);
      localStorage.removeItem('ob-accent');
      wrap.querySelectorAll('.swatch').forEach(s => s.classList.remove('on'));
      sw.classList.add('on');
      applyTheme();
    };
    wrap.appendChild(sw);
  });
  $('#m-save').onclick = () => { closeModal(); render(); };
}

function openNewLane() {
  const p = project();
  if (!p) return;
  modal(`
    <h2>New lane</h2>
    <div class="form-row"><label>Name</label><input type="text" id="l-name" placeholder="Review"></div>
    <div class="form-row"><label>Kind of lane</label><select id="l-status">
      <option value="todo">To Do</option><option value="doing">In Progress</option>
    </select></div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-create">Create</button>
    </div>`);
  const submit = async () => {
    try {
      await api('/lanes', { method: 'POST', body: { project_id: p.id, name: $('#l-name').value, status: $('#l-status').value } });
      closeModal(); await refresh();
    } catch (err) { fail(err); }
  };
  $('#m-create').onclick = submit;
  $('#m-cancel').onclick = closeModal;
  $('#l-name').focus();
}

function openEditLane(lid) {
  const lane = S.data.lanes.find(l => l.id === lid);
  if (!lane) return;
  modal(`
    <h2>Edit lane</h2>
    <div class="form-row"><label>Name</label><input type="text" id="l-edit-name" maxlength="60"></div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-save">Save</button>
    </div>`);
  const nameInput = $('#l-edit-name');
  nameInput.value = lane.name;
  const submit = async () => {
    const name = nameInput.value.trim();
    if (!name) { toast('A name is required.', true); return; }
    try {
      await api(`/lanes/${lane.id}`, { method: 'PATCH', body: { name } });
      closeModal();
      await refresh();
      toast('Lane saved.');
    } catch (err) { fail(err); }
  };
  $('#m-save').onclick = submit;
  $('#m-cancel').onclick = closeModal;
  nameInput.focus();
  nameInput.select();
  nameInput.onkeydown = e => { if (e.key === 'Enter') submit(); };
}

function openNewLabel() {
  const p = project();
  if (!p) return;
  modal(`
    <h2>New label</h2>
    <div class="form-row"><label>Name</label><input type="text" id="lb-name" placeholder="Bug"></div>
    <div class="form-row"><label>Color</label><div class="color-swatches wrap" id="lb-colors"></div></div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-create">Create</button>
    </div>`);
  const getColor = labelColorSwatches($('#lb-colors'), '#D0453A');
  const submit = async () => {
    try {
      await api('/labels', { method: 'POST', body: { project_id: p.id, name: $('#lb-name').value, color: getColor() } });
      closeModal(); await refresh();
    } catch (err) { fail(err); }
  };
  $('#m-create').onclick = submit;
  $('#m-cancel').onclick = closeModal;
  $('#lb-name').focus();
}

function openNewModule() {
  const p = project();
  if (!p) return;
  modal(`
    <h2>New module</h2>
    <div class="form-row"><label>Name</label><input type="text" id="md-name" placeholder="Launch"></div>
    <div class="form-row"><label>Description</label><input type="text" id="md-desc"></div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-create">Create</button>
    </div>`);
  const submit = async () => {
    try {
      await api('/modules', { method: 'POST', body: { project_id: p.id, name: $('#md-name').value, description: $('#md-desc').value } });
      closeModal(); await refresh();
    } catch (err) { fail(err); }
  };
  $('#m-create').onclick = submit;
  $('#m-cancel').onclick = closeModal;
  $('#md-name').focus();
}

// ---------- search palette ----------

function openSearch() {
  $('#search-overlay').classList.remove('hidden');
  const input = $('#search-input');
  input.value = '';
  $('#search-results').innerHTML = '<div class="palette-empty">Type to search… try assignee:me is:watching is:overdue</div>';
  input.focus();
}
function closeSearch() { $('#search-overlay').classList.add('hidden'); }

let searchTimer;
function onSearchInput() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const q = $('#search-input').value.trim();
    if (!q) { $('#search-results').innerHTML = '<div class="palette-empty">Type to search… try assignee:me is:watching is:overdue</div>'; return; }
    try {
      const { results } = await api(`/search?q=${encodeURIComponent(q)}&limit=20`);
      const box = $('#search-results');
      box.innerHTML = '';
      S.searchIndex = 0;
      if (!results.length) { box.innerHTML = '<div class="palette-empty">Nothing matches.</div>'; return; }
      let lastProject = null;
      results.forEach((t, i) => {
        const p = S.data.projects.find(p => p.id === t.project_id);
        if (p && p.id !== lastProject) {
          lastProject = p.id;
          box.appendChild(el('div', 'palette-section', `${p.name} · ${p.key}`));
        }
        const item = el('button', 'palette-item' + (i === 0 ? ' selected' : ''));
        item.appendChild(el('span', 'card-id', t.project_key ? `${t.project_key}-${t.number}` : taskDisplayId(t)));
        item.appendChild(el('span', 'palette-title', t.title));
        item.appendChild(assigneeBadge(t));
        item.appendChild(el('span', 'label-count', S.data.lanes.find(l => l.id === t.lane_id)?.name || ''));
        item.onclick = () => openSearchResult(t);
        box.appendChild(item);
      });
    } catch (err) { fail(err); }
  }, 180);
}

async function openSearchResult(t) {
  closeSearch();
  selectProject(t.project_id);
  await refresh();
  selectTask(t.id);
  openPanel();
}

// ---------- export & import ----------

function doExport() {
  window.location.href = '/api/export';
}

async function doImport(file) {
  const text = await file.text();
  const mode = confirm('OK = replace everything with this file.\nCancel = merge into current data.')
    ? 'replace' : 'merge';
  try {
    const { projects, tasks } = await api('/import', { method: 'POST', body: { json: text, mode } });
    toast(`Imported ${projects} projects, ${tasks} work items`);
    await refresh();
  } catch (err) { fail(err); }
}

// ---------- markdown ----------

function markdown(src) {
  if (!src) return '<span class="hint">No notes yet.</span>';
  const lines = String(src).split(/\r?\n/);
  let html = '', inCode = false, codeLang = '', codeLines = [], listType = null;
  const closeList = () => { if (listType) { html += `</${listType}>`; listType = null; } };
  const inline = s => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\W)\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  for (const line of lines) {
    const fence = /^```(\w*)/.exec(line.trim());
    if (fence) {
      if (inCode) {
        html += `<pre><code>${esc(codeLines.join('\n'))}</code></pre>`;
        inCode = false; codeLines = [];
      } else { closeList(); inCode = true; codeLang = fence[1]; }
      continue;
    }
    if (inCode) { codeLines.push(line); continue; }

    if (/^\s*$/.test(line)) { closeList(); continue; }
    const h = /^(#{1,4})\s+(.*)/.exec(line);
    if (h) { closeList(); html += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`; continue; }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) { closeList(); html += '<hr>'; continue; }
    const quote = /^>\s?(.*)/.exec(line);
    if (quote) { closeList(); html += `<blockquote>${inline(quote[1])}</blockquote>`; continue; }
    const check = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)/.exec(line);
    if (check) {
      if (listType !== 'ul') { closeList(); html += '<ul>'; listType = 'ul'; }
      html += `<li><input type="checkbox" disabled ${check[1].toLowerCase() === 'x' ? 'checked' : ''}>${inline(check[2])}</li>`;
      continue;
    }
    const ul = /^\s*[-*]\s+(.*)/.exec(line);
    if (ul) {
      if (listType !== 'ul') { closeList(); html += '<ul>'; listType = 'ul'; }
      html += `<li>${inline(ul[1])}</li>`; continue;
    }
    const ol = /^\s*\d+[.)]\s+(.*)/.exec(line);
    if (ol) {
      if (listType !== 'ol') { closeList(); html += '<ol>'; listType = 'ol'; }
      html += `<li>${inline(ol[1])}</li>`; continue;
    }
    closeList();
    html += `<p>${inline(line)}</p>`;
  }
  if (inCode) html += `<pre><code>${esc(codeLines.join('\n'))}</code></pre>`;
  closeList();
  return html;
}

// ---------- refresh & poll ----------

async function refresh() {
  if (!S.me) return;
  const state = await api('/state');
  S.data = { ...EMPTY_DATA(), ...state };
  if (S.projectId && !state.projects.find(p => p.id === S.projectId)) { S.projectId = null; S.view = 'home'; }
  if (S.taskId && !state.tasks.find(t => t.id === S.taskId)) { S.taskId = null; }
  render();
}

function isTypingInPanel() {
  const a = document.activeElement;
  return a && $('#task-panel').contains(a) &&
    (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
}

let pollPending = false;
async function poll() {
  if (!S.me || S.view === 'login' || S.view === 'setup') return;
  if (window._tlDragging) { pollPending = true; return; }
  try {
    const { rev } = await api('/rev');
    if (rev === S.data.rev) { pollPending = false; return; }
    // Don't yank the page out from under someone who is typing; try again soon.
    if (isTypingInPanel()) { pollPending = true; return; }
    pollPending = false;
    await refresh();
  } catch { /* server restarting or session gone */ }
}

// ---------- auth ----------

async function bootAuth() {
  try {
    const res = await fetch('/api/me', { headers: { 'Accept': 'application/json' } });
    if (res.ok) {
      const { user } = await res.json();
      S.me = user;
      restoreNav();
      await refresh();
      return;
    }
  } catch { /* fall through */ }
  await chooseAuthView();
}

async function chooseAuthView() {
  let users = 0;
  try {
    const res = await fetch('/api/health');
    if (res.ok) users = (await res.json()).users || 0;
  } catch { /* default to login */ }
  showAuth(users === 0 ? 'setup' : 'login');
}

function showAuth(view) {
  S.view = view;
  S.me = null;
  S.taskId = null;
  S.projectId = null;
  render();
}

async function logout() {
  try { await fetch('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
  try { localStorage.removeItem(NAV_KEY); } catch { /* ignore */ }
  try { localStorage.removeItem('ob-nav'); } catch { /* ignore */ }
  S.me = null;
  S.adminUsers = null;
  S.data = EMPTY_DATA();
  S.taskId = null;
  S.projectId = null;
  showAuth('login');
}

function renderAuth() {
  $('#app').classList.add('hidden');
  const screen = $('#auth-screen');
  screen.classList.remove('hidden');
  screen.innerHTML = '';
  const setup = S.view === 'setup';
  const left = el('div', 'auth-left');
  const card = el('div', 'auth-card');
  const logo = el('div', 'auth-logo');
  const logoImg = document.createElement('img');
  logoImg.src = '/favicon-minimal.svg';
  logoImg.alt = 'Plank';
  logo.appendChild(logoImg);
  card.appendChild(logo);
  card.appendChild(el('h1', null, setup ? 'Set up Plank' : 'Plank'));
  card.appendChild(el('p', 'auth-sub', setup ? 'Create the first account — it becomes the admin.' : 'Sign in to your team board.'));

  const form = el('form', 'auth-form');
  const mkField = (label, id, type, placeholder, autocomplete) => {
    const row = el('div', 'form-row');
    row.appendChild(el('label', null, label));
    const input = document.createElement('input');
    input.type = type;
    input.id = id;
    input.placeholder = placeholder || '';
    input.autocomplete = autocomplete || '';
    row.appendChild(input);
    form.appendChild(row);
    return input;
  };
  const username = mkField('Username', 'a-username', 'text', 'e.g. ana', 'username');
  const display = setup ? mkField('Display name', 'a-display', 'text', 'e.g. Ana Silva', 'name') : null;
  const password = mkField('Password', 'a-password', 'password', setup ? 'At least 8 characters' : '', setup ? 'new-password' : 'current-password');
  const error = el('div', 'auth-error');
  const submit = el('button', 'primary-btn auth-submit', setup ? 'Create admin account' : 'Sign in');
  submit.type = 'submit';
  form.appendChild(error);
  form.appendChild(submit);
  card.appendChild(form);

  form.onsubmit = async e => {
    e.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      const body = { username: username.value.trim(), password: password.value };
      if (setup) body.display_name = (display.value || '').trim();
      const json = await postJson(setup ? '/auth/register' : '/auth/login', body);
      S.me = json.user;
      S.adminUsers = null;
      S.view = 'home';
      S.projectId = null;
      await refresh();
    } catch (err) {
      error.textContent = err.message || String(err);
      submit.disabled = false;
    }
  };
  screen.appendChild(left);
  left.appendChild(card);
  const hero = el('div', 'auth-hero');
  const brand = el('div', 'auth-hero-brand');
  const heroLogo = el('div', 'auth-hero-logo');
  const heroImg = document.createElement('img');
  heroImg.src = '/favicon-minimal.svg';
  heroImg.alt = 'Plank';
  heroLogo.appendChild(heroImg);
  brand.appendChild(heroLogo);
  brand.appendChild(el('div', 'auth-hero-name', 'Plank'));
  hero.appendChild(brand);
  hero.appendChild(el('p', 'auth-hero-tag', 'A small, self-hosted team board — one workspace, shared by the whole team.'));
  screen.appendChild(hero);
  (setup ? username : username).focus();
}

// ---------- users (admin) ----------

function renderUsers(content) {
  if (!S.me || !S.me.is_admin) {
    content.appendChild(el('div', 'empty-state', 'Admins only.'));
    return;
  }
  if (!S.adminUsers) {
    content.appendChild(el('div', 'hint', 'Loading users…'));
    api('/users').then(({ users }) => {
      S.adminUsers = users;
      if (S.view === 'users') renderContent();
    }).catch(fail);
    return;
  }

  const create = el('div', 'overview-card users-create');
  create.appendChild(el('h3', null, 'Add a user'));
  const grid = el('div', 'form-2col');
  const mk = (label, id, type) => {
    const row = el('div', 'form-row');
    row.appendChild(el('label', null, label));
    const input = document.createElement('input');
    input.type = type; input.id = id;
    row.appendChild(input);
    grid.appendChild(row);
    return input;
  };
  const nu = mk('Username', 'u-new-username', 'text');
  const nd = mk('Display name', 'u-new-display', 'text');
  const np = mk('Password', 'u-new-pass', 'password');
  const spacer = el('div');
  grid.appendChild(spacer);
  const createBtn = el('button', 'primary-btn', 'Create user');
  createBtn.onclick = async () => {
    try {
      await api('/users', { method: 'POST', body: {
        username: nu.value.trim(), display_name: nd.value.trim(), password: np.value,
      } });
      S.adminUsers = null;
      toast('User created.');
      renderContent();
    } catch (err) { fail(err); }
  };
  grid.appendChild(createBtn);
  create.appendChild(grid);
  content.appendChild(create);

  const list = el('div', 'users-list');
  for (const u of S.adminUsers) {
    const row = el('div', 'user-row');
    const ident = el('div', 'user-ident');
    const uname = el('div', 'user-username', u.username);
    const badges = el('div', 'user-badges');
    if (u.is_admin) badges.appendChild(el('span', 'badge badge-admin', 'admin'));
    if (u.disabled) badges.appendChild(el('span', 'badge badge-disabled', 'disabled'));
    uname.appendChild(badges);
    ident.appendChild(uname);
    row.appendChild(ident);

    const dn = document.createElement('input');
    dn.type = 'text';
    dn.className = 'user-display-input';
    dn.value = u.display_name;
    row.appendChild(dn);
    const saveName = el('button', 'ghost-btn', 'Save name');
    saveName.onclick = async () => {
      try {
        await api(`/users/${u.id}`, { method: 'PATCH', body: { display_name: dn.value.trim() } });
        S.adminUsers = null; renderContent();
      } catch (err) { fail(err); }
    };
    row.appendChild(saveName);

    const toggle = el('button', 'ghost-btn' + (u.disabled ? '' : ' danger-btn'), u.disabled ? 'Enable' : 'Disable');
    toggle.onclick = async () => {
      try {
        await api(`/users/${u.id}`, { method: 'PATCH', body: { disabled: !u.disabled } });
        S.adminUsers = null; renderContent();
      } catch (err) { fail(err); }
    };
    row.appendChild(toggle);

    const reset = el('button', 'ghost-btn', 'Reset password');
    reset.onclick = async () => {
      const pw = prompt(`New password for ${u.username} (min 8 chars)`);
      if (!pw) return;
      try {
        await api(`/users/${u.id}`, { method: 'PATCH', body: { password: pw } });
        toast('Password updated.');
      } catch (err) { fail(err); }
    };
    row.appendChild(reset);
    list.appendChild(row);
  }
  content.appendChild(list);
}

// ---------- events & boot ----------

function cycleTheme() {
  S.dark = S.dark === 'system' ? '1' : S.dark === '1' ? '0' : 'system';
  localStorage.setItem(LS_DARK, S.dark);
  localStorage.removeItem('ob-dark');
  render();
}

function bindEvents() {
  $('#btn-new-project').onclick = openNewProject;
  $('#btn-new-task').onclick = () => openNewTask(null);
  $('#btn-home').onclick = goLastHome;
  const btl = $('#btn-timeline');
  if (btl) btl.onclick = () => { S.projectId = null; S.view = 'timeline'; render(); };
  $('#btn-archive').onclick = () => { S.projectId = null; S.view = 'archive'; render(); };
  const bu = $('#btn-users');
  if (bu) bu.onclick = () => { S.projectId = null; S.view = 'users'; S.adminUsers = null; render(); };
  $('#btn-export').onclick = doExport;
  $('#btn-import').onclick = () => $('#file-import').click();
  $('#file-import').onchange = e => {
    const file = e.target.files[0];
    if (file) doImport(file);
    e.target.value = '';
  };
  $('#btn-theme').onclick = cycleTheme;
  const ba = $('#btn-appearance');
  if (ba) ba.onclick = openAppearance;
  const bps = $('#btn-project-settings');
  if (bps) bps.onclick = openProjectSettings;
  const blo = $('#btn-logout');
  if (blo) blo.onclick = logout;
  $('#btn-collapse').onclick = () => { $('#app').classList.add('sidebar-hidden'); };
  $('#btn-expand').onclick = () => { $('#app').classList.remove('sidebar-hidden'); };
  $('#btn-search').onclick = openSearch;
  const bsh = $('#btn-shortcuts');
  if (bsh) bsh.onclick = openShortcuts;
  $('#btn-close-panel').onclick = closePanel;
  // Clicking anywhere outside the open task panel (and outside a task card)
  // closes it — the panel is an overlay, it never squeezes the page.
  document.addEventListener('click', e => {
    const panel = $('#task-panel');
    if (!panel || !panel.classList.contains('open')) return;
    if (panel.contains(e.target)) return;
    const t = e.target && e.target.closest ? e.target.closest('#modal-overlay, #search-overlay, .toast') : null;
    if (t) return;
    // Task openers handle themselves (open / switch instead of close).
    const opener = e.target && e.target.closest ? e.target.closest('.card, .tl-row, .mini-task, .palette-item, .list-table tbody tr') : null;
    if (opener) return;
    closePanel();
  });
  $('#search-input').addEventListener('input', onSearchInput);
  $('#search-overlay').addEventListener('click', e => { if (e.target.id === 'search-overlay') closeSearch(); });
  $('#modal-overlay').addEventListener('click', e => { if (e.target.id === 'modal-overlay') closeModal(); });
  document.querySelectorAll('.glass-tab').forEach(btn => {
    btn.onclick = () => { S.panelTab = btn.dataset.panelTab; renderTaskPanel(); };
  });

  document.addEventListener('keydown', e => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); return; }
    if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); openNewTask(null); return; }
    if (mod && (e.key === '/' || e.code === 'Slash' || e.code === 'NumpadDivide')) { e.preventDefault(); openNewTask(null); return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'n') { e.preventDefault(); openNewTask(null); return; }
    if (mod && e.key === '0') { e.preventDefault(); goLastHome(); return; }
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      $('#app').classList.toggle('sidebar-hidden');
      return;
    }
    if (e.key === 'Escape') {
      if (!$('#search-overlay').classList.contains('hidden')) closeSearch();
      else if (!$('#modal-overlay').classList.contains('hidden')) closeModal();
      else if ($('#task-panel').classList.contains('open')) closePanel();
    }
    if (!$('#search-overlay').classList.contains('hidden') && ['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) {
      const items = [...document.querySelectorAll('.palette-item')];
      if (!items.length) return;
      e.preventDefault();
      S.searchIndex = (S.searchIndex + (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0) + items.length) % items.length;
      items.forEach((n, i) => n.classList.toggle('selected', i === S.searchIndex));
      if (e.key === 'Enter') items[S.searchIndex].click();
      items[S.searchIndex].scrollIntoView({ block: 'nearest' });
    }
  });
}

(function boot() {
  bindEvents();
  loadFilters();
  loadTimeline();
  loadHomeBoard();
  loadArchiveFilters();
  if (window.matchMedia) {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', () => { if (S.dark === 'system') applyTheme(); });
  }
  bootAuth();
  setInterval(poll, 3000);
})();
