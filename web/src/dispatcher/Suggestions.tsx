import type { Suggestion, Suggestions as Answer } from "../contract";
import Notice from "../Notice";
import { withOrderNames } from "../orderName";
import type { AssignSource } from "./orderApi";
import { formatDistance, minutesOver } from "./orderLists";
import type { DriverSummary } from "./fleet";
import { useSuggestions } from "./useSuggestions";

const WHO_RANKED: Record<Answer["source"], string> = {
  llm: "Ranked by: AI",
  rule: "Ranked by: Nearest driver rule",
  rule_fallback: "AI did not answer. Ranked by nearest driver.",
};

interface Props {
  orderId: string;
  drivers: DriverSummary[];
  /** An assign or cancel call is running. */
  busy: boolean;
  /** The driver whose assignment from this list is running. */
  assigning: string | null;
  onAssign: (driverId: string, source: AssignSource) => void;
  /** The driver to ring on the map while a line is pointed at or focused. */
  onPoint: (driverId: string | null) => void;
}

export default function Suggestions({ orderId, onPoint, ...rest }: Props) {
  const { state, refresh } = useSuggestions(orderId);
  const again = () => {
    onPoint(null);
    refresh();
  };
  return (
    <section className="suggestions" aria-labelledby="suggestions-title">
      <div className="section-head">
        <h3 id="suggestions-title">Top 3 suggestions</h3>
        {state.status === "ready" && (
          <button type="button" className="btn btn-outlined" onClick={again}>
            Ask again
          </button>
        )}
      </div>
      {state.status === "loading" && (
        <p className="hint" role="status">
          Ranking drivers. This can take up to 25 seconds. You can choose another driver below now.
        </p>
      )}
      {state.status === "error" && (
        <Notice kind="error" role="alert" action={{ label: "Try again", onPress: again }}>
          No suggestions. {state.message}
        </Notice>
      )}
      {state.status === "ready" && <Ranked answer={state.value} onPoint={onPoint} {...rest} />}
    </section>
  );
}

type RankedProps = Omit<Props, "orderId"> & { answer: Answer };

function Ranked({ answer: { source, suggestions }, drivers, busy, assigning, onAssign, onPoint }: RankedProps) {
  if (suggestions.length === 0) return <p className="hint">No free driver is online.</p>;
  return (
    <>
      <p className={source === "rule_fallback" ? "problem" : "hint"}>{WHO_RANKED[source]}</p>
      <ol aria-label="Suggested drivers">
        {suggestions.slice(0, 3).map((suggestion) => {
          const id = suggestion.driver_id;
          const driver = drivers.find((candidate) => candidate.id === id);
          return (
            <li
              key={id}
              onMouseEnter={() => onPoint(id)}
              onMouseLeave={() => onPoint(null)}
              onFocus={() => onPoint(id)}
              onBlur={() => onPoint(null)}
            >
              <p className="suggestion-driver">
                {suggestion.rank}. {id} <span>{driver?.name}</span>
              </p>
              <button
                type="button"
                className="btn btn-outlined"
                aria-label={`Assign to ${id}, suggestion ${suggestion.rank}`}
                disabled={busy || driver?.activity !== "free"}
                onClick={() => onAssign(id, source === "llm" ? "ai" : "rule")}
              >
                {assigning === id ? "Assigning…" : "Assign"}
              </button>
              <p className="suggestion-numbers">{numbers(suggestion)}</p>
              <p className="suggestion-reason">{withOrderNames(suggestion.reason)}</p>
              {driver?.activity !== "free" && <p className="suggestion-reason hint">{id} is not free and online now.</p>}
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** "6.5 min to pickup, 2.1 km, 22 spare". A started minute of lateness counts, as in the order list. */
function numbers({ eta_to_pickup_min, distance_to_pickup_m, deadline_slack_min }: Suggestion): string {
  const slack =
    deadline_slack_min < 0 ? `${minutesOver(-deadline_slack_min * 60_000)} late` : `${Math.floor(deadline_slack_min)} spare`;
  return `${Math.round(eta_to_pickup_min * 10) / 10} min to pickup, ${formatDistance(distance_to_pickup_m)}, ${slack}`;
}
