/** The whole page against the fake server, inside StrictMode as in main.tsx. */
import "./testing/browserStubs";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it } from "vitest";
import DriverApp from "./DriverApp";
import { FakeServer } from "./testing/fakeServer";

let server: FakeServer;
let port: number;

beforeEach(async () => {
  server = new FakeServer();
  port = await server.start();
});
afterEach(async () => {
  cleanup();
  await server.stop();
});

function show(driverId: string) {
  const options = { httpBase: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}`, tickMs: 50, firstRetryMs: 30 };
  render(
    <StrictMode>
      <MemoryRouter initialEntries={[`/driver/${driverId}`]}>
        <Routes>
          <Route path="/driver/:driverId" element={<DriverApp options={options} />} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  );
}
const button = (name: string) => screen.findByRole("button", { name }, { timeout: 3000 });
const press = async (name: string) => userEvent.click(await button(name));

it("takes over once and shows only the buttons that fit each step", async () => {
  show("D0002");
  await press("Take over");
  await screen.findByText("Waiting for an order");
  expect(server.controls).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();

  server.offer("D0002");
  await button("Reject");
  expect(screen.queryByRole("button", { name: "Picked up" })).toBeNull();
  await press("Accept");
  await button("Picked up");
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Delivered" })).toBeNull();
  await press("Picked up");
  await press("Delivered");
  await screen.findByText("Waiting for an order");
  expect(screen.queryByRole("button", { name: "Delivered" })).toBeNull();
});

it("shows offline with the number of waiting updates", async () => {
  show("D0003");
  await press("Take over");
  await screen.findByText("Waiting for an order");
  await server.stop();
  expect(await screen.findByText(/Offline\. \d+ updates waiting\./, {}, { timeout: 3000 })).toBeTruthy();
});

it("shows a clear message for an unknown driver", async () => {
  show("D0099");
  expect(await screen.findByText("Driver not found")).toBeTruthy();
});
