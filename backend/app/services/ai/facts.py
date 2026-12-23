"""What one copilot turn's tools returned: the only IDs, names, numbers and times an answer may use."""

import math
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

ID_KEYS = {"id", "driver_id", "order_id", "current_order_id"}
# Which result fields count as data about a topic. An empty "orders" list is data too: nobody is late.
TOPIC_KEYS = {
    "driver": {"drivers", "online"},
    "order": {"orders", "current_order_id", "deadline"},
    "late": {"orders", "deadline"},
}


@dataclass
class Facts:
    zones: dict[str, str]  # every real zone, ID to name
    sim_now: str | None = None
    ids: set[str] = field(default_factory=set)
    names: dict[str, str] = field(default_factory=dict)  # driver ID to name
    topics: set[str] = field(default_factory=set)
    counts: set[float] = field(default_factory=set)
    minutes: set[float] = field(default_factory=set)
    times: set[str] = field(default_factory=set)
    places: set[str] = field(default_factory=set)  # road names of pickups and drop-offs
    states: dict[str, str] = field(default_factory=dict)  # driver ID to free, offered, busy or offline
    late_zones: set[str] = field(default_factory=set)  # zones with an order that will be late
    late_checked: set[str] = field(default_factory=set)  # zones whose late orders were read
    late: dict[str, bool] = field(default_factory=dict)  # order ID, or driver ID with a late order
    order_status: dict[str, str] = field(default_factory=dict)
    order_driver: dict[str, str | None] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self._add_time(self.sim_now)

    def add(self, data: Any) -> None:
        """IDs come from the ID fields only. Free text and tool arguments never make an ID real."""
        if isinstance(data, list):
            self.counts.add(len(data))
            self._count_zones([row for row in data if "drivers" in row and "orders" in row])
            for item in data:
                self.add(item)
        if not isinstance(data, dict):
            return
        self.topics |= {topic for topic, keys in TOPIC_KEYS.items() if keys & data.keys()}
        self.ids |= {value for key, value in data.items() if key in ID_KEYS and isinstance(value, str)}
        if "name" in data and "id" in data:
            self.names[data["id"]] = data["name"]
        self._add_values(data)
        self._add_statements(data)
        for value in data.values():
            self.add(value)

    def _add_values(self, data: dict[str, Any]) -> None:
        for key, value in data.items():
            self._add_time(value)
            if key.endswith("_min") and value is not None:
                self._add_minutes(value)
        if "total" in data:
            self.counts |= {data["total"], data["shown"]}
            if data["total"] == data["shown"]:  # part of a list can't tell how many there are of a kind
                self._count_rows(data.get("drivers") or data.get("orders") or [])
        if "current_order" in data:
            self.counts.add(1 if data["current_order"] else 0)
        moments = [datetime.fromisoformat(t) for t in (self.sim_now, data.get("eta"), data.get("deadline")) if t]
        for first in moments:  # "arrives in 20 min", "8 min of slack"
            for second in moments:
                self._add_minutes((second - first).total_seconds() / 60)

    def _add_statements(self, data: dict[str, Any]) -> None:
        """What a sentence without any ID or number can still get wrong: who is free, and that nobody is late."""
        self.places |= {data[key] for key in ("pickup_label", "dropoff_label") if data.get(key)}
        if "online" in data and "id" in data:
            self.states[data["id"]] = data["status"] if data["online"] else "offline"
        if data.get("current_order_id"):
            self.order_driver[data["current_order_id"]] = data["id"]
        if "at_risk" in data and "driver_id" in data:  # one order
            self.order_driver[data["id"]], self.order_status[data["id"]] = data["driver_id"], data["status"]
            self.late[data["id"]] = data["at_risk"] or _delivered_late(data)
        if "orders" in data and "total" in data:  # orders_at_risk; without a zone it covers all of them
            asked = data.get("zone_id")
            self.late_checked |= {asked} if asked else set(self.zones)
            if data["total"]:
                self.late_zones |= {asked} if asked else set()
                for row in data["orders"]:
                    self.order_driver[row["order_id"]] = row["driver_id"]
                    self.late |= {i: True for i in (row["order_id"], row["driver_id"]) if i}
                    self.late_zones |= {row.get("zone_id"), row.get("driver_zone_id")} - {None}
        if isinstance(data.get("orders"), dict):  # a zone summary
            self.late_checked.add(data["zone_id"])
            if data["orders"]["at_risk"]:
                self.late_zones.add(data["zone_id"])

    def _count_rows(self, rows: list[dict[str, Any]]) -> None:
        """Counts an honest answer can make itself: rows per status, per zone, with or without a driver."""
        self.counts.add(0)
        for key in ("status", "online", "zone_id"):
            self.counts |= set(Counter(row.get(key) for row in rows).values())
        for key in ("driver_id", "current_order_id"):
            values = [row.get(key) for row in rows]
            self.counts |= {len(set(values) - {None}), values.count(None)}

    def _count_zones(self, zones: list[dict[str, Any]]) -> None:
        """Every number of the zone summary, the obvious sums inside a zone, and each of them over all zones."""
        rows = []
        for zone in zones:
            drivers, orders = zone["drivers"], zone["orders"]
            active = orders["assigned"] + orders["picked_up"]
            total = sum(drivers.values())
            rows.append([*drivers.values(), *orders.values(), active, active + orders["created"],
                         total, total - drivers["offline"]])
        self.counts |= {number for row in rows for number in row} | {sum(column) for column in zip(*rows)}

    def _add_minutes(self, value: float) -> None:
        self.minutes |= {abs(value), abs(math.floor(value)), abs(math.ceil(value))}

    def _add_time(self, value: Any) -> None:
        """An ISO time may be written as 14:05 or 2:05 pm."""
        if isinstance(value, str) and value[10:11] == "T" and value[13:14] == ":":
            hour, minute = int(value[11:13]), value[14:16]
            self.times |= {f"{hour:02}:{minute}", f"{hour % 12 or 12}:{minute}{'pm' if hour >= 12 else 'am'}"}


def _delivered_late(order: dict[str, Any]) -> bool:
    """A delivered order is never "at risk", but it can still have come after its deadline."""
    delivered = order.get("delivered_sim")
    return bool(delivered) and datetime.fromisoformat(delivered) > datetime.fromisoformat(order["deadline"])
