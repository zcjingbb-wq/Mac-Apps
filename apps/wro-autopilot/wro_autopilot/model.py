"""Data exchanged by perception, vehicle supervision, and the hardware link."""

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class CourseLine:
    color: str
    distance_m: float
    confidence: float


@dataclass(frozen=True, slots=True)
class TrafficSign:
    color: str
    x_m: float
    z_m: float
    radius_m: float
    confidence: float


@dataclass(frozen=True, slots=True)
class ParkingSlot:
    x_m: float
    z_m: float
    depth_m: float
    width_m: float
    confidence: float


@dataclass(frozen=True, slots=True)
class Observation:
    timestamp: float
    center_error_m: float
    heading_error_rad: float
    lane_confidence: float
    left_bound_m: float
    right_bound_m: float
    markings: tuple[CourseLine, ...] = ()
    signs: tuple[TrafficSign, ...] = ()
    parking: ParkingSlot | None = None


@dataclass(frozen=True, slots=True)
class Telemetry:
    sequence: int
    uptime_ms: int
    wheel_ticks: int
    state: int
    reason: int
    ack: int
    rear_mm: int
    timestamp: float


@dataclass(frozen=True, slots=True)
class Drive:
    speed: int = 0
    steering: int = 0
    stop: bool = False
