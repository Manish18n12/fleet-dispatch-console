import type { LatLng } from "../contract";

/** The fleet works in Chennai, so times are shown in Indian time whatever the phone is set to. */
const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });

export const formatTime = (iso: string) => timeFormat.format(new Date(iso));

export const formatPoint = ({ lat, lng }: LatLng) => `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

export function distanceParts(metres: number): { value: string; unit: "m" | "km" } {
  const rounded = Math.round(metres);
  return rounded < 1000 ? { value: `${rounded}`, unit: "m" } : { value: (metres / 1000).toFixed(1), unit: "km" };
}

export function formatDistance(metres: number): string {
  const { value, unit } = distanceParts(metres);
  return `${value} ${unit}`;
}
