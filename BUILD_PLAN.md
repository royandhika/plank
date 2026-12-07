# Plank v2.1 — Build Plan (for agent)

> Renamed from MyBoard v2.1. Current names: `plank_session` cookie (legacy `mb_session` accepted),
> `PLANK_STORE`/`PLANK_DATA` env (legacy `OPENBOARD_*` accepted), `data/plank.sqlite`,
> `data/backups/plank-*.json`, export `format: "plank"` (accepts `"openboard"`),
> localStorage `plank-*` (legacy `ob-*` migrated).
>
> **Status 2026-12-07: COMPLETE — `bash openboard-web/test.sh` → `ALL PASS` + `bash openboard-web/cr-e2e.sh` → `ALL CR E2E PASS`.**
> All epics below are implemented. Post-plan additions (not in the original epics):
> Timeline Gantt with drag move/resize, `ADMIN_*` seed from `.env`, 15-token accent + 36-hex label palettes,
> full new-task dialog, `Ctrl+/`/`Alt+N` shortcuts, overlay task panel, Done == Archive (no Done lane,
> tray + postcard, auto-archive/restore-fallback), My Board only (Sections removed), global Archive table,
> custom lane rename/delete.
> See `openboard-web/README.md` (current) and `docs/PRODUCT.md` for the as-built behavior.

> Spec: `SPEC.md` v2.1 team server. Base: `openboard-web/` (Node ≥22.5, `node:sqlite`, zero deps, `server.js` + `store.js` + `public/`).
> Single team / single role (+ admin bootstrap). Cookie auth only (no tokens/CLI v1).
> Order matters. Each task ends with verify.

---

## Epic 0 — Baseline + harness

### 0.1 Freeze baseline
- Run `cd openboard-web && npm start`, open `http://localhost:4173`, Import `../openboard/samples/sample-data.json`. Confirm board/search/export work.
- Verify: `GET /api/state` returns `{rev,projects,lanes,tasks}`, `GET /rev` bumps on write.

### 0.2 Test harness (no new deps)
- New `openboard-web/test.sh` (bash + curl) or `tests/*.mjs` (global fetch). Must set `OPENBOARD_STORE=/tmp/mb-test.sqlite` (fresh file per run).
- Flow: register admin (first) → second register 403 → login → me → add user → task assign+start → comment → edit-after-15m rejected (mock by backdating `created_at` in SQL) → watch → `assignee:me` + `is:watching` search → export v9 → replace-import keeps users.
- Verify: script green before new code where applicable (skip missing endpoints), green fully after.

---

## Epic 1 — Storage

### 1.1 Schema (fresh + migrate)
- File: `store.js` (`SCHEMA`, constructor). Use **exact SQL from SPEC §5** (`app_user` with `COLLATE NOCASE`, `session`, `comment`, `watcher`, `ALTER TABLE task ...` guarded by `PRAGMA table_info(task)`).
- Keep legacy `theme_*` columns (ignore in UI).
- Verify: fresh boot creates tables; reboot on pre-v2 `data/openboard.sqlite` migrates without loss; `SELECT * FROM app_user` works. No `user` table name anywhere.

### 1.2 Users/sessions helpers
- File: `store.js`. Implement: `createUser({username,display_name,password,is_admin})` (lowercase username, `^[a-z0-9._-]{2,20}$`, pw≥8, `randomBytes(16).hex` salt, `scryptSync(pw,salt,64,{N:16384,r:8,p:1}).hex`, UNIQUE → 400 `Username taken.`), `verifyUser()` with `timingSafeEqual` + `disabled`→403, `createSession/getSession(with sliding extend + expiry check)/deleteSession`, `listUsers/updateUser` (no delete, never return hash/salt).
- Verify via node REPL + `test.sh` login section.

### 1.3 Task delta + search + counts
- File: `store.js` (`createTask/updateTask/taskOut/search/exportAll/importAll`).
- `createTask/updateTask`: accept `assignee_id/start_date` + `no_assignee/no_start`; validate assignee exists & `!disabled`, dates via existing `validateDate`, `start<=due`; history `assignee: OldDisplay → NewDisplay` (`–` for null), `start date: ...`.
- `taskOut`: add `assignee_id, start_date, comment_count (SELECT COUNT(*) FROM comment WHERE task_id=?)`, `watcher_count`. `state()`: add `users:[{id,username,display_name}]` + `watchers:[{task_id,user_id}]` (no comments in state).
- `search(query,limit,{userId})`: pre-parse qualifiers `assignee:me|<name>`, `is:watching`, `is:overdue` (remove from words), then base every-word-must-match + weights (assignee 6, comment 3, start 2). `me` = `userId` from session.
- Verify: unit checks in `test.sh`.

---

## Epic 2 — Auth + API plumbing

### 2.1 Cookie middleware
- File: `server.js`. Implement `parseCookies(req)` (split `;`, trim, `decodeURIComponent`). Public: `POST /api/auth/login`, `POST /api/auth/register` (only if `SELECT COUNT(*) FROM app_user == 0`, else 403 — do count+insert in transaction to avoid race), `GET /api/health → {ok:true, users:<count>}`. All other `/api/*` → 401 if no valid non-expired session. Attach `req.user`. Set `Cache-Control: no-store` on `/auth/*`, `/me`. Rate-limit login: `Map<ip,timestamps[]>` 10/min → 429.
- Login: `Set-Cookie: plank_session=TOKEN; HttpOnly; Path=/; SameSite=Lax` (legacy `mb_session` accepted on read) (+ `; Secure` if `COOKIE_SECURE==='1'`). Logout: `Set-Cookie: plank_session=; Max-Age=0; Path=/`.
- `fetch` sends same-origin cookies by default — no `api()` change needed except 401 handling (Epic 8).
- Verify curl: register→login→me→logout→401; second register→403; disabled login→403.

### 2.2 Admin users
- File: `server.js`. `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id` — all admin-only (anon 401, non-admin 403). Never return hash/salt. No DELETE.
- Verify: non-admin 403, disable → old comments still show name + `(disabled)`.

### 2.3 Protect existing routes
- File: `server.js`. Add auth check before all `POST/PATCH/DELETE /projects|lanes|labels|modules|tasks|reorder|search|export|import` + `GET /state|/rev|/search|/export`. Keep `{error}` 400/404 shapes. `GET /state` returns new shape (SPEC §4). `PATCH /tasks/:id` keeps `{...task, rev}` contract (`app.js:609` depends on it).
- Verify: unauthed `GET /state` 401; authed works.

---

## Epic 3 — Tasks: assignee + dates

### 3.1 API
- Files: `server.js`, `store.js`. Extend `POST /tasks`, `PATCH /tasks/:id` per SPEC §4. Auto-watch `INSERT OR IGNORE` on create (creator) + on assign (assignee). Bump `rev`.
- Verify: create with `assignee_id+start_date`, `start>due` 400, unknown assignee 404, history has entries.

### 3.2 UI cards + inspector + filters
- Files: `public/app.js`, `styles.css`. `S.data` gains `users, watchers`; add `S.me`. Card: assignee circle (initials), `start–due` line, `👁 n`. Inspector Details: Assignee `<select>` + Start/Due date inputs + Clear. Filters bar: `Assignee: All/Me/Unassigned/<user>`, `Watching only`, `Overdue` → `localStorage`.
- Verify: assign/filter round-trip, reload persists filter.

---

## Epic 4 — Comments

### 4.1 API
- Files: `store.js`, `server.js`. `GET /tasks/:id/comments → [{id,task_id,author:{id,username,display_name},body_md,created_at,edited_at}]`, `POST` (1..5000, author=session user, auto-watch, bump rev), `PATCH /comments/:id` (author only, `now-created_at<=900000` else 403, sets `edited_at`), `DELETE` (author or admin, hard delete).
- Verify: post appears, other-user edit 403, backdated edit 403, admin delete ok.

### 4.2 UI
- Files: `public/app.js`, `styles.css`. Inspector 3rd tab `Comments (n)` (lazy fetch, not in state). Reuse `markdown()`. Own-recent Edit/Delete buttons (hide Edit if >15m, server still enforces). `Cmd+Enter` posts.
- Verify: 2-user comment thread, `rev` poll brings new comment without losing typing (`isTypingInPanel`).

---

## Epic 5 — Watchers

- Files: `store.js`, `server.js`, `public/app.js`. `POST/DELETE /tasks/:id/watch` idempotent. `state.watchers` full list (small). UI eye toggle in inspector + card badge. Home `Watching` section. No history, no push.
- Verify: toggle persists, `is:watching` search + Home correct.

---

## Epic 6 — Search/Home/Overview

- Files: `store.js`, `public/app.js`. Implement qualifier pre-parse + weights per SPEC §3.5. Home: `Assigned to me`, `Watching` on top. Overview: `by assignee` counts.
- Verify: `assignee:me bug`, `is:watching`, `is:overdue` all filter; sums match board.

---

## Epic 7 — Export v9 + import + backup

- File: `store.js`. Emit **exact v9 example from SPEC §3.8**. Full export includes `users-lite` (referenced-only for per-project export). Never export hashes/tokens. Import v7/v8/v9, resolve users by lowercased `username`, unknown → null/skip + `warnings[]`. Return `{projects,tasks,warnings[],state}`. `replace` never wipes `app_user/session`. Backup `data/backups/openboard-YYYY-MM-DD.json` on start (mkdir recursive, keep 7).
- Verify: v9 round-trip restores assignee/comments/watchers; sample v7 imports; `warnings` present for unknown user.

---

## Epic 8 — Theming simplification + auth SPA + settings

- Files: `public/*`. Remove gradient editor UI; Project settings = `name,key,icon,color` only; header uses `var(--proj-color)` from `COLOR_TOKENS`. Global appearance = `localStorage plank-dark` (+ `system` via `matchMedia`, default system) + accent — **no server settings table**.
- Auth SPA: `S.view='login'|'setup'`, boot `GET /api/me` → 401 path uses `GET /api/health.users` to choose setup vs login. Global `api()` 401 → show login (no loop). Header `display_name + Logout`.
- Verify: anon sees login wall, light/dark screenshots, project color dot consistent.

---

## Epic 9 — Hardening + QA + docs

- Rate-limit + `no-store` (Epic 2.1) covered; verify 11th login in 60s → 429.
- `test.sh` green on `/tmp` store for 2 users (full flow in 0.2). Status 2026-12-07: `ALL PASS` + `cr-e2e.sh` → `ALL CR E2E PASS` (Done == Archive, lane rename/delete, timeline drag).
- Sample import works (v7 done → archived); `GET /state` <200ms @1k tasks.
- Update `openboard-web/README.md` (auth, new API incl. lanes, v9, env `PORT/HOST/PLANK_STORE/PLANK_DATA/COOKIE_SECURE` + `ADMIN_*` seed). README is now current; `docs/PRODUCT.md` + `SPEC.md` synced to as-built (screenshots retaken 2026-12-07).
- Done = all verifies + README + no console errors + light/dark shots.

---

## File map

- `store.js` — schema, users/sessions, delta, comments, watchers, search, v9, Done == Archive migration, lane rename/delete
- `server.js` — cookies, middleware, admin, protect, comment/watcher/lane endpoints
- `public/app.js` — `S.me`, login/setup views, 401 handling, assignee/comments/watchers/filters, My Board only, Timeline drag, global Archive, custom lanes, tray + postcard
- `public/styles.css` — circles, comments, auth, `--proj-color`, tray/postcard, tables, BETA tape
- `data/backups/` — `plank-YYYY-MM-DD.json` daily (gitignored, keep 7; legacy `openboard-*` pruned too)
- New: `test.sh` (2026-12-07: `ALL PASS`) + `cr-e2e.sh` (2026-12-07: `ALL CR E2E PASS`)
