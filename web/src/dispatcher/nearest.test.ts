import { expect, test } from "vitest";
import { nearestTo } from "./nearest";

test("a click takes the nearest driver, also when another one is drawn on top", () => {
  const onTop = { id: "D0014", x: 740, y: 408 };
  const under = { id: "D0006", x: 757, y: 417 };
  expect(nearestTo({ x: 756, y: 416 }, [onTop, under])?.id).toBe("D0006");
  expect(nearestTo({ x: 741, y: 409 }, [onTop, under])?.id).toBe("D0014");
  expect(nearestTo({ x: 0, y: 0 }, [])).toBeUndefined();
});
