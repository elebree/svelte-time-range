import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import TimeRangeSlider from './TimeRangeSlider.svelte';
import TimeRuler from './TimeRuler.svelte';
import { YEAR_VIEW_PADDING } from './core/viewport.js';
import type { TimeRangeChange, TimeRulerProps } from './types.js';

const APRIL = { from: new Date(Date.UTC(2025, 3, 1)), to: new Date(Date.UTC(2025, 4, 1)) };
const iso = (change: TimeRangeChange | undefined) =>
	change && [change.from.toISOString(), change.to.toISOString(), change.preset];

function setup(props: Partial<TimeRulerProps> = {}) {
	const onchange = vi.fn<(change: TimeRangeChange) => void>();
	const oninput = vi.fn<(change: TimeRangeChange) => void>();
	const result = render(TimeRuler, {
		...APRIL,
		timeZone: 'UTC',
		locale: 'en-US',
		weekStartsOn: 1,
		style: 'width: 800px',
		onchange,
		oninput,
		...props
	});
	const root = result.container.querySelector<HTMLElement>('.trs-ruler')!;
	const track = root.querySelector<HTMLElement>('.trs-track')!;
	return {
		...result,
		root,
		track,
		onchange,
		oninput,
		lastChange: () => iso(onchange.mock.lastCall?.[0])
	};
}

const slider = (name: string) => page.getByRole('slider', { name, exact: true });
const focus = (name: string) => (slider(name).element() as HTMLElement).focus();
const ready = (track: HTMLElement) => expect.poll(() => track.clientWidth).toBeGreaterThan(0);

describe('TimeRuler', () => {
	it('is the timeline without the toolbar', async () => {
		const { track } = setup();
		await ready(track);
		await expect.element(slider('Start')).toBeInTheDocument();
		await expect.element(slider('End')).toBeInTheDocument();
		await expect.element(page.getByRole('group', { name: 'Timeline' })).toBeInTheDocument();
		expect(page.getByRole('button').elements()).toHaveLength(0);
		expect(slider('Selected range').element().getAttribute('aria-valuetext')).toBe('Apr 2025');
		await expect.poll(() => track.querySelectorAll('.trs-axis-label').length).toBeGreaterThan(0);
	});

	it('passes attributes to its root element', async () => {
		const { root } = setup({ class: 'my-ruler', id: 'ruler-1', 'aria-describedby': 'hint' });
		expect(root.classList.contains('my-ruler')).toBe(true);
		expect(root.id).toBe('ruler-1');
		expect(root.getAttribute('aria-describedby')).toBe('hint');
		// The options are not attributes.
		expect(root.hasAttribute('timezone')).toBe(false);
		expect(root.hasAttribute('locale')).toBe(false);
	});

	it('changes the range with the keyboard, reports it and announces it', async () => {
		const { lastChange, oninput, container } = setup();
		focus('Selected range');
		await userEvent.keyboard('{ArrowRight}');
		expect(lastChange()).toEqual(['2025-05-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z', 'month']);
		expect(oninput).toHaveBeenCalledTimes(1);
		await expect.element(page.getByRole('status')).toHaveTextContent('May 2025');
		expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
	});

	it('follows external changes without reporting them as user changes', async () => {
		const { rerender, onchange } = setup();
		await rerender({ from: new Date(Date.UTC(2025, 6, 1)), to: new Date(Date.UTC(2025, 7, 1)) });
		await expect.element(slider('Selected range')).toHaveAttribute('aria-valuetext', 'Jul 2025');
		expect(onchange).not.toHaveBeenCalled();
	});

	it('snaps a dragged edge like the slider', async () => {
		const { track, lastChange } = setup();
		await ready(track);
		const handle = slider('End').element();
		const box = handle.getBoundingClientRect();
		const x = box.left + box.width / 2;
		const y = box.top + box.height / 2;
		const send = (type: string, clientX: number) =>
			(type === 'pointerdown' ? handle : track).dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					cancelable: true,
					clientX,
					clientY: y,
					pointerId: 1,
					pointerType: 'mouse',
					isPrimary: true,
					button: 0,
					buttons: type === 'pointerup' ? 0 : 1
				})
			);
		// The initial view of a 2025 month is the year 2025 plus padding; about 30 days on.
		const dx = (30.3 * track.clientWidth) / (365 * (1 + 2 * YEAR_VIEW_PADDING));
		send('pointerdown', x);
		for (let i = 1; i <= 5; i++) send('pointermove', x + (dx * i) / 5);
		send('pointerup', x + dx);
		await expect
			.poll(lastChange)
			.toEqual(['2025-04-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z', null]);
	});

	it('exposes the same methods as the slider', async () => {
		const { component, lastChange } = setup();
		component.shift(1);
		expect(lastChange()).toEqual(['2025-05-01T00:00:00.000Z', '2025-06-01T00:00:00.000Z', 'month']);
		component.selectPreset('week', new Date(Date.UTC(2025, 4, 20)));
		expect(lastChange()).toEqual(['2025-05-19T00:00:00.000Z', '2025-05-26T00:00:00.000Z', 'week']);
		component.selectRolling('day');
		const [from, to] = lastChange()!;
		expect(Date.parse(to!) - Date.parse(from!)).toBe(86_400_000);
	});

	it('draws a chart of the data', async () => {
		const data = Array.from({ length: 30 * 24 }, (_, i) => ({
			time: Date.UTC(2025, 3, 1) + i * 3_600_000
		}));
		const { root, track } = setup({ data, valueLabel: 'events' });
		await ready(track);
		await expect.poll(() => root.querySelector('.trs-chart-bars')?.getAttribute('d')).toBeTruthy();
		expect(slider('Selected range').element().getAttribute('aria-valuetext')).toBe(
			'Apr 2025, 720 events'
		);
	});

	it('brings its own theme', async () => {
		const { root } = setup({ style: 'width: 800px; --trs-accent: rgb(1, 2, 3)' });
		const knob = root.querySelector('.trs-knob')!;
		expect(getComputedStyle(knob).borderTopColor).toBe('rgb(1, 2, 3)');
		expect(getComputedStyle(root.querySelector('.trs-track')!).borderTopStyle).toBe('solid');
	});

	it('fades when disabled and ignores input', async () => {
		const { root, onchange } = setup({ disabled: true });
		expect(getComputedStyle(root).opacity).toBe('0.6');
		await expect.element(slider('Start')).toHaveAttribute('tabindex', '-1');
		focus('Selected range');
		await userEvent.keyboard('{ArrowRight}');
		expect(onchange).not.toHaveBeenCalled();
	});
});

describe('TimeRuler inside TimeRangeSlider', () => {
	it('shares the slider state: one announcement, faded once', async () => {
		const { container } = render(TimeRangeSlider, {
			...APRIL,
			timeZone: 'UTC',
			locale: 'en-US',
			disabled: true,
			style: 'width: 800px'
		});
		const ruler = container.querySelector<HTMLElement>('.trs-ruler')!;
		expect(ruler.hasAttribute('data-standalone')).toBe(false);
		expect(getComputedStyle(ruler).opacity).toBe('1');
		expect(getComputedStyle(container.querySelector('.trs')!).opacity).toBe('0.6');
		expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
	});
});
