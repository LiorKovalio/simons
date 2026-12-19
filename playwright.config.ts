import { defineConfig, devices } from '@playwright/test';

/**
 * Browser-level tests for the single-player game UI.
 *
 * They drive the real page over a running dev server instead of mounting
 * +page.svelte in isolation: the page leans on SvelteKit virtual modules and
 * server-provided data (env vars from `$app/env/private` via +page.server.ts,
 * flowbite's Drawer), which component harnesses have to stub out one by one.
 *
 * Specs end in .e2e.ts on purpose: vitest globs *.test.ts / *.spec.ts, so
 * `npm run test` (and the pre-commit hook that runs it) never picks these up.
 * Run them with `npm run test:browser`.
 */
export default defineConfig({
	testDir: 'e2e',
	testMatch: '**/*.e2e.ts',
	timeout: 120_000,
	expect: { timeout: 10_000 },
	// the game flashes pads on a fixed 500ms on/off rhythm; parallel browsers
	// would only add timing noise to the playback observers
	fullyParallel: false,
	workers: 1,
	reporter: 'list',
	use: {
		baseURL: 'http://localhost:5173',
		...devices['Desktop Chrome'],
		// vite dev cold start can be slow on a Windows-mounted filesystem
		navigationTimeout: 90_000,
		trace: 'retain-on-failure',
		// the app builds its AudioContext on first user interaction (see
		// AGENTS.md gotchas); keep audio allowed in headless runs
		launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
	},
	webServer: {
		command: 'npm run dev -- --port 5173 --strictPort',
		url: 'http://localhost:5173',
		reuseExistingServer: !process.env.CI,
		timeout: 180_000,
	},
});
