import type { ReactNode } from "react";

interface Props {
  label: string;
  /** big: what the driver decides on. small: coordinates, which a driver cannot use. */
  size?: "big" | "normal" | "small";
  children: ReactNode;
}

/** One line in a `<dl className="facts">`. */
export default function Fact({ label, size = "normal", children }: Props) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={`fact-${size}`}>{children}</dd>
    </div>
  );
}
