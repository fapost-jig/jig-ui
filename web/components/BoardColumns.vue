<script setup lang="ts">
  import { ChevronLeft, ChevronRight } from '@lucide/vue';
  import type { Column, Place, PrStatus, ReadyDetails, Reviewers } from '@/api';
  import type { StagingStep } from '@/lib/staging';
  import { Button } from '@/components/ui/button';
  import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
  import { useDrop } from '@/lib/drop';
  import { specOpens } from '@/lib/sift';
  import { cardKey } from '@/lib/task-key';
  import { attentionFill, columnAccent } from '@/lib/tones';
  import ColumnHeader from './ColumnHeader.vue';
  import GroupPanel from './GroupPanel.vue';
  import TaskCard from './TaskCard.vue';

  /**
   * The board side by side; `selected` is the card expanded into its `details`. A card is moved in Jig's queue by
   * dragging it within its column, or from its menu; `pending` is the one whose change is on its way. A column in `folded`
   * is a narrow strip: its count, its title and a square for each card, and it still takes a drop.
   */
  defineProps<{
    project: string;
    columns: Column[];
    selected?: string;
    details?: ReadyDetails | 'unavailable';
    pending?: string;
    /** The ids of the columns shown as strips; none when absent. */
    folded?: string[];
    changed?: string[];
    /** Sorted other than by Jig's queue: a card moves neither by a drop within its column nor from its menu. */
    sorted?: boolean;
    /** A filter hides some cards: a card moves among those shown, and to either end of its column. */
    filtered?: boolean;
    /** The ids of the project's specs: a card's spec among them opens on the Specs view. */
    specs?: string[];
    /** The task whose review request is open, and whom the forge offers once read. */
    reviewing?: {
      task: string;
      reviewers?: Reviewers;
    };
    /** The task whose pull request's status is open, and the forge's answer once read. */
    prStatus?: {
      task: string;
      read?: PrStatus;
    };
  }>();

  const emit = defineEmits<{
    toggle: [task: string];
    move: [task: string, place: Place];
    prioritise: [task: string, priority: number | null];
    pause: [task: string, ask: boolean];
    resume: [task: string];
    close: [task: string];
    openSpec: [spec: string];
    staging: [task: string, step: StagingStep];
    fold: [column: string, folded: boolean];
  }>();

  const drag = useDrop(
    (task, place) => emit('move', task, place),
    (task) => emit('pause', task, true),
    (task) => emit('resume', task),
    (task) => emit('staging', task, 'land'),
  );

  const { gap } = drag;
</script>

<template>
  <!-- An open column is at least 17rem, so a card's footer fits; the board scrolls sideways when they do not fit the window. A folded one is a strip. -->
  <div
    class="grid min-h-0 flex-1 grid-flow-col gap-3 overflow-auto px-3 pb-3"
    :style="{ gridTemplateColumns: columns.map((c) => (folded?.includes(c.id) ? '2.75rem' : 'minmax(17rem,1fr)')).join(' ') }"
  >
    <GroupPanel
      v-for="column in columns"
      :key="column.id"
      :accent="columnAccent[column.id] ?? 'bg-border'"
      sticky
      class="mt-3"
      :aria-labelledby="`column-${column.id}`"
      :class="gap?.list === column.id && gap.index < 0 && 'ring-2 ring-primary/40'"
      @dragover="(e: DragEvent) => drag.over(e, column.id, sorted || folded?.includes(column.id) ? undefined : column.cards)"
      @drop.prevent="drag.drop(column.id)"
    >
      <template #head>
        <!-- One head for both: the fold button stays the same element, so a press keeps its focus; on a strip it goes first. -->
        <div
          :class="
            folded?.includes(column.id)
              ? 'flex flex-col items-center gap-2 px-1 pt-2 pb-1'
              : 'flex items-center gap-1 pt-2.5 pr-2 pb-1 pl-3'
          "
        >
          <h2 :id="`column-${column.id}`" :class="!folded?.includes(column.id) && 'min-w-0 flex-1'">
            <ColumnHeader :title="column.title" :count="column.cards.length" :vertical="folded?.includes(column.id)" />
          </h2>
          <Button
            variant="ghost"
            size="icon-xs"
            :class="folded?.includes(column.id) && '-order-1'"
            :aria-label="`${folded?.includes(column.id) ? 'Unfold' : 'Fold'} ${column.title}`"
            :aria-expanded="!folded?.includes(column.id)"
            :title="folded?.includes(column.id) ? 'Unfold' : 'Fold'"
            @click="emit('fold', column.id, !folded?.includes(column.id))"
          >
            <ChevronRight v-if="folded?.includes(column.id)" />
            <ChevronLeft v-else />
          </Button>
        </div>
      </template>
      <TooltipProvider v-if="folded?.includes(column.id)" :delay-duration="300">
        <ul class="flex flex-wrap justify-center gap-1 px-1.5 pt-1.5 pb-2">
          <li v-for="task in column.cards" :key="task.id">
            <Tooltip>
              <TooltipTrigger as-child>
                <RouterLink
                  :to="`/projects/${encodeURIComponent(project)}/tasks/${encodeURIComponent(task.id)}`"
                  :aria-label="task.id"
                  class="block size-2.5 rounded-[2px]"
                  :class="[
                    changed?.includes(task.id) ? attentionFill : 'bg-foreground/35 hover:bg-foreground/70',
                    pending === task.id && 'animate-pulse',
                  ]"
                />
              </TooltipTrigger>
              <TooltipContent side="right" class="max-w-64 flex-col items-start gap-0.5">
                <span class="font-mono text-xs">{{ cardKey(task.id, task.goal, false) ?? task.id }}</span>
                <span v-if="task.goal" class="line-clamp-3 text-xs opacity-70">{{ task.goal }}</span>
                <span v-if="pending === task.id" class="text-xs">sending to Jig…</span>
                <span v-else-if="changed?.includes(task.id)" class="text-xs">Changed while you acted</span>
              </TooltipContent>
            </Tooltip>
          </li>
        </ul>
      </TooltipProvider>
      <ul v-else class="relative flex flex-col gap-2 p-2">
        <li
          v-for="(task, i) in column.cards"
          :key="task.id"
          data-card
          :draggable="pending === undefined"
          class="relative"
          @dragstart="(e) => drag.start(e, column.id, task)"
          @dragend="drag.end()"
        >
          <span v-if="gap?.list === column.id && gap.index === i" class="absolute inset-x-0 -top-1.5 h-0.5 bg-primary" aria-hidden="true" />
          <TaskCard
            :project="project"
            :task="task"
            :open="selected === task.id"
            :details="selected === task.id ? details : undefined"
            :cards="column.cards"
            :sorted="sorted"
            :filtered="filtered"
            :busy="pending === task.id"
            :changed="changed?.includes(task.id)"
            :spec-opens="specOpens(task, specs)"
            :reviewing="reviewing?.task === task.id ? reviewing : undefined"
            :pr-status="prStatus?.task === task.id ? prStatus : undefined"
            @toggle="$emit('toggle', task.id)"
            @move="(place) => $emit('move', task.id, place)"
            @prioritise="(p) => $emit('prioritise', task.id, p)"
            @pause="(ask) => $emit('pause', task.id, ask)"
            @resume="$emit('resume', task.id)"
            @close="$emit('close', task.id)"
            @open-spec="(spec) => $emit('openSpec', spec)"
            @staging="(step) => $emit('staging', task.id, step)"
          />
          <span
            v-if="gap?.list === column.id && gap.index === column.cards.length && i === column.cards.length - 1"
            class="absolute inset-x-0 -bottom-1.5 h-0.5 bg-primary"
            aria-hidden="true"
          />
        </li>
        <li v-if="column.cards.length === 0" class="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
          nothing here
        </li>
      </ul>
    </GroupPanel>
  </div>
</template>
