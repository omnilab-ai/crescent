# Variant B — "Glance Grid"

Mobile cockpit, 390×844, Frost Console light theme. **No hero card.** The dark starry clock hero
(~75% of the viewport) is deleted; the screen now opens with a dense 2×2 at-a-glance grid and the
Memo Board is already on screen.

Open `index.html` in a browser at exactly **390×844** (DPR 2 for the reference renders).

## What's on screen

| Band | Content |
|---|---|
| Header, 44px, sticky | `Cockpit` + `/cockpit` · right: `LIVE` (teal dot) + `2 AGENTS` |
| 2×2 grid | Clock `16:03` / `Sun 25 Oct` · Agents `2` · Comms `0` / `All clear` · Next up `Team sync` / `Tue 10:00` |
| Memo Board | 3 rows, count + circular `+` in the head, `×` per row |
| Mission Board | 3 compact cards with status pills |
| Chronology | 3 dated lines, next item teal |
| Activity | 5 cells, `less` → `more` |
| Bottom nav | COCKPIT (active) · BOARD · CALENDAR · DOCS · VAULT · AGENTS · SETUP |

## Geometry (measured, not eyeballed)

- Tiles: **175 × 86**, 8px gap, 16px side margins → grid occupies y 44–236.
- Memo head: y 250–270. First memo row: **y 278–312**.
- Bottom nav: 58px, pinned y 786–844.
- Document width 390 — no horizontal overflow; scrollbars hidden (`scrollbar-width:none`, `::-webkit-scrollbar{display:none}`).

**Fold check:** first viewport (844px) shows the full grid, the Memo Board head and all three memo
rows (panel ends at 383px). Two thirds of the fold is left for Mission Board, Chronology and
Activity, which are also inside the first viewport.

## Design notes

- Clock is the **only** dark surface: `#0b1a2b` with a faint teal bloom and 10 star dots
  (7 via radial-gradients, 3 brighter 1.5px sparks). The night identity survives as an accent,
  not as the page.
- The other three tiles are white frost panels — 1px hairline, 12px radius,
  `rgba(15,23,42,.10) 0 10px 30px -18px` shadow.
- Tiles share one type rhythm: 9px uppercase mono label at the top, one 22px mono value (the
  `Next up` tile uses a 14.5px semibold word instead of a number), 9px mono caption underneath.
- No emoji. Section labels are 9px mono, `.12em` tracking. Colour is used only for state:
  teal = live/next, rose = blocked/failed, ink = everything else.

## Interactions

1. **Agents tile expands inline.** Click/tap (or Enter/Space — it is a `role="button"` with
   `aria-expanded`) and the tile grows from 86px to ~97px, revealing two agent rows inside the tile
   itself: `Hermes` (teal dot, `4m ago`) and `Morning Cron` (rose dot, `1h ago`). The chevron flips,
   the "tap to expand" hint fades out, and the whole row of the grid grows with it — no overlay,
   no sheet.
2. **Memo `×` deletes a row.** The row fades and collapses to zero height, is removed from the DOM,
   and the head counter re-syncs. Deleting all three leaves an empty-state line (`No memos`).
3. **Memo `+`** inserts a new row at the top (`New memo`) so the delete path can be round-tripped.

## Files

- `index.html` — single file, no dependencies, tokens in `:root`.
- `shot-fold-2x.png` — 780×1688 (390×844 @2×), default collapsed state.
- `shot-expanded-2x.png` — same frame with the Agents tile expanded.

## Why this beats the hero variant

The clock hero proved the identity but cost the entire fold: memos, missions and chronology were
all below it. Here the clock keeps a tile, and eight pieces of information are legible without a
single scroll — while the grid still reads as a console rather than a feed.
