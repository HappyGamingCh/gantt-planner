# Proposal: cancelled tasks

Status: **approved by the owner with two changes, and built (2026-12-18).** The rules now live in SPEC.md (§2, §4.3, §4.6–§4.8, §5.6–§5.13, §6, §7.5–§7.9, §8, §9.3, §11.1) and its decisions in §17. Where the build differs from this draft, SPEC.md wins; the differences are listed at the end.

## What was asked (2026-12-18)
Some tasks planned at the start are cancelled once the work has begun. Should the app know "cancelled", how should it be entered, and should it go in Progress?

## Recommendation: a Cancelled mark of its own, not in Progress
Progress is the wrong place:
- Progress is a number from 0 to 100, and the template's Excel rule refuses text there. Typing "Cancel" is blocked, and loosening the rule would let typing mistakes through too.
- A task can be cancelled halfway. Writing "Cancel" over its 40 % throws away what was really done.
- Everything that averages Progress (the app's percentages, the S-curve, any formula in the user's own Excel) would have to skip a word.

## In Excel
- A new input column **Cancelled** (dark header, a drop-down with `Yes`). Also read: `Y`, `x`, `TRUE`, `Cancelled`, `ยกเลิก`; blank = not cancelled.
- A file without the column opens and saves exactly as today; the column is added the first time a task is cancelled.
- The calculated **Status** column says `Cancelled`.
- Why it was cancelled goes in Remarks.

## In the app
- The drawer gets **Cancel task** / **Restore task** (in both modes; one undo step). Several selected tasks can be cancelled at once.
- A cancelled task stays in the list, so the plan still shows what was planned: its name struck through and grey, a "Cancelled" chip, and on the Gantt its planned bar as a grey outline (no forecast bar). Filter gets **Hide cancelled**.
- Its Progress and actual dates stay as they were typed (a record of what was done) but are read-only until it is restored.

## In the calculation
- **Not counted anywhere**: % complete, planned %, the S-curve, the task counts, progress by assignee and the report. The project can reach 100 % without it, and the Tasks KPI adds "2 cancelled".
- **Its successors stop waiting for it**: the links pass through it to its own predecessors, as if it took no time. A → B → C with B cancelled: C now starts right after A.
- Never Late, never critical, and no warnings about its dates or progress.
- Its planned dates stay as they were when it was cancelled.
- A major task whose tasks are all cancelled shows as cancelled; cancelling a major task cancels all its tasks.
- Restoring the task brings every number back.

## Example
A (2 days) → B (3 days) → C (2 days); B is cancelled on the second day of the job:
- B's planned bar stays, grey; C now starts right after A, and the forecast finish moves 3 days earlier.
- The project's % complete and the S-curve count A and C only. The planned curve changes too: the scope is smaller.

## For the owner to decide
1. A separate **Cancelled** column (`Yes` / blank), not Progress — OK?
2. Successors follow its predecessors (the links pass through the cancelled task) — OK? (The other way: its links just drop, and a successor with no other link starts on its own date.)
3. Left out of every percentage and the S-curve, the planned curve included, even when part of it was done — OK?
4. Kept in the list, struck through, with a filter to hide cancelled tasks — OK?

The owner agreed on 2026-12-18 to a column of its own (1, widened to hold additions too), to 3 and to 4, and chose the other way for 2.

## Built differently from this draft
- **One column for both:** the owner asked for the column to hold *additions* too, and left its name to us: **Scope**, with `Cancelled` and `Addition` (blank = the original plan). An addition is a label: it counts like any task, and the KPI strip, the Filter and the report name it.
- **Successors keep following the cancelled task** (owner decision, instead of the links passing through it). The cancelled task keeps its place among the links, placed like a task not started, but never pushed by the status date (no work waits for it) and not moved by its progress or actual dates. On the critical path it passes on its successors' late finish, uncapped by the project finish it isn't part of.
- **Drawer:** a segmented control Original · Addition · Cancelled, right after Forecast in Track mode and above Remarks in Plan mode; on a major task it sets every leaf task.
- **Filter:** a Scope group with three checkboxes (Original plan, Addition, Cancelled) rather than a "Hide cancelled" switch.
- **Report:** a "Scope changes" table on the Needs attention page; the Gantt and Print Gantt draw a cancelled task as an empty dashed outline.
