/* ---------------------------------------------------------------------------
   The Project Crescent mark.

   A rounded night-navy tile carrying the crescent glyph — the same drawing the
   favicon (web/public/favicon.svg) and the PWA/apple-touch icons are generated
   from (scripts/icons.mjs). One component so the sidebar, the phone header, the
   login page and any future surface can never drift apart.

   On light surfaces the tile is ALWAYS the dark one: never a bare glyph on the
   page background.
   ------------------------------------------------------------------------- */

/** Crescent glyph, drawn on a 24×24 grid (fill: ice-white in the tile). */
export const CRESCENT_GLYPH =
  "M16.5 3.5a9 9 0 1 0 4 12.6A7.6 7.6 0 0 1 16.5 3.5Z";

/** Glyph colour inside the tile. */
export const CRESCENT_GLYPH_INK = "#dceaff";

/** Tile face: night navy, 160deg. Shared with the icon generator. */
export const CRESCENT_TILE_STOPS: [string, string] = ["#0b1a2b", "#16324c"];

/** The glyph occupies 15/26 of the tile (the ratio the design uses). */
const GLYPH_RATIO = 15 / 26;

/** Tile corner radius as a fraction of its width (9/26 in the design). */
const RADIUS_RATIO = 9 / 26;

export type BrandMarkProps = {
  /** Tile edge length in px. Default 26 (the sidebar/header size). */
  size?: number;
  /** Extra class names on the tile (e.g. a page-specific sizing hook). */
  className?: string;
};

export function BrandMark({ size = 26, className }: BrandMarkProps) {
  const glyph = Math.max(8, Math.round(size * GLYPH_RATIO));
  const radius = Math.max(4, Math.round(size * RADIUS_RATIO));
  return (
    <span
      className={`crescent-mark${className ? ` ${className}` : ""}`}
      style={{ width: size, height: size, borderRadius: radius }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width={glyph} height={glyph} fill="none" focusable="false">
        <path d={CRESCENT_GLYPH} fill={CRESCENT_GLYPH_INK} />
      </svg>
    </span>
  );
}
