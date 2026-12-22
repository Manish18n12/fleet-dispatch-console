/** Web Speech API: turns speech into text in the browser. Not every browser has it. */
import { useEffect, useRef, useState } from "react";

interface RecognitionEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

/** The part of SpeechRecognition we use; TypeScript has no built-in type for it. */
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
  stop(): void;
}

type RecognitionConstructor = new () => Recognition;

const LANGUAGE = "en-IN";
const BLOCKED = "The microphone is blocked. Allow it in the browser settings, or type your note.";
const ERROR_TEXT: Record<string, string> = {
  "not-allowed": BLOCKED,
  "service-not-allowed": BLOCKED,
  "no-speech": "No speech was heard. Try again, or type your note.",
  "audio-capture": "No microphone was found. Type your note instead.",
  network: "Speech needs an internet connection. Type your note instead.",
};
const OTHER_ERROR = "Speech did not work. Type your note instead.";

function findRecognition(): RecognitionConstructor | undefined {
  const scope = window as unknown as Record<string, RecognitionConstructor | undefined>;
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

export interface Speech {
  supported: boolean;
  listening: boolean;
  error: string | null;
  /** `onText` gets everything heard since start, again each time it grows. */
  start: (onText: (heard: string) => void) => void;
  stop: () => void;
}

export function useSpeech(): Speech {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<Recognition | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  function start(onText: (heard: string) => void): void {
    const RecognitionClass = findRecognition();
    if (!RecognitionClass || active.current) return;
    const recognition = new RecognitionClass();
    recognition.lang = LANGUAGE;
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.onresult = (event) => {
      onText(Array.from(event.results, (result) => result[0].transcript.trim()).join(" "));
    };
    recognition.onerror = (event) => {
      if (event.error !== "aborted") setError(ERROR_TEXT[event.error] ?? OTHER_ERROR);
    };
    recognition.onend = () => {
      active.current = null;
      setListening(false);
    };
    setError(null);
    try {
      recognition.start();
      active.current = recognition;
      setListening(true);
    } catch {
      setError(OTHER_ERROR);
    }
  }

  return { supported: findRecognition() !== undefined, listening, error, start, stop: () => active.current?.stop() };
}
