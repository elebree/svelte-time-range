<!--
	@component
	Internal: the bar of TimeRangeSlider. Preset buttons (on narrow widths, one period picker), the
	range text, and the current period, "last …" and zoom buttons. Works on the slider's state.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { on } from 'svelte/events';
	import type { HTMLAttributes } from 'svelte/elements';
	import { PRESETS, ROLLING_WINDOWS, type Preset } from './core/calendar.js';
	import { getTimeRangeState, type CurrentKind } from './state.svelte.js';

	interface Props extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
		presets: readonly Preset[];
		/** The range text opens and closes the ruler with the id `controls`. */
		collapsible: boolean;
		/** With `collapsible`: the ruler is open. */
		expanded: boolean;
		controls: string;
	}

	let { presets, collapsible, expanded = $bindable(), controls, ...rest }: Props = $props();

	const range = getTimeRangeState()!;
	const text = $derived(range.text);
	const disabled = $derived(range.disabled);

	/** Unique per instance, for the period picker's id. */
	const uid = $props.id();

	/** All labels the button can show; it keeps the width of the longest so the toolbar never shifts. */
	const currentKinds: CurrentKind[] = $derived([
		...new Set<CurrentKind>([...presets, 'range', range.currentKind])
	]);

	/**
	 * A preset button: in "last …" mode the window of that kind ending now, in "current" mode
	 * the current period, else the period around the selection. The dropdown passes
	 * `rolling: false`: it has its own "last …" options.
	 */
	function choosePreset(preset: Preset, rolling = true) {
		if (rolling && range.rollingActive) range.selectRolling(preset);
		else
			range.selectPreset(preset, range.currentActive ? Date.now() : (range.start + range.end) / 2);
	}

	/** The period dropdown's value: a preset, `last:<kind>` for a "last …" window, or ''. */
	const selectValue = $derived(
		range.rollingActive && range.activeRolling && presets.includes(range.activeRolling)
			? `last:${range.activeRolling}`
			: range.activePreset !== null && presets.includes(range.activePreset)
				? range.currentActive
					? `this:${range.activePreset}`
					: range.activePreset
				: ''
	);

	/** A period choice: `<kind>` a period, `this:<kind>` the current one, `last:<kind>` a window. */
	function onselectchange(value: string) {
		if (value.startsWith('last:')) range.selectRolling(value.slice(5) as Preset);
		else if (value.startsWith('this:')) {
			range.followCurrent = true;
			range.selectPreset(value.slice(5) as Preset, Date.now());
		} else if (value) choosePreset(value as Preset, false);
	}

	// ── Period picker (narrow widths) ────────────────────────────────────────────

	let periodsButton: HTMLButtonElement | undefined = $state();
	let periodsPanel: HTMLDivElement | undefined = $state();
	/** The picker's list is open (from just before it shows until just before it hides). */
	let periodsOpen = $state(false);

	/** What the picker's button shows: the chosen period, or "Custom". */
	const periodText = $derived.by(() => {
		const [kind, preset] = selectValue.includes(':') ? selectValue.split(':') : ['', selectValue];
		if (!preset) return text.customPreset;
		if (kind === 'this') return text.current[preset as Preset];
		if (kind === 'last') return text.rolling[preset as Preset];
		return text.presets[preset as Preset];
	});

	/** The length of each "last …" window ("7 days"): the Recent column does not repeat "Last". */
	const windowLengths = $derived(
		Object.fromEntries(
			PRESETS.map((preset) => {
				const { unit, step } = ROLLING_WINDOWS[preset];
				try {
					const format = new Intl.NumberFormat(range.lang as string | string[] | undefined, {
						style: 'unit',
						unit,
						unitDisplay: 'long'
					});
					return [preset, format.format(step)];
				} catch {
					return [preset, text.rolling[preset]];
				}
			})
		) as Record<Preset, string>
	);

	/** The picker's rows: per period, the period around the selection, the current one, the last one. */
	const periodRows = $derived(
		presets
			.map((preset) => [
				{ value: preset, text: text.presets[preset], label: text.presets[preset] },
				{ value: `this:${preset}`, text: text.current[preset], label: text.current[preset] },
				{ value: `last:${preset}`, text: windowLengths[preset], label: text.rolling[preset] }
			])
			.reverse()
	);

	/**
	 * Where the list opens: below its button, or above where there is more room (a control at
	 * the bottom of a map). Kept up to date while it is closed, so the button's chevron points
	 * there before it is pressed.
	 */
	let periodsSide: 'below' | 'above' = $state('below');

	function measurePeriodsSide() {
		const button = periodsButton;
		if (!button || periodsPanel?.matches(':popover-open')) return;
		const { top, bottom, height } = button.getBoundingClientRect();
		// Hidden (wide layout): nothing to point at.
		if (height === 0) return;
		const side = top + bottom > window.innerHeight ? 'above' : 'below';
		if (side === periodsSide) return;
		periodsSide = side;
		// Points the other way at once: the chevron turns only when the list opens or closes.
		void tick().then(() => {
			for (const animation of button.getAnimations({ subtree: true })) animation.finish();
		});
	}

	$effect(() => {
		const button = periodsButton;
		if (!button) return;
		measurePeriodsSide();
		let frame = 0;
		const schedule = () => {
			frame ||= requestAnimationFrame(() => {
				frame = 0;
				measurePeriodsSide();
			});
		};
		// Scrolling (of the page or any container) and resizing move the button on screen.
		const offScroll = on(window, 'scroll', schedule, { capture: true, passive: true });
		const offResize = on(window, 'resize', schedule);
		const observer = new ResizeObserver(schedule);
		observer.observe(button);
		return () => {
			offScroll();
			offResize();
			observer.disconnect();
			cancelAnimationFrame(frame);
		};
	});

	/**
	 * Opens on `periodsSide` of its button, aligned to its right edge and kept on screen. It
	 * sits in the top layer, so containers with `overflow: hidden` do not clip it.
	 */
	function onperiodsbeforetoggle(event: Event) {
		const opening = (event as ToggleEvent).newState === 'open';
		periodsOpen = opening;
		if (!opening || !periodsButton || !periodsPanel) return;
		measurePeriodsSide();
		const MARGIN = 8;
		const GAP = 4;
		const button = periodsButton.getBoundingClientRect();
		const viewportWidth = document.documentElement.clientWidth;
		const viewportHeight = window.innerHeight;
		const above = button.top - GAP - MARGIN;
		const below = viewportHeight - button.bottom - GAP - MARGIN;
		const style = periodsPanel.style;
		style.right = `${Math.max(MARGIN, viewportWidth - button.right)}px`;
		style.maxWidth = `${viewportWidth - 2 * MARGIN}px`;
		if (periodsSide === 'below') {
			style.top = `${button.bottom + GAP}px`;
			style.bottom = '';
			style.maxHeight = `${below}px`;
		} else {
			style.top = '';
			style.bottom = `${viewportHeight - button.top + GAP}px`;
			style.maxHeight = `${above}px`;
		}
	}

	/** Focuses the chosen period once the picker is open. */
	function onperiodstoggle(event: Event) {
		if ((event as ToggleEvent).newState !== 'open') {
			// The page may have scrolled while it was open.
			measurePeriodsSide();
			return;
		}
		const cells = periodsPanel?.querySelectorAll<HTMLElement>('.trs-period');
		const chosen = periodsPanel?.querySelector<HTMLElement>('.trs-period[aria-pressed="true"]');
		(chosen ?? cells?.[0])?.focus();
	}

	function choosePeriod(value: string) {
		onselectchange(value);
		periodsPanel?.hidePopover();
		periodsButton?.focus();
	}

	/** Arrow keys move through the grid; Escape closes only the picker, not a collapsible ruler. */
	function onperiodskeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.stopPropagation();
			return;
		}
		const cells = [...(periodsPanel?.querySelectorAll<HTMLElement>('.trs-period') ?? [])];
		const index = cells.indexOf(document.activeElement as HTMLElement);
		if (index < 0) return;
		const moves: Record<string, number> = {
			ArrowLeft: -1,
			ArrowRight: 1,
			ArrowUp: -3,
			ArrowDown: 3
		};
		const move = moves[event.key];
		if (move === undefined) return;
		event.preventDefault();
		cells[index + move]?.focus();
	}
</script>

<div {...rest} class="trs-toolbar" data-collapsible={collapsible || undefined}>
	{#if presets.length > 0}
		<!-- Buttons where there is room, a dropdown on narrow widths (CSS container query). -->
		<div class="trs-segmented trs-preset-buttons" role="group" aria-label={text.presetGroup}>
			{#each presets as preset (preset)}
				<button
					type="button"
					class="trs-segment"
					aria-pressed={range.currentKind === preset}
					{disabled}
					onclick={() => choosePreset(preset)}>{text.presets[preset]}</button
				>
			{/each}
		</div>
		<!-- Narrow widths: one button opens every choice in a grid (Period · Current · Recent). -->
		<button
			bind:this={periodsButton}
			type="button"
			class="trs-period-picker"
			data-active={selectValue !== '' || undefined}
			data-side={periodsSide}
			data-open={periodsOpen || undefined}
			aria-label="{text.presetGroup}: {periodText}"
			aria-haspopup="dialog"
			popovertarget="{uid}-periods"
			{disabled}
		>
			{periodText}
			<span class="trs-chevron" aria-hidden="true"></span>
		</button>
	{/if}
	{#if collapsible}
		<!-- The range text opens and closes the ruler: the biggest target in the bar. -->
		<button
			type="button"
			class="trs-range-text trs-disclosure"
			aria-expanded={expanded}
			aria-controls={controls}
			title={expanded ? text.hideTimeline : text.showTimeline}
			onclick={() => (expanded = !expanded)}
		>
			<span class="trs-disclosure-text">{range.shownText}</span>
			<span class="trs-chevron" aria-hidden="true"></span>
		</button>
	{:else}
		<strong class="trs-range-text" title={range.shownText}>{range.shownText}</strong>
	{/if}
	<div class="trs-actions">
		<button
			type="button"
			class="trs-button trs-current"
			aria-pressed={range.currentActive}
			{disabled}
			onclick={() => range.selectCurrent()}
		>
			<!-- Hidden labels only reserve width; they are not part of the accessible name. -->
			{#each currentKinds as kind (kind)}
				<span class="trs-current-label" class:trs-current-shown={kind === range.currentKind}
					>{text.current[kind]}</span
				>
			{/each}
		</button>
		<button
			type="button"
			class="trs-button trs-current trs-rolling"
			aria-pressed={range.rollingActive}
			{disabled}
			onclick={() => range.selectRolling()}
		>
			{#each currentKinds as kind (kind)}
				<span class="trs-current-label" class:trs-current-shown={kind === range.currentKind}
					>{text.rolling[kind]}</span
				>
			{/each}
		</button>
		<div class="trs-segmented trs-zoom" role="group" aria-label={text.zoomGroup}>
			<button
				type="button"
				class="trs-segment trs-icon"
				aria-label={text.zoomOut}
				title={text.zoomOut}
				{disabled}
				onclick={() => range.zoomOut()}>−</button
			>
			<button
				type="button"
				class="trs-segment trs-icon"
				aria-label={text.zoomIn}
				title={text.zoomIn}
				{disabled}
				onclick={() => range.zoomIn()}>+</button
			>
		</div>
	</div>
</div>
{#if presets.length > 0}
	<!-- The period picker's grid, in the top layer. Outside the bar, so scrolling it is not a swipe on the bar. -->
	<div
		bind:this={periodsPanel}
		id="{uid}-periods"
		class="trs-periods"
		data-side={periodsSide}
		popover="auto"
		role="dialog"
		tabindex="-1"
		aria-label={text.presetGroup}
		onbeforetoggle={onperiodsbeforetoggle}
		ontoggle={onperiodstoggle}
		onkeydown={onperiodskeydown}
	>
		<div class="trs-periods-grid">
			{#each [text.presetGroup, text.currentGroup, text.rollingGroup] as heading (heading)}
				<span class="trs-periods-heading" aria-hidden="true">{heading}</span>
			{/each}
			{#each periodRows as row (row[0].value)}
				{#each row as cell (cell.value)}
					<button
						type="button"
						class="trs-period"
						aria-label={cell.label === cell.text ? undefined : cell.label}
						aria-pressed={selectValue === cell.value}
						onclick={() => choosePeriod(cell.value)}>{cell.text}</button
					>
				{/each}
			{/each}
		</div>
	</div>
{/if}

<style>
	/* One row: presets · range text · current-period and zoom buttons. The theme variables
	   (--_accent …) come from the slider around it. */
	.trs-toolbar {
		display: flex;
		flex-wrap: wrap;
		gap: 6px 12px;
		align-items: center;
	}

	/* A fixed basis and a single line: a longer text never changes how the toolbar wraps. */
	.trs-range-text {
		flex: 1 1 0;
		min-width: 10em;
		overflow: hidden;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		text-align: center;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* Its bar takes vertical swipes itself (they open and close the ruler), not the page. */
	.trs-toolbar[data-collapsible] {
		touch-action: pan-x;
	}

	/* The range text as the toggle: same look, plus a chevron pointing where the ruler goes. */
	.trs-disclosure {
		display: flex;
		gap: 6px;
		align-items: center;
		justify-content: center;
		min-height: 30px;
		/* Room on both sides, so the hover background is a pill, not a tight box around the text. */
		padding: 2px 12px;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: inherit;
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}

	/* Hover styles only where there is hover: touch screens would keep them after a tap. */
	@media (hover: hover) {
		.trs-disclosure:hover {
			background: var(--_hover);
		}
	}

	.trs-disclosure:focus-visible {
		outline: 2px solid var(--_accent);
		outline-offset: 1px;
	}

	.trs-disclosure-text {
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* Two sides of a square, turned to point up (45deg) or down (225deg). */
	.trs-chevron {
		flex: none;
		width: 7px;
		height: 7px;
		border-top: 2px solid currentColor;
		border-left: 2px solid currentColor;
		/* Turns about the middle of the drawn corner, which `translate` puts in the middle of
		   the box: it stays in place in every direction, and while turning. */
		transform-origin: 30% 30%;
		translate: 20% 20%;
		rotate: 45deg;
		transition: rotate 160ms ease;
	}

	.trs-disclosure[aria-expanded='true'] .trs-chevron {
		rotate: 225deg;
	}

	/* The period picker's chevron points to where its list opens (see `periodsSide`) and turns
	   while it is open; clockwise on opening, like the label's. */
	.trs-period-picker[data-side='below'] .trs-chevron {
		rotate: 225deg;
	}

	.trs-period-picker[data-open][data-side='below'] .trs-chevron {
		rotate: 405deg;
	}

	.trs-period-picker[data-open][data-side='above'] .trs-chevron {
		rotate: 225deg;
	}

	@media (prefers-reduced-motion: reduce) {
		.trs-chevron {
			transition: none;
		}
	}

	.trs-actions {
		display: flex;
		gap: 6px;
		margin-left: auto;
	}

	/* Buttons are 30px tall; segmented controls hold their buttons in one bordered pill. */
	.trs-segmented {
		display: inline-flex;
		gap: 2px;
		padding: 2px;
		border: 1px solid var(--_border);
		border-radius: 8px;
		background: var(--_surface);
	}

	.trs-button,
	.trs-segment {
		color: inherit;
		font: inherit;
		line-height: 1.2;
		cursor: pointer;
	}

	.trs-button {
		min-height: 30px;
		padding: 4px 12px;
		border: 1px solid var(--_border);
		border-radius: 8px;
		background: var(--_surface);
	}

	.trs-segment {
		min-height: 24px;
		padding: 2px 10px;
		border: 0;
		border-radius: 6px;
		background: transparent;
	}

	@media (hover: hover) {
		.trs-button:hover:not(:disabled, [aria-pressed='true']),
		.trs-segment:hover:not(:disabled, [aria-pressed='true']) {
			background: var(--_hover);
		}
	}

	.trs-segment[aria-pressed='true'],
	.trs-button[aria-pressed='true'] {
		border-color: var(--_accent);
		background: var(--_accent);
		color: var(--_accent-contrast);
	}

	.trs-button:focus-visible,
	.trs-segment:focus-visible {
		outline: 2px solid var(--_accent);
		outline-offset: 1px;
	}

	.trs-button:disabled,
	.trs-segment:disabled {
		cursor: default;
	}

	.trs-icon {
		min-width: 28px;
		padding-inline: 6px;
		font-size: 1.15em;
		line-height: 1;
	}

	/* All labels share one grid cell: the button is as wide as the longest, only one is visible. */
	.trs-current {
		display: inline-grid;
		align-items: center;
		justify-items: center;
	}

	.trs-current-label {
		grid-area: 1 / 1;
		visibility: hidden;
		white-space: nowrap;
	}

	.trs-current-shown {
		visibility: visible;
	}

	@media (pointer: coarse) {
		.trs-button {
			min-height: 36px;
		}

		.trs-segment {
			min-height: 30px;
		}

		/* Touch screens zoom with a pinch; the buttons would only take room. */
		.trs-zoom {
			display: none;
		}
	}

	/* Six presets in German or Russian still fit a phone-width component in one row. */
	/* The period dropdown replaces the preset buttons on narrow widths. */
	.trs-period-picker {
		display: none;
		gap: 6px;
		align-items: center;
		min-height: 30px;
		padding: 4px 10px;
		border: 1px solid var(--_border);
		border-radius: 8px;
		background: var(--_surface);
		color: inherit;
		font: inherit;
		line-height: 1.2;
		text-align: start;
		white-space: nowrap;
		cursor: pointer;
		appearance: none;
	}

	/* Highlighted like the preset buttons while a predefined range is chosen, plain for "Custom". */
	.trs-period-picker[data-active] {
		border-color: var(--_accent);
		background-color: var(--_accent);
		color: var(--_accent-contrast);
	}

	@media (hover: hover) {
		.trs-period-picker:hover:not(:disabled, [data-active]) {
			background-color: var(--_hover);
		}
	}

	.trs-period-picker:focus-visible {
		outline: 2px solid var(--_accent);
		outline-offset: 1px;
	}

	.trs-period-picker:disabled {
		cursor: default;
	}

	/* The picker's grid, in the top layer (placed by `onperiodsbeforetoggle`). */
	.trs-periods {
		position: fixed;
		inset: auto;
		box-sizing: border-box;
		margin: 0;
		padding: 8px;
		overflow: auto;
		border: 1px solid var(--_border);
		border-radius: 12px;
		background: var(--_surface);
		box-shadow: 0 8px 24px rgb(15 23 42 / 0.2);
		color: var(--_text);
		font-size: var(--trs-font-size, 13px);
	}

	/* Opens like a collapsible ruler: fades in, sliding out of its button. */
	.trs-periods:popover-open {
		animation: trs-open 160ms ease-out;
	}

	.trs-periods[data-side='below'] {
		--_slide: -6px;
	}

	@keyframes trs-open {
		from {
			opacity: 0;
			translate: 0 var(--_slide, 6px);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.trs-periods:popover-open {
			animation: none;
		}
	}

	.trs-periods-grid {
		display: grid;
		grid-template-columns: repeat(3, auto);
		gap: 2px 4px;
	}

	.trs-periods-heading {
		padding: 2px 10px 4px;
		color: var(--_muted);
		font-size: 0.85em;
		font-weight: 600;
	}

	.trs-period {
		min-height: 32px;
		padding: 4px 10px;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: start;
		cursor: pointer;
	}

	@media (hover: hover) {
		.trs-period:hover {
			background: var(--_hover);
		}
	}

	.trs-period:focus-visible {
		outline: 2px solid var(--_accent);
		outline-offset: -2px;
	}

	.trs-period[aria-pressed='true'] {
		background: var(--_accent);
		color: var(--_accent-contrast);
		font-weight: 600;
	}

	/* The range text as the ruler's toggle matches the dropdown beside it. */
	@media (pointer: coarse) {
		.trs-period-picker,
		.trs-disclosure {
			min-height: 36px;
		}

		.trs-period {
			min-height: 40px;
		}
	}

	/* Narrow (the slider is the container): all controls in one row — range text (up to two
	   lines, centered) · dropdown. */
	@container (max-width: 680px) {
		/* The presets give way to the dropdown. */
		.trs-preset-buttons,
		.trs-rolling {
			display: none;
		}

		.trs-period-picker {
			display: flex;
		}

		/* The empty first column mirrors the last, so the range text sits in the middle of the
		   toolbar; a text too long for that eats into the empty column first. */
		.trs-toolbar {
			display: grid;
			grid-template-columns: 1fr auto 1fr;
			grid-template-areas: '. text end';
			gap: 0;
		}

		.trs-range-text {
			min-width: 0;
			font-size: 0.95em;
			line-height: 1.15;
			white-space: normal;
		}

		.trs-range-text:not(.trs-disclosure),
		.trs-disclosure-text {
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 2;
			line-clamp: 2;
		}

		/* The date range in the middle, one dropdown with every choice on the right. */
		.trs-range-text {
			grid-area: text;
		}

		/* Without presets, the buttons take the dropdown's place. */
		.trs-period-picker,
		.trs-actions {
			grid-area: end;
			justify-self: end;
			margin-inline-start: 8px;
		}

		/* "This …", "Last …" and zoom live in the dropdown (and the wheel / pinch / keys). */
		.trs-toolbar:has(.trs-period-picker) .trs-actions {
			display: none;
		}
	}
</style>
