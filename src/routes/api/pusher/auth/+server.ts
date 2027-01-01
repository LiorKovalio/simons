import { dev } from '$app/env';

import { pusher } from '../pusher';

const SOCKET_ID = /^\d+\.\d+$/;
const CHANNEL_CHARS = /^[A-Za-z0-9_\-=@,.;]+$/;
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const GAME_SUFFIX = /^[A-Za-z0-9_-]+$/;

function badRequest(error: string): Response {
	return Response.json({ error }, { status: 400 });
}

/** @type {import('./$types').RequestHandler} */
export async function POST({ request }) {
	const params = new URLSearchParams(await request.text());
	const socketId = params.get('socket_id');
	const channel = params.get('channel_name');
	const username = params.get('username');
	// Presence dedupes members by user_id, so presence callers should send
	// a per-connection user_id; without one the claimed username stands in.
	// Claiming is still unauthenticated: the allowlist and the private-user
	// binding below stop arbitrary-channel signing, not impersonation.
	const clientId = params.get('user_id') ?? username;

	if (!socketId || !SOCKET_ID.test(socketId)) {
		return badRequest('invalid socket_id');
	}
	if (!username || !NAME.test(username)) {
		return badRequest('invalid username');
	}
	if (!clientId || !NAME.test(clientId)) {
		return badRequest('invalid user_id');
	}
	if (!channel || channel.length > 200 || !CHANNEL_CHARS.test(channel)) {
		return badRequest('invalid channel_name');
	}

	const isPrivateUser = channel.startsWith('private-user-');
	const isPresence = channel.startsWith('presence-');
	const allowed =
		channel === 'presence-duel-lobby' ||
		(channel.startsWith('presence-game-') &&
			GAME_SUFFIX.test(channel.slice('presence-game-'.length))) ||
		(isPrivateUser && channel.slice('private-user-'.length) === username);
	if (!allowed) {
		return badRequest('channel not allowed');
	}

	try {
		const auth = isPresence
			? pusher.authorizeChannel(socketId, channel, {
					user_id: clientId,
					user_info: { name: username },
				})
			: pusher.authorizeChannel(socketId, channel);
		return Response.json(auth, { status: 200 });
	} catch (err) {
		if (dev) {
			console.error(err);
		}
		return Response.json({ error: 'authorization failed' }, { status: 500 });
	}
}
