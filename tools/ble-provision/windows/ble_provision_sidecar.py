#!/usr/bin/env python3
"""Windows BLE Central sidecar for UAV Wi-Fi provisioning.

stdin/stdout use NDJSON. stdout is reserved for protocol events; diagnostics go
to stderr. The Wi-Fi password is never included in emitted events or logs.

On Windows, WinRT/Bleak often omits Local Name while still exposing the service
UUID. Discovery therefore accepts either a UAV-* name or Service UUID fff0.
Connections must use a BLEDevice from a scan in this process — bare MAC strings
frequently raise DeviceNotFoundError under WinRT.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import uuid
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, Dict, Optional, Tuple

SERVICE_UUID = "0000fff0-0000-1000-8000-00805f9b34fb"
RX_UUID = "0000fff1-0000-1000-8000-00805f9b34fb"
TX_UUID = "0000fff2-0000-1000-8000-00805f9b34fb"
DEVICE_NAME_PREFIX = "UAV-"
SERVICE_UUID_COMPACT = SERVICE_UUID.lower().replace("-", "")
# Keep primary listen + optional fallback discover within timeoutSeconds so the
# Node manager (timeout + grace) does not race the sidecar.
SCAN_FALLBACK_CAP_SECONDS = 3.0
SCAN_MIN_DWELL_SECONDS = 1.0
SCAN_POLL_SLICE_SECONDS = 0.25


def emit(event_type: str, **data: Any) -> None:
    payload = {"type": event_type, **data}
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def diagnostic(message: str) -> None:
    sys.stderr.write(f"[ble-provision] {message}\n")
    sys.stderr.flush()


def error_reason(exc: BaseException, fallback: str) -> str:
    name = exc.__class__.__name__.lower()
    text = str(exc).lower()
    if text == "bleak_not_installed":
        return "bleak_not_installed"
    if isinstance(exc, asyncio.TimeoutError):
        return "timeout"
    if "not found" in text or "devicenotfound" in name:
        return "device_not_found"
    if "access" in text or "permission" in text:
        return "bluetooth_access_denied"
    if "powered off" in text or "not available" in text:
        return "bluetooth_unavailable"
    return fallback


def bounded_float(raw: Any, fallback: float, minimum: float, maximum: float) -> float:
    try:
        value = float(raw)
    except (TypeError, ValueError):
        value = fallback
    return max(minimum, min(value, maximum))


def scan_time_budget(
    timeout: float,
    fallback_cap: float = SCAN_FALLBACK_CAP_SECONDS,
) -> Tuple[float, float]:
    """Split timeoutSeconds into primary listen + optional fallback discover."""
    total = max(0.5, float(timeout))
    if total <= 1.0:
        return total, 0.0
    fallback = min(float(fallback_cap), total * 0.4)
    primary = max(0.5, total - fallback)
    return primary, fallback


def normalize_ble_address(raw: Any) -> str:
    return str(raw or "").strip().upper().replace("-", ":")


def compact_uuid(raw: Any) -> str:
    return str(raw or "").strip().lower().replace("-", "")


def uuid_matches_service(raw: Any) -> bool:
    compact = compact_uuid(raw)
    if not compact:
        return False
    return compact == SERVICE_UUID_COMPACT or compact.endswith("fff000001000800000805f9b34fb")


def advertisement_service_uuids(advertisement: Any) -> list[str]:
    raw = getattr(advertisement, "service_uuids", None) or []
    return [str(item) for item in raw]


def device_display_name(device: Any, advertisement: Any = None) -> str:
    if advertisement is not None:
        local_name = getattr(advertisement, "local_name", None)
        if local_name:
            return str(local_name)
    return str(getattr(device, "name", "") or "")


def is_uav_advertisement(name: str, advertisement: Any) -> bool:
    if name.startswith(DEVICE_NAME_PREFIX):
        return True
    return any(uuid_matches_service(item) for item in advertisement_service_uuids(advertisement))


def load_bleak():
    try:
        from bleak import BleakClient, BleakScanner
    except ImportError as exc:
        raise RuntimeError("bleak_not_installed") from exc
    return BleakClient, BleakScanner


async def resolve_ble_device(address: str, timeout: float) -> Tuple[Optional[Any], Optional[Any]]:
    """Return (BLEDevice, AdvertisementData|None) for Windows-safe connections.

    Prefer a live detection callback so we bind to a freshly seen advertisement.
    WinRT often fails if another scan is racing or if we connect with a stale handle.
    """
    _, scanner_cls = load_bleak()
    target = normalize_ble_address(address)
    find_timeout = bounded_float(timeout, 15, 8, 45)
    loop = asyncio.get_running_loop()
    found: asyncio.Future[Tuple[Any, Any]] = loop.create_future()

    def on_detect(device: Any, advertisement: Any) -> None:
        if found.done():
            return
        if normalize_ble_address(getattr(device, "address", "")) != target:
            return
        found.set_result((device, advertisement))

    scanner = scanner_cls(detection_callback=on_detect)
    try:
        await scanner.start()
        try:
            device, advertisement = await asyncio.wait_for(found, timeout=find_timeout)
            return device, advertisement
        except asyncio.TimeoutError:
            pass
    finally:
        try:
            await scanner.stop()
        except Exception:
            pass

    # Fallback helpers used by some Bleak builds / quieter advertisers.
    device = await scanner_cls.find_device_by_address(address, timeout=min(find_timeout, 15))
    if device is not None:
        return device, None

    discovered = await scanner_cls.discover(timeout=min(find_timeout, 15), return_adv=True)
    for addr, (dev, advertisement) in discovered.items():
        if normalize_ble_address(addr) == target:
            return dev, advertisement
    return None, None


@dataclass
class DeviceOperation:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


@dataclass
class DiscoveredDevice:
    address: str
    name: str = ""
    rssi: Optional[int] = None
    service_uuids: Dict[str, str] = field(default_factory=dict)

    def update(self, device: Any, advertisement: Any) -> Tuple[bool, bool]:
        """Merge one advertisement.

        Returns (name_added, service_uuid_added) so callers can emit both when a
        Scan Response fills the name and when a Service UUID first qualifies the
        device — even if local_name is still empty.
        """
        incoming_name = device_display_name(device, advertisement)
        name_added = bool(incoming_name and not self.name)
        if name_added:
            self.name = incoming_name

        incoming_rssi = getattr(advertisement, "rssi", None)
        if incoming_rssi is not None:
            self.rssi = incoming_rssi

        service_uuid_added = False
        for service_uuid in advertisement_service_uuids(advertisement):
            key = compact_uuid(service_uuid)
            if not key or key in self.service_uuids:
                continue
            self.service_uuids[key] = service_uuid
            service_uuid_added = True
        return name_added, service_uuid_added

    def is_uav(self) -> bool:
        # Name is optional: Service UUID fff0 alone is enough to show the device.
        return self.name.startswith(DEVICE_NAME_PREFIX) or any(
            uuid_matches_service(item) for item in self.service_uuids.values()
        )

    def matched_by(self) -> str:
        return "name" if self.name.startswith(DEVICE_NAME_PREFIX) else "service_uuid"


class BleProvisionSidecar:
    def __init__(self) -> None:
        self._stopping = False
        self._operations: Dict[str, DeviceOperation] = {}
        self._tasks: set[asyncio.Task[Any]] = set()
        # Keep the best metadata seen for each address across scans. In
        # particular, never replace a known name with a nameless advertisement.
        self._discovered_devices: Dict[str, DiscoveredDevice] = {}
        # Windows BLE adapter is effectively exclusive — serialize scan/connect.
        self._radio_lock = asyncio.Lock()

    def _start_task(self, coroutine: Any) -> None:
        task = asyncio.create_task(coroutine)
        self._tasks.add(task)

        def task_done(done: asyncio.Task[Any]) -> None:
            self._tasks.discard(done)
            if done.cancelled():
                return
            error = done.exception()
            if error is not None:
                diagnostic(f"operation failed: {error.__class__.__name__}: {error}")
                emit("error", operation="internal", reason="operation_failed")

        task.add_done_callback(task_done)

    def _emit_device_found(self, request_id: str, discovered: DiscoveredDevice) -> None:
        emit(
            "device_found",
            requestId=request_id,
            address=discovered.address,
            name=discovered.name or None,
            rssi=discovered.rssi,
            matchedBy=discovered.matched_by(),
            serviceUuids=list(discovered.service_uuids.values()),
        )

    def _ingest_advertisement(
        self,
        request_id: str,
        device: Any,
        advertisement: Any,
        seen_in_scan: set[str],
    ) -> None:
        raw_address = str(getattr(device, "address", "") or "").strip()
        address_key = normalize_ble_address(raw_address)
        if not address_key:
            return
        discovered = self._discovered_devices.get(address_key)
        if discovered is None:
            discovered = DiscoveredDevice(address=raw_address)
            self._discovered_devices[address_key] = discovered
        was_uav = discovered.is_uav()
        name_added, service_uuid_added = discovered.update(device, advertisement)
        if not discovered.is_uav():
            return

        first_in_scan = address_key not in seen_in_scan
        became_uav = not was_uav
        seen_in_scan.add(address_key)
        # Show devices matched by Service UUID even when local_name is missing.
        # Re-emit when a later Scan Response fills the name.
        if not first_in_scan and not name_added and not (became_uav or service_uuid_added):
            return
        self._emit_device_found(request_id, discovered)

    def _iter_scanner_advertisements(self, scanner: Any) -> list[Tuple[Any, Any]]:
        """Prefer Bleak's aggregated advertisement cache (more complete on WinRT)."""
        cached = getattr(scanner, "discovered_devices_and_advertisement_data", None)
        if isinstance(cached, dict) and cached:
            return list(cached.values())
        devices = getattr(scanner, "discovered_devices", None) or []
        return [(device, None) for device in devices]

    async def scan(self, command: Dict[str, Any]) -> None:
        request_id = str(command.get("requestId") or uuid.uuid4())
        timeout = bounded_float(command.get("timeoutSeconds"), 5, 0.5, 60)
        primary_seconds, fallback_seconds = scan_time_budget(timeout)
        emit("scan_started", requestId=request_id)
        async with self._radio_lock:
            try:
                _, scanner_cls = load_bleak()
                seen_in_scan: set[str] = set()

                def on_detect(device: Any, advertisement: Any) -> None:
                    self._ingest_advertisement(request_id, device, advertisement, seen_in_scan)

                scanner = scanner_cls(detection_callback=on_detect)
                try:
                    await scanner.start()
                    # Poll so we can finish early once a matching UAV is seen.
                    elapsed = 0.0
                    min_dwell = min(SCAN_MIN_DWELL_SECONDS, primary_seconds)
                    while elapsed < primary_seconds:
                        step = min(SCAN_POLL_SLICE_SECONDS, primary_seconds - elapsed)
                        await asyncio.sleep(step)
                        elapsed += step
                        if seen_in_scan and elapsed >= min_dwell:
                            break
                finally:
                    await scanner.stop()

                # WinRT callbacks often omit Service UUIDs / names on individual
                # frames. Reconcile against Bleak's aggregated cache before finishing.
                for device, advertisement in self._iter_scanner_advertisements(scanner):
                    if advertisement is None:
                        # Name-only fallback from discovered_devices.
                        name = device_display_name(device)
                        if not name.startswith(DEVICE_NAME_PREFIX):
                            continue
                        advertisement = SimpleNamespace(
                            local_name=name,
                            service_uuids=[],
                            rssi=None,
                        )
                    self._ingest_advertisement(request_id, device, advertisement, seen_in_scan)

                # Last resort: classic discover() aggregation, which historically
                # surfaces fff0 even when live callbacks do not. Budgeted so the
                # whole scan stays within timeoutSeconds.
                if not seen_in_scan and fallback_seconds > 0:
                    discovered = await scanner_cls.discover(
                        timeout=fallback_seconds,
                        return_adv=True,
                    )
                    for device, advertisement in discovered.values():
                        self._ingest_advertisement(
                            request_id, device, advertisement, seen_in_scan
                        )

                emit("scan_complete", requestId=request_id, count=len(seen_in_scan))
            except Exception as exc:  # BLE backends expose platform-specific errors.
                reason = error_reason(exc, "scan_failed")
                diagnostic(f"scan failed: {exc.__class__.__name__}: {exc}")
                emit("error", requestId=request_id, operation="scan", reason=reason)

    async def provision(self, command: Dict[str, Any]) -> None:
        request_id = str(command.get("requestId") or uuid.uuid4())
        address = str(command.get("address") or "").strip()
        ssid = str(command.get("ssid") or "").strip()
        password = str(command.get("password") or "")
        security = str(command.get("security") or "wpa2")
        timeout = bounded_float(command.get("timeoutSeconds"), 90, 5, 300)

        if not address or not ssid:
            emit(
                "provision_result",
                requestId=request_id,
                address=address or None,
                ok=False,
                reason="missing_address" if not address else "missing_ssid",
            )
            return

        operation = self._operations.setdefault(normalize_ble_address(address), DeviceOperation())
        async with operation.lock:
            async with self._radio_lock:
                await self._provision_connected(
                    request_id=request_id,
                    address=address,
                    ssid=ssid,
                    password=password,
                    security=security,
                    timeout=timeout,
                )

    async def _provision_connected(
        self,
        *,
        request_id: str,
        address: str,
        ssid: str,
        password: str,
        security: str,
        timeout: float,
    ) -> None:
        result_future: asyncio.Future[Dict[str, Any]] = asyncio.get_running_loop().create_future()
        notification_buffer = bytearray()
        loop = asyncio.get_running_loop()
        started_at = loop.time()

        def handle_line(raw_line: bytes) -> None:
            try:
                message = json.loads(raw_line.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                emit(
                    "error",
                    requestId=request_id,
                    address=address,
                    operation="notify",
                    reason="invalid_json",
                )
                return
            if not isinstance(message, dict):
                return
            message_type = message.get("type")
            safe_message = {k: v for k, v in message.items() if k != "password"}
            safe_message.update({"requestId": request_id, "address": address})
            if message_type == "wifi_status":
                emit("wifi_status", **{k: v for k, v in safe_message.items() if k != "type"})
            elif message_type == "wifi_config_result" and not result_future.done():
                result_future.set_result(safe_message)

        def process_notification(data: bytes) -> None:
            notification_buffer.extend(data)
            while b"\n" in notification_buffer:
                raw_line, _, remainder = notification_buffer.partition(b"\n")
                notification_buffer[:] = remainder
                if raw_line.strip():
                    handle_line(bytes(raw_line))

        def notification_handler(_sender: Any, data: bytearray) -> None:
            loop.call_soon_threadsafe(process_notification, bytes(data))

        emit("provision_started", requestId=request_id, address=address, ssid=ssid)
        last_reason = "device_not_found"
        try:
            bleak_client, _ = load_bleak()
            config = (
                json.dumps(
                    {
                        "type": "wifi_config",
                        "ssid": ssid,
                        "password": password,
                        "security": security,
                    },
                    ensure_ascii=False,
                    separators=(",", ":"),
                ).encode("utf-8")
                + b"\n"
            )

            # Fresh scan + connect can flake on WinRT; retry with a new advertisement.
            attempts = 3
            for attempt in range(1, attempts + 1):
                remaining_total = timeout - (loop.time() - started_at)
                if remaining_total < 8:
                    break
                find_budget = min(20.0, max(8.0, remaining_total / 2))
                device, _advertisement = await resolve_ble_device(address, find_budget)
                if device is None:
                    last_reason = "device_not_found"
                    diagnostic(
                        f"provision attempt {attempt}/{attempts}: scan miss for {address}"
                    )
                    await asyncio.sleep(0.5)
                    continue

                connect_timeout = min(max(remaining_total - find_budget, 5.0), 30.0)
                try:
                    async with bleak_client(device, timeout=connect_timeout) as client:
                        await client.start_notify(TX_UUID, notification_handler)
                        mtu_size = int(getattr(client, "mtu_size", 23) or 23)
                        chunk_size = max(20, min(mtu_size - 3, 180))
                        for offset in range(0, len(config), chunk_size):
                            await client.write_gatt_char(
                                RX_UUID,
                                config[offset : offset + chunk_size],
                                response=True,
                            )
                        remaining = max(0.1, timeout - (loop.time() - started_at))
                        result = await asyncio.wait_for(result_future, timeout=remaining)
                        try:
                            await client.stop_notify(TX_UUID)
                        except Exception:
                            pass
                        emit(
                            "provision_result",
                            **{k: v for k, v in result.items() if k != "type"},
                        )
                        return
                except Exception as exc:
                    last_reason = error_reason(exc, "provision_failed")
                    diagnostic(
                        f"provision attempt {attempt}/{attempts} failed for {address}: "
                        f"{exc.__class__.__name__}: {exc}"
                    )
                    if last_reason not in {"device_not_found", "timeout", "provision_failed"}:
                        break
                    await asyncio.sleep(0.8)

            emit(
                "provision_result",
                requestId=request_id,
                address=address,
                ok=False,
                reason=last_reason,
            )
        except Exception as exc:
            reason = error_reason(exc, "provision_failed")
            diagnostic(f"provision failed for {address}: {exc.__class__.__name__}: {exc}")
            emit(
                "provision_result",
                requestId=request_id,
                address=address,
                ok=False,
                reason=reason,
            )

    async def handle_command(self, command: Any) -> None:
        if not isinstance(command, dict):
            emit("error", operation="command", reason="invalid_command")
            return
        command_type = command.get("type")
        if command_type == "scan":
            self._start_task(self.scan(command))
        elif command_type == "provision":
            self._start_task(self.provision(command))
        elif command_type == "shutdown":
            self._stopping = True
        else:
            emit(
                "error",
                requestId=command.get("requestId"),
                operation="command",
                reason="unknown_command",
            )

    async def run(self) -> None:
        emit("ready", serviceUuid=SERVICE_UUID, rxUuid=RX_UUID, txUuid=TX_UUID)
        while not self._stopping:
            line = await asyncio.to_thread(sys.stdin.readline)
            if not line:
                break
            try:
                command = json.loads(line)
            except json.JSONDecodeError:
                emit("error", operation="command", reason="invalid_json")
                continue
            await self.handle_command(command)

        if self._tasks:
            for task in self._tasks:
                task.cancel()
            await asyncio.gather(*self._tasks, return_exceptions=True)
        emit("stopped")


async def scan_once(timeout: float) -> int:
    sidecar = BleProvisionSidecar()
    await sidecar.scan({"requestId": "cli-scan", "timeoutSeconds": timeout})
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="UAV BLE Wi-Fi provisioning sidecar")
    parser.add_argument("--scan-once", action="store_true", help="scan once and print NDJSON")
    parser.add_argument("--scan-timeout", type=float, default=5.0)
    args = parser.parse_args()
    try:
        if args.scan_once:
            return asyncio.run(scan_once(args.scan_timeout))
        asyncio.run(BleProvisionSidecar().run())
        return 0
    except KeyboardInterrupt:
        return 130
    except Exception as exc:
        diagnostic(f"fatal: {exc.__class__.__name__}: {exc}")
        emit("error", operation="startup", reason=error_reason(exc, "startup_failed"))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
