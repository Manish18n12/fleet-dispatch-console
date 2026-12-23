import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import VoiceNote from "./VoiceNote";

class FakeRecognition {
  static last: FakeRecognition;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  abort = vi.fn();
  stop = () => this.onend?.();
  constructor() {
    FakeRecognition.last = this;
  }
}

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");
const sendButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send note" });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("works by typing when the browser has no speech recognition", async () => {
  const onSend = vi.fn().mockResolvedValue(true);
  render(<VoiceNote onSend={onSend} />);
  expect(screen.getByText(/cannot turn speech into text/)).toBeTruthy();
  expect(sendButton().disabled).toBe(true);
  await userEvent.type(box(), "Flat tyre");
  await userEvent.click(sendButton());
  expect(onSend).toHaveBeenCalledWith("Flat tyre");
  expect(box().value).toBe("");
});

it("puts speech in the box so it can be edited before sending", async () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  const onSend = vi.fn().mockResolvedValue(true);
  render(<VoiceNote onSend={onSend} />);
  fireEvent.click(screen.getByRole("button", { name: "Speak a note" }));
  act(() => FakeRecognition.last.onresult?.({ results: [[{ transcript: "stuck in" }], [{ transcript: " traffic" }]] }));
  expect(box().value).toBe("stuck in traffic");
  fireEvent.click(screen.getByRole("button", { name: "Stop listening" }));
  await userEvent.type(box(), " on Anna Salai");
  await userEvent.click(sendButton());
  expect(onSend).toHaveBeenCalledWith("stuck in traffic on Anna Salai");
});

it.each([
  ["not-allowed", /microphone is blocked/],
  ["no-speech", /No speech was heard/],
])("explains the error %s and still lets the driver type", (error, text) => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  render(<VoiceNote onSend={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Speak a note" }));
  act(() => {
    FakeRecognition.last.onerror?.({ error });
    FakeRecognition.last.onend?.();
  });
  expect(screen.getByRole("alert").textContent).toMatch(text);
  fireEvent.change(box(), { target: { value: "typed" } });
  expect(sendButton().disabled).toBe(false);
});

it("keeps the text when the note could not be saved", async () => {
  render(<VoiceNote onSend={vi.fn().mockResolvedValue(false)} />);
  await userEvent.type(box(), "Flat tyre");
  await userEvent.click(sendButton());
  expect(box().value).toBe("Flat tyre");
});

it("stops listening when it is hidden, and keeps the text", () => {
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  const onSend = vi.fn();
  const { rerender } = render(<VoiceNote onSend={onSend} />);
  fireEvent.click(screen.getByRole("button", { name: "Speak a note" }));
  act(() => FakeRecognition.last.onresult?.({ results: [[{ transcript: "flat tyre" }]] }));
  rerender(<VoiceNote onSend={onSend} visible={false} />);
  expect(screen.getByRole("button", { name: "Speak a note" })).toBeTruthy();
  expect(box().value).toBe("flat tyre");
});
