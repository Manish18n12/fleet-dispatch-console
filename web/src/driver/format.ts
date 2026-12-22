import type { LatLng } from "../contract";

/** The fleet works in Chennai, so times are shown in Indian time whatever the phone is set to. */
const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });

export const formatTime = (iso: string) => timeFormat.format(new Date(iso));

export const formatPoint = ({ lat, lng }: LatLng) => `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

export function formatDistance(metres: number): string {
  return metres < 1000 ? `${Math.round(metres)} m` : `${(metres / 1000).toFixed(1)} km`;
}
