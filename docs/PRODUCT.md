# Plank — Product Document

Audience: a new team member or evaluator who needs to understand what Plank is, how it behaves, and what has been verified.

---

## 1. What Plank is

**One-liner:** Plank is a small, self-hosted team board — one workspace shared by the whole team, backed by one SQLite file and cookie sign-in.

Plank (built from the OpenBoard web frontend, formerly documented as MyBoard v2.1) is intentionally lean:

- **Self-hosted, single team.** One server and one SQLite database. Every logged-in user sees the same projects and tasks. There is no per-project sharing or invitation model.
- **Cookie authentication only.** Login creates an `HttpOnly`, `SameSite=Lax` cookie named `plank_session` (legacy `mb_session` also accepted). The first account created becomes `admin`; everyone else is a `member`.
- **Zero npm dependencies, no build step.** The server uses Node's built-in SQLite and serves a plain HTML/CSS/JS frontend. Node.js 22.5 or newer is required.
- **Keyboard-first and live across tabs.** `⌘K`/`Ctrl+K` search, `⌘N`/`Ctrl+N` new item, a 3-second revision poll, and full JSON export/import.

> Naming note: the setup screen says **“Set up Plank”** and the app chrome says **Plank** (sidebar logo, auth hero, titles). Legacy docs/screenshots may still say **MyBoard** or **OpenBoard** — same application, renamed (legacy cookie/env/DB/export/localStorage names are still accepted as fallbacks).

### How to run it

From the repository root:

```bash
docker compose up -d --build
```

VPS with Cloudflare Tunnel: keep the base file as-is locally; on the VPS run
`docker compose -f docker-compose.yml -f docker-compose.vps.yml up -d --build`
so Plank joins the shared external network (default `network-satriaroy70`,
`SHARED_NETWORK` overrides) and your cloudflared container can route a hostname
to `http://plank:4173`. The overlay also defaults `COOKIE_SECURE` to `1`.
Details in `docker-compose.vps.yml`.

Open **http://localhost:4173**. The first visit shows the **Set up Plank** form. The first account you create becomes the `admin`. If `ADMIN_USERNAME` + `ADMIN_PASSWORD` are set (`.env` / environment) and the DB is empty, that admin is seeded on boot instead — see `openboard-web/README.md`.

Useful Docker commands:

```bash
docker compose ps            # check status
docker compose logs -f       # follow logs
docker compose down          # stop; data is kept
docker compose down -v       # stop and delete the data volume (irreversible)
PORT=4183 docker compose up -d   # change host port; container still listens on 4173
```

Data lives in the `plank-data` Docker volume (`/data/plank.sqlite` plus `/data/backups/`). A bare-metal run is also supported:

```bash
cd openboard-web
npm start        # http://127.0.0.1:4173
```

Environment variables: `PORT` (default `4173`), `HOST` (default `127.0.0.1`; use `0.0.0.0` for LAN access), `PLANK_STORE` (full SQLite path, legacy `OPENBOARD_STORE` accepted), `PLANK_DATA` (data directory, legacy `OPENBOARD_DATA` accepted), `COOKIE_SECURE=1` (adds `Secure` to the session cookie behind HTTPS), and optional `ADMIN_USERNAME` / `ADMIN_DISPLAY_NAME` / `ADMIN_PASSWORD` (seed the first admin on an empty DB; ignored afterwards).

---

## 2. Roles and sharing model

Plank has **one workspace and one sharing scope**: every non-disabled user can see and edit every project and task. There are no private projects, project memberships, or per-project invites in v1.

| Concept | Behavior |
|---|---|
| **First account** | Created through first-run setup (`POST /api/auth/register`, allowed only while there are zero users). It becomes `admin`. |
| **Member** | Everyone the admin adds. Members can create, edit, assign, comment on, archive, and restore anything in the shared workspace. |
| **Admin** | Everything a member can do, plus the **Users** view: list users, create users, change display names, reset passwords, disable users. |
| **Disabled user** | Cannot log in. The user row is retained so existing tasks and comments keep attribution; the UI appends `(disabled)` where the user is shown. Users are disabled, not deleted. |
| **Sessions** | Server-side rows, 30-day sliding expiry, revocable by logout. Cookie is `HttpOnly`, `SameSite=Lax`, and optionally `Secure`. |
| **Sharing** | Whole workspace only. No per-project permissions, multiple teams, SSO, or API tokens in v1. |

The admin-only **Users** entry appears in the sidebar only when the signed-in user has `is_admin`.

---

## 3. Feature tour

### Setup — first run

![First-run setup card, “Set up Plank”](screens/01-setup.png)

**What you see.** A centered **“Set up Plank”** card on an empty board background: Username, Display name, Password, and a **Create admin account** button. Placeholder examples are `e.g. ana`, `e.g. Ana Silva`, and “At least 8 characters”. (Older screenshots may show “Set up MyBoard” — same screen, renamed.)

**What to notice.** This screen appears only when the server has zero users. It is an SPA view, not a separate server-rendered `/setup` route.

**How to use it.** Fill all three fields and click **Create admin account**. The account is created as `admin` and signed in immediately. Usernames are stored lowercase and must match `^[a-z0-9._-]{2,20}$`; passwords require at least 8 characters.

---

### Login — signed out

![Sign in card with username and password](screens/02-login.png)

**What you see.** A centered **Sign in** card with “Welcome back. Sign in to your team board.”, Username, Password, and a **Sign in** button. No sidebar or app shell is exposed while signed out.

**What to notice.** Setup and login are separate SPA states chosen from the public `GET /api/health` user count (`users: 0` → setup, otherwise login).

**How to use it.** Enter your username and password, then click **Sign in**. On success the session cookie is set and the app boots into **Home**. Admins add additional accounts from **Users**; there is no open registration after the first user.

---

### Board — kanban

![Board with four lanes, cards, assignee circles, dates, and watcher counts](screens/03-board.png)

**What you see.** The project workspace with a left sidebar of projects, a top navigation row — **Overview · Board · List · Modules · Labels** — and the filter row **Assignee / 👁 Watching / ⏱ Overdue**. The board shows four lanes: **Backlog (6), To Do (5), In Progress (2), Review (2)** — 15 active cards in the OB project (7 done tasks are archived, not shown; the legacy Done lane is hidden but kept in DB for compat).

Cards show a type icon, task ID and priority bars, title, colored label and module chips. On task **OB-12 “Smooth drop animation on the board”** you can see:

- **Assignee circle** `BO` (initials from the display name; hover carries `display_name (@username)`).
- **Start–due line** `2026-11-28 – 2026-12-02`, styled as overdue because the due date has passed and the task is not archived.
- **Watcher eye count** `👁 2`.

**What to notice.** Cards without an assignee show a grey `–`. A card with only one of start/due still shows the available date. Archived tasks do not appear on the board. **Done == Archive:** there is no Done lane — dragging a card to the 📮 tray on the right edge archives it with a postcard flight to the Archive tab (see `screens/17-drag-done.png`). Creating or moving a task into a legacy Done lane (API compat only) auto-archives it. Custom lanes beyond the three defaults (Backlog, oldest To Do, oldest In Progress) show gear/trash controls to rename/delete; deleting moves its tasks to Backlog. Default lanes are protected.

**How to use it.** Drag cards between lanes or within a lane to reorder; the drop is persisted through the reorder API. Click a card to open the three-tab inspector (overlay panel — it never squeezes the board; clicking outside closes it). Use **＋ Add item** in a lane, or `⌘N` / `Ctrl+N` (`Ctrl+/` / `Alt+N` also work where `Ctrl+N` is browser-reserved), to open the full **New work item** dialog (title, lane, type, priority, assignee, start/due, module, labels, notes). Use the top tabs to switch to List, Modules, Labels, or Overview.

---

### Dark mode

![Board in dark appearance](screens/04-board-dark.png)

**What you see.** The same board with a dark body, sidebar, lane backgrounds, and card surfaces. Chips, overdue dates, the assignee circle, and watcher count keep their contrast.

**What to notice.** The theme control is the small button at the bottom-left of the sidebar. It cycles **system → dark → light**; the `body.dark` class is applied and the setting is stored per browser (`plank-dark`, legacy `ob-dark` migrated automatically).

**How to use it.** Click the theme control until you reach the appearance you want. Settings live in `localStorage` (`plank-dark`), not on the server, so each browser/device keeps its own theme. The full **Appearance** dialog (gear next to the theme button) adds `system/light/dark` + a 15-swatch accent picker (`plank-accent`); project colors use the same tokens plus a `--ctx` context accent that follows the open project.

---

### List view

![Task table with ID, title, owner, lane, type, priority, start, due, labels](screens/05-list.png)

**What you see.** A table of the project's 15 active tasks with columns **ID, Title, Owner, Lane, Type, Priority, Start, Due, Labels**. Owner is shown as the same initials circle used on cards; dates are split into Start and Due columns; labels render as colored chips. Shared `taskTableNode` keeps List and Archive widths consistent (Archive drops Priority/Labels to fit, adds Archived + Actions).

**What to notice.** The List view uses the same filter row as the board. OB-12 is present with Bob's `BO` owner badge and `2026-11-28` / `2026-12-02` dates. Rows are a compact alternative to the kanban for scanning. Archived (16 done tasks) are excluded.

**How to use it.** Click the **List** tab. Use **Assignee**, **Watching**, and **Overdue** filters to narrow the table. Click a row/task to open the inspector.

---

### Task inspector — Details

![Inspector Details tab for task OB-12](screens/06-inspector-details.png)

**What you see.** A right-hand panel with three tabs: **Details**, **Comments (2)**, and **History**. Details contains:

- Editable title.
- **Lane** (In Progress), **Priority** (High), **Type** (Improvement), **Module** (Board).
- **Assignee** (`Bob (@bob)`), **Start date** (`11/28/2026`), **Due date** (`12/02/2026`), each with a clear `×` control.
- **Watching** toggle active with “2 watchers”.
- Label toggles: **Feature, Bug, Design, Rust, Docs**.
- Notes editor with **Edit / Preview** and Markdown rendering.
- **Archive** and **Delete** actions at the bottom.

**What to notice.** Assignee is a single user, not multiple. Clearing assignee, start date, or due date is explicit (`no_assignee`, `no_start`, `no_due`). Every edit is a `PATCH` that records history. `start_date` must be on or before `due_date`.

**How to use it.** Click any card or list row. Change a field and it saves through the API. Toggle the eye to watch/unwatch. Use **Archive** to remove it from active views without deleting; use **Delete** only when permanent removal is intended. `Esc` closes the panel without yanking unsaved typing.

---

### Task inspector — Comments

![Comments tab with two Markdown comments and composer](screens/07-inspector-comments.png)

**What you see.** The **Comments (2)** tab with a flat chronological thread:

- **Admin (@admin)** — “Kicking this off — I set the dates and assigned it to Bob. The card landing needs to feel instant.” Has **Edit** and **Delete** controls (own comment).
- **Bob (@bob)** — a Markdown comment with inline code `requestAnimationFrame`. Shows **Delete** but no **Edit** because it is not the viewer's own comment; the admin can still delete it.
- A composer reading “Write a comment… (⌘↵ to post)” with a **Post** button.

**What to notice.** Comments are flat, with no threading, and are rendered with the same Markdown helper as task notes. Authors can edit their own comment within **15 minutes**; the server enforces the window even if the client hides the button. Authors and admins can delete a comment. Commenting auto-watches the task.

**How to use it.** Open a task → **Comments** → type Markdown → **Post** or `⌘Enter` / `Ctrl+Enter`. Edit your own recent comment with **Edit**. Comments are fetched lazily when the tab is opened, not embedded in the main state payload.

---

### Task inspector — History

![History tab showing assignee, start date, and due date changes](screens/08-inspector-history.png)

**What you see.** The **History** tab with timestamped change entries:

- `assignee  – → Bob`
- `start date  – → 2026-11-28`
- `due date  2026-11-18 → 2026-12-02`

**What to notice.** Task field changes are recorded with old and new values. Title and notes edits are folded into one entry per minute to avoid noise. Watch toggles do **not** appear in history.

**How to use it.** Open a task → **History** to audit changes. This is the audit trail for assignments, dates, status, labels, modules, priority, type, and other tracked fields.

---

### My Board — assigned to me (replaces Home Sections)

![My Board for Bob with Backlog / To Do / In Progress columns](screens/09-home.png)

**What you see.** A cross-project **My Board** view for Bob (sidebar → **My Board**, `⌘0`): a unified kanban with three status columns — **Backlog (2), To Do (1), In Progress (1)** — showing only tasks assigned to Bob:

- OB-5, HOME-1 in Backlog; OB-11 in To Do; OB-12 in In Progress.
- Toolbar: **Project** (`All projects / <project>`), **Overdue** toggle, and `4 items` count. No Sections tabs, no Hide-done (Done == Archive, archived hidden).

Each card carries a project line (dot + `🔨 OpenBoard App`) so the project is visible without switching context. Drag between columns moves the task in its own project lane (reorder is project-aware so teammates' ordering is never wiped).

**What to notice.** My Board aggregates every project but filters to `assignee_id == me` and `!archived_at && status != done`. Watching is a card eye / inspector toggle, not a separate section. Prefs persist per browser in `localStorage plank-home-board` (`projectFilter, overdueOnly`; legacy `mode/hideDone` ignored).

**How to use it.** Click **My Board** in the sidebar or press `⌘0` / `Ctrl+0`. Use **Project** to focus one project, **Overdue** to narrow to past-due. Click a card to open its inspector. Assign work to yourself (Details → Assignee) to make it appear here.

---

### Timeline — cross-project Gantt

![Cross-project Timeline with 4-week window, grouped by project, with scheduled bars and unscheduled tray](screens/19-timeline.png)

**What you see.** A cross-project **Timeline** view (sidebar → **Timeline**), Gantt-style:

- Toolbar: `‹ Today ›`, **Range** (`2 / 4 / 6 / 8 weeks`), **Group** (`Project / Person`), **Person** (`Everyone / Me / Unassigned / <user>`), **Project** (`All projects / <project>`), plus **Overdue** toggle. No Hide-done toggle — Done == Archive, archived and legacy done are always hidden.
- Range label: `2026-11-30 → 2026-12-27 · 15 scheduled · 9 unscheduled` — tasks with a start and/or due date that overlap the window, vs active tasks with neither date (16 dated tasks outside the window are dropped from both counts).
- Header: day columns, weekends shaded, today highlighted with a vertical accent line.
- Groups: `OpenBoard App (7)`, `Personal Website (3)`, `Home Renovation (2)`, `Learning Japanese (2)`, `Old Blog (1)` — 5 groups total, each with project icon, color dot, and task count.
- Bars: span `start_date || due_date → due_date || start_date` (single-day = pill). Color = project color. `overdue` gets a red ring, bars cut at the window edge get square caps. Labels show assignee circle (`AD`, `BO`, `–`), ID (`OB-2`, `WEB-1`, `HOME-1`), and truncated title. **Drag a bar to move it, drag its left/right edges to resize dates** — snap-to-day, `PATCH /tasks/:id` on drop, toast confirms.
- Bottom tray: **Unscheduled · 9 (no start / due date)** — click to open and set dates in Details.

**What to notice.** Timeline is global: it reads all non-archived, non-done tasks, not just the current project. The **Person** filter is the “look at another user’s timeline” control — `Everyone` by default, pick `Bob` to see only Bob’s bars across all projects. `Group: Person` stacks people vertically to compare load. Filters combine (`Project + Person + Overdue`). Prefs persist per browser in `localStorage plank-timeline` (`days, anchor, groupBy, assignee, projectFilter, overdueOnly`; legacy `hideDone` ignored, legacy `ob-timeline` migrated); nav (`view=timeline`) persists in `plank-nav`. No backend change for rendering — it uses `GET /api/state` fields only; drag writes through `PATCH`.

**How to use it.** Click **Timeline** in the sidebar. Use `Range` and `‹ ›` to move the window, `Today` to recenter (today at ~25% from left). Pick **Person** to focus on one teammate, **Group** to regroup, drag bars/edges to reschedule (or click any row/bar to open the inspector — scroll position is preserved across the 3s `rev` refresh). Set dates in Details to move tasks from Unscheduled onto the bars.

---

### Search palette and qualifiers

![Search palette with assignee:bob query and one grouped result](screens/10-search.png)

**What you see.** The centered search palette over a dimmed board. The query is `assignee:bob`, and the results are grouped by project — **OPENBOARD APP · OB** (OB-12, OB-11, OB-5) plus **HOME RENOVATION · HOME** (HOME-1) — 4 results total, each with Bob's `BO` badge and lane.

**What to notice.** Search spans all projects. Qualifiers are parsed before word matching and removed from the remaining words:

| Qualifier | Meaning |
|---|---|
| `assignee:me` | Tasks assigned to the signed-in user |
| `assignee:<username>` | Tasks assigned to that user; unknown usernames yield empty results, not an error |
| `is:watching` | Tasks the signed-in user watches |
| `is:overdue` | Tasks with `due_date < today` (archived and legacy done are always excluded) |

Remaining words use AND semantics: every word must match somewhere, and at least one word must match the task itself. Results are ranked (exact ID, ID prefix, title prefixes/contains, label, module, assignee, notes, comment, project), with open tasks ranked above done tasks. Search excludes archived and legacy done.

**How to use it.** Press `⌘K` / `Ctrl+K`, type a query or qualifier, and use **↑ / ↓** plus **Enter** to open a result. `Esc` closes the palette. Example: `is:overdue assignee:bob`, or `is:watching design`.

---

### Filters

![Board filtered to two cards with Assignee Bob, Watching, and Overdue active](screens/11-filters.png)

**What you see.** The OB board narrowed to two cards — OB-12 (In Progress) and OB-11 (To Do) — with **Assignee = Bob**, **👁 Watching** active, and **⏱ Overdue** active. Every other lane is empty but still visible. (Bob has 3 OB tasks in this demo: OB-12 due `2026-12-02` and OB-11 due `2026-12-06` are both overdue and watched, so they survive; OB-5 due `2026-12-08` is not yet overdue. HOME-1 is Bob's fourth task but lives in another project, so it never appears on the OB board.)

**What to notice.** Filters combine. Filter state is persisted per browser in `localStorage` under `plank-filters` (legacy `ob-filters` migrated).

**How to use it.** Use the filter row above the board/list. Choose an assignee from **All / Me / Unassigned / <user>**, then toggle **Watching** and **Overdue**. The same state applies to Board and List. Reset the assignee to **All** and turn the toggles off to clear the view.

---

### Project overview

![Overview with progress, in-progress, overdue, due-this-week, by-assignee, and label progress](screens/12-overview.png)

**What you see.** Project metrics (OB project, 22 total = 15 active + 7 archived done):

- **Progress** `7` with “7 of 22 done” and a progress bar (archived counts as done).
- **In progress** `4` (2 in In Progress + 2 in Review, all `status == doing`).
- **Overdue** `9`.
- **Due this week** `2` (OB-5 due `2026-12-08`, OB-6 due `2026-12-10`).
- **By assignee:** Admin `0`, Bob `3`, Unassigned `12` (sums to 15 active).
- **Labels:** Feature `3/11 done`, Bug `0/1`, Design `1/7`, Rust `2/5`, Docs `1/2`.

**What to notice.** The per-assignee breakdown is team-aware and sums to the active board totals. Archived tasks are excluded from In-progress/Overdue/Due-week but counted as done in Progress and label ratios. Label rows show completed/total rather than only totals.

**How to use it.** Open a project → **Overview**. Use it as the project health snapshot; click through to Board/List for the underlying tasks.

---

### Modules

![Three module cards with descriptions and progress](screens/13-modules.png)

**What you see.** Three module cards for the project:

- **Board** — “Kanban, lanes, drag and drop.” — `1/6 done · click to filter`.
- **Data** — “Rust core, storage, export and import.” — `2/6 done · click to filter`.
- **Polish** — “Settings, accessibility, and the small things.” — `1/2 done · click to filter`.

Each card has a progress bar, and a **New module** button sits above the grid.

**What to notice.** Modules group tasks into workstreams and are unique per project (case-insensitive). The “click to filter” hint means a module card narrows the task view to that module.

**How to use it.** Open a project → **Modules**. Click a module card to filter; use **New module** to create one with a name and optional description. Modules can also be assigned from the task inspector.

---

### Labels

![Five labels with color dots, item counts, and row controls](screens/13b-labels.png)

**What you see.** Five project labels with color dots and item counts:

- **Feature** — 11 items — blue
- **Bug** — 1 item — red
- **Design** — 7 items — pink
- **Rust** — 5 items — orange
- **Docs** — 2 items — teal

Each row has edit (pencil) and delete (trash) controls, and a **New label** button sits above the list.

**What to notice.** Labels are per project and must be unique within that project, case-insensitively. Label names can be renamed, colors changed, and labels removed. Card and inspector chips use the same colors.

**How to use it.** Open a project → **Labels**. Create, rename, recolor, or delete labels here. Apply labels to tasks from the inspector's label toggles or when creating a task.

---

### Archive

![Archive table with 16 archived tasks, filters, and Restore/Delete actions](screens/14-archive.png)

**What you see.** The **Archive** view listing all 16 archived tasks (the 16 done tasks from the sample, auto-archived on import under Done == Archive) as a global table mirroring List: **Project / Assignee / Overdue** filters on top, rows with ID, Title, Owner, Lane, Archived date, and **Restore / Delete** actions. E.g. `BLOG-1 · Move posts to the new site` plus 7 OB, 3 WEB, 3 HOME, 2 JP done items.

**What to notice.** Archiving removes a task from the board, list, search, My Board, Timeline, and project health without deleting its data. The Archive table is global (all projects) with the same shared `taskTableNode` as List — Archive drops Priority/Labels columns to fit horizontally and adds Archived + Actions. Archived tasks are excluded from active counts but counted as done in Overview progress. Filter state persists in `localStorage plank-archive-filters` (`project, assignee, overdue`).

**How to use it.** Click **Archive** in the sidebar. Filter by Project/Assignee/Overdue. Click a row to open it, **Restore** to return it to its project and lane (falls back to To Do / first visible lane if the original lane is gone or is a legacy Done lane), **Delete** for permanent removal. To archive from the board, drag a card to the 📮 tray or use Archive in the task panel.

---

### Users admin

![Admin Users view with add-user form and user rows](screens/15-users-admin.png)

**What you see.** The admin-only **Users** view:

- **Add a user** form with Username, Display name, Password, and **Create user**.
- A row for `admin` with an **ADMIN** badge, editable display name, **Save name**, **Disable**, and **Reset password**.
- A row for `bob` with the same controls.

**What to notice.** Usernames are immutable after creation and displayed lowercase. Passwords are never rendered or exported. Disabling a user keeps the row so old tasks/comments retain attribution and shows `(disabled)` in the UI; it is the intended alternative to deletion. Only admins see this view.

**How to use it.** As admin, open **Users**. Add teammates with a username, display name, and password. Edit display names, reset a password, or disable an account. Members cannot open this view.

---

### Export / import v9

![Downloaded plank-export.json payload in a JSON viewer](screens/16-export.png)

**What you see.** The actual downloaded `plank-export.json` opened in a JSON viewer, not an in-app dialog. The header reports **Plank export v9 · plank-export.json · 5 projects · 56 tasks · 2 comments**. The payload begins:

```json
{
  "format": "plank",
  "version": 9,
  "exported_at": 1796541350320,
  "projects": [ ... ]
}
```

Each project carries its ID, name, key, icon, color, notes, archive/sort fields, and legacy `theme_*` fields for Mac-app compatibility (Plank ignores those theme fields on render).

**What to notice.** **Export is a direct download — there is no export dialog.** The screenshot is the downloaded file, which is why it has no application chrome. The full export includes projects, lanes, labels, modules, tasks (including `assignee_id`, `assignee_username`, `start_date`, comment/watcher counts), comments, watchers, history, and a lightweight `users` list. Per-project export includes only referenced users. Passwords, salts, and session tokens are never exported. Separately, the server writes a full v9 backup to `data/backups/plank-YYYY-MM-DD.json` on the first start of each day and keeps the newest seven (legacy `openboard-*.json` files are pruned by the same rotation).

**How to use it.** Click **Export** in the sidebar to download the full workspace as JSON. Use **Import** to load a v7/v8/v9 file (`format: "plank"` or legacy `"openboard"`) and choose **replace** or **merge**. Older files default to `assignee = null`, `start_date = null`, and no comments/watchers; unknown usernames are skipped and reported in `warnings[]`. **Replace** wipes projects, lanes, labels, modules, tasks, task labels, task history, comments, and watchers, but never `app_user` or `session`. **Merge** upserts by ID.

---

### Drag state + shortcuts dialog

![Board mid-drag with archive tray revealed](screens/17-drag-done.png)

![Keyboard shortcuts dialog](screens/18-shortcuts.png)

**What you see.** `17-drag-done.png` captures a card mid-drag with the 📮 **Drop to archive** tray revealed on the right edge (HTML5 drag; dropping archives with a postcard flight to the Archive tab via `POST /tasks/:id/archive`); lane drops persist order via `POST /reorder`. `18-shortcuts.png` captures the `?` shortcuts dialog (same table as §4).

**How to use it.** Drag as described in Board; drop on the tray to archive, drop on a lane to move/reorder. Press `?` in the header (or see §4) for the shortcut list. Both retaken 2026-12-07 (tray mid-air + shortcuts dialog).

---

## 4. Keyboard shortcuts and live updates

All shortcuts use `⌘` on macOS and `Ctrl` on Windows/Linux. Values below were checked against `openboard-web/public/app.js`.

| Shortcut | Action | Context |
|---|---|---|
| `⌘K` / `Ctrl+K` | Open the search palette | Anywhere in the app |
| `⌘N` / `Ctrl+N` / `Ctrl+/` / `Alt+N` | New work item (`Ctrl+N` is browser-reserved, so `Ctrl+/` and `Alt+N` are fallbacks) | Anywhere in the app |
| `⌘0` / `Ctrl+0` | Go to Home (= My Board view) | Anywhere in the app |
| `⌘S` / `Ctrl+S` | Toggle the sidebar | Anywhere in the app |
| `Esc` | Close the dialog or task panel | Global (closes search, then modal, then panel) |
| `↑` / `↓` then `Enter` | Move through and open search results | Search palette open |
| `⌘Enter` / `Ctrl+Enter` | Post a comment | Comments composer |
| `Enter` | Save the task title (also submits small forms) | Title field, create-project and create-item forms |

**On-screen help.** The `?` button in the header opens the same shortcut reference as a dialog (`screens/18-shortcuts.png`), so the list is discoverable without this document. If no project is selected, New-item shows a toast prompting to select one first.

**Live updates.** Every mutation bumps an in-memory `rev` counter. The browser polls `GET /api/rev` every **3 seconds**; if the revision changed, it refetches `GET /api/state`. This keeps multiple tabs and users in sync without realtime sockets.

- If focus is inside an input, textarea, or select in the task panel, the refresh is deferred so the panel is not yanked while someone is typing.
- Polling is skipped on the login and setup views.
- If the server restarts, `rev` resets to `0`. This is a documented single-process limitation; the next successful write establishes a new revision.

---

## 5. Data and safety

### Storage

- **Engine:** SQLite in WAL mode with foreign keys on and a 5-second busy timeout.
- **Location:** `data/plank.sqlite` for bare-metal runs, or `/data/plank.sqlite` in the Compose volume (`plank-data`). Override with `PLANK_STORE`; set the directory with `PLANK_DATA`. Legacy `OPENBOARD_STORE`/`OPENBOARD_DATA` and `data/openboard.sqlite` (auto-migrated when `plank.sqlite` is absent) are still accepted.
- **Scope:** one file holds projects, lanes, labels, modules, tasks, task history, users, sessions, comments, and watchers.
- **Sizing:** intended for fewer than ~20 users and ~10k tasks. Move to Postgres beyond ~25 concurrent writers.
- **Fresh boot:** an empty DB gets a `My First Project` (Backlog/To Do/In Progress, 3 lanes) so the UI is never an empty screen.

### Backups

- On server start, if there is no backup for today, the server writes a full v9 export to `data/backups/plank-YYYY-MM-DD.json`.
- The newest **7** daily backups are kept (both `plank-*` and legacy `openboard-*` match the rotation).
- Backup files contain the same workspace data as the export, including the lightweight `users` list, but never password hashes, salts, or session tokens.

### Export / import safety

| Operation | Effect |
|---|---|
| **Full export** | Downloads v9 JSON with projects, lanes, labels, modules, tasks, comments, watchers, history, and users. |
| **Per-project export** | Same shape for one project; includes only the users referenced by that project. |
| **Merge import** | Upserts records by ID. Existing users are preserved. |
| **Replace import** | Wipes project/lane/label/module/task/task_label/task_change/comment/watcher data, but **never wipes `app_user` or `session`**. Existing accounts and logins survive. |
| **v7/v8 import** | Accepted and upgraded with null assignee/start date and empty comments/watchers. |
| **Unknown usernames** | Skipped rather than failing the import; reported in `warnings[]`. |

### Settings and privacy

- Appearance and filter settings are **browser-local only**: `plank-dark` (`system` / `1` / `0`), `plank-accent`, `plank-filters`, `plank-timeline` (`days, anchor, groupBy, assignee, projectFilter, overdueOnly`), `plank-home-board` (`projectFilter, overdueOnly`), `plank-archive-filters` (`project, assignee, overdue`), and `plank-nav` (`view, projectId`) in `localStorage` (legacy `ob-*` keys migrated automatically). They are not stored on the server, not included in exports, and do not follow a user to another browser.
- Passwords are hashed with scrypt; only hashes and salts are stored server-side.
- Sessions are server-side, revocable rows referenced by an `HttpOnly` cookie.
- Login attempts are rate-limited in memory to 10 per minute per IP (no proxy handling in v1).
- The public `GET /api/health` returns only `{ok, users: <count>}`, which is enough for the SPA to choose setup vs login without exposing account details.

---

## 6. QA status

### Current result (2026-12-07, screenshots retaken ~21:35 UTC)

`bash openboard-web/test.sh` → **`ALL PASS`** (throwaway `/tmp` stores, 2-user flow: register-admin → add-user → assign/start → validation → comments/edit-window → watch → `assignee:me`/`is:watching` search → export v9 → replace-import keeps users).

`bash openboard-web/cr-e2e.sh` → **`ALL CR E2E PASS`** (change-request harness: no-Done-lane on new projects, archive sets `completed_at` + history, restore fallback avoids Done, create/move-to-Done auto-archives, search excludes archived, timeline move/resize via PATCH with `start>due` 400, frontend/backend dead-code checks).

Screenshots in `docs/screens/` were retaken 2026-12-07 at 1440×900 against a deterministic demo DB: `openboard/samples/sample-data.json` (5 projects / 56 tasks) + admin/bob, OB-12 assigned to Bob with start `2026-11-28`/due `2026-12-02` and 2 comments (admin + Bob, 2 watchers on OB-12, 5 watcher rows total), 16 done tasks auto-archived on import (Done == Archive), plus 12 Timeline patches (start/due Dec 2026: OB-4/5/6/11/15, WEB-1/2, HOME-1/2, JP-1/2, BLOG-2). OB shows 15 active (Backlog 6, To Do 5, In Progress 2, Review 2); Timeline window `2026-11-30 → 2026-12-27` shows 15 scheduled / 9 unscheduled.

Historical UI pass below is retained as evidence. `docs/test-results.json` originally recorded **21 checks: 20 pass, 1 fail** (auth `/api/api/*` double-prefix). That bug is fixed and re-verified — effective **21/21** — and the JSON entry has been updated to `pass: true` with the fix note.

| # | Check | Result | Evidence |
|---:|---|---|---|
| 1 | First-run setup view | Pass | “Set up Plank” card rendered at 1440×900 on a fresh server (older notes say “Set up MyBoard” — same screen, renamed). |
| 2 | Login view (logged out) | Pass | “Sign in” card rendered in a fresh incognito context; no app-shell leak. |
| 3 | Auth form submit | **Found & fixed** | Originally posted to `/api/api/auth/*` → 401 “Login required.”; fixed in `app.js` and verified with a real headless-Chromium UI login, zero page errors. |
| 4 | Admin session / shell boot | Pass | API-issued session cookie (`plank_session`) booted the full admin UI: 5 projects, Home, Archive, Users, Import/Export, Search, New item. |
| 5 | Board / kanban | Pass | 4 lanes (Backlog 6, To Do 5, In Progress 2, Review 2) and 15 active cards in OB (7 done archived, Done lane hidden); OB-12 showed assignee circle, dates, chips, watcher count; custom Review lane shows edit/delete, defaults protected (retaken 2026-12-07). |
| 6 | Appearance: light mode | Pass | Default light rendering recaptured across board, list, inspectors, overview, modules, labels, archive, users (retaken 2026-12-07). |
| 7 | Appearance: dark mode | Pass | Theme set via `plank-dark`; `body.dark` applied and surfaces recolored (retaken 2026-12-07). |
| 8 | List view | Pass | 15 active project tasks in the shared table, including OB-12 with owner badge and both dates (retaken 2026-12-07). |
| 9 | Inspector · Details | Pass | Editable title and metadata, assignee Bob, start/due dates, watching, labels, notes, Archive/Delete. |
| 10 | Inspector · Comments | Pass | Two Markdown comments, author/time, Edit/Delete rules, composer with Post. |
| 11 | Inspector · History | Pass | Three change entries with timestamps for assignee, start date, and due date. |
| 12 | My Board (Bob) | Pass | My Board kanban (Backlog 2, To Do 1, In Progress 1) with 4 Bob tasks (OB-12, OB-5, OB-11, HOME-1), Project + Overdue toolbar, no Sections tabs (retaken 2026-12-07). |
| 13 | Search palette | Pass | `assignee:bob` returned 4 grouped results (OB-12, OB-11, OB-5 + HOME-1), each with Bob badge and lane (retaken 2026-12-07). |
| 14 | Filter bar | Pass | Assignee Bob + Watching + Overdue narrowed the OB board to OB-12 + OB-11 (both Bob, watched, overdue; OB-5 not yet overdue; HOME-1 is another project); toggles showed active state (retaken 2026-12-07). |
| 15 | Project overview | Pass | Progress 7/22, In progress 4, Overdue 9, Due this week 2 (OB-5, OB-6), by-assignee (Admin 0, Bob 3, Unassigned 12) and label breakdowns (retaken 2026-12-07). |
| 16 | Modules view | Pass | 3 module cards with descriptions, progress bars, and click-to-filter hint. |
| 17 | Labels view | Pass | 5 labels with color dots, counts, rename/color/delete controls, New label. |
| 18 | Archive view | Pass | 16 archived (done auto-archived) in the global table with Project/Assignee/Overdue filters, Restore/Delete actions; BLOG-1 among them (retaken 2026-12-07). |
| 19 | Users admin panel | Pass | Admin and bob listed; Add-a-user form, Save name, Disable, Reset password (retaken 2026-12-07). |
| 20 | Export / import | Pass | Real download of v9 JSON (`format: "plank"`, 5 projects, 56 tasks, 2 comments; retaken 2026-12-07 as a viewer excerpt); replace import via API kept existing users. |
| 21 | Console errors | Pass | No page errors or JS exceptions; only expected 401s and an aborted export GET (see below). Screenshots retaken 2026-12-07 with zero page errors. |

### The auth bug: found during testing, then fixed

**Symptom.** On a fresh server, completing setup or signing in showed **“Login required.”** and no session was created. The browser posted to `/api/api/auth/register` or `/api/api/auth/login` and received `401 {error:"Login required."}`.

**Cause.** `postJson()` already prepends `/api`, but the auth render path passed paths that also started with `/api`, producing a doubled prefix.

**Fix.** `openboard-web/public/app.js` line ~1672 now calls:

```js
postJson(setup ? '/auth/register' : '/auth/login', body)
```

`postJson` generates `/api/auth/register` or `/api/auth/login` once.

**Verification.** A real headless-Chromium UI login was performed against the fixed build; the login completed and the page produced zero page errors. `docs/test-results.json` now records this check as `pass: true`; the “found & fixed” narrative is kept here as history, not as an open bug.

### Changes since that QA pass (already in this build)

- **Done == Archive (CR-1):** no Done lane on new projects; legacy Done lanes hidden; create/move-to-Done auto-archives with `completed_at` + `archived` history; restore falls back to To Do / first visible lane; search excludes archived + done; Overview counts archived as done; `migrateDoneToArchive` on boot; import upgrades `done → archived`.
- **My Board only (CR-3):** Home Sections removed; sidebar **Home → My Board** with 3 unified columns (Backlog/To Do/In Progress), Project + Overdue toolbar, drag-drop project-aware; `plank-home-board` keeps only `projectFilter/overdueOnly`; `plank-nav` maps legacy `myboard → home`.
- **Archive tray + postcard (CR-1):** right-edge 📮 tray revealed only while dragging; drop archives with postcard flight to the Archive tab; tray bump confirmation + toast.
- **Global Archive table (CR-4):** mirrors List via shared `taskTableNode`; Project/Assignee/Overdue filters (`plank-archive-filters`); Restore/Delete actions; Archive drops Priority/Labels columns, adds Archived date.
- **Custom lanes:** `PATCH /lanes/:id` rename + `DELETE /lanes/:id` (moves tasks to Backlog); defaults (Backlog, oldest To Do, oldest In Progress) + legacy Done protected; board shows gear/trash only on custom lanes.
- **Timeline drag (CR-2):** bars draggable to move, edges to resize start/due with snap-to-day + `PATCH` on drop; scroll preserved across `rev` polls; no Hide-done toggle.
- **Tables/topbar/labels:** List/Archive `td` + inner flex, wider Owner/ID, mono dates in body cells; topbar centers Search + New item; Doing label unified to In Progress.
- **Plank rename:** cookie `plank_session`, env `PLANK_STORE`/`PLANK_DATA`, DB `plank.sqlite`, backups/exports `plank-*`, export `format: "plank"`, localStorage `plank-*`, Compose service/image/volume `plank`/`plank-data`. Legacy values still read/migrated.
- **Admin seed:** `ADMIN_USERNAME`/`ADMIN_DISPLAY_NAME`/`ADMIN_PASSWORD` creates the first admin on an empty DB (`.env` supported); otherwise the setup view does.
- **New-task dialog:** full form (lane/type/priority/assignee/start/due/module/labels/notes) instead of title-only.
- **Shortcuts:** `Ctrl+/` + `Alt+N` fallbacks, `?` dialog (`screens/18-shortcuts.png`), sidebar collapse (`⌘S`/`Ctrl+S`).
- **Palettes:** 15 accent/project tokens (hue-sorted) + 36-hex label rainbow; `--ctx` context accent; overlay task panel; BETA corner tape.
- `bash test.sh` + `bash cr-e2e.sh` re-run after all of the above → `ALL PASS` / `ALL CR E2E PASS`.

### Console-error notes

- `401` on `GET /api/me` during a fresh unauthenticated boot is **expected**; it is how the SPA discovers that it should show setup or login.
- `GET /api/export` showing `net::ERR_ABORTED` is **expected** when the click starts an attachment download; the navigation is intentionally aborted by the browser.
- No unexpected console errors were observed in the logged-in board, list, panel, search, filter, overview, modules, labels, archive, timeline, or users flows.

### Post-QA addition: Timeline (cross-project Gantt) — retaken 2026-12-07

Retaken with the demo DB above (12 Timeline patches). Current capture:

- `GET /api/state` returns `start_date/due_date/assignee_id` for bars; `node --check` clean; `bash test.sh` + `bash cr-e2e.sh` still `ALL PASS` (drag writes through `PATCH /tasks/:id`, validated `start>due` 400).
- Screenshot `screens/19-timeline.png` (1440×900, retaken 2026-12-07): 5 groups (OB 7, WEB 3, HOME 2, JP 2, BLOG 1), 15 scheduled in `2026-11-30 → 2026-12-27`, 9 unscheduled, toolbar + today line + weekend shading + unscheduled tray + drag handles all render, zero page errors.

### Known limitations

- **Single Node process.** No multi-process or multi-instance mode. `rev` is in memory and resets to `0` on restart.
- **SQLite only.** One file with WAL. Postgres is deferred for larger concurrency.
- **No API tokens or CLI.** Authentication is cookie sessions only.
- **No notifications.** Watchers are stored and power `is:watching`, card eye counts, and assignee auto-watch; there is no email or push delivery.
- **No per-project permissions or sharing.** One workspace, one member role plus the bootstrap admin.
- **No realtime sockets.** Sync is the 3-second revision poll.
- **No SSO/OAuth, no mobile apps, no user deletion** (disable instead).
- **Browser-local settings.** Theme, accent, filters, timeline prefs, home-board prefs, archive filters, and nav (`plank-*`, legacy `ob-*` migrated) are not server-synced and are not part of exports/backups.

---

## 7. Deferred / non-goals

The following are explicitly out of scope for v2.1 (SPEC §7–§8, plus the v1 non-goals):

- Per-project gradient editor.
- Cycles and Pins UI (data is preserved on import/export, but there is no UI).
- Liquid Glass styling and native Mac menus.
- API tokens and a CLI.
- SSO / OAuth.
- Per-project sharing, invitations, and multiple teams or roles.
- Estimates, true subtasks (use Markdown `- [ ]` checklists), attachments (paste links instead), dependencies, recurrence, and custom fields.
- Calendar month grid on Timeline (Timeline v1 is drag-to-move/resize + read + click; dates also edited in Details).
- Realtime sockets.
- Email or push notifications for watchers.
- Postgres.
- Mobile apps.
