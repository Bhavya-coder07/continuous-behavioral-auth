// --- Configuration ---
const WINDOW_DURATION_MS = 10000;     // 10-second rolling window
const SEND_INTERVAL_MS = 5000;        // Send every 5 seconds (5s overlap)
const MOUSE_SAMPLE_MS = 25;           // Record cursor at most ~40 times/sec
const API_URL = "/api/events";

// --- Session State ---
let sessionActive = false;
let sessionId = null;
let sessionStartPerf = 0;
let lastKeyDown = null;
let lastKeyUp = null;
let lastMouseSample = 0;
let windowsSentCount = 0;

let sendTimer = null;
let clockTimer = null;

// Transient map kept ONLY in browser memory to pair keydown -> keyup.
// Keys (e.code) are deleted on keyup and are NEVER sent or stored.
const activeKeys = new Map();

// Rolling buffers storing ONLY anonymized timing and cursor metadata
let keystrokeBuffer = [];
let mouseBuffer = [];

// --- DOM Elements ---
const participantInput = document.getElementById("participantId");
const phaseSelect = document.getElementById("sessionPhase");
const consentCheck = document.getElementById("consentCheck");
const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const statusBadge = document.getElementById("statusBadge");
const elapsedLabel = document.getElementById("elapsedLabel");
const keyCountEl = document.getElementById("keyCount");
const mouseCountEl = document.getElementById("mouseCount");
const lastDwellEl = document.getElementById("lastDwell");
const lastFlightEl = document.getElementById("lastFlight");
const syncStatusEl = document.getElementById("syncStatus");
const windowsSentEl = document.getElementById("windowsSent");
const payloadPreviewEl = document.getElementById("payloadPreview");

// Monotonic clock (ms elapsed since session started)
function getElapsedMs() {
  return Number((performance.now() - sessionStartPerf).toFixed(2));
}

// Keep only events inside the current 10-second window
function pruneBuffers(windowStartMs) {
  keystrokeBuffer = keystrokeBuffer.filter((ev) => ev.t >= windowStartMs);
  mouseBuffer = mouseBuffer.filter((ev) => ev.t >= windowStartMs);
}

// Enable Start button only after user checks consent
consentCheck.addEventListener("change", () => {
  if (!sessionActive) {
    startBtn.disabled = !consentCheck.checked;
  }
});

// --- Start & Stop Session ---
startBtn.addEventListener("click", () => {
  if (!consentCheck.checked) return;

  sessionActive = true;
  sessionId = `${participantInput.value.trim() || "P01"}-${Date.now()}`;
  sessionStartPerf = performance.now();
  lastKeyDown = null;
  lastKeyUp = null;
  lastMouseSample = 0;
  windowsSentCount = 0;
  activeKeys.clear();
  keystrokeBuffer = [];
  mouseBuffer = [];

  // Lock setup controls during active session
  participantInput.disabled = true;
  phaseSelect.disabled = true;
  consentCheck.disabled = true;
  startBtn.disabled = true;
  stopBtn.disabled = false;

  statusBadge.textContent = "Monitoring Active";
  statusBadge.className = "badge badge-active";
  syncStatusEl.textContent = "Collecting first window...";
  syncStatusEl.className = "";
  windowsSentEl.textContent = "0";

  clockTimer = setInterval(() => {
    elapsedLabel.textContent = `Elapsed: ${(getElapsedMs() / 1000).toFixed(1)}s`;
    const currentStart = Math.max(0, getElapsedMs() - WINDOW_DURATION_MS);
    keyCountEl.textContent = keystrokeBuffer.filter((ev) => ev.t >= currentStart).length;
    mouseCountEl.textContent = mouseBuffer.filter((ev) => ev.t >= currentStart).length;
  }, 250);

  // Send a rolling 10s snapshot every 5s
  sendTimer = setInterval(sendWindowToBackend, SEND_INTERVAL_MS);
});

stopBtn.addEventListener("click", () => {
  if (!sessionActive) return;

  sessionActive = false;
  clearInterval(sendTimer);
  clearInterval(clockTimer);
  activeKeys.clear();

  participantInput.disabled = false;
  phaseSelect.disabled = false;
  consentCheck.disabled = false;
  startBtn.disabled = !consentCheck.checked;
  stopBtn.disabled = true;

  statusBadge.textContent = "Session Stopped";
  statusBadge.className = "badge badge-idle";
  syncStatusEl.textContent = "Stopped";
});

// --- Keystroke Dynamics Listeners (NO Characters Stored) ---
document.addEventListener("keydown", (e) => {
  if (!sessionActive || e.repeat) return;
  if (activeKeys.has(e.code)) return;

  const now = getElapsedMs();
  const ddMs = lastKeyDown !== null ? Number((now - lastKeyDown).toFixed(2)) : null;
  const udMs = lastKeyUp !== null ? Number((now - lastKeyUp).toFixed(2)) : null;

  activeKeys.set(e.code, { downTime: now, ddMs, udMs });
  lastKeyDown = now;
});

document.addEventListener("keyup", (e) => {
  if (!sessionActive) return;
  const entry = activeKeys.get(e.code);
  if (!entry) return;

  const upTime = getElapsedMs();
  activeKeys.delete(e.code); // Immediately drop key identifier from memory

  const dwellMs = Math.max(0, Number((upTime - entry.downTime).toFixed(2)));
  lastKeyUp = upTime;

  keystrokeBuffer.push({
    t: entry.downTime,
    dwell_ms: dwellMs,
    dd_ms: entry.ddMs,
    ud_ms: entry.udMs,
  });

  lastDwellEl.textContent = dwellMs.toFixed(0);
  lastFlightEl.textContent = entry.udMs !== null ? entry.udMs.toFixed(0) : "—";
});

// Prevent stuck keys if user switches tabs/windows mid-press
window.addEventListener("blur", () => {
  activeKeys.clear();
});

// --- Mouse Dynamics Listeners (Throttled Coordinates & Clicks) ---
document.addEventListener("mousemove", (e) => {
  if (!sessionActive) return;
  const now = getElapsedMs();
  if (now - lastMouseSample < MOUSE_SAMPLE_MS) return;

  lastMouseSample = now;
  mouseBuffer.push({
    t: now,
    x: Math.round(e.clientX),
    y: Math.round(e.clientY),
    type: "move",
  });
});

document.addEventListener("click", (e) => {
  if (!sessionActive) return;
  mouseBuffer.push({
    t: getElapsedMs(),
    x: Math.round(e.clientX),
    y: Math.round(e.clientY),
    type: "click",
  });
});

// --- Send 10-Second Rolling Window to FastAPI ---
async function sendWindowToBackend() {
  const windowEnd = getElapsedMs();
  const windowStart = Math.max(0, windowEnd - WINDOW_DURATION_MS);
  pruneBuffers(windowStart);

  const payload = {
    session_id: sessionId,
    participant_id: participantInput.value.trim() || "P01",
    phase: phaseSelect.value,
    window_start_ms: windowStart,
    window_end_ms: windowEnd,
    keystrokes: [...keystrokeBuffer],
    mouse_events: [...mouseBuffer],
  };

  // Show a compact sample so you can visually verify zero text is sent
  const preview = {
    participant_id: payload.participant_id,
    phase: payload.phase,
    window_s: `${(windowStart / 1000).toFixed(1)}s - ${(windowEnd / 1000).toFixed(1)}s`,
    keystroke_count: payload.keystrokes.length,
    sample_keystrokes: payload.keystrokes.slice(-2),
    mouse_count: payload.mouse_events.length,
    sample_mouse: payload.mouse_events.slice(-2),
  };
  payloadPreviewEl.textContent = JSON.stringify(preview, null, 2);

  try {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const result = await response.json();
    windowsSentCount += 1;
    windowsSentEl.textContent = String(windowsSentCount);
    syncStatusEl.textContent = result.is_inactive ? "OK (Idle window)" : "OK (Active)";
    syncStatusEl.className = "";
  } catch (err) {
    syncStatusEl.textContent = `Error: ${err.message}`;
    syncStatusEl.className = "sync-error";
  }
}