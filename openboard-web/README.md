# Plank

A self-hosted team board: one workspace, one SQLite file, cookie sign-in.
Renamed from OpenBoard Web / MyBoard v2.1.

No npm packages, no build step. Node's built-in SQLite plus a plain HTML/CSS/JS frontend.

## Run it

Needs Node.js 22.5 or newer. Nothing to install:

```bash
cd openboard-web
npm start            # or: node --experimental-sqlite server.js
```

```
Plank running at http://127.0.0.1:4173
Data file: …/openboard-web/data/plank.sqlite
```

Open **http://localhost:4173**. The first visit shows a **setup** form: the first account you
create becomes the `admin`. Everyone else you add signs in as a `member`.

If a legacy `data/openboard.sqlite` is present, it is used automatically when no
`plank.sqlite` exists yet.

### Environment

| Variable         | Default                    | Meaning                                             |
| ---------------- | -------------------------- | --------------------------------------------------- |
| `PORT`           | `4173`                     | HTTP port                                           |
| `HOST`           | `127.0.0.1`                | Bind address (`0.0.0.0` to expose on the LAN)       |
| `PLANK_STORE`    | `<data>/plank.sqlite`      | Full path to the SQLite file (legacy `OPENBOARD_STORE` still accepted) |
| `PLANK_DATA`     | `./data`                   | Data directory (holds the DB and `backups/`) (legacy `OPENBOARD_DATA` still accepted) |
| `COOKIE_SECURE=1`| off                        | Add `Secure` to the session cookie (use behind HTTPS) |
| `ADMIN_USERNAME` | (unset)                    | Seed default admin on first boot (empty DB only). Requires `ADMIN_PASSWORD`. |
| `ADMIN_DISPLAY_NAME` | `ADMIN_USERNAME`       | Display name for the seeded admin. |
| `ADMIN_PASSWORD` | (unset)                    | Password for the seeded admin (≥8 chars). Ignored once any user exists. |

Copy `.env.example` to `.env` (repo root) to set these for both Compose and
bare-metal runs — `server.js` reads `openboard-web/.env` then `../.env`
(no npm deps, real env always wins). Without `ADMIN_*`, first visit shows the
setup form instead.

```bash
PORT=8080 HOST=0.0.0.0 npm start
```

### Docker Compose (on / off with one command)

Needs Docker + Compose v2. From the repo root:

```bash
docker compose up -d --build   # switch on  (builds plank:latest, starts on :4173)
docker compose ps              # check it
docker compose logs -f         # watch logs
docker compose down            # switch off (data is kept)
```

VPS (Cloudflare Tunnel + shared external network): the base file is intentionally
network-free for local use. On the VPS, layer the overlay so Plank joins the shared
network your cloudflared container already uses:

```bash
docker network create network-satriaroy70   # once; skip if it exists
docker compose -f docker-compose.yml -f docker-compose.vps.yml up -d --build
```

Then add a tunnel hostname → service `http://plank:4173` (Cloudflare Zero Trust →
Networks → Tunnels). The overlay defaults the network to `network-satriaroy70`
(`SHARED_NETWORK=…` overrides) and `COOKIE_SECURE` to `1`, and publishes no host
port — the tunnel is the only ingress. See
[`docker-compose.vps.yml`](../docker-compose.vps.yml).

Open **http://localhost:4173**. First visit shows the **setup** form (first account → `admin`).

- Data lives in the `plank-data` volume (`/data`: `plank.sqlite` + `backups/`), so
  `down` / `up` cycles and image rebuilds keep everything. To start over for real:
  `docker compose down -v` (deletes the volume).
- Change the host port: `PORT=4183 docker compose up -d` (the container always listens
  on 4173 internally).
- HTTPS: put a reverse proxy in front and set `COOKIE_SECURE=1` in the environment.
  (`docker-compose.yml` passes `COOKIE_SECURE` through if set in your shell.)

What runs: `openboard-web/Dockerfile` (`node:22-alpine`, zero npm deps, `HOST=0.0.0.0`,
`PLANK_DATA=/data`). No bind-mount of `./data` — the named volume is the source
of truth when running under Compose. The Compose service is `plank` in `../docker-compose.yml`.

To try it with test data, use **Import** in the sidebar and pick
`../openboard/samples/sample-data.json` (a v7 export). Data moves in and out through the
JSON export/import, which is compatible with the Mac app.

## Accounts and auth

- **Cookie sessions only.** Login sets an `HttpOnly`, `SameSite=Lax` cookie `plank_session`
  (`Secure` when `COOKIE_SECURE=1`). Sessions live in the database (30-day sliding) and are
  revocable. There are **no API tokens and no CLI** in v1. (Legacy `mb_session` is accepted.)
- First `POST /api/auth/register` (only while there are zero users) creates the `admin`.
  Later registrations return `403`; the admin adds people with the users API.
- `admin` can list, create and edit users: change display name, reset password, disable.
  Disabled users cannot log in, but their rows stay so old comments keep attribution
  (shown with a `(disabled)` marker).
- Every user sees the **same workspace** — all projects and tasks. One role: `member`.
- `GET /api/health` → `{ok, users}` is public and lets the SPA choose setup vs login.

## What it does

- **Projects as spaces** with a key (`WEB`), task ids like `WEB-12`, an emoji icon, and a
  color token that tints the window. Project settings are `name, key, icon, color`.
- **Kanban board**: Backlog plus your own lanes (To Do, In Progress, Review …), drag and
  drop between lanes and within a lane. **Done == Archive**: there is no Done lane —
  drag a card to the 📮 tray on the right edge (revealed only while dragging) to submit it as a
  postcard to Archive, or use Archive in the task panel. New projects start with
  Backlog / To Do / In Progress; custom lanes can be renamed/deleted (defaults protected;
  delete moves tasks to Backlog). Legacy Done lanes stay in DB for compat but are hidden.
- **Work items** with four types, five priorities, colored labels, modules, **assignee**,
  **start / due dates**, and Markdown notes (headings, lists, `- [ ]` checklists, quotes, code,
  bold, italic, links).
- **Task panel** with **Details / Comments / History** tabs. Comments are flat, Markdown,
  editable by the author within 15 minutes, deletable by the author or an admin. Changes are
  recorded in history, one folded entry per title/notes edit within a minute. Archive/Restore
  are recorded in history.
- **Watchers**: create, assign and comment auto-watch; toggle with the eye button. Powers
  `is:watching` and the card eye count (no email/push in v1).
- **My Board** (sidebar, `⌘0`) across every project: unified kanban (Backlog/To Do/In Progress) showing
  only tasks assigned to you, with Project + Overdue filters and drag-drop (project-aware reorder). **Timeline** cross-project Gantt: 2/4/6/8-week window, `Group: Project/Person`,
  `Person: Everyone/Me/Unassigned/<user>` to look at another user's timeline, `Project` filter,
  `Overdue`, scheduled bars (drag to move, drag edges to resize dates) + unscheduled tray. **Overview** counts archived as done + per-assignee breakdown. **List**, **Modules**, **Labels**,
  **Archive** (global table mirroring List: Project + Assignee + Overdue filters, Restore/Delete actions).
- **⌘K search** across all projects. Every word must match somewhere; ranked like the original.
  Qualifiers: `assignee:me`, `assignee:<username>`, `is:watching`, `is:overdue`.
- **Live for many tabs** via a `rev` poll every 3s (refetches state on change without yanking
  the panel while you type).
- **Export / import** JSON: full or per-project export in v9 format, merge or replace import.

## Appearance and settings

Global appearance lives in the **browser's `localStorage`**, not on the server:
`plank-dark` (`system` | `1` | `0`), `plank-accent`, saved board filters `plank-filters`,
timeline prefs `plank-timeline` (`days, anchor, groupBy, assignee, projectFilter, overdueOnly`),
My Board prefs `plank-home-board` (`projectFilter, overdueOnly`), Archive filters
`plank-archive-filters` (`project, assignee, overdue`), and nav `plank-nav` (`view, projectId`).
Each browser/device keeps its own theme. No server settings table. (Legacy `ob-*` keys are
migrated automatically.)

## Export / import (v9)

Exports are `format: "plank", version: 9` and include projects, lanes, labels, modules,
tasks (with `assignee_id` / `assignee_username`, `start_date`, counts), comments, watchers,
history, and a lightweight `users` list. Per-project export includes only referenced users.
**Passwords, salts and session tokens are never exported.** Import accepts openboard v7/v8/v9; old files
get `assignee = null`, `start_date = null`, no comments/watchers. Unknown usernames are skipped
and reported in `warnings[]`. `replace` wipes projects/tasks/comments/watchers but **never**
`app_user` or `session`; `merge` upserts by id.

On server start, a daily backup is written to `data/backups/plank-YYYY-MM-DD.json` (full
v9 export, newest 7 kept). `data/` is git-ignored.

## Caveats

- **`rev` resets to 0 on restart.** It is an in-memory counter for the poll; single Node
  process only (no multi-process / Postgres yet). Fine for a small team.
- Single SQLite file with WAL. Move to Postgres if you expect >25 concurrent writers.
- No realtime sockets, no per-project permissions, no SSO. Out of scope for v1.

## Tests

`test.sh` spins up throwaway servers on `/tmp` stores and exercises the whole v2.1 flow with
`bash`, `curl`, `node` and `python3` (no `jq`, no npm deps):

```bash
cd openboard-web
bash test.sh
```

It covers the baseline (`/api/state`, `/api/rev`, sample import) plus register-first-admin,
login/me, admin adds a user, task assignee + start date, date/assignee validation, comments
(edit-after-15m rejected), watch toggle, search qualifiers, v9 export with users, and
replace-import keeping users. `PORT` defaults to `4179` and walks upward if busy. Ends with
`ALL PASS`. `cr-e2e.sh` covers the change-request slice (no Done lane, Done == Archive
auto-archive/restore-fallback/search-exclusion, lane rename/delete, timeline drag PATCH,
dead-code guards). Ends with `ALL CR E2E PASS`.

## Layout

```
server.js        HTTP server: static frontend + JSON API under /api, auth, cookies
store.js         SQLite data layer — rules from the Rust core plus users/sessions,
                 comments, watchers, assignee/start date, search, v9 export/import
public/          index.html, styles.css, app.js — the whole frontend, no build
data/            plank.sqlite + backups/ (created on first run; git-ignored;
                 only used for bare-metal runs — Compose uses the plank-data volume)
test.sh          end-to-end API harness
Dockerfile       node:22-alpine image (zero deps), PLANK_DATA=/data
../docker-compose.yml   one-service stack: build, port, env, plank-data volume
```

## API

Machine-readable contract: [`openapi.yaml`](./openapi.yaml) (OpenAPI 3.1, 28 paths / 35 operations — import it into Swagger UI / Redoc / Postman, or generate the MCP bridge from `operationId`).

Everything JSON; errors are `{ "error": "what to fix" }` with status 400/401/403/404.
All `/api/*` routes require the session cookie **except** `POST /api/auth/login`,
`POST /api/auth/register` (only while there are zero users) and `GET /api/health`.
Every mutation bumps `rev`.

```
# public
POST   /api/auth/register   {username, display_name, password}   # first user -> admin
POST   /api/auth/login      {username, password} -> {user} + Set-Cookie
GET    /api/health          {ok, users}  # user count for setup-vs-login

# session
POST   /api/auth/logout     {ok} + clear cookie
GET    /api/me              {user}
GET    /api/state           {rev, projects, lanes, labels, modules, tasks, users, watchers}
GET    /api/rev             {rev} — bumps on every write

# admin only
GET    /api/users           {users:[{id,username,display_name,is_admin,disabled,created_at}]}
POST   /api/users           {username, display_name, password} -> {user}
PATCH  /api/users/:id       {display_name?, disabled?, password?} -> {user}

# projects / lanes / labels / modules
POST   /api/projects        {name, key?, icon?, color?}   # new projects get Backlog/To Do/In Progress (no Done)
PATCH  /api/projects/:id    {name?, key?, icon?, color?, notes?, archived?}
POST   /api/lanes           {project_id, name, status}
PATCH  /api/lanes/:id       {name}  # custom lanes only; defaults + Done protected
DELETE /api/lanes/:id       # custom lanes only; tasks move to Backlog
POST   /api/labels          {project_id, name, color?}
PATCH  /api/labels/:id      · DELETE /api/labels/:id
POST   /api/modules         {project_id, name, description?}
PATCH  /api/modules/:id     · DELETE /api/modules/:id

# tasks
POST   /api/tasks           {project_id, title, notes?, lane_id?|status?, priority?, type?,
                             due_date?, start_date?, label_ids?, module_id?, assignee_id?, top?}
PATCH  /api/tasks/:id       any field above (+ no_due?, no_start?, no_assignee?, no_module?);
                            returns {...task, rev}
POST   /api/tasks/:id/archive · POST /api/tasks/:id/restore
DELETE /api/tasks/:id?yes=1 delete for good — prefer archive
GET    /api/tasks/:id/history
POST   /api/reorder         {lane_id, task_ids} — board order after a drag

# comments (flat, chronological)
GET    /api/tasks/:id/comments   [{id, task_id, author:{id,username,display_name}, body_md,
                                   created_at, edited_at}]
POST   /api/tasks/:id/comments   {body_md}  (author = session user, auto-watch)
PATCH  /api/comments/:id         {body_md}  (author only, within 15m)
DELETE /api/comments/:id         (author or admin)

# watchers (idempotent)
POST   /api/tasks/:id/watch      -> {watching:true}
DELETE /api/tasks/:id/watch      -> {watching:false}

# search / export / import
GET    /api/search?q=&limit=     {results}  (qualifiers: assignee:me|username,
                                             is:watching, is:overdue)
GET    /api/export[?project=]    Plank v9 JSON download
POST   /api/import               {json, mode: replace|merge} -> {projects, tasks, warnings, state}
```

## License

MIT.
