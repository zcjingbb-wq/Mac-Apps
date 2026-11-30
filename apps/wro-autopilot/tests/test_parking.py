from math import cos, hypot, sin

import pytest

from wro_autopilot.parking import BayGeometry, Pose, checked_maneuver, plan_parking


BAY = BayGeometry(
    width_m=.20, depth_m=.30, vehicle_width_m=.125, vehicle_length_m=.20,
    rear_overhang_m=.042, wheelbase_m=.16, max_steer_rad=.50,
    rear_min_m=.10, rear_sensor_inset_m=.06,
)


def _footprint(pose):
    sine, cosine = sin(pose.yaw_rad), cos(pose.yaw_rad)
    half_vehicle_width = BAY.vehicle_width_m / 2
    return [
        (pose.x_m + lateral * cosine + depth * sine,
         pose.z_m - lateral * sine + depth * cosine)
        for lateral in (-half_vehicle_width, half_vehicle_width)
        for depth in (-BAY.rear_overhang_m, BAY.vehicle_length_m - BAY.rear_overhang_m)
    ]


@pytest.mark.parametrize("start", [Pose(-.21, .30, 0), Pose(-.19, .32, -.08), Pose(-.22, .28, 0)])
def test_nominal_and_offset_starts_find_a_collision_checked_multi_point_route(start):
    path = plan_parking(start, BAY)

    assert path is not None and 4 <= len(path) <= 13
    assert any(segment.distance_m < 0 for segment in path)
    assert any(segment.distance_m > 0 for segment in path)
    pose = start
    for segment in path:
        replay = checked_maneuver(pose, segment.distance_m, segment.steering, BAY)
        assert replay == segment
        for sample in segment.samples:
            assert hypot(sample.x_m - pose.x_m, sample.z_m - pose.z_m) <= .0050001
            assert all(x < BAY.width_m / 2 + BAY.wall_setback_m for x, _ in _footprint(sample))
            pose = sample
        assert pose == segment.end
    assert all(abs(x) < BAY.width_m / 2 and abs(z) < BAY.depth_m / 2 for x, z in _footprint(pose))
    assert abs(sin(pose.yaw_rad)) * BAY.wheelbase_m < .02


def test_reverse_guard_rejects_geometrically_clear_motion_and_forward_exit_remains_available():
    pose = Pose(-.01, -.073, 0)
    assert checked_maneuver(pose, -.010, 0, BAY) is None
    assert checked_maneuver(pose, .010, 0, BAY) is not None


def test_start_and_search_constraints():
    assert plan_parking(Pose(-.01, -.058, 0), BAY) == ()
    assert plan_parking(Pose(.20, .25, 0), BAY) is None
    assert plan_parking(Pose(-.21, .30, 0), BAY, search_limit=1) is None
    with pytest.raises(ValueError, match="finite"):
        plan_parking(Pose(float("nan"), .30, 0), BAY)
