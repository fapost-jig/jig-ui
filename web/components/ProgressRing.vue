<script setup lang="ts">
  import { computed } from 'vue';
  import { doneStroke } from '@/lib/tones';

  /** A roadmap's progress as a ring that fills clockwise from the top; `done` and `total` both null draws the empty track, for a roadmap with no progress. */
  const props = defineProps<{
    done: number | null;
    total: number | null;
  }>();

  const RADIUS = 6;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

  const share = computed(() => (props.done === null || !props.total ? 0 : Math.min(props.done / props.total, 1)));
  const label = computed(() =>
    props.done === null || props.total === null ? 'no roadmap progress' : `${props.done} of ${props.total} done`,
  );
</script>

<template>
  <svg
    class="size-4 shrink-0 -rotate-90"
    viewBox="0 0 16 16"
    fill="none"
    role="progressbar"
    aria-valuemin="0"
    :aria-valuemax="total ?? undefined"
    :aria-valuenow="done ?? undefined"
    :aria-label="label"
  >
    <circle cx="8" cy="8" :r="RADIUS" stroke="currentColor" stroke-width="2" class="text-muted" />
    <circle
      v-if="share > 0"
      cx="8"
      cy="8"
      :r="RADIUS"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="butt"
      :class="doneStroke"
      :stroke-dasharray="CIRCUMFERENCE"
      :stroke-dashoffset="CIRCUMFERENCE * (1 - share)"
    />
  </svg>
</template>
