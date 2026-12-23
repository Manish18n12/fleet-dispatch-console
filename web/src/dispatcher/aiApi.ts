import type { CopilotAnswer, Suggestions } from "../contract";
import { post, type Result } from "./orderApi";

/** The server may spend 25 s on the AI for suggestions, and longer for a question with several tool calls. */
export const SUGGEST_TIMEOUT_MS = 35_000;
export const ASK_TIMEOUT_MS = 45_000;

export async function fetchSuggestions(orderId: string, signal: AbortSignal): Promise<Result<Suggestions>> {
  const url = `/api/orders/${encodeURIComponent(orderId)}/suggestions`;
  const result = await post<Suggestions>(url, { mode: "ai" }, { signal, noAnswer: "The server did not answer." });
  return checked(result, ({ suggestions }) => Array.isArray(suggestions));
}

export async function askCopilot(question: string): Promise<Result<CopilotAnswer>> {
  const result = await post<CopilotAnswer>(
    "/api/copilot",
    { question },
    { signal: AbortSignal.timeout(ASK_TIMEOUT_MS), noAnswer: "The server did not answer. Your question is still here." },
  );
  return checked(
    result,
    ({ answer, ids, tool_calls }) =>
      typeof answer === "string" && Array.isArray(ids?.drivers) && Array.isArray(ids?.orders) && Array.isArray(tool_calls),
  );
}

/** An answer in the wrong shape is a failure to show, not a reason for a blank page. */
function checked<T>(result: Result<T>, readable: (value: T) => boolean): Result<T> {
  if (!result.ok || readable(result.value)) return result;
  return { ok: false, failure: { code: "bad_answer", message: "The server sent an answer this page cannot read." } };
}
