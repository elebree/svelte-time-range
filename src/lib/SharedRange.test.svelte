<!--
	@component
	Test harness: a slider and two rulers on the same range. The first ruler also shares the draft.
-->
<script lang="ts">
	import TimeRangeSlider from './TimeRangeSlider.svelte';
	import TimeRuler from './TimeRuler.svelte';
	import type { TimeRange, TimeRangeChange } from './types.js';

	interface Props extends TimeRange {
		draft?: TimeRange | null;
		onchange?: (change: TimeRangeChange) => void;
		oninput?: (change: TimeRangeChange) => void;
	}

	let {
		from = $bindable(),
		to = $bindable(),
		draft = $bindable(null),
		onchange,
		oninput
	}: Props = $props();

	const options = {
		timeZone: 'UTC',
		locale: 'en-US',
		weekStartsOn: 1,
		style: 'width: 800px'
	} as const;
	const iso = (range: TimeRange) => `${range.from.toISOString()} – ${range.to.toISOString()}`;
</script>

<output data-testid="value">{iso({ from, to })}</output>
<output data-testid="draft">{draft ? iso(draft) : ''}</output>
<TimeRangeSlider
	bind:from
	bind:to
	bind:draft
	{...options}
	{onchange}
	{oninput}
	data-testid="slider"
/>
<TimeRuler bind:from bind:to bind:draft {...options} data-testid="follower" />
<TimeRuler bind:from bind:to {...options} data-testid="value-only" />
