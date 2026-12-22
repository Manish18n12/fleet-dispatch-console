import { useState, type FormEvent } from "react";
import { MAX_NOTE_LENGTH } from "./protocol";
import { useSpeech } from "./useSpeech";

interface Props {
  /** Resolves to true once the note is safely queued. */
  onSend: (text: string) => Promise<boolean>;
}

export default function VoiceNote({ onSend }: Props) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const speech = useSpeech();
  const canSend = text.trim().length > 0 && !sending && !speech.listening;

  function toggleSpeech(): void {
    if (speech.listening) {
      speech.stop();
      return;
    }
    const before = text.trim();
    speech.start((heard) => setText([before, heard].filter(Boolean).join(" ").slice(0, MAX_NOTE_LENGTH)));
  }

  async function send(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSend) return;
    setSending(true);
    if (await onSend(text)) setText("");
    setSending(false);
  }

  return (
    <form className="card" aria-label="Voice note" onSubmit={send}>
      <h2>Report a problem</h2>
      {speech.supported ? (
        <button type="button" className="btn btn-plain btn-wide" aria-pressed={speech.listening} onClick={toggleSpeech}>
          {speech.listening ? "Stop listening" : "Speak a note"}
        </button>
      ) : (
        <p className="hint">This browser cannot turn speech into text. Type your note instead.</p>
      )}
      {speech.error && (
        <p className="problem" role="alert">
          {speech.error}
        </p>
      )}
      <label htmlFor="note-text">{speech.listening ? "Listening…" : "Check the text before you send it"}</label>
      <textarea
        id="note-text"
        rows={3}
        maxLength={MAX_NOTE_LENGTH}
        placeholder="Stuck in traffic near Anna Salai, about 15 minutes"
        value={text}
        readOnly={speech.listening}
        onChange={(event) => setText(event.target.value)}
      />
      <p className="count">
        {text.length} / {MAX_NOTE_LENGTH}
      </p>
      <button type="submit" className="btn btn-dark btn-wide" disabled={!canSend}>
        Send note
      </button>
    </form>
  );
}
