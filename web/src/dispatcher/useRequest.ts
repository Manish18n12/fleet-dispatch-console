import { useRef, useState } from "react";

/** Runs one server call at a time, so a double click sends one request. */
export function useRequest() {
  const running = useRef(false);
  const [working, setWorking] = useState(false);

  async function run<T>(call: () => Promise<T>): Promise<T | null> {
    if (running.current) return null;
    running.current = true;
    setWorking(true);
    try {
      return await call();
    } finally {
      running.current = false;
      setWorking(false);
    }
  }

  return { working, run };
}
