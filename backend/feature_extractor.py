import json
import math
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd

# Minimum events required inside a 10s window before extracting features.
# Below these thresholds, the modality is treated as INACTIVE (not anomalous).
MIN_KEYSTROKES = 5
MIN_MOUSE_MOVES = 8

# Filtering thresholds to prevent thinking pauses or 1px jitter from skewing stats
MAX_ACTIVE_KEY_GAP_MS = 2000.0   # Gaps > 2s are treated as thinking pauses
HESITATION_GAP_MS = 500.0        # Gaps > 500ms count toward hesitation ratio
MAX_ACTIVE_MOUSE_GAP_MS = 500.0  # Gaps > 500ms split separate cursor strokes
MOUSE_PAUSE_THRESHOLD_MS = 300.0 # Gaps > 300ms count as cursor pauses
MIN_TURN_STEP_PX = 2.0           # Ignore tiny <2px jitter when computing turn angles
TURN_ANGLE_DEG = 45.0            # Angle change threshold for a direction change


def _safe_mean_std(values: List[float]) -> tuple[float, float]:
    """Return (mean, std) rounded to 4 decimals, or (0.0, 0.0) if empty."""
    if not values:
        return 0.0, 0.0
    arr = np.array(values, dtype=float)
    return round(float(np.mean(arr)), 4), round(float(np.std(arr)), 4)


def extract_keystroke_features(
    keystrokes: List[Dict[str, Any]],
    window_duration_s: float,
) -> Dict[str, Optional[float]]:
    """Convert raw keystroke metadata in one window into numerical features."""
    count = len(keystrokes)
    if count < MIN_KEYSTROKES:
        return {
            "key_active": False,
            "key_count": count,
            "dwell_mean": None,
            "dwell_std": None,
            "dd_mean": None,
            "dd_std": None,
            "ud_mean": None,
            "ud_std": None,
            "typing_rate_kps": None,
            "key_hesitation_ratio": None,
        }

    dwells = [float(k["dwell_ms"]) for k in keystrokes if k.get("dwell_ms") is not None]
    all_dd = [float(k["dd_ms"]) for k in keystrokes if k.get("dd_ms") is not None]
    all_ud = [float(k["ud_ms"]) for k in keystrokes if k.get("ud_ms") is not None]

    # Filter out long thinking pauses (>2s) so rhythm stats stay representative.
    # If every single gap was >2s, fall back to all gaps so we avoid NaN values.
    active_dd = [d for d in all_dd if 0.0 <= d <= MAX_ACTIVE_KEY_GAP_MS] or all_dd
    active_ud = [u for u in all_ud if -500.0 <= u <= MAX_ACTIVE_KEY_GAP_MS] or all_ud

    dwell_mean, dwell_std = _safe_mean_std(dwells)
    dd_mean, dd_std = _safe_mean_std(active_dd)
    ud_mean, ud_std = _safe_mean_std(active_ud)

    typing_rate = round(count / max(window_duration_s, 1.0), 4)
    hesitation_ratio = (
        round(sum(1 for d in all_dd if d > HESITATION_GAP_MS) / len(all_dd), 4)
        if all_dd
        else 0.0
    )

    return {
        "key_active": True,
        "key_count": count,
        "dwell_mean": dwell_mean,
        "dwell_std": dwell_std,
        "dd_mean": dd_mean,
        "dd_std": dd_std,
        "ud_mean": ud_mean,
        "ud_std": ud_std,
        "typing_rate_kps": typing_rate,
        "key_hesitation_ratio": hesitation_ratio,
    }


def extract_mouse_features(
    mouse_events: List[Dict[str, Any]],
) -> Dict[str, Optional[float]]:
    """Convert raw mouse coordinates and clicks in one window into numerical features."""
    events = sorted(mouse_events, key=lambda e: float(e["t"]))
    moves = [e for e in events if e.get("type") == "move"]
    clicks = [e for e in events if e.get("type") == "click"]

    click_count = len(clicks)
    click_intervals = [
        float(clicks[i]["t"]) - float(clicks[i - 1]["t"])
        for i in range(1, click_count)
    ]
    click_interval_mean = (
        round(float(np.mean(click_intervals)), 4) if click_intervals else None
    )

    if len(moves) < MIN_MOUSE_MOVES:
        return {
            "mouse_active": False,
            "mouse_count": len(events),
            "mouse_total_dist": None,
            "mouse_speed_mean": None,
            "mouse_speed_std": None,
            "mouse_accel_mean": None,
            "mouse_accel_std": None,
            "mouse_dir_changes": None,
            "mouse_pause_count": None,
            "mouse_pause_mean_ms": None,
            "click_count": click_count,
            "click_interval_mean_ms": click_interval_mean,
        }

    total_dist = 0.0
    speeds: List[float] = []
    accels: List[float] = []
    dir_changes = 0

    prev_speed: Optional[float] = None
    prev_angle: Optional[float] = None

    for i in range(1, len(moves)):
        dt_ms = float(moves[i]["t"]) - float(moves[i - 1]["t"])
        if dt_ms <= 0:
            continue

        dx = float(moves[i]["x"]) - float(moves[i - 1]["x"])
        dy = float(moves[i]["y"]) - float(moves[i - 1]["y"])
        dist = math.hypot(dx, dy)
        total_dist += dist

        # If there was a long pause, start a fresh stroke (don't connect speeds/angles)
        if dt_ms > MAX_ACTIVE_MOUSE_GAP_MS:
            prev_speed = None
            prev_angle = None
            continue

        dt_s = dt_ms / 1000.0
        speed = dist / dt_s
        speeds.append(speed)

        if prev_speed is not None:
            accels.append(abs(speed - prev_speed) / dt_s)
        prev_speed = speed

        # Only evaluate turning angles on real movement (ignore tiny jitter)
        if dist >= MIN_TURN_STEP_PX:
            angle = math.atan2(dy, dx)
            if prev_angle is not None:
                diff = abs(angle - prev_angle)
                if diff > math.pi:
                    diff = 2.0 * math.pi - diff
                if math.degrees(diff) > TURN_ANGLE_DEG:
                    dir_changes += 1
            prev_angle = angle

    # Pause metrics across all mouse events (moves + clicks)
    pauses = [
        float(events[i]["t"]) - float(events[i - 1]["t"])
        for i in range(1, len(events))
        if (float(events[i]["t"]) - float(events[i - 1]["t"])) > MOUSE_PAUSE_THRESHOLD_MS
    ]
    pause_count = len(pauses)
    pause_mean_ms = round(float(np.mean(pauses)), 4) if pauses else 0.0

    speed_mean, speed_std = _safe_mean_std(speeds)
    accel_mean, accel_std = _safe_mean_std(accels)

    return {
        "mouse_active": True,
        "mouse_count": len(events),
        "mouse_total_dist": round(total_dist, 4),
        "mouse_speed_mean": speed_mean,
        "mouse_speed_std": speed_std,
        "mouse_accel_mean": accel_mean,
        "mouse_accel_std": accel_std,
        "mouse_dir_changes": dir_changes,
        "mouse_pause_count": pause_count,
        "mouse_pause_mean_ms": pause_mean_ms,
        "click_count": click_count,
        "click_interval_mean_ms": click_interval_mean,
    }


def extract_window_features(window: Dict[str, Any]) -> Dict[str, Any]:
    """Extract a complete combined feature row from one raw window dictionary."""
    window_start = float(window.get("window_start_ms", 0.0))
    window_end = float(window.get("window_end_ms", 10000.0))
    duration_s = max((window_end - window_start) / 1000.0, 1.0)

    key_feats = extract_keystroke_features(window.get("keystrokes", []), duration_s)
    mouse_feats = extract_mouse_features(window.get("mouse_events", []))

    return {
        "session_id": window.get("session_id"),
        "participant_id": window.get("participant_id"),
        "phase": window.get("phase"),
        "window_start_s": round(window_start / 1000.0, 2),
        "window_end_s": round(window_end / 1000.0, 2),
        "is_fully_inactive": (not key_feats["key_active"]) and (not mouse_feats["mouse_active"]),
        **key_feats,
        **mouse_feats,
    }


def process_jsonl_to_csv(input_path: Path, output_path: Path) -> pd.DataFrame:
    """Read raw_events.jsonl, extract features for every window, and save to CSV."""
    rows: List[Dict[str, Any]] = []
    with input_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            window = json.loads(line)
            rows.append(extract_window_features(window))

    df = pd.DataFrame(rows)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(output_path, index=False)
    return df


if __name__ == "__main__":
    base_dir = Path(__file__).resolve().parent.parent
    raw_file = base_dir / "data" / "raw_events.jsonl"
    csv_file = base_dir / "data" / "features.csv"

    if not raw_file.exists():
        print(f"No raw data found at {raw_file}. Run a session at /exam first.")
    else:
        df = process_jsonl_to_csv(raw_file, csv_file)
        print(f"Extracted {len(df)} windows -> saved to {csv_file}\n")
        print(f"  Active keyboard windows : {int(df['key_active'].sum())}")
        print(f"  Active mouse windows    : {int(df['mouse_active'].sum())}")
        print(f"  Fully inactive windows  : {int(df['is_fully_inactive'].sum())}\n")

        preview_cols = [
            "participant_id", "phase", "window_end_s",
            "key_active", "dwell_mean", "ud_mean",
            "mouse_active", "mouse_speed_mean", "mouse_dir_changes",
        ]
        print("Sample extracted rows:")
        print(df[preview_cols].head(10).to_string(index=False))