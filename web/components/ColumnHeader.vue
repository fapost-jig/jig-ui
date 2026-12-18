<script setup lang="ts">
  /**
   * A column's title and its count; its colour is the stripe of the panel it heads. `vertical` is for a folded column's
   * narrow strip: the count on top, the title written downwards.
   */
  defineProps<{
    title: string;
    count: number;
    vertical?: boolean;
  }>();
</script>

<template>
  <span v-if="vertical" class="flex flex-col items-center gap-2">
    <span class="text-muted-foreground tabular-nums" :aria-label="`${count} ${count === 1 ? 'task' : 'tasks'}`">{{ count }}</span>
    <span class="font-semibold whitespace-nowrap [writing-mode:vertical-rl]">{{ title }}</span>
  </span>
  <span v-else class="flex w-full items-center gap-2 font-semibold">
    {{ title }}
    <span class="font-normal text-muted-foreground tabular-nums" :aria-label="`${count} ${count === 1 ? 'task' : 'tasks'}`">{{
      count
    }}</span>
  </span>
</template>
