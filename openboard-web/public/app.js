// OpenBoard Web — the whole frontend: auth, sidebar, board, task panel, search, everything.
'use strict';

// ---------- state ----------

const EMPTY_DATA = () => ({
  projects: [], lanes: [], labels: [], modules: [], tasks: [], users: [], watchers: [], rev: 0,
});

const S = {
  data: EMPTY_DATA(),
  projectId: null,      // null = Home
  view: 'overview',     // overview | board | list | modules | labels | home | archive | users | login | setup
  taskId: null,
  me: null,             // {id,username,display_name,is_admin}
  filters: { label: null, module: null, assignee: '', watching: false, overdue: false },
  dark: localStorage.getItem('ob-dark') || 'system',   // 'system' | '1' (dark) | '0' (light)
  accent: localStorage.getItem('ob-accent') || 'indigo',
  panelTab: 'details',
  searchIndex: 0,
  adminUsers: null,
};

const COLOR_TOKENS = {
  indigo: '#6E5BF0', blue: '#3D8BF2', teal: '#5FD3C6', green: '#34C759',
  orange: '#E6A23C', pink: '#F25BA0', purple: '#A855F7', red: '#D0453A',
};
const STATUS_COLORS = { backlog: '#A0A0A6', todo: '#3D8BF2', doing: '#E6A23C', done: '#34C759' };
const ICON_EMOJI = {
  folder: '📁', hammer: '🔨', globe: '🌐', briefcase: '💼', house: '🏠', wrench: '🔧',
  pencil: '✏️', book: '📚', rocket: '🚀', flag: '🏁', heart: '❤️', cart: '🛒',
  chart: '📈', bolt: '⚡', gear: '⚙️', star: '⭐', camera: '📷', music: '🎵',
};
const TYPE_ICONS = { task: '◻︎', bug: '⦿', feature: '✦', improvement: '↗' };
const PRIORITY_LABEL = { none: 'No priority', low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };
const KIND_LABEL = { task: 'Task', bug: 'Bug', feature: 'Feature', improvement: 'Improvement' };
const FILTER_KEY = 'ob-filters';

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
    const f = JSON.parse(localStorage.getItem(FILTER_KEY) || '{}');
    S.filters.assignee = f.assignee || '';
    S.filters.watching = !!f.watching;
    S.filters.overdue = !!f.overdue;
  } catch { /* ignore */ }
}
function saveFilters() {
  localStorage.setItem(FILTER_KEY, JSON.stringify({
    assignee: S.filters.assignee, watching: S.filters.watching, overdue: S.filters.overdue,
  }));
}

// ---------- nav (persisted: view + project across reloads) ----------

const NAV_KEY = 'ob-nav';
const RESTORABLE_VIEWS = ['home', 'archive', 'users', 'overview', 'board', 'list', 'modules', 'labels'];
function saveNav() {
  if (!S.me) return;
  try {
    localStorage.setItem(NAV_KEY, JSON.stringify({ view: S.view, projectId: S.projectId }));
  } catch { /* ignore */ }
}
function restoreNav() {
  S.view = 'home';
  try {
    const n = JSON.parse(localStorage.getItem(NAV_KEY) || '{}');
    if (RESTORABLE_VIEWS.includes(n.view)) S.view = n.view;
    if (typeof n.projectId === 'string') S.projectId = n.projectId;
    if (S.view === 'users' && !(S.me && S.me.is_admin)) S.view = 'home';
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
  if (!t.due_date || t.status === 'done') return chip;
  const today = todayStr();
  if (t.due_date < today) chip.classList.add('overdue');
  else if (t.due_date <= weekStr()) chip.classList.add('due-soon');
  return chip;
}

function applyTheme() {
  const dark = S.dark === '1' ||
    (S.dark !== '0' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  document.body.classList.toggle('dark', dark);
  const accent = COLOR_TOKENS[S.accent] || COLOR_TOKENS.indigo;
  const p = project();
  const proj = (p && COLOR_TOKENS[p.color]) || accent;
  const root = document.documentElement.style;
  root.setProperty('--accent', accent);
  root.setProperty('--accent-2', accent);
  root.setProperty('--proj-color', proj);
}

// ---------- rendering: shell ----------

function renderSidebar() {
  const list = $('#project-list');
  list.innerHTML = '';
  for (const p of activeProjects()) {
    const btn = el('button', 'project-item' + (p.id === S.projectId ? ' active' : ''));
    btn.appendChild(el('span', 'project-icon', projectIconOf(p)));
    btn.appendChild(el('span', null, p.name));
    btn.appendChild(el('span', 'project-key', p.key));
    btn.onclick = () => selectProject(p.id);
    list.appendChild(btn);
  }
  $('#btn-home').classList.toggle('active', S.projectId === null && S.view === 'home');
  const ub = $('#btn-users');
  if (ub) ub.classList.toggle('active', S.view === 'users');
}

function projectIconOf(p) { return ICON_EMOJI[p.icon] || (p.icon && p.icon.length <= 4 ? p.icon : '📁'); }

function renderTabs() {
  const tabs = $('#tabs');
  tabs.innerHTML = '';
  if (!project() || S.view === 'users') return;
  for (const [key, label] of [['overview', 'Overview'], ['board', 'Board'], ['list', 'List'], ['modules', 'Modules'], ['labels', 'Labels']]) {
    const btn = el('button', 'tab' + (S.view === key ? ' active' : ''), label);
    btn.onclick = () => { S.view = key; render(); };
    tabs.appendChild(btn);
  }
}

function renderTopbar() {
  const p = project();
  const usersView = S.view === 'users';
  $('#project-title').textContent = usersView ? '👥 Users' : (p ? `${projectIconOf(p)} ${p.name}` : '⌂ Home');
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
  if (tb) tb.title = 'Theme: ' + (S.dark === 'system' ? 'System' : S.dark === '1' ? 'Dark' : 'Light');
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
  if (S.view === 'home') return renderHome(content);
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
  let tasks = tasksOf(p.id);
  if (S.filters.label) tasks = tasks.filter(t => (t.label_ids || []).includes(S.filters.label));
  if (S.filters.module) tasks = tasks.filter(t => t.module_id === S.filters.module);
  if (S.filters.assignee) {
    if (S.filters.assignee === 'me') tasks = tasks.filter(t => S.me && t.assignee_id === S.me.id);
    else if (S.filters.assignee === 'none') tasks = tasks.filter(t => !t.assignee_id);
    else tasks = tasks.filter(t => t.assignee_id === S.filters.assignee);
  }
  if (S.filters.watching) tasks = tasks.filter(t => isWatching(t.id));
  if (S.filters.overdue) tasks = tasks.filter(t => t.due_date && t.due_date < todayStr() && t.status !== 'done');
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
    if (m) meta.appendChild(el('span', 'chip', '▣ ' + m.name));
  }
  if (t.start_date || t.due_date) {
    const chip = el('span', 'chip date-chip', dateRangeText(t));
    if (t.due_date && t.status !== 'done') applyDueClass(t, chip);
    meta.appendChild(chip);
  }
  if (t.status === 'done') meta.appendChild(el('span', 'chip done-chip', '✓ Done'));
  if (t.watcher_count > 0) meta.appendChild(el('span', 'chip eye-chip', '👁 ' + t.watcher_count));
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

  const watchBtn = el('button', 'ghost-btn toggle' + (S.filters.watching ? ' on' : ''), '👁 Watching');
  watchBtn.onclick = () => { S.filters.watching = !S.filters.watching; saveFilters(); render(); };
  row.appendChild(watchBtn);

  const overBtn = el('button', 'ghost-btn toggle' + (S.filters.overdue ? ' on' : ''), '⏱ Overdue');
  overBtn.onclick = () => { S.filters.overdue = !S.filters.overdue; saveFilters(); render(); };
  row.appendChild(overBtn);

  if (S.filters.label) {
    const label = labelById(S.filters.label);
    const note = el('span', 'filter-note', `Label: ${label ? label.name : ''} ✕`);
    note.onclick = () => { S.filters.label = null; render(); };
    row.appendChild(note);
  }
  if (S.filters.module) {
    const m = moduleById(S.filters.module);
    const note = el('span', 'filter-note', `Module: ${m ? m.name : ''} ✕`);
    note.onclick = () => { S.filters.module = null; render(); };
    row.appendChild(note);
  }
  return row;
}

// ---------- board ----------

function renderBoard(content) {
  const p = project();
  const board = el('div', 'board');

  content.appendChild(renderFilterBar());

  const tasks = visibleTasks();
  for (const lane of lanesOf(p.id)) {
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
    const addBtn = el('button', 'lane-add', '＋');
    addBtn.title = `New item in ${lane.name}`;
    addBtn.onclick = () => openNewTask(lane.id);
    header.appendChild(addBtn);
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

  const addLane = el('button', 'add-card', '＋ New lane');
  addLane.style.minWidth = '140px';
  addLane.onclick = () => openNewLane();
  board.appendChild(addLane);

  content.appendChild(board);
  bindCardDrag();
}

function addCardButton(lane) {
  const btn = el('button', 'add-card', '＋ Add item');
  btn.onclick = () => openNewTask(lane.id);
  return btn;
}

function bindCardDrag() {
  document.querySelectorAll('.card[draggable="true"]').forEach(card => {
    card.addEventListener('dragstart', e => {
      e.dataTransfer.setData('text/plain', card.dataset.id);
      e.dataTransfer.effectAllowed = 'move';
      requestAnimationFrame(() => card.classList.add('dragging'));
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  });
}

// ---------- list ----------

function renderList(content) {
  const p = project();
  content.appendChild(renderFilterBar());
  const tasks = visibleTasks().sort((a, b) =>
    a.lane_id === b.lane_id ? a.sort_order - b.sort_order : laneOrder(p.id, a.lane_id) - laneOrder(p.id, b.lane_id));
  if (!tasks.length) return emptyState(content, 'No work items yet', 'Add the first one from the board or ＋ New item.');

  const table = el('table', 'list-table');
  const head = el('tr');
  for (const h of ['ID', 'Title', 'Owner', 'Lane', 'Type', 'Priority', 'Start', 'Due', 'Labels']) head.appendChild(el('th', null, h));
  const thead = el('thead'); thead.appendChild(head); table.appendChild(thead);
  const tbody = el('tbody');
  for (const t of tasks) {
    const row = el('tr');
    row.appendChild(el('td', 'card-id', taskDisplayId(t)));
    const title = el('td');
    title.appendChild(el('span', 'type-ico', TYPE_ICONS[t.kind])); title.append(' ' + t.title);
    row.appendChild(title);
    const owner = el('td');
    owner.appendChild(assigneeBadge(t));
    row.appendChild(owner);
    const lane = S.data.lanes.find(l => l.id === t.lane_id);
    row.appendChild(el('td', null, lane ? lane.name : ''));
    row.appendChild(el('td', null, KIND_LABEL[t.kind]));
    row.appendChild(el('td', null, PRIORITY_LABEL[t.priority]));
    row.appendChild(el('td', 'card-id', t.start_date || ''));
    row.appendChild(el('td', 'card-id', t.due_date || ''));
    const labels = el('td');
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
    row.onclick = () => { selectTask(t.id); openPanel(); };
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  content.appendChild(table);
}

function laneOrder(pid, laneId) {
  return lanesOf(pid).findIndex(l => l.id === laneId);
}

// ---------- overview ----------

function renderOverview(content) {
  const p = project();
  const tasks = tasksOf(p.id);
  const done = tasks.filter(t => t.status === 'done');
  const open = tasks.filter(t => t.status !== 'done');
  const today = todayStr();
  const week = weekStr();
  const overdue = open.filter(t => t.due_date && t.due_date < today);
  const dueWeek = open.filter(t => t.due_date && t.due_date >= today && t.due_date <= week);
  const doing = open.filter(t => t.status === 'doing');

  const grid = el('div', 'overview-grid');
  grid.appendChild(overviewCard('Progress', `${done.length} of ${tasks.length} done`, tasks.length ? done.length / tasks.length : 0));
  grid.appendChild(overviewCard('In progress', `${doing.length} items`, null, doing));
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
    const withLabel = tasks.filter(t => (t.label_ids || []).includes(l.id));
    const lDone = withLabel.filter(t => t.status === 'done');
    const row = el('div', 'mini-task');
    const dot = el('span', 'label-dot');
    dot.style.background = l.color;
    row.appendChild(dot);
    row.appendChild(el('span', null, l.name));
    row.appendChild(el('span', 'label-count', `${lDone.length}/${withLabel.length} done`));
    row.onclick = () => { S.filters.label = l.id; S.view = 'board'; render(); };
    labelStats.appendChild(row);
  }
  content.appendChild(labelStats);
}

function overviewCard(title, subtitle, ratio, tasks) {
  const card = el('div', 'overview-card');
  card.appendChild(el('h3', null, title));
  card.appendChild(el('div', 'overview-num', subtitle.split(' ')[0]));
  card.appendChild(el('div', 'card-id', subtitle));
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
    if (tasks.length > 5) card.appendChild(el('div', 'card-id', `…and ${tasks.length - 5} more`));
  }
  return card;
}

// ---------- modules & labels ----------

function renderModules(content) {
  const p = project();
  const row = el('div', 'toolbar-row');
  const add = el('button', 'ghost-btn', '＋ New module');
  add.onclick = () => openNewModule();
  row.appendChild(add);
  content.appendChild(row);

  const grid = el('div', 'module-grid');
  for (const m of modulesOf(p.id)) {
    const card = el('div', 'module-card');
    card.onclick = () => { S.filters.module = m.id; S.view = 'board'; render(); };
    card.appendChild(el('h3', null, '▣ ' + m.name));
    card.appendChild(el('p', null, m.description || ' '));
    const tasks = tasksOf(p.id).filter(t => t.module_id === m.id);
    const done = tasks.filter(t => t.status === 'done').length;
    const bar = el('div', 'progress-bar');
    const fill = el('i');
    fill.style.width = tasks.length ? `${Math.round(done / tasks.length * 100)}%` : '0%';
    bar.appendChild(fill);
    card.appendChild(bar);
    card.appendChild(el('div', 'card-id', `${done}/${tasks.length} done · click to filter`));
    grid.appendChild(card);
  }
  content.appendChild(grid);
}

function renderLabels(content) {
  const p = project();
  const row = el('div', 'toolbar-row');
  const add = el('button', 'ghost-btn', '＋ New label');
  add.onclick = () => openNewLabel();
  row.appendChild(add);
  content.appendChild(row);

  const list = el('div');
  for (const l of labelsOf(p.id)) {
    const item = el('div', 'label-row');
    const dot = el('span', 'label-dot');
    dot.style.background = l.color;
    item.appendChild(dot);
    item.appendChild(el('span', 'label-name', l.name));
    const tasks = tasksOf(p.id).filter(t => (t.label_ids || []).includes(l.id));
    item.appendChild(el('span', 'label-count', `${tasks.length} items`));
    const rename = el('button', 'icon-btn', '✎');
    rename.title = 'Rename';
    rename.onclick = async () => {
      const name = prompt('Label name', l.name);
      if (name && name !== l.name) {
        try { await api(`/labels/${l.id}`, { method: 'PATCH', body: { name } }); await refresh(); }
        catch (err) { fail(err); }
      }
    };
    const color = document.createElement('input');
    color.type = 'color'; color.value = l.color;
    color.style.cssText = 'width:26px;height:26px;border:none;background:none;cursor:pointer;padding:0;';
    color.onchange = async () => {
      try { await api(`/labels/${l.id}`, { method: 'PATCH', body: { color: color.value } }); await refresh(); }
      catch (err) { fail(err); }
    };
    const del = el('button', 'icon-btn danger-btn', '🗑');
    del.title = 'Delete label';
    del.onclick = async () => {
      if (!confirm(`Delete label '${l.name}' from its items?`)) return;
      try { await api(`/labels/${l.id}`, { method: 'DELETE' }); await refresh(); }
      catch (err) { fail(err); }
    };
    item.append(rename, color, del);
    list.appendChild(item);
  }
  content.appendChild(list);
}

// ---------- home & archive ----------

function miniRow(t, showProject) {
  const row = el('div', 'mini-task');
  row.appendChild(assigneeBadge(t));
  row.appendChild(el('span', 'card-id', taskDisplayId(t)));
  row.appendChild(el('span', 'mini-title', t.title));
  if (showProject) {
    const p = S.data.projects.find(p => p.id === t.project_id);
    row.appendChild(el('span', 'label-count', p ? p.name : ''));
  }
  row.onclick = () => {
    if (t.project_id !== S.projectId) selectProject(t.project_id);
    selectTask(t.id);
    openPanel();
  };
  return row;
}

function renderHome(content) {
  const all = S.data.tasks.filter(t => !t.archived_at);
  const open = all.filter(t => t.status !== 'done');
  const me = S.me ? S.me.id : null;
  const today = todayStr();
  const week = weekStr();
  const assigned = me ? open.filter(t => t.assignee_id === me) : [];
  const watching = me ? all.filter(t => isWatching(t.id)) : [];
  const groups = [
    ['Assigned to me', assigned, 'Nothing assigned to you.'],
    ['Watching', watching, 'Not watching anything yet.'],
    ['Overdue', open.filter(t => t.due_date && t.due_date < today), 'Nothing here — nice.'],
    ['Due this week', open.filter(t => t.due_date && t.due_date >= today && t.due_date <= week), 'Nothing here — nice.'],
    ['In progress', open.filter(t => t.status === 'doing'), 'Nothing here — nice.'],
  ];
  const grid = el('div', 'overview-grid');
  for (const [title, tasks, empty] of groups) {
    const card = el('div', 'overview-card');
    card.appendChild(el('h3', null, title + (tasks.length ? ` · ${tasks.length}` : '')));
    if (!tasks.length) card.appendChild(el('div', 'card-id', empty));
    for (const t of tasks.slice(0, 8)) card.appendChild(miniRow(t, true));
    if (tasks.length > 8) card.appendChild(el('div', 'card-id', `…and ${tasks.length - 8} more`));
    grid.appendChild(card);
  }
  content.appendChild(grid);
}

function renderArchive(content) {
  const archived = S.data.tasks.filter(t => t.archived_at);
  if (!archived.length) return emptyState(content, 'Archive is empty', 'Archived work items rest here, with their history.');
  const grid = el('div', 'module-grid');
  for (const t of archived) {
    const card = el('div', 'module-card');
    const p = S.data.projects.find(p => p.id === t.project_id);
    card.appendChild(el('div', 'card-id', `${taskDisplayId(t)} · ${p ? p.name : ''}`));
    card.appendChild(el('h3', null, t.title));
    const restore = el('button', 'ghost-btn', '↩ Restore');
    restore.onclick = async e => {
      e.stopPropagation();
      try { await api(`/tasks/${t.id}/restore`, { method: 'POST' }); await refresh(); toast(`Restored ${taskDisplayId(t)}`); }
      catch (err) { fail(err); }
    };
    card.appendChild(restore);
    grid.appendChild(card);
  }
  content.appendChild(grid);
}

function emptyState(content, title, subtitle) {
  const node = el('div', 'empty-state');
  node.appendChild(el('div', 'big', '▤'));
  node.appendChild(el('div', null, title));
  node.appendChild(el('div', 'card-id', subtitle));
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
      const edit = el('button', 'icon-btn', '✎ Edit');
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
      const del = el('button', 'icon-btn danger-btn', '🗑 Delete');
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
  body.appendChild(el('div', 'card-id', 'Loading comments…'));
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
  const startClear = el('button', 'icon-btn', '✕');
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
  const dueClear = el('button', 'icon-btn', '✕');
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
  const watchBtn = el('button', 'ghost-btn toggle' + (watching ? ' on' : ''), watching ? '👁 Watching' : '👁 Watch');
  watchBtn.onclick = () => toggleWatch(t);
  watchRow.appendChild(watchBtn);
  if (t.watcher_count > 0) watchRow.appendChild(el('span', 'card-id', `${t.watcher_count} watcher${t.watcher_count === 1 ? '' : 's'}`));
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
  if (!labelsOf(p.id).length) toggles.appendChild(el('span', 'card-id', 'No labels in this project yet.'));
  labelRow.appendChild(toggles);
  props.appendChild(labelRow);
  body.appendChild(props);

  // Notes: Markdown, edit and preview.
  const notes = el('div', 'notes-area');
  const tools = el('div', 'notes-tools');
  const editBtn = el('button', 'icon-btn', '✎ Edit');
  const prevBtn = el('button', 'icon-btn', '👁 Preview');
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
  const archive = el('button', 'ghost-btn', t.archived_at ? '↩ Restore' : '🗄 Archive');
  archive.onclick = async () => {
    try {
      await api(`/tasks/${t.id}/${t.archived_at ? 'restore' : 'archive'}`, { method: 'POST' });
      toast(`${t.archived_at ? 'Restored' : 'Archived'} ${taskDisplayId(t)}`);
      closePanel();
      await refresh();
    } catch (err) { fail(err); }
  };
  const del = el('button', 'ghost-btn danger-btn', '🗑 Delete');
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
        <tr><td><kbd>⌘N</kbd> / <kbd>Ctrl+N</kbd></td><td>New work item</td></tr>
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
  let color = selected || 'indigo';
  Object.entries(COLOR_TOKENS).forEach(([name, hex]) => {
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

function openNewTask(laneId) {
  const p = project();
  if (!p) return;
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
  const getColor = colorSwatches($('#p-colors'), 'indigo');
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
    localStorage.setItem('ob-dark', S.dark);
    applyTheme();
    renderUserBox();
  };
  const wrap = $('#ap-colors');
  Object.entries(COLOR_TOKENS).forEach(([name, hex]) => {
    const sw = el('button', 'swatch' + (name === S.accent ? ' on' : ''));
    sw.style.background = hex;
    sw.title = name;
    sw.onclick = () => {
      S.accent = name;
      localStorage.setItem('ob-accent', name);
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
      <option value="todo">To Do</option><option value="doing">In Progress</option><option value="done">Done</option>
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

function openNewLabel() {
  const p = project();
  if (!p) return;
  modal(`
    <h2>New label</h2>
    <div class="form-2col">
      <div class="form-row"><label>Name</label><input type="text" id="lb-name" placeholder="Bug"></div>
      <div class="form-row"><label>Color</label><input type="color" id="lb-color" value="#D0453A" style="height:38px"></div>
    </div>
    <div class="modal-actions">
      <button class="ghost-btn" id="m-cancel">Cancel</button>
      <button class="primary-btn" id="m-create">Create</button>
    </div>`);
  const submit = async () => {
    try {
      await api('/labels', { method: 'POST', body: { project_id: p.id, name: $('#lb-name').value, color: $('#lb-color').value } });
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
        item.appendChild(el('span', 'project-key', S.data.lanes.find(l => l.id === t.lane_id)?.name || ''));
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
  if (!src) return '<span class="card-id" style="color:var(--text-3)">No notes yet.</span>';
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
  const card = el('div', 'auth-card');
  card.appendChild(el('div', 'auth-logo', '▤'));
  card.appendChild(el('h1', null, setup ? 'Set up MyBoard' : 'Sign in'));
  card.appendChild(el('p', 'auth-sub', setup ? 'Create the first account — it becomes the admin.' : 'Welcome back. Sign in to your team board.'));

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
  screen.appendChild(card);
  (setup ? username : username).focus();
}

// ---------- users (admin) ----------

function renderUsers(content) {
  if (!S.me || !S.me.is_admin) {
    content.appendChild(el('div', 'empty-state', 'Admins only.'));
    return;
  }
  if (!S.adminUsers) {
    content.appendChild(el('div', 'card-id', 'Loading users…'));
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
  localStorage.setItem('ob-dark', S.dark);
  render();
}

function bindEvents() {
  $('#btn-new-project').onclick = openNewProject;
  $('#btn-new-task').onclick = () => openNewTask(null);
  $('#btn-home').onclick = () => { S.projectId = null; S.view = 'home'; render(); };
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
    if (mod && e.key === '0') { e.preventDefault(); S.projectId = null; S.view = 'home'; render(); return; }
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
  if (window.matchMedia) {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', () => { if (S.dark === 'system') applyTheme(); });
  }
  bootAuth();
  setInterval(poll, 3000);
})();
