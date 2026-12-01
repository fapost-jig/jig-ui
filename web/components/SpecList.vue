<script setup lang="ts">
  import { computed, ref } from 'vue';
  import type { Spec } from '@/api';
  import { Input } from '@/components/ui/input';
  import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
  import { listed, matchingSpecs, shownRoadmap, specDetails, specLabel } from '@/lib/specs';
  import GroupPanel from './GroupPanel.vue';
  import ProgressRing from './ProgressRing.vue';

  /**
   * The project's specs on a panel of their own, each a one-line button: a ring of its roadmap's progress and its id in
   * words ("Extension docs"); `chosen` is the one shown, a white card on the panel's tint with its label in bold. The rest
   * — the title, the roadmap count, epic and priority, and that a complete spec can be closed — is in a tooltip on hover
   * and focus; a complete spec goes last.
   */
  const props = defineProps<{
    specs: Spec[];
    chosen?: string;
  }>();

  const emit = defineEmits<{
    choose: [id: string];
  }>();

  const query = ref('');
  const shown = computed(() => matchingSpecs(listed(props.specs), query.value));
</script>

<template>
  <GroupPanel class="md:max-h-[calc(100vh-8rem)]">
    <nav aria-label="Specs" class="flex min-h-0 flex-col gap-2 p-2">
      <Input v-model="query" type="search" class="bg-card dark:bg-background" placeholder="Find a spec…" aria-label="Find a spec" />
      <p v-if="shown.length === 0" class="px-2 text-muted-foreground">No spec is called that.</p>
      <TooltipProvider v-else :delay-duration="300">
        <ul class="flex min-h-0 flex-col overflow-y-auto">
          <li v-for="spec in shown" :key="spec.id">
            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  type="button"
                  class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left"
                  :class="
                    spec.id === chosen
                      ? 'bg-card shadow-xs ring-1 ring-border dark:bg-foreground/12 dark:ring-foreground/25'
                      : 'hover:bg-card/60'
                  "
                  :aria-current="spec.id === chosen ? 'true' : undefined"
                  @click="emit('choose', spec.id)"
                >
                  <ProgressRing :done="shownRoadmap(spec).progress?.done ?? null" :total="shownRoadmap(spec).progress?.total ?? null" />
                  <span class="min-w-0 flex-1 truncate text-[13px]" :class="spec.id === chosen && 'font-semibold'">{{
                    specLabel(spec.id)
                  }}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" class="flex-col items-start gap-0.5 text-xs">
                <span class="font-medium">{{ specDetails(spec).title }}</span>
                <span class="opacity-70">{{ specDetails(spec).progress }}</span>
                <span v-if="specDetails(spec).kind" class="opacity-70">{{ specDetails(spec).kind }}</span>
                <span v-if="specDetails(spec).close" class="opacity-70">Complete — close it</span>
              </TooltipContent>
            </Tooltip>
          </li>
        </ul>
      </TooltipProvider>
    </nav>
  </GroupPanel>
</template>
