import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import ReportProblem from "./ReportProblem";

afterEach(cleanup);

it("stays open with the text when the note could not be saved", async () => {
  render(<ReportProblem hidden={false} onSend={vi.fn().mockResolvedValue(false)} />);
  await userEvent.click(screen.getByRole("button", { name: "Report a problem" }));
  await userEvent.type(screen.getByRole("textbox"), "Flat tyre");
  await userEvent.click(screen.getByRole("button", { name: "Send note" }));
  expect(screen.getByRole("button", { name: "Close report" })).toBeTruthy();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Flat tyre");
});
