# Sumitale

Sumitale is a local-first, AI-assisted writing studio for long-form fiction. Writers can brainstorm with DeepSeek or OpenAI, turn ideas into an editable story bible, and draft chapters in the same workspace. Manuscripts and story notes are stored on your computer by default. AI features send the material needed for each request to the selected provider.

## Writing workflow

1. Open the story menu, select **New story**, and add a title and an initial idea.
2. Use the AI workspace to explore the premise, characters, and central conflict. Review the suggested changes before adding them to your story bible.
3. Develop the outline, relationships, worldbuilding, and timeline in the story bible.
4. Open the chapter editor. It autosaves your draft and offers scene planning, chapter history, and a distraction-free focus mode. When you leave the writing page, pending edits are saved first. If a save fails, resolve the error in the editor and try again. Press Escape to leave focus mode.

If another window saves the same chapter first, the writing desk keeps your edits and asks which version to use. It sends only the title or text you edited. In the AI workspace, draft conflicts identify the recently changed fields. You can cancel an undo or undo the unaffected fields.

For a continuation or rewrite, Sumitale uses the current manuscript, approved canon, and recent chapter summaries as context. It checks the result for continuity issues and surfaces conflicts for review. You decide which suggested text to merge and which new facts to add to canon.

Set a viewpoint character and story-time index in **Write → Scenes**, then place the scene in the manuscript. Generation uses this context when its target identifies one scene. If the selection crosses scenes or an anchor needs repair, the assistant asks before generating with chapter context alone. The brief and writing assistant use the current chapter order to tell whether a setup is pending or pays off in that chapter.

If the worker stops during a background AI task, the task history marks it as interrupted and keeps any saved draft. You can review the draft in the classic workspace's AI usage panel before starting a new task.

The story menu also provides manuscript import, export, AI usage, and backup controls. Export formats include Markdown, plain text, HTML, Word, and PDF.

In **Settings → Backup**, you can download a portable library backup with chapter history, covers, and chapter images. If files are missing, download the readable material and check the missing-files list. A restore offers a download of the library it replaced.

Settings shows reported text usage and reserved tokens for the current Shanghai calendar day, with older days listed separately. If a conversation fails after returning text, the received part remains in the conversation. You can also view and copy saved drafts from interrupted writing tasks in Settings. Manuscript backups carry your library and leave account usage and quota settings in the server database.

## Run from source

Use Node.js 24 LTS and pnpm 10. Run these commands from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm run build:web
pnpm start
```

Open [http://127.0.0.1:5177](http://127.0.0.1:5177). The classic workspace is available at `/classic/`.

If you used a previous Windows desktop release, export a backup from its settings and restore it from the web app's backup screen. Create a backup of any current web library first because restoration replaces that library.

### Configure AI

Copy `.env.example` to `.env.local` and set the provider and the corresponding API key. Use `AI_PROVIDER=deepseek` with `DEEPSEEK_API_KEY`, or `AI_PROVIDER=openai` with `OPENAI_API_KEY`. Keep the key in the runtime environment or the local environment file.

In Sumitale, open **Settings** to test the connection and choose a model available to the configured account. If an AI feature is unavailable, Sumitale reports the error. Image generation requires compatible image API settings.

### PostgreSQL and Render

The default storage backend uses a local JSON file. To use Supabase, set `NOVEL_STUDIO_STORAGE=postgres` and put the Session pooler connection string in `DATABASE_URL`. See the [database setup and Render guide](docs/FOUNDATION.md#database) for certificate verification and deployment settings.

Hosted Sumitale supports email registration, sign-in, and password recovery with Supabase Auth. Open a confirmation or reset link in the same browser, where a new tab can resume your first writing action. Writers get private libraries. The server assigns administrator access to the Supabase user UUID configured during [Render setup](docs/FOUNDATION.md#render-preview).

## Development checks

```sh
pnpm run check
pnpm run test:e2e
```

The browser tests use isolated data and test AI responses. The suite uses Microsoft Edge locally and Playwright Chromium in CI. To prepare a CI environment, run `pnpm exec playwright install chromium`.

## Project structure

| Path | Purpose |
| --- | --- |
| `web/` | React and Vite writing workspace |
| `public/` | Classic workspace and static assets |
| `src/` | Story rules, AI providers, and storage backends |
| `server.js` | HTTP API, AI orchestration, backups, and exports |
| `test/` and `e2e/` | Node tests and browser workflows |
| `data/db.example.json` | Example story database |
| `docs/` | Architecture, plans, and contributor documentation |

See the [architecture notes](docs/ARCHITECTURE.md), [future desktop integration notes](docs/FOUNDATION.md#future-desktop-integration), [contribution guide](CONTRIBUTING.md), [engineering handoff](docs/HANDOFF.md), and [changelog](CHANGELOG.md).
