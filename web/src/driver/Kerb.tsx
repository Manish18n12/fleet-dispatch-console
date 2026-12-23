import type { CSSProperties } from "react";

interface Props {
  /** What the full kerb measures, and what one band of it measures, in the same unit. */
  full: number;
  band: number;
  left: number;
}

/** A painted kerb with bands of a known size. It slides out to the left as time or road is used up. */
export default function Kerb({ full, band, left }: Props) {
  const usedPercent = Math.min(100, Math.max(0, (1 - left / full) * 100));
  const style = {
    "--band": `${(band / full) * 100}%`,
    transform: `translateX(-${usedPercent}%)`,
  } as CSSProperties;
  return (
    <div className="kerb" aria-hidden="true">
      <div style={style} />
    </div>
  );
}
