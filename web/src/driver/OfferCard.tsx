import { orderName } from "../orderName";
import { useEffect, useState } from "react";
import { prefersReducedMotion } from "../reducedMotion";
import Fact from "./Fact";
import { formatDistance, formatPoint, formatTime } from "./format";
import Kerb from "./Kerb";
import { OFFER_WINDOW_MS } from "./protocol";
import Stone from "./Stone";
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
const KERB_BAND_MS = 5000;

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
      <Stone cap="plain" title="Time is up" label="Offer">
        <p>{orderName(job.order_id)} was not answered in 30 seconds. It goes back to the dispatcher.</p>
      </Stone>
    );
  }

  return (
    <>
      <Stone cap="offered" title={`New ${orderName(job.order_id).toLowerCase()}`} label="Offer">
        <p className="giant" role="timer" aria-label={`${seconds} seconds left to answer`}>
          {seconds}
          <small>s</small>
        </p>
        <Kerb full={OFFER_WINDOW_MS} band={KERB_BAND_MS} left={prefersReducedMotion() ? seconds * 1000 : leftMs} />
        <dl className="facts">
          {pickupDistanceM === null ? (
            <Fact label="Pickup" size="small">
              {formatPoint(job.pickup)}
            </Fact>
          ) : (
            <Fact label="Pickup" size="big">
              {formatDistance(pickupDistanceM)} away
            </Fact>
          )}
          <Fact label="Deliver by" size="big">
            {formatTime(job.deadline)}
          </Fact>
          <Fact label="Drop-off" size="small">
            {formatPoint(job.dropoff)}
          </Fact>
        </dl>
        {offline && (
          <p className="hint">You are offline. Your answer only counts if it arrives before the time is up.</p>
        )}
      </Stone>
      <div className="dock dock-choice">
        <button type="button" className="btn btn-outlined" onClick={onReject}>
          Reject
        </button>
        <button type="button" className="btn btn-main" onClick={onAccept}>
          Accept
        </button>
      </div>
    </>
  );
}
