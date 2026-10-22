import { moonName, terminatorPath } from "../lib/moon";

export function MoonDisc({ phase, className = "cmd-moon" }: { phase: number; className?: string }) {
  const { d, mirrored } = terminatorPath(phase);
  return (
    <div className={className} role="img" aria-label={`${moonName(phase)} disc`}>
      <img className="cmd-moon-photo" src="/assets/moon_full.jpg" alt="" />
      <svg className="cmd-moon-term" viewBox="0 0 100 100" aria-hidden>
        <path
          d={d}
          fill="rgba(4, 8, 24, 0.58)"
          transform={mirrored ? "translate(100,0) scale(-1,1)" : undefined}
        />
      </svg>
    </div>
  );
}
