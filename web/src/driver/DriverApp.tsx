import { useParams } from "react-router-dom";
import ConnectionBar from "./ConnectionBar";
import "./driver.css";
import JobCard from "./JobCard";
import OfferCard from "./OfferCard";
import type { DriverSession, SessionOptions, SessionState } from "./session";
import TakeOverCard from "./TakeOverCard";
import { useDriverSession } from "./useDriverSession";
import VoiceNote from "./VoiceNote";

interface ViewProps {
  session: DriverSession;
  state: SessionState;
}

export default function DriverApp({ options }: { options?: SessionOptions }) {
  const { driverId = "" } = useParams();
  const { session, state } = useDriverSession(driverId, options);
  return (
    <main className="driver">
      <header>
        <h1>
          {state.driver?.name ?? "Driver"} <span>{driverId}</span>
        </h1>
        {state.driver && state.connection !== "replaced" && <ConnectionBar state={state} />}
      </header>
      <Notices session={session} state={state} />
      <Content session={session} state={state} />
    </main>
  );
}

function Notices({ session, state }: ViewProps) {
  return state.notices.map((notice) => (
    <div key={notice.id} className={`notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>
      <p>{notice.text}</p>
      <button type="button" onClick={() => session.dismissNotice(notice.id)}>
        Close
      </button>
    </div>
  ));
}

function Content({ session, state }: ViewProps) {
  if (state.connection === "unknown_driver") {
    return (
      <Message title="Driver not found">
        No driver has this ID. Check the link: it should end with an ID like D0007.
      </Message>
    );
  }
  if (state.connection === "no_storage") {
    return (
      <Message title="Storage is blocked">
        This page saves updates on the device while offline, and the browser does not allow it. Leave private mode or
        allow site data, then reload.
      </Message>
    );
  }
  if (!state.driver) {
    if (state.connection === "loading") return <Message title="Loading…">Looking up the driver.</Message>;
    return (
      <Message title="Cannot reach the server">
        The page keeps trying by itself.
        <button type="button" className="btn btn-dark btn-wide" onClick={session.reconnectNow}>
          Try now
        </button>
      </Message>
    );
  }
  if (state.control === "none" || state.control === "requested") {
    return <TakeOverCard state={state} onTakeOver={() => session.takeOver()} />;
  }
  return <Driving session={session} state={state} />;
}

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      <div>{children}</div>
    </section>
  );
}

function Driving({ session, state }: ViewProps) {
  const { work } = state;
  const canRelease = work.phase === "idle" && state.connection === "online" && state.control === "held";
  return (
    <>
      {!state.has_position && (
        <p className="problem" role="alert">
          The server has no position for this driver yet, so no GPS is sent.
        </p>
      )}
      {state.paused && <p className="paused">The simulation is paused, so your vehicle stands still.</p>}
      {work.phase === "idle" && (
        <Message title="Waiting for an order">
          {state.has_position && "You are sending GPS from this tab. "}New orders appear here.
        </Message>
      )}
      {work.phase === "offered" && (
        <OfferCard
          key={work.expires_at}
          job={work.job}
          expiresAt={work.expires_at}
          pickupDistanceM={state.pickup_distance_m}
          offline={state.connection !== "online"}
          onAccept={() => void session.accept()}
          onReject={() => void session.reject()}
        />
      )}
      {(work.phase === "to_pickup" || work.phase === "to_dropoff") && (
        <JobCard
          phase={work.phase}
          job={work.job}
          leg={state.leg}
          onPickedUp={() => void session.pickedUp()}
          onDelivered={() => void session.delivered()}
        />
      )}
      <VoiceNote onSend={(text) => session.sendVoiceNote(text)} />
      <section className="release">
        <button type="button" className="btn btn-plain btn-wide" disabled={!canRelease} onClick={() => session.release()}>
          {state.control === "releasing" ? "Releasing…" : "Give back to the simulator"}
        </button>
        {!canRelease && state.control === "held" && (
          <p className="hint">
            {work.phase === "idle" ? "You can do this when you are online." : "Finish or reject the order first."}
          </p>
        )}
      </section>
    </>
  );
}
