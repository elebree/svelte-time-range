<!--
	@component
	The zoomable timeline of TimeRangeSlider on its own, without the toolbar: for a layout of your
	own, or your own buttons (see the methods, via `bind:this`).

	- Drag the knobs at the top to resize the range; drag the selection anywhere below them to move
	  it (however narrow); drag the empty timeline to scroll. Dragging near an edge scrolls the
	  timeline along; a range left outside the view is brought back.
	- Click the empty timeline to move the range there, double-click to pick the period under the
	  pointer. Wheel / pinch zooms, horizontal wheel scrolls.
	- When a drag ends, edges within `snapThreshold` px of a tick (major or minor) snap to it. While
	  dragging, the ruler already shows where the range will land.
	- Keyboard: arrow keys on the handles step to the previous / next tick (Shift: labelled tick);
	  on the selection they move to the previous / next period. `+` / `-` zoom.

	```svelte
	<TimeRuler bind:from bind:to timeZone="Europe/Berlin" onchange={({ from, to }) => load(from, to)} />
	```
-->
<script lang="ts">
	import { on } from 'svelte/events';
	import TimeAxis from './TimeAxis.svelte';
	import TimeChart from './TimeChart.svelte';
	import { aggregateRange, binSeries, chooseBinInterval, prepareSeries } from './core/chart.js';
	import {
		adjacentRange,
		floorTime,
		nearestBoundary,
		periodAt,
		presetInterval,
		snapTime,
		stepBoundary,
		type Interval,
		type Preset
	} from './core/calendar.js';
	import { formatDateTime, formatRangeText } from './core/format.js';
	import { computeAxis } from './core/ticks.js';
	import { clamp, clampView, timeAt, xAt, zoomLevel } from './core/viewport.js';
	import { attributesOf, getTimeRangeState, TimeRangeState, type Span } from './state.svelte.js';
	import type { TimeRulerProps } from './types.js';

	let {
		from = $bindable(),
		to = $bindable(),
		draft = $bindable(null),
		snapThreshold = 10,
		data,
		chart = 'bar',
		aggregate = 'sum',
		valueLabel,
		formatValue,
		class: className,
		...rest
	}: TimeRulerProps = $props();

	/**
	 * Inside a TimeRangeSlider, the slider's state, which its toolbar shares; the slider passes
	 * the value and its options there, not here. On its own, the ruler keeps its own state.
	 */
	const shared = getTimeRangeState();
	const range =
		shared ??
		new TimeRangeState(() => rest, {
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
	const attributes = $derived(attributesOf(rest));

	/** Unique per instance, for SVG ids. */
	const uid = $props.id();

	const FONT_SIZE = 11;
	/** Grab distance around a handle, in px. */
	const HANDLE_REACH = { mouse: 13, touch: 22 };
	/**
	 * Height of the strip at the top of the timeline that holds the handles, in px. Edges can only
	 * be resized there; below it, the selection is moved, however narrow it is.
	 */
	const HANDLE_STRIP = { mouse: 24, touch: 30 };
	/** Narrow selections can still be grabbed across at least this width (below the strip), in px. */
	const MIN_GRAB_WIDTH = 16;
	/** Movement before a press becomes a drag, in px. */
	const DRAG_THRESHOLD = { mouse: 2, touch: 6 };
	/** Wheel zoom per pixel of wheel delta (100 px ≈ one notch ≈ ×1.2). */
	const WHEEL_ZOOM = 0.0018;
	const PINCH_WHEEL_ZOOM = 0.008;
	/** Width of the zone at each edge in which a drag scrolls the timeline, in px. */
	const EDGE_ZONE = 32;
	/** Scroll speed at the edge while dragging, in px per second (up to twice that beyond it). */
	const EDGE_SPEED = 480;

	// ── Axis ─────────────────────────────────────────────────────────────────────

	let height = $state(0);

	const axis = $derived(
		range.width > 0
			? computeAxis({
					zone: range.zone,
					start: timeAt(range.view, range.width, 0),
					end: timeAt(range.view, range.width, range.width),
					width: range.width,
					locale: range.lang,
					weekStartsOn: range.firstDay,
					fontSize: FONT_SIZE
				})
			: null
	);
	/** The labelled ticks; Shift + arrow keys step by these. */
	const majorInterval: Interval = $derived(
		axis?.interval ?? presetInterval(zoomLevel(range.view.span))
	);
	/** The finest visible ticks; snapping and arrow keys use these. */
	const fineInterval: Interval = $derived(axis?.minor ?? majorInterval);

	// ── Range ────────────────────────────────────────────────────────────────────

	/** While this ruler is dragged: the range under the pointer (also the `draft`). */
	let dragged: Span | null = $state.raw(null);
	/** The range the sliders tell screen readers about: the one being dragged here, else the value. */
	const current: Span = $derived(dragged ?? { start: range.start, end: range.end });
	/**
	 * Where the selection is drawn: on its way while an animation of this ruler runs, under the
	 * pointer while dragged here, as a ruler that shares `draft` draws it, else the value.
	 */
	const shown: Span = $derived(range.drawn ?? dragged ?? range.draft ?? current);
	/**
	 * The labels to highlight: where a drag will land, where an animation of this ruler goes,
	 * else as the selection is drawn (also the draft of a ruler that shares it).
	 */
	const highlighted: Span = $derived(range.dropPreview ?? (range.drawn ? current : shown));

	// ── Chart ────────────────────────────────────────────────────────────────────

	/** Gap between the handle strip and the top of the chart, in px. */
	const CHART_TOP = 30;
	/** Height of the label row below the axis line, in px (as in TimeAxis). */
	const LABEL_ROW = 22;

	const series = $derived(data ? prepareSeries(data) : null);
	const bins = $derived(
		series && range.width > 0
			? binSeries(
					series,
					range.zone,
					timeAt(range.view, range.width, 0),
					timeAt(range.view, range.width, range.width),
					chooseBinInterval(range.view.span / range.width),
					aggregate,
					range.firstDay
				)
			: []
	);
	const valueFormat = $derived(
		new Intl.NumberFormat(range.lang as string | string[] | undefined, {
			maximumFractionDigits: 2
		})
	);
	const compactFormat = $derived(
		new Intl.NumberFormat(range.lang as string | string[] | undefined, {
			notation: 'compact',
			maximumFractionDigits: 1
		})
	);
	const formatChartValue = (value: number) =>
		(formatValue ? formatValue(value) : valueFormat.format(value)) +
		(valueLabel ? ` ${valueLabel}` : '');
	const formatScale = (value: number) =>
		formatValue ? formatValue(value) : compactFormat.format(value);

	/** The aggregated value inside the selection, for screen readers. */
	const selectionValue = $derived(
		series ? aggregateRange(series, current.start, current.end, aggregate) : null
	);
	const selectionText = $derived.by(() => {
		const text = dragged ? range.textOf(dragged.start, dragged.end) : range.rangeText;
		return selectionValue === null ? text : `${text}, ${formatChartValue(selectionValue)}`;
	});

	/** Pointer position over the track while hovering (not dragging), for the chart tooltip. */
	let hoverX: number | null = $state(null);
	const hoveredIndex = $derived.by(() => {
		if (hoverX === null || dragging !== null || bins.length === 0) return null;
		const time = timeAt(range.view, range.width, hoverX);
		const index = bins.findIndex((bin) => bin.start <= time && time < bin.end);
		return index >= 0 && bins[index]!.value !== null ? index : null;
	});
	const hoveredBin = $derived(hoveredIndex === null ? null : bins[hoveredIndex]!);
	let tooltipWidth = $state(0);
	const tooltipX = $derived(
		hoveredBin
			? clamp(
					(xAt(range.view, range.width, hoveredBin.start) +
						xAt(range.view, range.width, hoveredBin.end)) /
						2 -
						tooltipWidth / 2,
					4,
					range.width - tooltipWidth - 4
				)
			: 0
	);

	function onhover(event: PointerEvent) {
		hoverX = series && event.pointerType !== 'touch' && !pointers.size ? localX(event) : null;
	}

	// ── Geometry ─────────────────────────────────────────────────────────────────

	/** Keeps far off-screen positions small; the track clips everything outside anyway. */
	const onTrack = (x: number) => clamp(x, -64, range.width + 64);
	const startX = $derived(onTrack(xAt(range.view, range.width, shown.start)));
	const endX = $derived(onTrack(xAt(range.view, range.width, shown.end)));
	const lowerX = $derived(
		Number.isFinite(range.lowerBound)
			? onTrack(xAt(range.view, range.width, range.lowerBound))
			: -64
	);
	const upperX = $derived(
		Number.isFinite(range.upperBound)
			? onTrack(xAt(range.view, range.width, range.upperBound))
			: range.width + 64
	);
	const viewStart = $derived(range.view.center - range.view.span / 2);
	const viewEnd = $derived(range.view.center + range.view.span / 2);
	/** The "now" marker; drawn above the chart, below the selection. */
	const nowX = $derived(range.width > 0 ? xAt(range.view, range.width, range.now) : -1);

	// ── Pointer input ────────────────────────────────────────────────────────────

	type DragKind = 'from' | 'to' | 'move' | 'pan';

	interface DragGesture {
		type: 'drag';
		kind: DragKind;
		pointerId: number;
		originX: number;
		originY: number;
		/** Touch or pen: a first move that is mostly vertical is not a drag. */
		axisLock: boolean;
		/** Instant under the pointer when the drag started. */
		originTime: number;
		/** Latest pointer position. */
		x: number;
		threshold: number;
		start: number;
		end: number;
		preset: Preset | null;
		moved: boolean;
	}

	interface PinchGesture {
		type: 'pinch';
		distance: number;
		anchor: number;
		span: number;
	}

	let track: HTMLDivElement | undefined = $state();
	let fromHandle: HTMLDivElement | undefined = $state();
	let toHandle: HTMLDivElement | undefined = $state();
	let selection: HTMLDivElement | undefined = $state();
	let gesture: DragGesture | PinchGesture | null = null;
	let dragging: DragKind | null = $state(null);
	/**
	 * Focus moved by a pointer press. Hides the focus ring, which browsers would otherwise show
	 * for the programmatic `focus()`; the next key press or leaving the track resets it.
	 */
	let pointerFocus = $state(false);
	/** Active pointers on the track: pointerId → x. Only read in event handlers. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- deliberately not reactive
	const pointers = new Map<number, number>();

	function localX(event: MouseEvent): number {
		if (!track) return 0;
		return event.clientX - track.getBoundingClientRect().left - track.clientLeft;
	}

	function localY(event: MouseEvent): number {
		if (!track) return 0;
		return event.clientY - track.getBoundingClientRect().top - track.clientTop;
	}

	const isTouch = (event: PointerEvent) => event.pointerType === 'touch';

	/** What a press at (x, y) grabs: an edge in the handle strip, else the selection or the timeline. */
	function hitTest(x: number, y: number, touch: boolean): DragKind {
		if (y <= (touch ? HANDLE_STRIP.touch : HANDLE_STRIP.mouse)) {
			const reach = touch ? HANDLE_REACH.touch : HANDLE_REACH.mouse;
			const toStart = Math.abs(x - startX);
			const toEnd = Math.abs(x - endX);
			if (Math.min(toStart, toEnd) <= reach) {
				// Handles on top of each other: the side of the pointer decides.
				if (toStart === toEnd) return x < startX ? 'from' : 'to';
				return toStart < toEnd ? 'from' : 'to';
			}
		}
		const half = Math.max(endX - startX, MIN_GRAB_WIDTH) / 2;
		return Math.abs(x - (startX + endX) / 2) <= half ? 'move' : 'pan';
	}

	function onpointerdown(event: PointerEvent) {
		if (range.disabled || !track || (event.pointerType === 'mouse' && event.button !== 0)) return;
		event.preventDefault();
		range.finishAnimation();
		const x = localX(event);
		pointers.set(event.pointerId, x);
		try {
			track.setPointerCapture(event.pointerId);
		} catch {
			// The pointer is no longer active (or the event is synthetic); dragging still works.
		}
		if (pointers.size === 2) {
			endDrag(false);
			beginPinch();
			return;
		}
		if (pointers.size > 2) return;
		const y = localY(event);
		const kind = hitTest(x, y, isTouch(event));
		gesture = {
			type: 'drag',
			kind,
			pointerId: event.pointerId,
			originX: x,
			originY: y,
			axisLock: event.pointerType !== 'mouse',
			originTime: timeAt(range.view, range.width || 1, x),
			x,
			threshold: isTouch(event) ? DRAG_THRESHOLD.touch : DRAG_THRESHOLD.mouse,
			start: range.start,
			end: range.end,
			preset: range.activePreset,
			moved: false
		};
		dragging = kind;
		// Focus the grabbed part so the keyboard can take over (default focus was prevented above).
		const focusTarget = { from: fromHandle, to: toHandle, move: selection, pan: undefined }[kind];
		focusTarget?.focus({ preventScroll: true });
		// After focus(): moving focus between parts fires focusout, which clears the flag.
		pointerFocus = true;
	}

	/**
	 * Moves that drag or pinch are marked with `preventDefault()`: a container that reads vertical
	 * swipes (a collapsible TimeRangeSlider) leaves those alone.
	 */
	function onpointermove(event: PointerEvent) {
		onhover(event);
		if (!pointers.has(event.pointerId)) return;
		const x = localX(event);
		pointers.set(event.pointerId, x);
		if (gesture?.type === 'pinch') {
			event.preventDefault();
			pinchTo(gesture);
			return;
		}
		if (gesture?.type !== 'drag' || gesture.pointerId !== event.pointerId || range.width === 0)
			return;
		const drag = gesture;
		if (!drag.moved) {
			const dx = Math.abs(x - drag.originX);
			const dy = drag.axisLock ? Math.abs(localY(event) - drag.originY) : 0;
			if (Math.max(dx, dy) < drag.threshold) return;
			if (dy > dx) {
				// Mostly vertical: the page scrolls, or on a collapsible slider it is a swipe.
				endDrag(false);
				return;
			}
			drag.moved = true;
		}
		event.preventDefault();
		const dx = x - drag.x;
		drag.x = x;
		if (drag.kind === 'pan') {
			range.view = clampView(
				{
					center: range.view.center - (dx / range.width) * range.view.span,
					span: range.view.span
				},
				range.limits
			);
			return;
		}
		applyDrag(drag);
		updateEdgeScroll();
	}

	function onpointerup(event: PointerEvent) {
		if (!pointers.delete(event.pointerId)) return;
		if (gesture?.type === 'pinch') {
			if (pointers.size === 0) {
				gesture = null;
				dragging = null;
			}
			return;
		}
		if (gesture?.type === 'drag' && gesture.pointerId === event.pointerId) {
			endDrag(event.type === 'pointerup');
		}
	}

	const roundTime = (time: number) => Math.round(time / range.precision) * range.precision;

	/**
	 * Moves the dragged part to the instant under the pointer (the view may have scrolled). The
	 * value stays until the range is dropped; meanwhile the range is the `draft`.
	 */
	function applyDrag(drag: DragGesture) {
		const delta = timeAt(range.view, range.width, drag.x) - drag.originTime;
		const { lowerBound, upperBound, shortest } = range;
		let a: number;
		let b: number;
		switch (drag.kind) {
			case 'move': {
				const shift = clamp(
					roundTime(drag.start + delta) - drag.start,
					lowerBound - drag.start,
					upperBound - drag.end
				);
				[a, b] = [drag.start + shift, drag.end + shift];
				break;
			}
			case 'from':
				[a, b] = [clamp(roundTime(drag.start + delta), lowerBound, drag.end - shortest), drag.end];
				break;
			case 'to':
				[a, b] = [
					drag.start,
					clamp(roundTime(drag.end + delta), drag.start + shortest, upperBound)
				];
				break;
			default:
				return;
		}
		dragged = { start: Math.round(a), end: Math.round(b) };
		range.drag(a, b);
		previewDrop(drag, dragged);
	}

	/** Shows where the range will land when it is dropped, and the ticks it will stick to. */
	function previewDrop(drag: DragGesture, current: Span) {
		const target = snapTarget(drag, current);
		const a = target?.start ?? current.start;
		const b = target?.end ?? current.end;
		const dragged = drag.kind === 'from' ? [a] : drag.kind === 'to' ? [b] : [a, b];
		// Only edges that actually land on a tick are marked.
		const onTick = (time: number) =>
			[fineInterval, majorInterval].some(
				(interval) => floorTime(range.zone, time, interval, range.firstDay) === time
			);
		range.dropPreview = { start: a, end: b, marks: target ? dragged.filter(onTick) : [] };
	}

	// While a drag is near an edge, the timeline scrolls and the dragged part follows.

	let edgeFrame = 0;
	let edgeTimestamp = 0;

	/** Scroll speed for a pointer at `x`, in px per second; negative scrolls towards the past. */
	function edgeVelocity(x: number): number {
		if (x < EDGE_ZONE) return -EDGE_SPEED * Math.min(2, (EDGE_ZONE - x) / EDGE_ZONE);
		if (x > range.width - EDGE_ZONE) {
			return EDGE_SPEED * Math.min(2, (x - range.width + EDGE_ZONE) / EDGE_ZONE);
		}
		return 0;
	}

	function updateEdgeScroll() {
		const drag = gesture;
		if (drag?.type !== 'drag' || drag.kind === 'pan' || edgeVelocity(drag.x) === 0) {
			stopEdgeScroll();
			return;
		}
		if (edgeFrame || typeof requestAnimationFrame !== 'function') return;
		edgeTimestamp = performance.now();
		edgeFrame = requestAnimationFrame(edgeScroll);
	}

	function edgeScroll(timestamp: number) {
		edgeFrame = 0;
		const drag = gesture;
		if (drag?.type !== 'drag' || range.width === 0) return;
		const velocity = edgeVelocity(drag.x);
		if (velocity === 0) return;
		const seconds = Math.min(0.05, Math.max(0, (timestamp - edgeTimestamp) / 1000));
		edgeTimestamp = timestamp;
		const before = range.view.center;
		const shift = velocity * seconds * (range.view.span / range.width);
		range.view = clampView(
			{ center: range.view.center + shift, span: range.view.span },
			range.limits
		);
		if (range.view.center !== before) applyDrag(drag);
		else if (seconds > 0) return; // reached min / max
		edgeFrame = requestAnimationFrame(edgeScroll);
	}

	function stopEdgeScroll() {
		if (edgeFrame) cancelAnimationFrame(edgeFrame);
		edgeFrame = 0;
	}

	function endDrag(snap: boolean) {
		const drag = gesture;
		const dropped = dragged;
		const target = drag?.type === 'drag' && dropped && snap ? snapTarget(drag, dropped) : null;
		gesture = null;
		dragging = null;
		dragged = null;
		range.dropPreview = null;
		stopEdgeScroll();
		if (drag?.type !== 'drag') return;
		if (drag.kind === 'pan' && !drag.moved && snap) {
			// A click (no drag) on the timeline outside the selection.
			placeAt(drag.originTime);
			return;
		}
		if (!dropped) {
			// Scrolled the timeline, or pressed without dragging.
			range.commit();
			return;
		}
		// The range becomes the value: snapped, and back in view if it was dragged (partly) out.
		range.endDrag();
		const a = target?.start ?? dropped.start;
		const b = target?.end ?? dropped.end;
		range.animateTo({ start: a, end: b, ...range.revealed(range.view, a, b) }, dropped);
		range.commit();
	}

	/** Snapping distance in ms at the current zoom; 0 when snapping is off. */
	const snapDistance = () =>
		range.width > 0 && snapThreshold > 0 ? snapThreshold * (range.view.span / range.width) : 0;

	/**
	 * `[a, b)` shifted so that the edge closest to a tick sits on it, keeping the duration;
	 * unchanged if no tick is within the snapping distance.
	 */
	function snapRange(a: number, b: number): [number, number] {
		const threshold = snapDistance();
		if (threshold === 0) return [a, b];
		const snap = (time: number) =>
			snapTime(range.zone, time, fineInterval, threshold, range.firstDay);
		const snappedA = snap(a);
		const snappedB = snap(b);
		const toA = snappedA === null ? Infinity : Math.abs(snappedA - a);
		const toB = snappedB === null ? Infinity : Math.abs(snappedB - b);
		if (toA === Infinity && toB === Infinity) return [a, b];
		const shift = toA <= toB ? snappedA! - a : snappedB! - b;
		return a + shift >= range.lowerBound && b + shift <= range.upperBound
			? [a + shift, b + shift]
			: [a, b];
	}

	/**
	 * After a click on the timeline: moves the range to the clicked instant. A calendar period
	 * becomes the period of the same kind there; other ranges keep their duration, centered on
	 * the click and snapped to the nearest tick.
	 */
	function placeAt(time: number) {
		const { lowerBound, upperBound, start, end } = range;
		let a: number;
		let b: number;
		if (range.activePreset) {
			const at = clamp(time, lowerBound, upperBound - 1);
			[a, b] = periodAt(range.zone, at, range.activePreset, range.firstDay);
			[a, b] = [Math.max(a, lowerBound), Math.min(b, upperBound)];
			if (b - a < range.shortest) return;
		} else {
			const duration = end - start;
			const centered = clamp(time - duration / 2, lowerBound, upperBound - duration);
			[a, b] = snapRange(centered, centered + duration);
		}
		if (a === start && b === end) return;
		range.animateTo({ start: a, end: b, ...range.revealed(range.view, a, b) });
		range.commit();
	}

	/**
	 * Where the dragged part of `[start, end)` should snap to, or `null` if no tick is close
	 * enough.
	 */
	function snapTarget(drag: DragGesture, { start, end }: Span): Partial<Span> | null {
		const threshold = snapDistance();
		if (threshold === 0) return null;
		const { zone, firstDay, shortest, lowerBound, upperBound } = range;
		const snap = (time: number) => snapTime(zone, time, fineInterval, threshold, firstDay);
		switch (drag.kind) {
			case 'pan':
				return null;
			case 'from': {
				const time = snap(start);
				return time !== null && time >= lowerBound && time <= end - shortest
					? { start: time }
					: null;
			}
			case 'to': {
				const time = snap(end);
				return time !== null && time <= upperBound && time >= start + shortest
					? { end: time }
					: null;
			}
			case 'move': {
				// A calendar period (a week, a month …) snaps to a whole period of the same kind.
				if (drag.preset) {
					const interval = presetInterval(drag.preset);
					const boundary = nearestBoundary(zone, start, interval, firstDay);
					if (Math.abs(boundary - start) <= threshold) {
						const [a, b] = periodAt(zone, boundary, drag.preset, firstDay);
						if (a >= lowerBound && b <= upperBound) return { start: a, end: b };
					}
				}
				// Otherwise the edge closest to a tick snaps; the other keeps the duration.
				const [a, b] = snapRange(start, end);
				return a !== start ? { start: a, end: b } : null;
			}
		}
	}

	function beginPinch() {
		const [a = 0, b = 0] = pointers.values();
		gesture = {
			type: 'pinch',
			distance: Math.max(1, Math.abs(b - a)),
			anchor: timeAt(range.view, range.width || 1, (a + b) / 2),
			span: range.view.span
		};
		dragging = 'pan';
	}

	function pinchTo(pinch: PinchGesture) {
		if (pointers.size !== 2 || range.width === 0) return;
		const [a = 0, b = 0] = pointers.values();
		const span = clamp(
			(pinch.span * pinch.distance) / Math.max(1, Math.abs(b - a)),
			range.limits.minSpan,
			range.limits.maxSpan
		);
		range.view = clampView(
			{ center: pinch.anchor - ((a + b) / 2 / range.width - 0.5) * span, span },
			range.limits
		);
	}

	function onwheel(event: WheelEvent) {
		const { width, view } = range;
		if (range.disabled || width === 0) return;
		event.preventDefault();
		range.finishAnimation();
		const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? width : 1;
		let dx = event.deltaX * unit;
		let dy = event.deltaY * unit;
		if (event.shiftKey && dx === 0) [dx, dy] = [dy, 0];
		if (Math.abs(dx) > Math.abs(dy)) {
			range.view = clampView(
				{ center: view.center + (dx / width) * view.span, span: view.span },
				range.limits
			);
		} else if (dy !== 0) {
			// Trackpad pinch arrives as ctrl + wheel with small deltas.
			const rate = event.ctrlKey ? PINCH_WHEEL_ZOOM : WHEEL_ZOOM;
			range.zoom(Math.exp(clamp(dy, -100, 100) * rate), localX(event));
		}
	}

	// Registered manually: wheel listeners must be non-passive to prevent page scrolling.
	$effect(() => {
		if (!track) return;
		return on(track, 'wheel', onwheel, { passive: false });
	});

	function ondblclick(event: MouseEvent) {
		if (range.disabled || range.width === 0) return;
		range.selectPreset(zoomLevel(range.view.span), timeAt(range.view, range.width, localX(event)));
	}

	// ── Keyboard input ───────────────────────────────────────────────────────────

	type Part = 'from' | 'to' | 'range';

	const KEY_DIRECTION: Readonly<Record<string, 1 | -1>> = {
		ArrowLeft: -1,
		ArrowDown: -1,
		PageDown: -1,
		ArrowRight: 1,
		ArrowUp: 1,
		PageUp: 1
	};

	/** The range moved so its start lands on the previous / next tick. */
	function nudge(direction: 1 | -1): [number, number] {
		const a = stepBoundary(range.zone, range.start, fineInterval, direction, range.firstDay);
		return [a, a + (range.end - range.start)];
	}

	/** The range after a key press on `part`, or `null` if the key does nothing. */
	function keyTarget(event: KeyboardEvent, part: Part): [number, number] | null {
		const { zone, firstDay, start, end, shortest, lowerBound, upperBound } = range;
		const direction = KEY_DIRECTION[event.key];
		const coarse = event.shiftKey || event.key === 'PageUp' || event.key === 'PageDown';
		if (part === 'range') {
			if (!direction) return null;
			const [a, b] = event.shiftKey
				? nudge(direction)
				: adjacentRange(zone, start, end, direction, firstDay);
			return a >= lowerBound && b <= upperBound ? [a, b] : null;
		}
		let time = part === 'from' ? start : end;
		if (event.key === 'Home') time = part === 'from' ? lowerBound : start + shortest;
		else if (event.key === 'End') time = part === 'from' ? end - shortest : upperBound;
		else if (direction) {
			const interval = coarse ? majorInterval : fineInterval;
			time = stepBoundary(zone, time, interval, direction, firstDay);
		} else return null;
		if (!Number.isFinite(time)) return null;
		return part === 'from'
			? [clamp(time, lowerBound, end - shortest), end]
			: [start, clamp(time, start + shortest, upperBound)];
	}

	function onkeydown(event: KeyboardEvent, part: Part) {
		if (range.disabled) return;
		// Complete a running snap first, so the step starts from the snapped value.
		range.finishAnimation();
		const target = keyTarget(event, part);
		if (!target) return;
		event.preventDefault();
		const [a, b] = target;
		range.animateTo({ start: a, end: b, ...range.revealed(range.view, a, b) });
		range.commit();
	}

	function ontrackkeydown(event: KeyboardEvent) {
		pointerFocus = false;
		if (range.disabled || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey)
			return;
		if (event.key === '+' || event.key === '=') range.zoomIn();
		else if (event.key === '-' || event.key === '_') range.zoomOut();
		else return;
		event.preventDefault();
	}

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
	class={['trs-ruler', className]}
	data-standalone={!shared || undefined}
	data-disabled={range.disabled || undefined}
	data-chart={series ? chart : undefined}
>
	<!-- Pointer and wheel input complement the keyboard-operable sliders inside the track. -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		bind:this={track}
		bind:clientWidth={range.width}
		bind:clientHeight={height}
		class="trs-track"
		data-dragging={dragging}
		data-pointer-focus={pointerFocus || undefined}
		role="group"
		aria-label={range.text.timeline}
		{onpointerdown}
		{onpointermove}
		{onpointerup}
		onpointercancel={onpointerup}
		onlostpointercapture={onpointerup}
		onpointerleave={() => (hoverX = null)}
		{ondblclick}
		onkeydown={ontrackkeydown}
		onfocusout={() => (pointerFocus = false)}
	>
		{#if axis}
			<TimeAxis
				{axis}
				view={range.view}
				width={range.width}
				{height}
				fontSize={FONT_SIZE}
				highlightStart={highlighted.start}
				highlightEnd={highlighted.end}
				marks={range.dropPreview?.marks ?? []}
			/>
		{/if}
		{#if series && range.width > 0}
			<TimeChart
				{bins}
				kind={chart}
				view={range.view}
				width={range.width}
				{height}
				top={CHART_TOP}
				baseline={height - LABEL_ROW}
				selectionStart={startX}
				selectionEnd={endX}
				hovered={hoveredIndex}
				{formatScale}
				id={uid}
			/>
		{/if}
		{#if nowX >= 0 && nowX <= range.width}
			<div class="trs-now" style:left="{nowX}px"></div>
		{/if}
		{#if lowerX > 0}
			<div class="trs-out-of-range" style:left="0" style:width="{lowerX}px"></div>
		{/if}
		{#if upperX < range.width}
			<div class="trs-out-of-range" style:left="{upperX}px" style:right="0"></div>
		{/if}
		<div
			bind:this={selection}
			class="trs-selection"
			style:left="{startX}px"
			style:width="{endX - startX}px"
			role="slider"
			tabindex={range.disabled ? -1 : 0}
			aria-label={range.text.range}
			aria-orientation="horizontal"
			aria-valuemin={Math.min(
				current.start,
				Number.isFinite(range.lowerBound) ? range.lowerBound : viewStart
			)}
			aria-valuemax={Math.max(
				current.start,
				(Number.isFinite(range.upperBound) ? range.upperBound : viewEnd) -
					(current.end - current.start)
			)}
			aria-valuenow={current.start}
			aria-valuetext={selectionText}
			aria-disabled={range.disabled || undefined}
			onkeydown={(event) => onkeydown(event, 'range')}
		></div>
		<div
			bind:this={fromHandle}
			class="trs-handle"
			class:trs-handle-active={dragging === 'from'}
			style:left="{startX}px"
			role="slider"
			tabindex={range.disabled ? -1 : 0}
			aria-label={range.text.start}
			aria-orientation="horizontal"
			aria-valuemin={Math.min(
				current.start,
				Number.isFinite(range.lowerBound) ? range.lowerBound : viewStart
			)}
			aria-valuemax={current.end - range.shortest}
			aria-valuenow={current.start}
			aria-valuetext={formatDateTime(range.zone, current.start, range.lang)}
			aria-disabled={range.disabled || undefined}
			onkeydown={(event) => onkeydown(event, 'from')}
		>
			<span class="trs-knob"></span>
		</div>
		<div
			bind:this={toHandle}
			class="trs-handle"
			class:trs-handle-active={dragging === 'to'}
			style:left="{endX}px"
			role="slider"
			tabindex={range.disabled ? -1 : 0}
			aria-label={range.text.end}
			aria-orientation="horizontal"
			aria-valuemin={current.start + range.shortest}
			aria-valuemax={Math.max(
				current.end,
				Number.isFinite(range.upperBound) ? range.upperBound : viewEnd
			)}
			aria-valuenow={current.end}
			aria-valuetext={formatDateTime(range.zone, current.end, range.lang)}
			aria-disabled={range.disabled || undefined}
			onkeydown={(event) => onkeydown(event, 'to')}
		>
			<span class="trs-knob"></span>
		</div>
	</div>
	{#if hoveredBin && hoveredBin.value !== null}
		<!-- Floats above the ruler, so it never covers the handles. Mouse only: the total inside the selection reaches screen readers via the slider. -->
		<div
			class="trs-tooltip"
			bind:clientWidth={tooltipWidth}
			style:left="{tooltipX}px"
			aria-hidden="true"
		>
			<strong>{formatChartValue(hoveredBin.value)}</strong>
			<span
				>{formatRangeText(
					range.zone,
					hoveredBin.start,
					hoveredBin.end,
					range.lang,
					range.text.quarterFormat
				)}</span
			>
		</div>
	{/if}
	{#if !shared}
		<div class="trs-visually-hidden" role="status">{range.announcement}</div>
	{/if}
</div>

<style>
	.trs-ruler {
		/* Public theme variables: see TimeRangeSlider, which defines the same (keep in sync).
		   Inside the slider they come out the same; on its own, the ruler needs them itself. */
		--_accent: var(--trs-accent, light-dark(#2563eb, #60a5fa));
		--_text: var(--trs-text, light-dark(#0f172a, #e2e8f0));
		--_muted: var(--trs-muted, light-dark(#64748b, #94a3b8));
		--_border: var(--trs-border, light-dark(#cbd5e1, #334155));
		--_surface: var(--trs-surface, light-dark(#ffffff, #1e293b));
		--_track: var(--trs-track-background, light-dark(#f8fafc, #0f172a));
		--_now: var(--trs-now, light-dark(#e11d48, #fb7185));
		/* Chart: data inside the selection in the accent, outside in a quiet grey. Validated
		   against the track backgrounds (3:1 for marks; dark accent inside the dark band). */
		--_chart: var(--trs-chart, light-dark(#2563eb, #3b82f6));
		--_chart-muted: var(--trs-chart-muted, light-dark(#8592a8, #64748b));
		--_selection: var(--trs-selection, color-mix(in srgb, var(--_accent) 16%, transparent));
		--_tick: var(--trs-tick, light-dark(#94a3b8, #64748b));
		--_tick-minor: color-mix(in srgb, var(--_tick) 55%, transparent);
		--_axis-line: color-mix(in srgb, var(--_tick) 60%, transparent);
		--_out-of-range: color-mix(in srgb, var(--_muted) 14%, transparent);
		--_radius: var(--trs-radius, 8px);

		display: flex;
		flex-direction: column;
		min-width: 0;
		color: var(--_text);
		font-size: var(--trs-font-size, 13px);
		/* Anchors the chart tooltip, which floats above the ruler. */
		position: relative;
	}

	/* `display` above would otherwise override the hidden attribute. */
	.trs-ruler[hidden] {
		display: none;
	}

	/* Inside a slider, the slider fades as a whole. */
	.trs-ruler[data-standalone][data-disabled] {
		opacity: 0.6;
	}

	.trs-track {
		position: relative;
		height: var(--trs-height, 64px);
		/* clip, not hidden: focusing an off-screen handle must not scroll the track. */
		overflow: clip;
		border: 1px solid var(--_border);
		border-radius: var(--_radius);
		background: var(--_track);
		cursor: grab;
		/* Horizontal drags belong to the timeline; vertical swipes still scroll the page (on a collapsible slider, they close it). */
		touch-action: pan-y;
		user-select: none;
		-webkit-user-select: none;
		-webkit-tap-highlight-color: transparent;
	}

	.trs-track[data-dragging='pan'],
	.trs-track[data-dragging='move'] {
		cursor: grabbing;
	}

	.trs-track[data-dragging='from'],
	.trs-track[data-dragging='to'] {
		cursor: ew-resize;
	}

	.trs-track[data-dragging] * {
		cursor: inherit;
	}

	.trs-ruler[data-disabled] .trs-track,
	.trs-ruler[data-disabled] .trs-track * {
		cursor: default;
	}

	/* With a chart the ruler grows: the plot sits between the handle strip and the axis line. */
	.trs-ruler[data-chart] .trs-track {
		height: var(--trs-height, 104px);
	}

	/* The current time: a thin line from the handle strip to the axis, above the chart. */
	.trs-now {
		position: absolute;
		top: 24px;
		bottom: 22px;
		width: 1.5px;
		translate: -50% 0;
		background: var(--_now);
		pointer-events: none;
	}

	.trs-now::before {
		position: absolute;
		top: -3px;
		left: 50%;
		width: 6px;
		height: 6px;
		border-radius: 50%;
		translate: -50% 0;
		background: var(--_now);
		content: '';
	}

	/* Chart tooltip, just above the ruler: the value leads, the bucket follows. Mouse only. */
	.trs-tooltip {
		position: absolute;
		z-index: 2;
		top: -6px;
		translate: 0 -100%;
		display: flex;
		gap: 6px;
		align-items: baseline;
		padding: 3px 8px;
		border: 1px solid var(--_border);
		border-radius: 6px;
		background: var(--_surface);
		box-shadow: 0 2px 8px rgb(15 23 42 / 0.12);
		font-size: 12px;
		line-height: 1.3;
		white-space: nowrap;
		pointer-events: none;
	}

	.trs-tooltip strong {
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}

	.trs-tooltip span {
		color: var(--_muted);
	}

	.trs-out-of-range {
		position: absolute;
		top: 0;
		bottom: 0;
		background: repeating-linear-gradient(135deg, var(--_out-of-range) 0 4px, transparent 4px 9px);
		pointer-events: none;
	}

	/* Layout (keep in sync with TimeAxis): a 24px strip at the top holds the handle knobs
	   (centered 12px from the top); the selection hangs from the knobs down to the axis line,
	   which sits on top of the label row (the bottom 22px). */

	.trs-selection {
		position: absolute;
		top: 12px;
		/* Stops above the label row, so edge lines never cross a label. */
		bottom: 22px;
		background: var(--_selection);
		cursor: grab;
	}

	/* Edge lines, centered on the edges. */
	.trs-selection::before,
	.trs-selection::after {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 2px;
		background: var(--_accent);
		content: '';
	}

	.trs-selection::before {
		left: -1px;
	}

	.trs-selection::after {
		right: -1px;
	}

	.trs-selection:focus-visible {
		outline: none;
	}

	.trs-track:not([data-pointer-focus]) .trs-selection:focus-visible {
		outline: 2px solid var(--_accent);
		outline-offset: -2px;
	}

	.trs-handle {
		position: absolute;
		top: 0;
		display: grid;
		place-items: center;
		width: 26px;
		height: 24px;
		translate: -50% 0;
		cursor: ew-resize;
	}

	.trs-knob {
		box-sizing: border-box;
		width: 14px;
		height: 14px;
		border: 2px solid var(--_accent);
		border-radius: 50%;
		background: var(--_surface);
		box-shadow:
			0 1px 2px rgb(15 23 42 / 0.18),
			0 2px 6px rgb(15 23 42 / 0.12);
		transition:
			scale 120ms ease,
			box-shadow 120ms ease;
	}

	/* Grown while dragged; on hover too, where there is hover (a tap would leave it grown). */
	.trs-handle-active .trs-knob {
		scale: 1.2;
		box-shadow:
			0 1px 2px rgb(15 23 42 / 0.18),
			0 0 0 4px color-mix(in srgb, var(--_accent) 18%, transparent);
	}

	@media (hover: hover) {
		.trs-handle:hover .trs-knob {
			scale: 1.2;
			box-shadow:
				0 1px 2px rgb(15 23 42 / 0.18),
				0 0 0 4px color-mix(in srgb, var(--_accent) 18%, transparent);
		}
	}

	.trs-handle:focus-visible {
		outline: none;
	}

	.trs-track:not([data-pointer-focus]) .trs-handle:focus-visible .trs-knob {
		box-shadow:
			0 1px 2px rgb(15 23 42 / 0.18),
			0 0 0 4px color-mix(in srgb, var(--_accent) 40%, transparent);
	}

	.trs-ruler[data-disabled] .trs-knob {
		scale: 1;
		box-shadow: none;
	}

	@media (pointer: coarse) {
		.trs-handle {
			top: -3px;
			width: 44px;
			height: 30px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.trs-knob {
			transition: none;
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
