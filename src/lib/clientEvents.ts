// Client events are triggered by another browser, so their payloads are
// untrusted JSON: shape-check them before pairing or the machine sees them.

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function senderMatches(metadata: unknown, opponentUserId?: string): boolean {
	if (opponentUserId === undefined) {
		return true;
	}
	return isRecord(metadata) && metadata.user_id === opponentUserId;
}

export function validateClientEvent(
	data: unknown,
	metadata?: unknown,
	opponentUserId?: string
): boolean {
	return isRecord(data) && senderMatches(metadata, opponentUserId);
}

export function validateClientClick(
	data: unknown,
	opts: readonly string[],
	metadata?: unknown,
	opponentUserId?: string
): string | null {
	if (!isRecord(data) || !senderMatches(metadata, opponentUserId)) {
		return null;
	}
	return typeof data.opt === 'string' && opts.includes(data.opt) ? data.opt : null;
}

export function validatePairedPlayers(
	data: unknown,
	metadata?: unknown,
	opponentUserId?: string
): string[] | null {
	if (!isRecord(data) || !senderMatches(metadata, opponentUserId)) {
		return null;
	}
	return Array.isArray(data.players) &&
		data.players.every((p) => typeof p === 'string' && p.length > 0)
		? data.players
		: null;
}
