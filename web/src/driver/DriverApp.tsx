import { useParams } from "react-router-dom";
import HealthBanner from "../HealthBanner";

export default function DriverApp() {
  const { driverId } = useParams();
  return (
    <main>
      <h1>Driver {driverId}</h1>
      <HealthBanner />
    </main>
  );
}
