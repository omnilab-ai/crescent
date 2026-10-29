import { moonName, terminatorPath } from "../lib/moon";

export function MoonDisc({ phase, className = "cmd-moon" }: { phase: number; className?: string }) {
  const { d, mirrored } = terminatorPath(phase);
  return (
    <div className={className} role="img" aria-label={`${moonName(phase)} disc`}>
      <img className="cmd-moon-photo" src="/assets/moon_full.jpg" alt="" />
      <svg className="cmd-moon-term" viewBox="0 0 100 100" aria-hidden>
        {/* The night side has to read as unlit: the design's fill is the
            mockup's rgba(3,7,18,.78), dark enough to bury the surface. */}
        <path
          d={d}
          fill="rgba(3, 7, 18, 0.78)"
          transform={mirrored ? "translate(100,0) scale(-1,1)" : undefined}
        />
      </svg>
    </div>
  );
}
