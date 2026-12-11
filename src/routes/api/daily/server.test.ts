import { describe, it, expect, vi } from 'vitest';

vi.mock('$env/static/private', () => ({ APP_SIMON_SECRET: 'test-secret' }));

import { POST } from './+server';

const OPTS = ['red', 'green', 'yellow', 'blue'];

function callDaily(body: { opts: string[]; size: number }) {
	const request = new Request('http://localhost/api/daily', {
		method: 'POST',
		body: JSON.stringify(body),
	});
	return POST({ request } as Parameters<typeof POST>[0]);
}

describe('POST /api/daily', () => {
	it('returns a sequence of the requested size from the given opts', async () => {
		const response = await callDaily({ opts: OPTS, size: 5 });
		expect(response.status).toBe(200);

		const body = await response.json();
		expect(body.status).toBe(200);
		expect(body.warnings).toEqual([]);
		expect(body.sequence).toHaveLength(5);
		for (const opt of body.sequence) {
			expect(OPTS).toContain(opt);
		}
	});

	it('is deterministic for the same request within a day', async () => {
		const first = await callDaily({ opts: OPTS, size: 7 });
		const second = await callDaily({ opts: OPTS, size: 7 });
		expect(await second.json()).toEqual(await first.json());
	});

	it('caps the sequence at 20 and warns when size exceeds it', async () => {
		const body = await (await callDaily({ opts: OPTS, size: 25 })).json();
		expect(body.sequence).toHaveLength(20);
		expect(body.warnings).toEqual([expect.objectContaining({ max_size: 20, req_size: 25 })]);
	});
});
