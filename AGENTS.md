# Repository Guidelines

Personal English dictation and error-review tool (听写间). The first local web version is implemented; requirements and verification history live in `docs/`.

## Ownership & Collaboration

Two agents work in this tree at the same time, on the same `main` branch. Never revert, reformat, or bulk-rewrite files you do not own.

| Area | Owner | Paths |
| --- | --- | --- |
| Frontend (UI, styles, browser behavior) | Claude Code | `apps/web/**`, UI-only specs in `tests/e2e/**` |
| Backend (API, jobs, business rules, storage) | Codex | `apps/server/**`, `apps/worker/**`, `packages/{domain,storage,materials,sources,providers,runtime}/**`, `scripts/**`, `tsup.config.ts` |
| Shared contracts | Codex (frontend requests changes) | `packages/contracts/**` |
| Docs | Owner of the change | `docs/**`, `README.md`, this file |

- Frontend needs that require new or changed endpoints, fields, or contract types go into `docs/FRONTEND_BACKEND_HANDOFF.md` as numbered items (`FE-01`, ...). The backend implements them, records the endpoint/contract names and validation in the same entry, and marks it done. Frontend code must not fake persistence that the backend does not provide.
- Do not edit the other side's files to "fix" a type error; record it in the handoff file instead. Small, mechanical import fixes caused by a contract rename are acceptable and must be mentioned in the handoff entry.
- Run `prettier --write` only on files you changed; `pnpm format` rewrites the whole repository.
- The user performs final acceptance of the frontend; backend features are verified by backend tests.

## Project Structure

pnpm workspace (`pnpm-workspace.yaml`: `apps/*`, `packages/*`):

- `apps/web`: React 19 + Vite 8 + React Router 7 UI. Pages in `src/pages`, shared components in `src/components` (each with a sibling `.css`), API client in `src/api` (`http-api.ts`, `task-api.ts`, `context.tsx`), pure helpers with tests in `src/lib`. Global tokens and layout in `src/styles.css`. Imports `@listening/contracts` through a Vite alias.
- `apps/server`: Fastify HTTP API under `/api/v1`, serves the built web app in production.
- `apps/worker`: background job runner (imports, ASR, alignment, cloze generation, OCR).
- `packages/domain`: grading, error analysis, history aggregation, library/plan rules. Must not import adapters (`node:*`, `fastify`, `react`, storage/sources/providers/materials); enforced by `scripts/check-boundaries.mjs`.
- `packages/contracts`: shared types, request/response shapes, readiness checks (`clozeReadinessIssues`), fixtures.
- `packages/materials`: text parsing, sentence processing, alignment, cloze selection.
- `packages/sources`, `packages/providers`: source adapters and OpenAI-compatible / MinerU providers.
- `packages/storage`, `packages/runtime`: SQLite storage (`node:sqlite`) and local runtime composition (media, backup, jobs, proxy).
- `tests/fixtures`, `tests/e2e`: contract samples and Playwright flows.

## Build, Test, and Development Commands

Node.js 24 is installed through nvm; non-interactive shells need `source ~/.nvm/nvm.sh` first. Use pnpm 10 (`packageManager` pins 10.34.5).

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Web `127.0.0.1:5173`, API `127.0.0.1:4317`, and worker with watch mode. |
| `pnpm build` | `pnpm check`, Vite build, and tsup bundle (`dist/server.js`, `dist/worker.js`). |
| `pnpm start` | Production server and worker on `127.0.0.1:4317` (`LISTENING_PORT` overrides). |
| `pnpm check` | `tsc --noEmit` and the domain boundary check. |
| `pnpm test` | Vitest (`packages/**`, `apps/**`, `tests/**` `*.test.ts`). |
| `pnpm test:e2e` | Builds, then Playwright on port 4319 with a temporary data dir. |
| `pnpm format:check` | Prettier check. |
| `pnpm test:sources` | Live network source smoke test; not part of routine runs. |

Report checks you did not run, or that failed, accurately. Record substantial verification rounds in `docs/IMPLEMENTATION_STATUS.md`.

## Data & Security

- The user's real data lives in `~/.local/share/listening` (database, media, `secrets.json`, `network.json`). Never run tests, migrations, or experiments against it, and never write to it. For a realistic preview, copy it to a scratch directory, drop `secrets.json`, and start with `LISTENING_DATA_DIR=<copy> LISTENING_PORT=<free port>`.
- Do not call the user's real ASR/LLM/OCR services; tests use mocks and synthetic media.
- Bind services to `127.0.0.1`. Keep keys, learner records, and media out of the repository and logs. Avoid ports 4317/5173 when the user's own `pnpm dev` may be running.

## Coding Style

TypeScript, two-space indentation, Prettier (`.prettierrc.json`). PascalCase for components/types, camelCase for functions/variables, kebab-case module filenames. Keep grading and aggregation logic in `packages/domain`, not in UI or routes. UI text is Simplified Chinese; preserve the Chinese prose in `docs/PLAN.md` and `docs/TECHNICAL_DESIGN.md` and keep them consistent with behavior.

Frontend: reuse the color, radius, and shadow tokens in `apps/web/src/styles.css` instead of new hard-coded values; keep layouts free of horizontal overflow at 390 px and 320 px; keep keyboard access (focus-visible, dialogs via native `<dialog>`).

## Product Rules

Provide no hints or answers before submission. Count each incorrect, submitted-empty, or skipped blank once, including phrase blanks. Preserve original answers and subsequent corrections separately.

Distinguish observable errors from learning causes requiring user confirmation. Associate errors with historical vocabulary and error categories; retain sentence/audio evidence and later independent successes.

Material workflow is three stages: transcript review → cloze → overview/publish. Later stages stay locked until the transcript is explicitly confirmed; saving a draft never unlocks them. Model calls happen only on explicit user actions, never during grading or review.

## Testing Guidelines

Vitest for `*.test.ts`, Playwright for `*.spec.ts`. Cover changed acceptance criteria (A-01–A-17 in `docs/PLAN.md`), especially counting, classification, historical aggregation, deduplication, and recovery. Use fixtures, synthetic audio, and mocked providers; document live API tests separately. UI changes should be checked at desktop (1440 px) and mobile (390 px) widths.

## Git & Commits

The repository was initialized on 2026-10-13 with a baseline commit of the existing code.

- Stage only your own paths (`git add apps/web/...`), never `git add -A` / `git add .`; the other agent may have uncommitted work in the tree.
- Never run `git reset --hard`, `git checkout -- <path>`, `git stash`, `git clean`, or rebase/amend commits you did not make.
- Commit at coherent checkpoints with messages such as `feat(web): ...`, `fix(server): ...`, `docs: ...`; reference requirement (`A-xx`) or handoff (`FE-xx`) IDs and list validation in the body.
- UI changes should be accompanied by desktop and mobile screenshots when reported to the user.
