import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
	authorizeChannel: vi.fn(),
	get: vi.fn(),
	channels: vi.fn(),
}));

vi.mock('../pusher', () => ({
	pusher: { authorizeChannel: mocks.authorizeChannel, get: mocks.get },
	channels: mocks.channels,
}));

import { POST } from './+server';

function callAuth(params: Record<string, string>) {
	const request = new Request('http://localhost/api/pusher/auth', {
		method: 'POST',
		body: new URLSearchParams(params),
	});
	return POST({ request } as Parameters<typeof POST>[0]);
}

const SOCKET = { socket_id: '123.456' };

describe('POST /api/pusher/auth', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.authorizeChannel.mockImplementation(
			(socketId: string, channel: string, data?: unknown) =>
				data
					? { auth: 'test-key:sig', channel_data: JSON.stringify(data) }
					: { auth: 'test-key:sig' }
		);
		mocks.channels.mockResolvedValue({});
	});

	it('authorizes the owner on their private-user channel', async () => {
		const response = await callAuth({
			...SOCKET,
			channel_name: 'private-user-alice',
			username: 'alice',
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ auth: 'test-key:sig' });
		expect(mocks.authorizeChannel).toHaveBeenCalledWith(
			'123.456',
			'private-user-alice'
		);
		// no occupancy lookup on the auth path
		expect(mocks.channels).not.toHaveBeenCalled();
		expect(mocks.get).not.toHaveBeenCalled();
	});

	it('returns channel_data for presence channels', async () => {
		const response = await callAuth({
			...SOCKET,
			channel_name: 'presence-duel-lobby',
			username: 'alice',
			user_id: 'conn-1',
		});

		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.auth).toBe('test-key:sig');
		expect(JSON.parse(body.channel_data)).toEqual({
			user_id: 'conn-1',
			user_info: { name: 'alice' },
		});
		expect(mocks.authorizeChannel).toHaveBeenCalledWith('123.456', 'presence-duel-lobby', {
			user_id: 'conn-1',
			user_info: { name: 'alice' },
		});
	});

	it('authorizes presence-game channels and defaults user_id to the username', async () => {
		const response = await callAuth({
			...SOCKET,
			channel_name: 'presence-game-game-1',
			username: 'alice',
		});

		expect(response.status).toBe(200);
		const body = await response.json();
		expect(JSON.parse(body.channel_data)).toEqual({
			user_id: 'alice',
			user_info: { name: 'alice' },
		});
	});

	it('returns 400 JSON without signing on bad input', async () => {
		// each case names the guard that must reject it, so an overlapping
		// guard cannot mask a deleted validation
		const bad: Array<[Record<string, string>, string]> = [
			// bad socket_id
			[{ socket_id: 'nope', channel_name: 'private-user-alice', username: 'alice' }, 'invalid socket_id'],
			[{ channel_name: 'private-user-alice', username: 'alice' }, 'invalid socket_id'],
			// bad channel charset / length
			[{ ...SOCKET, channel_name: 'private-user-alice!', username: 'alice' }, 'invalid channel_name'],
			[{ ...SOCKET, channel_name: `presence-game-${'a'.repeat(200)}`, username: 'alice' }, 'invalid channel_name'],
			[{ ...SOCKET, channel_name: 'presence-game-', username: 'alice' }, 'channel not allowed'],
			// prefix not on the allowlist
			[{ ...SOCKET, channel_name: 'public-chat', username: 'alice' }, 'channel not allowed'],
			[{ ...SOCKET, channel_name: 'private-other-alice', username: 'alice' }, 'channel not allowed'],
			[{ ...SOCKET, channel_name: 'presence-other', username: 'alice' }, 'channel not allowed'],
			// private-user suffix must equal the username
			[{ ...SOCKET, channel_name: 'private-user-bob', username: 'alice' }, 'channel not allowed'],
			// bad username charset / missing
			[{ ...SOCKET, channel_name: 'presence-duel-lobby', username: 'alice bob' }, 'invalid username'],
			[{ ...SOCKET, channel_name: 'presence-duel-lobby' }, 'invalid username'],
			// bad presence user_id
			[
				{
					...SOCKET,
					channel_name: 'presence-duel-lobby',
					username: 'alice',
					user_id: 'bad id!',
				},
				'invalid user_id',
			],
		];

		for (const [params, error] of bad) {
			const response = await callAuth(params);
			expect(response.status).toBe(400);
			expect((await response.json()).error).toBe(error);
		}
		expect(mocks.authorizeChannel).not.toHaveBeenCalled();
		expect(mocks.channels).not.toHaveBeenCalled();
		expect(mocks.get).not.toHaveBeenCalled();
	});

	it('returns 500 JSON when signing fails', async () => {
		mocks.authorizeChannel.mockImplementation(() => {
			throw new Error('signing failed');
		});

		const response = await callAuth({
			...SOCKET,
			channel_name: 'private-user-alice',
			username: 'alice',
		});

		expect(response.status).toBe(500);
		expect((await response.json()).error).toBe('authorization failed');
	});
});
