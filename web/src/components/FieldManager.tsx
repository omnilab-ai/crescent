import { useState } from "react";
import { api } from "../api/client";

/** Mirrors the field shape returned by GET /api/user/boards/:boardId. */
type CardField = {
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
          <select
            value={type}
            onChange={(e) => setType(e.target.value as CardField["type"])}
          >
            {FIELD_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        {(type === "select" || type === "multi_select") && (
          <div className="field">
            <span>Options</span>
            <div className="field-options-editor">
              {newOptions.map((option, i) => (
                <div key={option.id || i} className="field-option-row">
                  <input
                    value={option.label}
                    onChange={(e) =>
                      setNewOptions((prev) =>
                        prev.map((o, j) =>
                          j === i ? { ...o, label: e.target.value } : o
                        )
                      )
                    }
                    placeholder="Option label…"
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label="Remove option"
                    onClick={() =>
                      setNewOptions((prev) => prev.filter((_, j) => j !== i))
                    }
                  >
                    ×
                  </button>
                </div>
              ))}
              <input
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
              />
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
                <div className="field-options-inline">
                  {shown.map((option, i) => (
                    <span key={`${field.id}-${i}`} className="field-option-row">
                      <input
                        value={option.label}
                        readOnly={!isEditing}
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
                          className="btn btn-sm"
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
                          ×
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
