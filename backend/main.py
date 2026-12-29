from datetime import datetime, timezone
import json
from pathlib import Path
from typing import List, Literal, Optional

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

# Build reliable folder paths relative to this file
BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend_bhavya"
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
RAW_EVENTS_FILE = DATA_DIR / "raw_events.jsonl"

app = FastAPI(
    title="Continuous Behavioral Authentication API",
    description="Backend for session-wide identity verification using keystroke, mouse, and camera dynamics.",
    version="0.2.0",
)

# Serve CSS and JS from the frontend_bhavya/ folder at /static/...
app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")


# --- Data Schemas (Automatic Input Validation) ---

class KeystrokeEvent(BaseModel):
    t: float                        # Keydown timestamp (ms since session start)
    dwell_ms: float = Field(ge=0)   # Duration key was held down (ms)
    dd_ms: Optional[float] = None   # Down-to-down interval from previous key (ms)
    ud_ms: Optional[float] = None   # Up-to-down flight time from previous release (ms)


class MouseEvent(BaseModel):
    t: float                        # Event timestamp (ms since session start)
    x: float                        # Cursor X position inside viewport (px)
    y: float                        # Cursor Y position inside viewport (px)
    type: Literal["move", "click"]  # Movement sample or click event


class WindowPayload(BaseModel):
    session_id: str
    participant_id: str
    phase: Literal["enrollment", "exam"]
    window_start_ms: float
    window_end_ms: float
    keystrokes: List[KeystrokeEvent]
    mouse_events: List[MouseEvent]


# --- Routes ---

@app.get("/")
def health_check():
    """Simple endpoint to verify the server is running."""
    return {
        "status": "running",
        "message": "Continuous Authentication Backend is active.",
        "exam_page": "/exam",
    }


@app.get("/api/ping")
def ping():
    """Test endpoint to verify API routing."""
    return {"reply": "pong"}


@app.get("/exam")
def serve_exam_page():
    """Serve the mock exam and data-collection page."""
    return FileResponse(FRONTEND_DIR / "index.html")


@app.post("/api/events")
def receive_events(payload: WindowPayload):
    """Receive one 10-second rolling window of anonymized behavioral metadata."""
    key_count = len(payload.keystrokes)
    mouse_count = len(payload.mouse_events)
    is_inactive = key_count == 0 and mouse_count == 0

    # Append each window as one JSON line in data/raw_events.jsonl
    record = {
        "received_at_utc": datetime.now(timezone.utc).isoformat(),
        **payload.model_dump(),
    }
    with RAW_EVENTS_FILE.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record) + "\n")

    status_label = "IDLE (not suspicious)" if is_inactive else "ACTIVE"
    print(
        f"[{payload.participant_id} | {payload.phase}] "
        f"Window {payload.window_start_ms / 1000:.1f}s–{payload.window_end_ms / 1000:.1f}s | "
        f"keys={key_count}, mouse={mouse_count} -> {status_label}"
    )

    return {
        "status": "received",
        "session_id": payload.session_id,
        "keystroke_count": key_count,
        "mouse_count": mouse_count,
        "is_inactive": is_inactive,
    }