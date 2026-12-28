# Continuous Behavioral Authentication

A privacy-aware online exam proctoring prototype that continuously checks candidate presence and interaction rhythm throughout a session—instead of verifying identity only at login.

The system evaluates rolling 10-second windows (updated every 5 seconds) across keystroke timing, cursor dynamics, and webcam face presence, leaving normal reading/thinking pauses unpenalized while flagging sustained anomalies or missing/multiple faces for re-authentication.

> **Branch status:** The full frontend portal, browser-side face presence detection, cross-tab live sync, and examiner reporting dashboard are complete on the `frontend` branch. Backend deep-learning identity matching and live API endpoint integration are pending completion.

---

## What Is Built

* **Portal Landing Page (`/static/landing.html`):** Entry screen linking to both the Student Exam Portal and Examiner Monitoring Dashboard, with live browser checks for `BroadcastChannel` and camera support.
* **Student Mock Exam Portal (`/exam`):** Consent-gated session setup capturing anonymized keystroke dwell/flight timing and cursor velocity metadata—no typed answers or passwords are stored.
* **Webcam Presence Monitor & Re-Auth Modal (`frontend/proctor_widgets.js`):**
  * Floating self-view webcam widget with periodic 15-second snapshot capture wired to `POST /api/face-verify` (gracefully falls back locally while the endpoint is unavailable).
  * Real-time client-side face presence detection via **MediaPipe BlazeFace** (`blaze_face_short_range`, `@mediapipe/tasks-vision@0.10.14` running locally via WebAssembly) to detect `0` faces (absent), `1` face (present), or `2+` faces (multiple faces).
  * Full-screen re-authentication popup triggered on sustained anomalies (two consecutive flagged windows) or examiner request; verifies both live face visibility and the confirmation phrase (`I confirm I am the enrolled candidate`).
* **Live Cross-Tab Bridge (`frontend/live_bridge.js`):** Connects `/exam` and `dashboard.html` in real time using the browser's `BroadcastChannel("cba_live_channel")` API so typing, idle pauses, missing-face flags (score drops to `0`), and remote re-auth triggers work end-to-end without waiting on backend routes.
* **Examiner Monitoring Dashboard (`/static/dashboard.html`):**
  * **Chart.js** timeline tracking Fused Consistency, Keyboard, Mouse, and Face scores against an anomaly threshold line at `50`.
  * Supports three data source modes: **Live Exam Tab** (real-time bridge), **Demo Simulator** (Genuine / Idle / Warning / Impostor presets), and **Live Backend API**.
  * Status pills (`Verified`, `Idle`, `Warning`, `Flagged`), rolling alert log table, and a remote **Trigger Re-Auth** button.
* **Session Integrity Report Modal & Export:** Displays session duration, average consistency score, evaluated window counts, status breakdown bar, re-auth pass/trigger counts, notable event log, and one-click **CSV** / **JSON** downloads.
* **Initial Backend Scaffolding (`backend/`):** FastAPI server setup alongside initial `feature_extractor.py` and `IsolationForest` (`ml_model.py`) prototype modules.

---

## Project Structure

```text
continuous-behavioral-auth/
├── backend/
│   ├── main.py               # FastAPI server & route setup
│   ├── feature_extractor.py  # Behavioral window feature extraction
│   └── ml_model.py           # IsolationForest anomaly model prototype
├── frontend/
│   ├── landing.html          # Portal home screen & browser checks
│   ├── index.html            # Student mock exam portal (/exam)
│   ├── app.js                # Exam interaction & event capture
│   ├── proctor_widgets.css   # Webcam dock & re-auth modal styles
│   ├── proctor_widgets.js    # Webcam feed, MediaPipe BlazeFace & re-auth
│   ├── live_bridge.js        # Rolling-window scoring & BroadcastChannel sync
│   ├── dashboard.html        # Examiner dashboard & integrity report modal
│   ├── dashboard.css         # Dashboard theme & layout styles
│   └── dashboard.js          # Chart.js timeline, modes & CSV/JSON export
└── README.md
```

---

## Scoring Logic (Live Exam Tab Mode)

* **Rolling window:** 10-second window evaluated every 5 seconds.
* **Weighted fusion (normalized over active modalities):** Keyboard `0.45`, Mouse `0.30`, Face `0.25`.
* **Thresholds:**
  * `>= 68` — **Verified**
  * `50 – 67.9` — **Warning** (minor drift, continued observation)
  * `< 50` — **Flagged** (2 consecutive flagged windows trigger the re-authentication modal)
* **Idle handling:** No keyboard/mouse input while `1` face is visible logs as **Idle** (`fused_score: null`) and leaves a gap on the chart instead of penalizing the student.
* **Face violations:** Missing face (`0.0`), multiple faces (`15.0`), or webcam mismatch immediately flags the window.

---

## Running Locally (Windows PowerShell)

1. **Clone the repository and switch to the `frontend` branch:**
   ```powershell
   git clone [https://github.com/Bhavya-coder07/continuous-behavioral-auth.git](https://github.com/Bhavya-coder07/continuous-behavioral-auth.git)
   cd continuous-behavioral-auth
   git checkout frontend
   ```

2. **Activate the virtual environment and start FastAPI:**
   ```powershell
   .\venv\Scripts\Activate.ps1
   uvicorn backend.main:app --reload
   ```

3. **Open the portals in Google Chrome:**
   * Portal Home: `http://localhost:8000/static/landing.html`
   * Student Exam Portal: `http://localhost:8000/exam`
   * Examiner Monitoring Dashboard: `http://localhost:8000/static/dashboard.html`

> **Side-by-side demo tip:** Snap `/exam` and `dashboard.html` into two **separate side-by-side Chrome windows** rather than background tabs. Keeping `/exam` visible prevents Chrome from throttling the webcam feed during live face detection. Click **Start Monitoring** on the dashboard (`Live Exam Tab` mode) and **Enable Camera** on `/exam`, then test typing, pausing, covering the camera, triggering remote re-auth, and clicking **View Report** to export CSV/JSON.

---

## Backend Integration Contract

The frontend is already wired to connect directly to these endpoints once live (switch the dashboard Data Source to **Live Backend API**):

### 1. `POST /api/events`
Receives rolling anonymized keystroke/mouse telemetry from the exam portal for backend feature extraction and anomaly scoring.

### 2. `POST /api/face-verify`
Called every 15 seconds (and on **Capture Now** / re-auth confirmation) by `proctor_widgets.js`.

* **Request body:**
  ```json
  {
    "session_id": "sess_P01",
    "participant_id": "P01",
    "phase": "exam",
    "image_base64": "data:image/jpeg;base64,..."
  }
  ```
* **Expected response:**
  ```json
  {
    "verified": true,
    "face_detected": true,
    "multiple_faces": false,
    "face_score": 92.4
  }
  ```

### 3. `GET /api/dashboard/{session_id}`
Polled every 5 seconds by `dashboard.js` in **Live Backend API** mode. May return either a single window object or `{ "windows": [ ... ] }`:

```json
{
  "window_label": "10s–20s",
  "active_modalities": "keyboard+mouse+face",
  "key_score": 84.2,
  "mouse_score": 78.5,
  "face_score": 91.0,
  "fused_score": 84.6,
  "status": "verified",
  "action": "none",
  "message": "Behavior consistent with enrolled profile."
}
```

Valid `status` values: `verified` | `idle` | `warning` | `flagged`  
Valid `action` values: `none` | `reauthenticate`