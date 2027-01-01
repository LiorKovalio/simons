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

Tests: vitest — `src/lib/simonLogic.test.ts` (xstate machine) + `src/lib/clientEvents.test.ts` (duel client-event boundary) + `src/lib/duelProtocol.test.ts` (pure duel transport decisions) + `src/routes/api/daily/server.test.ts` (daily endpoint) + `src/routes/api/pusher/auth/server.test.ts` (Pusher auth endpoint; SvelteKit reserves `+`-prefixed filenames, hence the `server.test.ts` names). No `vitest.config.ts`; vitest reuses `vite.config.ts`. Browser tests are Playwright specs in `e2e/*.e2e.ts` — the `.e2e.ts` suffix keeps vitest (and the pre-commit hook) from picking them up; keep new specs in that naming.

## Architecture
- **SvelteKit** + **Vite** + **TypeScript** (strict)
- **Adapter**: `@sveltejs/adapter-vercel` (deploy target)
- **State machine**: `xstate` + `@xstate/svelte` (`src/lib/simonLogic.ts`)
- **Real-time**: `pusher-js` presence channels (lobby + per-match) + `pusher` (auth route) for Duel mode; protocol decisions in `src/lib/duelProtocol.ts`
- **UI**: `flowbite-svelte` + custom components in `src/lib/*.svelte`
- **Daily challenges**: `/api/daily` endpoint generates deterministic sequences

## Key Files
- `src/routes/+page.svelte` — main game UI, Pusher connection, state subscriptions
- `src/lib/simonLogic.ts` — xstate machine (Solo + Duel modes, predefined sequences)
- `src/routes/api/pusher/auth/+server.ts` — Pusher presence channel auth (allowlisted `presence-duel-lobby` and `presence-game-*`, plus legacy `private-user-*`; presence returns `channel_data`)
- `src/lib/duelProtocol.ts` — pure duel transport decisions (roles, invite tie-break, name resolution, roster, end/connection decisions)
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
- Pusher auth uses `channelAuthorization.endpoint: "/api/pusher/auth"` with `username` and per-connection `user_id` (UUID) params; the endpoint validates socket/channel/username/user_id and returns `channel_data` for presence channels. Presence dedupes by `user_id`, so `user_id` must never be the username (same-named players would collapse)
- Duel mode: `presence-duel-lobby` carries the roster and invite/accept/decline client events (targeted by `user_id`, smaller `inviteId` wins cross-invites); `presence-game-{gameId}` carries `client-ioclicked`/`client-ioendgame`, with roles from the total order of the two authenticated `user_id`s and `pusher:member_removed` for disconnect. Client events must be enabled per-app in the Pusher dashboard
- Solo stays hermetic: the Pusher client is constructed only after Duel mode is chosen and Connect is pressed
- AudioContext initialized on first user interaction (browser autoplay policy)
- **Node version**: determined by the Vercel deployment (Project Settings pin `22.x`), not by package.json — deliberately no `engines` field: a range there overrides the project setting and silently drifts to the newest Node major, and with `engine-strict=true` in `.npmrc` a pinned major hard-fails local installs (see closed PR #18)

## Verification Order
`npm run test` → `npm run check` → `npm run build` (typecheck runs as part of build via SvelteKit)
