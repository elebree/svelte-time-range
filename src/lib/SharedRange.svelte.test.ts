import { tick } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import SharedRange from './SharedRange.test.svelte';
import { YEAR_VIEW_PADDING } from './core/viewport.js';
import type { TimeRangeChange } from './types.js';

const APRIL = { from: new Date(Date.UTC(2025, 3, 1)), to: new Date(Date.UTC(2025, 4, 1)) };
const IN_APRIL = '2025-04-01T00:00:00.000Z – 2025-05-01T00:00:00.000Z';
const PARTS = ['slider', 'follower', 'value-only'] as const;
type Part = (typeof PARTS)[number];

function setup() {
	const onchange = vi.fn<(change: TimeRangeChange) => void>();
	const oninput = vi.fn<(change: TimeRangeChange) => void>();
	const { container } = render(SharedRange, { ...APRIL, onchange, oninput });
	const part = (id: Part) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
	const text = (id: 'value' | 'draft') =>
		container.querySelector(`[data-testid="${id}"]`)!.textContent;
	const left = (id: Part, selector: string) =>
		parseFloat(part(id).querySelector<HTMLElement>(selector)!.style.left);
	return {
		part,
		text,
		track: (id: Part) => part(id).querySelector<HTMLElement>('.trs-track')!,
		endX: (id: Part) => left(id, '[aria-label="End"]'),
		startX: (id: Part) => left(id, '.trs-selection'),
		onchange,
		oninput
	};
}

function pointer(type: string, target: Element, clientX: number, clientY: number) {
	target.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			clientX,
			clientY,
			pointerId: 1,
			pointerType: 'mouse',
			isPrimary: true,
			button: 0,
			buttons: type === 'pointerup' ? 0 : 1
		})
	);
}

describe('rulers on the same range', () => {
	it('keep the value while one is dragged; those that share the draft follow the drag', async () => {
		const { part, text, track, endX, onchange, oninput } = setup();
		await expect.poll(() => track('slider').clientWidth).toBeGreaterThan(0);
		const before = endX('value-only');
		// 20 days to the right: May 21, which snaps to May 22 when dropped.
		const dx = (20 * track('slider').clientWidth) / (365 * (1 + 2 * YEAR_VIEW_PADDING));
		const handle = part('slider').querySelector('[aria-label="End"]')!;
		const box = handle.getBoundingClientRect();
		const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
		pointer('pointerdown', handle, x, y);
		for (let i = 1; i <= 5; i++) pointer('pointermove', track('slider'), x + (dx * i) / 5, y);
		await tick();

		expect(text('value')).toBe(IN_APRIL);
		expect(text('draft')).toMatch(/^2025-04-01T00:00:00\.000Z – 2025-05-2/);
		expect(onchange).not.toHaveBeenCalled();
		expect(oninput).toHaveBeenCalled();
		expect(endX('follower')).toBeCloseTo(endX('slider'), 1);
		expect(endX('value-only')).toBe(before);

		const inputs = oninput.mock.calls.length;
		pointer('pointerup', track('slider'), x + dx, y);
		await tick();
		expect(text('value')).toBe('2025-04-01T00:00:00.000Z – 2025-05-22T00:00:00.000Z');
		expect(onchange).toHaveBeenCalledTimes(1);
		// From where each was drawn: the dropped range, or the value before.
		expect(endX('follower')).toBeCloseTo(endX('slider'), 1);
		expect(endX('value-only')).toBe(before);

		await expect.poll(() => text('draft')).toBe('');
		await expect.poll(() => endX('value-only')).toBeCloseTo(endX('slider'), 1);
		expect(endX('follower')).toBeCloseTo(endX('slider'), 1);
		expect(endX('slider')).toBeGreaterThan(before);
		// The snapped range once; the frames of the snap are not input.
		expect(oninput).toHaveBeenCalledTimes(inputs + 1);
	});

	it('all slide to a range chosen on one of them, sharing the way there as draft', async () => {
		const { part, text, track, startX, onchange, oninput } = setup();
		await expect.poll(() => track('slider').clientWidth).toBeGreaterThan(0);
		const before = startX('slider');
		part('slider')
			.querySelector('.trs-selection')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		await tick();

		expect(text('value')).toBe('2025-05-01T00:00:00.000Z – 2025-06-01T00:00:00.000Z');
		expect(onchange).toHaveBeenCalledTimes(1);
		expect(oninput).toHaveBeenCalledTimes(1);
		// The way there starts where the range was.
		expect(text('draft')).toBe(IN_APRIL);
		for (const id of PARTS) expect(startX(id)).toBe(before);

		await expect.poll(() => text('draft')).toBe('');
		const after = startX('slider');
		expect(after).toBeGreaterThan(before);
		for (const id of PARTS) await expect.poll(() => startX(id)).toBeCloseTo(after, 1);
		expect(oninput).toHaveBeenCalledTimes(1);
	});
});
