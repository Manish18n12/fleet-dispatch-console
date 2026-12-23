import type { ReactNode } from "react";
import { AlertMark } from "./Shape";

interface Props {
  kind: "info" | "error";
  /** "alert" interrupts a screen reader, "status" waits. */
  role: "alert" | "status";
  children: ReactNode;
  action?: { label: string; onPress: () => void };
}

/** A white board with one message and at most one button. */
export default function Notice({ kind, role, children, action }: Props) {
  return (
    <div className={`board notice notice-${kind}`} role={role}>
      {kind === "error" && <AlertMark />}
      <p>{children}</p>
      {action && (
        <button type="button" className="btn btn-outlined" onClick={action.onPress}>
          {action.label}
        </button>
      )}
    </div>
  );
}
