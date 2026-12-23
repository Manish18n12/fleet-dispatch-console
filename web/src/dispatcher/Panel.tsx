import { useEffect, useId, useRef, type ReactNode } from "react";

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Stays under the scrolling body. */
  footer?: ReactNode;
}

/** The right panel. Focus moves into it, and goes back to where it came from when it closes. */
export default function Panel({ title, onClose, children, footer }: Props) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // StrictMode runs this twice; the second time focus is already on the heading, which opened nothing.
    if (document.activeElement !== heading.current) opener.current = document.activeElement as HTMLElement | null;
    heading.current?.focus();
    return () => returnFocus(opener.current);
  }, []);

  return (
    <section className="panel" aria-labelledby={titleId}>
      <div className="panel-head">
        <h2 id={titleId} ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <button type="button" className="btn btn-outlined" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="panel-body">{children}</div>
      {footer && <div className="panel-foot">{footer}</div>}
    </section>
  );
}

/** Only when focus was lost with the panel. A click elsewhere has already chosen where it goes. */
function returnFocus(opener: HTMLElement | null): void {
  if (document.activeElement !== document.body) return;
  const usable = opener?.isConnected && opener !== document.body;
  (usable ? opener : document.querySelector<HTMLElement>("[data-create-order]"))?.focus();
}
