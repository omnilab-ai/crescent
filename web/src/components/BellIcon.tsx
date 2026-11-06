import type { CSSProperties } from "react";

/**
 * The small bell that marks a reminder row. Inline SVG in the same outline
 * style as the calendar/cockpit icons: 1.8 stroke, currentColor, no fill.
 * Decorative only — the row's title carries the accessible text.
 */
export function BellIcon({
  size = 12,
  className,
  style,
}: {
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
      focusable="false"
      style={{ flex: "none", ...style }}
    >
      <path d="M6 9a6 6 0 0 1 12 0c0 5 1.8 6.2 2 6.5H4c.2-.3 2-1.5 2-6.5Z" strokeLinejoin="round" />
      <path d="M10 19a2.2 2.2 0 0 0 4 0" strokeLinecap="round" />
    </svg>
  );
}
