"""Deterministic control and safety supervision, independent of Linux and camera APIs."""

from concurrent.futures import Executor, Future
from dataclasses import dataclass
from math import atan, cos, isfinite, sin, tan

from .model import Drive, Observation, ParkingSlot, Telemetry
from .parking import BayGeometry, Maneuver, Pose, plan_parking


def clamp(value: float, low: float, high: float) -> float:
    return min(high, max(low, value))


@dataclass(frozen=True, slots=True)
class Settings:
    challenge: str = "auto"
    wheelbase_m: float = 0.16
    max_steer_rad: float = 0.50
    meters_per_tick: float = 0.005
    vehicle_width_m: float = 0.125
    vehicle_length_m: float = 0.20
    rear_overhang_m: float = 0.042
    lookahead_m: float = 0.31
    cruise: int = 350
    curve: int = 220
    obstacle: int = 190
    park: int = 145
    race_seconds: float = 180.0
    camera_timeout_s: float = 0.23
    link_timeout_s: float = 0.19
    perception_loss_s: float = 0.65
    steering_left_gain: float = 1.0
    steering_right_gain: float = 1.0
    rear_min_mm: int = 100
    rear_sensor_inset_m: float = 0.06
    parking_creep: int = 105
    parking_brake_distance_m: float = 0.003

    def __post_init__(self) -> None:
        if self.challenge not in {"auto", "open", "obstacle"}:
            raise ValueError("challenge must be auto, open, or obstacle")
        quantities = (self.wheelbase_m, self.max_steer_rad, self.meters_per_tick,
                      self.vehicle_width_m, self.vehicle_length_m, self.rear_overhang_m,
                      self.lookahead_m, self.race_seconds, self.camera_timeout_s,
                      self.link_timeout_s, self.perception_loss_s,
                      self.steering_left_gain, self.steering_right_gain)
        if not all(isfinite(value) and value > 0 for value in quantities):
            raise ValueError("geometry and watchdog settings must be positive and finite")
        if not (0.10 <= self.wheelbase_m < self.vehicle_length_m <= 0.30
                and self.vehicle_width_m <= 0.20
                and self.rear_overhang_m < self.vehicle_length_m - self.wheelbase_m + 0.04
                and 0.18 <= self.lookahead_m <= 0.60 and 0.21 <= self.max_steer_rad <= 0.75
                and self.meters_per_tick <= 0.025):
            raise ValueError("implausible scale-vehicle geometry")
        if not (0 < self.race_seconds <= 180 and self.link_timeout_s < 0.20
                and self.camera_timeout_s < self.perception_loss_s <= 1.0
                and 90 <= self.rear_min_mm <= 300
                and 0 <= self.rear_sensor_inset_m <= self.vehicle_length_m / 2
                and 75 <= self.parking_creep <= self.park
                and 0 <= self.parking_brake_distance_m <= .012
                and .6 <= self.steering_left_gain <= 1.4
                and .6 <= self.steering_right_gain <= 1.4
                and 75 <= self.park <= self.obstacle <= self.cruise <= 550
                and 75 <= self.curve <= self.cruise):
            raise ValueError("watchdog or drive limit outside supported range")


class CourseProgress:
    """Track alternating landmarks and count them only after the rear clears."""

    def __init__(self, rear_overhang: float) -> None:
        self.count = 0
        self.direction: str | None = None
        self._rear_clearance = rear_overhang + .015
        self._last_distance = -1.0
        self._last_color: str | None = None
        self._candidate: tuple[str, float, int] | None = None
        self._pending: tuple[str, float] | None = None
        self._stamp = -1.0

    def advance(self, view: Observation, distance: float) -> bool:
        if self._pending is not None:
            color, target = self._pending
            if distance >= target:
                self.count += 1
                self._last_distance = distance
                self._last_color = color
                self._pending = None
                self._candidate = None
                if self.count == 1:
                    self.direction = "clockwise" if color == "orange" else "counterclockwise"
                return True
        if view.timestamp <= self._stamp:
            return False
        self._stamp = view.timestamp
        if self._pending is not None:
            return False
        candidates = [
            line for line in view.markings
            if line.color in {"orange", "blue"} and line.color != self._last_color
            and line.confidence >= .56 and .065 <= line.distance_m <= .38
            and distance + line.distance_m - self._last_distance >= .15
        ]
        if not candidates:
            self._candidate = None
            return False
        line = min(candidates, key=lambda item: item.distance_m)
        target = distance + line.distance_m
        previous = self._candidate
        if previous is not None and previous[0] == line.color and abs(previous[1] - target) < .13:
            target = (.55 * previous[1]) + (.45 * target)
            self._candidate = (line.color, target, previous[2] + 1)
            if previous[2] >= 1:
                self._pending = (line.color, target + self._rear_clearance)
        else:
            self._candidate = (line.color, target, 1)
        return False


@dataclass(slots=True)
class SignPass:
    direction: int
    offset: float
    clear_distance: float


@dataclass(slots=True)
class ParkingPlan:
    side: int
    pull_target_m: float
    approach_offset_m: float
    bay_from_lane_m: float
    width_m: float
    depth_m: float

    @classmethod
    def from_slot(cls, slot: ParkingSlot, view: Observation, traveled: float,
                  settings: Settings) -> "ParkingPlan":
        side = 1 if slot.x_m > 0 else -1
        heading = clamp(view.heading_error_rad, -.55, .55)
        across = abs((slot.x_m - view.center_error_m) * cos(heading)
                     - (slot.z_m - settings.lookahead_m) * sin(heading))
        alongside = clamp(across - .20, 0.0, .27)
        forward = slot.z_m * cos(heading) + slot.x_m * sin(heading)
        pull_target = traveled + forward + .29
        return cls(side, pull_target, alongside * side, across, slot.width_m, slot.depth_m)


@dataclass(slots=True)
class ParkingExecution:
    maneuvers: tuple[Maneuver, ...]
    side: int
    started_at: float
    stopped_at: float
    index: int = 0
    segment_start: float | None = None


class Controller:
    """Race phases are monotonic after a physical launch, with terminal motor inhibition."""

    def __init__(self, settings: Settings | None = None, planner_executor: Executor | None = None) -> None:
        self.settings = settings or Settings()
        self.phase = "waiting"
        self.fault: str | None = None
        self.progress = CourseProgress(self.settings.rear_overhang_m)
        self.challenge = self.settings.challenge
        self.distance_m = 0.0
        self._signed_distance = 0.0
        self._last_tick_sample: Telemetry | None = None
        self._launched_at: float | None = None
        self._last_valid_lane: float | None = None
        self._brake_time: float | None = None
        self._direction = 1
        self._last_drive = Drive()
        self._last_update: float | None = None
        self._finish_at_m = 0.0
        self._pass: SignPass | None = None
        self._slot_plan: ParkingPlan | None = None
        self._slot_stamp = -1.0
        self._slot_agreement = 0
        self._slot_rolling: ParkingPlan | None = None
        self._obstacle_evidence = 0
        self._evidence_stamp = -1.0
        self._rear_bad_since: float | None = None
        self._wheel_still_since: float | None = None
        self._planner_executor = planner_executor
        self._planning: Future | None = None
        self._parking_execution: ParkingExecution | None = None

    @property
    def transitions(self) -> int:
        return self.progress.count

    @property
    def laps(self) -> int:
        return min(3, self.transitions // 8)

    def _fail(self, reason: str) -> Drive:
        self.phase = "fault"
        self.fault = reason
        self._last_drive = Drive(stop=True)
        return self._last_drive

    def _output(self, drive: Drive, now: float) -> Drive:
        if drive.speed == 0:
            self._last_drive = drive
        else:
            dt = .04 if self._last_update is None else clamp(now - self._last_update, .01, .15)
            rate = 1100 if drive.speed > 0 else 950
            ramp = max(1, round(dt * rate))
            previous = self._last_drive.speed
            if previous * drive.speed < 0:
                previous = 0
            speed = int(clamp(drive.speed, previous - ramp, previous + ramp))
            self._direction = 1 if speed > 0 else -1
            self._last_drive = Drive(speed, drive.steering, drive.stop)
        self._last_update = now
        return self._last_drive

    def _odometry(self, telemetry: Telemetry) -> bool:
        previous = self._last_tick_sample
        if previous is not None and previous.sequence == telemetry.sequence:
            return True
        self._last_tick_sample = telemetry
        if previous is None:
            return True
        delta = ((telemetry.wheel_ticks - previous.wheel_ticks) & 0xFFFFFFFF) * self.settings.meters_per_tick
        elapsed = max(.02, telemetry.timestamp - previous.timestamp)
        if delta > 1.5 * elapsed + .06:
            return False
        if delta > 0 or not self._last_drive.speed:
            self._wheel_still_since = None
        elif self._wheel_still_since is None:
            self._wheel_still_since = telemetry.timestamp
        self.distance_m += delta
        self._signed_distance += delta * self._direction
        return True

    def _steer(self, target: float, heading: float) -> int:
        lookahead = self.settings.lookahead_m
        curvature = 2 * target / (lookahead * lookahead + target * target)
        angle = atan(self.settings.wheelbase_m * curvature) + .27 * clamp(heading, -1.0, 1.0)
        amount = angle / self.settings.max_steer_rad
        gain = self.settings.steering_right_gain if amount > 0 else self.settings.steering_left_gain
        return round(clamp(amount * gain, -1, 1) * 1000)

    def _traffic(self, view: Observation) -> tuple[float, bool]:
        center = view.center_error_m
        half = self.settings.vehicle_width_m / 2
        heading = clamp(.5 * view.heading_error_rad, -.70, .70)
        across = cos(heading)
        left = view.left_bound_m + half + .020
        right = view.right_bound_m - half - .020
        if left >= right:
            return center, False
        if self._pass is not None and self.distance_m >= self._pass.clear_distance:
            self._pass = None

        signs = [sign for sign in view.signs
                 if sign.color in {"red", "green"} and sign.confidence >= .56
                 and .035 <= sign.z_m <= .76 and .008 <= sign.radius_m <= .075
                 and view.left_bound_m - .13 <= sign.x_m <= view.right_bound_m + .13]
        if signs:
            sign = min(signs, key=lambda item: item.z_m)
            side = 1 if sign.color == "red" else -1
            # Project the side-pass line to the steering lookahead, retaining
            # clearance while the post moves through the image in a corner.
            projected = sign.x_m + (self.settings.lookahead_m - sign.z_m) * sin(heading) / across
            clearance = half + sign.radius_m
            minimum = projected + side * clearance / across
            blocked = minimum > right + .025 if side > 0 else minimum < left - .025
            if blocked and sign.z_m < .34:
                return center, False

            front = self.settings.vehicle_length_m - self.settings.rear_overhang_m
            if sign.z_m < front + sign.radius_m + .022 and abs(sign.x_m) < clearance:
                return center, False

            target = projected + side * (clearance + .080) / across
            target = max(center, target) if side > 0 else min(center, target)
            offset = clamp(target, left, right) - center
            rear_clearance = sign.radius_m + self.settings.rear_overhang_m + .060
            required_distance = self.distance_m + sign.z_m + rear_clearance
            previous = self._pass
            if previous is None or previous.direction == side or required_distance <= previous.clear_distance + .045:
                if previous is not None and previous.direction == side:
                    offset = .15 * previous.offset + .85 * offset
                self._pass = SignPass(side, offset, required_distance)
        offset = self._pass.offset if self._pass is not None else 0.
        return clamp(center + offset, left, right), True

    def _observe_slot(self, view: Observation) -> None:
        slot = view.parking
        if slot is None or view.timestamp <= self._slot_stamp:
            return
        self._slot_stamp = view.timestamp
        if not (slot.confidence >= .64 and .07 <= slot.z_m <= 1.45
                and .13 <= abs(slot.x_m) <= .52
                and self.settings.vehicle_width_m + .025 <= slot.width_m <= .30
                and self.settings.vehicle_length_m + .035 <= slot.depth_m <= .60):
            return
        plan = ParkingPlan.from_slot(slot, view, self._signed_distance, self.settings)
        latest = self._slot_rolling
        if latest is not None and latest.side == plan.side and abs(latest.pull_target_m - plan.pull_target_m) < .17:
            plan.pull_target_m = .58 * latest.pull_target_m + .42 * plan.pull_target_m
            plan.approach_offset_m = .58 * latest.approach_offset_m + .42 * plan.approach_offset_m
            plan.bay_from_lane_m = .58 * latest.bay_from_lane_m + .42 * plan.bay_from_lane_m
            self._slot_agreement += 1
        else:
            self._slot_agreement = 1
        self._slot_rolling = plan
        if self._slot_agreement >= 3:
            self._slot_plan = plan

    def _start_parking(self, plan: ParkingPlan, view: Observation, now: float) -> Drive:
        settings = self.settings
        heading = view.heading_error_rad
        lateral = view.center_error_m * cos(heading) - settings.lookahead_m * sin(heading)
        pose = Pose(-plan.bay_from_lane_m - plan.side * lateral,
                    .29 + self._signed_distance - plan.pull_target_m,
                    -plan.side * heading)
        geometry = BayGeometry(plan.width_m, plan.depth_m, settings.vehicle_width_m, settings.vehicle_length_m,
                               settings.rear_overhang_m, settings.wheelbase_m, settings.max_steer_rad,
                               min(.30, settings.rear_min_mm / 1000 + .004), settings.rear_sensor_inset_m)
        try:
            if self._planner_executor is None:
                maneuvers = plan_parking(pose, geometry)
            elif self._planning is None:
                self._planning = self._planner_executor.submit(plan_parking, pose, geometry)
                return self._output(Drive(), now)
            elif self._planning.done():
                maneuvers = self._planning.result()
            else:
                return self._output(Drive(), now)
        except (ValueError, RuntimeError):
            return self._fail("parking_geometry")
        if maneuvers is None:
            return self._fail("parking_path_unavailable")
        self.phase = "parking"
        self._parking_execution = ParkingExecution(maneuvers, plan.side, now, now)
        return self._output(Drive(), now)

    def _parking(self, telemetry: Telemetry, now: float) -> Drive:
        execution = self._parking_execution
        assert execution is not None
        if now - execution.started_at > 27:
            return self._fail("parking_timeout")
        if execution.index >= len(execution.maneuvers):
            self.phase = "finished"
            return self._output(Drive(), now)
        segment = execution.maneuvers[execution.index]
        direction = 1 if segment.distance_m > 0 else -1
        steering = execution.side * segment.steering
        if execution.segment_start is not None:
            traveled = (self._signed_distance - execution.segment_start) * direction
            if traveled >= abs(segment.distance_m) - self.settings.parking_brake_distance_m:
                execution.index += 1
                execution.segment_start = None
                execution.stopped_at = now
                return self._output(Drive(0, steering), now)
        if direction < 0 and telemetry.rear_mm < self.settings.rear_min_mm:
            if self._rear_bad_since is None:
                self._rear_bad_since = now
            if now - self._rear_bad_since > .45:
                return self._fail("rear_clearance")
            return self._output(Drive(), now)
        self._rear_bad_since = None
        if execution.segment_start is None:
            if now - execution.stopped_at < .28:
                return self._output(Drive(0, steering), now)
            execution.segment_start = self._signed_distance
        return self._output(Drive(direction * self.settings.parking_creep, steering), now)

    def _lane_is_valid(self, view: Observation) -> bool:
        return (view.lane_confidence >= .48
                and all(isfinite(value) for value in (view.center_error_m, view.heading_error_rad,
                                                      view.left_bound_m, view.right_bound_m))
                and self.settings.vehicle_width_m + .055 < view.right_bound_m - view.left_bound_m < 1.6)

    def update(self, observation: Observation | None, telemetry: Telemetry, now: float) -> Drive:
        if self.phase == "fault":
            return Drive(stop=True)
        if self.phase == "finished":
            return Drive()
        settings = self.settings
        if telemetry.state == 2:
            return self._fail(f"motor_controller_{telemetry.reason}")
        if not 0 <= now - telemetry.timestamp <= settings.link_timeout_s:
            return self._fail("telemetry_stale") if self.phase != "waiting" else Drive()
        if telemetry.state != 1:
            return self._fail("controller_disarmed") if self.phase != "waiting" else Drive()
        if self.phase == "waiting":
            self.phase = "track"
            self._launched_at = now
            self._last_valid_lane = now
            self._last_tick_sample = telemetry

        assert self._launched_at is not None and self._last_valid_lane is not None
        if now - self._launched_at >= settings.race_seconds:
            return self._fail("round_timeout")
        if not self._odometry(telemetry):
            return self._fail("encoder_implausible")
        if self._wheel_still_since is not None and now - self._wheel_still_since > .90:
            return self._fail("traction_stalled")
        if (observation is None or not 0 <= now - observation.timestamp <= settings.camera_timeout_s
                or (self.phase != "parking" and not self._lane_is_valid(observation))):
            if now - self._last_valid_lane >= settings.perception_loss_s:
                return self._fail("perception_lost")
            return self._output(Drive(), now)

        view = observation
        self._last_valid_lane = now
        if self.phase == "parking":
            return self._parking(telemetry, now)
        if self.challenge == "auto" and view.timestamp > self._evidence_stamp:
            has_sign = any(sign.color in {"red", "green"} and sign.confidence >= .62 for sign in view.signs)
            has_slot = view.parking is not None and view.parking.confidence >= .70
            self._obstacle_evidence = self._obstacle_evidence + 1 if has_slot or has_sign else 0
            self._evidence_stamp = view.timestamp
            if self._obstacle_evidence >= 3:
                self.challenge = "obstacle"

        if self.phase == "track":
            crossed = self.progress.advance(view, self.distance_m)
            if crossed and self.transitions >= 24:
                if self.challenge == "obstacle":
                    self.phase = "park_approach"
                    self._finish_at_m = self.distance_m + 1.43
                else:
                    self.phase = "open_finish"
                    self._finish_at_m = self.distance_m + .16

        if self.challenge == "obstacle" and self.transitions >= 23:
            self._observe_slot(view)
        if self.phase == "open_finish" and self.distance_m >= self._finish_at_m:
            self.phase = "finished"
            return self._output(Drive(), now)
        if self.phase == "park_approach":
            plan = self._slot_plan
            if plan is not None and self._signed_distance >= plan.pull_target_m:
                if abs(view.heading_error_rad) > .18:
                    return self._fail("parking_alignment")
                if self._signed_distance - plan.pull_target_m > .09:
                    return self._fail("parking_overshoot")
                if self._brake_time is None:
                    self._brake_time = now
                if now - self._brake_time < .24:
                    return self._output(Drive(), now)
                return self._start_parking(plan, view, now)
            if self.distance_m >= self._finish_at_m:
                return self._fail("parking_not_acquired")

        target, clearance = self._traffic(view) if self.challenge != "open" and self.phase == "track" else (view.center_error_m, True)
        if not clearance:
            return self._fail("obstacle_corridor_blocked")
        if self.phase == "park_approach" and self._slot_plan is not None:
            target += self._slot_plan.approach_offset_m
        steering = self._steer(target, view.heading_error_rad)
        speed = settings.curve if abs(steering) > 550 or abs(view.heading_error_rad) > .42 else settings.cruise
        if self._pass is not None and self.phase == "track":
            speed = min(speed, settings.obstacle)
        if self.phase != "track":
            speed = min(speed, settings.park)
        return self._output(Drive(speed, steering), now)
