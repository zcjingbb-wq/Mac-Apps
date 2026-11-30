"""Exercise the physical-motion simulation through its public entry point."""

import unittest

from wro_autopilot.controller import Settings
from wro_autopilot.sim import run


class ClosedLoopTests(unittest.TestCase):
    def test_open_runs_three_geometric_laps_from_every_straight(self):
        seeds = (2026, 2028, 2029, 2031)
        for direction in ("cw", "ccw"):
            starts = set()
            for seed in seeds:
                with self.subTest(direction=direction, seed=seed):
                    result = run("open", direction, seed)
                    starts.add(result.start_side)
                    self.assertTrue(result.passed, result)
                    self.assertEqual(result.laps, 3)
                    self.assertEqual(result.transitions, 24)
                    self.assertIsNone(result.collision)
                    self.assertTrue(result.stopped_in_finish)
                    self.assertLess(result.elapsed_s, 180)
            self.assertEqual(starts, {0, 1, 2, 3})

    def test_obstacle_round_parks_the_full_footprint_in_both_directions(self):
        for direction in ("cw", "ccw"):
            with self.subTest(direction=direction):
                result = run("obstacle", direction, 2032)
                self.assertTrue(result.passed, result)
                self.assertEqual(result.laps, 3)
                self.assertEqual(result.wrong_side, 0)
                self.assertIsNone(result.collision)
                self.assertTrue(result.parked)
                self.assertLess(result.elapsed_s, 180)

    def test_early_stop_in_starting_area_is_not_a_completed_round(self):
        result = run("open", "ccw", 2026, Settings(race_seconds=0.5))
        self.assertEqual(result.fault, "round_timeout")
        self.assertEqual(result.laps, 0)
        self.assertFalse(result.stopped_in_finish)
        self.assertFalse(result.passed)


if __name__ == "__main__":
    unittest.main()
