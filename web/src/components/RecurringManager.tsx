import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { formatOccurrence, ruleWords } from "../lib/recurringTasks";
import type { BoardStatus, RecurringTask } from "../types";
import { Modal } from "./Modal";
import { RecurringTaskPopup } from "./RecurringTaskPopup";

/**
 * The owner's recurring template manager.
 *
 * Every template is a first-class row here: its rule in words, the next
 * occurrence still owed, pause/resume, edit and delete. It is reachable from
 * the board toolbar without opening a card. Deleting asks what to do with
 * occurrences already materialised, and "keep" is the default.
 */

const MANAGER_CSS = `
.rgm-head { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
.rgm-count { font-size: 12.5px; color: #5b6b7d; }
.rgm-new { margin-left: auto; width: auto !important; min-width: 0 !important; }
.rgm-list { display: grid; gap: 10px; }
.rgm-row {
  display: grid; grid-template-columns: minmax(160px, 1.6fr) minmax(150px, 1.4fr) minmax(130px, 1fr) auto;
  gap: 14px; align-items: center; padding: 13px 15px;
  border: 1px solid rgba(150, 170, 192, 0.4); border-radius: 11px;
  background: rgba(255, 255, 255, 0.66);
}
.rgm-row.is-focus { border-color: #0e7490; box-shadow: 0 0 0 2px rgba(14, 116, 144, 0.16); }
.rgm-title { min-width: 0; }
.rgm-title b { display: block; font-size: 14px; color: #16273a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rgm-code { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 10.5px; letter-spacing: 0.1em; color: #6b7c8f; }
.rgm-rule { font-size: 12.5px; color: #33465b; text-transform: lowercase; }
.rgm-next { font-size: 12.5px; color: #33465b; }
.rgm-next small { display: block; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.1em; color: #6b7c8f; }
.rgm-paused { color: #a16207; font-weight: 600; }
.rgm-actions { display: flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }
.rgm-act {
  appearance: none; border: 1px solid rgba(150, 170, 192, 0.55); background: rgba(255, 255, 255, 0.7);
  color: #243447; border-radius: 7px; padding: 6px 10px; font-size: 11.5px; cursor: pointer;
}
.rgm-act:hover { border-color: #0e7490; color: #0e7490; }
.rgm-act.danger:hover { border-color: #b42318; color: #b42318; }
.rgm-act:disabled { opacity: 0.5; cursor: default; }
.rgm-empty { padding: 26px; text-align: center; color: #5b6b7d; border: 1px dashed rgba(150, 170, 192, 0.6); border-radius: 11px; }
.rgm-error { color: #b42318; font-size: 13px; margin: 0 0 12px; }
.rgm-confirm {
  margin-top: 12px; padding: 14px 16px; border-radius: 11px;
  border: 1px solid rgba(180, 35, 24, 0.35); background: rgba(254, 242, 242, 0.9);
}
.rgm-confirm p { margin: 0 0 10px; font-size: 13px; color: #3f1d1a; }
.rgm-confirm .rgm-actions { justify-content: flex-start; }
@media (max-width: 820px) {
  .rgm-row { grid-template-columns: 1fr; }
  .rgm-actions { justify-content: flex-start; }
}
`;

type Props = {
  boardId: string;
  lanes: BoardStatus[];
  entryLane: string;
  /** A template to highlight, e.g. when opened from an occurrence's chip. */
  focusId?: string | null;
  onClose: () => void;
  /** Told after any change that could affect the board payload. */
  onChanged: () => void | Promise<void>;
};

export function RecurringManager({ boardId, lanes, entryLane, focusId, onClose, onChanged }: Props) {
  const [tasks, setTasks] = useState<RecurringTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editor, setEditor] = useState<RecurringTask | "new" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<RecurringTask | null>(null);
  const focusRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api<{ tasks: RecurringTask[] }>(
        `/api/user/recurring-tasks?boardId=${encodeURIComponent(boardId)}`
      );
      setTasks(res.tasks ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!focusId || loading) return;
    focusRef.current?.scrollIntoView({ block: "nearest" });
  }, [focusId, loading]);

  async function togglePause(task: RecurringTask) {
    setBusyId(task.id);
    setError(null);
    try {
      await api(`/api/user/recurring-tasks/${task.id}`, {
        method: "PATCH",
        body: JSON.stringify({ paused: !task.paused }),
      });
      await load();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function remove(task: RecurringTask, mode: "keep" | "remove") {
    setBusyId(task.id);
    setError(null);
    try {
      await api(
        `/api/user/recurring-tasks/${task.id}?occurrences=${mode}`,
        { method: "DELETE" }
      );
      setConfirmDelete(null);
      await load();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <Modal title="Recurring tasks" onClose={onClose} wide>
        <style>{MANAGER_CSS}</style>
        <div className="rgm-head">
          <span className="rgm-count">
            {loading
              ? "Loading…"
              : `${tasks.length} template${tasks.length === 1 ? "" : "s"} on this board`}
          </span>
          <button
            type="button"
            className="btn btn-primary rgm-new"
            onClick={() => setEditor("new")}
          >
            New recurring task
          </button>
        </div>

        {error && (
          <p className="rgm-error" role="alert">
            {error}
          </p>
        )}

        {!loading && tasks.length === 0 && !error && (
          <div className="rgm-empty">
            No recurring tasks yet. Create one and its first card will appear at the
            scheduled time — not now.
          </div>
        )}

        <div className="rgm-list">
          {tasks.map((task) => {
            const isFocus = focusId === task.id;
            return (
              <div
                key={task.id}
                ref={isFocus ? focusRef : undefined}
                className={`rgm-row${isFocus ? " is-focus" : ""}`}
              >
                <div className="rgm-title">
                  <b title={task.title}>{task.title}</b>
                  <span className="rgm-code">RPT-{task.id.replace(/[^0-9a-f]/gi, "").slice(0, 4).toUpperCase()}</span>
                </div>
                <div className="rgm-rule">
                  {ruleWords(
                    task.rule,
                    task.interval,
                    task.weekday,
                    task.occurrence,
                    task.dayOfMonth,
                    task.monthOfYear,
                    task.atMinutes
                  )}
                </div>
                <div className={`rgm-next${task.paused ? " rgm-paused" : ""}`}>
                  <small>{task.paused ? "Paused" : "Next occurrence (HKT)"}</small>
                  {task.paused ? "Resume to schedule the next one" : formatOccurrence(task.nextAt)}
                </div>
                <div className="rgm-actions">
                  <button
                    type="button"
                    className="rgm-act"
                    disabled={busyId === task.id}
                    onClick={() => void togglePause(task)}
                  >
                    {task.paused ? "Resume" : "Pause"}
                  </button>
                  <button
                    type="button"
                    className="rgm-act"
                    disabled={busyId === task.id}
                    onClick={() => setEditor(task)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="rgm-act danger"
                    disabled={busyId === task.id}
                    onClick={() => setConfirmDelete(task)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {confirmDelete && (
          <div className="rgm-confirm" role="alertdialog" aria-label="Delete recurring task">
            <p>
              Delete “{confirmDelete.title}”? Choose what happens to occurrences already
              on the board. Keeping them is the default.
            </p>
            <div className="rgm-actions">
              <button
                type="button"
                className="rgm-act"
                autoFocus
                disabled={busyId === confirmDelete.id}
                onClick={() => void remove(confirmDelete, "keep")}
              >
                Delete template, keep occurrences
              </button>
              <button
                type="button"
                className="rgm-act danger"
                disabled={busyId === confirmDelete.id}
                onClick={() => void remove(confirmDelete, "remove")}
              >
                Delete template and occurrences
              </button>
              <button
                type="button"
                className="rgm-act"
                disabled={busyId === confirmDelete.id}
                onClick={() => setConfirmDelete(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </Modal>

      {editor && (
        <RecurringTaskPopup
          boardId={boardId}
          lanes={lanes}
          entryLane={entryLane}
          template={editor === "new" ? null : editor}
          onClose={() => setEditor(null)}
          onSaved={async () => {
            setEditor(null);
            await load();
            await onChanged();
          }}
        />
      )}
    </>
  );
}
