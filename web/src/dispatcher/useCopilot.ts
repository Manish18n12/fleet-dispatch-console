import { useState } from "react";
import type { CopilotAnswer } from "../contract";
import { askCopilot } from "./aiApi";
import { useRequest } from "./useRequest";

export const MAX_QUESTION = 500;

export interface Exchange {
  question: string;
  reply: CopilotAnswer;
}

/** Lives in the page, not in the panel, so closing the panel loses neither an answer nor a typed question. */
export function useCopilot() {
  const [history, setHistory] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { run } = useRequest();

  async function ask(typed: string) {
    const question = typed.trim();
    if (!question) return setProblem("Type a question first.");
    await run(async () => {
      setProblem(null);
      setAsking(question);
      const result = await askCopilot(question);
      setAsking(null);
      if (!result.ok) return setProblem(result.failure.message);
      setHistory((previous) => [...previous, { question, reply: result.value }]);
      // A new question typed while waiting stays.
      setDraft((current) => (current.trim() === question ? "" : current));
    });
  }

  return { history, draft, setDraft, asking, problem, ask };
}

export type Copilot = ReturnType<typeof useCopilot>;
