import { useEffect, useRef, useState } from "react";
import VoiceNote from "./VoiceNote";

interface Props {
  /** True during an offer, when nothing may draw attention away from it. Typed text is kept. */
  hidden: boolean;
  onSend: (text: string) => Promise<boolean>;
}

export default function ReportProblem({ hidden, onSend }: Props) {
  const [open, setOpen] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // The form opens below the button, where the dock can cover it.
  useEffect(() => {
    if (open) area.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);

  async function send(text: string): Promise<boolean> {
    const sent = await onSend(text);
    if (sent) {
      setOpen(false);
      button.current?.focus({ preventScroll: true }); // the button that had the focus is hidden now
    }
    return sent;
  }

  return (
    <div ref={area} className="page-actions" hidden={hidden}>
      <button ref={button} type="button" className="btn btn-outlined" onClick={() => setOpen(!open)}>
        {open ? "Close report" : "Report a problem"}
      </button>
      <div hidden={!open}>
        <VoiceNote onSend={send} visible={open && !hidden} />
      </div>
    </div>
  );
}
