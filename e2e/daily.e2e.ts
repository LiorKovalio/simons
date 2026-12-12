import { expect, test } from '@playwright/test';
import { observePlayback, openGame, otherColor, pad, type PadColor } from './game';

const OPTS: PadColor[] = ['red', 'green', 'yellow', 'blue'];

test('daily 5: plays the /api/daily sequence, fails, restarts in regular', async ({
	page,
	request,
}) => {
	await openGame(page);
	await page.locator('button:has(svg[data-testid="icon-settings"])').click();
	await expect(page.getByRole('button', { name: 'Daily 5' })).toBeVisible();

	// warm the endpoint so the page's own fetch is not its first (slow) hit
	const warm = await request.post('/api/daily', { data: { opts: OPTS, size: 5 } });
	expect(warm.ok()).toBeTruthy();

	// selecting Daily 5 wires the fetched sequence into the machine via
	// SetSequence; wait for the page's own fetch before starting the game
	const pageFetch = page.waitForResponse(
		(r) => r.url().endsWith('/api/daily') && r.request().method() === 'POST'
	);
	await page.getByRole('button', { name: 'Daily 5' }).click();
	await expect(page.getByRole('button', { name: 'Daily 5' })).toHaveClass(
		/selectedGameMode/
	);
	const { sequence } = await (await pageFetch).json();
	expect(sequence).toHaveLength(5);

	const daily = sequence as PadColor[];

	await page.locator('#sidebar1').getByRole('button', { name: 'Close' }).click();
	await expect(page.locator('#sidebar1')).toBeHidden();

	expect(
		await observePlayback(page, 1, () => page.locator('button.start').click())
	).toEqual([daily[0]]);

	// the predefined sequence replays from the start and grows by one
	expect(
		await observePlayback(page, 2, () => pad(page, daily[0]).click())
	).toEqual([daily[0], daily[1]]);

	// a third matching round: a random regression would have to match all
	// three pads by chance (p = 1/64) to false-green here. Replay both pads
	// of round two — the first click only records input; the second
	// completes the round and triggers the round-three playback.
	await pad(page, daily[0]).click();
	expect(
		await observePlayback(page, 3, () => pad(page, daily[1]).click())
	).toEqual([daily[0], daily[1], daily[2]]);

	// a wrong pad fails the daily game
	await pad(page, otherColor(daily[0])).click();
	const alert = page.locator('[role="alert"]');
	await expect(alert).toBeVisible();
	await expect(alert.locator('strong')).toHaveText('Fail');

	// this alert is dismissed by hand via its close button (the inner svg
	// also carries role="button", so match the button element by tag)
	await alert.locator('button').click();
	await expect(alert).toBeHidden();

	// a daily fail resets the page to Regular, so restarting plays a fresh
	// random round
	await observePlayback(page, 1, () => page.locator('button.start').click());

	await page.locator('button:has(svg[data-testid="icon-settings"])').click();
	await expect(page.getByRole('button', { name: 'Regular' })).toHaveClass(
		/selectedGameMode/
	);
	await expect(page.getByRole('button', { name: 'Daily 5' })).not.toHaveClass(
		/selectedGameMode/
	);
});
