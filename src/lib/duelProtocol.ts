// Pure duel transport decisions: no Svelte or Pusher imports, so every
// rule here is unit-tested directly instead of through two browsers.
import { isRecord, validateClientClick } from './clientEvents';

export interface LobbyMember {
	userId: string;
	name: string;
}

export interface Invite {
	inviteId: string;
	gameId: string;
	fromUserId: string;
	toUserId: string;
	fromName: string;
}

export type NameResolution =
	| { kind: 'one'; member: LobbyMember }
	| { kind: 'ambiguous'; matches: LobbyMember[] }
	| { kind: 'none' };

export type DuelEndReason =
	| 'opponent-left'
	| 'connection-lost'
	| 'opponent-ended'
	| 'self-ended'
	| 'pairing-timeout';

export type ConnectionDecision = 'ok' | 'reconnecting' | 'lost' | 'ignore';

export function compareUserIds(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/** Roles come from the authenticated presence ids, never from a payload. */
export function pairRoles(
	myUserId: string,
	opponentUserId: string
): { myTurn: boolean; opponentUserId: string } {
	return { myTurn: compareUserIds(myUserId, opponentUserId) < 0, opponentUserId };
}

export function winningInvite(a: Invite, b: Invite): Invite {
	return compareUserIds(a.inviteId, b.inviteId) <= 0 ? a : b;
}

export function resolveDisplayName(
	roster: LobbyMember[],
	name: string,
	myUserId: string
): NameResolution {
	const matches = roster
		.filter((m) => m.userId !== myUserId && m.name === name)
		.sort((x, y) => compareUserIds(x.userId, y.userId));
	if (matches.length === 0) {
		return { kind: 'none' };
	}
	if (matches.length === 1) {
		return { kind: 'one', member: matches[0] };
	}
	return { kind: 'ambiguous', matches };
}

function nonEmptyString(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Parse a lobby invite. Presence metadata proves the sender, so a forged
 * `fromUserId` in the payload cannot impersonate another lobby member.
 */
export function parseInvite(data: unknown, metadata: unknown, myUserId: string): Invite | null {
	if (!isRecord(data) || !isRecord(metadata)) {
		return null;
	}
	const inviteId = nonEmptyString(data.inviteId);
	const gameId = nonEmptyString(data.gameId);
	const fromUserId = nonEmptyString(data.fromUserId);
	const toUserId = nonEmptyString(data.toUserId);
	const fromName = nonEmptyString(data.fromName);
	if (!inviteId || !gameId || !fromUserId || !toUserId || !fromName) {
		return null;
	}
	if (metadata.user_id !== fromUserId || toUserId !== myUserId || fromUserId === myUserId) {
		return null;
	}
	return { inviteId, gameId, fromUserId, toUserId, fromName };
}

/** Parse an invite accept/decline reply for one specific pending invite. */
export function parseInviteReply(
	data: unknown,
	metadata: unknown,
	expectedInviteId: string,
	expectedSenderUserId: string
): boolean {
	return (
		isRecord(data) &&
		data.inviteId === expectedInviteId &&
		isRecord(metadata) &&
		metadata.user_id === expectedSenderUserId
	);
}

export function parseRemoteClick(
	data: unknown,
	opts: readonly string[],
	metadata?: unknown,
	opponentUserId?: string
): string | null {
	return validateClientClick(data, opts, metadata, opponentUserId);
}

export function upsertMember(roster: LobbyMember[], member: LobbyMember): LobbyMember[] {
	return [...roster.filter((m) => m.userId !== member.userId), member];
}

export function removeMember(roster: LobbyMember[], userId: string): LobbyMember[] {
	return roster.filter((m) => m.userId !== userId);
}

/** A fresh presence snapshot wins over incremental adds/removes. */
export function rosterFromSnapshot(members: LobbyMember[]): LobbyMember[] {
	const byId = new Map<string, LobbyMember>();
	for (const m of members) {
		if (m.userId.length > 0) {
			byId.set(m.userId, m);
		}
	}
	return [...byId.values()];
}

/**
 * What ending a duel should do from a given machine state. Terminal
 * Win/Fail states already told the opponent and raised their alert, so
 * a late disconnect must not abort them or overwrite the result.
 */
export function duelEndDecision(
	stateValue: string,
	reason: DuelEndReason
): { abort: boolean; showAlert: boolean } {
	if (stateValue === 'Win' || stateValue === 'Fail') {
		return { abort: false, showAlert: false };
	}
	return {
		abort: true,
		showAlert:
			reason === 'opponent-left' ||
			reason === 'connection-lost' ||
			reason === 'pairing-timeout',
	};
}

export function connectionDecision(previous: string, current: string): ConnectionDecision {
	if (current === 'connected') {
		return 'ok';
	}
	// unavailable is transient: pusher-js emits it while still retrying,
	// so it gets the grace timer, not the terminal lost handling
	if (current === 'unavailable') {
		return 'reconnecting';
	}
	if (current === 'connecting' && previous === 'connected') {
		return 'reconnecting';
	}
	if (current === 'failed' || current === 'disconnected') {
		return 'lost';
	}
	return 'ignore';
}

/** The other party to a duel, derived from the invite both sides agreed on. */
export function opponentFromInvite(invite: Invite, myUserId: string): string | null {
	if (invite.fromUserId === myUserId) {
		return invite.toUserId;
	}
	if (invite.toUserId === myUserId) {
		return invite.fromUserId;
	}
	return null;
}

/**
 * After a reconnect the match channel replays no member_removed events,
 * so an opponent who left during the outage is only visible as an
 * absence in the fresh snapshot. A first joiner alone is not that case:
 * nobody had been seen yet.
 */
export function shouldEndOnResubscribe(args: {
	expectedOpponentId: string | null;
	opponentSeen: boolean;
	members: LobbyMember[];
}): boolean {
	if (!args.opponentSeen || args.expectedOpponentId == null) {
		return false;
	}
	return !args.members.some((m) => m.userId === args.expectedOpponentId);
}

/** Anyone in the match channel who is neither me nor the expected opponent. */
export function hasUnexpectedMember(
	members: LobbyMember[],
	myUserId: string,
	expectedOpponentId: string | null
): boolean {
	return members.some((m) => m.userId !== myUserId && m.userId !== expectedOpponentId);
}

/**
 * Display names come from the authenticated presence roster, never from
 * the invite payload, which any lobby member can forge. Without a
 * roster entry, fall back to a neutral suffix of the sender id.
 */
export function inviteDisplayName(roster: LobbyMember[], invite: Invite): string {
	return (
		roster.find((m) => m.userId === invite.fromUserId)?.name ??
		`player·${invite.fromUserId.slice(-4)}`
	);
}

export type ResubscribeAbsenceDecision = 'end' | 'rearm' | 'clear' | 'ok';

/**
 * What a resubscription snapshot where the opponent may be missing
 * should do. Absence alone only re-arms the grace timer, because both
 * sides may simply be reconnecting at different speeds; the duel ends
 * only if the opponent is still absent when the grace expires. A
 * present opponent clears any pending grace decision.
 */
export function resubscribeAbsenceDecision(args: {
	expectedOpponentId: string | null;
	opponentSeen: boolean;
	members: LobbyMember[];
	graceExpired: boolean;
}): ResubscribeAbsenceDecision {
	const present =
		args.expectedOpponentId != null &&
		args.members.some((m) => m.userId === args.expectedOpponentId);
	if (present) {
		return 'clear';
	}
	if (!shouldEndOnResubscribe(args)) {
		return 'ok';
	}
	return args.graceExpired ? 'end' : 'rearm';
}
