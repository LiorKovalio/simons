import { expect, test } from '@playwright/test';
import {
	expectPadsDisabledDuringFirstPlayback,
	observePlayback,
	openGame,
	otherColor,
	pad,
	type PadColor,
} from './game';

test('solo random: start, replay the watched sequence, fail, restart', async ({ page }) => {
	// Solo mode never builds a Pusher client; record everything that leaves
	// localhost so the final assert can prove it. `request` covers HTTP(S)
	// only — WebSocket handshakes surface on `websocket` instead.
	const externalHosts = new Set<string>();
	page.on('request', (request) => {
		const { hostname } = new URL(request.url());
		if (hostname !== 'localhost') externalHosts.add(hostname);
	});
	page.on('websocket', (ws) => {
		const { hostname } = new URL(ws.url());
		if (hostname !== 'localhost') externalHosts.add(hostname);
	});

	await openGame(page);
	const start = page.locator('button.start');
	await expect(start).toBeVisible();

	// LiorKBar footer links render
	await expect(page.getByRole('link', { name: 'GitHub repository' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'LinkedIn profile' })).toBeVisible();

	// watch the playback as it runs: the observer is armed before the click
	// so the half-second all-pads cue cannot be missed
	const round1 = await observePlayback(page, 1, () => start.click());
	const first = round1[0] as PadColor;

	// in play the center shows the CircleProgressBar instead of the start button
	const ring = page.locator('#progress-circle');
	await expect(ring).toBeVisible();
	await expect(start).toBeHidden();

	// ring at zero progress while waiting for the first click
	await expect(ring).toHaveAttribute(
		'style',
		/conic-gradient\(transparent 0deg 0deg/
	);

	// replay the observed pad; the sequence grows by appending, never resetting
	const round2 = await observePlayback(page, 2, () => pad(page, first).click());
	expect(round2[0]).toBe(first);
	const second = round2[1] as PadColor;

	// first correct click of the round: ring at half progress
	await pad(page, first).click();
	await expect(ring).toHaveAttribute(
		'style',
		/conic-gradient\(transparent 0deg 180deg/
	);

	// a wrong second pad fails the game and raises the Fail alert
	await pad(page, otherColor(second)).click();
	const alert = page.locator('[role="alert"]');
	await expect(alert).toBeVisible();
	await expect(alert.locator('strong')).toHaveText('Fail');

	// the alert clears itself on its timeout, and the start button comes back
	await expect(start).toBeVisible();
	await expect(alert).toBeHidden();

	// restart plays a fresh random round
	await observePlayback(page, 1, () => start.click());

	// hermetic: in solo the only traffic that ever leaves localhost is the
	// LiorKBar banner image and the Vercel analytics script, over HTTP(S)
	// or WebSocket — a Pusher connection (or any other surprise) fails this
	expect(
		[...externalHosts].filter(
			(h) => !h.endsWith('buymeacoffee.com') && !h.endsWith('vercel-scripts.com')
		)
	).toEqual([]);
});

test('solo random: pads stay disabled through the first playback', async ({
	page,
}) => {
	await openGame(page);

	// a stray tap during the first playback used to reach the live machine
	// (a wrong pad instantly failing the game) because startGame's
	// withUserInputDisabled reset clobbered the playback wrapper's disabled
	// flag; the watcher must be armed before the click that starts the game
	await expectPadsDisabledDuringFirstPlayback(page, () =>
		page.locator('button.start').click()
	);
});
