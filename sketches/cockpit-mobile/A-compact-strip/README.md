# A — Compact Strip

Mobile cockpit mockup for Project Crescent (Harbour / Frost Console). The night-sky hero
collapses into one 104px dark strip, so real widgets start in the first viewport instead of
below it.

Open `index.html` directly — no build, no dependencies, one file.

## The idea

The old hero card was a full starry sky with a moon disc and ate roughly three quarters of
the first screen. It was beautiful and useless: the clock is a glance, not a destination.
Here the same identity survives as a **strip**: one moon, one time, one line of context,
two live counters. Everything else on the screen is work.

It is deliberately not a card-with-a-photo. The background is a two-stop navy gradient
(`#0b1a2b` → `#123049`) with four sub-3px star dots, a 1px `rgba(255,255,255,.10)` hairline
and a faint inset highlight on the top edge. No photography, no glass effect, no glow.

## Spec as built

| Item | Value |
| --- | --- |
| Frame | exactly 390 × 844, DPR 2, no page scrollbar |
| Strip | 104px tall, 12px radius, 16px side margins, gradient + stars, no image |
| Strip left | 34px moon disc, `16:03` at 26px mono / 500 |
| Strip under time | `Sun 25 Oct · Full moon · 100%` 9.5px, `Europe/Berlin` 9px mono |
| Strip right | teal dot + `2 agents`, `0 comms` stacked, right aligned |
| Header | `Cockpit` + `/cockpit`, live dot + `2 AGENTS` |
| Memo Board | 3 rows, 14 × 14 delete affordance per row, `+` in the head |
| Mission Board | `Ship name feature to prod` (In progress, CY / HERMES), `Draft Q4 retainer` (Todo), `Audit vault access` (Blocked) |
| Chronology | `Team sync — Tue 10:00`, `Payout approval due — Mon 3 Nov`, `Flight to HKG — Fri 18:40` |
| Bottom nav | 7 tabs, 57px, 17px icons + 8.5px mono captions |

Tokens are the Frost set, declared once in `:root` and used verbatim. Mono labels at
9–10px with `.12em` tracking; panel titles are mono but stay in their given case so the
strings read exactly as specified. No emoji anywhere.

## Fold check (measured, 390 × 844 at DPR 2)

| Element | y |
| --- | --- |
| Header | 0 – 49 |
| Strip | 49 – 153 |
| Memo Board (3 rows) | 165 – 328 |
| Mission Board, card 1 | 379 – 444 |
| Mission Board, card 2 | 444 – 485 |
| Mission Board, card 3 | 485 – 525 |
| Chronology | 538 – 692 |
| Bottom nav | 787 – 844 |

The hero now costs 104px instead of ~630px: Memo Board and the first two Mission cards land
comfortably above the nav, and Chronology is visible without scrolling. Add memos and the
screen scrolls internally; the nav stays fixed and the mockup frame never grows.

## Interaction

- `+` inserts an editable row at the top of Memo Board. Enter or clicking away commits it,
  Escape or committing it empty discards it. Only one editor opens at a time.
- The 14px `×` on each row removes that row (works mid-edit too, committing nothing).
- Deleting every memo shows a quiet `No memos` state rather than an empty box.
- The `In progress` pill is a status, not a control — it filters nothing, by design.

## Files

- `index.html` — the mockup (self-contained).
- `preview-390x844@2x.png` — 780 × 1688 render for review.

## Notes / open questions

- Chronology being fully visible here means the screen does not scroll in the default
  state; with a 4th memo it does. If the product wants a hard "content continues" affordance,
  the panel order (Memo → Mission → Chronology) is the natural place to decide it.
- The moon is drawn, not photographed, so it stays crisp at any DPR and carries no asset cost.
