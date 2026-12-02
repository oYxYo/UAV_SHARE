from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import ble_provision_sidecar as sidecar


class FakeScanner:
    batches = []
    aggregated = []
    discover_batches = []
    discover_timeouts = []

    def __init__(self, detection_callback):
        self.detection_callback = detection_callback
        self.discovered_devices_and_advertisement_data = {}

    async def start(self):
        batch = self.batches.pop(0) if self.batches else []
        for device, advertisement in batch:
            self.detection_callback(device, advertisement)

    async def stop(self):
        aggregated = self.aggregated.pop(0) if self.aggregated else []
        self.discovered_devices_and_advertisement_data = {
            device.address: (device, advertisement) for device, advertisement in aggregated
        }

    @classmethod
    async def discover(cls, timeout=5.0, return_adv=True):
        cls.discover_timeouts.append(timeout)
        batch = cls.discover_batches.pop(0) if cls.discover_batches else []
        return {device.address: (device, advertisement) for device, advertisement in batch}


def device(address: str, name=None):
    return SimpleNamespace(address=address, name=name)


def advertisement(*, local_name=None, service_uuids=(), rssi=-50):
    return SimpleNamespace(
        local_name=local_name,
        service_uuids=list(service_uuids),
        rssi=rssi,
    )


class ScanBudgetTests(unittest.TestCase):
    def test_scan_time_budget_keeps_primary_plus_fallback_within_timeout(self):
        primary, fallback = sidecar.scan_time_budget(5.0)
        self.assertAlmostEqual(primary + fallback, 5.0)
        self.assertGreater(primary, 0)
        self.assertGreater(fallback, 0)
        self.assertLessEqual(fallback, sidecar.SCAN_FALLBACK_CAP_SECONDS)

    def test_short_timeout_skips_fallback_budget(self):
        primary, fallback = sidecar.scan_time_budget(0.5)
        self.assertEqual(primary, 0.5)
        self.assertEqual(fallback, 0.0)


class SidecarScanTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        FakeScanner.batches = []
        FakeScanner.aggregated = []
        FakeScanner.discover_batches = []
        FakeScanner.discover_timeouts = []

    async def test_scan_emits_name_update_and_preserves_it_across_scans(self):
        address = "70:A6:CC:0D:80:6C"
        FakeScanner.batches = [
            [
                (
                    device(address),
                    advertisement(service_uuids=[sidecar.SERVICE_UUID], rssi=-61),
                ),
                (
                    device(address),
                    advertisement(
                        local_name="UAV-A1B2",
                        service_uuids=[sidecar.SERVICE_UUID],
                        rssi=-54,
                    ),
                ),
            ],
            [
                (
                    device(address),
                    advertisement(service_uuids=[sidecar.SERVICE_UUID], rssi=-58),
                ),
            ],
        ]
        FakeScanner.aggregated = [[], []]
        events = []

        def capture(event_type, **data):
            events.append({"type": event_type, **data})

        manager = sidecar.BleProvisionSidecar()
        with (
            patch.object(sidecar, "load_bleak", return_value=(None, FakeScanner)),
            patch.object(sidecar, "emit", side_effect=capture),
            patch.object(sidecar.asyncio, "sleep", return_value=None),
        ):
            await manager.scan({"requestId": "scan-1", "timeoutSeconds": 0.5})
            await manager.scan({"requestId": "scan-2", "timeoutSeconds": 0.5})

        found = [event for event in events if event["type"] == "device_found"]
        self.assertEqual(
            [(event["requestId"], event["name"], event["matchedBy"]) for event in found],
            [
                ("scan-1", None, "service_uuid"),
                ("scan-1", "UAV-A1B2", "name"),
                ("scan-2", "UAV-A1B2", "name"),
            ],
        )
        self.assertEqual(found[1]["rssi"], -54)
        self.assertEqual(found[2]["rssi"], -58)
        completed = [event for event in events if event["type"] == "scan_complete"]
        self.assertEqual([event["count"] for event in completed], [1, 1])
        self.assertEqual(FakeScanner.discover_timeouts, [])

    async def test_uuid_only_device_is_emitted_without_local_name(self):
        address = "AA:BB:CC:DD:EE:FF"
        FakeScanner.batches = [[]]
        FakeScanner.aggregated = [
            [
                (
                    device(address),
                    advertisement(service_uuids=[sidecar.SERVICE_UUID], rssi=-49),
                )
            ]
        ]
        events = []

        def capture(event_type, **data):
            events.append({"type": event_type, **data})

        manager = sidecar.BleProvisionSidecar()
        with (
            patch.object(sidecar, "load_bleak", return_value=(None, FakeScanner)),
            patch.object(sidecar, "emit", side_effect=capture),
            patch.object(sidecar.asyncio, "sleep", return_value=None),
        ):
            await manager.scan({"requestId": "scan-uuid", "timeoutSeconds": 0.5})

        found = [event for event in events if event["type"] == "device_found"]
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["address"], address)
        self.assertIsNone(found[0]["name"])
        self.assertEqual(found[0]["matchedBy"], "service_uuid")
        self.assertEqual(found[0]["serviceUuids"], [sidecar.SERVICE_UUID])

    async def test_discover_fallback_emits_uuid_only_when_callbacks_miss(self):
        address = "11:22:33:44:55:66"
        FakeScanner.batches = [[]]
        FakeScanner.aggregated = [[]]
        FakeScanner.discover_batches = [
            [
                (
                    device(address),
                    advertisement(service_uuids=[sidecar.SERVICE_UUID], rssi=-40),
                )
            ]
        ]
        events = []

        def capture(event_type, **data):
            events.append({"type": event_type, **data})

        expected_primary, expected_fallback = sidecar.scan_time_budget(5.0)
        manager = sidecar.BleProvisionSidecar()
        with (
            patch.object(sidecar, "load_bleak", return_value=(None, FakeScanner)),
            patch.object(sidecar, "emit", side_effect=capture),
            patch.object(sidecar.asyncio, "sleep", return_value=None),
        ):
            await manager.scan({"requestId": "scan-fallback", "timeoutSeconds": 5.0})

        found = [event for event in events if event["type"] == "device_found"]
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["matchedBy"], "service_uuid")
        self.assertIsNone(found[0]["name"])
        self.assertEqual(FakeScanner.discover_timeouts, [expected_fallback])
        self.assertAlmostEqual(expected_primary + expected_fallback, 5.0)


if __name__ == "__main__":
    unittest.main()
