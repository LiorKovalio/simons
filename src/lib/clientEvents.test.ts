import { describe, it, expect } from 'vitest';
import {
	validateClientClick,
	validateClientEvent,
	validatePairedPlayers,
} from './clientEvents';

const OPTS = ['red', 'green', 'yellow', 'blue'];

describe('client event boundary', () => {
	it('accepts a click with a known opt', () => {
		expect(validateClientClick({ opt: 'red' }, OPTS)).toBe('red');
	});

	it('rejects non-objects, missing opts, and unknown opts', () => {
		for (const data of [null, undefined, 'red', 1, [], {}, { opt: 1 }, { opt: 'bogus' }]) {
			expect(validateClientClick(data, OPTS)).toBeNull();
		}
	});

	it('rejects events not sent by the opponent on presence channels', () => {
		const data = { opt: 'red' };
		expect(validateClientClick(data, OPTS, { user_id: 'opp-1' }, 'opp-1')).toBe('red');
		expect(validateClientClick(data, OPTS, { user_id: 'other' }, 'opp-1')).toBeNull();
		expect(validateClientClick(data, OPTS, {}, 'opp-1')).toBeNull();
		expect(validateClientClick(data, OPTS, undefined, 'opp-1')).toBeNull();
		// without an expected opponent (private channels carry no sender id) there is no check
		expect(validateClientClick(data, OPTS, {})).toBe('red');
	});

	it('validates the generic event shape and paired players', () => {
		expect(validateClientEvent({ state: 'Win' })).toBe(true);
		expect(validateClientEvent(null)).toBe(false);
		expect(validateClientEvent('Win')).toBe(false);

		expect(validatePairedPlayers({ players: ['alice', 'bob'] })).toEqual(['alice', 'bob']);
		expect(validatePairedPlayers({ players: 'alice' })).toBeNull();
		expect(validatePairedPlayers({ players: ['alice', 1] })).toBeNull();
		expect(validatePairedPlayers(null)).toBeNull();
	});
});
