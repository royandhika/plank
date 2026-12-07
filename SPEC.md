# Plank — Spec v2.1 (team server, build-ready)

> Renamed from MyBoard v2.1 / OpenBoard Web. Legacy names are still accepted
> as fallbacks: cookie `mb_session`, env `OPENBOARD_STORE`/`OPENBOARD_DATA`,
> DB file `openboard.sqlite`, export `format: "openboard"`, localStorage `ob-*`.

> Source baseline: `openboard/` (Rust core + SwiftUI Mac app) + `openboard-web/` (Node + vanilla JS).
> Decisions locked:
> - Platform: **Web service** (Node `node:sqlite` + static `public/`, zero deps — like `openboard-web/`)
> - Principle: **Self-hosted multi-user server, single team / single role**
> - Theming: **keep per-project `color + icon`, drop gradient editor**
> - New fields: **single assignee + comments + watchers (minimal) + start_date**. No estimates / subtasks / attachments for v1.
> - Auth v1: **cookie sessions only. No API tokens, no CLI.** Agent/CLI deferred to post-v1.

---

## 1. Vision & principles

**One-liner:** A small, self-hosted team board — one workspace, shared by the whole team.

- **Self-hosted, single team:** One server, one SQLite file on the server. All logged-in users see the **same workspace** (all projects/tasks). No per-project invites/sharing in v1. One role: `member`. First user to register becomes `admin` (can list/create/disable users + export). Everyone else equal: can create/edit/archive anything.
- **Accounts required:** Username + password (server-local). No SSO/OAuth in v1. Sessions via HttpOnly cookie `plank_session` (legacy `mb_session` accepted). All `/api/*` (except `POST /api/auth/login`, `POST /api/auth/register` when empty, `GET /api/health`) require auth → 401 `{error:'Login required.'}`.
- **Lean, not Jira:** Tasks + notes + comments + assignee + watchers + labels + modules + start/due dates. Still NO: estimates, true subtasks (use Markdown `- [ ]`), attachments (paste links), dependencies, recurrence, custom fields, Gantt.
- **Keyboard-first:** keep OpenBoard shortcuts (`Cmd+K`, `Cmd+N`, `Cmd+0`, `Esc`).
- **Live for many tabs/users:** writes bump in-memory `rev`; UI polls `GET /rev` every **3s** (matches current `app.js`) and refetches `GET /state` on change. Don't yank while typing in panel (`isTypingInPanel` guard stays). Single Node process v1 (see §5 for restart caveat).
- **Export owns your data:** Full JSON export v9 (see §3.8), per-project export, merge/replace import, daily auto-backup on server.
- **Tiny & fast:** Zero npm deps, no build step, Node ≥22.5. Target <20 users, <10k tasks on SQLite WAL.

**Non-goals v1:** per-project permissions, multiple teams/roles, SSO, API tokens/CLI, realtime sockets, notifications pipeline (watchers stored, only in-app filter), mobile apps.

---

## 2. Data model (delta vs OpenBoard v8)

### 2.1 Kept as-is

`Project(id, name, key[1-5 UNIQUE], notes, icon, color, archived, sort_order, created_at, next_number)`, `Lane(id, project_id, name, status[backlog|todo|doing|done], sort_order)` (exactly one `backlog` per project, `task.status` always = lane's status), `Label(id, project_id, name UNIQUE-per-project, color, sort_order)`, `Module(id, project_id, name UNIQUE, description, sort_order)`, `TaskChange(task_id, at, field, old_value, new_value)` with 60s fold for title/notes, `Cycle/Pin` preserved on import/export but **no UI**.

Theming simplified: keep `project.icon (emoji string, '' = none, default 'folder')` + `project.color (token: indigo/blue/teal/green/orange/pink/purple/red)`. Drop `theme_colors, theme_mode, theme_intensity, theme_grain` from UI. DB: keep columns for v8 import compat, ignore on render. New exports write stub `theme_colors:[], theme_mode:'auto', theme_intensity:50, theme_grain:0` for compat.

### 2.2 New / changed

> Table is `app_user`, NOT `user` (`user` is reserved/ambiguous; convention stays singular like `project`/`task`).

| Entity | Fields | Rules |
|---|---|---|
| **app_user** | `id TEXT PK (uuid)`, `username TEXT UNIQUE COLLATE NOCASE NOT NULL (stored lowercase, ^[a-z0-9._-]{2,20}$)`, `display_name TEXT NOT NULL`, `password_hash TEXT NOT NULL (hex, scrypt 64B)`, `salt TEXT NOT NULL (hex, 16B)`, `is_admin INT DEFAULT 0`, `disabled INT DEFAULT 0`, `created_at INT NOT NULL` | Username immutable after create. Password ≥8 chars. Disabled users can't login; rows stay so old tasks/comments keep attribution (UI appends `(disabled)`). No DELETE (disable instead). |
| **session** | `token TEXT PK (hex, 32B)`, `user_id TEXT REFERENCES app_user(id) ON DELETE CASCADE`, `created_at INT`, `expires_at INT (30d sliding)` | Server-side table (revocable, not JWT). Cookie `plank_session=token; HttpOnly; Path=/; SameSite=Lax` (+ `Secure` when HTTPS). Legacy `mb_session` cookie is also accepted. |
| **Task delta** | Add `assignee_id TEXT REFERENCES app_user(id) ON DELETE SET NULL`, `start_date TEXT (YYYY-MM-DD or NULL)` | `assignee_id` must be existing non-disabled user or null. `start_date`/`due_date` use existing strict date validator (leap-year aware). If both set, `start_date <= due_date` else 400. History: `assignee: OldDisplay → NewDisplay`, `start date: old → new`. `sort_order` within lane unchanged. Serialized in API as `assignee_id, start_date` + `comment_count, watcher_count` counts (not full rows). |
| **comment** | `id TEXT PK`, `task_id TEXT REFERENCES task(id) ON DELETE CASCADE`, `author_id TEXT REFERENCES app_user(id) ON DELETE SET NULL`, `body_md TEXT NOT NULL (1..5000 chars)`, `created_at INT`, `edited_at INT NULL` | Flat chronological, no threading. Author can edit own within 15 min (server enforces `now - created_at <= 900000`, sets `edited_at`); author or admin can hard-delete (v1 = hard delete, no tombstone). Rendered with existing `markdown()` helper. |
| **watcher** | `(task_id TEXT REFERENCES task(id) ON DELETE CASCADE, user_id TEXT REFERENCES app_user(id) ON DELETE CASCADE, PK(task_id,user_id))` | Idempotent toggle (`INSERT OR IGNORE` / `DELETE`). Auto-watch (all `OR IGNORE`): task create → creator, assign → assignee, comment → author. Removable. Powers `is:watching` + Home "Watching" + card eye count. NOT in history. No email/push v1. |
| **Project membership** | NONE | Whole workspace visible to all non-disabled users. |

### 2.3 Validation (store layer, not just UI)

- All OpenBoard rules stay: `requiredText`, key `^[A-Z][A-Z0-9]{0,4}$` + suggest (`PW`/`WEB`/`PRJ`) + dedupe, one backlog lane, label/module unique per project (case-insensitive), priority/kind/status enums, date format, `completed_at` on done-enter/exit, archived excluded from board/search, delete needs `yes:true`.
- New: `assignee_id` → 404 if unknown/disabled; `start_date/due_date` → 400 on bad shape or `start > due`; `comment body` trimmed 1..5000 else 400; watcher toggle idempotent; `username` lowercased before validate + UNIQUE; password ≥8.

---

## 3. Functional spec

### 3.1 Auth + users (SPA views, not server routes)

`server.js:serveStatic()` serves `index.html` for all non-API GETs, so there are **no separate `/login` pages on the server**. Implement as SPA views in `public/app.js`:

- `S.view` gains `'login' | 'setup'` + `S.me = null | {id,username,display_name,is_admin}`.
- Boot: `bindEvents(); GET /api/me → S.me; GET /api/state` on 401 → check `GET /api/health` + user-count probe → show `setup` if zero users else `login`. `api()` helper throws on 401; global handler switches to login view (don't loop).
- `setup` (only when zero users): `{username, display_name, password}` → `POST /api/auth/register` → creates `is_admin=1`, sets cookie, `S.me` set.
- `login`: `{username,password}` → `POST /api/auth/login` → Sets cookie, returns `{user}`.
- Header shows `display_name + Logout` (`POST /api/auth/logout` clears cookie with `Set-Cookie: plank_session=; Max-Age=0`).
- First-run seed (implemented): if `ADMIN_USERNAME` + `ADMIN_PASSWORD` are set and the DB has zero users, the server creates that admin on boot (optional `ADMIN_DISPLAY_NAME`). Otherwise the setup SPA view creates the first admin. Ignored once any user exists.
- Admin-only UI (visible iff `S.me.is_admin`): Users panel `GET /api/users`, `POST /api/users {username,display_name,password}`, `PATCH /api/users/:id {display_name?,disabled?,password?}`. Never render hashes.

### 3.2 Board + List (assignee/start deltas)

- Card adds: assignee circle (initials from `display_name`, `title=display_name (@username)`; grey `–` if unassigned; `(disabled)` suffix if disabled), `start–due` line if either set (overdue red if `due < today && status != done`), eye `👁 n` if `watcher_count>0`.
- Filters (persist `localStorage`): `Assignee: All/Me/Unassigned/<user>`, `Watching only` toggle, `Overdue` toggle + existing status/label/module. Inspector/card edits `PATCH /tasks/:id` (records history).
- Drag between lanes unchanged + `POST /reorder`.

### 3.3 Task inspector (Details + Comments + History)

- 3 tabs: **Details / Comments (n) / History**. `comment_count` drives tab label; comments fetched lazily via `GET /tasks/:id/comments` (not in `state`).
- Details: same as OpenBoard + Assignee `<select>` (Unassigned + active users) + Start `<input type=date>` + Due + Clear (sends `no_assignee/no_start/no_due`).
- Comments: flat list `author display_name (@username), time, body_md rendered`, own-comment Edit (client hides Edit button if `now - created_at > 15m`, server still enforces) + Delete, textbox + `Cmd+Enter` to post. Posting auto-watches.
- History: unchanged + shows `assignee`/`start date` entries. Watch toggles NOT in history.

### 3.4 Home / Overview (team-aware)

- Home adds on top: `Assigned to me`, `Watching`, then Overdue / Due this week / In progress (rows show assignee initials).
- Project Overview adds `by assignee` mini-breakdown (counts per active user + Unassigned). Sums must equal board counts (archived excluded).

### 3.5 Search (`Cmd+K`)

- Base semantics unchanged: split query into words (any script, case-insensitive), every word must match somewhere, ≥1 word must hit task itself. Ranking: exact id 100 > id-prefix 80 > title-starts-word 40 > title-word-prefix 30 > title-contains 20 > label 12 > module 10 > assignee 6 > notes 6 > comment 3 > project 1. Open +5 over done. Tie-break newer `created_at` → higher `number`. Cap tasks at `limit` (default 20), projects/modules at 8.
- New haystack: `assignee display_name + username` (w=6), `comment bodies` for that task (w=3, substring), `start_date` substring (w=2).
- Qualifiers (pre-parse **before** word-match, case-insensitive, removed from words): `assignee:me|<username>` (server resolves `me` from session cookie; unknown username → empty results, not error), `is:watching` (filter to `watcher` rows for session user), `is:overdue` (`due_date < today && status != done`). Remaining words use base semantics. Authed endpoint: `GET /search` derives user from cookie.
- Store signature: `search(query, limit, {userId})`.

### 3.6 Notes + Comments Markdown

- Reuse existing `markdown()` in `app.js:1053` (headings, lists, `- [ ]`, quotes, code, bold/italic/strike, links). No uploads — links only. Same renderer for notes preview + comment bodies (escape via `esc()` first — already done).

### 3.7 Appearance (simplified)

- Global Settings (v1 = `localStorage` per browser, NOT server table — document explicitly): `plank-dark: 0/1` (+ `system` option = follow `matchMedia`, default `system`), accent token (legacy `ob-dark`/`ob-accent` migrated automatically). No per-project gradient editor/popover.
- Project/accent palette is 15 tokens (`COLOR_TOKENS` in `public/app.js` stays source of truth; `plank-*` keys, `--ctx` context accent follows the open project). Label palette is a separate 36-hex rainbow (`LABEL_COLORS`), stored as `#RRGGBB`.
- Project header: color token → CSS `var(--proj-color)` (`COLOR_TOKENS` map in `app.js` stays source of truth) tints sidebar dot + top border/glow, icon emoji left (`ICON_EMOJI`, `''`→`📁`). Project settings only: `name, key, icon (emoji), color (15 swatches, hue-sorted)`.

### 3.8 Export / Import (v9)

v9 example (exact keys agent must emit — current server emits `format: "plank"`, accepts `"openboard"` on import):
```json
{
  "format": "plank", "version": 9, "exported_at": 1795042800000,
  "projects": [{"id":"...","name":"Personal Website","key":"WEB","icon":"globe","color":"teal","notes":"","archived":false,"sort_order":2,"created_at":1787266800000,"theme_colors":[],"theme_mode":"auto","theme_intensity":50,"theme_grain":0}],
  "lanes": [{"id":"...","project_id":"...","name":"In Progress","status":"doing","sort_order":2}],
  "labels": [], "cycles": [], "modules": [],
  "tasks": [{"id":"...","project_id":"...","lane_id":"...","number":12,"title":"Fix footer","notes":"...","status":"doing","priority":"high","kind":"bug","due_date":"2026-12-01","start_date":"2026-11-20","assignee_id":"...","assignee_username":"ana","label_ids":[],"module_id":null,"sort_order":0,"created_at":1787266800000,"completed_at":null,"archived_at":null}],
  "comments": [{"id":"...","task_id":"...","author_username":"ana","body_md":"...","created_at":1787266800000,"edited_at":null}],
  "watchers": [{"task_id":"...","username":"ana"}],
  "pins": [], "history": [{"task_id":"...","at":1787266800000,"field":"assignee","old_value":"–","new_value":"Ana"}]
}
```
- Export includes `users:[{id,username,display_name,created_at}]` (in full-file export; per-project export includes only referenced users). NEVER export `password_hash/salt/tokens`.
- Import accepts v7/v8/v9 (`format: "plank"` or `"openboard"`). v7/v8 → defaults `assignee=null, start_date=null, comments=[], watchers=[]`. Resolve `assignee_username/author_username/username` by lowercased `username` against `app_user`; unknown → `null`/skip + collect `warnings[]` (don't fail). Return `ImportSummary {projects, tasks, warnings[]}` + fresh `state`.
- `replace` wipes `project/lane/label/module/task/task_label/task_change/comment/watcher` but **never `app_user/session`**. `merge` upserts by `id`.
- Backup: on server start, if no `data/backups/plank-YYYY-MM-DD.json` today, write full v9 export (keep newest 7, prune `plank-*` + legacy `openboard-*`, `fs.mkdirSync(...,recursive)`).

---

## 4. API spec (extends openboard-web, all authed except noted)

```
# public
POST /api/auth/login {username,password} → {user:{id,username,display_name,is_admin}} + Set-Cookie
POST /api/auth/register {username,display_name,password} # only if 0 users → creates admin, else 403
GET  /api/health → {ok:true, users: <count>}  # count lets SPA choose setup vs login without leaking users

# authed (cookie plank_session)
POST /api/auth/logout → {ok:true} + clear-cookie
GET  /api/me → {user}
GET  /api/state → {rev, projects, lanes, labels, modules, tasks:[{...task, assignee_id, start_date, comment_count, watcher_count}], users:[{id,username,display_name}], watchers:[{task_id,user_id}]}
GET  /api/rev → {rev}

# admin only (401 if anon, 403 if non-admin)
GET  /api/users → {users:[{id,username,display_name,is_admin,disabled,created_at}]}
POST /api/users {username,display_name,password} → {user}
PATCH /api/users/:id {display_name?,disabled?,password?} → {user}

# projects/lanes/labels/modules — same as openboard-web, now authed
POST /projects {name,key?,icon?,color?} | PATCH /projects/:id {name?,key?,icon?,color?,notes?,archived?}
POST /lanes {project_id,name,status} | POST /labels {project_id,name,color?} | PATCH/DELETE /labels/:id
POST /modules {project_id,name,description?} | PATCH/DELETE /modules/:id

# tasks — + assignee/start
POST /tasks {project_id,title,notes?,lane_id?|status?,priority?,type?,due_date?,start_date?,label_ids?,module_id?,assignee_id?,top?}
PATCH /tasks/:id {title?,notes?,lane_id?,status?,priority?,type?,due_date?/no_due?,start_date?/no_start?,label_ids?,module_id?/no_module?,assignee_id?/no_assignee?}
POST /tasks/:id/archive | POST /tasks/:id/restore | DELETE /tasks/:id?yes=1 | GET /tasks/:id/history
POST /reorder {lane_id, task_ids}

# comments + watchers
GET  /tasks/:id/comments → [{id,task_id,author:{id,username,display_name},body_md,created_at,edited_at}]
POST /tasks/:id/comments {body_md} → comment (session user = author, auto-watch, bump rev)
PATCH /comments/:id {body_md} (author only, ≤15m else 403) | DELETE /comments/:id (author or admin)
POST /tasks/:id/watch → {watching:true} | DELETE /tasks/:id/watch → {watching:false} (both idempotent)
GET  /search?q=&limit= → {results:[{...task,project_key}]} (uses session user for me/watching)
GET  /export[?project=] | POST /import {json,mode:replace|merge} → {projects,tasks,warnings[],state}
```

Errors `{error}` 400/401/403/404. Every mutation `bump()`s `rev`. `PATCH /tasks/:id` returns `{...task, rev}` (keep current `app.js:609` contract).

---

## 5. Storage

- Engine **SQLite WAL** (`journal_mode=WAL, foreign_keys=ON, busy_timeout=5000`), single file `data/plank.sqlite` (override `PLANK_STORE`; `PLANK_DATA` = dir; legacy `OPENBOARD_STORE`/`OPENBOARD_DATA` and `data/openboard.sqlite` auto-migrated). Fine for single-team v1; note to move to Postgres if >25 concurrent writers.
- Schema (append-only; handle fresh + existing DBs via `PRAGMA table_info` checks):
```sql
CREATE TABLE IF NOT EXISTS app_user(id TEXT PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE NOT NULL, display_name TEXT NOT NULL, password_hash TEXT NOT NULL, salt TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS session(token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS comment(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE, author_id TEXT REFERENCES app_user(id) ON DELETE SET NULL, body_md TEXT NOT NULL, created_at INTEGER NOT NULL, edited_at INTEGER);
CREATE TABLE IF NOT EXISTS watcher(task_id TEXT NOT NULL REFERENCES task(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE, PRIMARY KEY(task_id,user_id));
-- migrate existing tasks:
-- if missing: ALTER TABLE task ADD COLUMN assignee_id TEXT REFERENCES app_user(id) ON DELETE SET NULL;
-- if missing: ALTER TABLE task ADD COLUMN start_date TEXT;
CREATE INDEX IF NOT EXISTS idx_comment_task ON comment(task_id);
CREATE INDEX IF NOT EXISTS idx_watcher_user ON watcher(user_id);
CREATE INDEX IF NOT EXISTS idx_session_user ON session(user_id);
CREATE INDEX IF NOT EXISTS idx_task_assignee ON task(assignee_id);
```
- Auth crypto (zero deps): `salt=randomBytes(16).toString('hex')`, `hash=scryptSync(pw,salt,64,{N:16384,r:8,p:1}).toString('hex')`; compare with `timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'))`; `token=randomBytes(32).toString('hex')`. Lowercase `username` before validate/store.
- `rev`: v1 keeps in-memory `_rev` (reset to 0 on restart — documented limitation; single process). UI polls `GET /rev` every 3s. Never wipe `app_user/session` on project `replace` import.
- Cookies (no deps): implement `parseCookies(req)` from `req.headers.cookie`; login sets `Set-Cookie: plank_session=TOKEN; HttpOnly; Path=/; SameSite=Lax` (+ `Secure` if `process.env.COOKIE_SECURE==='1'`); logout clears with `Max-Age=0`. Legacy `mb_session` is also accepted on read. `Cache-Control: no-store` on `/auth/*` + `/me` (+ `/users*` in the current server).
- Rate-limit login v1: in-memory `Map<ip, number[]>` (prune >60s), max 10 attempts/min/IP → 429 `{error:'Too many attempts.'}`. Key = `req.socket.remoteAddress`. No proxy handling v1.

---

## 6. Build & check

- `npm start` → `http://localhost:4173`. Zero deps, Node ≥22.5. Env: `PORT/HOST/PLANK_STORE/PLANK_DATA/COOKIE_SECURE` (legacy `OPENBOARD_*` accepted) + optional `ADMIN_USERNAME/ADMIN_DISPLAY_NAME/ADMIN_PASSWORD` seed (first boot, empty DB only; `.env` supported via zero-dep loader + Compose `env_file`).
- Seed: Import `../openboard/samples/sample-data.json` (v7) must load (done tasks auto-archive, assignee null, no comments).
- Status (2026-12-07): `bash openboard-web/test.sh` → `ALL PASS` + `bash openboard-web/cr-e2e.sh` → `ALL CR E2E PASS` on `/tmp` stores. Fresh boot creates `My First Project` (Backlog/To Do/In Progress, no Done) when the DB is empty, so a new server is never an empty screen.
- Done = register admin → add user → task assign/start → comment/edit-window → watch → qualifiers search → export v9 → replace-import (users kept) → lane rename/delete → archive-tray drop → timeline drag move/resize works for 2 users + no console errors + light/dark screenshot.

---

## 7. Deferred

Per-project gradient editor, Cycles/Pins UI, Liquid Glass, native menus, API tokens/CLI, SSO, per-project sharing, estimates/subtasks/attachments, realtime sockets, email/push for watchers, Postgres.
Timeline month grid (Timeline v1 is drag-to-move/resize + read + click; dates also edited in Details).

## 8. Post-spec additions (implemented, not in v2.1 plan)

- **Timeline** (cross-project Gantt, frontend-only on `GET /api/state`): 2/4/6/8-week window, `Group: Project/Person`, `Person: Everyone/Me/Unassigned/<user>`, `Project` filter, `Overdue` (no Hide-done — Done == Archive), scheduled bars (`start||due → due||start`) + unscheduled tray, drag-to-move + edge-resize with `PATCH` on drop. Prefs `plank-timeline`, nav `plank-nav`.
- **My Board only** (replaces Home Sections): unified assigned-to-me kanban (Backlog/To Do/In Progress), Project + Overdue toolbar, project-aware drag-drop. Prefs `plank-home-board` (`projectFilter, overdueOnly`).
- **Done == Archive**: no Done lane on new projects; legacy Done hidden; create/move-to-Done auto-archives (`completed_at` + `archived` history); restore falls back to To Do / first visible lane; search excludes archived + done; Overview counts archived as done.
- **Archive tray + postcard**: right-edge tray revealed only while dragging; drop archives with postcard flight to Archive tab.
- **Global Archive table**: mirrors List via shared table; Project/Assignee/Overdue filters (`plank-archive-filters`); Restore/Delete.
- **Custom lanes**: `PATCH /lanes/:id` rename + `DELETE /lanes/:id` (tasks → Backlog); defaults (Backlog, oldest To Do, oldest In Progress) + Done protected; board gear/trash only on custom lanes.
- **New-task dialog**: full create form (lane/type/priority/assignee/start/due/module/labels/notes), not just title.
- **Shortcuts**: `Ctrl+/` + `Alt+N` as `Ctrl+N` fallbacks (browser-reserved), `?` help dialog, sidebar collapse (`⌘S`/`Ctrl+S`).
- **Shell**: overlay task panel (never squeezes board), `?` shortcuts dialog, `--ctx` context accent, hue-sorted accent/label pickers, BETA corner tape, centered Search + New item topbar.
