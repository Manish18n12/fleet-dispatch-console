import type { SessionState } from "./session";

/** One or two items are always on their way while GPS is running; more than that is worth showing. */
const NORMAL_IN_FLIGHT = 2;

const updates = (count: number) => `${count} ${count === 1 ? "update" : "updates"}`;

export default function ConnectionBar({ state }: { state: SessionState }) {
  const { connection, waiting, waiting_steps } = state;
  if (connection === "online") {
    const syncing = waiting > NORMAL_IN_FLIGHT;
    return (
      <p className={syncing ? "link link-busy" : "link link-on"} role="status">
        {syncing ? `Online. Sending ${updates(waiting)}…` : "Online"}
      </p>
    );
  }
  if (connection === "offline") {
    return (
      <div className="link link-off" role="status">
        <strong>Offline. {waiting === 0 ? "Nothing is waiting." : `${updates(waiting)} waiting.`}</strong>
        <span>
          {waiting_steps > 0 && `${waiting_steps} ${waiting_steps === 1 ? "is" : "are"} not GPS. `}
          {waiting > 0 ? "Saved on this device, sent in order when you are back." : "Trying to reconnect…"}
        </span>
      </div>
    );
  }
  return (
    <p className="link link-busy" role="status">
      Connecting…
    </p>
  );
}
