"""Single-frame perception for a rigidly mounted onboard BGR camera.

Distances describe ground contact in the vehicle frame: x points right, z
points forward. A frame without defensible evidence never reuses the previous
frame's lane, marker, sign, or parking measurements.
"""

from collections.abc import Mapping
from math import atan, exp, isfinite

import cv2
import numpy as np

from .model import CourseLine, Observation, ParkingSlot, TrafficSign


# OpenCV hue uses [0, 179]. Two bands cover the red hue wraparound.
_DEFAULT_HSV = {
    "wall": (((0, 0, 0), (179, 255, 79)),),
    "red": (((0, 115, 75), (8, 255, 255)), ((165, 115, 75), (179, 255, 255))),
    "green": (((42, 85, 65), (86, 255, 255)),),
    "orange": (((9, 105, 80), (28, 255, 255)),),
    "blue": (((95, 100, 70), (132, 255, 255)),),
    "magenta": (((136, 105, 75), (164, 255, 255)),),
}

_KERNEL = np.ones((3, 3), dtype=np.uint8)


def _array(value: object, shape: tuple[int, ...], key: str) -> np.ndarray:
    try:
        array = np.asarray(value, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid vision.{key}") from exc
    if array.shape != shape or not np.isfinite(array).all():
        raise ValueError(f"vision.{key} must be a finite array with shape {shape}")
    return array


def _bands(overrides: Mapping) -> dict[str, tuple[tuple[np.ndarray, np.ndarray], ...]]:
    unsupported = set(overrides) - set(_DEFAULT_HSV)
    if unsupported:
        raise ValueError(f"Unknown HSV targets: {sorted(unsupported)}")
    result = {}
    for color, default in _DEFAULT_HSV.items():
        values = overrides.get(color, default)
        if not isinstance(values, (list, tuple)) or not values:
            raise ValueError(f"vision.hsv.{color} needs at least one [lower, upper] band")
        bands = []
        for value in values:
            lower, upper = _array(value, (2, 3), f"hsv.{color}")
            if (
                (lower < 0).any() or (upper > [179, 255, 255]).any()
                or (upper < lower).any() or (lower % 1).any() or (upper % 1).any()
            ):
                raise ValueError(f"Invalid OpenCV HSV bounds for {color}")
            bands.append((lower.astype(np.uint8), upper.astype(np.uint8)))
        result[color] = tuple(bands)
    return result


def _contours(mask: np.ndarray) -> list[np.ndarray]:
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    return contours


class Vision:
    """Project a calibrated floor plane and identify visible course features."""

    def __init__(self, config: Mapping):
        image_size = _array(config.get("image_size"), (2,), "image_size")
        if np.any(image_size < 32) or np.any(image_size % 1):
            raise ValueError("vision.image_size must contain integer width and height")
        self._image_width, self._image_height = map(int, image_size)
        image = _array(config.get("image_points"), (4, 2), "image_points")
        ground = _array(config.get("ground_points"), (4, 2), "ground_points")
        if np.any(image < 0) or np.any(image >= image_size) or np.any(ground[:, 1] <= 0):
            raise ValueError("Calibration points must be inside the image and ahead of the vehicle")
        image = image.astype(np.float32)
        ground = ground.astype(np.float32)
        image_hull = cv2.convexHull(image)
        ground_hull = cv2.convexHull(ground)
        if (
            len(image_hull) != 4 or len(ground_hull) != 4
            or cv2.contourArea(image_hull) < 0.005 * image_size.prod()
            or cv2.contourArea(ground_hull) < 0.015
        ):
            raise ValueError("Calibration needs four well-spaced corners of a convex ground region")

        self._calibration = cv2.getPerspectiveTransform(image, ground)
        denominator = image @ self._calibration[2, :2] + self._calibration[2, 2]
        recovered = cv2.perspectiveTransform(image[None, :, :], self._calibration)[0]
        if (
            abs(np.linalg.det(self._calibration)) < 1e-12
            or not np.isfinite(self._calibration).all()
            or np.any(np.abs(denominator) < 1e-7)
            or np.any(np.sign(denominator) != np.sign(denominator[0]))
            or not np.allclose(recovered, ground, rtol=1e-5, atol=1e-5)
        ):
            raise ValueError("Image and ground corners are not in a consistent corresponding order")
        self._ground_sign = float(np.sign(denominator[0]))

        self._x_min, self._x_max, self._z_min, self._z_max = _array(
            config.get("bounds", [-1.0, 1.0, 0.15, 1.65]), (4,), "bounds"
        )
        self._ppm = float(config.get("pixels_per_m", 180))
        self._lookahead = float(config.get("lookahead_m", 0.31))
        self._nominal_width = float(config.get("nominal_lane_width_m", 0.82))
        self._min_width, self._max_width = _array(
            config.get("lane_width_range_m", [0.48, 1.18]), (2,), "lane_width_range_m"
        )
        self._near_lane, self._far_lane = _array(
            config.get("lane_fit_range_m", [0.25, 0.78]), (2,), "lane_fit_range_m"
        )
        self._parking_gap_min, self._parking_gap_max = _array(
            config.get("parking_gap_range_m", [0.16, 0.47]), (2,), "parking_gap_range_m"
        )
        self._min_sign_area = float(config.get("min_object_area_px", 22))
        if not (
            -4 <= self._x_min < -0.2 < 0.2 < self._x_max <= 4
            and 0 < self._z_min <= self._near_lane < self._lookahead < self._far_lane <= self._z_max <= 6
            and self._far_lane - self._near_lane >= 0.20
            and 60 <= self._ppm <= 300
            and 0.25 <= self._min_width <= self._nominal_width <= self._max_width <= 2.5
            and 0.10 <= self._parking_gap_min < self._parking_gap_max <= 0.8
            and 4 <= self._min_sign_area <= 2000
        ):
            raise ValueError("Vision bounds, lookahead, sample range or geometry limits are inconsistent")
        overrides = config.get("hsv", {})
        if not isinstance(overrides, Mapping):
            raise ValueError("vision.hsv must be a mapping")
        self._hsv = _bands(overrides)
        self._ground_to_grid = np.array(
            [[self._ppm, 0, -self._x_min * self._ppm],
             [0, -self._ppm, self._z_max * self._ppm],
             [0, 0, 1]], dtype=np.float64,
        )
        self._grid_size = (
            round((self._x_max - self._x_min) * self._ppm) + 1,
            round((self._z_max - self._z_min) * self._ppm) + 1,
        )
        self._zero_column = round(-self._x_min * self._ppm)
        self._lane_depths = np.arange(self._near_lane, self._far_lane + 0.001, 0.045)
        self._lane_rows = np.rint((self._z_max - self._lane_depths) * self._ppm).astype(int)

    def _observed_landmark(self, color: str, hsv: np.ndarray) -> np.ndarray:
        lower, upper = self._hsv[color][0]
        mask = cv2.inRange(hsv, lower, upper)
        for lower, upper in self._hsv[color][1:]:
            mask = cv2.bitwise_or(mask, cv2.inRange(hsv, lower, upper))
        return mask

    def _warp(self, mask: np.ndarray, transform: np.ndarray) -> np.ndarray:
        return cv2.warpPerspective(
            mask, transform, self._grid_size, flags=cv2.INTER_NEAREST,
            borderMode=cv2.BORDER_CONSTANT, borderValue=0,
        )

    def _empty(self, timestamp: float) -> Observation:
        half_width = self._nominal_width / 2
        return Observation(
            timestamp=timestamp, center_error_m=0.0, heading_error_rad=0.0,
            lane_confidence=0.0, left_bound_m=-half_width, right_bound_m=half_width,
        )

    def _wall_fit(self, samples: list[tuple[float, float]]) -> tuple[float, float, float] | None:
        if len(samples) < 4:
            return None
        points = np.asarray(samples, dtype=np.float32)
        slope, vertical, intercept_x, intercept_z = cv2.fitLine(
            points, cv2.DIST_HUBER, 0, 0.01, 0.01
        ).ravel()
        if abs(vertical) < 0.10:
            return None
        slope = float(slope / vertical)
        x_at_lookahead = float(intercept_x + slope * (self._lookahead - intercept_z))
        error = np.abs(points[:, 0] - (x_at_lookahead + slope * (points[:, 1] - self._lookahead)))
        good = points[error < 0.055]
        if len(good) < 4 or np.ptp(good[:, 1]) < 0.135 or abs(slope) > 1.25:
            return None
        if not (
            good[:, 1].min() - 0.15 <= self._lookahead <= good[:, 1].max() + 0.15
            and self._x_min < x_at_lookahead < self._x_max
        ):
            return None
        confidence = float(len(good) / len(self._lane_depths) * exp(-6 * np.median(error[error < 0.055])))
        return x_at_lookahead, slope, confidence

    def _lane(self, black: np.ndarray) -> tuple[float, float, float, float, float]:
        # Require contiguous dark runs and skip slices across a solid central obstruction.
        # The innermost black edge on either side of a bright corridor approximates wall contact.
        left_samples, right_samples = [], []
        minimum_run = max(2, round(0.014 * self._ppm))
        central_width = max(1, round(0.095 * self._ppm))
        for depth, row in zip(self._lane_depths, self._lane_rows, strict=True):
            occupied = black[row] != 0
            central = occupied[self._zero_column - central_width:self._zero_column + central_width + 1]
            if np.mean(central) > 0.4:
                continue
            edges = np.flatnonzero(np.diff(np.r_[False, occupied, False]))
            starts, ends = edges[::2], edges[1::2]
            long_enough = ends - starts >= minimum_run
            left = ends[long_enough & (ends <= self._zero_column)]
            right = starts[long_enough & (starts > self._zero_column)]
            if left.size:
                left_samples.append((self._x_min + (left[-1] - 1) / self._ppm, depth))
            if right.size:
                right_samples.append((self._x_min + right[0] / self._ppm, depth))

        left = self._wall_fit(left_samples)
        right = self._wall_fit(right_samples)
        half_width = self._nominal_width / 2
        if left and right:
            left_x, left_slope, left_quality = left
            right_x, right_slope, right_quality = right
            if self._min_width <= right_x - left_x <= self._max_width and abs(left_slope - right_slope) <= 0.55:
                return (
                    (left_x + right_x) / 2, atan((left_slope + right_slope) / 2),
                    min(left_quality, right_quality), left_x, right_x,
                )
            # When the two detections conflict, trust one only if the evidence differs materially.
            if left_quality > right_quality + 0.30:
                right = None
            elif right_quality > left_quality + 0.30:
                left = None
            else:
                return 0.0, 0.0, 0.0, -half_width, half_width
        if left:
            x, slope, quality = left
            return x + half_width, atan(slope), 0.57 * quality, x, x + self._nominal_width
        if right:
            x, slope, quality = right
            return x - half_width, atan(slope), 0.57 * quality, x - self._nominal_width, x
        return 0.0, 0.0, 0.0, -half_width, half_width

    def _ground_points(self, pixels: np.ndarray, transform: np.ndarray) -> np.ndarray | None:
        homogeneous = np.c_[pixels, np.ones(len(pixels))] @ transform.T
        denominator = homogeneous[:, 2]
        if np.any(denominator * self._ground_sign <= 1e-7):
            return None
        ground = homogeneous[:, :2] / denominator[:, None]
        return ground if np.isfinite(ground).all() else None

    def _object_contacts(
        self, mask: np.ndarray, transform: np.ndarray, area_scale: float,
    ) -> list[tuple[float, float, float, float]]:
        contacts = []
        minimum_area = self._min_sign_area * area_scale
        closed = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, _KERNEL)
        for contour in _contours(closed):
            area = cv2.contourArea(contour)
            x, y, width, height = cv2.boundingRect(contour)
            if area < minimum_area or width < 3 or height < 4:
                continue
            if x <= 0 or x + width >= mask.shape[1] or y + height >= mask.shape[0]:
                continue
            fill = area / (width * height)
            if fill < 0.37:
                continue
            bottom = y + height - 1
            floor_pixels = np.array(
                [[x + (width - 1) / 2, bottom], [x, bottom], [x + width - 1, bottom]],
                dtype=np.float64,
            )
            ground = self._ground_points(floor_pixels, transform)
            if ground is None:
                continue
            x_m, z_m = ground[0]
            if not (self._x_min <= x_m <= self._x_max and self._z_min <= z_m <= self._z_max):
                continue
            span = float(np.linalg.norm(ground[2] - ground[1]))
            confidence = min(1.0, 0.5 * (fill + min(1.0, area / (3 * minimum_area))) + 0.07)
            contacts.append((float(x_m), float(z_m), span, confidence))
        return contacts

    def _signs(
        self, hsv: np.ndarray, transform: np.ndarray, area_scale: float,
    ) -> tuple[TrafficSign, ...]:
        signs = []
        for color in ("red", "green"):
            mask = self._observed_landmark(color, hsv)
            for x, z, width, confidence in self._object_contacts(mask, transform, area_scale):
                # The 50 mm prism can appear wider when its side face becomes visible.
                if 0.022 <= width <= 0.105:
                    signs.append(TrafficSign(color, x, z, max(0.035, width / 2), confidence))
        return tuple(sorted(signs, key=lambda sign: sign.z_m))

    def _markings(self, hsv: np.ndarray, warp: np.ndarray) -> tuple[CourseLine, ...]:
        markings = []
        for color in ("orange", "blue"):
            grid = self._warp(self._observed_landmark(color, hsv), warp)
            grid = cv2.morphologyEx(grid, cv2.MORPH_CLOSE, _KERNEL)
            for contour in _contours(grid):
                _, sides, _ = cv2.minAreaRect(contour)
                short, long = sorted(sides)
                if not (0.12 <= long / self._ppm <= 2.0 and 0.006 <= short / self._ppm <= 0.078):
                    continue
                fill = cv2.contourArea(contour) / (short * long)
                if fill < 0.36 or long / short < 3:
                    continue
                x_pixels = contour[:, 0, 0]
                extension = 0.08 * self._ppm
                if not x_pixels.min() - extension <= self._zero_column <= x_pixels.max() + extension:
                    continue
                horizontal, vertical, x, y = cv2.fitLine(contour, cv2.DIST_L2, 0, 0.01, 0.01).ravel()
                if abs(horizontal) < 0.28:
                    continue
                crossing_row = y + (self._zero_column - x) * vertical / horizontal
                distance = self._z_max - crossing_row / self._ppm
                if not self._z_min <= distance <= self._z_max:
                    continue
                confidence = min(1.0, 0.55 * fill + 0.45 * min(1.0, long / (0.30 * self._ppm)))
                markings.append(CourseLine(color, float(distance), confidence))
        return tuple(sorted(markings, key=lambda marking: marking.distance_m))

    def _parking(self, hsv: np.ndarray, transform: np.ndarray, area_scale: float) -> ParkingSlot | None:
        mask = self._observed_landmark("magenta", hsv)
        boundaries = [
            (x, z, width, quality)
            for x, z, width, quality in self._object_contacts(mask, transform, area_scale)
            if 0.095 <= width <= 0.30
        ]
        parking = None
        for index, (x, z, _, quality) in enumerate(boundaries):
            for other_x, other_z, _, other_quality in boundaries[index + 1:]:
                depth = abs(other_z - z) - 0.02
                sideways_gap = abs(other_x - x)
                if not self._parking_gap_min <= depth <= self._parking_gap_max or sideways_gap > 0.085:
                    continue
                confidence = min(quality, other_quality) * (1.0 - 2.5 * sideways_gap)
                if parking is None or confidence > parking.confidence:
                    parking = ParkingSlot(
                        (x + other_x) / 2, (z + other_z) / 2, depth, 0.20, confidence
                    )
        return parking

    def observe(self, frame: np.ndarray | None, timestamp: float) -> Observation:
        """Measure one captured frame and preserve its monotonic capture timestamp."""
        if not isfinite(timestamp) or timestamp < 0:
            raise ValueError("Vision requires a finite, nonnegative monotonic timestamp")
        if (
            not isinstance(frame, np.ndarray) or frame.dtype != np.uint8
            or frame.ndim != 3 or frame.shape[2] != 3 or min(frame.shape[:2]) < 32
        ):
            return self._empty(timestamp)
        height, width = frame.shape[:2]
        scale_x, scale_y = self._image_width / width, self._image_height / height
        if abs(scale_x / scale_y - 1) > 0.015:
            # A differently cropped capture needs its own calibration.
            return self._empty(timestamp)
        frame_to_ground = self._calibration @ np.diag([scale_x, scale_y, 1])
        warp = self._ground_to_grid @ frame_to_ground
        hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
        black = self._warp(self._observed_landmark("wall", hsv), warp)
        center, heading, confidence, left, right = self._lane(black)
        area_scale = 1 / (scale_x * scale_y)
        return Observation(
            timestamp=timestamp, center_error_m=center, heading_error_rad=heading,
            lane_confidence=confidence, left_bound_m=left, right_bound_m=right,
            markings=self._markings(hsv, warp),
            signs=self._signs(hsv, frame_to_ground, area_scale),
            parking=self._parking(hsv, frame_to_ground, area_scale),
        )
