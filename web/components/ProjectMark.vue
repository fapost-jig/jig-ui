<script setup lang="ts">
  import { CircleAlert, CircleX, Clock, GitMerge, GitPullRequest, Loader2 } from '@lucide/vue';
  import { type Component, computed } from 'vue';
  import { describe, type Machine } from '@/api';
  import type { Listed } from '@/lib/projects';
  import { attentionFill, badFill, toneText } from '@/lib/tones';
  import { upgradeStep, type UpgradeStepKind } from '@/lib/upgrade';

  /**
   * Beside a project's name in a list: where its upgrade stands (`upgradeStep`: queued, upgrading, a pull request to merge,
   * merged, needs you, failed, done) as a small mark with its sentence on hover, how many things need the person there, `!`
   * when it cannot be read — why, on hover —, `…` while it is read; nothing else. `machine` is what Upgrade all is doing.
   */
  const props = defineProps<{
    project: Listed;
    machine?: Machine;
  }>();

  const step = computed(() => upgradeStep(props.project, props.machine));

  /** Each step's icon; the finished upgrade is a tick in its word. */
  const icons: Partial<Record<UpgradeStepKind, Component>> = {
    queued: Clock,
    upgrading: Loader2,
    pr: GitPullRequest,
    merged: GitMerge,
    'needs-you': CircleAlert,
    failed: CircleX,
  };
</script>

<template>
  <span
    v-if="step"
    :class="step.tone === 'attention' ? attentionFill : toneText[step.tone]"
    class="inline-flex items-center gap-1 rounded-full px-1.5 text-xs font-medium whitespace-nowrap"
    role="img"
    :title="step.text"
    :aria-label="step.text"
  >
    <component :is="icons[step.kind]" v-if="icons[step.kind]" class="size-3" :class="step.kind === 'upgrading' && 'animate-spin'" />
    {{ step.word }}
  </span>
  <span
    v-if="project.state === 'ready' && project.attention.length > 0"
    :class="attentionFill"
    class="min-w-5 rounded-full px-1.5 text-center text-xs font-medium tabular-nums"
    :aria-label="`${project.attention.length} need you`"
  >
    {{ project.attention.length }}
  </span>
  <span v-else-if="project.state === 'reading'" class="px-1 text-muted-foreground" aria-label="being read">…</span>
  <span
    v-else-if="project.state !== 'ready'"
    :class="badFill"
    class="min-w-5 rounded-full px-1.5 text-center text-xs font-medium"
    :title="describe(project)"
    :aria-label="`not readable: ${describe(project)}`"
    >!</span
  >
</template>
