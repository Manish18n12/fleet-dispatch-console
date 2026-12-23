import { expect, test } from "vitest";
import { orderName, orderNameParts, withOrderNames } from "./orderName";

test.each([
  ["O00002", "Order 2"],
  ["O12345", "Order 12345"],
  ["D0007", "D0007"],
  ["I00001", "I00001"],
])("%s is read as %s", (id, name) => expect(orderName(id)).toBe(name));

test.each([
  ["There is no order O00002.", "There is no order 2."],
  ["Order O00012 is not waiting for a driver any more.", "Order 12 is not waiting for a driver any more."],
  ["D0007 (O00012, 4 min late)", "D0007 (Order 12, 4 min late)"],
  ["Orders O00002, O00003 and O00010 are late.", "Orders 2, 3 and 10 are late."],
  ["No order is late.", "No order is late."],
  ["O123 and XO00002 are not order IDs.", "O123 and XO00002 are not order IDs."],
])("%s", (sentence, read) => expect(withOrderNames(sentence)).toBe(read));

test("each part keeps the real ID, so it can be a link", () => {
  expect(orderNameParts("D0007 has O00012.")).toEqual([
    { text: "D0007 has " },
    { text: "Order 12", orderId: "O00012" },
    { text: "." },
  ]);
});
