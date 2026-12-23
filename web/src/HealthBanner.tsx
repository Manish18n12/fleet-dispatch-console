import { useHealth } from "./useHealth";

export default function HealthBanner() {
  const health = useHealth();
  if (health.state === "loading") return <p>Checking the backend…</p>;
  if (health.state === "error") return <p role="alert">Backend problem: {health.message}</p>;
  return <p>Backend and database are up. Simulated time: {health.simNow ?? "not started"}</p>;
}
