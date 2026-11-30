"""Vehicle-only runtime. The USB link never exposes network or remote actuation."""

from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
import json
from pathlib import Path
from threading import Event, Lock, Thread
from time import monotonic, sleep
import tomllib

from .controller import Controller, Settings
from .model import Drive, Observation
from .protocol import TelemetryReader, command


class FrameFeed:
    """Process the latest camera frame off the motor-supervisor thread."""

    def __init__(self, camera: object, vision: object) -> None:
        self._camera = camera
        self._vision = vision
        self._lock = Lock()
        self._stop = Event()
        self._latest: Observation | None = None
        self.failure: str | None = None
        self._thread = Thread(target=self._work, daemon=True, name="wro-camera")

    def start(self) -> None:
        self._thread.start()

    def __enter__(self) -> "FrameFeed":
        self.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self._stop.set()
        self._thread.join(timeout=.8)

    def latest(self) -> Observation | None:
        with self._lock:
            return self._latest

    def _work(self) -> None:
        try:
            while not self._stop.is_set():
                ok, frame = self._camera.read()
                captured = monotonic()
                if not ok:
                    self._stop.wait(.025)
                    continue
                view = self._vision.observe(frame, captured)
                with self._lock:
                    self._latest = view
        except Exception as error:
            self.failure = f"{type(error).__name__}: {error}"
        finally:
            self._camera.release()


def read_config(path: Path, vision_path: Path | None) -> tuple[dict, dict, Settings]:
    with path.open("rb") as stream:
        config = tomllib.load(stream)
    if vision_path is not None:
        with vision_path.open("rb") as stream:
            vision = tomllib.load(stream).get("vision", {})
    else:
        vision = config.get("vision", {})
    return config.get("runtime", {}), vision, Settings(**config.get("controller", {}))


def _write(link: object, sequence: int, drive: Drive) -> int:
    packet = command(sequence, drive)
    if link.write(packet) != len(packet):
        raise OSError("short write on motor-controller USB link")
    return (sequence + 1) & 65535


def _loop(link: object, camera: FrameFeed, controller: Controller, history: deque) -> int:
    period = .025
    sequence = 0
    reader = TelemetryReader()
    started = monotonic()
    deadline = started
    waiting_observed = False
    ready_at: float | None = None
    latest_ack: int | None = None
    ack_at = started
    phase = controller.phase
    settings = controller.settings
    try:
        while True:
            now = monotonic()
            chunk = link.read(min(4096, link.in_waiting))
            telemetry = reader.feed(chunk, now)
            view = camera.latest()
            if camera.failure is not None:
                raise RuntimeError(f"camera worker failed: {camera.failure}")
            if telemetry is None and now - started > 8:
                raise TimeoutError("no valid motor-controller telemetry")
            drive = Drive()
            if telemetry is not None:
                fresh = 0 <= now - telemetry.timestamp <= settings.link_timeout_s
                if fresh and telemetry.state == 0 and controller.phase == "waiting":
                    waiting_observed = True
                    ready = (view is not None and view.lane_confidence >= .5
                             and 0 <= now - view.timestamp <= settings.camera_timeout_s)
                    if ready:
                        if ready_at is None:
                            ready_at = now
                            print("Ready when camera and motor link stabilize. Start with the vehicle button.", flush=True)
                        sequence = _write(link, sequence, Drive())
                    else:
                        ready_at = None
                else:
                    if telemetry.state == 1 and not waiting_observed:
                        raise RuntimeError("motor controller already armed before this process connected")
                    if telemetry.ack != latest_ack:
                        latest_ack, ack_at = telemetry.ack, now
                    if telemetry.state == 1 and now - ack_at > .19:
                        raise TimeoutError("motor controller stopped acknowledging drive packets")
                    drive = controller.update(view, telemetry, now)
                    if controller.phase != "waiting":
                        sequence = _write(link, sequence, drive)
                if telemetry.state == 1 or controller.phase in {"finished", "fault"}:
                    history.append({
                        "t": round(now - started, 3), "phase": controller.phase,
                        "fault": controller.fault, "laps": controller.laps, "transitions": controller.transitions,
                        "range_mm": telemetry.rear_mm, "ticks": telemetry.wheel_ticks,
                        "lane_confidence": None if view is None else view.lane_confidence,
                        "drive": asdict(drive),
                    })
            if phase != controller.phase:
                phase = controller.phase
                print(f"Vehicle: {phase} ({controller.laps} laps) {controller.fault or ''}".rstrip(), flush=True)
            if phase == "finished":
                return 0
            if phase == "fault":
                return 2
            deadline = max(deadline + period, now)
            sleep(max(0.0, deadline - monotonic()))
    finally:
        for _ in range(3):
            try:
                sequence = _write(link, sequence, Drive(stop=True))
            except OSError:
                break
            sleep(.012)


def run_vehicle(config_path: Path, vision_path: Path | None) -> int:
    runtime, calibration, settings = read_config(config_path, vision_path)
    if runtime.get("calibration_confirmed") is not True:
        raise ValueError("set runtime.calibration_confirmed only after measuring and testing the reference chassis")
    if not runtime.get("serial_port") or "replace-with" in runtime["serial_port"]:
        raise ValueError("set the actual on-vehicle USB serial path in runtime.serial_port")
    if abs(float(calibration.get("lookahead_m", .31)) - settings.lookahead_m) > .001:
        raise ValueError("vision and controller lookahead distances must match")
    import cv2
    import serial
    from .vision import Vision

    cv2.setNumThreads(2)
    vision = Vision(calibration)
    camera = cv2.VideoCapture(runtime.get("camera", 0))
    if not camera.isOpened():
        camera.release()
        raise OSError("cannot open the configured on-vehicle camera")
    for key, value in ((cv2.CAP_PROP_FRAME_WIDTH, runtime.get("camera_width", 640)),
                       (cv2.CAP_PROP_FRAME_HEIGHT, runtime.get("camera_height", 480)),
                       (cv2.CAP_PROP_FPS, runtime.get("camera_fps", 30)),
                       (cv2.CAP_PROP_BUFFERSIZE, 1)):
        camera.set(key, value)

    history: deque = deque(maxlen=9000)
    outbound_log = runtime.get("log_path")
    try:
        with ThreadPoolExecutor(max_workers=1, thread_name_prefix="wro-planner") as planner, FrameFeed(camera, vision) as feed:
            controller = Controller(settings, planner)
            with serial.Serial(runtime["serial_port"], 115200, timeout=0, write_timeout=.04, exclusive=True) as link:
                return _loop(link, feed, controller, history)
    finally:
        if outbound_log and history:
            with Path(outbound_log).open("w", encoding="utf-8") as stream:
                for row in history:
                    stream.write(json.dumps(row, ensure_ascii=False) + "\n")
