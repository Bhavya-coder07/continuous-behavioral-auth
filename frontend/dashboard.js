const MAX_POINTS = 20;
const MAX_LOG_ROWS = 15;
const liveChannel = new BroadcastChannel("cba_live_channel");

let isRunning = false;
let timerId = null;
let elapsedSeconds = 0;
let currentScenario = "genuine";

const sessionIdInput = document.getElementById("sessionIdInput");
const modeSelect = document.getElementById("modeSelect");
const toggleStreamBtn = document.getElementById("toggleStreamBtn");
const resetBtn = document.getElementById("resetBtn");
const remoteReauthBtn = document.getElementById("remoteReauthBtn");
const connectionStatus = document.getElementById("connectionStatus");
const simulatorStrip = document.getElementById("simulatorStrip");
const scenarioControls = document.getElementById("scenarioControls");

const fusedScoreVal = document.getElementById("fusedScoreVal");
const statusPill = document.getElementById("statusPill");
const keyScoreVal = document.getElementById("keyScoreVal");
const mouseScoreVal = document.getElementById("mouseScoreVal");
const faceScoreVal = document.getElementById("faceScoreVal");
const reauthBanner = document.getElementById("reauthBanner");
const reauthBannerText = document.getElementById("reauthBannerText");
const eventLogBody = document.getElementById("eventLogBody");

const thresholdLinePlugin = {
  id: "thresholdLine",
  afterDatasetsDraw(chart) {
    const { ctx, chartArea, scales } = chart;
    if (!chartArea || !scales.y) return;
    const y = scales.y.getPixelForValue(50);

    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = "#B91C1C";
    ctx.lineWidth = 1.5;
    ctx.moveTo(chartArea.left, y);
    ctx.lineTo(chartArea.right, y);
    ctx.stroke();

    ctx.fillStyle = "#B91C1C";
    ctx.font = "600 11px Manrope, sans-serif";
    ctx.fillText("Anomaly Threshold (50)", chartArea.left + 8, y - 6);
    ctx.restore();
  },
};

const trustChart = new Chart(document.getElementById("trustChart"), {
  type: "line",
  data: {
    labels: [],
    datasets: [
      {
        label: "Fused Consistency",
        data: [],
        borderColor: "#526B50",
        backgroundColor: "rgba(82, 107, 80, 0.12)",
        borderWidth: 3,
        tension: 0.3,
        fill: true,
        spanGaps: false,
        pointRadius: 4,
      },
      {
        label: "Keyboard",
        data: [],
        borderColor: "#2563EB",
        borderWidth: 1.8,
        borderDash: [4, 4],
        tension: 0.25,
        spanGaps: false,
        pointRadius: 2.5,
      },
      {
        label: "Mouse",
        data: [],
        borderColor: "#D97706",
        borderWidth: 1.8,
        borderDash: [4, 4],
        tension: 0.25,
        spanGaps: false,
        pointRadius: 2.5,
      },
      {
        label: "Face",
        data: [],
        borderColor: "#7C3AED",
        borderWidth: 1.8,
        tension: 0.2,
        spanGaps: true,
        pointRadius: 2.5,
      },
    ],
  },
  options: {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 250 },
    scales: {
      y: { min: 0, max: 100, grid: { color: "#EFECE4" } },
      x: { grid: { display: false } },
    },
    plugins: {
      legend: {
        position: "top",
        labels: { usePointStyle: true, boxWidth: 8 },
      },
    },
  },
  plugins: [thresholdLinePlugin],
});

function randomInRange(min, max) {
  return Number((min + Math.random() * (max - min)).toFixed(1));
}

function formatWindowLabel(seconds) {
  const start = Math.max(0, seconds - 10);
  return `${start}s–${seconds}s`;
}

function generateSimulatedWindow() {
  elapsedSeconds += 5;
  const label = formatWindowLabel(elapsedSeconds);

  if (currentScenario === "idle") {
    return {
      window_label: label,
      active_modalities: "idle (camera present)",
      key_score: null,
      mouse_score: null,
      face_score: randomInRange(88, 95),
      fused_score: null,
      status: "idle",
      action: "none",
      message: "Student inactive — reading/thinking pause, not penalized.",
    };
  }

  if (currentScenario === "warning") {
    const key = randomInRange(52, 64);
    const mouse = randomInRange(50, 62);
    const face = randomInRange(74, 84);
    return {
      window_label: label,
      active_modalities: "keyboard+mouse+face",
      key_score: key,
      mouse_score: mouse,
      face_score: face,
      fused_score: Number((0.4 * key + 0.3 * mouse + 0.3 * face).toFixed(1)),
      status: "warning",
      action: "none",
      message: "Minor behavioral drift detected; continuing observation.",
    };
  }

  if (currentScenario === "impostor") {
    const key = randomInRange(20, 38);
    const mouse = randomInRange(22, 42);
    const face = randomInRange(18, 36);
    return {
      window_label: label,
      active_modalities: "keyboard+mouse+face",
      key_score: key,
      mouse_score: mouse,
      face_score: face,
      fused_score: Number((0.4 * key + 0.3 * mouse + 0.3 * face).toFixed(1)),
      status: "flagged",
      action: "reauthenticate",
      message: "Sustained anomaly across modalities — re-authentication modal triggered.",
    };
  }

  const key = randomInRange(76, 92);
  const mouse = randomInRange(70, 88);
  const face = randomInRange(86, 96);
  return {
    window_label: label,
    active_modalities: "keyboard+mouse+face",
    key_score: key,
    mouse_score: mouse,
    face_score: face,
    fused_score: Number((0.4 * key + 0.3 * mouse + 0.3 * face).toFixed(1)),
    status: "verified",
    action: "none",
    message: "Behavior consistent with enrolled profile.",
  };
}

function formatScore(val) {
  return val === null || val === undefined ? "—" : Number(val).toFixed(1);
}

function statusClass(status) {
  const map = {
    verified: "pill-verified",
    idle: "pill-idle",
    warning: "pill-warning",
    flagged: "pill-flagged",
  };
  return map[status] || "pill-neutral";
}

function addLogRow(entry, customAction) {
  const emptyRow = eventLogBody.querySelector(".empty-row");
  if (emptyRow) emptyRow.remove();

  const row = document.createElement("tr");
  row.innerHTML = `
    <td>${entry.window_label}</td>
    <td>${entry.active_modalities || "—"}</td>
    <td>${formatScore(entry.key_score)}</td>
    <td>${formatScore(entry.mouse_score)}</td>
    <td>${formatScore(entry.face_score)}</td>
    <td><strong>${formatScore(entry.fused_score)}</strong></td>
    <td><span class="pill ${statusClass(entry.status)}">${entry.status}</span></td>
    <td>${customAction || (entry.action === "reauthenticate" ? "Re-Auth Prompt" : "None")}</td>
  `;
  eventLogBody.prepend(row);

  while (eventLogBody.children.length > MAX_LOG_ROWS) {
    eventLogBody.removeChild(eventLogBody.lastChild);
  }
}

function renderEntry(entry) {
  fusedScoreVal.textContent = entry.status === "idle" ? "IDLE" : formatScore(entry.fused_score);
  keyScoreVal.textContent = formatScore(entry.key_score);
  mouseScoreVal.textContent = formatScore(entry.mouse_score);
  faceScoreVal.textContent = formatScore(entry.face_score);

  statusPill.className = `pill ${statusClass(entry.status)}`;
  statusPill.textContent = entry.status;

  if (entry.action === "reauthenticate") {
    reauthBanner.classList.remove("hidden");
    reauthBannerText.textContent = entry.message || "Verification challenge sent to student.";
  } else if (entry.status !== "flagged") {
    reauthBanner.classList.add("hidden");
  }

  trustChart.data.labels.push(entry.window_label);
  trustChart.data.datasets[0].data.push(entry.fused_score);
  trustChart.data.datasets[1].data.push(entry.key_score);
  trustChart.data.datasets[2].data.push(entry.mouse_score);
  trustChart.data.datasets[3].data.push(entry.face_score);

  if (trustChart.data.labels.length > MAX_POINTS) {
    trustChart.data.labels.shift();
    trustChart.data.datasets.forEach((ds) => ds.data.shift());
  }
  trustChart.update();
  addLogRow(entry);
}

async function pollLiveBackend() {
  const sessionId = encodeURIComponent(sessionIdInput.value.trim() || "P01");
  try {
    const res = await fetch(`/api/dashboard/${sessionId}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    const latest = Array.isArray(payload.windows) ? payload.windows.at(-1) : payload;
    if (latest) {
      renderEntry(latest);
      connectionStatus.textContent = `Connected to /api/dashboard/${sessionId} — receiving live windows.`;
    }
  } catch (err) {
    connectionStatus.textContent = `Backend endpoint /api/dashboard/${sessionId} not live yet (${err.message}).`;
  }
}

function tick() {
  if (modeSelect.value === "simulator") {
    renderEntry(generateSimulatedWindow());
    connectionStatus.textContent = `Demo Simulator active for ${sessionIdInput.value || "P01"}.`;
  } else if (modeSelect.value === "live") {
    pollLiveBackend();
  }
}

function syncModeUI() {
  simulatorStrip.classList.toggle("hidden", modeSelect.value !== "simulator");
}

function startMonitoring() {
  if (isRunning) return;
  isRunning = true;
  toggleStreamBtn.textContent = "Pause Monitoring";

  if (modeSelect.value === "bridge") {
    connectionStatus.textContent =
      "Listening to your open /exam tab — start typing, moving the mouse, or pausing there.";
    return;
  }

  tick();
  const intervalMs = modeSelect.value === "simulator" ? 2000 : 5000;
  timerId = setInterval(tick, intervalMs);
}

function stopMonitoring() {
  isRunning = false;
  clearInterval(timerId);
  timerId = null;
  toggleStreamBtn.textContent = "Start Monitoring";
}

function resetDashboard() {
  stopMonitoring();
  elapsedSeconds = 0;
  trustChart.data.labels = [];
  trustChart.data.datasets.forEach((ds) => (ds.data = []));
  trustChart.update();

  fusedScoreVal.textContent = "--";
  keyScoreVal.textContent = "--";
  mouseScoreVal.textContent = "--";
  faceScoreVal.textContent = "--";
  statusPill.className = "pill pill-neutral";
  statusPill.textContent = "Standby";
  reauthBanner.classList.add("hidden");
  eventLogBody.innerHTML = `<tr class="empty-row"><td colspan="8">No windows evaluated yet.</td></tr>`;
  connectionStatus.textContent = "Dashboard reset. Click Start Monitoring to begin.";
}

liveChannel.onmessage = (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "WINDOW_UPDATE" && modeSelect.value === "bridge" && isRunning) {
    if (msg.participant_id) sessionIdInput.value = msg.participant_id;
    renderEntry(msg.data);
    connectionStatus.textContent = `Receiving live telemetry from /exam tab (${msg.participant_id || "P01"}).`;
  }

  if (msg.type === "REAUTH_PASSED") {
    reauthBanner.classList.add("hidden");
    statusPill.className = "pill pill-verified";
    statusPill.textContent = "verified";
    connectionStatus.textContent = `Student (${msg.participant_id || "P01"}) passed re-authentication at ${msg.time}.`;
    addLogRow(
      {
        window_label: msg.time || "Now",
        active_modalities: "re-auth check",
        key_score: null,
        mouse_score: null,
        face_score: null,
        fused_score: null,
        status: "verified",
      },
      "Re-Auth Passed"
    );
  }
};

remoteReauthBtn.addEventListener("click", () => {
  liveChannel.postMessage({
    type: "TRIGGER_REAUTH",
    reason: "Examiner manually triggered an identity verification check.",
  });
  reauthBanner.classList.remove("hidden");
  reauthBannerText.textContent =
    "Manual re-authentication prompt sent to the open /exam tab. Waiting for student confirmation...";
});

toggleStreamBtn.addEventListener("click", () => {
  if (isRunning) stopMonitoring();
  else startMonitoring();
});

resetBtn.addEventListener("click", resetDashboard);

modeSelect.addEventListener("change", () => {
  syncModeUI();
  if (isRunning) {
    stopMonitoring();
    startMonitoring();
  }
});

scenarioControls.addEventListener("click", (e) => {
  const btn = e.target.closest(".chip");
  if (!btn) return;
  currentScenario = btn.dataset.scenario;
  scenarioControls.querySelectorAll(".chip").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
});

syncModeUI();