export const SYNODIC_DAYS = 29.530588853;

const NEW_MOON_EPOCH_UTC = Date.UTC(2000, 0, 6, 18, 14, 0);

/** Phase fraction in [0, 1): 0 = new, 0.25 = first quarter, 0.5 = full, 0.75 = last quarter. */
export function moonPhase(now: Date = new Date()): number {
  const days = (now.getTime() - NEW_MOON_EPOCH_UTC) / 86_400_000;
  const p = (days % SYNODIC_DAYS) / SYNODIC_DAYS;
  return p < 0 ? p + 1 : p;
}

/** Illuminated fraction in [0, 1]. */
export function moonIllumination(p: number): number {
  return (1 - Math.cos(2 * Math.PI * p)) / 2;
}

const PHASE_EDGES: [number, string][] = [
  [0.02, "New moon"],
  [0.23, "Waxing crescent"],
  [0.27, "First quarter"],
  [0.48, "Waxing gibbous"],
  [0.52, "Full moon"],
  [0.73, "Waning gibbous"],
  [0.77, "Last quarter"],
  [0.98, "Waning crescent"],
  [1.02, "New moon"],
];

export function moonName(p: number): string {
  for (const [edge, name] of PHASE_EDGES) {
    if (p < edge) return name;
  }
  return "New moon";
}

/**
 * Two-ellipse terminator: the dark half-disc plus one elliptical arc whose
 * horizontal radius is R * |cos(2*pi*p)|. For phases after full the shape is
 * mirrored about the vertical axis (the caller flips via `mirrored`).
 */
export function terminatorPath(
  p: number,
  cx = 50,
  cy = 50,
  r = 50,
): { d: string; mirrored: boolean } {
  const waning = p > 0.5;
  const eff = waning ? 1 - p : p;
  const rx = Math.abs(Math.cos(2 * Math.PI * eff)) * r;
  // Waxing shadow hugs the left limb; the terminator bulges right while the
  // lit part is a crescent and left once it is gibbous.
  const terminatorSweep = Math.cos(2 * Math.PI * eff) >= 0 ? 0 : 1;
  const d =
    `M ${cx} ${cy - r} ` +
    `A ${r} ${r} 0 0 0 ${cx} ${cy + r} ` +
    `A ${rx.toFixed(3)} ${r} 0 0 ${terminatorSweep} ${cx} ${cy - r} Z`;
  return { d, mirrored: waning };
}
