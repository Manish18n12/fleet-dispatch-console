import type { ReactNode } from "react";
import { useParams } from "react-router-dom";
import Notice from "../Notice";
import { withOrderNames } from "../orderName";
import { ConnectionBand, ConnectionMessage, OnlineMark } from "./ConnectionBar";
import "./driver.css";
import JobCard from "./JobCard";
import OfferCard from "./OfferCard";
import ReportProblem from "./ReportProblem";
import { REPLACED_TEXT, type DriverSession, type SessionOptions, type SessionState } from "./session";
import Stone from "./Stone";
import TakeOverCard from "./TakeOverCard";
import { useDriverSession } from "./useDriverSession";

interface ViewProps {
  session: DriverSession;
  state: SessionState;
}

export default function DriverApp({ options }: { options?: SessionOptions }) {
  const { driverId = "" } = useParams();
  const { session, state } = useDriverSession(driverId, options);
  const showConnection = state.driver !== null && state.connection !== "replaced";
  return (
    <main className="driver">
      <header>
        <div className="top-bar">
          <h1>
            {state.driver?.name ?? "Driver"} <span>{driverId}</span>
          </h1>
          {showConnection && <OnlineMark state={state} />}
        </div>
        {showConnection && <ConnectionBand state={state} />}
        <ConnectionMessage connection={state.connection} />
      </header>
      <Notices session={session} state={state} />
      <Content session={session} state={state} />
    </main>
  );
}

function Notices({ session, state }: ViewProps) {
  // The stone has the same words as its title then.
  const isOnStone = (text: string) => state.connection === "replaced" && text === REPLACED_TEXT;
  const notices = state.notices.filter(({ text }) => !isOnStone(text));
  return notices.map(({ id, kind, text }) => (
    <Notice
      key={id}
      kind={kind}
      role={kind === "error" ? "alert" : "status"}
      action={{ label: "Close", onPress: () => session.dismissNotice(id) }}
    >
      {withOrderNames(text)}
    </Notice>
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
      <>
        <Message title="Cannot reach the server">The page keeps trying by itself.</Message>
        <div className="dock">
          <button type="button" className="btn btn-main" onClick={session.reconnectNow}>
            Try now
          </button>
        </div>
      </>
    );
  }
  if (state.control === "none" || state.control === "requested") {
    return <TakeOverCard state={state} onTakeOver={() => session.takeOver()} />;
  }
  return <Driving session={session} state={state} />;
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stone cap="plain" title={title}>
      <p>{children}</p>
    </Stone>
  );
}

function Driving({ session, state }: ViewProps) {
  const { work } = state;
  return (
    <>
      {!state.has_position && (
        <Notice kind="error" role="alert">
          The server has no position for this driver yet, so no GPS is sent.
        </Notice>
      )}
      {state.paused && (
        <Notice kind="info" role="status">
          The simulation is paused, so your vehicle stands still.
        </Notice>
      )}
      {work.phase === "idle" && (
        <Stone cap="free" title="Waiting for an order">
          <p>{state.has_position && "You are sending GPS from this tab. "}New orders appear here.</p>
        </Stone>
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
      <ReportProblem hidden={work.phase === "offered"} onSend={(text) => session.sendVoiceNote(text)} />
      {(work.phase === "idle" || state.control === "releasing") && <Release session={session} state={state} />}
    </>
  );
}

function Release({ session, state }: ViewProps) {
  const releasing = state.control === "releasing";
  const online = state.connection === "online";
  return (
    <div className="page-actions">
      <button
        type="button"
        className="btn btn-outlined"
        disabled={releasing || !online}
        onClick={() => session.release()}
      >
        {releasing ? "Releasing…" : "Give back to the simulator"}
      </button>
      {!releasing && !online && <p className="hint">You can do this when you are online.</p>}
    </div>
  );
}
