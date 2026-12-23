import { REPLACED_TEXT, type Connection, type SessionState } from "./session";

/** One or two items are always on their way while GPS is running; more than that is worth showing. */
const NORMAL_IN_FLIGHT = 2;

const updates = (count: number) => `${count} ${count === 1 ? "update" : "updates"}`;
const steps = (count: number) => `${count} ${count === 1 ? "step or note" : "steps or notes"} not sent yet. `;

/** Online and nothing left to send: one word in the top bar is enough. Every other state gets a band. */
function isQuiet({ connection, waiting }: SessionState): boolean {
  return connection === "online" && waiting <= NORMAL_IN_FLIGHT;
}

const SPOKEN: Partial<Record<Connection, string>> = {
  loading: "Connecting.",
  online: "You are online.",
  offline: "You are offline. The page reconnects by itself.",
  replaced: REPLACED_TEXT,
};

/** Says a change of connection once. The visible texts hold a count that grows with every GPS point. */
export function ConnectionMessage({ connection }: { connection: Connection }) {
  return (
    <p className="live-message" role="status">
      {SPOKEN[connection]}
    </p>
  );
}

export function OnlineMark({ state }: { state: SessionState }) {
  if (!isQuiet(state)) return null;
  return (
    <p className="online">
      <i className="road-line" />
      Online
    </p>
  );
}

export function ConnectionBand({ state }: { state: SessionState }) {
  if (isQuiet(state)) return null;
  const { connection, waiting, waiting_steps } = state;
  if (connection !== "offline") {
    return (
      <p className="band">
        <i className={connection === "online" ? "road-line" : "road-line road-line-broken"} />
        {connection === "online" ? `Online. Sending ${updates(waiting)}…` : "Connecting…"}
      </p>
    );
  }
  return (
    <div className="band band-offline">
      <i className="road-line road-line-broken" />
      <div>
        <strong>Offline. {waiting === 0 ? "Nothing is waiting." : `${updates(waiting)} waiting.`}</strong>
        <p className="hint">
          {waiting_steps > 0 && steps(waiting_steps)}
          {waiting > 0 ? "Saved on this device, sent in order when you are back." : "Trying to reconnect…"}
        </p>
      </div>
    </div>
  );
}
