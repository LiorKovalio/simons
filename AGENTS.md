# AGENTS.md — Simons (SvelteKit)

## Commands
| Task | Command |
|------|---------|
| Dev server | `npm run dev` |
| Typecheck + sync | `npm run check` |
| Build (Vercel) | `npm run build` |
| Preview build | `npm run preview` |
| Tests | `npm run test` |
| Browser tests | `npm run test:browser` (one-time: `npx playwright install chromium`) |

Tests: vitest — `src/lib/simonLogic.test.ts` (xstate machine) + `src/lib/clientEvents.test.ts` (duel client-event boundary) + `src/routes/api/daily/server.test.ts` (daily endpoint) + `src/routes/api/pusher/auth/server.test.ts` (Pusher auth endpoint; SvelteKit reserves `+`-prefixed filenames, hence the `server.test.ts` names). No `vitest.config.ts`; vitest reuses `vite.config.ts`. Browser tests are Playwright specs in `e2e/*.e2e.ts` — the `.e2e.ts` suffix keeps vitest (and the pre-commit hook) from picking them up; keep new specs in that naming.

## Architecture
- **SvelteKit** + **Vite** + **TypeScript** (strict)
- **Adapter**: `@sveltejs/adapter-vercel` (deploy target)
- **State machine**: `xstate` + `@xstate/svelte` (`src/lib/simonLogic.ts`)
- **Real-time**: `pusher-js` (client) + `pusher` (server API routes) for Duel mode
- **UI**: `flowbite-svelte` + custom components in `src/lib/*.svelte`
- **Daily challenges**: `/api/daily` endpoint generates deterministic sequences

## Key Files
- `src/routes/+page.svelte` — main game UI, Pusher connection, state subscriptions
- `src/lib/simonLogic.ts` — xstate machine (Solo + Duel modes, predefined sequences)
- `src/routes/api/pusher/auth/+server.ts` — Pusher channel auth (allowlisted `private-user-*`, `presence-duel-lobby`, and `presence-game-*`; presence returns `channel_data`)
- `src/routes/api/pusher/channels/+server.ts` — list active channels
- `src/routes/api/daily/+server.ts` — daily challenge sequences

## Conventions
- **Path aliases**: `#lib/*` → `src/lib/*` (SvelteKit default)
- **Env vars**: `APP_KEY`, `APP_CLUSTER` exposed via `+page.server.ts` → `+page.svelte` as `data`
- **Tests** — run `npm run test` (vitest); verify visuals manually via `npm run dev`
- **Pre-commit hook** — every commit runs `npm run test` via `.githooks/`; activate once per clone with `git config core.hooksPath .githooks`
- **Strict TS** — `tsconfig.json` extends `$app/tsconfig`, `strict: true`

## Gotchas
- `serve` script (`cd server && node server.js`) references missing `server/server.js` — likely stale
- Server folder only contains `.env` + `node_modules`; no standalone server runs
- Pusher auth uses `channelAuthorization.endpoint: "/api/pusher/auth"` with `username` param (presence callers also send a per-connection `user_id`); the endpoint validates socket/channel/username and binds `private-user-*` suffixes to the claimed username
- Duel mode uses client-to-client events via private channels (`client-ioclicked`, `client-ioendgame`)
- AudioContext initialized on first user interaction (browser autoplay policy)
- **Node version**: determined by the Vercel deployment (Project Settings pin `22.x`), not by package.json — deliberately no `engines` field: a range there overrides the project setting and silently drifts to the newest Node major, and with `engine-strict=true` in `.npmrc` a pinned major hard-fails local installs (see closed PR #18)

## Verification Order
`npm run test` → `npm run check` → `npm run build` (typecheck runs as part of build via SvelteKit)
