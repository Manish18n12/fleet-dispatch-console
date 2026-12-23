import { useCallback, useState } from "react";
import type { LatLng } from "../contract";
import { EMPTY_DRAFT, formatPoint, type Draft, type PointField } from "./orderForm";

/** Held above the panel, because a click on the map fills the fields too. */
export function useCreateForm() {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [picking, setPicking] = useState<PointField | null>(null);

  const set = useCallback((change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change })), []);

  const place = (at: LatLng) => {
    if (!picking) return;
    set({ [picking]: formatPoint(at) });
    setPicking(null);
  };

  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setPicking(null);
  };

  return { draft, set, picking, setPicking, place, reset };
}

export type CreateForm = ReturnType<typeof useCreateForm>;
