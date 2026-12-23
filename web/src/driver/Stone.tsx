import type { ReactNode } from "react";
import { AlertMark, Shape } from "../Shape";
import { CAP_MARKS } from "../shapes";

/** The colour of the cap. Plain means this phone is not in charge of a job. */
type Cap = "plain" | "free" | "offered" | "busy";

interface Props {
  cap: Cap;
  title: string;
  /** A small line under the title. */
  step?: string;
  /** Shown in a red band under the cap. */
  late?: string | null;
  label?: string;
  children: ReactNode;
}

/** The kilometre stone that holds everything the driver has to know now. */
export default function Stone({ cap, title, step, late, label, children }: Props) {
  return (
    <section className="stone" aria-label={label}>
      <div className={`cap cap-${cap}`}>
        {cap !== "plain" && <Shape parts={[{ path: CAP_MARKS[cap], fill: "currentColor" }]} size={32} />}
        <div>
          <h2>{title}</h2>
          {step && <p className="hint">{step}</p>}
        </div>
      </div>
      {late && (
        <p className="late">
          <AlertMark />
          {late}
        </p>
      )}
      <div className="face">{children}</div>
    </section>
  );
}
