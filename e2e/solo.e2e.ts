import { expect, test } from '@playwright/test';
import { observePlayback, openGame, otherColor, pad, type PadColor } from './game';

test('solo random: start, replay the watched sequence, fail, restart', async ({ page }) => {
	// Solo mode never builds a Pusher client; record everything that leaves
	// localhost so the final assert can prove it.
	const externalHosts = new Set<string>();
	page.on('request', (request) => {
		const { hostname } = new URL(request.url());
		if (hostname !== 'localhost') externalHosts.add(hostname);
	});

	await openGame(page);
	const start = page.locator('button.start');
	await expect(start).toBeVisible();

	// LiorKBar footer links render
	await expect(page.getByRole('link', { name: 'GitHub repository' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'LinkedIn profile' })).toBeVisible();

	await start.click();

	// watch the playback as it runs; the observer must attach before the
	// opening all-pads cue, which only stays lit for half a second
	const round1 = await observePlayback(page, 1);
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
	await pad(page, first).click();
	const round2 = await observePlayback(page, 2);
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
	await start.click();
	await observePlayback(page, 1);

	// hermetic: in solo the only requests that ever leave localhost are the
	// LiorKBar banner image and the Vercel analytics script — a Pusher
	// connection (or any other surprise) fails this
	expect(
		[...externalHosts].filter(
			(h) => !h.endsWith('buymeacoffee.com') && !h.endsWith('vercel-scripts.com')
		)
	).toEqual([]);
});
