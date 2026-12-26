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

	// losing must stay a purely visual event: no error-level console
	// output and no uncaught page errors anywhere in the scenario
	const consoleErrors: string[] = [];
	const pageErrors: string[] = [];
	page.on('console', (msg) => {
		if (msg.type() === 'error') consoleErrors.push(msg.text());
	});
	page.on('pageerror', (err) => pageErrors.push(String(err)));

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

	// the incomplete track is the pinned dark token, not the pale gray
	// it replaced (that gray was barely distinguishable from the
	// device surround); the degree asserts above pin where the
	// completed portion ends, this pins what the remaining track is
	// coloured
	await expect(ring).toHaveAttribute('style', /#6b605c 180deg 360deg/);
	await expect(ring).not.toHaveAttribute('style', /gainsboro/);

	// a wrong second pad fails the game and raises the Fail alert in the
	// error palette (red background and text), not the green success colours;
	// the close icon is included because it renders via fill-current, so both
	// its computed colour and fill are asserted against the darker red-600
	// shade that keeps the icon above the 3:1 non-text contrast minimum on
	// the red-100 background (the lighter red-500 measured ~2.96:1)
	await pad(page, otherColor(second)).click();
	const alert = page.locator('[role="alert"]');
	await expect(alert).toBeVisible();
	await expect(alert.locator('strong')).toHaveText('Fail');

	// occlusion guard: visibility alone does not prove the alert paints
	// on top — it once sat fully covered by the board with correct
	// rect and styles while every assert here passed, so the topmost
	// element at the alert's centre and at its title must resolve
	// inside the alert itself
	const occlusion = await alert.evaluate((el) => {
		const topAt = (target: Element) => {
			const r = target.getBoundingClientRect();
			const hit = document.elementFromPoint(
				r.x + r.width / 2,
				r.y + r.height / 2
			);
			return hit !== null && hit.closest('[role="alert"]') === el;
		};
		return {
			centre: topAt(el),
			title: topAt(el.querySelector('strong')!),
		};
	});
	expect(occlusion).toEqual({ centre: true, title: true });
	const palette = await alert.evaluate((el) => {
		const cs = getComputedStyle(el);
		const icon = el.querySelector('button[aria-label="Close"] svg')!;
		const iconCs = getComputedStyle(icon);
		return {
			backgroundColor: cs.backgroundColor,
			color: cs.color,
			borderColor: cs.borderColor,
			closeIconColor: iconCs.color,
			closeIconFill: iconCs.fill,
		};
	});
	expect(palette).toEqual({
		backgroundColor: 'rgb(253, 232, 232)',
		color: 'rgb(200, 30, 30)',
		borderColor: 'rgb(249, 128, 128)',
		closeIconColor: 'rgb(224, 36, 36)',
		closeIconFill: 'rgb(224, 36, 36)',
	});

	// the Fail alert persists past the old 4s auto-hide (whose fade-out
	// finished by ~4.4s) and stays until dismissed by hand via its close
	// button (the inner svg also carries role="button", so match the
	// button element by tag)
	await page.waitForTimeout(5000);
	await expect(alert).toBeVisible();
	await alert.locator('button').click();
	await expect(alert).toBeHidden();
	await expect(start).toBeVisible();

	// restart plays a fresh random round
	await observePlayback(page, 1, () => start.click());

	// hermetic: in solo the only traffic that ever leaves localhost is the
	// LiorKBar banner image, over HTTP(S) or WebSocket — a Pusher
	// connection (or any other surprise) fails this
	expect(
		[...externalHosts].filter((h) => !h.endsWith('buymeacoffee.com'))
	).toEqual([]);

	// no error-level console output or uncaught page errors surfaced
	// from the Fail alert or anywhere else in the scenario
	expect(consoleErrors).toEqual([]);
	expect(pageErrors).toEqual([]);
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
