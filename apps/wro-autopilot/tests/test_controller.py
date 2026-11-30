"""Exercise the host controller with deterministic observations and wire frames."""

import unittest

from wro_autopilot.controller import Controller, CourseProgress, ParkingExecution, Settings
from wro_autopilot.parking import Maneuver, Pose
from wro_autopilot.model import CourseLine, Drive, Observation, Telemetry, TrafficSign
from wro_autopilot.protocol import TelemetryReader, command, frame, newer


def view(now, *, markings=(), signs=(), left=-0.36, right=0.36):
    return Observation(now, 0.0, 0.0, 0.95, left, right, markings, signs)


def telemetry(now, sequence=0, *, ticks=0, state=1, reason=0, rear_mm=300):
    return Telemetry(sequence, int(now * 1000), ticks, state, reason, sequence, rear_mm, now)


class ProtocolTests(unittest.TestCase):
    def test_protocol_vectors_and_command_bounds(self):
        self.assertEqual(frame("123456789"), b"123456789,29B1\n")
        self.assertEqual(command(65536, Drive(-1000, 1000)), frame("D,0,-1000,1000"))
        self.assertEqual(command(7, Drive(stop=True)), frame("E,7"))
        with self.assertRaises(ValueError):
            command(8, Drive(-1001, 0))
        self.assertTrue(newer(0, 65535))
        self.assertFalse(newer(0, 0))
        self.assertFalse(newer(0x8000, 0))
        self.assertFalse(newer(65535, 0))

    def test_fragmented_or_rejected_frames_cannot_refresh_telemetry(self):
        reader = TelemetryReader()
        first = frame("T,65535,400,28,1,0,9,350")
        self.assertIsNone(reader.feed(first[:11], 1.0))
        original = reader.feed(first[11:], 1.1)
        self.assertEqual(original, Telemetry(65535, 400, 28, 1, 0, 9, 350, 1.1))
        rejected = (
            first,
            frame("T,65534,450,28,1,0,9,350"),
            frame("T,0,450,28,3,0,9,350"),
            frame("T,0,450,28,1,0,9,65536"),
            b"T,0,450,28,1,0,9,350,0000\n",
            b"X" * 110 + frame("T,0,450,28,1,0,9,350"),
        )
        for invalid in rejected:
            with self.subTest(invalid=invalid):
                self.assertIs(reader.feed(invalid, 1.2), original)
        after_wrap = reader.feed(frame("T,0,450,29,1,0,10,349"), 1.3)
        self.assertEqual(after_wrap, Telemetry(0, 450, 29, 1, 0, 10, 349, 1.3))


class ControllerWatchdogTests(unittest.TestCase):
    def test_waiting_stays_neutral_until_fresh_armed_telemetry(self):
        controller = Controller()
        self.assertEqual(controller.update(view(0.20), telemetry(0.0), 0.20), Drive())
        self.assertEqual(controller.update(view(0.22), telemetry(0.22, 1, state=0), 0.22), Drive())
        self.assertEqual(controller.phase, "waiting")
        output = controller.update(view(0.26), telemetry(0.26, 2), 0.26)
        self.assertGreater(output.speed, 0)
        self.assertEqual(controller.phase, "track")

    def test_loss_of_telemetry_latches_emergency_stop(self):
        controller = Controller()
        controller.update(view(0.0), telemetry(0.0), 0.0)
        self.assertEqual(controller.update(view(0.20), telemetry(0.0), 0.20), Drive(stop=True))
        self.assertEqual(controller.fault, "telemetry_stale")
        self.assertEqual(controller.update(view(0.21), telemetry(0.21, 1), 0.21), Drive(stop=True))

    def test_camera_staleness_stops_movement_then_latches_if_persistent(self):
        controller = Controller()
        controller.update(view(0.0), telemetry(0.0), 0.0)
        self.assertEqual(controller.update(view(0.0), telemetry(0.24, 1), 0.24), Drive())
        self.assertGreater(controller.update(view(0.28), telemetry(0.28, 2), 0.28).speed, 0)
        self.assertEqual(controller.update(None, telemetry(0.54, 3), 0.54), Drive())
        self.assertEqual(controller.update(view(0.28), telemetry(0.95, 4), 0.95), Drive(stop=True))
        self.assertEqual(controller.fault, "perception_lost")

    def test_round_timeout_cannot_be_cleared_by_new_observation(self):
        controller = Controller(Settings(race_seconds=0.35))
        controller.update(view(0.0), telemetry(0.0), 0.0)
        self.assertEqual(controller.update(view(0.36), telemetry(0.36, 1), 0.36), Drive(stop=True))
        self.assertEqual(controller.fault, "round_timeout")
        self.assertEqual(controller.update(view(0.40), telemetry(0.40, 2), 0.40), Drive(stop=True))

    def test_encoder_counter_wraps_and_implausible_jump_latches(self):
        controller = Controller()
        controller.update(view(0.0), telemetry(0.0, ticks=0xFFFFFFFE), 0.0)
        output = controller.update(view(0.10), telemetry(0.10, 1, ticks=1), 0.10)
        self.assertGreater(output.speed, 0)
        self.assertAlmostEqual(controller.distance_m, 3 * controller.settings.meters_per_tick)
        output = controller.update(view(0.12), telemetry(0.12, 2, ticks=200), 0.12)
        self.assertEqual(output, Drive(stop=True))
        self.assertEqual(controller.fault, "encoder_implausible")

    def test_mcu_latch_is_propagated(self):
        controller = Controller()
        controller.update(view(0.0), telemetry(0.0), 0.0)
        output = controller.update(view(0.10), telemetry(0.10, 1, state=2, reason=3), 0.10)
        self.assertEqual(output, Drive(stop=True))
        self.assertEqual(controller.fault, "motor_controller_3")


class CourseProgressTests(unittest.TestCase):
    def test_requires_two_ordered_views_and_rear_clearance_then_alternation(self):
        course = CourseProgress(rear_overhang=0.042)
        first = view(1.00, markings=(CourseLine("orange", 0.20, 0.90),))
        self.assertFalse(course.advance(first, 0.0))
        self.assertFalse(course.advance(first, 0.01))
        self.assertFalse(course.advance(view(0.99, markings=first.markings), 0.02))
        self.assertFalse(course.advance(view(1.02), 0.30))
        self.assertEqual(course.count, 0)

        self.assertFalse(course.advance(view(1.10, markings=first.markings), 0.30))
        second = view(1.14, markings=(CourseLine("orange", 0.18, 0.91),))
        self.assertFalse(course.advance(second, 0.32))
        self.assertFalse(course.advance(view(1.20), 0.50))
        self.assertFalse(course.advance(view(1.25), 0.55))
        self.assertTrue(course.advance(view(1.30), 0.558))
        self.assertEqual(course.count, 1)
        self.assertEqual(course.direction, "clockwise")

        for stamp, distance in ((1.40, 0.60), (1.44, 0.62), (1.50, 0.87)):
            self.assertFalse(course.advance(view(stamp, markings=first.markings), distance))
        self.assertEqual(course.count, 1)
        self.assertFalse(course.advance(view(1.56, markings=(CourseLine("blue", .20, .90),)), .90))
        self.assertFalse(course.advance(view(1.60, markings=(CourseLine("blue", .18, .90),)), .92))
        self.assertTrue(course.advance(view(1.71), 1.16))
        self.assertEqual(course.count, 2)

    def test_open_run_reaches_three_laps_and_terminal_stop(self):
        controller = Controller(Settings(challenge="open"))
        sequence = 0
        wheel = 0

        def step(delta_ticks=0, markings=()):
            nonlocal sequence, wheel
            wheel += delta_ticks
            now = 0.10 * sequence
            output = controller.update(view(now, markings=markings), telemetry(now, sequence, ticks=wheel), now)
            sequence += 1
            return output

        self.assertGreater(step().speed, 0)
        for index in range(24):
            color = "blue" if index % 2 == 0 else "orange"
            step(10, (CourseLine(color, 0.20, 0.95),))
            step(10, (CourseLine(color, 0.15, 0.95),))
            for _ in range(5):
                step(10)
            self.assertEqual(controller.transitions, index + 1)
        self.assertEqual(controller.laps, 3)
        self.assertEqual(controller.phase, "open_finish")
        for _ in range(4):
            output = step(10)
        self.assertEqual(output.speed, 0)
        self.assertEqual(controller.phase, "finished")
        self.assertEqual(step().speed, 0)
        self.assertEqual(step(10).speed, 0)


class ObstacleAndParkingTests(unittest.TestCase):
    def test_traffic_signs_choose_required_side_and_hold_pass_through_occlusion(self):
        for color, sign_side in (("red", 1), ("green", -1)):
            with self.subTest(color=color):
                controller = Controller(Settings(challenge="obstacle"))
                sign = TrafficSign(color, 0.0, 0.25, 0.025, 0.95)
                first = controller.update(view(0.0, signs=(sign,)), telemetry(0.0), 0.0)
                self.assertGreater(sign_side * first.steering, 0)
                missing = controller.update(view(0.10), telemetry(0.10, 1, ticks=5), 0.10)
                self.assertGreater(sign_side * missing.steering, 0)
                self.assertLessEqual(missing.speed, controller.settings.obstacle)

    def test_required_side_without_clearance_stops_instead_of_passing_other_side(self):
        for color, x in (("red", 0.10), ("green", -0.10)):
            with self.subTest(color=color):
                controller = Controller(Settings(challenge="obstacle"))
                sign = TrafficSign(color, x, 0.25, 0.025, 0.95)
                output = controller.update(view(0.0, signs=(sign,), left=-0.14, right=0.14), telemetry(0.0), 0.0)
                self.assertEqual(output, Drive(stop=True))
                self.assertEqual(controller.fault, "obstacle_corridor_blocked")

    def test_unknown_reverse_clearance_holds_and_persistent_loss_latches(self):
        controller = Controller(Settings(challenge="obstacle"))
        controller.update(view(0.0), telemetry(0.0), 0.0)
        # Start from a verified pull-up and test the actual reverse update path.
        controller.phase = "parking"
        controller._parking_execution = ParkingExecution(
            (Maneuver(-.12, 1000, Pose(0, 0, 0), ()),), 1, 0, -.3,
        )
        self.assertEqual(controller.update(view(0.10), telemetry(0.10, 1, rear_mm=0), 0.10), Drive())
        clear = controller.update(view(0.20), telemetry(0.20, 2, rear_mm=250), 0.20)
        self.assertLess(clear.speed, 0)
        self.assertGreater(clear.steering, 0)
        self.assertEqual(controller.update(view(0.30), telemetry(0.30, 3, rear_mm=60), 0.30), Drive())
        self.assertEqual(controller.update(view(0.80), telemetry(0.80, 4, rear_mm=0), 0.80), Drive(stop=True))
        self.assertEqual(controller.fault, "rear_clearance")
        self.assertEqual(controller.update(view(0.90), telemetry(0.90, 5), 0.90), Drive(stop=True))

    def test_completed_reverse_changes_segment_even_when_rear_clearance_becomes_low(self):
        controller = Controller()
        controller.update(view(0.), telemetry(0.), 0.)
        controller.phase = "parking"
        pose = Pose(0, 0, 0)
        execution = ParkingExecution((Maneuver(-.04, -500, pose, ()), Maneuver(.04, 500, pose, ())),
                                     1, 0., -.3, segment_start=0.)
        controller._parking_execution = execution
        controller._direction = -1
        drive = controller.update(view(.1), telemetry(.1, 1, ticks=8, rear_mm=95), .1)
        self.assertEqual(drive.speed, 0)
        self.assertEqual(execution.index, 1)
        self.assertGreater(controller.update(view(.4), telemetry(.4, 2, ticks=8, rear_mm=95), .4).speed, 0)


if __name__ == "__main__":
    unittest.main()
