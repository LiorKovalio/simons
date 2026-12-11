import { expect, test } from '@playwright/test';
import { openGame } from './game';

test('settings drawer: game modes, clamped step size, mute wiring', async ({ page }) => {
	await openGame(page);
	await page.locator('button:has(svg[data-testid="icon-settings"])').click();

	// four game modes, Regular selected out of the box
	for (const name of ['Regular', 'Daily 5', 'Daily 10', 'Duel']) {
		await expect(page.getByRole('button', { name })).toBeVisible();
	}
	await expect(page.getByRole('button', { name: 'Regular' })).toHaveClass(
		/selectedGameMode/
	);

	// the solo step size clamps to its 1..10 range
	const step = page.locator('#settingsStepSize');
	await step.fill('3');
	await expect(step).toHaveValue('3');
	await step.fill('99');
	await expect(step).toHaveValue('10');
	await step.fill('0');
	await expect(step).toHaveValue('1');

	// Toggle: Mute forces SFX and Sound Hint off and disables them
	const sfx = page.locator('label', { hasText: 'SFX' }).locator('input');
	const hint = page.locator('label', { hasText: 'Sound Hint' }).locator('input');
	const mute = page.locator('label', { hasText: 'Mute' }).locator('input');

	await expect(sfx).toBeChecked();
	await expect(hint).toBeChecked();
	await expect(mute).not.toBeChecked();

	await page.locator('label', { hasText: 'Mute' }).click();
	await expect(mute).toBeChecked();
	await expect(sfx).not.toBeChecked();
	await expect(hint).not.toBeChecked();
	await expect(sfx).toBeDisabled();
	await expect(hint).toBeDisabled();

	// unmuting re-enables them but does not silently restore their values
	await page.locator('label', { hasText: 'Mute' }).click();
	await expect(mute).not.toBeChecked();
	await expect(sfx).toBeEnabled();
	await expect(sfx).not.toBeChecked();

	await page.locator('label', { hasText: 'SFX' }).click();
	await expect(sfx).toBeChecked();
});
