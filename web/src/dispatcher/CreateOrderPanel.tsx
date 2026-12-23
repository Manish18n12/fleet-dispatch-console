import { useId, useState, type FormEvent } from "react";
import type { Order } from "../contract";
import { AlertMark } from "../Shape";
import { createOrder } from "./orderApi";
import { checkDraft, timeAfter, type DraftErrors, type PointField } from "./orderForm";
import Panel from "./Panel";
import type { CreateForm } from "./useCreateForm";
import { useRequest } from "./useRequest";

const QUICK_MINUTES = [30, 45, 60];

interface Props {
  form: CreateForm;
  /** Null until the simulated time is known. */
  simNow: number | null;
  onCreated: (order: Order) => void;
  onClose: () => void;
}

export default function CreateOrderPanel({ form, simNow, onCreated, onClose }: Props) {
  const [errors, setErrors] = useState<DraftErrors>({});
  const [refusal, setRefusal] = useState<string | null>(null);
  const { working, run } = useRequest();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (simNow === null) return;
    const checked = checkDraft(form.draft, simNow);
    setErrors(checked.errors ?? {});
    setRefusal(null);
    if (!checked.body) return;
    const result = await run(() => createOrder(checked.body));
    if (result?.ok) onCreated(result.value);
    else if (result) setRefusal(result.failure.message);
  }

  return (
    <Panel title="Create order" onClose={onClose}>
      <form onSubmit={submit} noValidate>
        <PointInput field="pickup" label="Pickup" form={form} error={errors.pickup} />
        <PointInput field="dropoff" label="Drop-off" form={form} error={errors.dropoff} />
        <DeadlineInput form={form} simNow={simNow} error={errors.time} />
        <button type="submit" className="btn btn-main" disabled={working || simNow === null}>
          {working ? "Creating order…" : "Create order"}
        </button>
        {simNow === null && <p className="hint">The simulated time is not known yet, so no deadline can be set.</p>}
        {refusal && (
          <p className="problem" role="alert">
            <AlertMark />
            {refusal}
          </p>
        )}
      </form>
    </Panel>
  );
}

interface PointProps {
  field: PointField;
  label: string;
  form: CreateForm;
  error?: string;
}

function PointInput({ field, label, form, error }: PointProps) {
  const id = useId();
  const picking = form.picking === field;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="field-row">
        <input
          id={id}
          value={form.draft[field]}
          placeholder="lat, lng"
          autoComplete="off"
          aria-invalid={error !== undefined}
          aria-describedby={error && `${id}-error`}
          onChange={(event) => form.set({ [field]: event.target.value })}
        />
        <button
          type="button"
          className="btn btn-outlined"
          aria-label={`Pick ${label.toLowerCase()} on the map`}
          aria-pressed={picking}
          onClick={() => form.setPicking(picking ? null : field)}
        >
          {picking ? "Cancel" : "Pick on map"}
        </button>
      </div>
      {picking && <p className="hint">Click the map to set the {label.toLowerCase()}.</p>}
      <FieldError id={`${id}-error`} error={error} />
    </div>
  );
}

function DeadlineInput({ form, simNow, error }: { form: CreateForm; simNow: number | null; error?: string }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>Deliver by</label>
      <div className="field-row">
        <input
          id={id}
          type="time"
          value={form.draft.time}
          aria-invalid={error !== undefined}
          aria-describedby={error && `${id}-error`}
          onChange={(event) => form.set({ time: event.target.value })}
        />
        {QUICK_MINUTES.map((minutes) => (
          <button
            key={minutes}
            type="button"
            className="btn btn-outlined"
            disabled={simNow === null}
            onClick={() => simNow !== null && form.set({ time: timeAfter(simNow, minutes) })}
          >
            +{minutes} min
          </button>
        ))}
      </div>
      <FieldError id={`${id}-error`} error={error} />
    </div>
  );
}

function FieldError({ id, error }: { id: string; error?: string }) {
  if (!error) return null;
  return (
    <p id={id} className="problem">
      <AlertMark />
      {error}
    </p>
  );
}
