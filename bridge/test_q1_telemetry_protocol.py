from __future__ import annotations

import ast
import math
from pathlib import Path
import unittest

from q1_telemetry_protocol import (
    Q1_ACTIVE_JOINT_NAMES,
    T1_ACTIVE_JOINT_NAMES,
    build_snapshot,
)


def complete_joints() -> dict[str, dict[str, float]]:
    return {
        name: {"position": index / 100, "velocity": 0.0, "effort": 0.0}
        for index, name in enumerate(Q1_ACTIVE_JOINT_NAMES)
    }


def complete_t1_joints() -> dict[str, dict[str, float]]:
    return {
        name: {"position": index / 100, "velocity": 0.0, "effort": 0.0}
        for index, name in enumerate(T1_ACTIVE_JOINT_NAMES)
    }


class SnapshotTests(unittest.TestCase):
    def build(self, **overrides):
        values = {
            "sequence": 1,
            "joints": complete_joints(),
            "joint_received_at": 10.0,
            "bms": {
                "soc": 87,
                "charging": False,
                "voltageMv": 24000,
                "temperatureC": 31.5,
            },
            "bms_received_at": 10.0,
            "imu": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 2.0},
            "imu_received_at": 10.0,
            "low_level": False,
            "now": 10.2,
            "robot_model": "q1",
            "source_timestamp_ns": 123,
        }
        values.update(overrides)
        return build_snapshot(**values)

    def test_complete_high_level_snapshot(self):
        snapshot = self.build()
        self.assertEqual(snapshot["quality"], "ok")
        self.assertEqual(snapshot["robotModel"], "q1")
        self.assertEqual(len(snapshot["joints"]), 22)
        self.assertEqual(snapshot["bms"]["soc"], 87)
        self.assertAlmostEqual(snapshot["imu"]["w"], 1.0)
        self.assertFalse(snapshot["stale"])

    def test_extra_joint_is_ignored(self):
        joints = complete_joints()
        joints["head_joint"] = {"position": 9.0}
        snapshot = self.build(joints=joints)
        self.assertNotIn("head_joint", snapshot["joints"])
        self.assertEqual(snapshot["quality"], "ok")

    def test_t1_snapshot_uses_fourteen_active_joints(self):
        snapshot = self.build(
            robot_model="t1",
            joints=complete_t1_joints(),
        )
        self.assertEqual(snapshot["quality"], "ok")
        self.assertEqual(snapshot["robotModel"], "t1")
        self.assertEqual(len(snapshot["joints"]), 14)
        self.assertIn("RL_FOOT_Joint", snapshot["joints"])
        self.assertNotIn("FL_FOOT_Joint", snapshot["joints"])

    def test_t1_does_not_accept_q1_joint_contract(self):
        snapshot = self.build(robot_model="t1", joints=complete_joints())
        self.assertEqual(snapshot["quality"], "incomplete")
        self.assertEqual(len(snapshot["missingJoints"]), 14)

    def test_unknown_robot_model_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "unsupported robot model"):
            self.build(robot_model="unknown")

    def test_missing_active_joint_is_incomplete(self):
        joints = complete_joints()
        joints.pop("left_knee_joint")
        snapshot = self.build(joints=joints)
        self.assertEqual(snapshot["quality"], "incomplete")
        self.assertEqual(snapshot["missingJoints"], ["left_knee_joint"])

    def test_low_level_waits_for_imu(self):
        snapshot = self.build(
            low_level=True,
            imu=None,
            imu_received_at=None,
        )
        self.assertEqual(snapshot["quality"], "waiting")

    def test_old_data_is_stale(self):
        snapshot = self.build(
            now=11.5,
            bms_received_at=10.0,
            bms_stale_seconds=5.0,
        )
        self.assertEqual(snapshot["quality"], "stale")
        self.assertTrue(snapshot["stale"])
        self.assertGreaterEqual(snapshot["oldestAgeMs"], 1500)

    def test_slow_bms_does_not_invalidate_fresh_joints(self):
        snapshot = self.build(
            joint_received_at=11.9,
            imu_received_at=11.9,
            bms_received_at=10.0,
            now=12.0,
        )
        self.assertEqual(snapshot["quality"], "ok")
        self.assertFalse(snapshot["bmsStale"])
        self.assertGreaterEqual(snapshot["bmsAgeMs"], 1900)

    def test_very_old_bms_is_stale(self):
        snapshot = self.build(
            joint_received_at=15.9,
            imu_received_at=15.9,
            bms_received_at=10.0,
            now=16.0,
        )
        self.assertEqual(snapshot["quality"], "stale")
        self.assertTrue(snapshot["bmsStale"])

    def test_invalid_quaternion_is_omitted(self):
        snapshot = self.build(imu={"x": 0.0, "y": 0.0, "z": 0.0, "w": 0.0})
        self.assertIsNone(snapshot["imu"])

    def test_values_remain_finite(self):
        snapshot = self.build()
        self.assertTrue(all(math.isfinite(item["position"]) for item in snapshot["joints"].values()))

    def test_bridge_has_no_control_creators(self):
        source = Path(__file__).with_name("q1_telemetry_bridge.py").read_text(
            encoding="utf-8"
        )
        tree = ast.parse(source)
        forbidden = {"create_publisher", "create_client"}
        calls = {
            node.func.attr
            for node in ast.walk(tree)
            if isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
        }
        self.assertTrue(forbidden.isdisjoint(calls))


if __name__ == "__main__":
    unittest.main()
