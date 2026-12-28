const MAX_POINTS = 20;
const MAX_LOG_ROWS = 15;
const liveChannel = new BroadcastChannel("cba_live_channel");

let isRunning = false;
let timerId = null;
let elapsedSeconds = 0;
let currentScenario = "genuine";

let sessionStartedAt = null;
let sessionStoppedAt = null;
let sessionHistory = [];
let reauthEvents = [];
let reauthTriggeredCount = 0;
let reauthPassedCount = 0;

const sessionIdInput = document.getElementById("sessionIdInput");
const modeSelect = document.getElementById("modeSelect");
const toggleStreamBtn = document.getElementById("toggleStreamBtn");
const viewReportBtn = document.getElementById("viewReportBtn");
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

const reportBackdrop = document.getElementById("reportBackdrop");
const closeReportBtn = document.getElementById("closeReportBtn");
const doneReportBtn = document.getElementById("doneReportBtn");
const reportVerdictPill = document.getElementById("reportVerdictPill");
const reportMeta = document.getElementById("reportMeta");
const repDuration = document.getElementById("repDuration");
const repAvgFused = document.getElementById("repAvgFused");
const repTotalWindows = document.getElementById("repTotalWindows");
const repReauth = document.getElementById("repReauth");
const barVerified = document.getElementById("barVerified");
const barIdle = document.getElementById("barIdle");
const barWarning = document.getElementById("barWarning");
const barFlagged = document.getElementById("barFlagged");
const legendVerified = document.getElementById("legendVerified");
const legendIdle = document.getElementById("legendIdle");
const legendWarning = document.getElementById("legendWarning");
const legendFlagged = document.getElementById("legendFlagged");
const reportEventsList = document.getElementById("reportEventsList");
const downloadCsvBtn = document.getElementById("downloadCsvBtn");
const downloadJsonBtn = document.getElementById("downloadJsonBtn");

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

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeCsv(value) {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function getSafeParticipantId() {
  const raw = sessionIdInput.value.trim() || "P01";
  return raw.replace(/[^a-zA-Z0-9_-]/g, "") || "P01";
}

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

  const actionText = customAction || (entry.action === "reauthenticate" ? "Re-Auth Prompt" : "None");
  const row = document.createElement("tr");
  row.innerHTML = `
    <td>${escapeHtml(entry.window_label)}</td>
    <td>${escapeHtml(entry.active_modalities || "—")}</td>
    <td>${formatScore(entry.key_score)}</td>
    <td>${formatScore(entry.mouse_score)}</td>
    <td>${formatScore(entry.face_score)}</td>
    <td><strong>${formatScore(entry.fused_score)}</strong></td>
    <td><span class="pill ${statusClass(entry.status)}">${escapeHtml(entry.status)}</span></td>
    <td>${escapeHtml(actionText)}</td>
  `;
  eventLogBody.prepend(row);

  while (eventLogBody.children.length > MAX_LOG_ROWS) {
    eventLogBody.removeChild(eventLogBody.lastChild);
  }
}

function renderEntry(entry) {
  if (!sessionStartedAt) sessionStartedAt = Date.now();

  sessionHistory.push({
    window_label: entry.window_label,
    active_modalities: entry.active_modalities || "",
    key_score: entry.key_score ?? null,
    mouse_score: entry.mouse_score ?? null,
    face_score: entry.face_score ?? null,
    fused_score: entry.fused_score ?? null,
    status: entry.status || "idle",
    action: entry.action || "none",
    message: entry.message || "",
    recorded_at: new Date().toISOString(),
  });

  if (entry.action === "reauthenticate") {
    reauthTriggeredCount += 1;
    reauthEvents.push({
      time: new Date().toLocaleTimeString(),
      window: entry.window_label,
      type: "Auto Re-Auth Triggered",
      detail: entry.message || "Behavioral consistency dropped below threshold.",
    });
  } else if (entry.status === "flagged") {
    reauthEvents.push({
      time: new Date().toLocaleTimeString(),
      window: entry.window_label,
      type: "Flagged Window",
      detail: entry.message || "Anomaly detected.",
    });
  }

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

function buildReportSummary() {
  const total = sessionHistory.length;
  const counts = { verified: 0, idle: 0, warning: 0, flagged: 0 };
  const activeScores = [];

  sessionHistory.forEach((row) => {
    if (counts[row.status] !== undefined) counts[row.status] += 1;
    if (row.fused_score !== null && row.fused_score !== undefined) {
      activeScores.push(Number(row.fused_score));
    }
  });

  const avgFused = activeScores.length
    ? Number((activeScores.reduce((s, v) => s + v, 0) / activeScores.length).toFixed(1))
    : null;

  const endTime = isRunning ? Date.now() : (sessionStoppedAt || Date.now());
  const durationMs = sessionStartedAt ? Math.max(0, endTime - sessionStartedAt) : 0;

  let verdict = "No Data";
  let verdictClass = "pill-neutral";
  if (total > 0) {
    if (counts.flagged >= 2 || reauthTriggeredCount > reauthPassedCount) {
      verdict = "Review Required";
      verdictClass = "pill-flagged";
    } else if (counts.flagged === 1 || counts.warning >= 2) {
      verdict = "Minor Drift Noted";
      verdictClass = "pill-warning";
    } else {
      verdict = "Integrity Verified";
      verdictClass = "pill-verified";
    }
  }

  return {
    participant_id: sessionIdInput.value.trim() || "P01",
    data_source: modeSelect.value,
    generated_at: new Date().toISOString(),
    duration_seconds: Math.floor(durationMs / 1000),
    duration_label: formatDuration(durationMs),
    total_windows: total,
    average_fused_score: avgFused,
    counts,
    reauth_triggered: reauthTriggeredCount,
    reauth_passed: reauthPassedCount,
    verdict,
    verdictClass,
    notable_events: reauthEvents,
    windows: sessionHistory,
  };
}

function openReportModal() {
  const summary = buildReportSummary();
  const modeLabel =
    modeSelect.options[modeSelect.selectedIndex]?.text || modeSelect.value;

  reportMeta.textContent = `Participant ${summary.participant_id} • ${modeLabel} • Generated ${new Date().toLocaleTimeString()}`;
  reportVerdictPill.className = `pill ${summary.verdictClass}`;
  reportVerdictPill.textContent = summary.verdict;

  repDuration.textContent = summary.duration_label;
  repAvgFused.textContent = summary.average_fused_score !== null ? summary.average_fused_score.toFixed(1) : "--";
  repTotalWindows.textContent = String(summary.total_windows);
  repReauth.textContent = `${summary.reauth_passed} / ${summary.reauth_triggered}`;

  const denom = Math.max(summary.total_windows, 1);
  barVerified.style.width = `${(summary.counts.verified / denom) * 100}%`;
  barIdle.style.width = `${(summary.counts.idle / denom) * 100}%`;
  barWarning.style.width = `${(summary.counts.warning / denom) * 100}%`;
  barFlagged.style.width = `${(summary.counts.flagged / denom) * 100}%`;

  legendVerified.textContent = String(summary.counts.verified);
  legendIdle.textContent = String(summary.counts.idle);
  legendWarning.textContent = String(summary.counts.warning);
  legendFlagged.textContent = String(summary.counts.flagged);

  if (summary.notable_events.length === 0) {
    reportEventsList.innerHTML = `<li class="report-empty">No anomalies or verification challenges recorded yet.</li>`;
  } else {
    reportEventsList.innerHTML = summary.notable_events
      .slice()
      .reverse()
      .map(
        (ev) =>
          `<li><strong>${escapeHtml(ev.type)}</strong> (${escapeHtml(ev.window)} • ${escapeHtml(ev.time)}) — ${escapeHtml(ev.detail)}</li>`
      )
      .join("");
  }

  const hasData = summary.total_windows > 0;
  downloadCsvBtn.disabled = !hasData;
  downloadJsonBtn.disabled = !hasData;

  reportBackdrop.classList.remove("hidden");
}

function closeReportModal() {
  reportBackdrop.classList.add("hidden");
}

function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function exportCsv() {
  if (sessionHistory.length === 0) return;
  const headers = [
    "window_label",
    "active_modalities",
    "key_score",
    "mouse_score",
    "face_score",
    "fused_score",
    "status",
    "action",
    "message",
    "recorded_at",
  ];
  const lines = [headers.join(",")];
  sessionHistory.forEach((row) => {
    lines.push(headers.map((h) => escapeCsv(row[h])).join(","));
  });
  const filename = `cba_report_${getSafeParticipantId()}.csv`;
  triggerDownload(filename, lines.join("\n"), "text/csv;charset=utf-8;");
}

function exportJson() {
  if (sessionHistory.length === 0) return;
  const summary = buildReportSummary();
  delete summary.verdictClass;
  const filename = `cba_report_${getSafeParticipantId()}.json`;
  triggerDownload(filename, JSON.stringify(summary, null, 2), "application/json");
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
  if (!sessionStartedAt) sessionStartedAt = Date.now();
  sessionStoppedAt = null;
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
  if (!isRunning) return;
  isRunning = false;
  sessionStoppedAt = Date.now();
  clearInterval(timerId);
  timerId = null;
  toggleStreamBtn.textContent = "Start Monitoring";
}

function resetDashboard() {
  isRunning = false;
  clearInterval(timerId);
  timerId = null;
  toggleStreamBtn.textContent = "Start Monitoring";

  elapsedSeconds = 0;
  sessionStartedAt = null;
  sessionStoppedAt = null;
  sessionHistory = [];
  reauthEvents = [];
  reauthTriggeredCount = 0;
  reauthPassedCount = 0;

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
  closeReportModal();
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
    reauthPassedCount += 1;
    reauthEvents.push({
      time: msg.time || new Date().toLocaleTimeString(),
      window: "Live Check",
      type: "Re-Auth Passed",
      detail: `Candidate ${msg.participant_id || "P01"} verified presence and confirmation phrase.`,
    });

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
  if (!sessionStartedAt) sessionStartedAt = Date.now();
  reauthTriggeredCount += 1;
  reauthEvents.push({
    time: new Date().toLocaleTimeString(),
    window: "Manual",
    type: "Manual Re-Auth Triggered",
    detail: "Examiner manually requested identity verification.",
  });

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

viewReportBtn.addEventListener("click", openReportModal);
closeReportBtn.addEventListener("click", closeReportModal);
doneReportBtn.addEventListener("click", closeReportModal);
downloadCsvBtn.addEventListener("click", exportCsv);
downloadJsonBtn.addEventListener("click", exportJson);

reportBackdrop.addEventListener("click", (e) => {
  if (e.target === reportBackdrop) closeReportModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !reportBackdrop.classList.contains("hidden")) {
    closeReportModal();
  }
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