import { expect, test, type Page } from '@playwright/test';
import { openGame, pad, type PadColor } from './game';

// Duel browser coverage against a stubbed pusher-js (e2e/fakes/pusherFake.js),
// served in place of the Vite dep via page.route. One browser context, two
// pages sharing a BroadcastChannel bus (see the fake). Membership and
// connection state are told to each page explicitly; assertions poll
// machine state / alerts, never fixed sleeps (the app's own 500ms pad
// timings are waited out through expect polls on state).

const LOBBY = 'presence-duel-lobby';

let extraPage: Page | null = null;
test.afterEach(async () => {
	await extraPage?.close().catch(() => {});
	extraPage = null;
});

async function duelPages(page: Page): Promise<{
	A: Page;
	B: Page;
	errorsA: string[];
	errorsB: string[];
}> {
	const B = await page.context().newPage();
	extraPage = B;
	const bus = `duel-fake-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
	const errorsA: string[] = [];
	const errorsB: string[] = [];
	for (const [p, errors] of [
		[page, errorsA],
		[B, errorsB],
	] as Array<[Page, string[]]>) {
		p.on('pageerror', (err) => errors.push(String(err)));
		await p.route(/\/\.vite\/deps\/pusher-js\.js/, (route) =>
			route.fulfill({ path: 'e2e/fakes/pusherFake.js', contentType: 'application/javascript' })
		);
		await p.addInitScript((name) => {
			(window as unknown as { __PUSHER_FAKE_BUS__: string }).__PUSHER_FAKE_BUS__ = name;
		}, bus);
	}
	return { A: page, B, errorsA, errorsB };
}

async function fake(page: Page) {
	return page.evaluate(() => (window as unknown as { __pusherFake: unknown }).__pusherFake);
}

async function fakeIdentity(page: Page): Promise<{ id: string; name: string }> {
	return page.evaluate(() => {
		const f = (window as unknown as { __pusherFake: { userId: string; userName: string } })
			.__pusherFake;
		return { id: f.userId, name: f.userName };
	});
}

async function fakeCall(page: Page, method: string, ...args: unknown[]): Promise<unknown> {
	return page.evaluate(
		([m, a]) => {
			const f = (window as unknown as { __pusherFake: Record<string, (...x: unknown[]) => unknown> })
				.__pusherFake;
			return f[m](...(a as unknown[]));
		},
		[method, args] as const
	);
}

async function latestGameChannel(page: Page): Promise<string> {
	// the fake retains unsubscribed channels, so the current game is the
	// most recently created match channel (insertion order)
	return page.evaluate(() => {
		const f = (window as unknown as { __pusherFake: { channels: Map<string, unknown> } })
			.__pusherFake;
		const games = [...f.channels.keys()].filter((k) => k.startsWith('presence-game-'));
		return games[games.length - 1] ?? '';
	});
}

async function clickTriggers(page: Page): Promise<Array<{ event: string; data: { opt?: string }; delivered: boolean }>> {
	return page.evaluate(() => {
		const f = (window as unknown as {
			__pusherFake: { __triggers: Array<{ event: string; data: { opt?: string }; delivered: boolean }> };
		}).__pusherFake;
		return f.__triggers.filter((t) => t.event === 'client-ioclicked');
	});
}

async function connectDuel(page: Page, name: string) {
	await openGame(page);
	await page.locator('button:has(svg[data-testid="icon-settings"])').click();
	await page.getByRole('button', { name: 'Duel', exact: true }).click();
	await page.getByPlaceholder('username:').fill(name);
	await page.getByRole('button', { name: 'Connect', exact: true }).click();
	// the route interception must have swapped in the fake
	await expect
		.poll(() => fake(page), { timeout: 10_000 })
		.toBeTruthy();
	await fakeCall(page, '__succeed', LOBBY);
	await expect(page.getByTestId('machine-state')).toHaveAttribute('data-connection', 'ready', {
		timeout: 15_000,
	});
}

async function settleRoster(A: Page, B: Page) {
	const idA = await fakeIdentity(A);
	const idB = await fakeIdentity(B);
	await fakeCall(A, '__join', LOBBY, { id: idB.id, info: { name: idB.name } });
	await fakeCall(B, '__join', LOBBY, { id: idA.id, info: { name: idA.name } });
}

async function closeDrawer(page: Page) {
	const close = page.locator('#sidebar1').getByRole('button', { name: 'Close' });
	if (await close.isVisible().catch(() => false)) {
		await close.click();
		await expect(page.locator('#sidebar1')).toBeHidden();
	}
}

async function openDrawer(page: Page) {
	if (!(await page.locator('#sidebar1').isVisible().catch(() => false))) {
		await page.locator('button:has(svg[data-testid="icon-settings"])').click();
	}
}

async function expectState(page: Page, state: string) {
	await expect(page.getByTestId('machine-state')).toHaveAttribute('data-state', state, {
		timeout: 20_000,
	});
}

async function expectPadEnabled(page: Page, color: PadColor = 'red') {
	await expect(pad(page, color)).toHaveAttribute('aria-disabled', 'false', { timeout: 20_000 });
}

async function clickPad(page: Page, color: PadColor) {
	await closeDrawer(page);
	await expectPadEnabled(page, color);
	await pad(page, color).click({ timeout: 15_000 });
}

async function joinMatchMembership(A: Page, B: Page) {
	const idA = await fakeIdentity(A);
	const idB = await fakeIdentity(B);
	const gameA = await latestGameChannel(A);
	const gameB = await latestGameChannel(B);
	expect(gameA).toBeTruthy();
	expect(gameB).toBe(gameA);
	await fakeCall(A, '__join', gameA, { id: idB.id, info: { name: idB.name } });
	await fakeCall(A, '__succeed', gameA);
	await fakeCall(B, '__join', gameB, { id: idA.id, info: { name: idA.name } });
	await fakeCall(B, '__succeed', gameB);
}

/** Connect both, cross-join the lobby roster, invite alice→bob, accept, join match. */
async function pairedGame(page: Page) {
	const pages = await duelPages(page);
	const { A, B } = pages;
	await connectDuel(A, 'alice');
	await connectDuel(B, 'bob');
	await settleRoster(A, B);
	await pairByInvite(A, B, 'bob');
	await joinMatchMembership(A, B);
	await closeDrawer(A);
	await closeDrawer(B);
	return pages;
}

async function pairByInvite(inviter: Page, invitee: Page, targetName: string) {
	await openDrawer(inviter);
	await inviter.getByPlaceholder('opponent name:').fill(targetName);
	await inviter.getByRole('button', { name: 'Invite', exact: true }).click();
	await openDrawer(invitee);
	await expect(invitee.getByRole('button', { name: 'Accept invite' })).toBeVisible({
		timeout: 15_000,
	});
	await invitee.getByRole('button', { name: 'Accept invite' }).click();
	await expect.poll(() => latestGameChannel(inviter), { timeout: 15_000 }).toBeTruthy();
	await expect.poll(() => latestGameChannel(invitee), { timeout: 15_000 }).toBeTruthy();
}

async function resolveStarter(A: Page, B: Page): Promise<{ starter: Page; other: Page }> {
	const deadline = Date.now() + 20_000;
	while (Date.now() < deadline) {
		const [sa, sb] = await Promise.all([
			A.getByTestId('machine-state').getAttribute('data-state'),
			B.getByTestId('machine-state').getAttribute('data-state'),
		]);
		if (sa === 'WaitingForExtension' && sb === 'WaitingForOpponent') return { starter: A, other: B };
		if (sb === 'WaitingForExtension' && sa === 'WaitingForOpponent') return { starter: B, other: A };
		await B.waitForTimeout(200);
	}
	throw new Error('roles did not converge to one WaitingForExtension / one WaitingForOpponent');
}

test('duel happy path: invite pairs one game, host acts and joiner is locked', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);

	// exactly one shared game channel on both sides
	const gameA = await latestGameChannel(A);
	const gameB = await latestGameChannel(B);
	expect(gameA).toBeTruthy();
	expect(gameB).toBe(gameA);

	// host (starter) may act, joiner is locked out of the pads
	await expectPadEnabled(starter, 'red');
	await expect(pad(other, 'red')).toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });

	// one known challenge: starter extends with red, joiner plays it back
	await clickPad(starter, 'red');
	await expectState(other, 'WaitingForUser');
	await expect(other.getByTestId('machine-state')).toContainText('red');
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel simultaneous challenge race: one game, same host, no deadlock', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await duelPages(page);
	await connectDuel(A, 'alice');
	await connectDuel(B, 'bob');
	await settleRoster(A, B);

	// both invite each other before either accepts
	await A.getByPlaceholder('opponent name:').fill('bob');
	await A.getByRole('button', { name: 'Invite', exact: true }).click();
	await B.getByPlaceholder('opponent name:').fill('alice');
	await B.getByRole('button', { name: 'Invite', exact: true }).click();

	// exactly one side adopts the other's invite (smaller inviteId wins);
	// the other keeps its outgoing invite and shows the waiting state
	const deadline = Date.now() + 15_000;
	let loser: Page | null = null;
	let winner: Page | null = null;
	while (Date.now() < deadline && loser == null) {
		const aAccept = await A.getByRole('button', { name: 'Accept invite' }).isVisible().catch(() => false);
		const bAccept = await B.getByRole('button', { name: 'Accept invite' }).isVisible().catch(() => false);
		if (aAccept && !bAccept) { loser = A; winner = B; }
		else if (bAccept && !aAccept) { loser = B; winner = A; }
		else await A.waitForTimeout(200);
	}
	expect(loser, 'one side adopts the winning invite').not.toBeNull();
	await expect(winner!.locator('#sidebar1')).toContainText('Waiting for');

	await loser!.getByRole('button', { name: 'Accept invite' }).click();
	await expect.poll(() => latestGameChannel(A), { timeout: 15_000 }).toBeTruthy();
	await expect.poll(() => latestGameChannel(B), { timeout: 15_000 }).toBeTruthy();
	expect(await latestGameChannel(A)).toBe(await latestGameChannel(B));

	await joinMatchMembership(A, B);
	// same host both sides: exactly one WaitingForExtension, no deadlock
	// (the starter is decided by presence user_id order, independent of
	// which invite won the tie-break)
	await resolveStarter(A, B);
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel click relay regression: pad click triggers client-ioclicked once and alternates', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);

	// starter extends with red — the trigger call itself is the regression assert
	await clickPad(starter, 'red');
	await expectState(other, 'WaitingForUser');
	let sent = await clickTriggers(starter);
	expect(sent).toHaveLength(1);
	expect(sent[0].data.opt).toBe('red');
	expect(sent[0].delivered).toBe(true);

	// other repeats red (its own relay fires once), then closes with green
	await clickPad(other, 'red');
	await expectState(other, 'WaitingForExtension');
	await clickPad(other, 'green');
	await expectState(starter, 'WaitingForUser');
	expect(await clickTriggers(other)).toHaveLength(2);

	// starter repeats the full sequence and lands on its extension turn
	await clickPad(starter, 'red');
	await clickPad(starter, 'green');
	await expectState(starter, 'WaitingForExtension');
	sent = await clickTriggers(starter);
	expect(sent.map((t) => t.data.opt)).toEqual(['red', 'red', 'green']);
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel double-click on a pad sends exactly one client-ioclicked', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);
	await closeDrawer(starter);
	await expectPadEnabled(starter, 'red');
	// two synchronous click dispatches: the second must hit the sync lock
	await pad(starter, 'red').evaluate((el) => {
		el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	});
	await expectState(starter, 'WaitingForOpponent');
	await expectState(other, 'WaitingForUser');
	const sent = (await clickTriggers(starter)).filter((t) => t.delivered);
	expect(sent).toHaveLength(1);
	expect(sent[0].data.opt).toBe('red');
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel wrong click each direction: clicker fails, observer cleans up, start returns', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);

	// direction 1: joiner repeats the seed wrongly -> joiner Fail, starter resets
	await clickPad(starter, 'red');
	await expectState(other, 'WaitingForUser');
	await clickPad(other, 'blue');
	await expectState(other, 'Fail');
	await expect(other.locator('button.start')).toBeVisible({ timeout: 15_000 });
	// the observer wins outright: the wrong relayed click lands in its
	// WaitingForOpponent fallback-to-Win transition
	await expectState(starter, 'Win');
	await expect(starter.locator('button.start')).toBeVisible({ timeout: 15_000 });

	// rematch (same starter by UUID order), direction 2: starter fails its repeat
	const starterName = starter === A ? 'alice' : 'bob';
	await pairByInvite(other, starter, starterName);
	await joinMatchMembership(A, B);
	await closeDrawer(A);
	await closeDrawer(B);
	await clickPad(starter, 'red');
	await expectState(other, 'WaitingForUser');
	await clickPad(other, 'red');
	await expectState(other, 'WaitingForExtension');
	await clickPad(other, 'green');
	await expectState(starter, 'WaitingForUser');
	await clickPad(starter, 'blue');
	await expectState(starter, 'Fail');
	await expectState(other, 'Win');
	await expect(other.locator('button.start')).toBeVisible({ timeout: 15_000 });
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel bogus remote clicks are ignored without pageerror, valid click still works', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);
	const game = await latestGameChannel(other);
	const cases: Array<[unknown, { user_id: string }]> = [
		[{ opt: 'purple' }, { user_id: 'opponent' }],
		[{}, { user_id: 'opponent' }],
		[null, { user_id: 'opponent' }],
		[{ opt: 'red' }, { user_id: 'mallory' }],
	];
	// fix the expected sender to the starter's real presence id
	const starterId = (await fakeIdentity(starter)).id;
	for (const [data, meta] of cases) {
		const metadata = meta.user_id === 'mallory' ? meta : { user_id: starterId };
		await fakeCall(other, '__dispatch', game, 'client-ioclicked', data, metadata);
		await expect(other.getByTestId('machine-state')).toHaveAttribute(
			'data-state',
			'WaitingForOpponent',
			{ timeout: 10_000 }
		);
	}
	expect(errorsB).toEqual([]);

	// a well-formed click from the real opponent still lands afterwards
	await clickPad(starter, 'red');
	await expectState(other, 'WaitingForUser');
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel member_removed mid-game: persistent alert, Off, Start visible, unsubscribe recorded', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);
	await clickPad(starter, 'red');
	await expectState(other, 'WaitingForUser');

	const game = await latestGameChannel(starter);
	const otherId = (await fakeIdentity(other)).id;
	await fakeCall(starter, '__leave', game, otherId);

	await expectState(starter, 'Off');
	const alert = starter.locator('[role="alert"]');
	await expect(alert).toBeVisible();
	await expect(alert.locator('strong')).toHaveText('Opponent left');
	await expect(starter.locator('button.start')).toBeVisible();
	const unsubscribed = await starter.evaluate(() => {
		const f = (window as unknown as { __pusherFake: { __unsubscribed: string[] } }).__pusherFake;
		return f.__unsubscribed;
	});
	expect(unsubscribed).toContain(game);
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel member_removed after decisive click: Fail alert survives, teardown once', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);
	await clickPad(starter, 'red');
	await expectState(other, 'WaitingForUser');
	await clickPad(other, 'blue');
	await expectState(other, 'Fail');
	const alert = other.locator('[role="alert"]');
	await expect(alert.locator('strong')).toHaveText('Fail');

	// a late in-flight member_removed for the opponent must not overwrite Fail
	const game = await latestGameChannel(other);
	const starterId = (await fakeIdentity(starter)).id;
	await fakeCall(other, '__dispatch', game, 'pusher:member_removed', {
		id: starterId,
		info: { name: 'alice' },
	}, undefined);

	await expect(other.getByTestId('machine-state')).toHaveAttribute('data-state', 'Fail', {
		timeout: 10_000,
	});
	await expect(alert.locator('strong')).toHaveText('Fail');
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel unavailable then connected: reconnecting UI, reconcile unlocks; expiry aborts', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);
	const game = await latestGameChannel(starter);
	const otherId = (await fakeIdentity(other)).id;

	// drop while starter is thinking in WaitingForExtension
	await fakeCall(starter, '__setConnection', 'connected', 'unavailable');
	await expect(starter.locator('[role="alert"] strong')).toHaveText('Reconnecting', { timeout: 15_000 });
	await expect(pad(starter, 'red')).toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });

	// socket recovers but match not yet resubscribed: still locked
	await fakeCall(starter, '__setConnection', 'unavailable', 'connected');
	await expect(pad(starter, 'red')).toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });

	// opponent re-present in snapshot + resubscription completes: reconcile unlocks
	await fakeCall(starter, '__join', game, { id: otherId, info: { name: 'bob' } });
	await fakeCall(starter, '__succeed', game);
	await expectPadEnabled(starter, 'red');
	await expectState(starter, 'WaitingForExtension');

	// a second outage that never recovers ends the duel at grace expiry
	// (the spec timeout budget absorbs the 25s grace)
	await fakeCall(starter, '__setConnection', 'connected', 'unavailable');
	await expect(starter.getByTestId('machine-state')).toHaveAttribute('data-state', 'Off', {
		timeout: 60_000,
	});
	await expect(starter.locator('[role="alert"] strong')).toHaveText('Connection lost', {
		timeout: 60_000,
	});
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel handshake host disappears: pairing timeout error and Start restored', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await duelPages(page);
	await connectDuel(A, 'alice');
	await connectDuel(B, 'bob');
	await settleRoster(A, B);
	// invite + accept joins both match channels, but membership is never
	// driven, so the 15s pending-match timer is the only exit
	await pairByInvite(A, B, 'bob');
	await expect(A.locator('[role="alert"] strong')).toHaveText("Opponent didn't join", {
		timeout: 40_000,
	});
	await expectState(A, 'Off');
	await closeDrawer(A);
	await expect(A.locator('button.start')).toBeVisible();
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel third member events are ignored and the intruder ejects the match', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);
	const game = await latestGameChannel(starter);

	// a third party's click never reaches the machine (wrong sender)
	await fakeCall(starter, '__dispatch', game, 'client-ioclicked', { opt: 'red' }, { user_id: 'mallory' });
	await expectState(starter, 'WaitingForExtension');

	// and actually joining the match channel ejects everyone out of it
	await fakeCall(starter, '__join', game, { id: 'mallory', info: { name: 'mallory' } });
	await expectState(starter, 'Off');
	await expect(starter.locator('[role="alert"] strong')).toHaveText('Duel ended', { timeout: 15_000 });
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
	void other;
});

test('duel auth failure surfaces an error and re-enables Connect', async ({ page }) => {
	const { A, errorsA } = await duelPages(page);
	await openGame(A);
	await A.locator('button:has(svg[data-testid="icon-settings"])').click();
	await A.getByRole('button', { name: 'Duel', exact: true }).click();
	await A.getByPlaceholder('username:').fill('alice');
	await A.getByRole('button', { name: 'Connect', exact: true }).click();
	await expect.poll(() => fake(A), { timeout: 10_000 }).toBeTruthy();
	// pusher-js surfaces an auth 400 as a subscription_error on the channel
	await fakeCall(A, '__fail', LOBBY, 400);
	await expect(A.locator('[role="alert"] strong')).toHaveText('Error', { timeout: 15_000 });
	const reconnect = A.getByRole('button', { name: 'Reconnect', exact: true });
	await expect(reconnect).toBeVisible();
	await expect(reconnect).toBeEnabled();
	expect(errorsA).toEqual([]);
});
