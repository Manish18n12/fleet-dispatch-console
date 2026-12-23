import { orderName } from "../orderName";
import Fact from "./Fact";
import { distanceParts, formatPoint, formatTime } from "./format";
import Kerb from "./Kerb";
import StepDock from "./StepDock";
import Stone from "./Stone";
import type { LegView } from "./vehicle";
import type { Job } from "./work";

const LONG_LEG_M = 15_000;
const KERB_BAND_M = 500;
const LONG_KERB_BAND_M = 5000;

interface Props {
  phase: "to_pickup" | "to_dropoff";
  job: Job;
  leg: LegView | null;
  onPickedUp: () => void;
  onDelivered: () => void;
}

export default function JobCard({ phase, job, leg, onPickedUp, onDelivered }: Props) {
  const toPickup = phase === "to_pickup";
  const place = toPickup ? "pickup" : "drop-off";
  const isLate = job.at_risk && job.eta !== null;
  return (
    <>
      <Stone
        cap="busy"
        title={leg?.state === "arrived" ? `At the ${place}` : `Drive to the ${place}`}
        step={`Step ${toPickup ? 1 : 2} of 2`}
        late={isLate ? `Late, delivery expected ${formatTime(job.eta!)}` : null}
        label="Current order"
      >
        {leg && <Leg leg={leg} place={place} />}
        <dl className="facts">
          <Fact label="Order">{orderName(job.order_id).replace("Order ", "")}</Fact>
          <Fact label="Deliver by">{formatTime(job.deadline)}</Fact>
          {job.eta && !isLate && <Fact label="Delivery">expected {formatTime(job.eta)}</Fact>}
          {job.delay_min > 0 && <Fact label="Delay">{Math.round(job.delay_min)} min</Fact>}
          <Fact label={toPickup ? "Pickup" : "Drop-off"} size="small">
            {formatPoint(toPickup ? job.pickup : job.dropoff)}
          </Fact>
        </dl>
      </Stone>
      {leg && (
        // The key closes an open question when the step changes.
        <StepDock
          key={`${job.order_id} ${phase}`}
          action={toPickup ? "Picked up" : "Delivered"}
          leg={leg}
          onStep={toPickup ? onPickedUp : onDelivered}
        />
      )}
    </>
  );
}

function Leg({ leg, place }: { leg: LegView; place: string }) {
  if (leg.state === "loading") return <p className="leg">Loading the route…</p>;
  if (leg.state === "failed") return <p className="leg">The route could not be loaded. Trying again…</p>;
  if (leg.state === "arrived") return null; // the title says it

  const { value, unit } = distanceParts(leg.remaining_m);
  const fullM = leg.remaining_m / (1 - leg.progress);
  return (
    <>
      <p className="giant">
        {value}
        <small>{unit}</small> <span className="leg">to the {place}</span>
      </p>
      <Kerb full={fullM} band={fullM > LONG_LEG_M ? LONG_KERB_BAND_M : KERB_BAND_M} left={leg.remaining_m} />
    </>
  );
}
