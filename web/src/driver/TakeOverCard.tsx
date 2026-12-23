import type { SessionState } from "./session";

interface Props {
  state: SessionState;
  onTakeOver: () => void;
}

function explanation(state: SessionState): string {
  if (state.connection === "replaced") return "Another tab is driving now. This tab has stopped sending GPS.";
  if (state.driver?.controller === "human") {
    return "This driver is already taken over, maybe in another tab. Taking over here stops the other tab.";
  }
  return "The simulator is driving. When you take over, this tab sends the GPS and you answer the orders.";
}

export default function TakeOverCard({ state, onTakeOver }: Props) {
  const requested = state.control === "requested";
  const { work } = state;
  return (
    <section className="card" aria-label="Take over">
      <h2>{state.connection === "replaced" ? "Taken over in another tab" : "Take over this driver"}</h2>
      <p>{explanation(state)}</p>
      {work.phase !== "idle" && <p className="hint">Order {work.job.order_id} is with this driver now.</p>}
      <button type="button" className="btn btn-go btn-wide" disabled={requested} onClick={onTakeOver}>
        {requested ? "Taking over…" : state.connection === "replaced" ? "Take over again" : "Take over"}
      </button>
      {requested && state.connection === "offline" && (
        <p className="hint">There is no connection. It continues by itself when the server is back.</p>
      )}
    </section>
  );
}
