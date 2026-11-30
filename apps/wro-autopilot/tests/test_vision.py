"""Synthetic camera fixtures test calibration and detection geometry, without hardware."""

from pathlib import Path
import tomllib

import cv2
import numpy as np
import pytest

from wro_autopilot.vision import Vision


CONFIG = {
    "image_size": [640, 480],
    "image_points": [[80, 460], [560, 460], [560, 100], [80, 100]],
    "ground_points": [[-1.0, 0.15], [1.0, 0.15], [1.0, 1.65], [-1.0, 1.65]],
    "lookahead_m": 0.50,
}


def pixel(x, z):
    return round(320 + 240 * x), round(460 - 240 * (z - 0.15))


def canvas():
    return np.full((480, 640, 3), 240, dtype=np.uint8)


def polygon(image, points, color):
    pixels = np.asarray([pixel(x, z) for x, z in points], dtype=np.int32)
    cv2.fillPoly(image, [pixels], color)


def obstacle(image, x, z, width, color):
    left, base = pixel(x - width / 2, z)
    right, _ = pixel(x + width / 2, z)
    cv2.rectangle(image, (left, base - 28), (right, base), color, cv2.FILLED)


def test_calibrated_lane_has_signed_offset_and_heading():
    image = canvas()
    polygon(image, [(-0.63, 0.15), (-0.48, 0.15), (-0.21, 1.25), (-0.36, 1.25)], (14, 14, 14))
    polygon(image, [(0.44, 0.15), (0.59, 0.15), (0.86, 1.25), (0.71, 1.25)], (14, 14, 14))
    perception = Vision(CONFIG)
    result = perception.observe(image, 9.0)

    assert result.timestamp == 9.0
    assert result.lane_confidence > 0.9
    assert result.center_error_m == pytest.approx(0.065, abs=0.015)
    assert result.heading_error_rad == pytest.approx(0.24, abs=0.04)
    assert result.left_bound_m == pytest.approx(-0.39, abs=0.02)
    assert result.right_bound_m == pytest.approx(0.53, abs=0.02)

    scaled = perception.observe(cv2.resize(image, (320, 240), interpolation=cv2.INTER_NEAREST), 10.0)
    assert scaled.center_error_m == pytest.approx(result.center_error_m, abs=0.02)
    assert scaled.heading_error_rad == pytest.approx(result.heading_error_rad, abs=0.03)


def test_one_wall_estimate_has_capped_confidence_and_nominal_width():
    image = canvas()
    polygon(image, [(-0.55, 0.15), (-0.42, 0.15), (-0.42, 1.2), (-0.55, 1.2)], (20, 20, 20))
    observation = Vision(CONFIG).observe(image, 4.0)

    assert 0.39 < observation.lane_confidence <= 0.57
    assert observation.right_bound_m - observation.left_bound_m == pytest.approx(0.82)


def test_line_distances_sign_positions_and_red_hue_wrap():
    image = canvas()
    polygon(image, [(-0.35, 0.26), (0.34, 0.30), (0.34, 0.32), (-0.35, 0.28)], (0, 128, 255))
    polygon(image, [(-0.32, 1.21), (0.30, 1.17), (0.30, 1.19), (-0.32, 1.23)], (255, 0, 0))
    # OpenCV BGR of RGB(238,39,55) is near the upper red hue wrap.
    obstacle(image, -0.22, 0.51, 0.05, (55, 39, 238))
    obstacle(image, 0.19, 0.78, 0.05, (44, 214, 68))
    obstacle(image, 0.40, 0.85, 0.22, (55, 39, 238))
    result = Vision(CONFIG).observe(image, 1.5)

    assert [line.color for line in result.markings] == ["orange", "blue"]
    assert [line.distance_m for line in result.markings] == pytest.approx([0.29, 1.20], abs=0.03)
    assert min(line.confidence for line in result.markings) > 0.75
    assert [sign.color for sign in result.signs] == ["red", "green"]
    assert [sign.x_m for sign in result.signs] == pytest.approx([-0.22, 0.19], abs=0.012)
    assert [sign.z_m for sign in result.signs] == pytest.approx([0.51, 0.78], abs=0.012)
    assert min(sign.radius_m for sign in result.signs) >= 0.035


def test_parking_requires_a_pair_with_plausible_geometry():
    image = canvas()
    perception = Vision(CONFIG)
    obstacle(image, 0.30, 0.43, 0.19, (255, 0, 255))
    assert perception.observe(image, 1.0).parking is None

    shifted = image.copy()
    obstacle(shifted, 0.63, 0.78, 0.19, (255, 0, 255))
    assert perception.observe(shifted, 2.0).parking is None

    obstacle(image, 0.31, 0.78, 0.19, (255, 0, 255))
    slot = perception.observe(image, 3.0).parking
    assert slot is not None
    assert slot.x_m == pytest.approx(0.305, abs=0.012)
    assert slot.z_m == pytest.approx(0.605, abs=0.012)
    assert slot.depth_m == pytest.approx(0.33, abs=0.012)
    assert slot.width_m == pytest.approx(0.20)
    assert slot.confidence > 0.8


def test_diagonal_marker_distance_intersects_vehicle_centerline():
    image = canvas()
    polygon(image, [(-0.65, 0.23), (0.10, 0.53), (0.10, 0.55), (-0.65, 0.25)], (0, 128, 255))
    polygon(image, [(-0.70, 0.71), (-0.43, 0.71), (-0.43, 0.73), (-0.70, 0.73)], (255, 0, 0))

    result = Vision(CONFIG).observe(image, 1.0)
    assert [marker.color for marker in result.markings] == ["orange"]
    assert result.markings[0].distance_m == pytest.approx(0.50, abs=0.018)


def test_missing_malformed_and_unsupported_frames_do_not_repeat_stale_detections():
    perception = Vision(CONFIG)
    valid = canvas()
    obstacle(valid, 0.12, 0.50, 0.05, (0, 255, 0))
    assert len(perception.observe(valid, 1.0).signs) == 1

    invalid = [
        None, np.zeros((480, 640), dtype=np.uint8), np.zeros((480, 640, 3), dtype=np.float32),
        np.zeros((480, 640, 3), dtype=np.uint8), np.zeros((640, 480, 3), dtype=np.uint8),
    ]
    for index, frame in enumerate(invalid, start=2):
        observation = perception.observe(frame, float(index))
        assert observation.timestamp == index
        assert observation.lane_confidence == 0
        assert not observation.signs and not observation.markings
        assert observation.parking is None

    with pytest.raises(ValueError, match="timestamp"):
        perception.observe(valid, float("nan"))


def test_default_thresholds_are_configurable_and_calibration_errors_fail_at_startup():
    image = canvas()
    obstacle(image, 0.19, 0.78, 0.05, (44, 214, 68))
    custom = Vision({**CONFIG, "hsv": {"green": [[[84, 90, 70], [93, 255, 255]]]}})
    assert not custom.observe(image, 4.0).signs

    with pytest.raises(ValueError, match="four well-spaced"):
        Vision({**CONFIG, "image_points": [[0, 0], [1, 1], [3, 3], [4, 4]]})
    with pytest.raises(ValueError, match="consistent corresponding order"):
        Vision({**CONFIG, "image_points": [[80, 460], [560, 460], [80, 100], [560, 100]]})
    with pytest.raises(ValueError, match="HSV"):
        Vision({**CONFIG, "hsv": {"red": [[[0, 0, 0], [180, 255, 255]]]}})


def test_reference_calibration_sees_a_projected_meter_wide_corridor():
    config_path = Path(__file__).resolve().parents[1] / "config" / "vision-reference.toml"
    with config_path.open("rb") as source:
        config = tomllib.load(source)["vision"]
    perception = Vision(config)
    assert perception.observe(np.zeros((480, 640, 3), dtype=np.uint8), 8.7).lane_confidence == 0

    ground_to_image = cv2.getPerspectiveTransform(
        np.asarray(config["ground_points"], dtype=np.float32),
        np.asarray(config["image_points"], dtype=np.float32),
    )
    image = canvas()
    geometries = [
        ([(-0.60, 0.26), (-0.50, 0.26), (-0.50, 1.5), (-0.60, 1.5)], (14, 14, 14)),
        ([(0.50, 0.26), (0.60, 0.26), (0.60, 1.5), (0.50, 1.5)], (14, 14, 14)),
        ([(-0.43, 0.34), (0.43, 0.34), (0.43, 0.36), (-0.43, 0.36)], (0, 128, 255)),
    ]
    for vertices, color in geometries:
        projected = cv2.perspectiveTransform(np.asarray([vertices], dtype=np.float32), ground_to_image)
        cv2.fillPoly(image, np.rint(projected).astype(np.int32), color)

    result = perception.observe(image, 10)
    assert result.lane_confidence > 0.70
    assert result.left_bound_m == pytest.approx(-0.50, abs=0.02)
    assert result.right_bound_m == pytest.approx(0.50, abs=0.02)
    assert result.markings[0].distance_m == pytest.approx(0.35, abs=0.02)
