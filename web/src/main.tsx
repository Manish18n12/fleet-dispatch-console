import "@fontsource-variable/overpass";
import "./theme.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import DispatcherApp from "./dispatcher/DispatcherApp";
import DriverApp from "./driver/DriverApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<DispatcherApp />} />
        <Route path="/driver/:driverId" element={<DriverApp />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
