import { describe, it, expect } from 'vitest';
import {
	compareUserIds,
	connectionDecision,
	duelEndDecision,
	hasUnexpectedMember,
	inviteDisplayName,
	opponentFromInvite,
	resubscribeAbsenceDecision,
	parseInvite,
	parseInviteReply,
	parseRemoteClick,
	pairRoles,
	removeMember,
	resolveDisplayName,
	rosterFromSnapshot,
	shouldEndOnResubscribe,
	upsertMember,
	winningInvite,
	type Invite,
	type LobbyMember,
} from './duelProtocol';

const me: LobbyMember = { userId: 'me-1', name: 'alice' };
const bob: LobbyMember = { userId: 'bob-1', name: 'bob' };
const bob2: LobbyMember = { userId: 'bob-2', name: 'bob' };
const roster = [me, bob, bob2];

const invite = (over: Partial<Invite> = {}): Invite => ({
	inviteId: 'inv-a',
	gameId: 'game-1',
	fromUserId: 'bob-1',
	toUserId: 'me-1',
	fromName: 'bob',
	...over,
});

describe('pairRoles', () => {
	it('the lexicographically smaller user_id moves first, from both sides', () => {
		expect(pairRoles('aaa', 'bbb')).toEqual({ myTurn: true, opponentUserId: 'bbb' });
		expect(pairRoles('bbb', 'aaa')).toEqual({ myTurn: false, opponentUserId: 'aaa' });
		expect(compareUserIds('aaa', 'bbb')).toBeLessThan(0);
		expect(compareUserIds('bbb', 'aaa')).toBeGreaterThan(0);
		expect(compareUserIds('aaa', 'aaa')).toBe(0);
	});
});

describe('winningInvite', () => {
	it('the smaller inviteId wins simultaneous cross-invites, either order', () => {
		const a = invite({ inviteId: 'inv-a' });
		const b = invite({ inviteId: 'inv-b' });
		expect(winningInvite(a, b)).toBe(a);
		expect(winningInvite(b, a)).toBe(a);
	});
});

describe('resolveDisplayName', () => {
	it('resolves an exact unique name, never pairing with self', () => {
		expect(resolveDisplayName(roster, 'alice', 'me-1')).toEqual({ kind: 'none' });
		expect(resolveDisplayName(roster, 'bob', 'me-1').kind).toBe('ambiguous');
		expect(resolveDisplayName([me, bob], 'bob', 'me-1')).toEqual({ kind: 'one', member: bob });
		expect(resolveDisplayName(roster, 'carol', 'me-1')).toEqual({ kind: 'none' });
	});

	it('returns ambiguous matches in deterministic userId order', () => {
		const shuffled = [bob2, me, bob];
		const resolved = resolveDisplayName(shuffled, 'bob', 'me-1');
		expect(resolved.kind).toBe('ambiguous');
		if (resolved.kind === 'ambiguous') {
			expect(resolved.matches.map((m) => m.userId)).toEqual(['bob-1', 'bob-2']);
		}
	});
});

describe('parseInvite', () => {
	it('accepts an invite addressed to me from the authenticated sender', () => {
		expect(parseInvite(invite(), { user_id: 'bob-1' }, 'me-1')).toEqual(invite());
	});

	it('rejects forged senders, invites for others, self-invites, and malformed payloads', () => {
		expect(parseInvite(invite(), { user_id: 'mallory' }, 'me-1')).toBeNull();
		expect(parseInvite(invite({ toUserId: 'someone-else' }), { user_id: 'bob-1' }, 'me-1')).toBeNull();
		expect(
			parseInvite(invite({ fromUserId: 'me-1', toUserId: 'me-1' }), { user_id: 'me-1' }, 'me-1')
		).toBeNull();
		expect(parseInvite({ inviteId: 'x' }, { user_id: 'bob-1' }, 'me-1')).toBeNull();
		expect(parseInvite(null, { user_id: 'bob-1' }, 'me-1')).toBeNull();
		expect(parseInvite(invite(), undefined, 'me-1')).toBeNull();
	});
});

describe('parseInviteReply', () => {
	it('accepts only the expected invite from the expected sender', () => {
		const data = { inviteId: 'inv-a', gameId: 'game-1' };
		expect(parseInviteReply(data, { user_id: 'bob-1' }, 'inv-a', 'bob-1')).toBe(true);
		expect(parseInviteReply(data, { user_id: 'mallory' }, 'inv-a', 'bob-1')).toBe(false);
		expect(parseInviteReply({ inviteId: 'inv-b' }, { user_id: 'bob-1' }, 'inv-a', 'bob-1')).toBe(false);
		expect(parseInviteReply(null, { user_id: 'bob-1' }, 'inv-a', 'bob-1')).toBe(false);
	});
});

describe('parseRemoteClick', () => {
	it('accepts a known opt from the opponent and rejects everything else', () => {
		const opts = ['red', 'green', 'yellow', 'blue'];
		expect(parseRemoteClick({ opt: 'red' }, opts, { user_id: 'bob-1' }, 'bob-1')).toBe('red');
		expect(parseRemoteClick({ opt: 'bogus' }, opts, { user_id: 'bob-1' }, 'bob-1')).toBeNull();
		expect(parseRemoteClick({ opt: 'red' }, opts, { user_id: 'mallory' }, 'bob-1')).toBeNull();
		expect(parseRemoteClick(null, opts, { user_id: 'bob-1' }, 'bob-1')).toBeNull();
	});
});

describe('roster reconciliation', () => {
	it('upserts by user_id, removes by user_id, and dedupes snapshots', () => {
		const renamed: LobbyMember = { userId: 'bob-1', name: 'bobby' };
		expect(upsertMember(roster, renamed)).toEqual([me, bob2, renamed]);
		expect(removeMember(roster, 'bob-1')).toEqual([me, bob2]);
		expect(rosterFromSnapshot([bob, renamed, bob2, { userId: '', name: 'ghost' }])).toEqual([
			renamed,
			bob2,
		]);
	});
});

describe('duelEndDecision', () => {
	it('aborts active and off states, alerting only for disconnect-style reasons', () => {
		expect(duelEndDecision('WaitingForOpponent', 'opponent-left')).toEqual({
			abort: true,
			showAlert: true,
		});
		expect(duelEndDecision('WaitingForUser', 'connection-lost')).toEqual({
			abort: true,
			showAlert: true,
		});
		expect(duelEndDecision('WaitingForExtension', 'opponent-ended')).toEqual({
			abort: true,
			showAlert: false,
		});
		expect(duelEndDecision('Off', 'opponent-left')).toEqual({ abort: true, showAlert: true });
		expect(duelEndDecision('Off', 'pairing-timeout')).toEqual({ abort: true, showAlert: true });
	});

	it('never aborts or re-alerts a terminal Win/Fail (endgame wins over disconnect)', () => {
		expect(duelEndDecision('Win', 'opponent-left')).toEqual({ abort: false, showAlert: false });
		expect(duelEndDecision('Fail', 'connection-lost')).toEqual({ abort: false, showAlert: false });
		expect(duelEndDecision('Win', 'self-ended')).toEqual({ abort: false, showAlert: false });
	});
});

describe('connectionDecision', () => {
	it('treats connected->connecting as transient, unavailable as reconnecting', () => {
		expect(connectionDecision('connecting', 'connected')).toBe('ok');
		expect(connectionDecision('connected', 'connecting')).toBe('reconnecting');
		expect(connectionDecision('connecting', 'connecting')).toBe('ignore');
		// unavailable is emitted during pusher-js auto-retry: grace, not terminal
		expect(connectionDecision('connected', 'unavailable')).toBe('reconnecting');
		expect(connectionDecision('connecting', 'unavailable')).toBe('reconnecting');
		expect(connectionDecision('connected', 'failed')).toBe('lost');
		expect(connectionDecision('connected', 'disconnected')).toBe('lost');
	});
});

describe('shouldEndOnResubscribe', () => {
	it('ends when a previously seen opponent is absent from the fresh snapshot', () => {
		expect(
			shouldEndOnResubscribe({ expectedOpponentId: 'bob-1', opponentSeen: true, members: [me] })
		).toBe(true);
		expect(
			shouldEndOnResubscribe({
				expectedOpponentId: 'bob-1',
				opponentSeen: true,
				members: [me, bob],
			})
		).toBe(false);
	});

	it('never ends a first joiner waiting alone, or without an expected opponent', () => {
		expect(
			shouldEndOnResubscribe({ expectedOpponentId: 'bob-1', opponentSeen: false, members: [me] })
		).toBe(false);
		expect(
			shouldEndOnResubscribe({ expectedOpponentId: null, opponentSeen: true, members: [me] })
		).toBe(false);
	});
});

describe('opponentFromInvite', () => {
	it('derives the other party from either side of the invite', () => {
		expect(opponentFromInvite(invite(), 'me-1')).toBe('bob-1');
		expect(
			opponentFromInvite(invite({ fromUserId: 'me-1', toUserId: 'bob-1' }), 'me-1')
		).toBe('bob-1');
		expect(opponentFromInvite(invite(), 'unrelated')).toBeNull();
	});
});

describe('hasUnexpectedMember', () => {
	it('flags anyone who is neither me nor the expected opponent', () => {
		expect(hasUnexpectedMember([me, bob], 'me-1', 'bob-1')).toBe(false);
		expect(hasUnexpectedMember([me], 'me-1', 'bob-1')).toBe(false);
		expect(hasUnexpectedMember([me, bob, bob2], 'me-1', 'bob-1')).toBe(true);
		expect(hasUnexpectedMember([me, bob2], 'me-1', 'bob-1')).toBe(true);
	});
});

describe('inviteDisplayName', () => {
	it('prefers the authenticated roster name over the payload name', () => {
		const spoofed = invite({ fromName: 'mallory' });
		expect(inviteDisplayName(roster, spoofed)).toBe('bob');
		// without a roster entry the forgeable payload name is never used
		expect(inviteDisplayName([me], spoofed)).toBe('player·ob-1');
	});
});

describe('resubscribeAbsenceDecision', () => {
	const base = { expectedOpponentId: 'bob-1', opponentSeen: true };
	it('re-arms grace on absence, ends at expiry, clears when present again', () => {
		expect(resubscribeAbsenceDecision({ ...base, members: [me], graceExpired: false })).toBe(
			'rearm'
		);
		expect(resubscribeAbsenceDecision({ ...base, members: [me], graceExpired: true })).toBe(
			'end'
		);
		expect(
			resubscribeAbsenceDecision({ ...base, members: [me, bob], graceExpired: false })
		).toBe('clear');
		expect(resubscribeAbsenceDecision({ ...base, members: [me, bob], graceExpired: true })).toBe(
			'clear'
		);
	});

	it('leaves a first joiner alone outside the grace machinery', () => {
		expect(
			resubscribeAbsenceDecision({
				expectedOpponentId: 'bob-1',
				opponentSeen: false,
				members: [me],
				graceExpired: true,
			})
		).toBe('ok');
	});
});
