/**
 * Internal: the state that the ruler and the toolbar share — the value, the draft, the visible
 * window, the running animation — and the actions on it. The outermost component creates it
 * (TimeRangeSlider, or a TimeRuler on its own) and hands it down through context.
 *
 * - `from` / `to` (the value) only ever hold ranges the user chose: they change once per finished
 *   change, together with `onchange`.
 * - `draft` is the range drawn on the way there: under the pointer while dragging, in between
 *   while the selection slides to a new value; `null` otherwise. Rulers that share it draw it.
 * - Rulers that only share the value slide to each new value by themselves.
 */
import { getContext, setContext, untrack } from 'svelte';
import { prefersReducedMotion } from 'svelte/motion';
import {
	adjacentRange,
	matchPreset,
	matchRolling,
	periodAt,
	rollingRange,
	type Preset,
	type Weekday
} from './core/calendar.js';
import { formatRangeText, type Locale } from './core/format.js';
import { weekStartOf } from './core/locale.js';
import { getZone, localTimeZone, MINUTE, YEAR, type Zone } from './core/time.js';
import {
	clamp,
	clampView,
	fitView,
	revealRange,
	zoomView,
	type ViewLimits,
	type ViewWindow
} from './core/viewport.js';
import { resolveLabels } from './labels.js';
import type { TimeRange, TimeRangeChange, TimeRangeSliderLabels, TimeRulerProps } from './types.js';

const ZOOM_IN = 0.65;
const ZOOM_OUT = 1.55;
/** Duration of snapping and view animations, in ms. */
const ANIMATION_DURATION = 200;
/** How often the "now" marker moves, in ms. */
export const NOW_INTERVAL = 30_000;

/** The props the state reads; the components pass them through without destructuring them. */
const OPTION_KEYS = [
	'timeZone',
	'locale',
	'weekStartsOn',
	'step',
	'minDuration',
	'min',
	'max',
	'minViewSpan',
	'maxViewSpan',
	'disabled',
	'labels',
	'formatRange',
	'onchange',
	'oninput'
] as const;

type OptionKey = (typeof OPTION_KEYS)[number];
export type TimeRangeOptions = Pick<TimeRulerProps, OptionKey>;

/** `props` without the options the state reads: what is left are attributes of the root element. */
export function attributesOf<T extends TimeRangeOptions>(props: T): Omit<T, OptionKey> {
	const attributes: Partial<T> = { ...props };
	for (const key of OPTION_KEYS) delete attributes[key];
	return attributes as Omit<T, OptionKey>;
}

/** The bindable `from`, `to` and `draft` of the component that owns the state. */
export interface TimeRangeValue {
	readonly from: Date | undefined;
	readonly to: Date | undefined;
	readonly draft: TimeRange | null | undefined;
	write(from: Date, to: Date): void;
	writeDraft(draft: TimeRange | null): void;
}

/** A range in ms. */
export interface Span {
	start: number;
	end: number;
}

/** Where an animation takes the range and the view; missing parts stay as they are. */
export interface AnimationTarget extends Span {
	center: number;
	span: number;
}

/** The kind of the selection: a calendar period, or 'range' for anything else. */
export type CurrentKind = Preset | 'range';

function warn(message: string) {
	console.warn(`[TimeRangeSlider] ${message}`);
}

function resolveZone(id: string | undefined): Zone {
	try {
		return getZone(id ?? localTimeZone());
	} catch {
		warn(`Unknown time zone "${id}", using UTC.`);
		return getZone('UTC');
	}
}

function resolveLocale(value: Locale): Locale {
	if (value === undefined) return undefined;
	try {
		Intl.DateTimeFormat.supportedLocalesOf(value as string | string[]);
		return value;
	} catch {
		warn(`Invalid locale "${String(value)}", using the default locale.`);
		return undefined;
	}
}

function timeOf(date: Date | undefined): number | undefined {
	const time = typeof date?.getTime === 'function' ? date.getTime() : NaN;
	return Number.isFinite(time) ? time : undefined;
}

const containsNow = (a: number, b: number, time = Date.now()) => a <= time && time < b;

export class TimeRangeState {
	readonly #options: () => TimeRangeOptions;
	readonly #value: TimeRangeValue;

	// ── Configuration ────────────────────────────────────────────────────────────
	// (`$derived.by`: the private fields they read are set in the constructor, after the
	// field initializers; deriveds only run when read.)

	zone: Zone = $derived.by(() => resolveZone(this.#options().timeZone));
	lang: Locale = $derived.by(() => resolveLocale(this.#options().locale));
	/** UI strings: the locale's translation, with any `labels` given replacing single entries. */
	text: TimeRangeSliderLabels = $derived.by(() => resolveLabels(this.lang, this.#options().labels));
	/** First day of the week: the prop, or the locale's (Sunday in the US, Monday in Germany …). */
	firstDay: Weekday = $derived.by(() => this.#options().weekStartsOn ?? weekStartOf(this.lang));
	lowerBound: number = $derived.by(() => timeOf(this.#options().min) ?? -Infinity);
	upperBound: number = $derived.by(() => timeOf(this.#options().max) ?? Infinity);
	/** Shortest allowed range in ms. */
	shortest: number = $derived.by(() => Math.max(1, this.#options().minDuration ?? MINUTE));
	/** Dragged edges are rounded to multiples of this many ms. */
	precision: number = $derived.by(() => {
		const step = this.#options().step ?? MINUTE;
		return step > 0 ? step : 1;
	});
	limits: ViewLimits = $derived.by(() => {
		const minViewSpan = this.#options().minViewSpan ?? 30 * MINUTE;
		const maxViewSpan = this.#options().maxViewSpan ?? 50 * YEAR;
		return {
			minSpan: Math.max(MINUTE, minViewSpan),
			maxSpan: Math.max(MINUTE, minViewSpan, maxViewSpan),
			min: this.lowerBound,
			max: this.upperBound
		};
	});
	disabled: boolean = $derived.by(() => this.#options().disabled ?? false);

	// ── Value and draft ──────────────────────────────────────────────────────────

	/** Used while `from` / `to` are not set: the current month. */
	readonly #fallback: [number, number];

	start: number = $derived.by(() => timeOf(this.#value.from) ?? this.#fallback[0]);
	end: number = $derived.by(() =>
		Math.max(timeOf(this.#value.to) ?? this.#fallback[1], this.start + this.shortest)
	);
	activePreset: Preset | null = $derived(
		matchPreset(this.zone, this.start, this.end, this.firstDay)
	);

	/**
	 * The range drawn on the way to the value: under the pointer while dragging, in between while
	 * the selection slides to a new value. Here, or on a ruler that shares `draft`.
	 */
	draft: Span | null = $derived.by(() => {
		const a = timeOf(this.#value.draft?.from);
		const b = timeOf(this.#value.draft?.to);
		return a !== undefined && b !== undefined && b > a ? { start: a, end: b } : null;
	});

	/** The range this state last wrote; anything else came from outside. */
	#written: Span = { start: NaN, end: NaN };
	/** The range last reported through `onchange`. */
	#committed: Span = { start: NaN, end: NaN };
	/** The range last reported through `oninput`. */
	#reported: Span = { start: NaN, end: NaN };
	/** Where the selection was last drawn without an animation of its own: the draft, else the value. */
	#resting: Span | null = null;
	/** Screen reader announcement of committed changes. */
	announcement = $state('');

	/**
	 * "Current" mode: switched on by the Current button. While the selection contains now,
	 * presets select the current period of their kind instead of the one around the selection.
	 */
	followCurrent = $state(false);

	// ── View ─────────────────────────────────────────────────────────────────────

	/** Width of the timeline in px; 0 while it is hidden. */
	width = $state(0);
	view: ViewWindow = $state.raw({ center: 0, span: 1 });
	now = $state(Date.now());

	/**
	 * While dragging: where the range will land when it is dropped (after snapping), and the
	 * ticks its dragged edges will stick to. The ruler highlights both as the drag goes on.
	 */
	dropPreview: (Span & { marks: number[] }) | null = $state(null);
	/**
	 * Where the selection is drawn while an animation moves it. Only the picture moves: `from`,
	 * `to` and `onchange` get the destination right away, so loading data can start at once.
	 */
	drawn: Span | null = $state.raw(null);

	// ── Selection kind (for the toolbar) ─────────────────────────────────────────
	// Of the value: while dragging, the presets and the Current / Last buttons stay as they were.

	/**
	 * The Current button is pressed while the selection is a current period (this week, this
	 * month …), however it got there, or after the button moved a custom range onto now. It
	 * releases by itself once the selection or time moves on.
	 */
	currentActive: boolean = $derived(
		containsNow(this.start, this.end, this.now) &&
			(this.activePreset !== null || this.followCurrent)
	);

	/** The kind of "last …" window the selection is ("last 7 days" → week), if any. */
	activeRolling: Preset | null = $derived(matchRolling(this.zone, this.start, this.end));
	/**
	 * The "last …" button is pressed while the selection is a "last …" window ending now; it
	 * releases by itself once time moves on (the range itself stays put).
	 */
	rollingActive: boolean = $derived(
		this.activeRolling !== null &&
			Math.abs(this.end - this.now) <= Math.max(this.precision, MINUTE) + NOW_INTERVAL
	);

	/**
	 * The kind of the selection, which labels the "this …" and "last …" buttons: a calendar
	 * period, else a "last …" window (so "Last 7 days" pairs with "This week"), else 'range'.
	 */
	currentKind: CurrentKind = $derived(this.activePreset ?? this.activeRolling ?? 'range');

	// ── Text ─────────────────────────────────────────────────────────────────────

	rangeText: string = $derived(this.textOf(this.start, this.end));
	/** The range text: while dragging, the range it will be once dropped. */
	shownText: string = $derived(
		this.dropPreview ? this.textOf(this.dropPreview.start, this.dropPreview.end) : this.rangeText
	);

	constructor(options: () => TimeRangeOptions, value: TimeRangeValue) {
		this.#options = options;
		this.#value = value;
		this.#fallback = untrack(() => periodAt(this.zone, Date.now(), 'month', this.firstDay));
		this.view = untrack(() => this.fitted(this.start, this.end, this.activePreset));

		$effect(() => {
			const timer = setInterval(() => (this.now = Date.now()), NOW_INTERVAL);
			return () => clearInterval(timer);
		});

		// Changes from outside. Of `draft` (a ruler that shares it is dragged or slides): drawn as
		// they come. Of `from` / `to` (another ruler, or the app): treated as committed, brought
		// into view, and — unless a ruler that shares `draft` draws the way there — slid to from
		// where the selection was.
		$effect(() => {
			const s = this.start;
			const e = this.end;
			const draft = this.draft;
			untrack(() => {
				const before = this.#resting;
				this.#resting = draft ?? { start: s, end: e };
				if (s === this.#written.start && e === this.#written.end) return;
				this.#written = { start: s, end: e };
				this.#committed = { start: s, end: e };
				this.#reported = { start: s, end: e };
				if (!containsNow(s, e)) this.followCurrent = false;
				// Drawn by another ruler (not the way of an animation of our own, cancelled below).
				const shared = draft !== null && !this.#animation?.drafts;
				const origin: AnimationTarget = {
					...(this.drawn ?? before ?? { start: s, end: e }),
					center: this.view.center,
					span: this.view.span
				};
				this.cancelAnimation();
				const goal: AnimationTarget = { start: s, end: e, ...this.revealed(this.view, s, e) };
				if (!before) {
					// The first time: nothing to slide from.
					this.view = { center: goal.center, span: goal.span };
				} else if (shared) {
					// Another ruler draws the way there: only the view moves here.
					this.#animate({ ...origin, start: s, end: e }, goal, false);
				} else {
					this.#animate(origin, goal, false);
				}
			});
		});

		// Changed zoom limits or bounds.
		$effect(() => {
			const limits = this.limits;
			untrack(() => {
				this.view = clampView(this.view, limits);
			});
		});
	}

	textOf(a: number, b: number): string {
		const format = this.#options().formatRange;
		if (!format) return formatRangeText(this.zone, a, b, this.lang, this.text.quarterFormat);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- snapshots for the caller, never mutated
		return format(new Date(a), new Date(b));
	}

	#describe(a: number, b: number): TimeRangeChange {
		const preset = matchPreset(this.zone, a, b, this.firstDay);
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- snapshots for the caller, never mutated
		return { from: new Date(a), to: new Date(b), preset };
	}

	/** Reports `[a, b)` through `oninput`, unless it was the last range reported. */
	#input(a: number, b: number) {
		if (a === this.#reported.start && b === this.#reported.end) return;
		this.#reported = { start: a, end: b };
		this.#options().oninput?.(this.#describe(a, b));
	}

	/** Sets `from` / `to` and reports the change through `oninput`, but does not commit it. */
	setRange(a: number, b: number) {
		// `Date` drops fractions of a millisecond; round first so `written` matches what we read back.
		a = Math.round(a);
		b = Math.round(b);
		// Also when the value stays: a drag may have reported other ranges on the way.
		this.#input(a, b);
		if (a === this.start && b === this.end) return;
		this.#written = { start: a, end: b };
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- snapshots for the caller, never mutated
		this.#value.write(new Date(a), new Date(b));
	}

	/** Sets `draft`; `null` ends it. */
	#writeDraft(range: Span | null) {
		if (!range) {
			if (this.#value.draft) this.#value.writeDraft(null);
			return;
		}
		const a = Math.round(range.start);
		const b = Math.round(range.end);
		if (a === this.draft?.start && b === this.draft.end) return;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- snapshots for the caller, never mutated
		this.#value.writeDraft({ from: new Date(a), to: new Date(b) });
	}

	/** While dragging: the range under the pointer, as `draft` and through `oninput`. */
	drag(a: number, b: number) {
		this.#writeDraft({ start: a, end: b });
		this.#input(Math.round(a), Math.round(b));
	}

	/** The drag is over (the range is then set, or animated there). */
	endDrag() {
		this.#writeDraft(null);
	}

	/** Reports the range through `onchange` (once per change) and announces it. */
	commit() {
		if (this.start === this.#committed.start && this.end === this.#committed.end) return;
		// Moving the selection away from now ends "current" mode.
		if (this.followCurrent && !containsNow(this.start, this.end)) this.followCurrent = false;
		this.#committed = { start: this.start, end: this.end };
		this.announcement = this.rangeText;
		this.#options().onchange?.(this.#describe(this.start, this.end));
	}

	/**
	 * The view that shows `[a, b)` as a whole, at the zoom that suits `preset`. A current period
	 * (this hour, this month …) sits at its right edge, after the past that leads up to it.
	 */
	fitted(a: number, b: number, preset: Preset | null): ViewWindow {
		const current = preset !== null && containsNow(a, b);
		return fitView(this.zone, a, b, preset, this.limits, this.firstDay, current);
	}

	/** `current`, changed as little as possible to show `[a, b)`. */
	revealed(current: ViewWindow, a: number, b: number): ViewWindow {
		return revealRange(
			this.zone,
			current,
			a,
			b,
			matchPreset(this.zone, a, b, this.firstDay),
			this.limits,
			this.firstDay
		);
	}

	// ── Animation (snapping, revealing, scrolling to today) ──────────────────────

	#animation: { frame: number; finish: () => void; drafts: boolean } | null = null;

	/**
	 * Sets the range to `target` at once (without committing) and animates the picture there:
	 * from `origin` (default: the range as it was), and the view from where it is. The way there
	 * is the `draft`, for rulers that share it.
	 */
	animateTo(target: Partial<AnimationTarget>, origin?: Span) {
		this.finishAnimation();
		const initial: AnimationTarget = {
			...(origin ?? { start: this.start, end: this.end }),
			center: this.view.center,
			span: this.view.span
		};
		const goal: AnimationTarget = { ...initial, ...target };
		this.setRange(goal.start, goal.end);
		this.#animate(initial, goal, true);
	}

	/** Moves the drawn selection and the view from `initial` to `goal`, sharing the way as `draft` if `drafts`. */
	#animate(initial: AnimationTarget, goal: AnimationTarget, drafts: boolean) {
		const moveRange = goal.start !== initial.start || goal.end !== initial.end;
		const moveView = goal.center !== initial.center || goal.span !== initial.span;
		if (!moveRange && !moveView) return;
		const apply = (k: number) => {
			const lerp = (a: number, b: number) => (k >= 1 ? b : a + (b - a) * k);
			this.drawn =
				moveRange && k < 1
					? { start: lerp(initial.start, goal.start), end: lerp(initial.end, goal.end) }
					: null;
			if (drafts) this.#writeDraft(this.drawn);
			if (moveView) {
				this.view = {
					center: lerp(initial.center, goal.center),
					span: lerp(initial.span, goal.span)
				};
			}
		};
		const finish = () => apply(1);
		if (prefersReducedMotion.current || typeof requestAnimationFrame !== 'function') {
			finish();
			return;
		}
		// The range may already be at the goal: draw it where it was until the first frame.
		apply(0);
		const startedAt = performance.now();
		const frame = (timestamp: number) => {
			// The first frame's timestamp can be a little earlier than `startedAt`.
			const progress = Math.min(1, Math.max(0, (timestamp - startedAt) / ANIMATION_DURATION));
			if (progress < 1) {
				apply(1 - (1 - progress) ** 3);
				this.#animation!.frame = requestAnimationFrame(frame);
			} else {
				this.#animation = null;
				finish();
			}
		};
		this.#animation = { frame: requestAnimationFrame(frame), finish, drafts };
	}

	/** Stops a running animation where it is. */
	cancelAnimation() {
		const running = this.#animation;
		if (running) cancelAnimationFrame(running.frame);
		this.#animation = null;
		this.drawn = null;
		if (running?.drafts) this.#writeDraft(null);
	}

	/** Jumps to the end of a running animation, so new input starts from its final state. */
	finishAnimation() {
		const running = this.#animation;
		this.cancelAnimation();
		running?.finish();
	}

	// ── Actions (they slide the selection; `from`, `to` and `onchange` change at once) ──

	/** Zooms by `factor` (< 1 zooms in) around `anchorX` px (default: the center). */
	zoom(factor: number, anchorX?: number) {
		this.finishAnimation();
		const w = this.width || 1;
		this.view = zoomView(this.view, w, factor, anchorX ?? w / 2, this.limits);
	}

	zoomIn() {
		this.zoom(ZOOM_IN);
	}

	zoomOut() {
		this.zoom(ZOOM_OUT);
	}

	/** Selects the calendar period of `preset` that contains `at` (default: the middle of the range). */
	selectPreset(preset: Preset, at: Date | number = (this.start + this.end) / 2) {
		this.finishAnimation();
		// Within min / max, even if the current range is not (e.g. after the bounds changed).
		const time = clamp(
			typeof at === 'number' ? at : at.getTime(),
			this.lowerBound,
			this.upperBound - 1
		);
		const [a, b] = periodAt(this.zone, time, preset, this.firstDay);
		const clampedStart = Math.max(a, this.lowerBound);
		const clampedEnd = Math.min(b, this.upperBound);
		if (clampedEnd - clampedStart < this.shortest) return;
		this.animateTo({
			start: clampedStart,
			end: clampedEnd,
			...this.fitted(clampedStart, clampedEnd, preset)
		});
		this.commit();
	}

	/**
	 * The previous (-1) or next (1) period of the same length, and whether it lies within
	 * `min` / `max` (else `shift` stays put).
	 */
	adjacent(direction: 1 | -1): { start: number; end: number; within: boolean } {
		const [a, b] = adjacentRange(this.zone, this.start, this.end, direction, this.firstDay);
		return { start: a, end: b, within: a >= this.lowerBound && b <= this.upperBound };
	}

	/** Moves the range to the previous (-1) or next (1) period of the same length. */
	shift(direction: 1 | -1) {
		this.finishAnimation();
		const { start: a, end: b, within } = this.adjacent(direction);
		if (!within) return;
		this.animateTo({ start: a, end: b, ...this.revealed(this.view, a, b) });
		this.commit();
	}

	/** Centers and zooms the timeline on the selected range. */
	reveal() {
		this.finishAnimation();
		this.animateTo(this.fitted(this.start, this.end, this.activePreset));
	}

	/**
	 * Moves the selection to the current period of its kind: this hour, day, week, month, quarter or year.
	 * Other ranges keep their duration and move by whole durations until they contain now.
	 * Also switches on "current" mode, in which presets select the current period of their kind.
	 */
	selectCurrent() {
		this.finishAnimation();
		this.now = Date.now();
		this.followCurrent = true;
		const kind = this.activePreset ?? matchRolling(this.zone, this.start, this.end);
		if (kind) {
			this.selectPreset(kind, this.now);
			return;
		}
		const duration = this.end - this.start;
		const steps = Math.floor((this.now - this.start) / duration);
		const a = clamp(this.start + steps * duration, this.lowerBound, this.upperBound - duration);
		this.animateTo({ start: a, end: a + duration, ...this.revealed(this.view, a, a + duration) });
		this.commit();
	}

	/**
	 * Selects the "last …" window ending now: of `kind`, or of the selection's kind ("This week"
	 * → last 7 days). Other ranges keep their length and are moved to end now.
	 */
	selectRolling(kind?: Preset) {
		this.finishAnimation();
		this.now = Date.now();
		this.followCurrent = false;
		const windowKind = kind ?? this.activePreset ?? matchRolling(this.zone, this.start, this.end);
		// Ends at the end of the current minute (or `step`), so the current moment is included.
		const endAt = Math.min(this.upperBound, Math.ceil(this.now / this.precision) * this.precision);
		const [a, b] = windowKind
			? rollingRange(this.zone, endAt, windowKind)
			: [endAt - (this.end - this.start), endAt];
		const clampedStart = Math.max(a, this.lowerBound);
		if (b - clampedStart < this.shortest) return;
		this.animateTo({
			start: clampedStart,
			end: b,
			...revealRange(this.zone, this.view, clampedStart, b, windowKind, this.limits, this.firstDay)
		});
		this.commit();
	}
}

const KEY = Symbol('time-range-state');

/** Shares `state` with the parts of the component that creates it. */
export function setTimeRangeState(state: TimeRangeState) {
	setContext(KEY, state);
}

/** The state of the enclosing TimeRangeSlider, if any. */
export function getTimeRangeState(): TimeRangeState | undefined {
	return getContext<TimeRangeState | undefined>(KEY);
}
