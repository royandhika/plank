# Plank — self-hosted team board

> One workspace. One SQLite file. Zero npm dependencies. No build step.

Plank is a self-hosted Kanban board for small teams: projects, lanes, tasks, assignees, comments, watchers, labels, modules, timeline, search, and JSON export/import. The server is plain Node 22 (`node:sqlite`) serving a static vanilla-JS frontend.

![Board](docs/screens/03-board.png)

## Overview

- **Scope:** single-team workspace — every user sees the same projects and tasks. First user becomes admin; all others are members.
- **Stack:** `server.js` + `store.js` + `public/` (HTML/CSS/JS). No `node_modules`, no bundler. Requires Node 22.5+.
- **Storage:** one SQLite WAL file (`plank.sqlite`). Cookie sessions, 3-second `rev` poll for multi-tab live updates.
- **Verification:** `bash openboard-web/test.sh` → `ALL PASS` · `bash openboard-web/cr-e2e.sh` → `ALL CR E2E PASS` · 20 screenshots in `docs/screens/` retaken 2026-12-07 against a deterministic demo database.

```bash
docker compose up -d --build
# open http://localhost:4173 — first visit creates the admin account
```

Bare-metal alternative:

```bash
cd openboard-web
npm start   # http://127.0.0.1:4173
```

## Features

### Board

Four lanes (Backlog / To Do / In Progress / Review) with drag-and-drop between and within lanes. Cards show type, ID, priority, assignee circle, start–due range with overdue highlighting, watcher count, and label/module chips. Custom lanes support rename/delete; the three defaults are protected.

![Board](docs/screens/03-board.png)

There is no Done lane. Dragging a card to the tray on the right edge archives it, with a postcard flight to the Archive tab. Creating or moving a task into a legacy Done lane (API compatibility) auto-archives it.

![Drag to archive](docs/screens/17-drag-done.png)

Light and dark appearances are supported (system / light / dark, per browser):

![Dark board](docs/screens/04-board-dark.png)

### My Board

**My Board** (`⌘0`) aggregates tasks assigned to the current user across all projects into Backlog / To Do / In Progress, with Project and Overdue filters. Drag-and-drop here reorders the underlying project lane without affecting other users' ordering.

![My Board](docs/screens/09-home.png)

### Timeline

Cross-project Gantt with 2/4/6/8-week window, grouping by Project or Person, Person and Project filters, and an Overdue toggle. Bars span `start → due`. Bars can be dragged to move and resized by edges, persisting via `PATCH /tasks/:id`. Tasks without dates are listed in the unscheduled tray below.

![Timeline](docs/screens/19-timeline.png)

### Task inspector

Each task opens a panel with three tabs:

- **Details** — title, lane, priority, type, module, assignee, start/due dates with clear actions, watching toggle, labels, Markdown notes, Archive/Delete.
- **Comments** — flat chronological thread, Markdown rendering, `⌘Enter` to post. Authors can edit within 15 minutes (server-enforced); authors and admins can delete. Commenting auto-watches the task.
- **History** — audit trail of field changes, with per-minute folding for title/notes edits.

![Details](docs/screens/06-inspector-details.png)
![Comments](docs/screens/07-inspector-comments.png)
![History](docs/screens/08-inspector-history.png)

### Search and filters

`⌘K` opens a cross-project palette. Qualifiers (`assignee:me|<username>`, `is:watching`, `is:overdue`) are parsed before free-text matching, which uses AND semantics with ranked results.

![Search](docs/screens/10-search.png)

Board and List share an Assignee / Watching / Overdue filter row, persisted per browser:

![Filters](docs/screens/11-filters.png)

### Overview, List, Archive, Modules, Labels, Users

- **Overview** — project health: progress (archived counts as done), in-progress, overdue, due-this-week, per-assignee breakdown, label ratios.
- **List** — tabular view of the same filtered tasks; shares its renderer with Archive for consistent column widths.
- **Archive** — global table of archived tasks with Project / Assignee / Overdue filters and Restore / Delete actions.
- **Modules / Labels** — per-project grouping and tagging with create, rename, recolor, delete, and click-to-filter.
- **Users** (admin only) — create users, edit display names, reset passwords, disable accounts. Disabled users retain attribution with a `(disabled)` marker.

![Overview](docs/screens/12-overview.png)
![List](docs/screens/05-list.png)
![Archive](docs/screens/14-archive.png)
![Modules](docs/screens/13-modules.png)
![Labels](docs/screens/13b-labels.png)
![Users](docs/screens/15-users-admin.png)

### Export / import

Export is a direct JSON download (v9, `format: "plank"`; 5 projects / 56 tasks / 2 comments in the demo). Per-project export includes only referenced users. Import accepts v7/v8/v9 (`openboard` or `plank`) with `replace` or `merge` modes; `replace` never wipes users or sessions. The server writes a daily backup and keeps the newest seven.

![Export](docs/screens/16-export.png)

Keyboard shortcuts are available behind `?`:

![Shortcuts](docs/screens/18-shortcuts.png)

Setup and login are SPA states selected from `GET /api/health` (zero users → setup, otherwise login):

![Setup](docs/screens/01-setup.png)
![Login](docs/screens/02-login.png)

## Architecture

**Dependencies.** None. The backend uses only Node built-ins; the frontend is static files with no build.

**Authentication.** Cookie sessions (`HttpOnly`, `SameSite=Lax`, 30-day sliding, server-side and revocable). The first registered user is admin. Login is rate-limited (10/min/IP). No API tokens or OAuth in v1.

**Storage.** Single SQLite file in WAL mode with foreign keys. Schema covers `project/lane/label/module/task` plus `app_user/session/comment/watcher`. Migrations use `PRAGMA table_info`. Done tasks from older exports are auto-archived on import and boot (`Done == Archive`).

**Live updates.** Each mutation increments an in-memory `rev` counter. Clients poll `GET /rev` every 3 seconds and refetch `GET /state` on change. Refresh is deferred while the task panel has focus. `rev` resets on restart (single-process limitation, documented).

**API.** Defined in [`openboard-web/openapi.yaml`](openboard-web/openapi.yaml) (OpenAPI 3.1, 28 paths / 35 operations). All responses are JSON; errors are `{error}` with 400/401/403/404/429. Every mutation bumps `rev`.

**Testing.** `test.sh` exercises the full two-user flow on throwaway stores (registration, assignment, validation, comment window, watchers, search qualifiers, v9 export, replace-import preserving users). `cr-e2e.sh` covers archiving semantics, lane management, timeline PATCH, and dead-code guards.

## Quickstart

```bash
git clone <this-repo>
cd <this-repo>
docker compose up -d --build
# open http://localhost:4173, create the admin account
# Sidebar → Import → openboard/samples/sample-data.json for demo data
```

### VPS deploy (Cloudflare Tunnel + shared network)

The base file stays local-simple. The VPS overlay only attaches Plank to the shared external network so your existing cloudflared container can reach it — local usage is unchanged.

```bash
# one time on the VPS (skip if the network already exists)
docker network create network-satriaroy70

# deploy (from the repo root on the VPS)
docker compose -f docker-compose.yml -f docker-compose.vps.yml up -d --build
```

Then in Cloudflare Zero Trust → Networks → Tunnels → your tunnel → Public Hostname: `<plank.yourdomain.com>` → Service `http://plank:4173`. The overlay defaults `COOKIE_SECURE` to `1` (HTTPS via Cloudflare) and the network to `network-satriaroy70`; override with `SHARED_NETWORK=…` if yours differs. No host port is published on the VPS — the tunnel is the only ingress (health checks go through the public URL). See [`docker-compose.vps.yml`](docker-compose.vps.yml).

Configuration (`PORT`, `HOST`, `PLANK_STORE`, `PLANK_DATA`, `COOKIE_SECURE`, optional `ADMIN_USERNAME` / `ADMIN_DISPLAY_NAME` / `ADMIN_PASSWORD` seed) is documented in [`.env.example`](.env.example) and [`openboard-web/README.md`](openboard-web/README.md).

## Documentation

- Product behavior and QA status: [`docs/PRODUCT.md`](docs/PRODUCT.md)
- Server and API reference: [`openboard-web/README.md`](openboard-web/README.md)
- Specification and build plan: [`SPEC.md`](SPEC.md), [`BUILD_PLAN.md`](BUILD_PLAN.md)
- Test evidence: [`docs/test-results.json`](docs/test-results.json)

## Roadmap

Timeline month grid, per-project sharing if required, Postgres for larger concurrency. SSO, API tokens, and CLI remain out of scope for v1. The full deferred list is in `docs/PRODUCT.md` §7.

MIT.
