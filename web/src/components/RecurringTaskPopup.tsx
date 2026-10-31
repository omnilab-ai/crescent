import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import { OCCURRENCE_ORDINALS, OCCURRENCE_WEEKDAYS } from "../pages/calendar/views";
import type { CardColumn } from "../types";
import { PEEK_CSS } from "./CardPeek";

type Rule = "daily" | "weekly" | "monthly" | "monthly-weekday" | "yearly";
type MonthlyMode = "date" | "weekday";
type Remind = "never" | "at" | "1d-before" | "1w-before";
type Deadline = "none" | "1d" | "3d" | "1w";
type Ends = "never" | "date";

type FormState = {
  title: string;
  rule: Rule;
  monthlyMode: MonthlyMode;
  interval: number;
  weekday: number;
  occurrence: number;
  remind: Remind;
  deadline: Deadline;
  ends: Ends;
  untilDay: string;
};

type RecurringTaskPopupProps = {
  boardId: string;
  column: CardColumn;
  columnLabel: string;
  onClose: () => void;
  onCreated: () => void | Promise<void>;
};

const DEADLINE_MIN: Record<Exclude<Deadline, "none">, number> = {
  "1d": 1440,
  "3d": 4320,
  "1w": 10080,
};

const REMIND_BEFORE_MIN: Record<"1d-before" | "1w-before", number> = {
  "1d-before": 1440,
  "1w-before": 10080,
};

const WEEKDAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"] as const;

function initialForm(): FormState {
  return {
    title: "",
    rule: "weekly",
    monthlyMode: "date",
    interval: 1,
    weekday: new Date().getDay(),
    occurrence: 1,
    remind: "never",
    deadline: "none",
    ends: "never",
    untilDay: "",
  };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseDay(value: string): Date {
  return new Date(`${value}T00:00:00`);
}

export function RecurringTaskPopup({
  boardId,
  column,
  columnLabel,
  onClose,
  onCreated,
}: RecurringTaskPopupProps) {
  const { locale, t } = useI18n();
  const [form, setForm] = useState<FormState>(initialForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);

  const dueOffset = form.deadline === "none" ? null : DEADLINE_MIN[form.deadline];
  const remindOffset =
    form.remind === "never"
      ? null
      : form.remind === "at"
        ? 0
        : dueOffset !== null && dueOffset >= REMIND_BEFORE_MIN[form.remind]
          ? dueOffset - REMIND_BEFORE_MIN[form.remind]
          : null;

  const todayISO = new Date().toISOString().slice(0, 10);
  const isMonthly = form.rule === "monthly" || form.rule === "monthly-weekday";

  const weekdayName = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2026, 0, 4 + form.weekday)));

  const formatDay = (day: Date) =>
    new Intl.DateTimeFormat(locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(day);

  const ordinal = OCCURRENCE_ORDINALS[form.occurrence === -1 ? 4 : form.occurrence - 1].label;

  const unitWord = (() => {
    const plural = form.interval !== 1;
    if (form.rule === "daily") return plural ? t("recur.unitDays") : t("recur.unitDay");
    if (form.rule === "weekly") return plural ? t("recur.unitWeeks") : t("recur.unitWeek");
    if (form.rule === "yearly") return plural ? t("recur.unitYears") : t("recur.unitYear");
    return plural ? t("recur.unitMonths") : t("recur.unitMonth");
  })();

  const everyPhrase =
    form.rule === "daily"
      ? form.interval === 1
        ? t("recur.everyDay")
        : t("recur.everyDays", { count: form.interval })
      : form.rule === "weekly"
        ? form.interval === 1
          ? t("recur.everyWeekday", { weekday: weekdayName })
          : t("recur.everyWeeksOn", { count: form.interval, weekday: weekdayName })
        : form.rule === "monthly"
          ? form.interval === 1
            ? t("recur.everyMonth")
            : t("recur.everyMonths", { count: form.interval })
          : form.rule === "monthly-weekday"
            ? t("recur.everyMonthWeekday", { ordinal, weekday: weekdayName })
            : form.interval === 1
              ? t("recur.everyYear")
              : t("recur.everyYears", { count: form.interval });

  const previewSegments: string[] = [
    `${t("recur.previewCreates")} ${everyPhrase}`,
    t("recur.previewFirst", { date: formatDay(new Date()) }),
  ];
  if (remindOffset !== null) {
    previewSegments.push(
      form.remind === "at"
        ? t("recur.previewRemindAt")
        : form.remind === "1d-before"
          ? t("recur.previewRemind1d")
          : t("recur.previewRemind1w")
    );
  }
  if (dueOffset !== null) {
    previewSegments.push(
      t("recur.previewDue", { date: formatDay(new Date(Date.now() + dueOffset * 60_000)) })
    );
  }
  previewSegments.push(
    form.ends === "date" && form.untilDay
      ? t("recur.previewEndsUntil", { date: formatDay(parseDay(form.untilDay)) })
      : t("recur.previewEndsNever")
  );

  useEffect(() => {
    paneRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  function patch(next: Partial<FormState>) {
    setForm((current) => ({ ...current, ...next }));
  }

  function chooseRule(rule: Rule) {
    setForm((current) => ({
      ...current,
      rule:
        rule === "monthly"
          ? current.monthlyMode === "weekday"
            ? "monthly-weekday"
            : "monthly"
          : rule,
    }));
  }

  function chooseMonthlyMode(monthlyMode: MonthlyMode) {
    setForm((current) => ({
      ...current,
      monthlyMode,
      rule: monthlyMode === "weekday" ? "monthly-weekday" : "monthly",
    }));
  }

  function chooseDeadline(deadline: Deadline) {
    setForm((current) => {
      const nextDue = deadline === "none" ? null : DEADLINE_MIN[deadline];
      const remind =
        current.remind === "1d-before" || current.remind === "1w-before"
          ? nextDue !== null && nextDue >= REMIND_BEFORE_MIN[current.remind]
            ? current.remind
            : "never"
          : current.remind;
      return { ...current, deadline, remind };
    });
  }

  function remindFits(remind: "1d-before" | "1w-before"): boolean {
    return dueOffset !== null && dueOffset >= REMIND_BEFORE_MIN[remind];
  }

  async function submit() {
    const title = form.title.trim();
    if (!title || title.length > 300) {
      setError(t("recur.taskRequired"));
      return;
    }
    if (
      form.ends === "date" &&
      (!form.untilDay ||
        !/^\d{4}-\d{2}-\d{2}$/.test(form.untilDay) ||
        form.untilDay < todayISO)
    ) {
      setError(t("recur.untilInvalid"));
      return;
    }

    setBusy(true);
    setError(null);

    let created: { card: { id: string } };
    try {
      created = await api<{ card: { id: string } }>(
        `/api/user/boards/${boardId}/cards`,
        {
          method: "POST",
          body: JSON.stringify({ title, column }),
        }
      );
    } catch (err) {
      setError(`${t("recur.createFailed")} ${messageOf(err)}`);
      setBusy(false);
      return;
    }

    const now = Date.now();
    try {
      await api(`/api/user/cards/${created.card.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          repeat: form.rule,
          repeatInterval: form.interval,
          repeatWeekday:
            form.rule === "weekly" || form.rule === "monthly-weekday" ? form.weekday : null,
          repeatOccurrence: form.rule === "monthly-weekday" ? form.occurrence : null,
          repeatUntil:
            form.ends === "date" && form.untilDay
              ? `${form.untilDay}T00:00:00.000Z`
              : null,
          dueOffsetMinutes: dueOffset,
          remindOffsetMinutes: remindOffset,
          dueDate:
            dueOffset === null ? null : new Date(now + dueOffset * 60_000).toISOString(),
          remindAt:
            remindOffset === null
              ? null
              : new Date(now + remindOffset * 60_000).toISOString(),
        }),
      });
    } catch (err) {
      const message = messageOf(err);
      try {
        await api(`/api/user/cards/${created.card.id}`, { method: "DELETE" });
        setError(`${message} ${t("recur.rolledBack")}`);
      } catch {
        setError(t("recur.createdButFailed", { message }));
      }
      setBusy(false);
      return;
    }

    try {
      await onCreated();
      onClose();
    } catch (err) {
      setError(`${t("recur.createFailed")} ${messageOf(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const ruleButtons: { value: Rule; label: string }[] = [
    { value: "daily", label: t("cal.editor.repeatDaily") },
    { value: "weekly", label: t("cal.editor.repeatWeekly") },
    { value: "monthly", label: t("cal.editor.repeatMonthly") },
    { value: "yearly", label: t("cal.editor.repeatYearly") },
  ];

  return createPortal(
    <div
      className="pk-overlay rc-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t("recur.title")}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <style>{PEEK_CSS}</style>
      <style>{RC_CSS}</style>
      <div className="pk-pane rc-pane" tabIndex={-1} ref={paneRef}>
        <div className="pk-head">
          <div className="pk-headmain">
            <div className="pk-eb">{t("nav.board")}</div>
            <div className="rc-title">
              <h1 className="pk-h1">{t("recur.title")}</h1>
              <span className="rc-badge">{t("recur.badge")}</span>
            </div>
          </div>
          <div className="pk-tools">
            <button
              type="button"
              className="pk-tool x"
              aria-label={t("common.close")}
              onClick={onClose}
              disabled={busy}
            >
              X
            </button>
          </div>
        </div>
        {error && (
          <p className="pk-err" role="alert">
            {error}
          </p>
        )}

        <div className="rc-body">
          <div className="pk-dial">
            <div className="pk-k">{t("recur.taskLabel")}</div>
            <input
              className="rc-task"
              maxLength={300}
              placeholder={t("recur.taskPlaceholder")}
              value={form.title}
              onChange={(event) => patch({ title: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !busy) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
          </div>

          <div className="pk-dial">
            <div className="pk-k">{t("recur.repeatsLabel")}</div>
            <div className="rc-seg">
              {ruleButtons.map((button) => {
                const active =
                  form.rule === button.value ||
                  (button.value === "monthly" && form.rule === "monthly-weekday");
                return (
                  <button
                    key={button.value}
                    type="button"
                    className={active ? "on" : ""}
                    aria-pressed={active}
                    onClick={() => chooseRule(button.value)}
                  >
                    {button.label}
                  </button>
                );
              })}
            </div>

            <div className="rc-row">
              <span className="rc-row-k">{t("recur.everyLabel")}</span>
              <div className="rc-stepper">
                <button
                  type="button"
                  aria-label={t("recur.stepDown")}
                  disabled={form.interval <= 1}
                  onClick={() =>
                    setForm((current) => ({
                      ...current,
                      interval: Math.max(1, current.interval - 1),
                    }))
                  }
                >
                  −
                </button>
                <b aria-live="polite">{form.interval}</b>
                <button
                  type="button"
                  aria-label={t("recur.stepUp")}
                  disabled={form.interval >= 365}
                  onClick={() =>
                    setForm((current) => ({
                      ...current,
                      interval: Math.min(365, current.interval + 1),
                    }))
                  }
                >
                  +
                </button>
              </div>
              <span className="rc-unit">{unitWord}</span>
            </div>

            {(form.rule === "weekly" || form.rule === "monthly-weekday") && (
              <div className="rc-row">
                <span className="rc-row-k">{t("recur.weekdayGroup")}</span>
                <div className="pk-wds" role="group" aria-label={t("recur.weekdayGroup")}>
                  {WEEKDAY_LETTERS.map((letter, index) => (
                    <button
                      key={index}
                      type="button"
                      className={`pk-wd${form.weekday === index ? " on" : ""}`}
                      aria-pressed={form.weekday === index}
                      aria-label={OCCURRENCE_WEEKDAYS[index]}
                      onClick={() => patch({ weekday: index })}
                    >
                      {letter}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isMonthly && (
              <div className="rc-row">
                <span className="rc-row-k">{t("recur.monthlyLabel")}</span>
                <div className="rc-seg">
                  <button
                    type="button"
                    className={form.monthlyMode === "date" ? "on" : ""}
                    aria-pressed={form.monthlyMode === "date"}
                    onClick={() => chooseMonthlyMode("date")}
                  >
                    {t("recur.monthlyOnDate")}
                  </button>
                  <button
                    type="button"
                    className={form.monthlyMode === "weekday" ? "on" : ""}
                    aria-pressed={form.monthlyMode === "weekday"}
                    onClick={() => chooseMonthlyMode("weekday")}
                  >
                    {t("recur.monthlyOnWeekday")}
                  </button>
                </div>
              </div>
            )}

            {form.rule === "monthly-weekday" ? (
              <div className="rc-row">
                <div className="rc-mwd">
                  <select
                    aria-label="Which weekday of the month"
                    value={String(form.occurrence)}
                    onChange={(event) => patch({ occurrence: Number(event.target.value) })}
                  >
                    {OCCURRENCE_ORDINALS.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Weekday"
                    value={String(form.weekday)}
                    onChange={(event) => patch({ weekday: Number(event.target.value) })}
                  >
                    {OCCURRENCE_WEEKDAYS.map((name, index) => (
                      <option key={name} value={index}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : form.rule === "monthly" ? (
              <p className="rc-mwd-note">{t("recur.monthlyDateHint")}</p>
            ) : null}
          </div>

          <div className="pk-dial">
            <div className="pk-k">{t("recur.remindLabel")}</div>
            <div className="rc-seg">
              <button
                type="button"
                className={form.remind === "never" ? "on" : ""}
                aria-pressed={form.remind === "never"}
                onClick={() => patch({ remind: "never" })}
              >
                {t("recur.remindNever")}
              </button>
              <button
                type="button"
                className={form.remind === "at" ? "on" : ""}
                aria-pressed={form.remind === "at"}
                onClick={() => patch({ remind: "at" })}
              >
                {t("recur.remindAtCreation")}
              </button>
              <button
                type="button"
                className={form.remind === "1d-before" ? "on" : ""}
                aria-pressed={form.remind === "1d-before"}
                disabled={!remindFits("1d-before")}
                onClick={() => patch({ remind: "1d-before" })}
              >
                {t("recur.remind1dBefore")}
              </button>
              <button
                type="button"
                className={form.remind === "1w-before" ? "on" : ""}
                aria-pressed={form.remind === "1w-before"}
                disabled={!remindFits("1w-before")}
                onClick={() => patch({ remind: "1w-before" })}
              >
                {t("recur.remind1wBefore")}
              </button>
            </div>
            <p className="rc-hint">{t("recur.remindHint")}</p>
          </div>

          <div className="pk-dial">
            <div className="pk-k">{t("recur.deadlineLabel")}</div>
            <div className="rc-seg">
              <button
                type="button"
                className={form.deadline === "none" ? "on" : ""}
                aria-pressed={form.deadline === "none"}
                onClick={() => chooseDeadline("none")}
              >
                {t("recur.deadlineNone")}
              </button>
              <button
                type="button"
                className={form.deadline === "1d" ? "on" : ""}
                aria-pressed={form.deadline === "1d"}
                onClick={() => chooseDeadline("1d")}
              >
                {t("recur.deadline1d")}
              </button>
              <button
                type="button"
                className={form.deadline === "3d" ? "on" : ""}
                aria-pressed={form.deadline === "3d"}
                onClick={() => chooseDeadline("3d")}
              >
                {t("recur.deadline3d")}
              </button>
              <button
                type="button"
                className={form.deadline === "1w" ? "on" : ""}
                aria-pressed={form.deadline === "1w"}
                onClick={() => chooseDeadline("1w")}
              >
                {t("recur.deadline1w")}
              </button>
            </div>
            <p className="rc-hint">{t("recur.deadlineHint")}</p>
          </div>

          <div className="pk-dial">
            <div className="pk-k">{t("recur.endsLabel")}</div>
            <div className="rc-seg">
              <button
                type="button"
                className={form.ends === "never" ? "on" : ""}
                aria-pressed={form.ends === "never"}
                onClick={() => patch({ ends: "never" })}
              >
                {t("recur.endsNever")}
              </button>
              <button
                type="button"
                className={form.ends === "date" ? "on" : ""}
                aria-pressed={form.ends === "date"}
                onClick={() => patch({ ends: "date" })}
              >
                {t("recur.endsOnDate")}
              </button>
            </div>
            {form.ends === "date" && (
              <div className="pk-num rc-until">
                <input
                  type="date"
                  aria-label={t("recur.untilPlaceholder")}
                  value={form.untilDay}
                  min={todayISO}
                  onChange={(event) => patch({ untilDay: event.target.value })}
                />
              </div>
            )}
          </div>

          <div className="pk-dial">
            <div className="pk-k">{t("recur.previewLabel")}</div>
            <div className="rc-preview">{previewSegments.join(" · ")}</div>
          </div>
        </div>

        {/* the render keeps this pinned between the scrolling body and the foot */}
        <div className="rc-pill">
          <span className="rc-where-k">{t("recur.whereLabel")}:</span>
          <b>{columnLabel}</b>
          <span>{t("recur.whereBody")}</span>
        </div>

        <div className="rc-foot">
          <span className="rc-foot-note">{t("recur.footNote")}</span>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void submit()}
            disabled={busy || !form.title.trim()}
          >
            {busy ? t("recur.creating") : t("recur.create")}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

const RC_CSS = `
.rc-pane {
  width: min(560px, 100%);
  max-height: min(86dvh, 760px);
}
.rc-title { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.rc-title .pk-h1 {
  margin: 0;
  min-width: 0;
  font-family: var(--pk-sans);
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.15;
  color: var(--pk-ink);
}
.rc-badge {
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(14, 165, 233, 0.45);
  background: rgba(14, 165, 233, 0.1);
  color: var(--pk-ice-deep);
  white-space: nowrap;
}
.rc-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.rc-task {
  width: 100%;
  height: 34px;
  border: 1px solid var(--pk-hair);
  border-radius: 8px;
  padding: 0 10px;
  background: #fff;
  font-size: 13px;
  font-weight: 600;
  color: var(--pk-ink);
  outline: none;
  font-family: inherit;
}
.rc-task:focus {
  border-color: rgba(14, 165, 233, 0.55);
  box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.16);
}
.rc-seg { display: flex; flex-wrap: wrap; gap: 6px; }
.rc-seg button {
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--pk-hair-3);
  border-radius: 8px;
  background: var(--pk-panel);
  color: var(--pk-ink-2);
  font-family: var(--pk-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
}
.rc-seg button.on {
  background: var(--frost-ice-wash);
  border-color: rgba(14, 165, 233, 0.55);
  color: var(--pk-ice-deep);
  box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.12);
}
.rc-seg button:disabled { opacity: 0.45; cursor: not-allowed; }
.rc-row {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 10px;
  flex-wrap: wrap;
}
.rc-row-k {
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.rc-stepper {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--pk-hair-3);
  border-radius: 8px;
  background: var(--pk-panel);
  overflow: hidden;
}
.rc-stepper button {
  width: 30px;
  height: 30px;
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  color: var(--pk-ink-2);
}
.rc-stepper button:hover { background: rgba(14, 165, 233, 0.1); }
.rc-stepper button:disabled { opacity: 0.4; cursor: not-allowed; }
.rc-stepper b {
  min-width: 34px;
  text-align: center;
  font-family: var(--pk-mono);
  font-size: 12px;
  font-weight: 600;
}
.rc-unit {
  font-family: var(--pk-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
/* the calendar's ce-mwd control, mirrored: same ordinals, same two-select
   layout, same metrics — only the --cv-* tokens become their --pk-* twins,
   because the calendar's stylesheet only exists while CalendarPage is open. */
.rc-mwd {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-family: var(--pk-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--pk-ink-3);
}
.rc-mwd select {
  height: 28px;
  padding: 0 22px 0 8px;
  border: 1px solid var(--pk-hair);
  border-radius: 8px;
  background: #fff;
  color: var(--pk-ink);
  font-family: inherit;
  font-size: 11px;
  letter-spacing: 0.02em;
  text-transform: none;
  cursor: pointer;
  appearance: none;
  background-image: linear-gradient(45deg, transparent 50%, var(--pk-ink-3) 50%),
    linear-gradient(135deg, var(--pk-ink-3) 50%, transparent 50%);
  background-position: calc(100% - 12px) 12px, calc(100% - 8px) 12px;
  background-size: 4px 4px;
  background-repeat: no-repeat;
}
.rc-mwd select:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.55);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.1);
}
/* the render's .hint: sentences, not stamp text — 10.5px sans, muted */
.rc-hint,
.rc-mwd-note {
  margin: 5px 0 0;
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--pk-ink-3);
}
.rc-preview {
  font-family: var(--pk-mono);
  font-size: 11px;
  line-height: 1.7;
  color: var(--pk-ice-deep);
  padding: 9px 11px;
  border: 1px dashed rgba(14, 165, 233, 0.35);
  border-radius: 10px;
  background: rgba(230, 245, 255, 0.6);
}
.rc-pill {
  flex: none;
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  padding: 10px 16px;
  background: rgba(238, 243, 249, 0.7);
  border-top: 1px solid var(--pk-hair-2);
  font-size: 11.5px;
  color: var(--pk-ink-2);
}
.rc-where-k {
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--pk-ink-3);
}
.rc-pill b { font-weight: 600; }
.rc-foot {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
  align-items: center;
  padding: 11px 15px;
  border-top: 1px solid var(--pk-hair-2);
}
.rc-foot-note {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--pk-ink-3);
}
.rc-foot .btn { width: auto; min-height: 36px; padding: 0 16px; }
@media (max-width: 760px) {
  .rc-overlay { align-items: flex-end; padding: 0; }
  .rc-overlay .rc-pane {
    width: 100%;
    max-height: 92dvh;
    height: auto;
    border-radius: 16px 16px 0 0;
    border-left: none;
    border-right: none;
    border-bottom: none;
  }
  .rc-foot .btn { flex: 1; min-height: 44px; }
  .rc-foot-note { flex: 1 1 100%; }
  .rc-seg button { height: 44px; }
  .rc-stepper button { width: 44px; height: 44px; }
  .rc-task { height: 44px; }
  /* every tappable control reaches the 44px touch target, not just the footer */
  .rc-overlay .pk-tool { width: 44px; height: 44px; }
  .rc-overlay .pk-wd { width: 44px; height: 44px; }
  .rc-mwd select { height: 44px; }
  .rc-until .pk-num { min-height: 44px; }
}
`;
