import { useEffect, useState, type FormEvent } from "react";
import Notice from "../Notice";
import { MAX_NOTE_LENGTH } from "./protocol";
import { useSpeech } from "./useSpeech";

interface Props {
  /** Resolves to true once the note is safely queued. */
  onSend: (text: string) => Promise<boolean>;
  /** The form stays mounted while hidden, so typed text is not lost. */
  visible?: boolean;
}

export default function VoiceNote({ onSend, visible = true }: Props) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const speech = useSpeech();
  const canSend = text.trim().length > 0 && !sending && !speech.listening;

  useEffect(() => {
    if (!visible) speech.stop(); // never listen without showing it
  }, [visible]);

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
    <form className="note" aria-label="Voice note" onSubmit={send}>
      {speech.supported ? (
        <button
          type="button"
          className={`btn ${speech.listening ? "btn-main" : "btn-outlined"}`}
          aria-pressed={speech.listening}
          onClick={toggleSpeech}
        >
          {speech.listening ? "Stop listening" : "Speak a note"}
        </button>
      ) : (
        <p className="hint">This browser cannot turn speech into text. Type your note instead.</p>
      )}
      {speech.error && (
        <Notice kind="error" role="alert">
          {speech.error}
        </Notice>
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
      <p className="hint count">
        {text.length} / {MAX_NOTE_LENGTH}
      </p>
      <button type="submit" className="btn btn-main" disabled={!canSend}>
        Send note
      </button>
    </form>
  );
}
