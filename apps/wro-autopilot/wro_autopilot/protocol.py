"""Bounded ASCII USB link shared with the ATmega328P controller."""

from binascii import crc_hqx

from .model import Drive, Telemetry


def frame(payload: str) -> bytes:
    data = payload.encode("ascii")
    return data + f",{crc_hqx(data, 0xFFFF):04X}\n".encode("ascii")


def command(sequence: int, drive: Drive) -> bytes:
    if drive.stop:
        return frame(f"E,{sequence & 0xFFFF}")
    if not (-1000 <= drive.speed <= 1000 and -1000 <= drive.steering <= 1000):
        raise ValueError("drive command outside signed permille range")
    return frame(f"D,{sequence & 0xFFFF},{drive.speed},{drive.steering}")


def newer(new: int, old: int) -> bool:
    return 0 < ((new - old) & 0xFFFF) < 0x8000


class TelemetryReader:
    """Reject malformed, duplicate, or out-of-order data without buffering it indefinitely."""

    def __init__(self) -> None:
        self._line = bytearray()
        self._discard = False
        self.last: Telemetry | None = None

    def feed(self, chunk: bytes, received_at: float) -> Telemetry | None:
        for byte in chunk:
            if byte == 10:
                if not self._discard:
                    self._accept(bytes(self._line).rstrip(b"\r"), received_at)
                self._line.clear()
                self._discard = False
            elif not self._discard:
                if len(self._line) < 95:
                    self._line.append(byte)
                else:
                    self._discard = True
                    self._line.clear()
        return self.last

    def _accept(self, line: bytes, received_at: float) -> None:
        payload, sep, checksum = line.rpartition(b",")
        if not sep or len(checksum) != 4 or f"{crc_hqx(payload, 0xFFFF):04X}".encode() != checksum:
            return
        kind, *numbers = payload.split(b",")
        if kind != b"T" or len(numbers) != 7 or not all(n.isdigit() for n in numbers):
            return
        seq, uptime, ticks, state, reason, ack, rear = map(int, numbers)
        if not (seq <= 65535 and uptime <= 0xFFFFFFFF and ticks <= 0xFFFFFFFF
                and state <= 2 and reason <= 255 and ack <= 65535 and rear <= 65535):
            return
        if self.last is not None:
            # A fresh firmware boot during an active round is surfaced immediately, even
            # if its link sequence restarted before the host sequence wrapped.
            restarted = 250 < self.last.uptime_ms - uptime < 0x80000000 and state != 1
            if not restarted and not newer(seq, self.last.sequence):
                return
        self.last = Telemetry(seq, uptime, ticks, state, reason, ack, rear, received_at)
