---
id: convention-vue
type: convention
status: active
domains: []
paths:
  - "web/**"
summary: MAY/MUST/MUST NOT for web/ layers (views → components → components/ui), styling, lib decisions with tests, and the canvas
reviewed_at: 2026-12-16
---
# The page in Vue

## Practice

- `<script setup lang="ts">` everywhere; type-based `defineProps` / `defineEmits`, a line per
  member (convention-code-style); `defineModel` for a v-model.
- A view's reads go through `lastWins` (`lib/last-wins.ts`), so an older answer never lands over a
  newer one, and start from `onChange`, which runs them once the change stream is open — no read
  on mount (feature-live-updates). The one exception: a write's own read lands even when a later
  one superseded it, if Jig's revision shows it newer than what is shown, so the next write goes on
  it (`newer` in `lib/knowledge.ts`, adr-20261114-knowledge-decisions-are-queued-on-the-page).
- In `<script setup>`, a `computed` or `ref` is declared above every `watch` or `computed` that reads it: a watch's
  getter runs at setup, and one reading a `const` declared below it throws a ReferenceError that leaves the component
  blank — no type check or test of `lib/` sees it (task `fix-card-tdz`: the project card after `close-merged-together`).
- Layers point one way: `views/` → `components/` → `components/ui/`; `lib/` from any of them.

```
components/ui/ (shadcn-vue)
MAY:      hold any shadcn-vue component and change it
MUST:     merge a given `class` with cn() where the component styles its own element
MUST NOT: import api.ts, Jig UI's components or views

components/ (Jig UI's own)
MAY:      import Jig UI's types and pure helpers (describe, link) from api.ts, anything from
          components/ui/ and lib/
MUST:     take props and emit events
MUST NOT: call call(), client or onChange(), or read the address (writing a link is fine)

views/ and App.vue
MUST:     be the only callers of call(), client and onChange()
```

- `v-html` only for what `rendered()` (`lib/markdown.ts`) gives — Markdown cleaned by DOMPurify —
  with an `eslint-disable-next-line vue/no-v-html` naming it (adr-20261030-a-task-document-is-shown-as-written).
- Styling is Tailwind utilities and the theme's tokens (`bg-background`, `text-muted-foreground`…);
  no `<style>` blocks. A colour that means something comes from `lib/tones.ts` only.
- Text is the system's sans; `font-mono` (or `<code>`) only for ids, commands, code, branches,
  versions, settings keys and paths. 14px body, 13px secondary text and controls, 12px meta;
  headings in sentence case (adr-20261110-the-page-speaks-a-quiet-design-language).
- A group of cards or a section of a page is a `GroupPanel`, its accent, if any, from `lib/tones.ts`;
  what it holds is `bg-card`. One without a border of its own, as the chosen project in the project list,
  takes `ring-1 ring-border`: in dark `bg-card` is barely off the panel's tint. A chosen item on a panel in the dark theme
  is `bg-foreground/12` with a stronger ring, for the same reason (adr-20261125-the-page-opens-tasks-and-questions-over-the-board). A component whose look
  rests on its panel holds the panel itself, so the canvas shows it as the page does.
- Variants go through class-variance-authority, as shadcn-vue's own do.
- An interactive widget (a toggle, a disclosure, a menu) is a Reka UI primitive, for its keyboard
  and ARIA, not a `<div>` with handlers.
- A decision about what to show — what a card says it waits for, and its tone — lives in
  `lib/*.ts` with a test, not in a template.
- A component in `components/`, or one of `components/ui/` the page uses directly, has a section
  in `views/CanvasView.vue` covering its variants and states.
- shadcn-vue components are added with `npx shadcn-vue@latest add <name>`, then moved to
  devDependencies if the CLI put anything under `dependencies`, and its bumps of packages already
  installed reverted. A component comes in `reka-lyra`'s shape: give it the theme's radius and the
  page's sizes, as the others have.
- A question before a write, a report and a form open in a dialog, not in place on a card; closing a question is Cancel. A
  component that opens one draws it in place when the canvas provides `INLINE_DIALOGS` (`lib/inline.ts`), beside its
  variants (adr-20261125-the-page-opens-tasks-and-questions-over-the-board).
- Every press reports by a spinner on its button and a toast (`vue-sonner`, shadcn-vue's Sonner, a devDependency), raised only
  through `lib/report.ts` (`reporter(key, onClosed?)`, `kindOf(tone)`), never by calling `toast` in a component: a result that
  went well goes by itself after 8 s, an error and a result that needs a look (attention) stay until closed, and a toast goes
  with the view that holds it (`clear` on unmount). A question before an action is a dialog; a refusal inside its own dialog
  stays there (adr-20261126-every-press-reports-in-a-toast). Its colours, like every other, come from `lib/tones.ts`
  only.
- A preference of one browser goes to `localStorage` under a `jig-ui.` key, every read and write
  in try/catch; a refusal keeps the default.

## Example

`TaskCard` takes a task and links its page; `BoardColumns` lays the cards
out; `TaskView` reads the details through `readTask`. `waits()` in `lib/waits.ts` decides the card's note and tone, tested in
`lib/waits.test.ts`, held in a `computed`; `toneRule` paints it.

## Rationale

adr-20261018-page-built-from-shadcn-vue-with-router-and-canvas; approved in task `design-system`'s design, 2026-10-18.
