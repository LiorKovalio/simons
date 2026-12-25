import { expect, type Page } from '@playwright/test';

/** aria-labels of the four SVG sector pads (fgcolor values from +page.svelte). */
export const PAD_ARIA = {
	red: 'Arc Button #E52521',
	green: 'Arc Button #43B047',
	yellow: 'Arc Button #FBD000',
	blue: 'Arc Button #049CD8',
} as const;

export type PadColor = keyof typeof PAD_ARIA;

export function pad(page: Page, color: PadColor) {
	return page.locator(`[aria-label="${PAD_ARIA[color]}"]`);
}

/**
 * Load the page and wait until it is truly interactive. The dev server
 * streams SSR markup first and hydration lands seconds later on a slow
 * filesystem; clicks before hydration are silently lost (the handlers are
 * not attached yet). The four pads only render from onMount
 * ({#if onMountDone} in +page.svelte), so waiting for them is the cheapest
 * hydration-complete signal.
 */
export async function openGame(page: Page) {
	await page.goto('/');
	await expect(page.locator('[aria-label^="Arc Button"]')).toHaveCount(4, {
		timeout: 30_000,
	});
}

/** Some color that is none of the given ones. */
export function otherColor(...exclude: PadColor[]): PadColor {
	return (Object.keys(PAD_ARIA) as PadColor[]).find((c) => !exclude.includes(c))!;
}

/**
 * Watch the pads light up and return the sequence the page just played, in
 * order. A random sequence cannot be predicted any other way.
 *
 * The observer is armed (polling in the page) before `trigger` runs, so the
 * trigger click and the CDP round-trips cannot make it miss playback: every
 * playback opens with all four pads flashing together (the "get ready" cue),
 * which only ever happens there and stays lit for just half a second. Each
 * round of a step-1 game plays exactly `expectedCount` single-pad flashes —
 * the sequence grows by one per round — so the observer resolves as soon as
 * it has seen that many, on the rising edge of each flash so the same color
 * twice in a row still counts as two presses.
 *
 * Note the disabled flag is not a usable playback signal: it is also
 * held during repeat() and WaitingForOpponent, so playback is observed
 * via the lit pads instead.
 */
export async function observePlayback(
	page: Page,
	expectedCount: number,
	trigger: () => Promise<unknown>,
	timeoutMs = 20_000
): Promise<PadColor[]> {
	const observed = page.evaluate(
		({ aria, expectedCount, timeoutMs }) =>
			new Promise<string[]>((resolve, reject) => {
				const colorByAria = new Map<string, PadColor>(
					Object.entries(aria).map(
						([color, label]) => [label, color] as [string, PadColor]
					)
				);
				const buttons = Array.from(
					document.querySelectorAll<SVGPathElement>(
						'[aria-label^="Arc Button"]'
					)
				);
				const activeColors = () =>
					buttons
						.filter((b) => b.classList.contains('active'))
						.map((b) => colorByAria.get(b.getAttribute('aria-label')!)!);

				const deadline = Date.now() + timeoutMs;
				const observed: string[] = [];
				let sawCue = false;
				let padWasLit = false;

				const timer = setInterval(() => {
					const active = activeColors();
					if (!sawCue) {
						if (active.length === buttons.length) sawCue = true;
					} else if (active.length === 1) {
						if (!padWasLit) {
							observed.push(active[0]);
							padWasLit = true;
							if (observed.length === expectedCount) {
								clearInterval(timer);
								resolve(observed);
							}
						}
					} else {
						padWasLit = false;
					}
					if (Date.now() > deadline) {
						clearInterval(timer);
						reject(
							new Error(
								`timed out watching playback; saw [${observed.join(', ')}]`
							)
						);
					}
				}, 25);
			}),
		{ aria: PAD_ARIA, expectedCount, timeoutMs }
	);
	try {
		await trigger();
	} catch (err) {
		// the armed observer rejects on its own timeout; don't let that
		// surface as an unhandled rejection on top of the trigger's error
		observed.catch(() => {});
		throw err;
	}
	// the page-side observer can only know colors as strings
	return observed as Promise<PadColor[]>;
}

/**
 * Assert the pads are locked out for the whole first playback: the
 * SVG pads carry aria-disabled="true" with pointer-events: none
 * (their replacement for the native disabled attribute). The watcher
 * is armed before `trigger` runs, like observePlayback, so the
 * half-second all-pads cue cannot be missed: any poll that catches a
 * lit pad (the cue or a single-pad flash) while any pad is enabled
 * fails on the spot, and the assert passes on the rising edge of the
 * first single-pad flash — the cue and the first flash both sampled
 * locked out.
 *
 * This is the lock for the withUserInputDisabled fix: while the pads
 * are locked out mid-playback their pointer-events are none, so no
 * stray tap can reach the live machine before the player's turn.
 */
export async function expectPadsDisabledDuringFirstPlayback(
	page: Page,
	trigger: () => Promise<unknown>,
	timeoutMs = 20_000
): Promise<void> {
	const observed = page.evaluate(
		({ timeoutMs }) =>
			new Promise<void>((resolve, reject) => {
				const buttons = Array.from(
					document.querySelectorAll<SVGPathElement>(
						'[aria-label^="Arc Button"]'
					)
				);
				const deadline = Date.now() + timeoutMs;
				let sawCue = false;
				let padWasLit = false;
				const timer = setInterval(() => {
					const lit = buttons.filter((b) => b.classList.contains('active'));
					if (
						lit.length > 0 &&
						buttons.some(
							(b) =>
								b.getAttribute('aria-disabled') !== 'true' ||
								getComputedStyle(b).pointerEvents !== 'none'
						)
					) {
						clearInterval(timer);
						reject(
							new Error(
								'pads clickable during playback: a lit pad was sampled while a pad was not aria-disabled or still received pointer events'
							)
						);
						return;
					}
					if (!sawCue) {
						if (lit.length === buttons.length) sawCue = true;
					} else if (lit.length === 1) {
						if (!padWasLit) {
							padWasLit = true;
							clearInterval(timer);
							resolve();
						}
					} else {
						padWasLit = false;
					}
					if (Date.now() > deadline) {
						clearInterval(timer);
						reject(
							new Error(
								`timed out watching the first playback; saw the cue: ${sawCue}`
							)
						);
					}
				}, 25);
			}),
		{ timeoutMs }
	);
	// an early rejection (pads found clickable mid-playback) fires while the
	// trigger click is still in flight; handle it up front so it is not
	// flagged unhandled — the await on the caller's side still surfaces it
	observed.catch(() => {});
	await trigger();
	return observed;
}
