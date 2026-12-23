"""Pydantic models for untrusted input: REST bodies and WebSocket messages (CONTRACTS.md sections 2 and 4)."""

from datetime import datetime, timezone
from typing import Annotated, Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_validator

DriverId = Annotated[str, Field(pattern=r"^D[0-9]{4,5}$")]
OrderId = Annotated[str, Field(pattern=r"^O[0-9]{5}$")]
Accuracy = Annotated[float, Field(ge=0, le=100_000, allow_inf_nan=False)]
Distance = Annotated[float, Field(ge=0, le=1_000_000, allow_inf_nan=False)]
Lat = Annotated[float, Field(ge=-90, le=90, allow_inf_nan=False)]
Lng = Annotated[float, Field(ge=-180, le=180, allow_inf_nan=False)]
Speed = Annotated[float, Field(gt=0, le=1000, allow_inf_nan=False)]
# A wild date (year 1, year 9999) would overflow in later date sums.
SimTime = Annotated[
    AwareDatetime, Field(ge=datetime(2000, 1, 1, tzinfo=timezone.utc), lt=datetime(2100, 1, 1, tzinfo=timezone.utc))
]
Seed = Annotated[int, Field(ge=-(2**31), lt=2**31)]  # fits the integer column

# Text a person wrote. Postgres can't store the character NUL, so it is refused here, not in the database.
NO_NUL = r"^[^\x00]*$"
NoteText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000, pattern=NO_NUL)]
QuestionText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500, pattern=NO_NUL)]


class DriverStart(BaseModel):
    id: DriverId
    name: str = Field(min_length=1, max_length=100)
    lat: Lat
    lng: Lng


class ResetRequest(BaseModel):
    scenario: str = Field(min_length=1, max_length=100)
    seed: Seed
    start: SimTime
    speed: Speed
    drivers: list[DriverStart] = Field(min_length=1, max_length=20_000)

    @field_validator("drivers")
    @classmethod
    def ids_are_unique(cls, drivers: list[DriverStart]) -> list[DriverStart]:
        if len({d.id for d in drivers}) != len(drivers):
            raise ValueError("every driver id must be different")
        return drivers


class LatLng(BaseModel):
    lat: Lat
    lng: Lng


class OrderCreate(BaseModel):
    pickup: LatLng
    dropoff: LatLng
    deadline: SimTime
    scenario_ref: str | None = Field(default=None, min_length=1, max_length=100, pattern=r"^[\w.-]+$")


class AssignRequest(BaseModel):
    driver_id: DriverId
    source: Literal["manual", "ai", "rule"]


class DriverStep(BaseModel):
    """Accept, reject or pickup."""

    driver_id: DriverId
    sim_ts: SimTime


class DeliverRequest(DriverStep):
    distance_m: Distance


class SuggestionsRequest(BaseModel):
    mode: Literal["ai", "rule"]


class IncidentRequest(BaseModel):
    driver_id: DriverId
    text: NoteText
    sim_ts: SimTime


class CopilotRequest(BaseModel):
    question: QuestionText


class ClockMessage(BaseModel):
    type: Literal["clock"]
    sim_now: SimTime
    speed: Speed
    paused: bool
    scenario: str = Field(max_length=100)
    seed: Seed


class GpsPoint(BaseModel):
    driver_id: DriverId
    lat: Lat
    lng: Lng
    accuracy_m: Accuracy


class GpsBatch(BaseModel):
    """`points` stays unchecked here: each one is checked alone, so one bad point can't sink the batch."""

    type: Literal["gps_batch"]
    sim_ts: SimTime
    sent_at: int = Field(ge=0, lt=2**53)
    points: list[Any] = Field(max_length=100_000)


class LineString(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["LineString"]
    coordinates: list[tuple[Lng, Lat]] = Field(min_length=2, max_length=10_000)


class RouteMessage(BaseModel):
    type: Literal["route"]
    driver_id: DriverId
    line: LineString
    purpose: Literal["to_pickup", "to_dropoff", "wander"]


# --- /ws/driver (section 4.3) ---------------------------------------------------------------------


class TakeoverMessage(BaseModel):
    type: Literal["takeover"]
    tab_id: str = Field(min_length=1, max_length=100)


class GpsItem(LatLng):
    kind: Literal["gps"]
    accuracy_m: Accuracy


class StepItem(BaseModel):
    kind: Literal["accept", "reject", "picked_up"]
    order_id: OrderId


class DeliveredItem(BaseModel):
    kind: Literal["delivered"]
    order_id: OrderId
    distance_m: Distance


class VoiceNoteItem(BaseModel):
    kind: Literal["voice_note"]
    text: NoteText


QueuedItem = Annotated[GpsItem | StepItem | DeliveredItem | VoiceNoteItem, Field(discriminator="kind")]


class QueuedMessage(BaseModel):
    """`item` is checked on its own, so a bad one can be answered with its number."""

    type: Literal["queued"]
    seq: int = Field(ge=1, lt=2**53)
    sent_at: int = Field(ge=0, lt=2**53)
    sim_ts: SimTime
    backlog: bool
    item: Any
