# Svelte Time Range

[![npm](https://img.shields.io/npm/v/svelte-time-range.svg)](https://www.npmjs.com/package/svelte-time-range)
[![CI](https://github.com/elebree/svelte-time-range/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/elebree/svelte-time-range/actions/workflows/ci.yml)
[![coverage](https://codecov.io/gh/elebree/svelte-time-range/branch/main/graph/badge.svg)](https://codecov.io/gh/elebree/svelte-time-range)
[![demo](https://img.shields.io/badge/demo-live-2563eb)](https://elebree.github.io/svelte-time-range/)
[![license](https://img.shields.io/npm/l/svelte-time-range.svg)](LICENSE)

A zoomable, time-zone aware time range slider for Svelte 5: pick a period on a timeline, e.g. to
filter a map or a list by time.

<a href="https://elebree.github.io/svelte-time-range/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/elebree/svelte-time-range/main/images/preview-dark.png">
    <img alt="Time range slider with a bar chart, April 2025 selected" src="https://raw.githubusercontent.com/elebree/svelte-time-range/main/images/preview-light.png" width="100%">
  </picture>
</a>

**[Try the live demo →](https://elebree.github.io/svelte-time-range/)**

- **Zoom and scroll** the timeline from minutes to decades: drag, wheel, pinch.
- **Calendar-aware**: one-click hour … year presets, _This month_ / _Last 30 days_, edges snap to
  ticks, and a dragged month stays a whole month.
- **Any IANA time zone**, daylight-saving days included. No date library, just `Intl`.
- **Chart of your data** on the ruler (bars or line), with the selection highlighted.
- **17 languages**, light and dark, keyboard and screen-reader accessible, phone-friendly.

## Install

```sh
npm install svelte-time-range
```

## Usage

```svelte
<script lang="ts">
	import { TimeRangeSlider, presetRange, type TimeRangeChange } from 'svelte-time-range';

	const timeZone = 'Europe/Berlin';
	let { from, to } = $state(presetRange('month', { timeZone }));

	function onchange({ from, to }: TimeRangeChange) {
		// Called once per finished interaction: a good moment to reload or refilter data.
	}
</script>

<TimeRangeSlider bind:from bind:to {timeZone} locale="de-DE" {onchange} />
```

The range is half-open: `from` is included, `to` is not, so April is `2025-04-01` → `2025-05-01`.

### Props

| Prop         | Default        | Description                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `from`, `to` | current month  | The selected range (`Date`). Bindable. Changes once per finished change, not while dragging.                                                                                                                                                                                                                                                                                                                             |
| `draft`      | `null`         | The range on its way to `from` / `to`: under the pointer while dragging, and while the selection slides to a new range. Bindable. See [Live preview](#live-preview).                                                                                                                                                                                                                                                     |
| `timeZone`   | runtime zone   | IANA zone for calendar math and labels, e.g. `'UTC'`.                                                                                                                                                                                                                                                                                                                                                                    |
| `locale`     | runtime locale | Dates, numbers, UI language and first day of the week.                                                                                                                                                                                                                                                                                                                                                                   |
| `min`, `max` | –              | Limits of the timeline (`Date`).                                                                                                                                                                                                                                                                                                                                                                                         |
| `presets`    | all            | Preset buttons to show, e.g. `['day', 'week', 'month']`; `[]` hides them.                                                                                                                                                                                                                                                                                                                                                |
| `toolbar`    | `true`         | Show the toolbar below the ruler.                                                                                                                                                                                                                                                                                                                                                                                        |
| `ruler`      | `'always'`     | `'collapsible'`: only the toolbar; its range text opens the ruler. Handy over a map on phones, where the toolbar sits on top of the ruler like a bottom sheet. It closes on Escape, the range text or a press outside; pinned with the pin at the start of the toolbar (shown while open), it stays open while the user pans the map. On touch screens, pull the bar up to open, and the bar or the ruler down to close. |
| `disabled`   | `false`        |                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `onchange`   | –              | After a finished interaction (drag released, key, button), with the new range at once.                                                                                                                                                                                                                                                                                                                                   |
| `oninput`    | –              | For every range under the pointer while dragging, and for every finished change.                                                                                                                                                                                                                                                                                                                                         |
| `data`       | –              | `{ time, value? }[]` to draw as a chart. Without `value` a point counts 1.                                                                                                                                                                                                                                                                                                                                               |
| `chart`      | `'bar'`        | `'bar'` or `'line'`.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `aggregate`  | `'sum'`        | `'sum'`, `'mean'`, `'min'` or `'max'` per bucket.                                                                                                                                                                                                                                                                                                                                                                        |
| `valueLabel` | –              | Unit shown after values, e.g. `'events'`.                                                                                                                                                                                                                                                                                                                                                                                |

Less common props (`weekStartsOn`, `step`, `minDuration`, `snapThreshold`, `minViewSpan`,
`maxViewSpan`, `labels`, `formatRange`, `formatValue`, `expanded`, `pinned`) are documented in the
TypeScript types and show up in your editor.

Methods are available through `bind:this`, for example `slider.shift(1)` for the next period or
`slider.reveal()` to scroll the selection into view.

### Live preview

`from` and `to` change once per finished change: a good moment to load data. In between, `draft`
holds the range that is drawn: under the pointer while the range is dragged, and on its way while
the selection slides to a new range (after a drag, a preset or `shift()`); otherwise it is `null`.
Use it for what is cheap to update on every frame, such as filtering points already on a map:

```svelte
<script lang="ts">
	import { TimeRangeSlider, presetRange, type TimeRange } from 'svelte-time-range';

	let { points } = $props();
	let { from, to } = $state(presetRange('month'));
	let draft: TimeRange | null = $state(null);

	const shown = $derived(draft ?? { from, to });
	const visible = $derived(
		points.filter(({ time }) => time >= shown.from.getTime() && time < shown.to.getTime())
	);
</script>

<TimeRangeSlider bind:from bind:to bind:draft />
```

Sliders and rulers bound to the same `from` and `to` slide to each other's changes. Bind them to the
same `draft` as well, and they also follow each other's drags.

### Just the ruler

`TimeRuler` is the timeline without the toolbar, for a layout and buttons of your own. It takes
the same props as `TimeRangeSlider` except `presets`, `toolbar`, `ruler`, `expanded` and `pinned`, and has
the same methods:

```svelte
<script lang="ts">
	import { TimeRuler, presetRange } from 'svelte-time-range';

	let { from, to } = $state(presetRange('week'));
	let ruler: ReturnType<typeof TimeRuler> | undefined = $state();
</script>

<button onclick={() => ruler?.shift(-1)}>Previous</button>
<TimeRuler bind:this={ruler} bind:from bind:to />
<button onclick={() => ruler?.shift(1)}>Next</button>
```

### Localization

English, German, French, Spanish, Italian, Portuguese, Dutch, Polish, Czech, Swedish, Turkish,
Russian, Ukrainian, Japanese, Korean and Chinese (Simplified and Traditional) are built in and
picked from `locale`. Override single strings with `labels`:

```svelte
<TimeRangeSlider locale="fr-FR" labels={{ presets: { month: 'Mensuel' } }} />
```

### Theming

The slider follows the page's `color-scheme`. Adjust it with CSS custom properties:

```css
.my-slider {
	--trs-accent: #0d9488;
	--trs-selection: rgb(13 148 136 / 0.15);
	--trs-height: 64px;
}
```

Also available: `--trs-accent-contrast`, `--trs-text`, `--trs-muted`, `--trs-border`,
`--trs-surface`, `--trs-track-background`, `--trs-tick`, `--trs-now`, `--trs-chart`,
`--trs-chart-muted`, `--trs-radius`, `--trs-font-size`. `TimeRuler` takes the same ones.

With `ruler="collapsible"` the slider is a floating card. On phones, give the ruler
the whole width by docking the card to the bottom edge:

```css
@media (max-width: 680px) {
	.map-control {
		inset: auto 0 0;
		--trs-card-padding: 8px max(8px, env(safe-area-inset-right))
			calc(8px + env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
		--trs-card-border-width: 1px 0 0;
		--trs-card-radius: 12px 12px 0 0;
	}
}
```

A year then shows all 12 month names ("Jan", "Feb" …) on phones from about 390 px wide.

### Server-side rendering

Works out of the box. Pass explicit `timeZone`, `locale`, `from` and `to` so the server and the
browser render the same text.

## Development

```sh
pnpm install
pnpm dev            # demo with hot reload
pnpm test:unit      # unit and component tests (watch mode)
pnpm test:e2e       # end-to-end tests against the built demo
pnpm lint && pnpm check
```

Tool versions are pinned in `mise.toml` (`mise install`, then `mise tasks` lists shortcuts).

## License

[MIT](LICENSE)
