/**
 * People-facing names.
 *
 * The `users` row stores an optional first/middle/last name; almost every
 * surface (message senders, comment authors, the profile menu) just wants one
 * string to show. `displayName` is that single source of truth:
 *
 * - full mode: the set name parts, single-spaced; falls back to the email local
 *   part when the user has not filled any of them in.
 * - initials mode: up to two uppercase letters (first part + last part, or the
 *   first letter of a single part, or of the email local part).
 *
 * The email itself is NEVER rewritten here — it stays the login identifier.
 */
export type NameParts = {
  firstName?: string | null;
  middleName?: string | null;
  lastName?: string | null;
  email: string;
};

export type DisplayNameOptions = {
  /** Return up to two uppercase initials instead of the full name. */
  initials?: boolean;
};

/** Trim + collapse inner runs of whitespace; empty/whitespace-only → null. */
function normalizePart(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > 0 ? collapsed : null;
}

/** Everything before the "@"; the whole string if it is not an email. */
function emailLocalPart(email: string): string {
  const at = email.indexOf("@");
  return (at === -1 ? email : email.slice(0, at)).trim();
}

export function displayName(u: NameParts, opts: DisplayNameOptions = {}): string {
  const parts = [u.firstName, u.middleName, u.lastName]
    .map(normalizePart)
    .filter((part): part is string => part !== null);

  if (opts.initials) {
    const source = parts.length > 0 ? parts : [emailLocalPart(u.email)];
    const first = source[0].charAt(0);
    const last = source.length > 1 ? source[source.length - 1].charAt(0) : "";
    return (first + last).toUpperCase();
  }

  if (parts.length > 0) return parts.join(" ");
  return emailLocalPart(u.email);
}
