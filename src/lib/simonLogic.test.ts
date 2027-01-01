import { describe, it, expect } from 'vitest';
import { createActor } from 'xstate';
import { simonMachine, States, Events, SimonModes } from './simonLogic';

function newActor() {
	const actor = createActor(simonMachine);
	actor.start();
	return actor;
}

function wrongOptFor(opt: string) {
	const opts = ['red', 'green', 'yellow', 'blue'];
	return opts.find((o) => o !== opt)!;
}

describe('solo mode with a random sequence', () => {
	it('starts in Off and opens in WaitingForUser with one random opt', () => {
		const actor = newActor();
		expect(actor.getSnapshot().value).toBe(States.Off);

		actor.send({ type: Events.Start });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForUser);
		expect(snap.context.sequence).toHaveLength(1);
		expect(snap.context.opts).toContain(snap.context.sequence[0]);
		expect(snap.context.maxSequenceLength).toBe(-1);
	});

	it('grows the sequence by one after each correct round', () => {
		const actor = newActor();
		actor.send({ type: Events.Start });
		const [first] = actor.getSnapshot().context.sequence;

		actor.send({ type: Events.Click, opt: first });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForUser);
		expect(snap.context.sequence).toHaveLength(2);
		expect(snap.context.sequence[0]).toBe(first);
		expect(snap.context.currentSequence).toEqual([]);
	});

	it('fails on a wrong click', () => {
		const actor = newActor();
		actor.send({ type: Events.Start });
		const [first] = actor.getSnapshot().context.sequence;

		actor.send({ type: Events.Click, opt: wrongOptFor(first) });

		expect(actor.getSnapshot().value).toBe(States.Fail);
	});

	it('extends by step per round', () => {
		const actor = newActor();
		actor.send({ type: Events.SetStep, step: 2 });
		actor.send({ type: Events.Start });

		expect(actor.getSnapshot().context.sequence).toHaveLength(2);
	});

	it('restarts from Fail with fresh sequences', () => {
		const actor = newActor();
		actor.send({ type: Events.Start });
		const [first] = actor.getSnapshot().context.sequence;
		actor.send({ type: Events.Click, opt: wrongOptFor(first) });
		expect(actor.getSnapshot().value).toBe(States.Fail);

		actor.send({ type: Events.Start });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForUser);
		expect(snap.context.sequence).toHaveLength(1);
		expect(snap.context.currentSequence).toEqual([]);
	});
});

describe('solo mode with a predefined sequence', () => {
	it('extends the sequence in its original order', () => {
		const actor = newActor();
		actor.send({ type: Events.SetSequence, sequence: ['red', 'green', 'blue'] });
		actor.send({ type: Events.Start });

		const snap = actor.getSnapshot();
		expect(snap.context.sequence).toEqual(['red']);
		expect(snap.context.maxSequenceLength).toBe(3);

		actor.send({ type: Events.Click, opt: 'red' });
		expect(actor.getSnapshot().context.sequence).toEqual(['red', 'green']);
	});

	it('wins after replaying the full predefined sequence', () => {
		const actor = newActor();
		actor.send({ type: Events.SetSequence, sequence: ['red', 'green'] });
		actor.send({ type: Events.Start });
		// round 1: ["red"]
		actor.send({ type: Events.Click, opt: 'red' });
		// round 2: ["red", "green"]
		actor.send({ type: Events.Click, opt: 'red' });
		actor.send({ type: Events.Click, opt: 'green' });

		expect(actor.getSnapshot().value).toBe(States.Win);
	});

	it('fails on a wrong click', () => {
		const actor = newActor();
		actor.send({ type: Events.SetSequence, sequence: ['red', 'green'] });
		actor.send({ type: Events.Start });
		actor.send({ type: Events.Click, opt: 'blue' });

		expect(actor.getSnapshot().value).toBe(States.Fail);
	});

	it('starts a fresh game when the sequence is re-sent after a win', () => {
		const actor = newActor();
		actor.send({ type: Events.SetSequence, sequence: ['red'] });
		actor.send({ type: Events.Start });
		actor.send({ type: Events.Click, opt: 'red' });
		expect(actor.getSnapshot().value).toBe(States.Win);

		actor.send({ type: Events.SetSequence, sequence: ['red', 'blue'] });
		actor.send({ type: Events.Start });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForUser);
		expect(snap.context.sequence).toEqual(['red']);
		expect(snap.context.maxSequenceLength).toBe(2);
	});
});

describe('duel mode', () => {
	it('the starting player extends, then waits for the opponent', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: true });
		expect(actor.getSnapshot().value).toBe(States.WaitingForExtension);

		actor.send({ type: Events.Click, opt: 'red' });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForOpponent);
		expect(snap.context.sequence).toEqual(['red']);
		expect(snap.context.currentSequence).toEqual([]);
	});

	it('the second player repeats, and their closing click extends the sequence', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: true });
		actor.send({ type: Events.Click, opt: 'red' }); // my extension

		actor.send({ type: Events.Click, opt: 'red' }); // opponent repeats
		let snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForOpponent);
		expect(snap.context.currentSequence).toEqual(['red']);

		actor.send({ type: Events.Click, opt: 'green' }); // opponent's closing click

		snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForUser);
		expect(snap.context.sequence).toEqual(['red', 'green']);
	});

	it('an opponent mistake makes me Win', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: true });
		actor.send({ type: Events.Click, opt: 'red' }); // my extension
		actor.send({ type: Events.Click, opt: 'blue' }); // opponent misclick

		expect(actor.getSnapshot().value).toBe(States.Win);
	});

	it('Start with myTurn false lets the opponent seed the sequence', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: false });
		expect(actor.getSnapshot().value).toBe(States.WaitingForOpponent);

		actor.send({ type: Events.Click, opt: 'green' });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForUser);
		expect(snap.context.sequence).toEqual(['green']);
	});

	it('returns the extension turn after I repeat correctly', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: false });
		actor.send({ type: Events.Click, opt: 'green' }); // opponent seeds ["green"]
		expect(actor.getSnapshot().value).toBe(States.WaitingForUser);

		actor.send({ type: Events.Click, opt: 'green' }); // my correct repeat

		expect(actor.getSnapshot().value).toBe(States.WaitingForExtension);
	});

	it('my repeat mistake puts me in Fail', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: false });
		actor.send({ type: Events.Click, opt: 'green' }); // opponent seeds ["green"]
		actor.send({ type: Events.Click, opt: 'red' }); // I repeat wrongly

		expect(actor.getSnapshot().value).toBe(States.Fail);
	});
});

describe('Abort', () => {
	it('aborts from WaitingForUser (solo and duel) to Off with empty sequences', () => {
		const solo = newActor();
		solo.send({ type: Events.Start });
		expect(solo.getSnapshot().value).toBe(States.WaitingForUser);
		solo.send({ type: Events.Abort });
		let snap = solo.getSnapshot();
		expect(snap.value).toBe(States.Off);
		expect(snap.context.sequence).toEqual([]);
		expect(snap.context.currentSequence).toEqual([]);

		const duel = newActor();
		duel.send({ type: Events.SetMode, mode: SimonModes.Duel });
		duel.send({ type: Events.Start, myTurn: false });
		duel.send({ type: Events.Click, opt: 'green' }); // opponent seeds ["green"]
		expect(duel.getSnapshot().value).toBe(States.WaitingForUser);
		duel.send({ type: Events.Abort });
		snap = duel.getSnapshot();
		expect(snap.value).toBe(States.Off);
		expect(snap.context.sequence).toEqual([]);
		expect(snap.context.currentSequence).toEqual([]);
	});

	it('aborts from WaitingForExtension to Off with empty sequences', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: false });
		actor.send({ type: Events.Click, opt: 'green' }); // opponent seeds ["green"]
		actor.send({ type: Events.Click, opt: 'green' }); // my correct repeat
		expect(actor.getSnapshot().value).toBe(States.WaitingForExtension);
		expect(actor.getSnapshot().context.sequence).toEqual(['green']);

		actor.send({ type: Events.Abort });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.Off);
		expect(snap.context.sequence).toEqual([]);
		expect(snap.context.currentSequence).toEqual([]);
	});

	it('aborts from WaitingForOpponent to Off with empty sequences', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: true });
		actor.send({ type: Events.Click, opt: 'red' }); // my extension
		expect(actor.getSnapshot().value).toBe(States.WaitingForOpponent);

		actor.send({ type: Events.Abort });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.Off);
		expect(snap.context.sequence).toEqual([]);
		expect(snap.context.currentSequence).toEqual([]);
	});

	it('offers Abort to Off from Working, a transient state', () => {
		const base = newActor().getSnapshot().context;
		const working = simonMachine.resolveState({
			value: States.Working,
			context: { ...base, sequence: ['red'], currentSequence: ['blue'] },
		});

		// Working leaves immediately via `always`, so no actor rests in it;
		// prove the root Abort handler is the transition offered there.
		const transitions = simonMachine.getTransitionData(working, { type: Events.Abort });
		expect(transitions).toHaveLength(1);
		expect(transitions[0].target?.[0].id).toContain(States.Off);
	});

	it('starts again after Abort, keeping the current mode', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: true });
		actor.send({ type: Events.Click, opt: 'red' });
		actor.send({ type: Events.Abort });
		expect(actor.getSnapshot().value).toBe(States.Off);

		actor.send({ type: Events.Start, myTurn: true });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForExtension);
		expect(snap.context.sequence).toEqual([]);
		expect(snap.context.currentSequence).toEqual([]);
	});

	it('a bogus opt in WaitingForOpponent does not Win on garbage', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: true });
		actor.send({ type: Events.Click, opt: 'red' }); // my extension

		actor.send({ type: Events.Click, opt: 'bogus' });

		const snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForOpponent);
		expect(snap.context.sequence).toEqual(['red']);
		expect(snap.context.currentSequence).toEqual([]);
	});

	it('a bogus seed opt in WaitingForOpponent leaves the empty game unchanged', () => {
		const actor = newActor();
		actor.send({ type: Events.SetMode, mode: SimonModes.Duel });
		actor.send({ type: Events.Start, myTurn: false });
		expect(actor.getSnapshot().value).toBe(States.WaitingForOpponent);
		expect(actor.getSnapshot().context.sequence).toEqual([]);

		actor.send({ type: Events.Click, opt: 'bogus' });

		let snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForOpponent);
		expect(snap.context.sequence).toEqual([]);
		expect(snap.context.currentSequence).toEqual([]);

		// a known opt still seeds the game afterwards
		actor.send({ type: Events.Click, opt: 'green' });
		snap = actor.getSnapshot();
		expect(snap.value).toBe(States.WaitingForUser);
		expect(snap.context.sequence).toEqual(['green']);
	});
});
