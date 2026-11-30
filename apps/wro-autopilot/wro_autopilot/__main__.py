"""Run the on-car service or inspect an image without opening a motor link."""

from argparse import ArgumentParser
from dataclasses import asdict
import json
from pathlib import Path
import sys
from time import monotonic
import tomllib

from .runtime import run_vehicle


def main() -> int:
    app = ArgumentParser(description="WRO 2026 autonomous scale-car reference")
    commands = app.add_subparsers(dest="action", required=True)
    run = commands.add_parser("run", help="run onboard with a physical launch button")
    run.add_argument("--config", type=Path, required=True)
    run.add_argument("--vision-config", type=Path)
    check = commands.add_parser("vision-check", help="inspect metric perception for a saved frame")
    check.add_argument("--vision-config", type=Path, required=True)
    check.add_argument("image", type=Path)
    args = app.parse_args()

    try:
        if args.action == "run":
            return run_vehicle(args.config, args.vision_config)
        import cv2
        from .vision import Vision

        with args.vision_config.open("rb") as stream:
            config = tomllib.load(stream)["vision"]
        frame = cv2.imread(str(args.image))
        if frame is None:
            raise ValueError(f"cannot read image {args.image}")
        observation = Vision(config).observe(frame, monotonic())
        print(json.dumps(asdict(observation), ensure_ascii=False, indent=2, allow_nan=False))
        return 0 if observation.lane_confidence >= .48 else 2
    except KeyboardInterrupt:
        return 130
    except (ImportError, KeyError, OSError, ValueError, RuntimeError) as error:
        print(f"{app.prog}: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
