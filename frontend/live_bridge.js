(function () {
  const channel = new BroadcastChannel("cba_live_channel");
  const WINDOW_MS = 10000;
  const SEND_EVERY_MS = 5000;

  const keyDownTimes = new Map();
  let keyEvents = [];
  let mouseEvents = [];
  let lastMouse = null;

  let baselineDwell = null;
  let baselineSpeed = null;
  let dwellSamples = [];
  let speedSamples = [];
  let elapsedSeconds = 0;
  let consecutiveFlags = 0;

  function getParticipantId() {
    const input =
      document.getElementById("participantId") ||
      document.querySelector('input[type="text"]');
    return (input && input.value.trim()) || "P01";
  }

  function isReauthOpen() {
    const modal = document.getElementById("pwModalBackdrop");
    return modal && !modal.classList.contains("hidden");
  }

  document.addEventListener("keydown", (e) => {
    if (e.repeat || isReauthOpen()) return;
    keyDownTimes.set(e.code, performance.now());
  });

  document.addEventListener("keyup", (e) => {
    if (isReauthOpen()) return;
    const start = keyDownTimes.get(e.code);
    if (!start) return;
    keyDownTimes.delete(e.code);
    const now = performance.now();
    const dwell = now - start;
    if (dwell > 15 && dwell < 1000) {
      keyEvents.push({ t: now, dwell });
    }
  });

  document.addEventListener("mousemove", (e) => {
    if (isReauthOpen()) return;
    const now = performance.now();
    if (lastMouse) {
      const dt = (now - lastMouse.t) / 1000;
      if (dt >= 0.04) {
        const dist = Math.hypot(e.clientX - lastMouse.x, e.clientY - lastMouse.y);
        mouseEvents.push({ t: now, speed: dist / dt });
        lastMouse = { x: e.clientX, y: e.clientY, t: now };
      }
    } else {
      lastMouse = { x: e.clientX, y: e.clientY, t: now };
    }
  });

  function average(arr) {
    return arr.reduce((sum, v) => sum + v, 0) / arr.length;
  }

  function evaluateAndBroadcast() {
    if (isReauthOpen()) return;

    const now = performance.now();
    keyEvents = keyEvents.filter((ev) => now - ev.t <= WINDOW_MS);
    mouseEvents = mouseEvents.filter((ev) => now - ev.t <= WINDOW_MS);

    elapsedSeconds += 5;
    const windowLabel = `${Math.max(0, elapsedSeconds - 10)}s–${elapsedSeconds}s`;

    let keyScore = null;
    if (keyEvents.length >= 3) {
      const avgDwell = average(keyEvents.map((k) => k.dwell));
      if (baselineDwell === null) {
        dwellSamples.push(avgDwell);
        if (dwellSamples.length >= 2) baselineDwell = average(dwellSamples);
        keyScore = Number((85 + Math.random() * 7).toFixed(1));
      } else {
        const diffRatio = Math.abs(avgDwell - baselineDwell) / Math.max(baselineDwell, 40);
        keyScore = Number(Math.max(18, Math.min(96, 92 - diffRatio * 75)).toFixed(1));
      }
    }

    let mouseScore = null;
    if (mouseEvents.length >= 5) {
      const avgSpeed = average(mouseEvents.map((m) => m.speed));
      if (baselineSpeed === null) {
        speedSamples.push(avgSpeed);
        if (speedSamples.length >= 2) baselineSpeed = average(speedSamples);
        mouseScore = Number((82 + Math.random() * 7).toFixed(1));
      } else {
        const diffRatio = Math.abs(avgSpeed - baselineSpeed) / Math.max(baselineSpeed, 120);
        mouseScore = Number(Math.max(20, Math.min(95, 90 - diffRatio * 45)).toFixed(1));
      }
    }

    const faceState = window.__cbaFaceState || { active: false, score: null, status: "standby" };
    const faceScore = faceState.active ? faceState.score : null;
    const faceViolation =
      faceState.active &&
      (faceState.status === "absent" ||
        faceState.status === "multiple" ||
        faceState.status === "mismatch");

    let fusedScore = null;
    let status = "idle";
    let action = "none";
    let message = "Student inactive — reading/thinking pause, not penalized.";
    const activeList = [];

    if (keyScore !== null) activeList.push("keyboard");
    if (mouseScore !== null) activeList.push("mouse");
    if (faceState.active) {
      if (faceState.status === "absent") activeList.push("no face");
      else if (faceState.status === "multiple") activeList.push("multiple faces");
      else if (faceScore !== null) activeList.push("face");
    }

    if (faceViolation) {
      fusedScore = faceScore ?? 0.0;
      status = "flagged";
      consecutiveFlags += 1;
      message =
        faceState.status === "absent"
          ? "No face detected in camera frame."
          : faceState.status === "multiple"
          ? "Multiple faces detected in camera frame."
          : "Webcam identity mismatch detected.";
    } else if (keyScore !== null || mouseScore !== null) {
      const parts = [];
      if (keyScore !== null) parts.push({ val: keyScore, w: 0.45 });
      if (mouseScore !== null) parts.push({ val: mouseScore, w: 0.30 });
      if (faceScore !== null) parts.push({ val: faceScore, w: 0.25 });

      const totalW = parts.reduce((s, p) => s + p.w, 0);
      fusedScore = Number(
        (parts.reduce((s, p) => s + p.val * p.w, 0) / totalW).toFixed(1)
      );

      if (fusedScore < 50) {
        status = "flagged";
        consecutiveFlags += 1;
        message = "Behavioral anomaly detected on live exam tab.";
      } else if (fusedScore < 68) {
        status = "warning";
        consecutiveFlags = 0;
        message = "Minor behavioral drift detected; continuing observation.";
      } else {
        status = "verified";
        consecutiveFlags = 0;
        message = "Live behavior consistent with baseline.";
      }
    }

    if (consecutiveFlags >= 2) {
      action = "reauthenticate";
      consecutiveFlags = 0;
      if (typeof window.triggerReauthModal === "function") {
        window.triggerReauthModal(
          `${message} Please look at the camera and confirm your identity.`
        );
      }
    }

    channel.postMessage({
      type: "WINDOW_UPDATE",
      participant_id: getParticipantId(),
      data: {
        window_label: windowLabel,
        active_modalities:
          activeList.length ? activeList.join("+") : "idle (no input)",
        key_score: keyScore,
        mouse_score: mouseScore,
        face_score: faceScore,
        fused_score: fusedScore,
        status,
        action,
        message,
      },
    });
  }

  setInterval(evaluateAndBroadcast, SEND_EVERY_MS);

  channel.onmessage = (event) => {
    const msg = event.data;
    if (!msg) return;
    if (msg.type === "TRIGGER_REAUTH" && typeof window.triggerReauthModal === "function") {
      window.triggerReauthModal(
        msg.reason || "Examiner requested immediate identity verification."
      );
    }
  };

  const statusEl = document.getElementById("pwModalStatus");
  if (statusEl) {
    const observer = new MutationObserver(() => {
      if (statusEl.classList.contains("ok")) {
        channel.postMessage({
          type: "REAUTH_PASSED",
          participant_id: getParticipantId(),
          time: new Date().toLocaleTimeString(),
        });
      }
    });
    observer.observe(statusEl, { attributes: true, attributeFilter: ["class"] });
  }
})();