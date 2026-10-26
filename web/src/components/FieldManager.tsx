import { useState } from "react";
import { api } from "../api/client";
import { optionTone, SelectSheet, type SelectSheetOption } from "./SelectSheet";

/** Mirrors the field shape returned by GET /api/user/boards/:boardId. */
export type CardField = {
  id: string;
  name: string;
  type: "date" | "time" | "select" | "multi_select" | "agent" | "member";
  options?: { id: string; label: string }[];
  position?: number;
};

type OptionDraft = { id: string; label: string };

type FieldManagerProps = {
  boardId: string;
  fields: CardField[];
  /** Called after any field create/update/delete with the refreshed field list. */
  onChanged: (fields: CardField[]) => void | Promise<void>;
};

const FIELD_TYPES: CardField["type"][] = [
  "select",
  "multi_select",
  "date",
  "time",
  "agent",
  "member",
];

const FIELD_TYPE_OPTIONS: SelectSheetOption[] = FIELD_TYPES.map((t) => ({
  id: t,
  label: t.replace("_", " "),
}));

/** Frosted surface for the select / multi_select option editors. */
const FIELD_MANAGER_CSS = `
.field-manager .fm-opts {
  gap: 7px;
  padding: 6px;
  border: 1px solid rgba(15, 23, 42, 0.10);
  border-radius: 10px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.93) 0%, rgba(247, 250, 253, 0.86) 100%);
  -webkit-backdrop-filter: blur(14px) saturate(145%);
  backdrop-filter: blur(14px) saturate(145%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.85);
}
.field-manager .fm-opt {
  align-items: center;
  gap: 9px;
  padding: 3px 5px 3px 10px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.78);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.field-manager .fm-opt:focus-within {
  border-color: rgba(14, 165, 233, 0.55);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
}
.field-manager .fm-opts .fm-input {
  flex: 1 1 auto;
  min-width: 0;
  width: auto;
  min-height: 0;
  padding: 6px 4px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  color: #0e1b28;
  font-size: 13px;
}
.field-manager .fm-opts .fm-input::placeholder { color: rgba(15, 23, 42, 0.38); }
.field-manager .fm-opts .fm-input:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.55);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
}
.field-manager .fm-opts .fm-ro {
  border-color: transparent;
  background: transparent;
  box-shadow: none;
  color: rgba(15, 23, 42, 0.78);
  cursor: default;
}
.field-manager .fm-opts .fm-ro:hover { border-color: transparent; background: transparent; }
.field-manager .fm-add {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 3px 5px 3px 10px;
  border: 1px dashed rgba(14, 165, 233, 0.38);
  border-radius: 8px;
  background: rgba(14, 165, 233, 0.05);
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.field-manager .fm-add:focus-within {
  border-color: rgba(14, 165, 233, 0.70);
  background: rgba(14, 165, 233, 0.08);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
}
.field-manager .fm-add .fm-input::placeholder { color: rgba(2, 132, 199, 0.72); }
.field-manager .fm-plus {
  flex: none;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  background: rgba(14, 165, 233, 0.14);
  color: #0284c7;
}
.field-manager .fm-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 2px;
}
.field-manager .fm-x {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid rgba(15, 23, 42, 0.10);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.7);
  color: #64748b;
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease;
}
.field-manager .fm-x:hover {
  border-color: rgba(239, 68, 68, 0.40);
  background: rgba(239, 68, 68, 0.10);
  color: #ef4444;
}
.field-manager .fm-x:focus-visible {
  outline: none;
  border-color: rgba(14, 165, 233, 0.70);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
`;

let localOptionCounter = 0;
function tempOptionId(): string {
  localOptionCounter += 1;
  return `tmp-${localOptionCounter}`;
}

async function createField(
  boardId: string,
  body: Record<string, unknown>
): Promise<CardField> {
  try {
    const res = await api<{ field: CardField }>(
      `/api/user/boards/${boardId}/fields`,
      { method: "POST", body: JSON.stringify(body) }
    );
    return res.field;
  } catch (err) {
    // Some deployments register these routes without the boards prefix; retry.
    const res = await api<{ field: CardField }>(`/api/user/fields`, {
      method: "POST",
      body: JSON.stringify(body),
    }).catch(() => {
      throw err;
    });
    return res.field;
  }
}

async function patchField(fieldId: string, body: Record<string, unknown>) {
  for (const path of [`/api/user/fields/${fieldId}`, `/api/user/boardfields/${fieldId}`]) {
    try {
      await api(path, { method: "PATCH", body: JSON.stringify(body) });
      return;
    } catch (err) {
      if (path.endsWith("/boardfields/" + fieldId)) throw err;
    }
  }
}

async function deleteFieldApi(fieldId: string) {
  for (const path of [`/api/user/fields/${fieldId}`, `/api/user/boardfields/${fieldId}`]) {
    try {
      await api(path, { method: "DELETE" });
      return;
    } catch (err) {
      if (path.endsWith("/boardfields/" + fieldId)) throw err;
    }
  }
}

export function FieldManager({ boardId, fields, onChanged }: FieldManagerProps) {
  const [name, setName] = useState("");
  const [type, setType] = useState<CardField["type"]>("select");
  const [newOptions, setNewOptions] = useState<OptionDraft[]>([]);
  const [optionLabel, setOptionLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  // Draft option lists while editing a field's options inline.
  const [optionDrafts, setOptionDrafts] = useState<Record<string, OptionDraft[]>>({});

  async function refetchFields(): Promise<CardField[]> {
    try {
      const res = await api<{ fields: CardField[] }>(
        `/api/user/boards/${boardId}/fields`
      );
      return res.fields;
    } catch {
      return fields;
    }
  }

  async function addField() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const options =
        type === "select" || type === "multi_select"
          ? newOptions
              .filter((o) => o.label.trim())
              .map((o, i) => ({ id: o.id || `opt-${i + 1}`, label: o.label.trim() }))
          : [];
      await createField(boardId, {
        name: name.trim(),
        type,
        options,
        position: fields.length + 1,
      });
      setName("");
      setType("select");
      setNewOptions([]);
      setOptionLabel("");
      await onChanged(await refetchFields());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create field.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteField(field: CardField) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteFieldApi(field.id);
      await onChanged(await refetchFields());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete field.");
    } finally {
      setBusy(false);
    }
  }

  async function saveRename(field: CardField) {
    if (!renameValue.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await patchField(field.id, { name: renameValue.trim() });
      setRenameTarget(null);
      await onChanged(await refetchFields());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rename field.");
    } finally {
      setBusy(false);
    }
  }

  function beginEditOptions(field: CardField) {
    setOptionDrafts((prev) => ({
      ...prev,
      [field.id]: (field.options ?? []).map((o) => ({ id: o.id, label: o.label })),
    }));
  }

  function addInlineOption(field: CardField) {
    setOptionDrafts((prev) => ({
      ...prev,
      [field.id]: [
        ...(prev[field.id] ?? (field.options ?? []).map((o) => ({ ...o }))),
        { id: tempOptionId(), label: "" },
      ],
    }));
  }

  async function commitOptions(field: CardField) {
    const draftList = optionDrafts[field.id];
    if (!draftList || busy) return;
    setBusy(true);
    setError(null);
    try {
      const options = draftList
        .filter((o) => o.label.trim())
        .map((o, i) => ({ id: o.id || `opt-${i + 1}`, label: o.label.trim() }));
      await patchField(field.id, { options });
      setOptionDrafts((prev) => {
        const next = { ...prev };
        delete next[field.id];
        return next;
      });
      await onChanged(await refetchFields());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update options.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="field-manager">
      <style>{FIELD_MANAGER_CSS}</style>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}

      <form
        className="field-manager-add"
        onSubmit={(e) => {
          e.preventDefault();
          void addField();
        }}
      >
        <label className="field">
          <span>Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Field name…"
            maxLength={120}
          />
        </label>
        <label className="field">
          <span>Type</span>
          <SelectSheet
            mode="single"
            value={type}
            onChange={(next) => setType(next as CardField["type"])}
            options={FIELD_TYPE_OPTIONS}
            placeholder="Select a type…"
            aria-label="Field type"
          />
        </label>
        {(type === "select" || type === "multi_select") && (
          <div className="field">
            <span>Options</span>
            <div className="field-options-editor fm-opts">
              {newOptions.map((option, i) => (
                <div key={option.id || i} className="field-option-row fm-opt">
                  <span
                    className="fm-dot"
                    style={{ background: optionTone(option.id) }}
                    aria-hidden="true"
                  />
                  <input
                    className="fm-input"
                    value={option.label}
                    onChange={(e) =>
                      setNewOptions((prev) =>
                        prev.map((o, j) =>
                          j === i ? { ...o, label: e.target.value } : o
                        )
                      )
                    }
                    placeholder="Option label…"
                    aria-label={`Option ${i + 1} label`}
                  />
                  <button
                    type="button"
                    className="fm-x"
                    aria-label="Remove option"
                    onClick={() =>
                      setNewOptions((prev) => prev.filter((_, j) => j !== i))
                    }
                  >
                    <svg
                      width="11"
                      height="11"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <path d="M3 3l6 6M9 3l-6 6" />
                    </svg>
                  </button>
                </div>
              ))}
              <div className="fm-add">
                <span className="fm-plus" aria-hidden="true">
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  >
                    <path d="M6 1.5v9M1.5 6h9" />
                  </svg>
                </span>
                <input
                  className="fm-input"
                  value={optionLabel}
                  onChange={(e) => setOptionLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (optionLabel.trim()) {
                        setNewOptions((prev) => [
                          ...prev,
                          { id: tempOptionId(), label: optionLabel.trim() },
                        ]);
                        setOptionLabel("");
                      }
                    }
                  }}
                  placeholder="Add option and press Enter…"
                  aria-label="New option label"
                />
              </div>
            </div>
          </div>
        )}
        <div className="modal-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Add field"}
          </button>
        </div>
      </form>

      <div className="field-manager-list">
        <h3>Existing fields ({fields.length})</h3>
        {fields.length === 0 && <p className="muted">No custom fields yet.</p>}
        {fields.map((field) => {
          const draftOptions = optionDrafts[field.id];
          const isEditing = Array.isArray(draftOptions);
          const shown = isEditing
            ? draftOptions
            : (field.options ?? []).map((o) => ({ ...o }));
          return (
            <div key={field.id} className="field-manager-row">
              <span className="field-manager-name">
                {renameTarget === field.id ? (
                  <>
                    <input
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void saveRename(field);
                        if (e.key === "Escape") setRenameTarget(null);
                      }}
                      autoFocus
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void saveRename(field)}
                    >
                      Save
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="field-name-btn"
                    title="Rename"
                    onClick={() => {
                      setRenameTarget(field.id);
                      setRenameValue(field.name);
                    }}
                  >
                    {field.name}
                  </button>
                )}
              </span>
              <span className="chip">{field.type}</span>
              {(field.type === "select" || field.type === "multi_select") && (
                <div className="field-options-inline fm-opts">
                  {shown.map((option, i) => (
                    <span
                      key={`${field.id}-${i}`}
                      className="field-option-row fm-opt"
                    >
                      <span
                        className="fm-dot"
                        style={{ background: optionTone(option.id) }}
                        aria-hidden="true"
                      />
                      <input
                        className={`fm-input${isEditing ? "" : " fm-ro"}`}
                        value={option.label}
                        readOnly={!isEditing}
                        placeholder="Option label…"
                        aria-label={`${field.name} option ${i + 1} label`}
                        onChange={(e) =>
                          setOptionDrafts((prev) => ({
                            ...prev,
                            [field.id]: (prev[field.id] ?? []).map((o, j) =>
                              j === i ? { ...o, label: e.target.value } : o
                            ),
                          }))
                        }
                      />
                      {isEditing && (
                        <button
                          type="button"
                          className="fm-x"
                          aria-label="Remove option"
                          onClick={() =>
                            setOptionDrafts((prev) => ({
                              ...prev,
                              [field.id]: (prev[field.id] ?? []).filter(
                                (_, j) => j !== i
                              ),
                            }))
                          }
                        >
                          <svg
                            width="11"
                            height="11"
                            viewBox="0 0 12 12"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            aria-hidden="true"
                          >
                            <path d="M3 3l6 6M9 3l-6 6" />
                          </svg>
                        </button>
                      )}
                    </span>
                  ))}
                  {isEditing ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => addInlineOption(field)}
                      >
                        + option
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void commitOptions(field)}
                      >
                        Save options
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => beginEditOptions(field)}
                    >
                      Edit options
                    </button>
                  )}
                </div>
              )}
              <span className="spacer" />
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => void deleteField(field)}
              >
                Delete
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
