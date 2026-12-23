import { useState } from "react";
import { formatDistance } from "./format";
import type { LegView } from "./vehicle";

/** Closer than this the driver counts as arrived, and the step needs no question. */
const NEAR_M = 100;

interface Props {
  action: "Picked up" | "Delivered";
  leg: LegView;
  onStep: () => void;
}

function isNear(leg: LegView): boolean {
  return leg.state === "arrived" || (leg.state === "driving" && leg.remaining_m <= NEAR_M);
}

function question(action: Props["action"], leg: LegView): string {
  // The vehicle drives on while the question is open. It stays open, so no button changes under the thumb.
  if (leg.state === "arrived") return `You have arrived. ${action}?`;
  if (leg.state !== "driving") return `The distance is not known. ${action} anyway?`;
  return `Still ${formatDistance(leg.remaining_m)} away. ${action} anyway?`;
}

/**
 * The button for the next order step. Pressed too early it asks first, with "Go back" in the place of the
 * button just pressed, so a double tap opens and closes the question and does nothing else.
 * The question itself is not a live region: its distance changes every second.
 */
export default function StepDock({ action, leg, onStep }: Props) {
  const [asking, setAsking] = useState(false);

  function press(): void {
    if (asking) setAsking(false);
    else if (isNear(leg)) onStep();
    else setAsking(true);
  }

  return (
    <div className="dock">
      <p className="live-message" role="alert">
        {asking && "You may not be there yet. Choose yes or go back."}
      </p>
      {asking && (
        <>
          <p>{question(action, leg)}</p>
          <button type="button" className="btn btn-outlined" onClick={onStep}>
            Yes, {action.toLowerCase()}
          </button>
        </>
      )}
      <button type="button" className="btn btn-main" onClick={press}>
        {asking ? "Go back" : action}
      </button>
    </div>
  );
}
