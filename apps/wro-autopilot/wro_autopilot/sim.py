"""Deterministic closed-loop test of the onboard controller and vehicle geometry.

The model projects synthetic metric observations from the arena into the same
vehicle coordinates used by perception. It does not exercise camera images,
serial wiring, hardware timing, tire slip, or official competition scoring.
"""

import argparse
import json
import math
import random
import sys
from dataclasses import asdict, dataclass

from .controller import Controller, Settings
from .model import CourseLine, Drive, Observation, ParkingSlot, Telemetry, TrafficSign


Point = tuple[float, float]
HALF_FIELD = 1.50
HALF_STRAIGHT = 0.55
CORNER_RADIUS = 0.45
STRAIGHT_LENGTH = 2 * HALF_STRAIGHT
CORNER_LENGTH = CORNER_RADIUS * math.pi / 2
SIDE_LENGTH = STRAIGHT_LENGTH + CORNER_LENGTH
LAP_LENGTH = 4 * SIDE_LENGTH
STEP = 0.04
POST_HALF_SIDE = 0.025
POST_RADIUS = POST_HALF_SIDE * math.sqrt(2)
BAY_WIDTH = 0.20
BAY_WALL_THICKNESS = 0.02


def _wrap(angle: float) -> float:
    return (angle + math.pi) % math.tau - math.pi


def _rotate(point: Point, angle: float) -> Point:
    x, y = point
    return (x * math.cos(angle) - y * math.sin(angle),
            x * math.sin(angle) + y * math.cos(angle))


def _track_position(progress: float) -> tuple[Point, float]:
    side, segment = divmod(progress % LAP_LENGTH, SIDE_LENGTH)
    rotation = side * math.pi / 2
    if segment <= STRAIGHT_LENGTH:
        return _rotate((segment - HALF_STRAIGHT, -1.0), rotation), rotation

    turn = (segment - STRAIGHT_LENGTH) / CORNER_RADIUS
    point = (HALF_STRAIGHT + CORNER_RADIUS * math.sin(turn),
             -HALF_STRAIGHT - CORNER_RADIUS * math.cos(turn))
    return _rotate(point, rotation), rotation + turn


def _project_progress(point: Point) -> float:
    best_progress, best_distance = 0.0, math.inf
    for side in range(4):
        x, y = _rotate(point, -side * math.pi / 2)
        along_straight = max(0.0, min(STRAIGHT_LENGTH, x + HALF_STRAIGHT))
        straight_distance = math.hypot(x - (along_straight - HALF_STRAIGHT), y + 1.0)
        turn = max(0.0, min(math.pi / 2, math.atan2(x - HALF_STRAIGHT, -y - HALF_STRAIGHT)))
        arc_x = HALF_STRAIGHT + CORNER_RADIUS * math.sin(turn)
        arc_y = -HALF_STRAIGHT - CORNER_RADIUS * math.cos(turn)
        arc_distance = math.hypot(x - arc_x, y - arc_y)
        if straight_distance < best_distance:
            best_progress, best_distance = side * SIDE_LENGTH + along_straight, straight_distance
        if arc_distance < best_distance:
            best_progress = side * SIDE_LENGTH + STRAIGHT_LENGTH + turn * CORNER_RADIUS
            best_distance = arc_distance
    return best_progress % LAP_LENGTH


@dataclass
class _Vehicle:
    x: float
    y: float
    heading: float
    speed: float = 0.0
    steer: float = 0.0
    distance: float = 0.0

    @property
    def position(self) -> Point:
        return self.x, self.y

    def local(self, point: Point) -> Point:
        forward, left = _rotate((point[0] - self.x, point[1] - self.y), -self.heading)
        return -left, forward

    def world(self, forward: float, left: float) -> Point:
        dx, dy = _rotate((forward, left), self.heading)
        return self.x + dx, self.y + dy

    def step(self, drive: Drive, settings: Settings) -> None:
        requested_speed = 0.0 if drive.stop else 0.85 * drive.speed / 1_000
        requested_steer = settings.max_steer_rad * drive.steering / 1_000
        max_speed_change = (1.7 if drive.stop else 0.95) * STEP
        self.speed += max(-max_speed_change, min(max_speed_change, requested_speed - self.speed))
        self.steer += max(-4.0 * STEP, min(4.0 * STEP, requested_steer - self.steer))
        dyaw = -STEP * self.speed * math.tan(self.steer) / settings.wheelbase_m
        dx, dy = _rotate((STEP * self.speed, 0.0), self.heading + dyaw / 2)
        self.x += dx
        self.y += dy
        self.heading = _wrap(self.heading + dyaw)
        self.distance += abs(STEP * self.speed)

    def footprint(self, settings: Settings) -> tuple[Point, ...]:
        rear = -settings.rear_overhang_m
        front = settings.vehicle_length_m + rear
        half = settings.vehicle_width_m / 2
        return tuple(self.world(forward, left) for forward, left in (
            (rear, -half), (rear, half), (front, half), (front, -half)))


@dataclass(frozen=True)
class _Sign:
    color: str
    point: Point
    heading: float


@dataclass(frozen=True)
class _Rect:
    left: float
    right: float
    bottom: float
    top: float

    @property
    def corners(self) -> tuple[Point, ...]:
        return ((self.left, self.bottom), (self.left, self.top),
                (self.right, self.top), (self.right, self.bottom))


def _overlaps(first: tuple[Point, ...], second: tuple[Point, ...]) -> bool:
    for polygon in (first, second):
        for start, end in zip(polygon, polygon[1:] + polygon[:1]):
            nx, ny = end[1] - start[1], start[0] - end[0]
            first_projection = [x * nx + y * ny for x, y in first]
            second_projection = [x * nx + y * ny for x, y in second]
            if max(first_projection) < min(second_projection) or max(second_projection) < min(first_projection):
                return False
    return True


class _Arena:
    def __init__(self, challenge: str, direction: str, seed: int, settings: Settings,
                 corner_seats: bool):
        randomizer = random.Random(seed)
        self.noise = random.Random(seed ^ 0x77A0)
        self.direction = 1 if direction == "ccw" else -1
        self.start_side = randomizer.randrange(4)
        self.rotation = self.start_side * math.pi / 2
        self.bay_center = -self.direction * randomizer.uniform(0.11, 0.16)
        self.bay_length = 1.5 * settings.vehicle_length_m
        self.lookahead = settings.lookahead_m
        self.bay_recess = 0.015
        self.has_bay = challenge == "obstacle"
        self.bounds = _Rect(-1.5, 1.5, -1.5, 1.5)
        wall = [randomizer.uniform(0.48, 0.62) if challenge == "open" else 0.50 for _ in range(4)]
        self.inner_wall = _Rect(-wall[0], wall[1], -wall[2], wall[3])
        self.vehicle = self._start_vehicle(randomizer, challenge)
        self.signs = self._make_signs(randomizer, corner_seats) if self.has_bay else ()
        self.parking_walls = self._bay_walls()
        self.post_polygons = tuple(
            _Rect(x - POST_HALF_SIDE, x + POST_HALF_SIDE, y - POST_HALF_SIDE, y + POST_HALF_SIDE).corners
            for x, y in (sign.point for sign in self.signs)
        )
        self.markers = tuple(
            (color, side * SIDE_LENGTH + position)
            for side in range(4)
            for color, position in (("blue", STRAIGHT_LENGTH + 0.02), ("orange", SIDE_LENGTH - 0.02))
        )
        self.previous_progress = _project_progress(self.vehicle.position)
        self.distance_along = 0.0
        distance_into_straight = self._from_entry(self.vehicle.position)
        self.next_lap = LAP_LENGTH - distance_into_straight
        self.laps = 0
        self.wrong_side = 0
        self.crossed_signs: set[tuple[int, int]] = set()
        self.previous_sign_forward = [self._sign_relative(sign)[0] for sign in self.signs]

    def _start_vehicle(self, randomizer: random.Random, challenge: str) -> _Vehicle:
        x = randomizer.uniform(-0.24, -0.08) * self.direction
        y = -1.0 + randomizer.uniform(-0.09, 0.09)
        if challenge == "obstacle":
            x = self.bay_center + randomizer.uniform(-0.04, 0.04)
        x, y = _rotate((x, y), self.rotation)
        heading = self.rotation + (0.0 if self.direction == 1 else math.pi)
        return _Vehicle(x, y, _wrap(heading + randomizer.uniform(-0.05, 0.05)))

    def _make_signs(self, randomizer: random.Random, corner_seats: bool) -> tuple[_Sign, ...]:
        signs = []
        for turn in range(4):
            side = (self.start_side + self.direction * turn) % 4
            rotation = side * math.pi / 2
            if side == self.start_side and not corner_seats:
                continue
            if side == self.start_side:
                x, y = 0.47 * self.direction, -0.90
            else:
                x = randomizer.choice((-0.47, 0.0, 0.47)) if corner_seats else 0.0
                y = randomizer.choice((-1.10, -0.90))
            color = randomizer.choice(("red", "green"))
            heading = rotation + (0.0 if self.direction == 1 else math.pi)
            signs.append(_Sign(color, _rotate((x, y), rotation), heading))
        return tuple(signs)

    def _from_entry(self, point: Point) -> float:
        x, _ = _rotate(point, -self.rotation)
        return HALF_STRAIGHT + self.direction * x

    def _forward_metric(self, here: float, there: float) -> float:
        return (self.direction * (there - here) + LAP_LENGTH / 2) % LAP_LENGTH - LAP_LENGTH / 2

    def _bay_walls(self) -> tuple[tuple[Point, ...], ...]:
        if not self.has_bay:
            return ()
        base = -HALF_FIELD + self.bay_recess
        return tuple(
            tuple(_rotate(point, self.rotation) for point in _Rect(left, right, base, base + BAY_WIDTH).corners)
            for left, right in ((self.bay_center - self.bay_length / 2 - BAY_WALL_THICKNESS,
                                 self.bay_center - self.bay_length / 2),
                                (self.bay_center + self.bay_length / 2,
                                 self.bay_center + self.bay_length / 2 + BAY_WALL_THICKNESS))
        )

    def observe(self, now: float) -> Observation:
        vehicle = self.vehicle
        progress = _project_progress(vehicle.position)
        target, target_heading = _track_position(progress + self.direction * self.lookahead)
        _, heading = _track_position(progress + self.direction * 0.08)
        if self.direction == -1:
            heading = _wrap(heading + math.pi)
            target_heading = _wrap(target_heading + math.pi)
        center_error, _ = vehicle.local(target)
        right_normal = _rotate((0.0, -1.0), target_heading)
        left_normal = (-right_normal[0], -right_normal[1])
        left_hit = min(0.67, self._ray(target, left_normal, include_obstacles=False))
        right_hit = min(0.67, self._ray(target, right_normal, include_obstacles=False))
        left_bound, _ = vehicle.local((target[0] + left_normal[0] * left_hit,
                                       target[1] + left_normal[1] * left_hit))
        right_bound, _ = vehicle.local((target[0] + right_normal[0] * right_hit,
                                        target[1] + right_normal[1] * right_hit))
        marks = []
        for color, location in self.markers:
            distance = self._forward_metric(progress, location)
            if -0.045 <= distance <= 0.57:
                marks.append(CourseLine(color, distance + self.noise.gauss(0.0, 0.004), 0.96))

        signs = []
        for sign in self.signs:
            x, z = vehicle.local(sign.point)
            if 0.025 < z < 1.40 and abs(x) <= 0.06 + z * 0.97:
                signs.append(TrafficSign(sign.color, x + self.noise.gauss(0.0, 0.006),
                                         z + self.noise.gauss(0.0, 0.006), POST_RADIUS, 0.96))
        parking = None
        if self.has_bay:
            bay = _rotate((self.bay_center, -HALF_FIELD + self.bay_recess + BAY_WIDTH / 2), self.rotation)
            x, z = vehicle.local(bay)
            if -0.35 < z < 1.40 and abs(x) < 0.85:
                parking = ParkingSlot(x + self.noise.gauss(0.0, 0.004),
                                      z + self.noise.gauss(0.0, 0.004),
                                      self.bay_length, BAY_WIDTH, 0.95)
        return Observation(now, center_error + self.noise.gauss(0.0, 0.003), _wrap(vehicle.heading - heading),
                           0.98, left_bound, right_bound,
                           tuple(sorted(marks, key=lambda line: line.distance_m)),
                           tuple(sorted(signs, key=lambda sign: sign.z_m)), parking)

    def _ray(self, origin: Point, direction: Point, *, include_obstacles: bool) -> float:
        nearest = 1.80
        polygons = (self.bounds.corners, self.inner_wall.corners)
        if include_obstacles:
            polygons += self.parking_walls + self.post_polygons
        ox, oy = origin
        rx, ry = direction
        for polygon in polygons:
            for (ax, ay), (bx, by) in zip(polygon, polygon[1:] + polygon[:1]):
                vx, vy = bx - ax, by - ay
                divisor = rx * vy - ry * vx
                if abs(divisor) < 1e-9:
                    continue
                dx, dy = ax - ox, ay - oy
                ray_distance = (dx * vy - dy * vx) / divisor
                segment_proportion = (dx * ry - dy * rx) / divisor
                if 0.0 <= ray_distance < nearest and 0.0 <= segment_proportion <= 1.0:
                    nearest = ray_distance
        return nearest

    def rear_range_mm(self, settings: Settings) -> int:
        origin = self.vehicle.world(settings.rear_sensor_inset_m - settings.rear_overhang_m, 0.0)
        direction = _rotate((-1.0, 0.0), self.vehicle.heading)
        return round(self._ray(origin, direction, include_obstacles=True) * 1_000)

    def _sign_relative(self, sign: _Sign) -> tuple[float, float]:
        dx, dy = self.vehicle.x - sign.point[0], self.vehicle.y - sign.point[1]
        forward, left = _rotate((dx, dy), -sign.heading)
        return forward, -left

    def update_score(self, settings: Settings) -> None:
        progress = _project_progress(self.vehicle.position)
        self.distance_along += self._forward_metric(self.previous_progress, progress)
        self.previous_progress = progress
        for index, sign in enumerate(self.signs):
            forward, right = self._sign_relative(sign)
            pass_key = (self.laps, index)
            # Reject lateral passes counted across the track from the opposite straight.
            if (self.laps < 3 and pass_key not in self.crossed_signs
                    and self.previous_sign_forward[index] < 0.0 <= forward and abs(right) < 0.80):
                self.crossed_signs.add(pass_key)
                if (sign.color == "red" and right <= 0) or (sign.color == "green" and right >= 0):
                    self.wrong_side += 1
            self.previous_sign_forward[index] = forward
        if self.distance_along >= self.next_lap - 0.13:
            rear_inside = min(self._from_entry(point) for point in self.vehicle.footprint(settings))
            if 0.0 <= rear_inside <= STRAIGHT_LENGTH:
                self.laps += 1
                self.next_lap += LAP_LENGTH

    def collision(self, settings: Settings) -> str | None:
        vehicle = self.vehicle
        footprint = vehicle.footprint(settings)
        if any(abs(x) >= self.bounds.right or abs(y) >= self.bounds.top for x, y in footprint):
            return "outer wall"
        if _overlaps(footprint, self.inner_wall.corners):
            return "inner wall"
        if any(_overlaps(footprint, wall) for wall in self.parking_walls):
            return "parking wall"
        for sign, polygon in zip(self.signs, self.post_polygons):
            if _overlaps(footprint, polygon):
                return f"{sign.color} traffic sign"
        return None

    def finish_status(self, settings: Settings) -> tuple[bool, bool]:
        footprint = self.vehicle.footprint(settings)
        finish = self.laps >= 3 and all(0 <= self._from_entry(point) <= STRAIGHT_LENGTH for point in footprint)
        if not self.has_bay:
            return finish, False
        limits = _Rect(self.bay_center - self.bay_length / 2, self.bay_center + self.bay_length / 2,
                       -HALF_FIELD + self.bay_recess, -HALF_FIELD + self.bay_recess + BAY_WIDTH)
        in_bay = all(limits.left <= x <= limits.right and limits.bottom <= y <= limits.top
                     for x, y in (_rotate(point, -self.rotation) for point in footprint))
        parallel = abs(math.sin(self.vehicle.heading - self.rotation) * settings.wheelbase_m) <= 0.02
        return finish, in_bay and parallel


@dataclass(frozen=True)
class Result:
    challenge: str
    direction: str
    seed: int
    corner_seats: bool
    start_side: int
    elapsed_s: float
    phase: str
    fault: str | None
    transitions: int
    laps: int
    wrong_side: int
    collision: str | None
    stopped_in_finish: bool
    parked: bool

    @property
    def passed(self) -> bool:
        return (self.phase == "finished" and self.transitions == 24 and self.laps == 3 and self.collision is None
                and self.wrong_side == 0 and self.stopped_in_finish
                and (self.challenge == "open" or self.parked))


def run(challenge: str, direction: str, seed: int, settings: Settings | None = None,
        *, trace: bool = False, corner_seats: bool = True) -> Result:
    """Run one armed start, deriving results from true motion and geometric contacts."""
    settings = settings or Settings()
    controller = Controller(settings)
    if challenge not in {"open", "obstacle"} or direction not in {"cw", "ccw"}:
        raise ValueError("unsupported challenge or direction")
    arena = _Arena(challenge, direction, seed, settings, corner_seats)
    collision = None
    stopped_in_finish, parked = False, False
    previous_phase = None
    previous_transitions = 0
    acknowledge = 0
    now = 0.0
    for step in range(round((settings.race_seconds + 1) / STEP)):
        now = step * STEP
        state = 1 if now >= 0.60 else 0
        telemetry = Telemetry(step % 65536, round(now * 1_000),
                              round(arena.vehicle.distance / settings.meters_per_tick), state, 0,
                              acknowledge, arena.rear_range_mm(settings), now)
        observation = arena.observe(now)
        drive = controller.update(observation, telemetry, now)
        if trace and (controller.phase != previous_phase or controller.transitions != previous_transitions):
            vehicle = arena.vehicle
            print(f"{now:6.2f}s {controller.phase:>13} {controller.transitions:2d} boundaries "
                  f"pose=({vehicle.x:+.2f},{vehicle.y:+.2f},{math.degrees(vehicle.heading):+.1f}°) "
                  f"speed={drive.speed:+4d} steering={drive.steering:+4d}", file=sys.stderr)
        previous_phase, previous_transitions = controller.phase, controller.transitions
        arena.vehicle.step(drive, settings)
        arena.update_score(settings)
        collision = arena.collision(settings)
        if collision:
            if trace:
                print(f"{now:.2f}s collision={collision} pose={arena.vehicle}", file=sys.stderr)
            break
        if controller.phase in {"finished", "fault"} and abs(arena.vehicle.speed) < 0.002:
            stopped_in_finish, parked = arena.finish_status(settings)
            if trace:
                print(f"{now:.2f}s stationary pose={arena.vehicle}", file=sys.stderr)
            break
        acknowledge = (acknowledge + 1) % 65536

    return Result(challenge, direction, seed, corner_seats, arena.start_side, round(max(0, now - 0.60), 3),
                  controller.phase, controller.fault, controller.transitions, arena.laps, arena.wrong_side, collision,
                  stopped_in_finish, parked)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--challenge", choices=("open", "obstacle", "all"), default="all")
    parser.add_argument("--direction", choices=("cw", "ccw", "both"), default="both")
    parser.add_argument("--seed", type=int, default=2026)
    parser.add_argument("--trials", type=int, default=1)
    parser.add_argument("--center-seats", action="store_true",
                        help="diagnostic obstacles on the center seats, outside the parking straight")
    parser.add_argument("--trace", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    if args.trials < 1:
        parser.error("--trials must be positive")
    challenges = ("open", "obstacle") if args.challenge == "all" else (args.challenge,)
    directions = ("cw", "ccw") if args.direction == "both" else (args.direction,)
    results = [run(challenge, direction, seed, trace=args.trace, corner_seats=not args.center_seats)
               for challenge in challenges for direction in directions
               for seed in range(args.seed, args.seed + args.trials)]
    if args.json:
        print(json.dumps([{**asdict(result), "passed": result.passed} for result in results], indent=2))
    else:
        for result in results:
            print(f"{'PASS' if result.passed else 'FAIL'} {result.challenge}/{result.direction} "
                  f"seed={result.seed} start={result.start_side} {result.elapsed_s:.1f}s phase={result.phase} "
                  f"boundaries={result.transitions} laps={result.laps} wrong_side={result.wrong_side} "
                  f"collision={result.collision or 'none'} fault={result.fault or 'none'} "
                  f"finish={result.stopped_in_finish} parked={result.parked}")
    return 0 if all(result.passed for result in results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
