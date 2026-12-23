import { formatDistance, formatPoint, formatTime } from "./format";
import type { LegView } from "./vehicle";
import type { Job } from "./work";

interface Props {
  phase: "to_pickup" | "to_dropoff";
  job: Job;
  leg: LegView | null;
  onPickedUp: () => void;
  onDelivered: () => void;
}

function legText(leg: LegView, place: string): string {
  if (leg.state === "loading") return "Loading the route…";
  if (leg.state === "failed") return "The route could not be loaded. Trying again…";
  if (leg.state === "arrived") return `You are at the ${place}.`;
  return `${formatDistance(leg.remaining_m)} to the ${place}`;
}

export default function JobCard({ phase, job, leg, onPickedUp, onDelivered }: Props) {
  const toPickup = phase === "to_pickup";
  const place = toPickup ? "pickup" : "drop-off";
  return (
    <section className="card" aria-label="Current order">
      <p className="step">Step {toPickup ? 1 : 2} of 2</p>
      <h2>Drive to the {place}</h2>
      {leg && (
        <>
          <p className="leg">{legText(leg, place)}</p>
          <div className="bar">
            <div style={{ width: `${leg.progress * 100}%` }} />
          </div>
        </>
      )}
      <dl className="facts">
        <dt>Order</dt>
        <dd>{job.order_id}</dd>
        <dt>{toPickup ? "Pickup" : "Drop-off"}</dt>
        <dd>{formatPoint(toPickup ? job.pickup : job.dropoff)}</dd>
        <dt>Deliver by</dt>
        <dd>{formatTime(job.deadline)}</dd>
        {job.eta && (
          <>
            <dt>Expected</dt>
            <dd className={job.at_risk ? "late" : undefined}>
              {formatTime(job.eta)}
              {job.at_risk && " (late)"}
              {job.delay_min > 0 && `, ${Math.round(job.delay_min)} min delay`}
            </dd>
          </>
        )}
      </dl>
      {leg && (
        <button type="button" className="btn btn-go btn-wide" onClick={toPickup ? onPickedUp : onDelivered}>
          {toPickup ? "Picked up" : "Delivered"}
        </button>
      )}
    </section>
  );
}
