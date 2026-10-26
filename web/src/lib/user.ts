import type { User } from "../types";

type NameParts = {
  firstName?: string | null;
  middleName?: string | null;
  lastName?: string | null;
};

/**
 * "First Middle Last" with blank parts dropped — the same join the server uses
 * to build displayName, so the settings preview matches what will be saved.
 */
export function composeDisplayName(parts: NameParts): string {
  return [parts.firstName, parts.middleName, parts.lastName]
    .map((part) => (part ?? "").trim())
    .filter((part) => part.length > 0)
    .join(" ");
}

/**
 * The label to show for a user: the server's displayName when present, else the
 * parts recomposed locally, else the email (a payload that predates the profile
 * fields still renders something readable).
 */
export function displayNameOf(
  user: Pick<User, "email"> & Partial<NameParts> & { displayName?: string | null }
): string {
  const fromServer = (user.displayName ?? "").trim();
  if (fromServer) return fromServer;
  const composed = composeDisplayName(user);
  if (composed) return composed;
  return user.email;
}

/** Two-letter avatar mark: first letters of the first and last word ("CY"). */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = words[0].slice(0, 1);
  const last = words.length > 1 ? words[words.length - 1].slice(0, 1) : "";
  return (first + last).toUpperCase();
}
