<!--
	@component
	A zoomable timeline for picking a half-open time range `[from, to)`, with a toolbar of presets
	below it. The timeline alone is TimeRuler; see there for pointer and keyboard input.

	- While dragging, the range text already shows where the range will land.
	- With `ruler="collapsible"`, the slider is a compact card with just the toolbar; its
	  range text (or pulling the bar up) opens the ruler. On narrow widths the toolbar sits on top
	  of the ruler, as a sheet.

	```svelte
	<TimeRangeSlider bind:from bind:to timeZone="Europe/Berlin" onchange={({ from, to }) => load(from, to)} />
	```
-->
<script lang="ts">
	import { flushSync, untrack } from 'svelte';
	import { on } from 'svelte/events';
	import TimeRuler from './TimeRuler.svelte';
	import TimeToolbar from './TimeToolbar.svelte';
	import { PRESETS, type Preset } from './core/calendar.js';
	import { attributesOf, setTimeRangeState, TimeRangeState } from './state.svelte.js';
	import type { TimeRangeSliderProps } from './types.js';

	let {
		from = $bindable(),
		to = $bindable(),
		draft = $bindable(null),
		presets = PRESETS,
		toolbar = true,
		ruler = 'always',
		expanded = $bindable(false),
		pinned = $bindable(false),
		snapThreshold,
		data,
		chart,
		aggregate,
		valueLabel,
		formatValue,
		class: className,
		...rest
	}: TimeRangeSliderProps = $props();

	/** Unique per instance, for the ruler's id. */
	const uid = $props.id();

	/** Shared with the ruler and the toolbar. */
	const range = new TimeRangeState(() => rest, {
		get from() {
			return from;
		},
		get to() {
			return to;
		},
		get draft() {
			return draft;
		},
		write(a, b) {
			from = a;
			to = b;
		},
		writeDraft(value) {
			draft = value;
		}
	});
	setTimeRangeState(range);
	const attributes = $derived(attributesOf(rest));

	// ── Collapsible ruler (e.g. over a map on a phone) ───────────────────────────

	let root: HTMLDivElement | undefined = $state();
	/** The range text opens and closes the ruler. */
	const collapsible = $derived(ruler === 'collapsible');
	/** The ruler is shown: always, unless collapsible and closed. */
	const open = $derived(!collapsible || expanded);

	function onrootkeydown(event: KeyboardEvent) {
		if (!collapsible || !open || event.key !== 'Escape') return;
		expanded = false;
		root?.querySelector<HTMLElement>('.trs-disclosure')?.focus();
	}

	// Unless pinned, pressing anywhere outside the open control (on the map) closes it again.
	$effect(() => {
		if (!collapsible || pinned || !open) return;
		return on(document, 'pointerdown', (event) => {
			if (root && !root.contains(event.target as Node)) expanded = false;
		});
	});

	// Touch: pulling the bar up opens the ruler; pulling the bar or the ruler down closes it. The
	// card follows the finger (on narrow widths a sheet, whose toolbar rides on top of the ruler),
	// then settles open or closed: the way the finger last moved, or the nearer one if it rested.
	// On the ruler, a drag along the timeline is never a pull.

	/** Vertical travel before a touch pulls, in px; less is a tap. */
	const PULL_SLOP = 8;
	/** A finger that still moved this many ms before lifting settles the way it went. */
	const FLICK_TIME = 100;
	const SETTLE_DURATION = 200;

	/** The finger on the bar or the ruler, and where it went down. */
	let pull: {
		pointerId: number;
		x: number;
		y: number;
		/** Pulling: where the card was open to when it started, and the finger then. */
		from?: number;
		anchorY?: number;
		/** The last move: its direction and when. */
		lastDy: number;
		lastTime: number;
	} | null = null;
	/** The open card's ruler and the gap above or below it, in px: measured as a pull starts. */
	let sheet = $state.raw({ full: 0, gap: 0 });
	/** How far the card is open while pulled or settling (gap and ruler), in px; else null. */
	let pulled: number | null = $state(null);
	/** Settling: whether to open, and the frame that moves it. */
	let settling: { opening: boolean; frame: number } | null = null;
	/** The ruler was opened by a pull: it does not also fade in once it settles. */
	let pullOpened = $state(false);
	/** A pull just moved the card: a click that may still follow must not toggle it back. */
	let swiped = false;

	const rulerOf = () => root?.querySelector<HTMLElement>(':scope > .trs-ruler') ?? null;

	function stopSettling() {
		if (settling) cancelAnimationFrame(settling.frame);
		settling = null;
	}

	/** Opens or closes the card, from where it was pulled to. */
	function settle(opening: boolean) {
		stopSettling();
		expanded = opening;
		const from = pulled;
		const to = opening ? sheet.full : 0;
		if (from === null || matchMedia('(prefers-reduced-motion: reduce)').matches) {
			pulled = null;
			return;
		}
		const start = performance.now();
		const duration = SETTLE_DURATION * Math.min(1, Math.abs(to - from) / (sheet.full || 1));
		const step = (now: number) => {
			const t = duration > 0 ? Math.min(1, (now - start) / duration) : 1;
			pulled = from + (to - from) * (1 - (1 - t) ** 3);
			if (t < 1) settling = { opening, frame: requestAnimationFrame(step) };
			else {
				settling = null;
				pulled = null;
			}
		};
		settling = { opening, frame: requestAnimationFrame(step) };
	}

	// Opened or closed another way while settling (the range text, Escape, a press outside).
	$effect(() => {
		const target = expanded;
		untrack(() => {
			if (settling && settling.opening !== target) {
				stopSettling();
				pulled = null;
			}
		});
	});

	// Opened by a pull until it closes.
	$effect(() => {
		if (!open && pulled === null) pullOpened = false;
	});

	function onpullstart(event: PointerEvent) {
		swiped = false;
		pull =
			collapsible && event.pointerType !== 'mouse' && event.isPrimary
				? { pointerId: event.pointerId, x: event.clientX, y: event.clientY, lastDy: 0, lastTime: 0 }
				: null;
	}

	/** Shows the ruler for pulling, from where the card is now, and measures it open. */
	function startPulling(touch: NonNullable<typeof pull>, y: number) {
		const ruler = rulerOf();
		if (!root || !ruler) return false;
		stopSettling();
		swiped = true;
		pullOpened = true;
		if (pulled === null) {
			const gap = parseFloat(getComputedStyle(root).rowGap) || 0;
			if (open) {
				sheet = { full: ruler.offsetHeight + gap, gap };
				pulled = sheet.full;
			} else {
				// Shown at no height, to measure it.
				pulled = 0;
				flushSync();
				sheet = { full: ruler.scrollHeight + gap, gap };
			}
		}
		touch.from = pulled;
		touch.anchorY = y;
		return true;
	}

	function onpullmove(event: PointerEvent) {
		const touch = pull;
		if (event.pointerId !== touch?.pointerId) return;
		// The ruler marks the moves of a drag along it (or a pinch): not a pull.
		if (event.defaultPrevented) {
			pull = null;
			if (touch.from !== undefined) settle(touch.from > sheet.full / 2);
			return;
		}
		if (touch.from === undefined) {
			const dy = event.clientY - touch.y;
			// Mostly vertical, so a sideways slip does not count.
			if (Math.abs(dy) < PULL_SLOP || Math.abs(dy) < 2 * Math.abs(event.clientX - touch.x)) return;
			if (!startPulling(touch, event.clientY)) {
				pull = null;
				return;
			}
		}
		const next = touch.from! - (event.clientY - touch.anchorY!);
		const value = Math.min(Math.max(next, 0), sheet.full);
		if (value !== pulled) {
			touch.lastDy = value - (pulled ?? 0) > 0 ? -1 : 1;
			touch.lastTime = event.timeStamp;
		}
		pulled = value;
	}

	function onpullend(event: PointerEvent) {
		const touch = pull;
		if (event.pointerId !== touch?.pointerId) return;
		pull = null;
		if (touch.from === undefined || pulled === null) return;
		const moving = event.timeStamp - touch.lastTime < FLICK_TIME && touch.lastDy !== 0;
		settle(moving ? touch.lastDy < 0 : pulled > sheet.full / 2);
	}

	function onpullcancel(event: PointerEvent) {
		const touch = pull;
		if (event.pointerId !== touch?.pointerId) return;
		pull = null;
		if (touch.from !== undefined) settle(touch.from > sheet.full / 2);
	}

	function onpullclick(event: MouseEvent) {
		if (!swiped) return;
		swiped = false;
		// A click from the keyboard (no pointer, detail 0) does not end a pull.
		if (event.detail === 0) return;
		event.preventDefault();
		event.stopPropagation();
	}

	const pullHandlers = {
		onpointerdown: onpullstart,
		onpointermove: onpullmove,
		onpointerup: onpullend,
		onpointercancel: onpullcancel,
		onclickcapture: onpullclick
	};

	// ── Public API (via bind:this) ───────────────────────────────────────────────

	/** Zooms by `factor` (< 1 zooms in) around `anchorX` px (default: the center). */
	export function zoom(factor: number, anchorX?: number) {
		range.zoom(factor, anchorX);
	}

	export function zoomIn() {
		range.zoomIn();
	}

	export function zoomOut() {
		range.zoomOut();
	}

	/** Selects the calendar period of `preset` that contains `at` (default: the middle of the range). */
	export function selectPreset(preset: Preset, at?: Date | number) {
		range.selectPreset(preset, at);
	}

	/**
	 * Moves the range to the previous (-1) or next (1) period of the same length. The selection
	 * slides there; `from`, `to` and `onchange` get the new range at once.
	 */
	export function shift(direction: 1 | -1) {
		range.shift(direction);
	}

	/** Centers and zooms the timeline on the selected range. */
	export function reveal() {
		range.reveal();
	}

	/**
	 * Moves the selection to the current period of its kind: this hour, day, week, month, quarter or year.
	 * Other ranges keep their duration and move by whole durations until they contain now.
	 * Also switches on "current" mode, in which presets select the current period of their kind.
	 */
	export function selectCurrent() {
		range.selectCurrent();
	}

	/**
	 * Selects the "last …" window ending now: of `kind`, or of the selection's kind ("This week"
	 * → last 7 days). Other ranges keep their length and are moved to end now.
	 */
	export function selectRolling(kind?: Preset) {
		range.selectRolling(kind);
	}
</script>

<div
	{...attributes}
	bind:this={root}
	class={['trs', className]}
	data-disabled={range.disabled || undefined}
	data-collapsible={collapsible || undefined}
	style:row-gap={pulled === null ? undefined : `${Math.min(pulled, sheet.gap)}px`}
	onkeydown={onrootkeydown}
>
	<!-- Collapsible: the ruler opens above the toolbar, so a control at the bottom of a map grows
	     upwards; on narrow widths below it, as a sheet whose toolbar rides on top. -->
	<!-- On a collapsible card, pulling the ruler down closes it: a touch shortcut for the range text button. -->
	<TimeRuler
		id="{uid}-ruler"
		hidden={!open && pulled === null}
		data-pulled={pulled !== null ? 'pulling' : open && pullOpened ? 'open' : undefined}
		style={pulled === null ? undefined : `height: ${Math.max(0, pulled - sheet.gap)}px`}
		{snapThreshold}
		{data}
		{chart}
		{aggregate}
		{valueLabel}
		{formatValue}
		{...pullHandlers}
	/>

	<!-- A collapsible ruler needs the toolbar: its range text is the toggle. -->
	{#if toolbar || collapsible}
		<!-- On a collapsible card, pulling the bar opens or closes the ruler: a touch shortcut for the range text button. -->
		<TimeToolbar
			{presets}
			{collapsible}
			bind:expanded
			bind:pinned
			controls="{uid}-ruler"
			{...pullHandlers}
		/>
	{/if}

	{#if collapsible}
		<!-- On phones, a grabber at the top of the sheet says it can be pulled; it pulls like the bar. -->
		<div class="trs-grabber" aria-hidden="true" {...pullHandlers}></div>
	{/if}

	<div class="trs-visually-hidden" role="status">{range.announcement}</div>
</div>

<style>
	.trs {
		/* Public theme variables (all optional): --trs-accent, --trs-accent-contrast, --trs-text,
		   --trs-muted, --trs-border, --trs-surface, --trs-track-background, --trs-selection,
		   --trs-tick, --trs-now, --trs-chart, --trs-chart-muted, --trs-height, --trs-radius,
		   --trs-font-size; for a collapsible ruler's card --trs-card-padding,
		   --trs-card-border-width and --trs-card-radius.
		   Defaults follow the page's color-scheme. TimeRuler defines those it uses itself, for
		   use on its own (keep in sync). */
		--_accent: var(--trs-accent, light-dark(#2563eb, #60a5fa));
		--_accent-contrast: var(--trs-accent-contrast, light-dark(#ffffff, #0b1220));
		--_text: var(--trs-text, light-dark(#0f172a, #e2e8f0));
		--_muted: var(--trs-muted, light-dark(#64748b, #94a3b8));
		--_border: var(--trs-border, light-dark(#cbd5e1, #334155));
		--_surface: var(--trs-surface, light-dark(#ffffff, #1e293b));
		--_track: var(--trs-track-background, light-dark(#f8fafc, #0f172a));
		--_hover: color-mix(in srgb, var(--_text) 6%, var(--_surface));

		display: flex;
		flex-direction: column;
		gap: 8px;
		min-width: 0;
		color: var(--_text);
		font-size: var(--trs-font-size, 13px);
		/* The toolbar adapts to the width of the component, not of the screen (see @container). */
		container-type: inline-size;
		position: relative;
	}

	.trs[data-disabled] {
		opacity: 0.6;
	}

	/* Collapsible: a floating card for use over a map or image. */
	.trs[data-collapsible] {
		padding: var(--trs-card-padding, 8px);
		border: 1px solid var(--_border);
		/* E.g. `1px 0 0` and `12px 12px 0 0` for a full-width sheet at the bottom of a phone. */
		border-width: var(--trs-card-border-width, 1px);
		border-radius: var(--trs-card-radius, 12px);
		background: var(--_surface);
		box-shadow: 0 4px 16px rgb(15 23 42 / 0.16);
	}

	/* Its timeline takes vertical swipes itself (they close the ruler), not the page. */
	.trs[data-collapsible] :global(.trs-track) {
		touch-action: none;
	}

	/* Narrow (a phone): a sheet, with the toolbar on top of the ruler. Pulling the toolbar up
	   reveals the ruler below it. */
	@container (max-width: 680px) {
		.trs[data-collapsible] > :global(.trs-toolbar) {
			order: -1;
		}
	}

	/* The grabber: on phones (touch, narrow) only, where the toolbar's chevron gives way to it. */
	.trs-grabber {
		display: none;
	}

	@media (pointer: coarse) {
		@container (max-width: 680px) {
			/* A strip along the top edge of the sheet, with a short line in the middle. */
			.trs-grabber {
				display: block;
				position: absolute;
				top: 0;
				right: 0;
				left: 0;
				height: 14px;
				touch-action: none;
			}

			.trs-grabber::before {
				content: '';
				position: absolute;
				top: 5px;
				left: 50%;
				width: 32px;
				height: 4px;
				border-radius: 2px;
				background: color-mix(in srgb, var(--_muted) 55%, transparent);
				translate: -50% 0;
			}

			/* Room for the grabber above the toolbar. */
			.trs[data-collapsible] > :global(.trs-toolbar) {
				margin-top: 6px;
			}
		}
	}

	.trs[data-collapsible] > :global(.trs-ruler:not([hidden], [data-pulled])) {
		animation: trs-open 160ms ease-out;
	}

	/* While pulled or settling: as much of the ruler as the card is open, from its top. */
	.trs > :global(.trs-ruler[data-pulled='pulling']) {
		overflow: hidden;
	}

	.trs > :global(.trs-ruler[data-pulled='pulling'] > *) {
		flex-shrink: 0;
	}

	/* Fades in, sliding out of the control that opened it: up by default, down with `--_slide`. */
	@keyframes trs-open {
		from {
			opacity: 0;
			translate: 0 var(--_slide, 6px);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.trs[data-collapsible] > :global(.trs-ruler:not([hidden])) {
			animation: none;
		}
	}

	.trs-visually-hidden {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		padding: 0;
		overflow: hidden;
		clip-path: inset(50%);
		border: 0;
		white-space: nowrap;
	}
</style>
