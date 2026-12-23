/** True when the person asked their device for less motion. Read on every use, because it can change. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}
