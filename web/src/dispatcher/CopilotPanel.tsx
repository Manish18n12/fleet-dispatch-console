import { useEffect, useRef, type FormEvent } from "react";
import type { Order } from "../contract";
import { AlertMark } from "../Shape";
import { answerParts, toolWords } from "./answerParts";
import type { DriverSummary } from "./fleet";
import Panel from "./Panel";
import { formatSimTime } from "./simClock";
import { MAX_QUESTION, type Copilot, type Exchange } from "./useCopilot";

const EXAMPLES = [
  "Which drivers in North Zone will miss their deadline?",
  "How many drivers are free in each zone?",
  "Which orders will be late?",
];

interface Props {
  copilot: Copilot;
  drivers: DriverSummary[];
  orders: Order[];
  zoneNames: ReadonlyMap<string, string>;
  onOpenDriver: (driverId: string) => void;
  onOpenOrder: (orderId: string) => void;
  onClose: () => void;
}

export default function CopilotPanel({ copilot, onClose, ...rest }: Props) {
  const { history, asking, ask } = copilot;
  const end = useRef<HTMLDivElement>(null);
  // The newest words are at the bottom, next to the input.
  // A block, not an expression: Chrome returns a promise from scrolling, and React would call it as the cleanup.
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [history.length, asking]);

  return (
    <Panel title="Copilot" onClose={onClose} footer={<Ask copilot={copilot} />}>
      {history.length === 0 && !asking && (
        <div className="examples">
          <p className="hint">Ask about drivers, orders and zones. Answers come from live data. For example:</p>
          {EXAMPLES.map((question) => (
            <button key={question} type="button" className="btn btn-outlined" onClick={() => void ask(question)}>
              {question}
            </button>
          ))}
        </div>
      )}
      <div className="answers" role="log" aria-label="Answers">
        {history.map((exchange, index) => (
          <Answer key={index} exchange={exchange} {...rest} />
        ))}
        {asking && (
          <div className="exchange">
            <p className="question">{asking}</p>
            <p className="hint">Asking… this can take up to 40 seconds.</p>
          </div>
        )}
      </div>
      <div ref={end} />
    </Panel>
  );
}

type AnswerProps = Omit<Props, "copilot" | "onClose"> & { exchange: Exchange };

function Answer({ exchange: { question, reply }, drivers, orders, zoneNames, onOpenDriver, onOpenOrder }: AnswerProps) {
  const parts = answerParts(reply, new Set(drivers.map(({ id }) => id)), new Set(orders.map(({ id }) => id)));
  return (
    <div className="exchange">
      <p className="question">{question}</p>
      {reply.source === "rule_fallback" && (
        <p className="problem">The AI was not available. A simple rule answered.</p>
      )}
      <p className="answer">
        {parts.map(({ text, opens }, index) =>
          opens ? (
            <button
              key={index}
              type="button"
              className="link-btn"
              onClick={() => (opens.kind === "driver" ? onOpenDriver : onOpenOrder)(opens.id)}
            >
              {text}
            </button>
          ) : (
            text
          ),
        )}
      </p>
      <p className="hint">{provenance(reply, zoneNames)}</p>
    </div>
  );
}

/** Never says "live data" when nothing was looked up, or when the answer was refused. */
function provenance({ source, sim_now, tool_calls }: Exchange["reply"], zoneNames: ReadonlyMap<string, string>): string {
  const ms = Date.parse(sim_now);
  const at = Number.isNaN(ms) ? "–" : formatSimTime(ms);
  const looked = tool_calls.map((call) => toolWords(call, zoneNames)).join(", ");
  if (source === "rejected") return `Asked at ${at}.${looked && ` Looked up: ${looked}.`}`;
  return looked ? `From live data at ${at}. Looked up: ${looked}.` : `At ${at}. No live data was looked up.`;
}

function Ask({ copilot: { draft, setDraft, asking, problem, ask } }: { copilot: Copilot }) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void ask(draft);
  };
  return (
    <form className="ask" onSubmit={submit}>
      {problem && (
        <p className="problem" role="alert">
          <AlertMark />
          {problem}
        </p>
      )}
      <label htmlFor="copilot-question">Your question</label>
      <div className="field-row">
        <input
          id="copilot-question"
          value={draft}
          maxLength={MAX_QUESTION}
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="submit" className="btn btn-main" disabled={asking !== null}>
          {asking ? "Asking…" : "Ask"}
        </button>
      </div>
    </form>
  );
}
