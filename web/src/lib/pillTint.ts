import type { CSSProperties } from "react";

/**
 * Tinted-chip painting from one arbitrary `#rrggbb` colour.
 *
 * Several surfaces need to paint a chip from data the ACCOUNT owns — a lane's
 * own colour, a priority level's own colour — instead of from a fixed class
 * palette. The recipe below is the one the board's priority chips established
 * (10% wash, thin frame, label text pulled 55% toward the ink so even a pale
 * yellow stays legible); it lives here so no surface invents its own mix.
 */

/** The repo's grey, for anything that is not a full `#rrggbb`. */
const FALLBACK = { r: 100, g: 116, b: 139 };

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;

/** A complete lowercase-or-mixed `#rrggbb` ref, or nothing. */
export function isHexColour(value: string | null | undefined): value is string {
  return typeof value === "string" && HEX_COLOUR.test(value);
}

/** `#rrggbb` -> channels; anything else reads as slate. */
export function hexRgb(hex: string): { r: number; g: number; b: number } {
  if (!HEX_COLOUR.test(hex)) return FALLBACK;
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

/**
 * One tinted chip: a 10% wash, a 1px frame at `frameAlpha`, and text mixed
 * 55% toward the deck ink (15, 23, 42). The frame is a full `border` shorthand
 * so the helper also works on elements with no border rule of their own.
 */
export function tintChipStyle(color: string, frameAlpha = 0.4): CSSProperties {
  const { r, g, b } = hexRgb(color);
  const mix = (c: number, target: number) => Math.round(c + (target - c) * 0.55);
  return {
    background: `rgba(${r}, ${g}, ${b}, 0.10)`,
    border: `1px solid rgba(${r}, ${g}, ${b}, ${frameAlpha})`,
    color: `rgb(${mix(r, 15)}, ${mix(g, 23)}, ${mix(b, 42)})`,
  };
}
