import { useMemo, useState } from "react";
import { api } from "../api/client";
import { firstOccurrence, ruleWords, type RecurringRule } from "../lib/recurringTasks";
import type { BoardStatus, RecurringTask } from "../types";
import { Modal } from "./Modal";

/**
 * The recurring task TEMPLATE editor.
 *
 * A template is a series, not a card: saving here creates/updates a
 * `recurring_tasks` row and nothing is placed on the board. The materialiser
 * creates occurrences at their scheduled instant.
 *
 * "Starts on" is deliberately read-only. It is computed from the rule and the
 * current time, never typed or picked, so there is no path by which the owner
 * can choose `starts_at`.
 */

const RULES: { value: RecurringRule; label: string }[] = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "monthly-weekday", label: "Monthly · weekday" },
  { value: "yearly", label: "Yearly" },
];

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const ORDINALS: { value: number; label: string }[] = [
  { value: 1, label: "1st" },
  { value: 2, label: "2nd" },
  { value: 3, label: "3rd" },
  { value: 4, label: "4th" },
  { value: -1, label: "Last" },
];

const PRIORITIES = ["None", "Low", "Medium", "High"];

const POPUP_CSS = `
.rct-grid { display: grid; gap: 18px; }
.rct-row { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.rct-row-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 14px; }
.rct-seg { display: flex; flex-wrap: wrap; gap: 6px; }
.rct-seg button {
  appearance: none; border: 1px solid rgba(150, 170, 192, 0.45);
  background: rgba(255, 255, 255, 0.6); color: #243447;
  border-radius: 999px; padding: 7px 12px; cursor: pointer;
  font-size: 12.5px; line-height: 1;
}
.rct-seg button.on { background: #0e7490; border-color: #0e7490; color: #fff; }
.rct-starts {
  display: flex; align-items: baseline; gap: 10px;
  padding: 12px 14px; border: 1px dashed rgba(150, 170, 192, 0.65);
  border-radius: 9px; background: rgba(240, 246, 250, 0.75);
}
.rct-starts-k {
  font-size: 10.5px; font-weight: 600; letter-spacing: 0.12em;
  text-transform: uppercase; color: #5b6b7d;
}
.rct-starts-v { font-size: 14px; color: #16273a; font-weight: 600; }
.rct-starts-note { margin-left: auto; font-size: 11.5px; color: #6b7c8f; }
.rct-actions { display: flex; justify-content: flex-end; gap: 10px; }
.rct-actions .btn { width: auto; min-width: 110px; }
.rct-err { color: #b42318; font-size: 13px; margin: 0; }
@media (max-width: 620px) {
  .rct-row, .rct-row-3 { grid-template-columns: 1fr; }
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

function isoDay(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : "";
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

  const [title, setTitle] = useState(template?.title ?? "");
  const [description, setDescription] = useState(template?.description ?? "");
  const [column, setColumn] = useState(template?.column ?? fallbackLane);
  const [priority, setPriority] = useState(template?.priority ?? 0);
  const [tags, setTags] = useState((template?.tags ?? []).join(", "));
  const [rule, setRule] = useState<RecurringRule>((template?.rule as RecurringRule) ?? "weekly");
  const [interval, setInterval] = useState(template?.interval ?? 1);
  const [weekday, setWeekday] = useState<number | null>(template?.weekday ?? null);
  const [occurrence, setOccurrence] = useState<number | null>(template?.occurrence ?? 1);
  const [untilDay, setUntilDay] = useState(isoDay(template?.until));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* The server normalises those values the same way; keeping the local copy in
     step means the preview never promises a different day than the row gets. */
  const scheduleWeekday =
    rule === "monthly-weekday"
      ? weekday ?? new Date().getDay()
      : rule === "weekly"
        ? weekday
        : null;
  const scheduleOccurrence = rule === "monthly-weekday" ? occurrence ?? 1 : null;

  const startsAt = useMemo(
    () => firstOccurrence(new Date(), rule, interval, scheduleWeekday, scheduleOccurrence),
    [rule, interval, scheduleWeekday, scheduleOccurrence]
  );

  const startsLabel = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(startsAt),
    [startsAt]
  );

  const summary = ruleWords(rule, interval, scheduleWeekday, scheduleOccurrence);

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
    setBusy(true);
    setError(null);
    const body = {
      boardId,
      title: cleanTitle,
      description: description.trim() ? description.trim() : null,
      column,
      priority,
      tags: tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
      rule,
      interval,
      weekday: scheduleWeekday,
      occurrence: scheduleOccurrence,
      until: untilDay ? `${untilDay}T00:00:00.000Z` : null,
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
    >
      <style>{POPUP_CSS}</style>
      <div className="rct-grid">
        <label className="field">
          <span>Title</span>
          <input
            autoFocus
            value={title}
            maxLength={300}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What happens on a schedule?"
          />
        </label>

        <label className="field">
          <span>Description</span>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional context copied onto every occurrence"
          />
        </label>

        <div className="rct-row-3">
          <label className="field">
            <span>Lands in</span>
            <select value={column} onChange={(e) => setColumn(e.target.value)}>
              {lanes.map((lane) => (
                <option key={lane.key} value={lane.key}>
                  {lane.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Priority</span>
            <select value={priority} onChange={(e) => setPriority(Number(e.target.value))}>
              {PRIORITIES.map((label, index) => (
                <option key={label} value={index}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Tags</span>
            <input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="comma, separated"
            />
          </label>
        </div>

        <div className="field">
          <span>Repeats</span>
          <div className="rct-seg" role="group" aria-label="Repeat rule">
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

        <div className="rct-row">
          <label className="field">
            <span>Every</span>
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
            <label className="field">
              <span>On</span>
              <select
                value={weekday ?? ""}
                onChange={(e) =>
                  setWeekday(e.target.value === "" ? null : Number(e.target.value))
                }
              >
                <option value="">Creation day</option>
                {WEEKDAYS.map((label, index) => (
                  <option key={label} value={index}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {rule === "monthly-weekday" && (
            <>
              <label className="field">
                <span>Which</span>
                <select
                  value={occurrence ?? 1}
                  onChange={(e) => setOccurrence(Number(e.target.value))}
                >
                  {ORDINALS.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Weekday</span>
                <select
                  value={weekday ?? new Date().getDay()}
                  onChange={(e) => setWeekday(Number(e.target.value))}
                >
                  {WEEKDAYS.map((label, index) => (
                    <option key={label} value={index}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label className="field">
            <span>Ends (optional)</span>
            <input
              type="date"
              value={untilDay}
              onChange={(e) => setUntilDay(e.target.value)}
            />
          </label>
        </div>

        <div className="rct-starts" role="status" aria-live="polite">
          <span className="rct-starts-k">Starts on</span>
          <span className="rct-starts-v">{startsLabel}</span>
          <span className="rct-starts-note">Computed from the rule · not editable</span>
        </div>

        <p className="rct-starts-note" style={{ margin: 0 }}>
          {summary.charAt(0).toUpperCase() + summary.slice(1)}. No card is created now;
          each occurrence appears at its scheduled time.
        </p>

        {error && (
          <p className="rct-err" role="alert">
            {error}
          </p>
        )}

        <div className="rct-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
            {busy ? "Saving…" : template ? "Save template" : "Create template"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
