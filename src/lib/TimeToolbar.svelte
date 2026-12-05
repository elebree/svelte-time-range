<!--
	@component
	Internal: the bar of TimeRangeSlider. Preset buttons (on narrow widths, one period picker), the
	range text, and the current period, "last …" and zoom buttons; with a collapsible ruler, its
	pin while it is open. Works on the slider's state.
-->
<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';
	import { periodAt, PRESETS, ROLLING_WINDOWS, type Preset } from './core/calendar.js';
	import { getTimeRangeState, type CurrentKind } from './state.svelte.js';

	interface Props extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
		presets: readonly Preset[];
		/** The range text opens and closes the ruler with the id `controls`. */
		collapsible: boolean;
		/** With `collapsible`: the ruler is open. */
		expanded: boolean;
		/** With `collapsible`: the ruler stays open on a press outside. */
		pinned: boolean;
		controls: string;
	}

	let {
		presets,
		collapsible,
		expanded = $bindable(),
		pinned = $bindable(),
		controls,
		...rest
	}: Props = $props();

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

	/** The chosen period's column ('' for the periods themselves) and kind ('' for "Custom"). */
	const chosen = $derived.by(() => {
		const [column, kind] = selectValue.includes(':') ? selectValue.split(':') : ['', selectValue];
		return { column, kind: kind as Preset | '' };
	});

	/** The name of a period in `column`: "Month", "This month" or "Last 30 days". */
	function periodName(column: string, kind: Preset) {
		if (column === 'this') return text.current[kind];
		if (column === 'last') return text.rolling[kind];
		return text.presets[kind];
	}

	/** What the picker's button shows: the chosen period, or "Custom". */
	const periodText = $derived(
		chosen.kind ? periodName(chosen.column, chosen.kind) : text.customPreset
	);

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

	/** The kinds of the picker's rows, longest first. */
	const rowKinds = $derived([...presets].reverse());

	/** The picker's rows: per period, the period around the selection, the current one, the last one. */
	const periodRows = $derived(
		rowKinds.map((preset) => [
			{ value: preset, text: text.presets[preset], label: text.presets[preset] },
			{ value: `this:${preset}`, text: text.current[preset], label: text.current[preset] },
			{ value: `last:${preset}`, text: windowLengths[preset], label: text.rolling[preset] }
		])
	);

	/** Where the list opens: below its button, or above where there is more room (a control at the bottom of a map). */
	let periodsSide: 'below' | 'above' = $state('below');

	/**
	 * Opens on `periodsSide` of its button, aligned to its right edge and kept on screen. It
	 * sits in the top layer, so containers with `overflow: hidden` do not clip it.
	 */
	function onperiodsbeforetoggle(event: Event) {
		if ((event as ToggleEvent).newState !== 'open' || !periodsButton || !periodsPanel) return;
		const MARGIN = 8;
		const GAP = 4;
		const button = periodsButton.getBoundingClientRect();
		const viewportWidth = document.documentElement.clientWidth;
		const viewportHeight = window.innerHeight;
		periodsSide = button.top + button.bottom > viewportHeight ? 'above' : 'below';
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
		if ((event as ToggleEvent).newState !== 'open') return;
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

	// Touch: the periods of the chosen column scroll inside the button like a wheel, longest at
	// the top. They follow the finger across as many rows as it goes; the one in the button when
	// it lifts is chosen.

	/** Vertical travel before a touch scrolls the periods rather than taps the button, in px. */
	const SCROLL_SLOP = 6;
	/** The button's window onto the periods: one row high. */
	let reel: HTMLSpanElement | undefined = $state();
	/** A finger on the button: where it went down, the row it started on, the row height in px. */
	let reelTouch: {
		pointerId: number;
		x: number;
		y: number;
		from: number;
		rowHeight: number;
		scrolling: boolean;
	} | null = null;
	/** Where the periods are while a finger scrolls them, in rows from the first; else null. */
	let reelPosition: number | null = $state(null);
	/** The periods were just scrolled: a click that may still follow must not open the list. */
	let reelScrolled = false;

	/** The periods that scroll in the button: those of the chosen period's column. */
	const reelItems = $derived(rowKinds.map((preset) => periodName(chosen.column, preset)));
	/** The chosen period's row; "Custom" has none. */
	const chosenRow = $derived(chosen.kind ? rowKinds.indexOf(chosen.kind) : null);

	/** Where a custom range sits among the periods: between the longer and the shorter ones. */
	function customRow() {
		const length = range.end - range.start;
		const middle = (range.start + range.end) / 2;
		const longer = rowKinds.filter((preset) => {
			const [a, b] = periodAt(range.zone, middle, preset, range.firstDay);
			return b - a > length;
		});
		return longer.length - 0.5;
	}

	function onreelpointerdown(event: PointerEvent) {
		reelScrolled = false;
		const rowHeight = reel?.clientHeight ?? 0;
		reelTouch =
			event.pointerType !== 'mouse' && event.isPrimary && !disabled && rowHeight > 0
				? {
						pointerId: event.pointerId,
						x: event.clientX,
						y: event.clientY,
						from: chosenRow ?? customRow(),
						rowHeight,
						scrolling: false
					}
				: null;
	}

	function onreelpointermove(event: PointerEvent) {
		const touch = reelTouch;
		if (event.pointerId !== touch?.pointerId) return;
		// Taken here: not a swipe on the bar, which would open or close a collapsible ruler.
		event.preventDefault();
		const dy = event.clientY - touch.y;
		if (!touch.scrolling) {
			if (Math.abs(dy) < SCROLL_SLOP) return;
			// Mostly sideways: neither a tap nor a scroll.
			if (Math.abs(dy) < 2 * Math.abs(event.clientX - touch.x)) {
				reelTouch = null;
				return;
			}
			touch.scrolling = true;
			reelScrolled = true;
		}
		// Moving up brings the shorter periods below into the button. Past either end the
		// periods move a third as far, up to half a row.
		const last = rowKinds.length - 1;
		const position = touch.from - dy / touch.rowHeight;
		const beyond = position - Math.min(Math.max(position, 0), last);
		reelPosition = Math.min(Math.max(position - beyond + beyond / 3, -0.5), last + 0.5);
	}

	/** Chooses the period in the button; the periods settle on it (or slide back). */
	function onreelpointerup(event: PointerEvent) {
		if (event.pointerId !== reelTouch?.pointerId) return;
		reelTouch = null;
		if (reelPosition === null) return;
		const row = Math.round(Math.min(Math.max(reelPosition, 0), rowKinds.length - 1));
		reelPosition = null;
		const kind = rowKinds[row]!;
		if (kind !== chosen.kind) onselectchange(chosen.column ? `${chosen.column}:${kind}` : kind);
	}

	function onreelpointercancel(event: PointerEvent) {
		if (event.pointerId !== reelTouch?.pointerId) return;
		reelTouch = null;
		reelPosition = null;
	}

	function onreelclick(event: MouseEvent) {
		if (!reelScrolled) return;
		reelScrolled = false;
		// A click from the keyboard (no pointer, detail 0) does not end a scroll.
		if (event.detail === 0) return;
		event.preventDefault();
	}

	/**
	 * The previous and next periods, for the step buttons of a closed ruler on phones: named by
	 * where they go ("Mar 2025"), and disabled beyond `min` / `max`.
	 */
	const steps = $derived(
		([-1, 1] as const).map((direction) => {
			const { start, end, within } = range.adjacent(direction);
			return { direction, name: range.textOf(start, end), within };
		})
	);
</script>

<div {...rest} class="trs-toolbar" data-collapsible={collapsible || undefined}>
	{#if collapsible && expanded}
		<!-- Pinned, the open ruler stays open while the user works elsewhere (pans a map). Just an
		     icon; its name is the timeline's, pressed or not. -->
		<button
			type="button"
			class="trs-pin"
			aria-pressed={pinned}
			aria-label={text.timeline}
			onclick={() => (pinned = !pinned)}
		>
			<svg viewBox="0 0 16 16" aria-hidden="true">
				<path class="trs-pin-head" d="M6.5 2v4L4 9h8L9.5 6V2z" />
				<path d="M5 2h6M8 9v5" />
			</svg>
		</button>
	{:else if collapsible}
		<!-- On phones (touch, narrow), while the ruler is closed: the previous and next period,
		     without opening it. Just icons; each is named by the period it goes to. -->
		<div class="trs-steps" data-active={selectValue !== '' || undefined}>
			{#each steps as { direction, name, within } (direction)}
				<button
					type="button"
					class="trs-step"
					aria-label={name}
					disabled={disabled || !within}
					onclick={() => range.shift(direction)}
				>
					<svg viewBox="0 0 16 16" aria-hidden="true">
						<path d={direction < 0 ? 'M10 3.5 5.5 8l4.5 4.5' : 'M6 3.5l4.5 4.5L6 12.5'} />
					</svg>
				</button>
			{/each}
		</div>
	{/if}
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
		<!-- Narrow widths: one button opens every choice in a grid (Period · Current · Recent).
		     On touch screens, its periods also scroll under a finger, like a wheel. -->
		<button
			bind:this={periodsButton}
			type="button"
			class="trs-period-picker"
			data-active={selectValue !== '' || undefined}
			aria-label="{text.presetGroup}: {periodText}"
			aria-haspopup="dialog"
			popovertarget="{uid}-periods"
			{disabled}
			onpointerdown={onreelpointerdown}
			onpointermove={onreelpointermove}
			onpointerup={onreelpointerup}
			onpointercancel={onreelpointercancel}
			onclick={onreelclick}
		>
			<span
				bind:this={reel}
				class="trs-period-reel"
				data-scrolling={reelPosition !== null || undefined}
				aria-hidden="true"
			>
				<!-- A new column starts in place, without scrolling there from another column's row. -->
				{#key chosen.column}
					<span
						class="trs-period-strip"
						data-hidden={(chosenRow === null && reelPosition === null) || undefined}
						style:--_position={reelPosition ?? chosenRow ?? 0}
					>
						{#each reelItems as item, i (i)}<span>{item}</span>{/each}
					</span>
				{/key}
				{#if chosenRow === null}
					<span data-hidden={reelPosition !== null || undefined}>{text.customPreset}</span>
				{/if}
			</span>
			<!-- Up and down: the periods scroll, and the list opens above or below. -->
			<svg class="trs-updown" viewBox="0 0 8 12" aria-hidden="true">
				<path d="M1 4.5 4 1.5 7 4.5M1 7.5 4 10.5 7 7.5" />
			</svg>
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

	/* Icon buttons at the start of a collapsible bar: the pin, or previous and next. */
	.trs-pin,
	.trs-step {
		display: inline-flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 30px;
		height: 30px;
		padding: 0;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}

	.trs-pin svg,
	.trs-step svg {
		width: 16px;
		height: 16px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	/* The pin: tilted and muted while a press outside closes the ruler, upright and filled in
	   the accent while pinned. */
	.trs-pin {
		color: var(--_muted);
	}

	.trs-pin svg {
		rotate: 45deg;
		transition: rotate 160ms ease;
	}

	.trs-pin[aria-pressed='true'] {
		color: var(--_accent);
	}

	.trs-pin[aria-pressed='true'] svg {
		rotate: 0deg;
	}

	.trs-pin[aria-pressed='true'] .trs-pin-head {
		fill: currentColor;
	}

	/* Previous and next: on phones only (see below). One button with two sides, bordered like
	   the period picker across the bar, and as high. */
	.trs-steps {
		display: none;
		border: 1px solid var(--_border);
		border-radius: 8px;
		background: var(--_surface);
	}

	.trs-step {
		width: 34px;
		height: 28px;
		border-radius: 7px 0 0 7px;
	}

	.trs-step + .trs-step {
		border-left: 1px solid var(--_border);
		border-radius: 0 7px 7px 0;
	}

	.trs-step svg {
		stroke-width: 2;
	}

	.trs-step:disabled {
		cursor: default;
	}

	.trs-step:disabled svg {
		opacity: 0.4;
	}

	/* Filled in the accent like the period picker, while it is (a predefined range). */
	.trs-steps[data-active] {
		border-color: var(--_accent);
		background: var(--_accent);
		color: var(--_accent-contrast);
	}

	.trs-steps[data-active] .trs-step + .trs-step {
		border-left-color: color-mix(in srgb, var(--_accent-contrast) 40%, var(--_accent));
	}

	.trs-steps[data-active] .trs-step:focus-visible {
		outline-color: var(--_accent-contrast);
	}

	@media (pointer: coarse) {
		@container (max-width: 680px) {
			.trs-steps {
				display: flex;
			}
		}
	}

	@media (hover: hover) {
		.trs-pin:hover,
		.trs-step:hover:not(:disabled) {
			background: var(--_hover);
		}

		.trs-steps[data-active] .trs-step:hover:not(:disabled) {
			background: color-mix(in srgb, var(--_accent-contrast) 15%, var(--_accent));
		}
	}

	.trs-pin:focus-visible,
	.trs-step:focus-visible {
		outline: 2px solid var(--_accent);
		outline-offset: 1px;
	}

	/* Inside the pair, so the outline does not cover the other side. */
	.trs-step:focus-visible {
		outline-offset: -2px;
	}

	@media (prefers-reduced-motion: reduce) {
		.trs-pin svg {
			transition: none;
		}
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

	/* On phones (touch, narrow), the sheet's grabber shows that the bar pulls open and shut. */
	@media (pointer: coarse) {
		@container (max-width: 680px) {
			.trs-disclosure .trs-chevron {
				display: none;
			}
		}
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
		/* One row of the periods that scroll in it: the button's height within its border. */
		--_row: 28px;
		display: none;
		gap: 6px;
		align-items: center;
		min-height: 30px;
		padding: 0 10px;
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
		/* Takes vertical swipes itself (they scroll the periods), not the page. */
		touch-action: pan-x;
	}

	/* A window one row high onto the periods; they fade out at its edges as they scroll. */
	.trs-period-reel {
		display: grid;
		grid-template: var(--_row) / auto;
		overflow: hidden;
		mask-image: linear-gradient(transparent, #000 20%, #000 80%, transparent);
	}

	/* "Custom" over the periods, which still give the button its width. */
	.trs-period-reel > * {
		grid-area: 1 / 1;
	}

	.trs-period-reel [data-hidden] {
		visibility: hidden;
	}

	/* All periods of the column, one per row, moved so that the one at `--_position` shows. */
	.trs-period-strip {
		display: flex;
		flex-direction: column;
		align-self: start;
		translate: 0 calc(var(--_position) * var(--_row) * -1);
		/* Settles on a row once the finger lifts; under the finger it follows at once. */
		transition: translate 200ms ease-out;
	}

	.trs-period-reel[data-scrolling] .trs-period-strip {
		transition: none;
	}

	@media (prefers-reduced-motion: reduce) {
		.trs-period-strip {
			transition: none;
		}
	}

	.trs-period-strip > *,
	.trs-period-reel > :not(.trs-period-strip) {
		display: flex;
		align-items: center;
		height: var(--_row);
	}

	.trs-updown {
		flex: none;
		width: 8px;
		height: 12px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
		stroke-linejoin: round;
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

		.trs-pin {
			width: 36px;
			height: 36px;
		}

		.trs-step {
			width: 40px;
			height: 34px;
		}

		.trs-period-picker {
			--_row: 34px;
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

		/* The first column (empty, or the pin of an open collapsible ruler) mirrors the last, so
		   the range text sits in the middle of the toolbar; a text too long for that eats into
		   the first column first. */
		.trs-toolbar {
			display: grid;
			grid-template-columns: 1fr auto 1fr;
			grid-template-areas: 'start text end';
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

		.trs-pin,
		.trs-steps {
			grid-area: start;
			justify-self: start;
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
