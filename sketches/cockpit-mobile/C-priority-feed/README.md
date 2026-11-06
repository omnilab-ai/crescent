# Variant C — Priority Feed

No hero, no grid. One continuous "what matters now" feed, grouped by horizon (`Today` / `This week`), under a 44px header and a 30px mono status rail. The oversized clock hero and the widget grid are deliberately absent: the first thing on screen is a ranked list.

Open `index.html` directly in a browser — single file, no build, no external fonts or assets. Frame is a fixed `390 × 844`.

## Geometry (measured, DPR 2, viewport 390 × 844)

| Element | y-range | height |
|---|---|---|
| Header (`Cockpit` / `/cockpit`) | 0 – 44 | 44 |
| Status rail (`16:03` · … · `0 comms`) | 44 – 74 | 30 |
| `NEXT` eyebrow row (`6 open` right) | 74 – 142 | 68 |
| Feed panel | 142 – 658 | 516 |
| ↳ `Today` group head | 142 – 204 | 62 |
| ↳ rows 1–3 | 205, 269, 333 (64 each) | 192 |
| ↳ `This week` group head | 397 – 459 | 62 |
| ↳ rows 4–6 | 459, 523, 587 (64 each) | 192 |
| Activity drawer (collapsed) | 696 – 754 | 58 |
| Bottom nav (7 items) | 780 – 844 | 64 |
| **Canvas remainder** | 754 – 780 | 26 |

`document.scrollWidth === 390`, `scrollHeight === 844`: no horizontal overflow, no scrollbar chrome (`::-webkit-scrollbar { display: none }` on the internal scroll region).

**Fold check:** rail + all six rows are above the fold — row 5 bottom is 587 and row 6 bottom is 651, both well under 844 and above the nav at 780. The requirement was five rows; six fit, so the feed reads complete on first paint with no card stack and no hero consuming vertical space.

## Structure

- **Header** — wordmark with a teal status pip, `/cockpit` path in mono at 45% ink.
- **Status rail** — five mono cells, 1px hairline separators, `space-between`; the clock is the only element at full ink weight.
- **`NEXT` eyebrow** — 10px mono, `.2em` tracking, hairline rule to a `6 open` counter.
- **Feed panel** — a single near-white surface (12px radius, 1px hairline, `rgba(15,23,42,.10) 0 10px 30px -18px`). Two group heads inside the same surface, so the feed reads as one object rather than a stack of cards.
- **Rows** — 64px, 2px × 30px kind bar flush left (aligned to the text block, not the full row), bold 14px `-0.012em` title, 9.5px mono meta line, 14px chevron. Meta values use the literal `·` separator; a 4px dot precedes live status flags.
- **Activity strip** — one collapsed line, `Activity · 5 agents · open telemetry →`.
- **Nav** — 7 mono items at 8px, active `COCKPIT` carries a 14px teal rule above the label.

### Kind bars

| Bar | Token | Item |
|---|---|---|
| teal | `--frost-teal` | task — `Ship name feature to prod`, `Audit vault access` |
| ice | `--frost-ice` | event — `Team sync`, `Flight to HKG` |
| amber | `--frost-amber` | deadline — `Payout approval due` |
| grey | `rgba(15,23,42,.28)` | memo — `Renew crescent domain before Nov 1` |

`In progress` flags teal, `Blocked` flags rose (`--frost-rose`), so severity is readable before the meta text is parsed.

## Interaction

- **Tap a row → done.** Adds `.done`: title `line-through` with a 45%-ink rule, row drops to `40%` opacity, kind bar shrinks to 18px, chevron fades. Tapping again restores it. `aria-pressed` tracks the state.
- **Tap the activity strip → heatmap.** `grid-template-rows: 0fr → 1fr` transition on the drawer body; 5 agents × 32 days of cells (160), seeded so the pattern is stable across reloads, teal ramp at 22 / 42 / 68 / 100% with a less→more legend. The arrow rotates from `→` to `↑` to signal an open state, `aria-expanded` flips, and the feed scroll region settles so the expanded block sits exactly on the nav line (drawer bottom 780, scroll 83 of 83).
- Collapsing returns the scroll region to 0 so the header/rail rhythm is intact.
- `prefers-reduced-motion: reduce` collapses all transitions.

## Design notes

- Air is distributed into the section rhythm (68 eyebrow, 62 group heads) rather than pooled at the bottom, so the 26px remainder above the nav reads as a bottom inset rather than dead space.
- The eyebrow, group labels, status rail, meta lines and nav are all mono at 8–10px with `.12em`–`.2em` tracking; body copy stays in the system sans stack at `-0.012em`, which is what separates "console" from "list".
- No emoji anywhere; the only iconography is the chevron, the arrow, and the teal pip.

## Files

- `index.html` — the whole mockup (markup, tokens, interaction).
- `preview-closed.png` — 780 × 1688 render, DPR 2, default state.
- `preview-open.png` — same, drawer open with one row marked done.
