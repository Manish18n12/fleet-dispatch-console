/** The whole page against the fake server, inside StrictMode as in main.tsx. */
import "./testing/browserStubs";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
  await screen.findByText(/Picked up anyway\?$/);
  await press("Yes, picked up");
  await press("Delivered");
  await screen.findByText(/Delivered anyway\?$/);
  await press("Yes, delivered");
  await screen.findByText("Waiting for an order");
  expect(screen.queryByRole("button", { name: "Delivered" })).toBeNull();
});

it("hides the problem form during an offer and keeps the typed text", async () => {
  show("D0001");
  await press("Take over");
  await screen.findByText("Waiting for an order");
  await press("Report a problem");
  await userEvent.type(await screen.findByRole("textbox"), "Flat tyre");
  server.offer("D0001");
  await button("Accept");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /report/i })).toBeNull();
  await press("Accept");
  await button("Picked up");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Flat tyre");
});

it("closes the problem form when the note is sent", async () => {
  show("D0001");
  await press("Take over");
  await press("Report a problem");
  await userEvent.type(await screen.findByRole("textbox"), "Flat tyre");
  await press("Send note");
  const report = await button("Report a problem"); // wait first: the focus moves when the form closes
  await waitFor(() => expect(document.activeElement).toBe(report));
  expect(screen.queryByRole("textbox")).toBeNull();
  await waitFor(() => {
    const notes = server.handled.filter(({ message }) => message.item.kind === "voice_note");
    expect(notes.map(({ result }) => result)).toEqual(["applied"]);
  });
});

it("says once that another tab took over, and keeps what was not sent", async () => {
  show("D0001");
  await press("Take over");
  await screen.findByText("Waiting for an order");
  server.acks = "deaf";
  await press("Report a problem");
  await userEvent.type(await screen.findByRole("textbox"), "Flat tyre");
  await press("Send note");
  await button("Report a problem");
  const otherPhone = new WebSocket(`ws://127.0.0.1:${port}/ws/driver/D0001`);
  otherPhone.onopen = () => otherPhone.send(JSON.stringify({ type: "takeover", tab_id: "other-phone" }));
  await screen.findByRole("heading", { name: "Taken over in another tab" });
  expect(await screen.findByText(/^Not confirmed by the server: note "Flat tyre"/)).toBeTruthy();
  expect(screen.getAllByText("This driver was taken over in another tab.")).toHaveLength(1); // the spoken one
});

it("offers to give the driver back only when free", async () => {
  show("D0001");
  await press("Take over");
  await button("Give back to the simulator");
  server.offer("D0001");
  await button("Accept");
  expect(screen.queryByRole("button", { name: "Give back to the simulator" })).toBeNull();
});

it("shows offline with the number of waiting updates", async () => {
  show("D0003");
  await press("Take over");
  await screen.findByText("Waiting for an order");
  await server.stop();
  expect(await screen.findByText(/Offline\. \d+ updates waiting\./, {}, { timeout: 3000 })).toBeTruthy();
  expect(screen.getByText(/^You are offline\./).getAttribute("role")).toBe("status");
  expect(screen.getByText(/updates waiting/).closest("[role=status]")).toBeNull();
});

it("shows a clear message for an unknown driver", async () => {
  show("D0099");
  expect(await screen.findByText("Driver not found")).toBeTruthy();
});
