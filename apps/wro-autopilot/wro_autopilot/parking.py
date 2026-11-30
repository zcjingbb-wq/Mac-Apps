"""Local, wheelbase-aware parallel parking search with bounded travel."""

from dataclasses import dataclass
from heapq import heappop, heappush
from itertools import count
from math import ceil, cos, hypot, isfinite, sin, tan


# Leave additional room for lateral pose and stopping error at the final pose.
_TERMINAL_LATERAL_MARGIN_M = 0.006


@dataclass(frozen=True, slots=True)
class Pose:
    x_m: float
    z_m: float
    yaw_rad: float


@dataclass(frozen=True, slots=True)
class BayGeometry:
    width_m: float
    depth_m: float
    vehicle_width_m: float
    vehicle_length_m: float
    rear_overhang_m: float
    wheelbase_m: float
    max_steer_rad: float
    rear_min_m: float
    rear_sensor_inset_m: float = 0.05
    wall_setback_m: float = 0.015
    boundary_thickness_m: float = 0.02
    clearance_m: float = 0.004

    def __post_init__(self) -> None:
        if not (
            0.10 <= self.vehicle_width_m < self.width_m <= 0.45
            and 0.12 <= self.vehicle_length_m < self.depth_m <= 0.65
            and 0 <= self.rear_overhang_m < self.vehicle_length_m
            and 0.09 <= self.wheelbase_m < self.vehicle_length_m
            and 0.2 <= self.max_steer_rad <= 0.75
            and 0 <= self.rear_sensor_inset_m <= self.vehicle_length_m / 2
            and 0.07 <= self.rear_min_m <= 0.30
            and 0 <= self.wall_setback_m <= 0.10
            and 0.01 <= self.boundary_thickness_m <= 0.05
            and 0.002 <= self.clearance_m <= 0.035
        ):
            raise ValueError("Implausible vehicle or parking-bay geometry")


@dataclass(frozen=True, slots=True)
class Maneuver:
    distance_m: float
    steering: int
    end: Pose
    samples: tuple[Pose, ...]


class _Bay:
    def __init__(self, geometry: BayGeometry) -> None:
        self.g = geometry
        self.half_width = geometry.width_m / 2
        self.half_depth = geometry.depth_m / 2
        self.outer_wall = self.half_width + geometry.wall_setback_m
        self.half_body = geometry.vehicle_width_m / 2 + geometry.clearance_m
        self.half_length = geometry.vehicle_length_m / 2 + geometry.clearance_m
        self.axle_delta = geometry.vehicle_length_m / 2 - geometry.rear_overhang_m
        self.marker_center = self.half_depth + geometry.boundary_thickness_m / 2
        self.marker_half = geometry.boundary_thickness_m / 2
        self.rear_sensor = geometry.rear_sensor_inset_m - geometry.rear_overhang_m
        self.corner_radius = hypot(
            geometry.vehicle_width_m / 2,
            max(geometry.rear_overhang_m, geometry.vehicle_length_m - geometry.rear_overhang_m),
        )
        self.curve = {
            steering: tan(geometry.max_steer_rad * steering / 1000) / geometry.wheelbase_m
            for steering in (-1000, -500, 0, 500, 1000)
        }

    def free(self, x: float, z: float, sine: float, cosine: float) -> bool:
        car_x = x + self.axle_delta * sine
        car_z = z + self.axle_delta * cosine
        a, b = abs(sine), abs(cosine)
        body_x = b * self.half_body + a * self.half_length
        body_z = a * self.half_body + b * self.half_length
        if car_x + body_x >= self.outer_wall:
            return False
        if abs(car_x) > body_x + self.half_width:
            return True

        # Separating axes: world x/z and the vehicle's lateral/forward axes.
        lateral = self.half_body + b * self.half_width + a * self.marker_half
        forward = self.half_length + a * self.half_width + b * self.marker_half
        for marker_z in (-self.marker_center, self.marker_center):
            delta_z = car_z - marker_z
            if (
                abs(delta_z) <= body_z + self.marker_half
                and abs(car_x * cosine - delta_z * sine) <= lateral
                and abs(car_x * sine + delta_z * cosine) <= forward
            ):
                return False
        return True

    def clear_reverse(self, x: float, z: float, sine: float, cosine: float) -> bool:
        sensor_x = x + self.rear_sensor * sine
        sensor_z = z + self.rear_sensor * cosine
        end_x = sensor_x - self.g.rear_min_m * sine
        end_z = sensor_z - self.g.rear_min_m * cosine
        if max(sensor_x, end_x) >= self.outer_wall:
            return False
        for marker_z in (-self.marker_center, self.marker_center):
            minimum = marker_z - self.marker_half
            maximum = marker_z + self.marker_half
            if max(sensor_z, end_z) < minimum or min(sensor_z, end_z) > maximum:
                continue
            if abs(cosine) < 1e-9:
                if max(sensor_x, end_x) >= -self.half_width and min(sensor_x, end_x) <= self.half_width:
                    return False
                continue
            ratios = [(sensor_z - bound) / (self.g.rear_min_m * cosine) for bound in (minimum, maximum)]
            enter = max(0.0, min(ratios))
            leave = min(1.0, max(ratios))
            first = sensor_x + (end_x - sensor_x) * enter
            last = sensor_x + (end_x - sensor_x) * leave
            if max(first, last) >= -self.half_width and min(first, last) <= self.half_width:
                return False
        return True

    def trace(self, pose: Pose, distance: float, steering: int, *, samples: bool) -> Pose | Maneuver | None:
        x0, z0, yaw0 = pose.x_m, pose.z_m, pose.yaw_rad
        sin0, cos0 = sin(yaw0), cos(yaw0)
        if distance < 0 and not self.clear_reverse(x0, z0, sin0, cos0):
            return None
        curvature = self.curve.get(steering)
        if curvature is None:
            curvature = tan(self.g.max_steer_rad * steering / 1000) / self.g.wheelbase_m
        # Every pose between samples is at most half a sample step away.
        # Include rotation of the furthest body corner within the swept margin.
        sample_step = min(0.005, 1.6 * self.g.clearance_m / (1 + self.corner_radius * abs(curvature)))
        subdivisions = max(1, ceil(abs(distance) / sample_step))
        visits = []
        for index in range(1, subdivisions + 1):
            progressed = distance * index / subdivisions
            yaw = yaw0 + progressed * curvature
            sine, cosine = sin(yaw), cos(yaw)
            if curvature:
                x = x0 + (cos0 - cosine) / curvature
                z = z0 + (sine - sin0) / curvature
            else:
                x = x0 + progressed * sine
                z = z0 + progressed * cosine
            if not self.free(x, z, sine, cosine):
                return None
            if distance < 0 and not self.clear_reverse(x, z, sine, cosine):
                return None
            if samples:
                visits.append(Pose(x, z, yaw))
        finish = Pose(x, z, yaw)
        if samples:
            return Maneuver(distance, steering, finish, tuple(visits))
        return finish

    def parked(self, pose: Pose) -> bool:
        sine, cosine = sin(pose.yaw_rad), cos(pose.yaw_rad)
        if abs(sine) * self.g.wheelbase_m > 0.013 or cosine < 0:
            return False
        car_x = pose.x_m + self.axle_delta * sine
        car_z = pose.z_m + self.axle_delta * cosine
        return (
            abs(car_x) + abs(cosine) * self.half_body + abs(sine) * self.half_length
            < self.half_width - _TERMINAL_LATERAL_MARGIN_M
            and abs(car_z) + abs(sine) * self.half_body + abs(cosine) * self.half_length < self.half_depth
        )


def checked_maneuver(pose: Pose, distance_m: float, steering: int, geometry: BayGeometry) -> Maneuver | None:
    """Verify an individual signed arc at ≤5 mm intervals, including its reverse ray."""
    if (not all(isfinite(value) for value in (pose.x_m, pose.z_m, pose.yaw_rad, distance_m))
            or abs(distance_m) > 2 or not -1000 <= steering <= 1000):
        raise ValueError("Invalid parking maneuver")
    bay = _Bay(geometry)
    if not bay.free(pose.x_m, pose.z_m, sin(pose.yaw_rad), cos(pose.yaw_rad)):
        return None
    return bay.trace(pose, distance_m, steering, samples=True)


def plan_parking(
    start: Pose, geometry: BayGeometry, *, search_limit: int = 20_000,
    step_m: float = 0.04,
) -> tuple[Maneuver, ...] | None:
    """Search bounded signed bicycle arcs from an observed lane-side entry pose.

    The entry is on the negative-x side of the bay. Reflect a left-hand
    approach and mirror the returned steering before sending it to the servo.
    A return of None means no plan was found within the model and search budget.
    """
    if not all(isfinite(value) for value in (start.x_m, start.z_m, start.yaw_rad, step_m)):
        raise ValueError("Parking start and step must be finite")
    if not 0.015 <= step_m <= 0.04 or not 1 <= search_limit <= 50_000:
        raise ValueError("Invalid parking search budget or arc step")
    bay = _Bay(geometry)
    if (
        not -.65 <= start.x_m <= bay.outer_wall
        or not -.26 <= start.z_m <= .60 or abs(start.yaw_rad) > .55
        or not bay.free(start.x_m, start.z_m, sin(start.yaw_rad), cos(start.yaw_rad))
    ):
        return None
    if bay.parked(start):
        return ()

    def key(pose: Pose, direction: int) -> tuple[int, int, int, int]:
        return round(pose.x_m / .007), round(pose.z_m / .008), round(pose.yaw_rad / .045), direction

    def score(pose: Pose) -> float:
        return (
            hypot(2.5 * (pose.x_m + .020), pose.z_m + bay.axle_delta)
            + .24 * abs(pose.yaw_rad)
        )

    def within_search(pose: Pose) -> bool:
        return (
            max(-.76, start.x_m - .24) <= pose.x_m < bay.outer_wall
            and min(-.43, start.z_m - .35) <= pose.z_m <= max(.62, start.z_m + .17)
            and abs(pose.yaw_rad) <= 1.05
        )

    serial = count()
    initial = (start, 0.0, 0, 0, None)
    heap = [(0.0, next(serial), initial)]
    best = {key(start, 0): 0.0}
    for _ in range(search_limit):
        if not heap:
            break
        _, _, node = heappop(heap)
        pose, paid, last_direction, last_steering, parent = node
        if paid > best[key(pose, last_direction)] + 1e-9:
            continue
        if bay.parked(pose):
            arcs = []
            while parent is not None:
                arcs.append((step_m * last_direction, last_steering))
                pose, paid, last_direction, last_steering, parent = parent
            merged: list[tuple[float, int]] = []
            for distance, steering in reversed(arcs):
                if merged and merged[-1][1] == steering and merged[-1][0] * distance > 0:
                    merged[-1] = (merged[-1][0] + distance, steering)
                else:
                    merged.append((distance, steering))
            plan = []
            pose = start
            for distance, steering in merged:
                segment = bay.trace(pose, distance, steering, samples=True)
                if segment is None:
                    return None
                plan.append(segment)
                pose = segment.end
            return tuple(plan) if bay.parked(pose) else None

        for direction in (-1, 1):
            direction_cost = .080 if last_direction not in (0, direction) else 0.0
            for steering in (0, -1000, 1000, -500, 500):
                candidate = bay.trace(pose, step_m * direction, steering, samples=False)
                if candidate is None or not within_search(candidate):
                    continue
                cost = paid + step_m + direction_cost + (.025 if steering != last_steering else 0)
                candidate_key = key(candidate, direction)
                if cost >= best.get(candidate_key, float("inf")) - 1e-9:
                    continue
                best[candidate_key] = cost
                next_node = (candidate, cost, direction, steering, node)
                heappush(heap, (cost + 2.5 * score(candidate), next(serial), next_node))
    return None
