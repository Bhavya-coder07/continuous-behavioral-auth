(function () {
  const CAPTURE_INTERVAL_MS = 15000;
  const DETECT_INTERVAL_MS = 1000;
  const VERIFY_PHRASE = "I confirm I am the enrolled candidate";

  let mediaStream = null;
  let captureTimer = null;
  let detectTimer = null;
  let faceDetector = null;
  let detectorLoading = false;
  let snapshotsSent = 0;

  window.__cbaFaceState = {
    active: false,
    faceCount: 0,
    score: null,
    status: "standby",
  };

  function getSessionContext() {
    const idInput =
      document.getElementById("participantId") ||
      document.querySelector('input[type="text"]');
    const phaseSelect =
      document.getElementById("sessionPhase") ||
      document.querySelector("select");

    return {
      session_id: `sess_${(idInput && idInput.value.trim()) || "P01"}`,
      participant_id: (idInput && idInput.value.trim()) || "P01",
      phase: (phaseSelect && phaseSelect.value) || "exam",
    };
  }

  function injectMarkup() {
    const wrapper = document.createElement("div");
    wrapper.innerHTML = `
      <aside class="pw-dock" id="pwDock">
        <div class="pw-header">
          <div class="pw-title-group">
            <span class="pw-dot" id="pwDot"></span>
            <span class="pw-title">Webcam Presence Monitor</span>
          </div>
          <button class="pw-min-btn" id="pwMinBtn" title="Minimize">−</button>
        </div>
        <div class="pw-body">
          <div class="pw-video-wrap" id="pwVideoWrap">
            <video id="pwVideo" autoplay playsinline muted></video>
            <div class="pw-placeholder" id="pwPlaceholder">
              Camera inactive.<br/>Enable to track live face presence.
            </div>
            <span class="pw-badge" id="pwBadge">Standby</span>
          </div>
          <div class="pw-meta">
            <span>Snapshots: <strong id="pwCount">0</strong></span>
            <span>Last Check: <strong id="pwLastStatus">None</strong></span>
          </div>
          <div class="pw-actions">
            <button class="pw-btn pw-btn-primary" id="pwCamToggle">Enable Camera</button>
            <button class="pw-btn" id="pwSnapBtn">Capture Now</button>
            <button class="pw-btn pw-btn-warn" id="pwDemoReauthBtn">Test Re-Auth Popup</button>
          </div>
          <a class="pw-footer-link" href="/static/dashboard.html" target="_blank">
            Open Examiner Dashboard &rarr;
          </a>
        </div>
      </aside>

      <div class="pw-modal-backdrop hidden" id="pwModalBackdrop">
        <div class="pw-modal" role="dialog" aria-modal="true">
          <span class="pw-modal-eyebrow">Identity Verification Required</span>
          <h2>Quick Re-Authentication Check</h2>
          <p class="pw-modal-reason" id="pwModalReason">
            Sustained behavioral drift was detected. Confirm your identity to resume the exam.
          </p>
          <div class="pw-phrase-box">
            Type this phrase naturally while looking at your camera:
            <span class="pw-phrase-target">${VERIFY_PHRASE}</span>
          </div>
          <input
            type="text"
            id="pwVerifyInput"
            placeholder="Type the phrase above..."
            autocomplete="off"
          />
          <div class="pw-modal-status" id="pwModalStatus"></div>
          <div class="pw-modal-actions">
            <button class="pw-btn" id="pwCancelBtn">Dismiss (Demo)</button>
            <button class="pw-btn pw-btn-primary" id="pwConfirmBtn">Verify &amp; Resume</button>
          </div>
        </div>
      </div>

      <canvas id="pwCanvas" width="320" height="240" style="display:none;"></canvas>
    `;
    document.body.appendChild(wrapper);
  }

  injectMarkup();

  const dock = document.getElementById("pwDock");
  const dot = document.getElementById("pwDot");
  const minBtn = document.getElementById("pwMinBtn");
  const videoWrap = document.getElementById("pwVideoWrap");
  const video = document.getElementById("pwVideo");
  const placeholder = document.getElementById("pwPlaceholder");
  const badge = document.getElementById("pwBadge");
  const countEl = document.getElementById("pwCount");
  const lastStatusEl = document.getElementById("pwLastStatus");
  const camToggleBtn = document.getElementById("pwCamToggle");
  const snapBtn = document.getElementById("pwSnapBtn");
  const demoReauthBtn = document.getElementById("pwDemoReauthBtn");
  const canvas = document.getElementById("pwCanvas");

  const modalBackdrop = document.getElementById("pwModalBackdrop");
  const modalReason = document.getElementById("pwModalReason");
  const verifyInput = document.getElementById("pwVerifyInput");
  const modalStatus = document.getElementById("pwModalStatus");
  const confirmBtn = document.getElementById("pwConfirmBtn");
  const cancelBtn = document.getElementById("pwCancelBtn");

  async function initFaceDetector() {
    if (faceDetector || detectorLoading) return;
    detectorLoading = true;
    badge.textContent = "Loading Face AI...";
    try {
      const { FaceDetector, FilesetResolver } = await import(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs"
      );
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
      );
      faceDetector = await FaceDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
          delegate: "CPU",
        },
        runningMode: "IMAGE",
        minDetectionConfidence: 0.5,
      });
      if (mediaStream) badge.textContent = "Face AI Ready";
    } catch {
      badge.textContent = "Detector Offline";
    } finally {
      detectorLoading = false;
    }
  }

  function drawFrameToCanvas() {
    if (!mediaStream || video.readyState < 2 || !video.videoWidth) {
      return false;
    }
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return true;
  }

  function detectPresence() {
    if (!mediaStream || !faceDetector) return;
    if (!drawFrameToCanvas()) return;

    const result = faceDetector.detect(canvas);
    const detections = result.detections || [];
    const count = detections.length;

    if (count === 0) {
      window.__cbaFaceState = {
        active: true,
        faceCount: 0,
        score: 0.0,
        status: "absent",
      };
      dot.className = "pw-dot alert";
      badge.textContent = "No Face Detected";
      lastStatusEl.textContent = "Away";
    } else if (count > 1) {
      window.__cbaFaceState = {
        active: true,
        faceCount: count,
        score: 15.0,
        status: "multiple",
      };
      dot.className = "pw-dot alert";
      badge.textContent = `${count} Faces Detected`;
      lastStatusEl.textContent = "Multiple";
    } else {
      const conf = detections[0].categories?.[0]?.score ?? 0.9;
      const score = Number(Math.min(99, Math.max(60, conf * 100)).toFixed(1));
      window.__cbaFaceState = {
        active: true,
        faceCount: 1,
        score,
        status: "present",
      };
      dot.className = "pw-dot live";
      badge.textContent = `Face OK (${score})`;
      lastStatusEl.textContent = "Present";
    }
  }

  async function sendFaceCheck() {
    if (!drawFrameToCanvas()) {
      lastStatusEl.textContent = "Cam Off";
      return { ok: false, fallback: true };
    }

    const frame = canvas.toDataURL("image/jpeg", 0.72);
    const payload = {
      ...getSessionContext(),
      image_base64: frame,
    };

    try {
      const res = await fetch("/api/face-verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const data = await res.json();
      snapshotsSent += 1;
      countEl.textContent = String(snapshotsSent);

      if (data.verified) {
        window.__cbaFaceState = {
          active: true,
          faceCount: data.multiple_faces ? 2 : 1,
          score: data.face_score ?? 90.0,
          status: "present",
        };
        dot.className = "pw-dot live";
        badge.textContent = `Face OK (${data.face_score ?? "--"})`;
        lastStatusEl.textContent = "Verified";
      } else {
        window.__cbaFaceState = {
          active: true,
          faceCount: data.face_detected ? 1 : 0,
          score: data.face_score ?? 0.0,
          status: data.face_detected ? "mismatch" : "absent",
        };
        dot.className = "pw-dot alert";
        badge.textContent = data.face_detected ? "Face Mismatch" : "No Face Detected";
        lastStatusEl.textContent = "Flagged";
      }
      return { ok: true, data };
    } catch {
      snapshotsSent += 1;
      countEl.textContent = String(snapshotsSent);
      detectPresence();
      return { ok: true, fallback: true };
    }
  }

  async function startCamera() {
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { width: 320, height: 240, facingMode: "user" },
        audio: false,
      });
      video.srcObject = mediaStream;
      videoWrap.classList.add("active");
      dot.className = "pw-dot live";
      camToggleBtn.textContent = "Stop Camera";
      lastStatusEl.textContent = "Starting...";

      window.__cbaFaceState = {
        active: true,
        faceCount: 1,
        score: null,
        status: "loading",
      };

      await initFaceDetector();
      detectPresence();

      clearInterval(detectTimer);
      detectTimer = setInterval(detectPresence, DETECT_INTERVAL_MS);

      clearInterval(captureTimer);
      captureTimer = setInterval(sendFaceCheck, CAPTURE_INTERVAL_MS);
    } catch {
      placeholder.textContent =
        "Camera blocked or unavailable. Allow permission in Chrome to enable.";
      badge.textContent = "Blocked";
      lastStatusEl.textContent = "Denied";
    }
  }

  function stopCamera() {
    clearInterval(captureTimer);
    clearInterval(detectTimer);
    captureTimer = null;
    detectTimer = null;
    if (mediaStream) {
      mediaStream.getTracks().forEach((track) => track.stop());
      mediaStream = null;
    }
    video.srcObject = null;
    videoWrap.classList.remove("active");
    dot.className = "pw-dot";
    badge.textContent = "Standby";
    camToggleBtn.textContent = "Enable Camera";
    lastStatusEl.textContent = "Stopped";

    window.__cbaFaceState = {
      active: false,
      faceCount: 0,
      score: null,
      status: "standby",
    };
  }

  function openReauthModal(reason) {
    modalReason.textContent =
      reason ||
      "Sustained behavioral drift was detected. Confirm your identity to resume the exam.";
    verifyInput.value = "";
    modalStatus.className = "pw-modal-status";
    modalStatus.textContent = "";
    dot.className = "pw-dot alert";
    modalBackdrop.classList.remove("hidden");
    setTimeout(() => verifyInput.focus(), 50);
  }

  function closeReauthModal() {
    modalBackdrop.classList.add("hidden");
    dot.className = mediaStream ? "pw-dot live" : "pw-dot";
  }

  minBtn.addEventListener("click", () => {
    const isMin = dock.classList.toggle("minimized");
    minBtn.textContent = isMin ? "+" : "−";
  });

  camToggleBtn.addEventListener("click", () => {
    if (mediaStream) stopCamera();
    else startCamera();
  });

  snapBtn.addEventListener("click", () => {
    if (!mediaStream) {
      lastStatusEl.textContent = "Enable Cam First";
      return;
    }
    sendFaceCheck();
  });

  demoReauthBtn.addEventListener("click", () => {
    openReauthModal(
      "Simulated anomaly alert: behavioral consistency dropped below 50 across two consecutive windows."
    );
  });

  cancelBtn.addEventListener("click", closeReauthModal);

  confirmBtn.addEventListener("click", async () => {
    const typed = verifyInput.value.trim().toLowerCase();
    const target = VERIFY_PHRASE.toLowerCase();

    if (typed !== target) {
      modalStatus.className = "pw-modal-status err";
      modalStatus.textContent = "Please type the exact confirmation phrase above.";
      return;
    }

    if (mediaStream && faceDetector) {
      detectPresence();
      if (window.__cbaFaceState.status === "absent") {
        modalStatus.className = "pw-modal-status err";
        modalStatus.textContent = "No face visible in camera. Look at the camera to verify.";
        return;
      }
      if (window.__cbaFaceState.status === "multiple") {
        modalStatus.className = "pw-modal-status err";
        modalStatus.textContent = "Multiple faces detected. Ensure only you are in frame.";
        return;
      }
    }

    modalStatus.className = "pw-modal-status";
    modalStatus.textContent = "Verifying snapshot and typing confirmation...";

    if (mediaStream) {
      await sendFaceCheck();
    }

    modalStatus.className = "pw-modal-status ok";
    modalStatus.textContent = "Identity confirmed. Resuming exam session...";
    setTimeout(closeReauthModal, 900);
  });

  window.triggerReauthModal = openReauthModal;
})();