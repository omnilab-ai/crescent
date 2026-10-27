/**
 * The priority levels every account starts with.
 *
 * A card's `priority` is a POSITIONAL index into the owner's level list
 * (`user_prefs.prefs.priorities`): index 0 is "none", index n is that level.
 * Sorting and colour read the level's own weight/colour — never the index — so
 * renaming a level changes nothing.
 *
 * The board (pages/KanbanPage.tsx) keeps its own editable copy of this list; the
 * cockpit only ever READS levels, so it imports this shared fallback instead of
 * pulling that page's module in. Keep the two in step when the shipped defaults
 * change.
 */
export type PriorityLevel = {
  id: string;
  label: string;
  /** Ranking weight 0…1: 0.0 sorts below everything, 1.0 tops the board. */
  value: number;
  /** #rrggbb — tints the level chip and its dot. */
  color: string;
};

export const DEFAULT_PRIORITY_LEVELS: PriorityLevel[] = [
  { id: "none", label: "None", value: 0, color: "#94a3b8" },
  { id: "low", label: "Low", value: 0.25, color: "#64748b" },
  { id: "medium", label: "Medium", value: 0.5, color: "#d97706" },
  { id: "high", label: "High", value: 1, color: "#e11d48" },
];

/** Loose shape check for levels that arrive over the wire. */
function isLevel(value: unknown): value is PriorityLevel {
  if (!value || typeof value !== "object") return false;
  const level = value as Record<string, unknown>;
  return (
    typeof level.label === "string" &&
    typeof level.value === "number" &&
    typeof level.color === "string"
  );
}

/**
 * Levels for display: the account's own list when it is readable, otherwise the
 * shipped defaults. Only entries that look like levels survive, so one corrupt
 * row cannot blank the whole ramp.
 */
export function resolvePriorityLevels(raw: unknown): PriorityLevel[] {
  if (!Array.isArray(raw)) return DEFAULT_PRIORITY_LEVELS;
  const levels = raw.filter(isLevel).map((level, index) => ({
    id: typeof (level as { id?: unknown }).id === "string" ? String(level.id) : `level-${index}`,
    label: level.label,
    value: level.value,
    color: level.color,
  }));
  return levels.length > 0 ? levels : DEFAULT_PRIORITY_LEVELS;
}

/** The level a card's stored index points at, or null when it is out of range. */
export function levelAt(levels: PriorityLevel[], index: number): PriorityLevel | null {
  return levels[index] ?? null;
}
