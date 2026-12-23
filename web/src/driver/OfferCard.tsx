import { useEffect, useState } from "react";
import { formatDistance, formatPoint, formatTime } from "./format";
import { OFFER_WINDOW_MS } from "./protocol";
import type { Job } from "./work";

interface Props {
  job: Job;
  expiresAt: string;
  pickupDistanceM: number | null;
  offline: boolean;
  onAccept: () => void;
  onReject: () => void;
}

const REFRESH_MS = 200;

function useTimeLeft(expiresAt: string): number {
  const end = Date.parse(expiresAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), REFRESH_MS);
    return () => clearInterval(timer);
  }, [end]);
  return Math.max(0, end - now);
}

export default function OfferCard({ job, expiresAt, pickupDistanceM, offline, onAccept, onReject }: Props) {
  const leftMs = useTimeLeft(expiresAt);
  const seconds = Math.ceil(leftMs / 1000);

  if (leftMs === 0) {
    return (
      <section className="card" aria-label="Offer">
        <h2>Time is up</h2>
        <p>Order {job.order_id} was not answered in 30 seconds. It goes back to the dispatcher.</p>
      </section>
    );
  }

  return (
    <section className="card card-offer" aria-label="Offer">
      <div className="offer-head">
        <h2>New order {job.order_id}</h2>
        <p className="countdown" role="timer" aria-label={`${seconds} seconds left to answer`}>
          {seconds}
          <small>s</small>
        </p>
      </div>
      <div className="bar">
        <div style={{ width: `${Math.min(100, (leftMs / OFFER_WINDOW_MS) * 100)}%` }} />
      </div>
      <dl className="facts">
        <dt>Pickup</dt>
        <dd>
          {formatPoint(job.pickup)}
          {pickupDistanceM !== null && ` (${formatDistance(pickupDistanceM)} away)`}
        </dd>
        <dt>Drop-off</dt>
        <dd>{formatPoint(job.dropoff)}</dd>
        <dt>Deliver by</dt>
        <dd>{formatTime(job.deadline)}</dd>
      </dl>
      {offline && <p className="hint">You are offline. Your answer only counts if it arrives before the time is up.</p>}
      <div className="choices">
        <button type="button" className="btn btn-reject" onClick={onReject}>
          Reject
        </button>
        <button type="button" className="btn btn-go" onClick={onAccept}>
          Accept
        </button>
      </div>
    </section>
  );
}
