/** People read "Order 2". The data, the links and the copilot check keep the real ID, O00002 (CONTRACTS.md §0). */
const WITH_WORD = /(\border )?\bO(\d{5})\b/gi;
const LIST = /\borders ((?:O\d{5})(?:(?:, | and |, and )O\d{5})*)/gi;

export interface OrderNamePart {
  text: string;
  /** The real ID, when this piece names an order. */
  orderId?: string;
}

/** "O00002" to "Order 2". Anything that is not an order ID comes back unchanged. */
export function orderName(id: string): string {
  return /^O\d{5}$/.test(id) ? `Order ${Number(id.slice(1))}` : id;
}

/** Splits a sentence, so a page can turn the names into links. "order O00002" becomes "order 2", not "order Order 2". */
export function orderNameParts(sentence: string): OrderNamePart[] {
  const parts: OrderNamePart[] = [];
  let end = 0;
  const add = (from: number, to: number, text: string, orderId: string) => {
    if (from > end) parts.push({ text: sentence.slice(end, from) });
    parts.push({ text, orderId });
    end = to;
  };
  const lists = [...sentence.matchAll(LIST)].map((m) => [m.index, m.index + m[0].length] as const);
  for (const match of sentence.matchAll(WITH_WORD)) {
    const [whole, word = "", digits] = match;
    const inList = lists.some(([from, to]) => match.index >= from && match.index < to);
    const number = String(Number(digits));
    const text = word ? word + number : inList ? number : `Order ${number}`;
    add(match.index, match.index + whole.length, text, `O${digits}`);
  }
  if (end < sentence.length) parts.push({ text: sentence.slice(end) });
  return parts;
}

/** For server messages and other plain sentences. */
export function withOrderNames(sentence: string): string {
  return orderNameParts(sentence).map(({ text }) => text).join("");
}
