import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import { firstOccurrence, scheduleSentence, type RecurringRule } from "../lib/recurringTasks";
import {
  SCHEDULE_MONTH_NAMES,
  SCHEDULE_WEEKDAY_NAMES,
  formatScheduleTime,
  ordinalWords,
  scheduleDateInputValue,
  schedulePartsFromInstant,
  timeToMinutes,
} from "../lib/scheduleTz";
import {
  DEFAULT_PRIORITY_LEVELS,
  resolvePriorityLevels,
  type PriorityLevel,
} from "../lib/priorities";
import type { BoardStatus, RecurringTask } from "../types";
import { Modal } from "./Modal";
import { SelectSheet } from "./SelectSheet";

/**
 * The recurring task TEMPLATE editor.
 *
 * A template is a series, not a card: saving here creates/updates a
 * `recurring_tasks` row and nothing is placed on the board. The materialiser
 * creates occurrences at their scheduled instant.
 *
 * Every visible control maps to a payload field and a stored column. The rule
 * is read on the Hong Kong calendar, so the pickers collect HKT parts and the
 * payload carries plain integers; the preview sentence is computed by the same
 * engine the server runs, from the same parts, so what is read before Save is
 * what is stored.
 */

const RULES: { value: RecurringRule; label: string }[] = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "monthly-weekday", label: "Monthly · weekday" },
  { value: "yearly", label: "Yearly" },
];

const WEEKDAYS = SCHEDULE_WEEKDAY_NAMES;

const ORDINALS: { id: string; label: string }[] = [
  { id: "1", label: "1st" },
  { id: "2", label: "2nd" },
  { id: "3", label: "3rd" },
  { id: "4", label: "4th" },
  { id: "5", label: "5th" },
  { id: "-1", label: "Last" },
];

const ENDS_OPTIONS = [
  { id: "never", label: "Never" },
  { id: "on", label: "On a date" },
];

const POPUP_CSS = `
/* ===========================================================================
   RECURRING-TASK SHEET
   The mission brief's skeleton at dialog size: pinned head with an ice rule
   and a tracked mono eyebrow, a body of hairline bands (one concern each),
   a computed readout scored off the form, and a pinned footer action pair.
   Known-set controls are SelectSheet (the mission brief's picker); value
   controls (text, number, time, date) keep the flat 6px house field.
   =========================================================================== */

/* ---------- shell: the brief's pane, at dialog size ---------- */

.modal-backdrop:has(.rct-sheet) {
  /* the brief's own scrim (PEEK_CSS .pk-overlay), so the two sheets arrive the
     same way */
  background: rgba(233, 240, 247, 0.55);
  backdrop-filter: blur(8px) saturate(115%);
  -webkit-backdrop-filter: blur(8px) saturate(115%);
  padding: 24px 18px;
}
.kb-page .modal:has(.rct-sheet) {
  width: min(640px, 100%);
  max-height: min(90vh, 820px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 12px;
  background: var(--kb-panel);
  box-shadow: 0 2px 6px rgba(15, 32, 52, 0.08),
    0 40px 90px -40px rgba(14, 42, 70, 0.6),
    0 0 0 4px rgba(255, 255, 255, 0.25);
}
.kb-page .modal:has(.rct-sheet) .modal-header {
  flex: none;
  align-items: center;
  gap: 14px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--kb-hair);
  background: var(--kb-panel-2);
}
.kb-page .modal:has(.rct-sheet) .modal-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: 0;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(15, 23, 42, 0.16) transparent;
}
.kb-page .modal:has(.rct-sheet) .icon-btn {
  flex: none;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--kb-ink-3);
  font-size: 17px;
  line-height: 1;
  box-shadow: none;
  transition: color 0.16s ease, background 0.16s ease, border-color 0.16s ease;
}
.kb-page .modal:has(.rct-sheet) .icon-btn:hover {
  color: var(--kb-ink);
  background: var(--kb-panel-3);
  border-color: var(--kb-hair);
}
.kb-page .modal:has(.rct-sheet) .icon-btn:focus-visible {
  outline: 2px solid var(--kb-ice);
  outline-offset: 1px;
}

/* ---------- head (rendered through Modal's titleSlot) ---------- */

.rct-hd {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.rct-eb {
  display: flex;
  align-items: center;
  gap: 9px;
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.3em;
  text-transform: uppercase;
  color: var(--kb-ice-deep);
}
.rct-eb::before {
  content: "";
  width: 22px;
  height: 1px;
  flex: none;
  background: var(--kb-ice);
}
.rct-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.015em;
  line-height: 1.25;
  color: var(--kb-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---------- body: hairline bands, one concern each ---------- */

.rct-sheet { min-width: 0; }
.rct-body { display: block; }

.rct-band {
  display: grid;
  gap: 12px;
  padding: 15px 18px;
  border-bottom: 1px solid var(--kb-hair-soft);
}
.rct-band-hd {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.24em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}
.rct-band-hd::before {
  content: "";
  width: 12px;
  height: 1px;
  flex: none;
  background: var(--kb-hair-strong);
}

/* ---------- fields ---------- */

/* the field wrapper is now also used by divs that hold a picker, not only
   labels that hold an input: pickers carry their own aria-label, so they
   must not be nested in a <label>. Same geometry either way. */
.rct-sheet .rct-field {
  display: grid;
  gap: 6px;
  min-width: 0;
  margin: 0;
}
.rct-sheet .rct-field > span {
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}
.rct-sheet .rct-field input,
.rct-sheet .rct-field textarea {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  padding: 0 11px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 6px;
  background: var(--kb-panel);
  color: var(--kb-ink);
  font-family: var(--kb-sans);
  font-size: 13px;
  box-shadow: none;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.rct-sheet .rct-field textarea {
  min-height: 76px;
  padding: 9px 11px;
  line-height: 1.5;
  resize: vertical;
}
.rct-sheet .rct-field input::placeholder,
.rct-sheet .rct-field textarea::placeholder {
  color: var(--kb-ink-3);
}
.rct-sheet .rct-field input:hover,
.rct-sheet .rct-field textarea:hover {
  border-color: rgba(14, 165, 233, 0.42);
}
.rct-sheet .rct-field input:focus,
.rct-sheet .rct-field textarea:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.7);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}

/* ---------- placement and cadence grids ---------- */

.rct-place { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.rct-place .rct-field--tags { grid-column: 1 / -1; }

.rct-cadence { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.rct-field--full { grid-column: 1 / -1; }

.rct-note {
  grid-column: 1 / -1; margin: 0;
  font-family: var(--kb-mono); font-size: 9.5px; font-weight: 600;
  letter-spacing: 0.08em; color: var(--kb-ink-3);
}

/* ---------- repeat rule: board-shaped segmented strip, not pills ---------- */

.rct-rule {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.rct-rule button {
  appearance: none;
  position: relative;
  flex: 0 1 auto;
  min-height: 30px;
  padding: 0 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 6px;
  background: var(--kb-panel);
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  line-height: 1;
  text-transform: uppercase;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.rct-rule button::after {          /* 40px tap plate, no layout change */
  content: "";
  position: absolute;
  inset: -5px -3px;
}
.rct-rule button:hover {
  border-color: rgba(14, 165, 233, 0.55);
  background: rgba(14, 165, 233, 0.1);
  color: var(--kb-ice-deep);
}
.rct-rule button:active {
  background: rgba(14, 165, 233, 0.16);
}
.rct-rule button.on {
  border-color: var(--kb-ice);
  background: rgba(14, 165, 233, 0.1);
  color: var(--kb-ice-deep);
  box-shadow: inset 0 0 0 1px var(--kb-ice);   /* the board's "armed" ring */
}
.rct-rule button:focus-visible {
  outline: 2px solid var(--kb-ice);
  outline-offset: 1px;
}

/* ---------- computed readout (not a disabled field) ---------- */

.rct-band--readout {
  gap: 6px;
  padding: 13px 18px 14px;
  border-top: 1px solid var(--kb-hair-soft);
  border-bottom: 1px solid var(--kb-hair-soft);
  background: var(--kb-panel-2);
}
.rct-readout {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
}
.rct-readout-k {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}
.rct-readout-k::before {           /* live LED, the brief's .pk-save dot */
  content: "";
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;
  background: var(--kb-ice-bright);
  box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.18);
}
.rct-readout-v {
  font-family: var(--kb-mono);
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
  color: var(--kb-ink);
  overflow-wrap: anywhere;
}
.rct-readout-n {
  margin-left: auto;
  font-size: 11px;
  line-height: 1.4;
  color: var(--kb-ink-3);
}
.rct-readout-sum {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--kb-ink-3);
}

/* ---------- error ---------- */

.rct-err {
  margin: 0;
  padding: 9px 18px;
  border-top: 1px solid rgba(225, 29, 72, 0.22);
  background: rgba(225, 29, 72, 0.06);
  color: #b42318;
  font-size: 12px;
  line-height: 1.45;
}

/* ---------- footer action pair ---------- */

.rct-ft {
  position: sticky;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 10px 18px;
  border-top: 1px solid var(--kb-hair);
  background: var(--kb-panel-2);
}
.rct-btn {
  appearance: none;
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 30px;
  padding: 0 11px;
  border-radius: 6px;
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  line-height: 1;
  text-transform: uppercase;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.rct-btn::after {
  content: "";
  position: absolute;
  inset: -5px -3px;
}
.rct-btn--ghost {
  border: 1px solid var(--kb-hair-strong);
  background: var(--kb-panel);
  color: var(--kb-ink-3);
}
.rct-btn--ghost:hover {
  border-color: rgba(14, 165, 233, 0.55);
  background: rgba(14, 165, 233, 0.1);
  color: var(--kb-ice-deep);
}
.rct-btn--primary {
  border: 1px solid rgba(14, 165, 233, 0.55);
  background: rgba(14, 165, 233, 0.1);
  color: var(--kb-ice-deep);
}
.rct-btn--primary::before {
  content: "";
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;
  background: var(--kb-ice-bright);
  box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.18);
}
.rct-btn--primary:hover {
  border-color: var(--kb-ice);
  background: rgba(14, 165, 233, 0.16);
}
.rct-btn:active { background: rgba(14, 165, 233, 0.16); }
.rct-btn:focus-visible {
  outline: 2px solid var(--kb-ice);
  outline-offset: 1px;
}
.rct-btn:disabled {
  opacity: 0.55;
  cursor: default;
  box-shadow: none;
}
.rct-btn:disabled::before {
  background: var(--kb-hair-strong);
  box-shadow: none;
}

/* ---------- 620px / 390px ---------- */

@media (max-width: 620px) {
  .modal-backdrop:has(.rct-sheet) { padding: 10px; }
  .kb-page .modal:has(.rct-sheet) {
    max-height: 92vh;
    border-radius: 10px;
  }
  .kb-page .modal:has(.rct-sheet) .modal-header { padding: 11px 14px; gap: 10px; }
  .kb-page .modal:has(.rct-sheet) .icon-btn { width: 40px; height: 40px; }

  .rct-title { font-size: 16px; }

  .rct-band { padding: 14px; gap: 11px; }
  .rct-band--readout { padding: 12px 14px 13px; }

  .rct-place,
  .rct-cadence { grid-template-columns: 1fr; gap: 11px; }
  .rct-place .rct-field--tags,
  .rct-field--full { grid-column: auto; }
  .rct-sheet .rct-field .ss-trigger { min-height: 44px; }

  .rct-sheet .rct-field input,
  .rct-sheet .rct-field textarea { min-height: 44px; font-size: 16px; }
  .rct-sheet .rct-field textarea { min-height: 88px; }

  .rct-rule { gap: 6px; }
  .rct-rule button {
    flex: 1 1 auto;
    min-height: 40px;
    padding: 0 8px;
  }

  .rct-readout { flex-direction: column; align-items: flex-start; gap: 3px; }
  .rct-readout-n { margin-left: 0; }

  .rct-err { padding: 9px 14px; }
  .rct-ft { padding: 10px 14px; }
  .rct-btn { min-height: 40px; }
}
`;

type Props = {
  boardId: string;
  lanes: BoardStatus[];
  entryLane: string;
  template?: RecurringTask | null;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
};

type InitialParts = {
  atMinutes: number;
  weekdayHkt: number;
  dayHkt: number;
  monthHkt: number;
};

/** HKT parts for a fresh template, or for an existing row's anchor. */
function initialParts(template: RecurringTask | null | undefined): InitialParts {
  const today = schedulePartsFromInstant(new Date()) ?? {
    atMinutes: 540,
    weekdayHkt: 0,
    dayHkt: 1,
    monthHkt: 1,
    yearHkt: 1970,
  };
  const anchor = schedulePartsFromInstant(template?.startsAt ?? null);
  return {
    // A new template always opens at 09:00 HKT; an existing one at its own clock.
    atMinutes:
      typeof template?.atMinutes === "number"
        ? template.atMinutes
        : anchor?.atMinutes ?? 540,
    weekdayHkt:
      typeof template?.weekday === "number"
        ? template.weekday
        : anchor?.weekdayHkt ?? today.weekdayHkt,
    dayHkt:
      typeof template?.dayOfMonth === "number"
        ? template.dayOfMonth
        : anchor?.dayHkt ?? today.dayHkt,
    monthHkt:
      typeof template?.monthOfYear === "number"
        ? template.monthOfYear
        : anchor?.monthHkt ?? today.monthHkt,
  };
}

/**
 * Case-insensitive merge (first spelling wins), so the vocabulary the picker
 * offers cannot contain "Urgent" and "urgent" as two options: the create path
 * and the server's normalizeTags both treat those as one tag, and a chip that
 * collapses on save is worse than no chip.
 */
function mergeTags(base: string[], extra: string[]): string[] {
  const seen = new Map<string, string>();
  for (const value of [...base, ...extra]) {
    const tag = String(value ?? "").trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (!seen.has(key)) seen.set(key, tag);
  }
  return Array.from(seen.values());
}

/**
 * `prefs.tagColors` is written by two surfaces: CardPeek's palette stores a
 * TONE NAME ("ice", "teal", "amber", "rose") and the vault stores a raw CSS
 * colour. A tone name is not a colour, so painting it straight onto a dot
 * yields an invisible marker; it resolves to its frost token here, a colour
 * passes through, and anything unreadable returns undefined so the shared
 * option tone paints the dot instead. Never writes a colour of its own.
 */
const TAG_TONE_TOKENS: Record<string, string> = {
  ice: "--frost-ice",
  teal: "--frost-teal",
  amber: "--frost-amber",
  rose: "--frost-rose",
};

function tagDotColour(tagColors: Record<string, string>, tag: string): string | undefined {
  const raw = tagColors[tag];
  if (!raw) return undefined;
  const token = TAG_TONE_TOKENS[raw];
  if (token) return `var(${token})`;
  if (typeof CSS !== "undefined" && typeof CSS.supports === "function") {
    return CSS.supports("color", raw) ? raw : undefined;
  }
  return /^#[0-9a-f]{3,8}$/i.test(raw) ? raw : undefined;
}

export function RecurringTaskPopup({
  boardId,
  lanes,
  entryLane,
  template,
  onClose,
  onSaved,
}: Props) {
  const fallbackLane = lanes.some((lane) => lane.key === entryLane)
    ? entryLane
    : lanes[0]?.key ?? "inbox";

  const initial = initialParts(template);

  const [title, setTitle] = useState(template?.title ?? "");
  const [description, setDescription] = useState(template?.description ?? "");
  const [column, setColumn] = useState(template?.column ?? fallbackLane);
  const [priority, setPriority] = useState(template?.priority ?? 0);
  const [tagList, setTagList] = useState<string[]>(template?.tags ?? []);
  const [rule, setRule] = useState<RecurringRule>((template?.rule as RecurringRule) ?? "weekly");
  const [interval, setInterval] = useState(template?.interval ?? 1);
  const [weekdayHkt, setWeekdayHkt] = useState<number | null>(initial.weekdayHkt);
  const [occurrence, setOccurrence] = useState<number>(template?.occurrence ?? 1);
  const [dayHkt, setDayHkt] = useState<number | null>(initial.dayHkt);
  const [monthHkt, setMonthHkt] = useState<number | null>(initial.monthHkt);
  const [timeHkt, setTimeHkt] = useState<string>(formatScheduleTime(initial.atMinutes));
  const [endsMode, setEndsMode] = useState<"never" | "on">(template?.until ? "on" : "never");
  const [untilDay, setUntilDay] = useState(scheduleDateInputValue(template?.until));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * The readout is computed from the REAL clock, so it is re-evaluated while
   * the sheet sits open: a template left open across its own scheduled minute
   * must not keep previewing yesterday's start. The server recomputes at save
   * with its own clock; this keeps the two within half a minute, which is the
   * closest a preview can get without a round trip.
   */
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  /* Both reads fail soft: no board tags still lets a new tag be created, no
     prefs still gives the shipped four priority levels and default dot tones. */
  const [tagOptions, setTagOptions] = useState<string[]>(template?.tags ?? []);
  const [tagColors, setTagColors] = useState<Record<string, string>>({});
  const [priorityLevels, setPriorityLevels] = useState<PriorityLevel[]>(DEFAULT_PRIORITY_LEVELS);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api<{ tags?: string[] }>(`/api/user/boards/${boardId}/tags`);
        if (!cancelled && Array.isArray(res?.tags)) {
          setTagOptions((prev) => mergeTags(prev, res.tags ?? []));
        }
      } catch {
        /* no tag vocabulary: the picker still creates new tags */
      }
      try {
        const res = await api<{ prefs?: Record<string, unknown> }>("/api/user/prefs");
        if (cancelled) return;
        const colors = res?.prefs?.tagColors;
        if (colors && typeof colors === "object" && !Array.isArray(colors)) {
          const cleaned: Record<string, string> = {};
          for (const [key, value] of Object.entries(colors as Record<string, unknown>)) {
            if (typeof value === "string") cleaned[key] = value;
          }
          setTagColors(cleaned);
        }
        setPriorityLevels(resolvePriorityLevels(res?.prefs?.priorities));
      } catch {
        /* no prefs: default tones and the shipped four levels */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [boardId]);

  const tagChoices = useMemo(() => {
    const merged = mergeTags(tagOptions, [
      ...(template?.tags ?? []),
      ...tagList,
      ...Object.keys(tagColors),
    ]);
    return merged
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
      .map((tag) => ({ id: tag, label: tag }));
  }, [tagOptions, template, tagList, tagColors]);

  const priorityChoices = useMemo(() => {
    const list = priorityLevels.map((level, index) => ({
      id: String(index),
      label: level.label,
    }));
    if (!list.some((option) => option.id === String(priority))) {
      list.push({ id: String(priority), label: `Priority ${priority + 1}` });
    }
    return list;
  }, [priorityLevels, priority]);

  const needsWeekday = rule === "weekly" || rule === "monthly-weekday";
  const needsDay = rule === "monthly" || rule === "yearly";
  const unit =
    rule === "daily" ? "days" : rule === "weekly" ? "weeks" : rule === "yearly" ? "years" : "months";

  const atMinutes = timeHkt.trim() ? timeToMinutes(timeHkt) : 540;
  const scheduleWeekday = needsWeekday ? weekdayHkt : null;
  const scheduleOccurrence = rule === "monthly-weekday" ? occurrence : null;
  const scheduleDay = needsDay ? dayHkt : null;
  const scheduleMonth = rule === "yearly" ? monthHkt : null;

  const startsAt = useMemo(
    () =>
      firstOccurrence(
        clock,
        rule,
        interval,
        scheduleWeekday,
        scheduleOccurrence,
        scheduleDay,
        scheduleMonth,
        atMinutes
      ),
    [clock, rule, interval, scheduleWeekday, scheduleOccurrence, scheduleDay, scheduleMonth, atMinutes]
  );

  const untilInstant =
    endsMode === "on" && untilDay ? new Date(`${untilDay}T23:59:59.999+08:00`) : null;

  const sentence = scheduleSentence(
    rule,
    interval,
    scheduleWeekday,
    scheduleOccurrence,
    scheduleDay,
    scheduleMonth,
    atMinutes,
    startsAt,
    untilInstant
  );

  async function submit() {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError("Give the recurring task a title.");
      return;
    }
    if (!column) {
      setError("Choose the state its occurrences land in.");
      return;
    }
    if (!timeHkt.trim()) {
      setError("Choose the time of day.");
      return;
    }
    if (needsWeekday && weekdayHkt === null) {
      setError("Choose a weekday.");
      return;
    }
    if (needsDay && dayHkt === null) {
      setError("Choose the day of the month.");
      return;
    }
    if (rule === "yearly" && monthHkt === null) {
      setError("Choose a month.");
      return;
    }
    if (endsMode === "on" && !untilDay) {
      setError("Choose the end date.");
      return;
    }

    setBusy(true);
    setError(null);
    const body = {
      boardId,
      title: cleanTitle,
      description: description.trim() ? description.trim() : null,
      column,
      priority,
      tags: tagList,
      rule,
      interval,
      weekday: needsWeekday ? weekdayHkt : null,
      occurrence: rule === "monthly-weekday" ? occurrence : null,
      dayOfMonth: needsDay ? dayHkt : null,
      monthOfYear: rule === "yearly" ? monthHkt : null,
      atMinutes,
      until: endsMode === "on" && untilDay ? `${untilDay}T23:59:59.999+08:00` : null,
    };
    try {
      if (template) {
        await api(`/api/user/recurring-tasks/${template.id}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
      } else {
        await api("/api/user/recurring-tasks", {
          method: "POST",
          body: JSON.stringify(body),
        });
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={template ? "Edit recurring task" : "New recurring task"}
      onClose={onClose}
      wide
      titleSlot={
        <div className="rct-hd">
          <span className="rct-eb">Template</span>
          <h2 className="rct-title">{template ? "Edit recurring task" : "New recurring task"}</h2>
        </div>
      }
    >
      <style>{POPUP_CSS}</style>

      <div className="rct-sheet">
        <div className="rct-body">

          <section className="rct-band">
            <p className="rct-band-hd">Task</p>

            <label className="field rct-field">
              <span>Title</span>
              <input
                autoFocus
                value={title}
                maxLength={300}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="What happens on a schedule?"
              />
            </label>

            <label className="field rct-field">
              <span>Description</span>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional context copied onto every occurrence"
              />
            </label>
          </section>

          <section className="rct-band">
            <p className="rct-band-hd">Placement</p>

            <div className="rct-place">
              <div className="rct-field">
                <span>Lands in</span>
                <SelectSheet
                  mode="single"
                  value={column}
                  onChange={setColumn}
                  options={lanes.map((lane) => ({ id: lane.key, label: lane.label }))}
                  dotColour={(key) => lanes.find((lane) => lane.key === key)?.color}
                  placeholder="Select a state"
                  aria-label="Lands in"
                />
              </div>

              <div className="rct-field">
                <span>Priority</span>
                <SelectSheet
                  mode="single"
                  value={String(priority)}
                  onChange={(value) => setPriority(Number(value))}
                  options={priorityChoices}
                  dotColour={(id) => priorityLevels[Number(id)]?.color}
                  placeholder="Select a priority"
                  aria-label="Priority"
                />
              </div>

              <div className="rct-field rct-field--tags">
                <span>Tags</span>
                <SelectSheet
                  mode="multi"
                  creatable
                  chipWrap
                  value={tagList}
                  onChange={setTagList}
                  onRemoveChip={(tag) => setTagList((current) => current.filter((x) => x !== tag))}
                  options={tagChoices}
                  dotColour={(tag) => tagDotColour(tagColors, tag)}
                  limit={{
                    max: 30,
                    maxLength: 40,
                    maxMessage: "30 tags is the limit for one item.",
                    maxLengthMessage: "Tags are limited to 40 characters.",
                  }}
                  placeholder="Add tags"
                  aria-label="Tags"
                />
              </div>
            </div>
          </section>

          <section className="rct-band">
            <p className="rct-band-hd">Cadence</p>

            <div className="field rct-field">
              <span>Repeats</span>
              <div className="rct-rule" role="group" aria-label="Repeat rule">
                {RULES.map((entry) => (
                  <button
                    key={entry.value}
                    type="button"
                    className={rule === entry.value ? "on" : ""}
                    aria-pressed={rule === entry.value}
                    onClick={() => setRule(entry.value)}
                  >
                    {entry.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="rct-cadence">
              <label className="field rct-field">
                <span>Every ({unit})</span>
                <input
                  type="number"
                  min={1}
                  max={365}
                  inputMode="numeric"
                  value={interval}
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    setInterval(Number.isFinite(parsed) ? Math.min(365, Math.max(1, parsed)) : 1);
                  }}
                />
              </label>

              {rule === "weekly" && (
                <div className="rct-field">
                  <span>Weekday</span>
                  <SelectSheet
                    mode="single"
                    value={weekdayHkt === null ? "" : String(weekdayHkt)}
                    onChange={(value) => setWeekdayHkt(Number(value))}
                    options={WEEKDAYS.map((label, index) => ({ id: String(index), label }))}
                    placeholder="Choose a weekday"
                    aria-label="Weekday"
                  />
                </div>
              )}

              {rule === "monthly" && (
                <div className="rct-field">
                  <span>On day</span>
                  <SelectSheet
                    mode="single"
                    value={dayHkt === null ? "" : String(dayHkt)}
                    onChange={(value) => setDayHkt(Number(value))}
                    options={Array.from({ length: 31 }, (_, index) => ({
                      id: String(index + 1),
                      label: ordinalWords(index + 1),
                    }))}
                    placeholder="Choose the day of the month"
                    aria-label="On day"
                  />
                </div>
              )}

              {rule === "monthly-weekday" && (
                <>
                  <div className="rct-field">
                    <span>Which</span>
                    <SelectSheet
                      mode="single"
                      value={String(occurrence)}
                      onChange={(value) => setOccurrence(Number(value))}
                      options={ORDINALS}
                      placeholder="1st"
                      aria-label="Which"
                    />
                  </div>
                  <div className="rct-field">
                    <span>Weekday</span>
                    <SelectSheet
                      mode="single"
                      value={weekdayHkt === null ? "" : String(weekdayHkt)}
                      onChange={(value) => setWeekdayHkt(Number(value))}
                      options={WEEKDAYS.map((label, index) => ({ id: String(index), label }))}
                      placeholder="Choose a weekday"
                      aria-label="Weekday"
                    />
                  </div>
                </>
              )}

              {rule === "yearly" && (
                <>
                  <div className="rct-field">
                    <span>Month</span>
                    <SelectSheet
                      mode="single"
                      value={monthHkt === null ? "" : String(monthHkt)}
                      onChange={(value) => setMonthHkt(Number(value))}
                      options={SCHEDULE_MONTH_NAMES.map((label, index) => ({
                        id: String(index + 1),
                        label,
                      }))}
                      placeholder="Choose a month"
                      aria-label="Month"
                    />
                  </div>
                  <div className="rct-field">
                    <span>Day</span>
                    <SelectSheet
                      mode="single"
                      value={dayHkt === null ? "" : String(dayHkt)}
                      onChange={(value) => setDayHkt(Number(value))}
                      options={Array.from({ length: 31 }, (_, index) => ({
                        id: String(index + 1),
                        label: ordinalWords(index + 1),
                      }))}
                      placeholder="Choose the day of the month"
                      aria-label="Day"
                    />
                  </div>
                </>
              )}

              <label className="field rct-field">
                <span>At (HKT)</span>
                <input
                  type="time"
                  step={300}
                  value={timeHkt}
                  onChange={(e) => setTimeHkt(e.target.value)}
                />
              </label>
            </div>

            <div className="rct-cadence rct-cadence--ends">
              <div className="rct-field">
                <span>Ends</span>
                <SelectSheet
                  mode="single"
                  value={endsMode}
                  onChange={(value) => setEndsMode(value === "on" ? "on" : "never")}
                  options={ENDS_OPTIONS}
                  placeholder="Never"
                  aria-label="Ends"
                />
              </div>
              {endsMode === "on" && (
                <label className="field rct-field">
                  <span>End date</span>
                  <input
                    type="date"
                    value={untilDay}
                    onChange={(e) => setUntilDay(e.target.value)}
                  />
                </label>
              )}
            </div>

            <p className="rct-note">Times are Hong Kong time.</p>
            {needsDay && (dayHkt ?? 0) >= 29 && (
              <p className="rct-note">Months with fewer days use their last day.</p>
            )}
            {rule === "monthly-weekday" && occurrence === 5 && (
              <p className="rct-note">
                Months without a fifth {WEEKDAYS[weekdayHkt ?? 0]} are skipped.
              </p>
            )}
          </section>

          <section className="rct-band rct-band--readout">
            <div className="rct-readout" role="status" aria-live="polite">
              <span className="rct-readout-k">Starts on</span>
              <span className="rct-readout-v">{sentence}</span>
              <span className="rct-readout-n">Computed from the rule · not editable</span>
            </div>
            <p className="rct-readout-sum">
              No card is created now; each occurrence appears at its scheduled time.
            </p>
          </section>

          {error && (
            <p className="rct-err" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="rct-ft">
          <button type="button" className="rct-btn rct-btn--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="rct-btn rct-btn--primary"
            onClick={() => void submit()}
            disabled={busy}
          >
            {busy ? "Saving…" : template ? "Save template" : "Create template"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
