<script setup lang="ts">
  import { computed, inject } from 'vue';
  import { Button } from '@/components/ui/button';
  import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
  import { INLINE_DIALOGS } from '@/lib/inline';
  import { toneRule } from '@/lib/tones';

  /**
   * The question before a write the page cannot take back: closing a ready task as done — final, and Jig decides whether
   * it may —, preparing one tested on staging for prod, whose pull request may merge itself into the main branch, or
   * merging a task's pull request into its base, which only a revert takes back. `close-all` asks it once for several
   * merged tasks, `tasks`, which the page then closes one after another. A dialog over the page while it is shown;
   * closing it is Cancel.
   */
  const props = defineProps<{
    write: 'close' | 'close-all' | 'promote' | 'merge';
    task?: string;
    tasks?: string[];
  }>();

  const emit = defineEmits<{
    confirm: [];
    cancel: [];
  }>();

  const inline = inject(INLINE_DIALOGS, false);

  const ASKS = {
    close: {
      label: 'Close',
      question: (task: string) =>
        `Close ${task} as done? Jig closes it only if its pull request has merged, and asks the forge to be sure. A closed task leaves the board for good.`,
      button: 'Close task',
    },
    'close-all': {
      label: 'Close',
      question: (tasks: string) =>
        `Close ${tasks} as done? Jig closes each only if its pull request has merged, and asks the forge to be sure; they go to Jig one after another. One that Jig refuses is named when it is done and the others go on, unless the refusal is about the whole project: then the rest are given back and stay on the card. A closed task leaves the board for good.`,
      button: 'Close all',
    },
    promote: {
      label: 'Prepare for prod',
      question: (task: string) =>
        `Prepare ${task} for prod? Jig pushes its branch and opens its pull request into the main branch; where the project merges promotions itself, it merges once its checks pass.`,
      button: 'Prepare for prod',
    },
    merge: {
      label: 'Merge',
      question: (task: string) =>
        `Merge ${task}'s pull request into its base? Jig merges it on the forge and closes the task once its knowledge decision is recorded; only a revert takes a merge back.`,
      button: 'Merge',
    },
  };

  const asks = ASKS[props.write];
  /** What the question is about: the task, or the tasks of Close all merged by name. */
  const subject = computed(() => (props.write === 'close-all' ? (props.tasks ?? []).join(', ') : (props.task ?? '')));
  const count = computed(() => props.tasks?.length ?? 0);
</script>

<template>
  <section
    v-if="inline"
    :aria-label="write === 'close-all' ? `Close ${count} merged tasks` : `${asks.label} ${task}`"
    :class="toneRule.attention"
    class="flex flex-col gap-2 text-[13px]"
  >
    <p>{{ asks.question(subject) }}</p>
    <div class="flex gap-2">
      <Button size="xs" @click="emit('confirm')">{{ asks.button }}</Button>
      <Button variant="ghost" size="xs" @click="emit('cancel')">Cancel</Button>
    </div>
  </section>
  <Dialog v-else :open="true" @update:open="(open: boolean) => !open && emit('cancel')">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle v-if="write === 'close-all'">Close {{ count }} merged tasks?</DialogTitle>
        <DialogTitle v-else
          >{{ asks.label }} <code class="font-mono text-sm font-normal">{{ task }}</code>?</DialogTitle
        >
        <DialogDescription class="text-[13px]">{{ asks.question(subject) }}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" size="sm" @click="emit('cancel')">Cancel</Button>
        <Button size="sm" @click="emit('confirm')">{{ asks.button }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
