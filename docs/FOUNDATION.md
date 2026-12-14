# Phase 0 foundation: how it fits together

Plan reference: `docs/SUMITALE_PLAN.md`, sections 2, 6, 7 and 8 (phase 0).

## Commands

| Command | What it does |
|---|---|
| `npm start` | Runs `server.js`. `/` opens the new interface (`/app/`, after a build); the legacy workspace is at `/classic/`. |
| `npm run build:web` | Builds `web/` into `web/dist` (git-ignored). |
| `npm run dev:web` | Vite dev server on port 5290; proxies `/api` to the app on 5177. |
| `npm run check` | Syntax, translations, token contrast, TypeScript, unit tests, example data. |
| `npm run test:e2e` | Builds the frontend, then runs Playwright against a temporary database and the test AI. |

No global pnpm on the dev machine: use `npx -y pnpm@10 install`.

## Brand name

- The application reads the primary product name from `shared/brand.json` as `name.default` ("Sumitale").
- Internal identifiers use `codename` ("novel-studio"): npm package name, browser storage keys (`novel-studio:*`).
- The frontend reads it through `web/src/brand.ts`; translations reference it as `$t(brand.name)`.
- Sumitale is the public name across locales and in the classic workspace. The backup reader and browser storage retain their established formats and identifiers.

## Languages

- Interface language: `en` (source) and `zh-CN`. Files: `shared/locales/*.json`, used by the new frontend and, for error codes, by the legacy frontend (`/locales/zh-CN.json`).
- Saved per user via `PATCH /api/me/preferences` and cached in the browser.
- Story language is a separate field, `work.language` (`en` | `zh-CN`); works created before it existed read as `zh-CN`.
- `npm run check:i18n` fails on missing or extra keys, mismatched placeholders, untranslated error codes, or unknown `t("…")` keys in `web/src`. At runtime, a missing key is logged as a console error, which fails the E2E tests.

## Error codes

- Server errors: `{ "error": { "code", "message", "params" } }`. `message` is the English fallback.
- Codes and HTTP statuses: `src/errors.js`. Throw with `appError("CODE", params)`.
- Adding a code: add it to `ERROR_STATUS`, then add `errors.CODE` to every locale file (the check enforces this).
- Unexpected errors become `INTERNAL_ERROR` without leaking internal text.

## Users and data

- `src/auth.js` → `authenticate(req)` is the single entry point; every `/api` request passes through it and handlers read `req.user`. In development it is always the user `local`.
- New data records its owner (`ownerId`) and is read and written only through the storage layer (`src/storage.js`; see `src/preferences.js` for the pattern). No new code reads or writes JSON files directly.
- Stories are read and written one at a time, so that a database can replace `data/db.json` (decided 2026-11-13: Supabase, i.e. hosted PostgreSQL; plan section 9):
  - `store.getWork(id)`, `store.listWorks(ownerId)`, `store.transactWork(id, fn)` for a change made inside one transaction, and `store.saveWorks({ upserts, removals })` for stories read earlier and changed in memory.
  - Every story has a `rowVersion` that storage moves on each stored change. `saveWorks` names the version that was read; if it has moved, nothing is saved (`WORK_UPDATED_ELSEWHERE`).
  - In `server.js`: `readWorkDb(workId)` and `readOwnerDb(ownerId)` read a unit of stories, `writeDb(unit)` saves the ones that changed, `transactStoredWork(workId, fn)` changes one in a transaction. `readDb()` (everything) is only for backup and restore.
  - Data outside stories is read and changed by collection: `readRecords` / `transactRecords` for lists (tasks, usage, import previews, receipts), `readDocument` / `transactDocument` for keyed values (user preferences, settings).

## Database

- Two storage backends with the same methods: the JSON file (`src/storage.js`, default) and PostgreSQL (`src/postgres-store.js`). `test/store-contract.test.js` runs one suite against both; `test/postgres-api.test.js` runs the main flows over HTTP on Postgres. Both use an in-process PostgreSQL (PGlite), never a real database.
- Choose with `NOVEL_STUDIO_STORAGE=postgres`; the connection is `DATABASE_URL`. The switch is explicit, so a connection string in the environment never changes the storage by itself. Both go in `.env.local`, which is not committed.
- For Supabase use the **Session pooler** connection string (Connect → Direct → Session pooler) with the database password filled in.
- TLS: `DATABASE_SSL` = `verify` (default for remote hosts), `no-verify` or `off` (default for this computer). `DATABASE_CA_FILE` = a certificate to trust, such as the one in the Supabase database settings. `DATABASE_POOL_SIZE` (default 5).
- Check the connection without changing anything: `node --env-file=<path to .env.local> scripts/check-database.cjs` (or `npm run check:database` where `.env.local` is in the working directory). It never prints the connection string.
- Tables are created on first use from `src/migrations/*.sql`, in the schema `novel_studio` (not `public`, which Supabase publishes through its REST API), with row level security on and no access for Supabase's API roles. Story data is stored as `json`, not `jsonb`, so that key order survives a round trip.
- Every write takes one lock row (`storeRevision`). Chapter history, images, wallpapers, and server backups live alongside `DATA_FILE`. For migration from a JSON library into PostgreSQL, download a library backup and restore it into the new library.

## Render preview

- Create a Blueprint from `render.yaml`, then enter `DATABASE_URL`, `DEEPSEEK_API_KEY`, `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. Use the session pooler URL without TLS query parameters so the driver uses `DATABASE_SSL=verify` and the [Supabase root certificate](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt).
- For an existing Render service, set `SUMITALE_AUTH_MODE=supabase` and add `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. In Supabase Auth, set the public site as the Site URL, allow the full URLs for `/auth/callback` and `/auth/callback?flow=recovery`, and enable email confirmations. Keep the Supabase confirmation and recovery links in their email templates. [Configure custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp) to send both emails to visitors outside the Supabase team.
- Create the administrator in Supabase Authentication → Users and set `SUMITALE_ADMIN_USER_ID` to that user's UUID on Render. The administrator uses the same login page as other writers. That account opens the previous private library and can suspend or restore access for signed-in accounts. Registration through Sumitale creates ordinary accounts with their own works, tasks, usage and backups.
- In hosted account mode the homepage is public. Creating or importing a story, opening the sample, or following a private workspace link asks the visitor to sign in. A pending action can resume in a different tab of the same browser for up to an hour. Its short browser-local record is removed after success. The return link holds only a random continuation ID and the server restricts it to the workspace.
- To verify recovery on staging, request a reset for a designated test account and open the email link in a new tab of the originating browser. Save a new password, check that the original library opens, and try the old password and the used link again. Recovery must invalidate existing Sumitale sessions for that account. The local browser suite uses a provider substitute for this flow.
- Render checks `/healthz` for the built frontend and PostgreSQL connectivity. Text and generation records persist in Supabase. Treat the free preview's file storage as temporary.

## Hosted manuscript files

Use a Render web service with a persistent disk for a single-instance installation. Mount it at `/var/data/sumitale` and set `DATA_FILE=/var/data/sumitale/db.json`. PostgreSQL remains the source of story and account records. The path sets the root for history, covers, backups, wallpapers, and each account's separate files. The service needs a plan that supports persistent disks. Keep encrypted copies of library exports or synchronized storage snapshots outside the service and its disk. [Render persistent disks](https://render.com/docs/disks)

1. Before replacing a running instance, pause writes and take a PostgreSQL backup and an independent file export or archive. Record the deployed SHA, database backup identifier, file archive checksum, and time. Prioritize existing in-instance files before changing the deployment, because replacing a free instance can discard them.
2. With the old files staged on the migration machine and the new disk mounted, run `node scripts/migrate-library-files.cjs /path/to/old/data /var/data/sumitale`. Both directories must exist. Retain the output securely with the migration record. It contains the file count and SHA-256 for each path. A second run verifies the same files and reports them as unchanged. Investigate any differing destination file before continuing.
3. Before allowing writes, check a normal account and the administrator. Open a cover, an illustration in a chapter, a named history version, and the newest backup. Deploy a fresh application instance with the same database and mounted disk and repeat those reads.
4. Restore the independent export in a separate empty environment and repeat the reads from a browser. Compare the recovered chapter text and image checksums with the source. Record elapsed time and the last saved revision recovered. Repeat the export from the restored environment and check that it can be imported again.
5. To roll back, keep writes paused, redeploy the previous app SHA with the recorded database and file roots, and rerun the reads before reopening the service. Restore a database snapshot and its matching file archive together if stored data itself needs to be rolled back.

### Rolling upgrades and background tasks

Run the local JSON backend in one process. Hosted replicas can share the same PostgreSQL database. Every replica must use the same schema and account configuration. One worker at a time claims a queued task in a library. The claim is valid for 30 seconds and is renewed during healthy execution. Other instances can show its status and cancel it. A running worker checks for cancellation about once a second.

Once an execution claim expires, the task is marked interrupted and retains its saved draft. The system leaves the decision to retry with the writer because a provider may already have received and billed the original request. A queued task that has never been claimed can run when a healthy instance next receives a task request for that library. PostgreSQL rejects late writes from workers that have lost ownership. Old running records without a claim are treated as interrupted. Completed tasks and unclaimed tasks from existing libraries remain readable without a schema migration.

Before first enabling leases or rolling back to a build without leases, disable automatic deployment and pause user traffic that starts AI calls. Keep the current workers running. Wait for in-flight AI requests to return and for all libraries to have zero queued or running tasks. The task list shows a single library. An operator with private database access can check the aggregate without reading manuscripts.

```sql
select count(*) as unfinished_tasks
from (
  select data as task from novel_studio.store_records where collection = 'tasks'
  union all
  select task
  from novel_studio.account_workspaces
  cross join lateral json_array_elements(coalesce(data->'tasks', '[]'::json)) as entries(task)
) as all_tasks
where task->>'status' in ('queued', 'generating', 'checking');
```

Replace the old instances after the queue is empty, confirm `/healthz` on the new instances, and reopen traffic. If an instance is lost during a later rolling restart, confirm any interrupted drafts in task history and reconcile pending provider usage before requesting another run. Before rolling traffic through multiple instances, exercise a live task, cross-instance cancellation, and an interrupted worker in staging using a provider fixture.

## Future desktop integration

- Build the frontend into `web/dist` and reuse the existing Node.js service. Set `DATA_FILE` and `ENV_FILE` to app-private writable paths before loading `server.js`. The existing HTTP API, AI providers, and storage backends then serve the desktop shell as they serve the browser.
- Use `createAppServer()` to start the service on `127.0.0.1` with an OS-assigned port. The host should wait for the frontend to become available, open that origin in its web view, and close the service when the app exits. Keep native capabilities behind a narrow interface and manage the process lifecycle in the host.
- Support the existing backup format. For upgrades from the previous Windows app, recognize `%APPDATA%\墨台\`, preserve existing work and settings, and test a non-overwriting migration before releasing. The [previous desktop implementation](https://github.com/Arthur-LeoAI/sumitale/tree/8923812f0ef349e2246d6774fde0accf856c3330/desktop) is a reference for the original layout and migration behavior.

## Design tokens and fonts

- Tokens: `web/src/styles/tokens.css` (semantic names only; themes `paper` and `candle` via `html[data-theme]`).
- `npm run check:tokens` verifies WCAG AA contrast for text and graphic tokens in both themes.
- Known gap: control borders (`--color-border-strong`) are about 2.0–2.7:1 against the background, below the 3:1 that WCAG 1.4.11 asks for when a border is the only cue to a control's edge. This follows the approved mockup; review in phase 1.
- Fonts are bundled (see `docs/FONT_LICENSES.md`).

## Tests

- E2E selectors use `data-testid` and state attributes (`data-state`, `data-status`, `data-artifact`, `data-rewrite-count`) instead of copy or colours.
- `e2e/studio.spec.js`: legacy workspace (`/classic/`). The other specs cover the new interface: `foundation`, `ideate`, `write`, `settings`, `welcome`.
- Spec files run one at a time (`workers: 1`): they share one temporary database.
- Tests that read colours turn on reduced motion, so a reading never lands in the middle of a 200 ms colour fade.
