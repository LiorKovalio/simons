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

async function duelPages(
	page: Page,
	options: { inviteIdsA?: string[]; inviteIdsB?: string[] } = {}
): Promise<{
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
	for (const [p, errors, ids] of [
		[page, errorsA, options.inviteIdsA],
		[B, errorsB, options.inviteIdsB],
	] as Array<[Page, string[], string[] | undefined]>) {
		p.on('pageerror', (err) => errors.push(String(err)));
		await p.route(/\/\.vite\/deps\/pusher-js\.js/, (route) =>
			route.fulfill({ path: 'e2e/fakes/pusherFake.js', contentType: 'application/javascript' })
		);
		await p.addInitScript((name) => {
			(window as unknown as { __PUSHER_FAKE_BUS__: string }).__PUSHER_FAKE_BUS__ = name;
		}, bus);
		if (ids) {
			await p.addInitScript((list) => {
				const original = crypto.randomUUID.bind(crypto);
				let calls = 0;
				crypto.randomUUID = () => {
					calls++;
					// draw 1 is the per-connection identity (kept real);
					// inviteId/gameId draws follow and are overridden
					if (calls === 1) {
						return original();
					}
					const id = list[calls - 2];
					return (id ?? original()) as `${string}-${string}-${string}-${string}-${string}`;
				};
			}, ids.slice());
		}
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
	// the fake deletes unsubscribed channels but tracks the latest game
	return page.evaluate(() => {
		const f = (window as unknown as { __pusherFake: { __latestGame: string } }).__pusherFake;
		return f.__latestGame;
	});
}

async function unsubscribeCount(page: Page, game: string): Promise<number> {
	return page.evaluate((name) => {
		const f = (window as unknown as { __pusherFake: { __unsubscribed: string[] } })
			.__pusherFake;
		return f.__unsubscribed.filter((n) => n === name).length;
	}, game);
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

async function joinMatchMembership(A: Page, B: Page, later: Page) {
	const idA = await fakeIdentity(A);
	const idB = await fakeIdentity(B);
	const game = await latestGameChannel(A);
	expect(game).toBeTruthy();
	expect(await latestGameChannel(B)).toBe(game);
	const earlier = later === A ? B : A;
	const earlierId = earlier === A ? idA : idB;
	const laterId = later === A ? idA : idB;
	// earlier subscriber: succeeds alone, then sees later joins via member_added
	await fakeCall(earlier, '__succeed', game);
	await fakeCall(earlier, '__join', game, { id: laterId.id, info: { name: laterId.name } });
	// later subscriber (real pusher-js order): snapshot with the earlier
	// member already present, then subscription_succeeded — the snapshot
	// path is what must start this side's duel
	await fakeCall(later, '__snapshot', game, [
		{ id: laterId.id, info: { name: laterId.name } },
		{ id: earlierId.id, info: { name: earlierId.name } },
	]);
	await fakeCall(later, '__succeed', game);
}

/** Connect both, cross-join the lobby roster, invite alice→bob, accept, join match. */
async function pairedGame(page: Page) {
	const pages = await duelPages(page);
	const { A, B } = pages;
	await connectDuel(A, 'alice');
	await connectDuel(B, 'bob');
	await settleRoster(A, B);
	await pairByInvite(A, B, 'bob');
	// A invited and joins first on accept receipt; B is the later subscriber
	await joinMatchMembership(A, B, B);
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

async function memberAddedCount(page: Page, game: string, memberId: string): Promise<number> {
	return page.evaluate(
		([name, id]) => {
			const f = (window as unknown as {
				__pusherFake: { __memberAddedCount: (n: string, i: string) => number };
			}).__pusherFake;
			return f.__memberAddedCount(name, id);
		},
		[game, memberId] as const
	);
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
	// B is the later subscriber: it learned A from the subscription
	// snapshot, never from a member_added event (the production order)
	const idA = await fakeIdentity(A);
	expect(await memberAddedCount(B, gameB, idA.id)).toBe(0);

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

// Deterministic invite ids [inviteId, gameId] per sender; the
// connection identity draw (first) stays a real UUID. smallerFirst:
// A's invite (0x0a…) beats B's (0x0b…); the second spec mirrors it.
const U = (hex: string) => `00000000-0000-4000-8000-${hex.padStart(12, '0')}` as const;

async function counterInviteRace(page: Page, smallerFirst: boolean) {
	const { A, B, errorsA, errorsB } = await duelPages(page, {
		inviteIdsA: smallerFirst ? [U('a2'), U('a3')] : [U('b2'), U('b3')],
		inviteIdsB: smallerFirst ? [U('b2'), U('b3')] : [U('a2'), U('a3')],
	});
	await connectDuel(A, 'alice');
	await connectDuel(B, 'bob');
	await settleRoster(A, B);

	// both send invites; each lands as pendingIncoming on the other side
	// before the counter-invite is sent (the sendInvite arm)
	await A.getByPlaceholder('opponent name:').fill('bob');
	await A.getByRole('button', { name: 'Invite', exact: true }).click();
	await B.getByPlaceholder('opponent name:').fill('alice');
	await B.getByRole('button', { name: 'Invite', exact: true }).click();

	const acceptOnA = A.getByRole('button', { name: 'Accept invite' });
	const acceptOnB = B.getByRole('button', { name: 'Accept invite' });
	if (smallerFirst) {
		// A's invite (0x0a…) is smaller: B adopts it, A keeps waiting.
		// B's counter-invite was reconciled away, so its alert must name
		// the winning incoming invite, not claim "Invite sent" (4s window)
		await expect(B.locator('[role="alert"] strong')).toHaveText('Duel invite', {
			timeout: 15_000,
		});
		await expect(acceptOnB).toBeVisible({ timeout: 15_000 });
		await expect(acceptOnA).toBeHidden({ timeout: 15_000 });
		await expect(A.locator('#sidebar1')).toContainText('Waiting for');
		await acceptOnB.click();
	} else {
		await expect(acceptOnA).toBeVisible({ timeout: 15_000 });
		await expect(acceptOnB).toBeHidden({ timeout: 15_000 });
		await expect(B.locator('#sidebar1')).toContainText('Waiting for');
		await acceptOnA.click();
	}
	await expect.poll(() => latestGameChannel(A), { timeout: 15_000 }).toBeTruthy();
	await expect.poll(() => latestGameChannel(B), { timeout: 15_000 }).toBeTruthy();
	expect(await latestGameChannel(A)).toBe(await latestGameChannel(B));

	const loser = smallerFirst ? B : A;
	await joinMatchMembership(A, B, loser);
	await resolveStarter(A, B);
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
}

test('duel counter-invite race (first invite wins): one game, same host, no deadlock', async ({ page }) => {
	await counterInviteRace(page, true);
});

test('duel counter-invite race (second invite wins): one game, same host, no deadlock', async ({ page }) => {
	await counterInviteRace(page, false);
});

test('duel crossing-invite race: both hold outgoing, smaller invite converges', async ({ page }) => {
	// A wins the tie-break (0x0a… < 0x0b…); both invites are parked on
	// the bus so each side receives while holding its own outgoing invite
	const { A, B, errorsA, errorsB } = await duelPages(page, {
		inviteIdsA: [U('a2'), U('a3')],
		inviteIdsB: [U('b2'), U('b3')],
	});
	await connectDuel(A, 'alice');
	await connectDuel(B, 'bob');
	await settleRoster(A, B);
	await fakeCall(A, '__holdBus', true);
	await fakeCall(B, '__holdBus', true);
	await A.getByPlaceholder('opponent name:').fill('bob');
	await A.getByRole('button', { name: 'Invite', exact: true }).click();
	await B.getByPlaceholder('opponent name:').fill('alice');
	await B.getByRole('button', { name: 'Invite', exact: true }).click();
	await fakeCall(A, '__releaseBus');
	await fakeCall(B, '__releaseBus');

	// B (holder of the larger outgoing invite) adopts A's; A keeps waiting
	const acceptOnB = B.getByRole('button', { name: 'Accept invite' });
	await expect(acceptOnB).toBeVisible({ timeout: 15_000 });
	await expect(A.getByRole('button', { name: 'Accept invite' })).toBeHidden({
		timeout: 15_000,
	});
	await acceptOnB.click();
	await expect.poll(() => latestGameChannel(A), { timeout: 15_000 }).toBeTruthy();
	await expect.poll(() => latestGameChannel(B), { timeout: 15_000 }).toBeTruthy();
	await joinMatchMembership(A, B, B);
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
	const otherSent = await clickTriggers(other);
	expect(otherSent).toHaveLength(2);
	expect(otherSent.map((t) => [t.data.opt, t.delivered])).toEqual([
		['red', true],
		['green', true],
	]);

	// starter repeats the full sequence and lands on its extension turn
	await clickPad(starter, 'red');
	await clickPad(starter, 'green');
	await expectState(starter, 'WaitingForExtension');
	sent = await clickTriggers(starter);
	expect(sent.map((t) => [t.data.opt, t.delivered])).toEqual([
		['red', true],
		['red', true],
		['green', true],
	]);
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
	// starter invited, so it joined first; other is the later subscriber
	await joinMatchMembership(A, B, other);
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
	expect(await unsubscribeCount(starter, game)).toBe(1);
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel stale member_removed after decisive click: Fail alert survives, teardown once', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);
	await clickPad(starter, 'red');
	await expectState(other, 'WaitingForUser');
	await clickPad(other, 'blue');
	await expectState(other, 'Fail');
	const alert = other.locator('[role="alert"]');
	await expect(alert.locator('strong')).toHaveText('Fail');

	// teardown already unsubscribed the match channel exactly once
	const game = await latestGameChannel(other);
	expect(await unsubscribeCount(other, game)).toBe(1);

	// a stale member_removed into the dead channel (real transport can
	// no longer deliver it) must not re-teardown or overwrite Fail
	const starterId = (await fakeIdentity(starter)).id;
	await fakeCall(other, '__dispatchStale', game, 'pusher:member_removed', {
		id: starterId,
		info: { name: 'alice' },
	}, undefined);

	await expect(other.getByTestId('machine-state')).toHaveAttribute('data-state', 'Fail', {
		timeout: 10_000,
	});
	await expect(alert.locator('strong')).toHaveText('Fail');
	expect(await unsubscribeCount(other, game)).toBe(1);
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
});

test('duel unavailable then connected: reconnecting UI, reconcile unlocks; expiry aborts', async ({ page }) => {
	const { A, B, errorsA, errorsB } = await pairedGame(page);
	const { starter, other } = await resolveStarter(A, B);
	const game = await latestGameChannel(starter);
	const starterIdentity = await fakeIdentity(starter);
	const otherIdentity = await fakeIdentity(other);

	// drop while starter is thinking in WaitingForExtension
	await fakeCall(starter, '__setConnection', 'connected', 'unavailable');
	await expect(starter.locator('[role="alert"] strong')).toHaveText('Reconnecting', { timeout: 15_000 });
	await expect(pad(starter, 'red')).toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });

	// socket recovers but match not yet resubscribed: still locked
	await fakeCall(starter, '__setConnection', 'unavailable', 'connected');
	await expect(pad(starter, 'red')).toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });

	// resubscription snapshot already contains the opponent, then
	// subscription_succeeded fires: its grace-clear + reconcile path is
	// what unlocks (no member_added is involved in this ordering)
	await fakeCall(starter, '__snapshot', game, [
		{ id: starterIdentity.id, info: { name: starterIdentity.name } },
		{ id: otherIdentity.id, info: { name: otherIdentity.name } },
	]);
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

	// a third party's click never reaches either machine (wrong sender)
	for (const p of [starter, other]) {
		await fakeCall(p, '__dispatch', game, 'client-ioclicked', { opt: 'red' }, { user_id: 'mallory' });
	}
	await expectState(starter, 'WaitingForExtension');
	await expectState(other, 'WaitingForOpponent');

	// and actually joining the match channel ejects both sides out of it
	for (const p of [starter, other]) {
		await fakeCall(p, '__join', game, { id: 'mallory', info: { name: 'mallory' } });
	}
	await expectState(starter, 'Off');
	await expectState(other, 'Off');
	await expect(starter.locator('[role="alert"] strong')).toHaveText('Duel ended', { timeout: 15_000 });
	await expect(other.locator('[role="alert"] strong')).toHaveText('Duel ended', { timeout: 15_000 });
	expect(errorsA).toEqual([]);
	expect(errorsB).toEqual([]);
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
