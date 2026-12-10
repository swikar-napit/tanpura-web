// ===== Web Tanpura — audio engine, metronome, sargam practice =====
// Written in plain ES5 so it also runs on old browsers (e.g. iPad 3 / iOS 9 Safari).
// No async/await, fetch, arrow functions, default params or optional chaining.
//
// Files live in audio/ folder:
//   Pancham: audio/c.wav, audio/cs.wav, ... audio/b.wav
//   Madhyam: audio/mc.wav, audio/mcs.wav, ... audio/mb.wav

(function () {
  "use strict";

  // ---------- small compatibility helpers ----------
  function each(list, fn) { Array.prototype.forEach.call(list, fn); }

  function setClass(el, cls, on) {
    if (on) el.classList.add(cls); else el.classList.remove(cls);
  }

  function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

  function focusedIsControl() {
    var el = document.activeElement;
    if (!el) return false;
    var tag = el.tagName;
    return tag === "BUTTON" || tag === "INPUT" || tag === "TEXTAREA" ||
      tag === "SELECT" || !!el.isContentEditable;
  }

  var NOTE_FILE = {
    "C": "c", "C#": "cs", "D": "d", "D#": "ds",
    "E": "e", "F": "f", "F#": "fs", "G": "g",
    "G#": "gs", "A": "a", "A#": "as", "B": "b"
  };
  var NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

  // ---------- DOM references ----------
  var volSlider = document.getElementById("volSlider");
  var volValue = document.getElementById("volValue");
  var grid = document.getElementById("pitchGrid");
  var selectedPitch = document.getElementById("selectedPitch");
  var transportBtn = document.getElementById("transportBtn");
  var shruthiToggle = document.getElementById("shruthiToggle");

  var bpmSlider = document.getElementById("bpmSlider");
  var bpmMainWrap = document.getElementById("bpmMainWrap");
  var bpmMainEl = document.getElementById("bpmMain");
  var bpmGhostUpEl = document.getElementById("bpmGhostUp");
  var bpmGhostDnEl = document.getElementById("bpmGhostDown");
  var tempoNameEl = document.getElementById("tempoName");
  var tapTempoBtn = document.getElementById("tapTempoBtn");
  var metroLightsEl = document.getElementById("metroLights");
  var metroBtn = document.getElementById("metroBtn");
  var metroPlayPath = document.getElementById("metroPlayPath");
  var metroStopRect = document.getElementById("metroStopRect");
  var beatsValueEl = document.getElementById("beatsValue");
  var beatsMinusBtn = document.getElementById("beatsMinusBtn");
  var beatsPlusBtn = document.getElementById("beatsPlusBtn");
  var bpmMinus1Btn = document.getElementById("bpmMinus1");
  var bpmMinus5Btn = document.getElementById("bpmMinus5");
  var bpmPlus1Btn = document.getElementById("bpmPlus1");
  var bpmPlus5Btn = document.getElementById("bpmPlus5");

  var practiceToggle = document.getElementById("practiceToggle");
  var swaraGrid = document.getElementById("swaraGrid");
  var scaleNameEl = document.getElementById("scaleName");
  var patternBtns = document.querySelectorAll(".seg-btn[data-pattern]");

  // ===== Audio engine =====
  var AudioCtor = window.AudioContext || window.webkitAudioContext;

  var audioCtx = null;
  var gainNode = null;
  var sourceNode = null;
  var sourceGain = null;       // per-source fade envelope (crossfade between notes)
  var sourceNorm = 1;
  var isPlaying = false;
  var currentDroneFile = null; // e.g. "c" or "mc"
  var practiceStartedDrone = false;
  var droneRequestId = 0;
  var outNode = null;          // master output (goes to a hidden <audio> so the OS treats it as media)
  var keepAliveEl = null;      // hidden <audio> element that keeps playback alive in background

  var DRONE_FADE = 0.04;

  function getAudioContext() {
    if (!audioCtx) {
      if (!AudioCtor) {
        alert("Sorry, this browser does not support Web Audio.");
        throw new Error("Web Audio not supported");
      }
      audioCtx = new AudioCtor();
      gainNode = audioCtx.createGain();
      gainNode.gain.value = volSlider.value / 100;
      outNode = audioCtx.createGain();
      gainNode.connect(outNode);
      setupBackgroundOutput(audioCtx);
      audioCtx.onstatechange = function () {
        // Phone call / lock / app switch can suspend or "interrupt" the context.
        if ((audioCtx.state === "suspended" || audioCtx.state === "interrupted") &&
          (isPlaying || metroIsPlaying) && !document.hidden) {
          resumeContext();
        }
      };
    }
    return audioCtx;
  }

  // Route all sound through a MediaStream -> <audio> element. Mobile browsers keep
  // playing (screen off / app in background) for media elements, but they suspend a
  // bare AudioContext. Falls back to the normal output on browsers without support.
  function connectDirect() {
    try { outNode.disconnect(); } catch (e) { }
    outNode.connect(audioCtx.destination);
    keepAliveEl = null;
  }

  function setupBackgroundOutput(ctx) {
    try {
      if (ctx.createMediaStreamDestination && window.Audio) {
        var dest = ctx.createMediaStreamDestination();
        var el = new Audio();
        if ("srcObject" in el) {
          el.srcObject = dest.stream;
          el.setAttribute("playsinline", "");
          outNode.connect(dest);
          keepAliveEl = el;
          return;
        }
      }
    } catch (e) { }
    outNode.connect(ctx.destination);
  }

  function startKeepAlive() {
    if (!keepAliveEl) return;
    try {
      var p = keepAliveEl.play();
      if (p && typeof p.then === "function") {
        p.then(null, function () { connectDirect(); }); // blocked -> never go silent
      }
    } catch (e) { connectDirect(); }
    updateMediaSession(true);
  }

  function syncKeepAlive() {
    if (!keepAliveEl) return;
    if (!isPlaying && !metroIsPlaying) {
      try { keepAliveEl.pause(); } catch (e) { }
      updateMediaSession(false);
    }
  }

  // Lock-screen / notification controls.
  function updateMediaSession(playing) {
    if (!("mediaSession" in navigator)) return;
    try {
      if (window.MediaMetadata && !updateMediaSession.done) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: "Web Tanpura", artist: "Tanpura drone & metronome"
        });
        navigator.mediaSession.setActionHandler("play", function () {
          if (!isPlaying) transportBtn.click();
        });
        navigator.mediaSession.setActionHandler("pause", function () {
          if (isPlaying) { stopTanpura(); setTransportUI(false); }
          if (metroIsPlaying) metroBtn.click();
        });
        updateMediaSession.done = true;
      }
      navigator.mediaSession.playbackState = playing ? "playing" : "paused";
    } catch (e) { }
  }

  // Coming back to the page: make sure everything is running again.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden || !(isPlaying || metroIsPlaying)) return;
    resumeContext();
    if (keepAliveEl && keepAliveEl.paused) startKeepAlive();
  }, false);

  // Old Safari has no ctx.resume() / ctx.state. Handle both cases.
  function resumeContext() {
    var ctx = getAudioContext();
    startKeepAlive();
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      try {
        var p = ctx.resume();
        if (p && typeof p.then === "function") return p;
      } catch (e) { }
    }
    return Promise.resolve();
  }

  // iOS 9 only lets audio start from inside a touch/click handler. Playing one
  // silent sample on the first taps "unlocks" the context for the rest of the page.
  var unlockAttempts = 0;
  function unlockAudio() {
    var ctx;
    try { ctx = getAudioContext(); } catch (e) { return; }
    unlockAttempts++;
    try {
      var buf = ctx.createBuffer(1, 1, 22050);
      var s = ctx.createBufferSource();
      s.buffer = buf;
      s.connect(ctx.destination);
      if (s.start) s.start(0); else s.noteOn(0);
      if (typeof ctx.resume === "function") ctx.resume();
    } catch (e) { }
    if (ctx.state === "running" || unlockAttempts >= 3) {
      document.removeEventListener("touchend", unlockAudio, false);
      document.removeEventListener("click", unlockAudio, false);
    }
  }
  document.addEventListener("touchend", unlockAudio, false);
  document.addEventListener("click", unlockAudio, false);

  // ===== Loudness normalisation =====
  var TARGET_RMS = 0.12;
  var PEAK_CEILING = 0.9;

  function loudnessGainFor(buffer) {
    var sumSq = 0, count = 0, peak = 0;
    for (var c = 0; c < buffer.numberOfChannels; c++) {
      var data = buffer.getChannelData(c);
      for (var i = 0; i < data.length; i++) {
        var v = data[i];
        sumSq += v * v;
        var a = v < 0 ? -v : v;
        if (a > peak) peak = a;
      }
      count += data.length;
    }
    var rms = Math.sqrt(sumSq / Math.max(1, count));
    if (rms < 1e-6 || peak < 1e-6) return 1;
    return Math.min(TARGET_RMS / rms, PEAK_CEILING / peak);
  }

  function setGainSmooth(param, value) {
    if (typeof param.setTargetAtTime === "function") {
      param.setTargetAtTime(value, audioCtx.currentTime, 0.05);
    } else {
      param.value = value;
    }
  }

  // Start `buffer` looping at audio-clock time `when`, crossfading out the old drone.
  function playBuffer(buffer, when) {
    var ctx = getAudioContext();
    var t = Math.max(when || 0, ctx.currentTime);
    var norm = buffer.normGain || 1;

    if (sourceNode) {
      try {
        sourceGain.gain.cancelScheduledValues(t);
        sourceGain.gain.setValueAtTime(sourceNorm, t);
        sourceGain.gain.linearRampToValueAtTime(0, t + DRONE_FADE);
        sourceNode.stop(t + DRONE_FADE + 0.02);
      } catch (e) { }
    }

    var src = ctx.createBufferSource();
    var g = ctx.createGain();
    src.buffer = buffer;
    src.loop = true;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(norm, t + DRONE_FADE);
    src.connect(g);
    g.connect(gainNode);
    if (src.start) src.start(t); else src.noteOn(t);

    sourceNode = src;
    sourceGain = g;
    sourceNorm = norm;
  }

  // ----- loading, decoding and caching -----
  // Old iPads have little memory, so we keep fewer decoded samples around there.
  var MAX_CACHE = window.fetch ? 24 : 12;
  var bufferCache = {};
  var cacheOrder = [];
  var loadingPromises = {};

  function cachePut(name, buffer) {
    bufferCache[name] = buffer;
    var at = cacheOrder.indexOf(name);
    if (at !== -1) cacheOrder.splice(at, 1);
    cacheOrder.push(name);
    var i = 0;
    while (cacheOrder.length > MAX_CACHE && i < cacheOrder.length) {
      var victim = cacheOrder[i];
      if (victim === currentDroneFile || victim === name) { i++; continue; }
      cacheOrder.splice(i, 1);
      delete bufferCache[victim];
    }
  }

  function fetchArrayBuffer(url) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", url, true);
      xhr.responseType = "arraybuffer";
      xhr.onload = function () {
        if ((xhr.status >= 200 && xhr.status < 300) || (xhr.status === 0 && xhr.response)) {
          resolve(xhr.response);
        } else {
          reject(new Error("Failed to load " + url));
        }
      };
      xhr.onerror = function () { reject(new Error("Failed to load " + url)); };
      xhr.send();
    });
  }

  // Callback form works everywhere (old Safari has no promise version).
  function decodeAudio(ctx, arr) {
    return new Promise(function (resolve, reject) {
      try {
        ctx.decodeAudioData(arr, resolve, function (err) {
          reject(err || new Error("Could not decode audio"));
        });
      } catch (e) { reject(e); }
    });
  }

  function loadAndDecode(filename) {
    if (bufferCache.hasOwnProperty(filename)) {
      cachePut(filename, bufferCache[filename]); // refresh its place in the cache
      return Promise.resolve(bufferCache[filename]);
    }
    if (loadingPromises.hasOwnProperty(filename)) return loadingPromises[filename];

    var ctx = getAudioContext();
    var promise = fetchArrayBuffer("audio/" + filename + ".wav")
      .then(function (arr) { return decodeAudio(ctx, arr); })
      .then(function (buffer) {
        buffer.normGain = loudnessGainFor(buffer);
        cachePut(filename, buffer);
        delete loadingPromises[filename];
        return buffer;
      }, function (err) {
        delete loadingPromises[filename];
        throw err;
      });

    loadingPromises[filename] = promise;
    return promise;
  }

  // Background preload, one file at a time (parallel decoding can run an old
  // iPad out of memory). Selected note and current shruthi mode go first.
  var preloadToken = 0;
  function preloadAllNotes(priorityNote) {
    var token = ++preloadToken;
    var order = NOTES.slice();
    if (priorityNote) {
      var p = order.indexOf(priorityNote);
      order = order.slice(p).concat(order.slice(0, p));
    }
    var first = shruthiToggle.checked ? "m" : "";
    var second = shruthiToggle.checked ? "" : "m";
    var names = [], i;
    for (i = 0; i < order.length; i++) names.push(first + NOTE_FILE[order[i]]);
    for (i = 0; i < order.length; i++) names.push(second + NOTE_FILE[order[i]]);
    names = names.slice(0, MAX_CACHE);

    var n = 0;
    function next() {
      if (token !== preloadToken || n >= names.length) return;
      loadAndDecode(names[n++]).then(next, next);
    }
    next();
  }

  function droneFileFor(note) {
    return (shruthiToggle.checked ? "m" : "") + NOTE_FILE[note];
  }

  function startTanpura(note) {
    var filename = droneFileFor(note);
    var requestId = ++droneRequestId;
    return resumeContext()
      .then(function () { return loadAndDecode(filename); })
      .then(function (buffer) {
        if (requestId !== droneRequestId) return; // something newer took over
        playBuffer(buffer);
        currentDroneFile = filename;
        isPlaying = true;
        refreshSwaraHighlight();
      });
  }

  function stopTanpura() {
    droneRequestId++;
    if (sourceNode) {
      try {
        if (sourceNode.stop) sourceNode.stop(0); else sourceNode.noteOff(0);
      } catch (e) { }
      sourceNode = null;
      sourceGain = null;
    }
    currentDroneFile = null;
    isPlaying = false;
    practiceStartedDrone = false;
    refreshSwaraHighlight();
    syncKeepAlive();
  }

  // Change the drone to `note` at audio time `when` (used by Sargam practice).
  function switchDrone(note, when) {
    var filename = droneFileFor(note);
    if (filename === currentDroneFile && sourceNode) return;

    var requestId = ++droneRequestId;
    function go(buffer, t) {
      if (requestId !== droneRequestId) return;
      playBuffer(buffer, t);
      currentDroneFile = filename;
      refreshSwaraHighlight();
    }

    if (bufferCache.hasOwnProperty(filename)) {
      go(bufferCache[filename], when);
    } else {
      loadAndDecode(filename).then(function (b) { go(b, 0); }, function (e) {
        if (window.console) console.error(e);
      });
    }
  }

  // ===== Volume slider =====
  volSlider.addEventListener("input", function () {
    volValue.textContent = volSlider.value + "%";
    volSlider.style.setProperty("--fill", volSlider.value + "%");
    if (gainNode) setGainSmooth(gainNode.gain, volSlider.value / 100);
  });

  // ===== Pitch grid =====
  var selectedNote = "C";

  function setTransportUI(playing) {
    transportBtn.textContent = playing ? "\u25A0 Stop" : "\u25B6 Start";
    setClass(transportBtn, "playing", playing);
    transportBtn.setAttribute("aria-pressed", String(playing));
  }

  // Restart the drone on the current note, with the Start button showing progress.
  function reloadDroneWithUI(failMessage) {
    transportBtn.textContent = "\u2026 Loading";
    transportBtn.disabled = true;
    return startTanpura(droneNote())
      .then(function () {
        transportBtn.textContent = "\u25A0 Stop";
      }, function (err) {
        if (window.console) console.error(err);
        stopTanpura();
        setTransportUI(false);
        if (failMessage) alert(failMessage);
      })
      .then(function () { transportBtn.disabled = false; });
  }

  function selectPitch(note) {
    each(document.querySelectorAll(".pitch-btn"), function (b) {
      var on = b.getAttribute("data-note") === note;
      setClass(b, "selected", on);
      b.setAttribute("aria-pressed", String(on));
    });
    selectedNote = note;
    selectedPitch.textContent = note;
    renderScale();

    if (isPlaying) {
      reloadDroneWithUI("Could not load audio for " + note + ". Make sure audio/" +
        NOTE_FILE[note] + ".wav exists.");
    }
  }

  function buildPitchButtons(container) {
    NOTES.forEach(function (note) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pitch-btn" + (note === selectedNote ? " selected" : "");
      btn.setAttribute("data-note", note);
      btn.textContent = note;
      btn.setAttribute("aria-pressed", String(note === selectedNote));
      btn.addEventListener("click", function () { selectPitch(note); });
      container.appendChild(btn);
    });
  }
  buildPitchButtons(grid);

  // ===== Play / Stop button =====
  transportBtn.addEventListener("click", function () {
    if (isPlaying) {
      stopTanpura();
      setTransportUI(false);
      return;
    }
    transportBtn.textContent = "\u2026 Loading";
    transportBtn.disabled = true;
    startTanpura(droneNote())
      .then(function () {
        setTransportUI(true);
      }, function (err) {
        if (window.console) console.error(err);
        setTransportUI(false);
        alert("Could not load audio/" + NOTE_FILE[selectedNote] + ".wav \u2014 make sure the file exists.");
      })
      .then(function () { transportBtn.disabled = false; });
  });

  // ===== Theme switcher (Light / System / Dark) =====
  (function () {
    var THEME_KEY = "theme";
    var root = document.documentElement;
    var btns = {
      light: document.getElementById("themeLightBtn"),
      system: document.getElementById("themeSystemBtn"),
      dark: document.getElementById("themeDarkBtn")
    };

    function getSavedChoice() {
      try {
        var saved = localStorage.getItem(THEME_KEY);
        if (saved === "light" || saved === "dark") return saved;
      } catch (e) { }
      return "system";
    }

    function applyChoice(choice) {
      if (choice === "system") {
        root.removeAttribute("data-theme");
        try { localStorage.removeItem(THEME_KEY); } catch (e) { }
      } else {
        root.setAttribute("data-theme", choice);
        try { localStorage.setItem(THEME_KEY, choice); } catch (e) { }
      }
      Object.keys(btns).forEach(function (key) {
        var isActive = key === choice;
        setClass(btns[key], "active", isActive);
        btns[key].setAttribute("aria-pressed", String(isActive));
      });
    }

    btns.light.addEventListener("click", function () { applyChoice("light"); });
    btns.system.addEventListener("click", function () { applyChoice("system"); });
    btns.dark.addEventListener("click", function () { applyChoice("dark"); });

    // Old browsers have no matchMedia change events or no prefers-color-scheme: skip quietly.
    if (window.matchMedia) {
      var mql = window.matchMedia("(prefers-color-scheme: light)");
      var onChange = function () {
        if (getSavedChoice() === "system") applyChoice("system");
      };
      if (mql.addEventListener) mql.addEventListener("change", onChange);
      else if (mql.addListener) mql.addListener(onChange);
    }

    applyChoice(getSavedChoice());
  })();

  // ===== Keyboard shortcuts: Space = tanpura, M = metronome =====
  document.addEventListener("keydown", function (e) {
    if (e.code !== "Space" && e.key !== " ") return;
    if (focusedIsControl()) return;
    e.preventDefault();
    if (!transportBtn.disabled) transportBtn.click();
  });

  document.addEventListener("keydown", function (e) {
    if (e.key !== "m" && e.key !== "M") return;
    if (focusedIsControl()) return;
    e.preventDefault();
    if (!metroBtn.disabled) metroBtn.click();
  });

  // ===== Metronome =====
  // Lookahead scheduler: a JS timer wakes up often, but clicks are scheduled
  // against audioCtx.currentTime, so tempo stays steady.
  var SCHEDULE_AHEAD_TIME = 0.1;
  var LOOKAHEAD_INTERVAL = 25;
  var BPM_MIN = 40;
  var BPM_MAX = 350;
  var BEATS_MIN = 1;
  var BEATS_MAX = 16;

  var bpm = parseInt(bpmSlider.value, 10);
  var beatsPerBar = 4;
  var accents = [true, false, false, false];
  var metroIsPlaying = false;
  var metroTimerId = null;
  var nextNoteTime = 0;
  var currentBeat = 0;
  var tapTimes = [];

  var TEMPO_NAMES = [
    { max: 45, name: "Larghissimo" },
    { max: 60, name: "Largo" },
    { max: 66, name: "Larghetto" },
    { max: 76, name: "Adagio" },
    { max: 108, name: "Andante" },
    { max: 120, name: "Moderato" },
    { max: 156, name: "Allegro" },
    { max: 176, name: "Vivace" },
    { max: 200, name: "Presto" },
    { max: Infinity, name: "Prestissimo" }
  ];

  function tempoNameFor(value) {
    for (var i = 0; i < TEMPO_NAMES.length; i++) {
      if (value <= TEMPO_NAMES[i].max) return TEMPO_NAMES[i].name;
    }
    return "";
  }

  function updateBpmDisplay() {
    bpmGhostUpEl.textContent = bpm > BPM_MIN ? bpm - 1 : "";
    bpmGhostDnEl.textContent = bpm < BPM_MAX ? bpm + 1 : "";
    tempoNameEl.textContent = tempoNameFor(bpm);
    bpmSlider.value = bpm;
    var pct = ((bpm - BPM_MIN) / (BPM_MAX - BPM_MIN)) * 100;
    bpmSlider.style.setProperty("--fill", pct + "%");
  }

  function setBpm(value) {
    cancelBpmRoll();
    bpm = clamp(value, BPM_MIN, BPM_MAX);
    bpmMainEl.textContent = bpm;
    bpmMainEl.setAttribute("aria-label", bpm + " beats per minute");
    updateBpmDisplay();
  }

  // While the tempo changes, one tall strip of equal-sized numbers scrolls through
  // the whole display (upper, middle and lower). Its position is a float that eases
  // toward the target every frame, so repeated taps / slider drags retarget smoothly.
  var bpmCenterEl = bpmMainWrap.parentNode;
  var rollOverlay = null;
  var rollStrip = null;
  var rollPos = 0;
  var rollTarget = 0;
  var rollRowH = 0;
  var rollSlotTop = 0;
  var rollRaf = 0;
  var rollLast = 0;
  var rollActive = false;
  var rollHideTimer = null;
  var ROLL_TAU = 80; // ms; smaller = snappier

  function removeNode(el) {
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function nowMs() {
    return (window.performance && window.performance.now) ? window.performance.now() : new Date().getTime();
  }

  function ensureRollStrip() {
    if (rollOverlay) return;
    var html = "";
    for (var v = BPM_MIN - 1; v <= BPM_MAX + 1; v++) {
      html += "<span>" + (v >= BPM_MIN && v <= BPM_MAX ? v : "") + "</span>";
    }
    rollStrip = document.createElement("span");
    rollStrip.className = "bpm-roll-track";
    rollStrip.innerHTML = html;
    rollOverlay = document.createElement("div");
    rollOverlay.className = "bpm-roll-view";
    rollOverlay.setAttribute("aria-hidden", "true");
    rollOverlay.appendChild(rollStrip);
    bpmCenterEl.appendChild(rollOverlay);
  }

  function renderRoll() {
    var ty = rollSlotTop - (rollPos - (BPM_MIN - 1)) * rollRowH;
    var tf = "translate3d(0," + ty + "px,0)";
    rollStrip.style.webkitTransform = tf;
    rollStrip.style.transform = tf;
  }

  function scheduleRollFrame() {
    var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
    rollRaf = raf(rollFrame);
  }

  function stopRollLoop() {
    if (!rollRaf) return;
    var caf = window.cancelAnimationFrame || clearTimeout;
    caf(rollRaf);
    rollRaf = 0;
  }

  function endRoll() {
    stopRollLoop();
    rollActive = false;
    dragging = false;
    dragPending = false;
    bpmMainEl.style.opacity = "1";
    bpmGhostUpEl.style.opacity = "";
    bpmGhostDnEl.style.opacity = "";
    if (rollOverlay) {
      rollOverlay.style.opacity = "0";
      clearTimeout(rollHideTimer);
      rollHideTimer = setTimeout(function () {
        if (!rollActive && rollOverlay) rollOverlay.style.display = "none";
      }, 160);
    }
  }

  function rollFrame() {
    rollRaf = 0;
    if (!rollActive) return;
    var t = nowMs();
    var dt = Math.min(50, Math.max(0, t - rollLast));
    rollLast = t;
    var diff = rollTarget - rollPos;
    if (Math.abs(diff) < 0.02) {
      rollPos = rollTarget;
      renderRoll();
      endRoll();
      return;
    }
    rollPos += diff * (1 - Math.exp(-dt / ROLL_TAU));
    renderRoll();
    scheduleRollFrame();
  }

  function cancelBpmRoll() {
    if (rollActive) endRoll();
  }

  // Show the scrolling overlay with its position at `from` (does not start the easing loop).
  function beginRollOverlay(from) {
    ensureRollStrip();
    rollRowH = bpmMainWrap.clientHeight;
    rollSlotTop = bpmMainWrap.offsetTop;
    rollPos = from;
    renderRoll();

    clearTimeout(rollHideTimer);
    rollOverlay.style.display = "block";
    void rollOverlay.offsetWidth; // let the fade-in transition start from opacity 0
    rollOverlay.style.opacity = "1";
    bpmMainEl.style.opacity = "0";
    bpmGhostUpEl.style.opacity = "0";
    bpmGhostDnEl.style.opacity = "0";
    rollActive = true;
  }

  function applyBpmText() {
    bpmMainEl.textContent = bpm;
    bpmMainEl.setAttribute("aria-label", bpm + " beats per minute");
    updateBpmDisplay();
  }

  function setBpmAnimated(value) {
    var target = clamp(value, BPM_MIN, BPM_MAX);
    if (target === bpm || dragging) return;

    var from = bpm;
    bpm = target;
    applyBpmText(); // final text for the static numbers underneath

    rollTarget = target;
    if (rollActive) return; // already rolling: just retarget, the loop keeps going

    beginRollOverlay(from);
    rollLast = nowMs();
    scheduleRollFrame();
  }

  // ===== Finger / mouse drag on the tempo display =====
  // Dragging up scrolls the column up (tempo goes up); dragging down lowers it.
  // The numbers follow the finger 1:1, and a flick keeps gliding before settling.
  var dragging = false;       // true once the drag has moved past the tap threshold
  var dragPending = false;    // pressed down, not yet moved far enough
  var dragStartY = 0;
  var dragAnchorY = 0;
  var dragAnchorPos = 0;
  var dragLastY = 0;
  var dragLastT = 0;
  var dragVel = 0;            // rows per ms, positive = tempo increasing
  var lastTouchTime = 0;
  var DRAG_THRESHOLD = 4;     // px before a press counts as a drag
  var FLICK_GLIDE_MS = 500;   // how far a flick keeps travelling

  function dragBegin(y) {
    dragPending = true;
    dragging = false;
    dragStartY = dragLastY = y;
    dragLastT = nowMs();
    dragVel = 0;
  }

  function dragMove(y) {
    if (!dragPending && !dragging) return false;
    if (!dragging) {
      if (Math.abs(y - dragStartY) < DRAG_THRESHOLD) return false;
      dragging = true;
      dragPending = false;
      stopRollLoop(); // freeze any easing in progress, keep the overlay where it is
      if (!rollActive) beginRollOverlay(bpm);
      dragAnchorY = y;
      dragAnchorPos = rollPos;
      dragLastY = y;
      dragLastT = nowMs();
    }
    if (!rollActive) { dragging = false; return false; } // cancelled (e.g. tap tempo)

    var t = nowMs();
    var dtm = t - dragLastT;
    if (dtm > 0) {
      var inst = ((dragLastY - y) / rollRowH) / dtm;
      dragVel = dragVel * 0.7 + inst * 0.3;
    }
    dragLastY = y;
    dragLastT = t;

    rollPos = clamp(dragAnchorPos + (dragAnchorY - y) / rollRowH, BPM_MIN, BPM_MAX);
    renderRoll();

    var rounded = Math.round(rollPos);
    if (rounded !== bpm) {
      bpm = rounded;
      applyBpmText();
    }
    return true;
  }

  function dragEnd() {
    dragPending = false;
    if (!dragging) return;
    dragging = false;

    var vel = (nowMs() - dragLastT > 80) ? 0 : dragVel; // finger paused before lifting: no glide
    var target = clamp(Math.round(rollPos + vel * FLICK_GLIDE_MS), BPM_MIN, BPM_MAX);
    bpm = target;
    applyBpmText();
    rollTarget = target;
    rollLast = nowMs();
    scheduleRollFrame();
  }

  var passiveSupported = false;
  try {
    var probe = Object.defineProperty({}, "passive", { get: function () { passiveSupported = true; } });
    window.addEventListener("test", null, probe);
  } catch (e) { }
  var noPassive = passiveSupported ? { passive: false } : false;

  bpmCenterEl.addEventListener("touchstart", function (e) {
    lastTouchTime = nowMs();
    if (e.touches.length !== 1) return;
    dragBegin(e.touches[0].clientY);
  }, noPassive);

  bpmCenterEl.addEventListener("touchmove", function (e) {
    lastTouchTime = nowMs();
    if (e.touches.length !== 1) return;
    if (dragMove(e.touches[0].clientY) && e.cancelable !== false) e.preventDefault();
  }, noPassive);

  function touchFinish() {
    lastTouchTime = nowMs();
    dragEnd();
  }
  bpmCenterEl.addEventListener("touchend", touchFinish, false);
  bpmCenterEl.addEventListener("touchcancel", touchFinish, false);

  // Mouse (desktop). Ignore the emulated mouse events that follow a touch.
  bpmCenterEl.addEventListener("mousedown", function (e) {
    if (nowMs() - lastTouchTime < 800 || e.button !== 0) return;
    dragBegin(e.clientY);
    e.preventDefault();
  }, false);
  document.addEventListener("mousemove", function (e) {
    if (nowMs() - lastTouchTime < 800) return;
    dragMove(e.clientY);
  }, false);
  document.addEventListener("mouseup", function () {
    if (nowMs() - lastTouchTime < 800) return;
    dragEnd();
  }, false);

  updateBpmDisplay();

  bpmSlider.addEventListener("input", function () {
    setBpmAnimated(parseInt(bpmSlider.value, 10));
  });

  bpmMinus1Btn.addEventListener("click", function () { setBpmAnimated(bpm - 1); });
  bpmPlus1Btn.addEventListener("click", function () { setBpmAnimated(bpm + 1); });
  bpmMinus5Btn.addEventListener("click", function () { setBpmAnimated(bpm - 5); });
  bpmPlus5Btn.addEventListener("click", function () { setBpmAnimated(bpm + 5); });

  function updateBeatsDisplay() {
    beatsValueEl.textContent = beatsPerBar;
    beatsMinusBtn.disabled = beatsPerBar <= BEATS_MIN;
    beatsPlusBtn.disabled = beatsPerBar >= BEATS_MAX;
  }

  function setBeatsPerBar(value) {
    beatsPerBar = clamp(value, BEATS_MIN, BEATS_MAX);
    currentBeat = 0;
    updateBeatsDisplay();
    buildMetroLights();
  }

  beatsMinusBtn.addEventListener("click", function () { setBeatsPerBar(beatsPerBar - 1); });
  beatsPlusBtn.addEventListener("click", function () { setBeatsPerBar(beatsPerBar + 1); });

  function updateLightLabel(light, i) {
    light.setAttribute("aria-pressed", String(accents[i]));
    light.setAttribute("aria-label", "Beat " + (i + 1) + ", checkpoint " + (accents[i] ? "on" : "off"));
  }

  function toggleAccent(i) {
    accents[i] = !accents[i];
    var light = metroLightsEl.children[i];
    setClass(light, "accent", accents[i]);
    updateLightLabel(light, i);
  }

  function buildMetroLights() {
    var next = [];
    for (var i = 0; i < beatsPerBar; i++) next.push(i < accents.length ? accents[i] : false);
    accents = next;

    metroLightsEl.innerHTML = "";
    for (var j = 0; j < beatsPerBar; j++) {
      (function (idx) {
        var light = document.createElement("button");
        light.type = "button";
        light.className = "metro-light" + (accents[idx] ? " accent" : "");
        light.setAttribute("data-beat", idx);
        updateLightLabel(light, idx);
        light.addEventListener("click", function () { toggleAccent(idx); });
        metroLightsEl.appendChild(light);
      })(j);
    }
  }
  buildMetroLights();
  updateBeatsDisplay();

  function flashBeat(beatIndex) {
    var lights = metroLightsEl.querySelectorAll(".metro-light");
    each(lights, function (l) { l.classList.remove("lit"); });
    if (lights[beatIndex]) {
      lights[beatIndex].classList.add("lit");
      setTimeout(function () {
        if (lights[beatIndex]) lights[beatIndex].classList.remove("lit");
      }, 100);
    }
  }

  // Short synthesized click — accented beat is higher and louder.
  function scheduleClick(beatIndex, time) {
    var ctx = getAudioContext();
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();

    var isAccent = !!accents[beatIndex];
    osc.frequency.value = isAccent ? 1500 : 1000;

    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(isAccent ? 0.9 : 0.55, time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.06);

    osc.connect(gain);
    gain.connect(outNode);
    if (osc.start) osc.start(time); else osc.noteOn(time);
    if (osc.stop) osc.stop(time + 0.07); else osc.noteOff(time + 0.07);

    var delayMs = Math.max(0, (time - ctx.currentTime) * 1000);
    setTimeout(function () { flashBeat(beatIndex); }, delayMs);
  }

  function metroScheduler() {
    var ctx = getAudioContext();
    if (nextNoteTime < ctx.currentTime - 0.2) nextNoteTime = ctx.currentTime + 0.05; // after a suspend
    var ahead = document.hidden ? 2.0 : SCHEDULE_AHEAD_TIME;
    while (nextNoteTime < ctx.currentTime + ahead) {
      if (currentBeat === 0) onBarStart(nextNoteTime); // Sargam practice moves on the downbeat
      scheduleClick(currentBeat, nextNoteTime);
      nextNoteTime += 60.0 / bpm;
      currentBeat = (currentBeat + 1) % beatsPerBar;
    }
    metroTimerId = setTimeout(metroScheduler, LOOKAHEAD_INTERVAL);
  }

  function startMetronome() {
    return resumeContext().then(function () {
      var ctx = getAudioContext();
      currentBeat = 0;
      nextNoteTime = ctx.currentTime + 0.05;
      metroIsPlaying = true;
      if (practiceOn) beginPractice(false);
      metroScheduler();
    });
  }

  function stopMetronome() {
    clearTimeout(metroTimerId);
    metroTimerId = null;
    metroIsPlaying = false;
    each(metroLightsEl.querySelectorAll(".metro-light"), function (l) { l.classList.remove("lit"); });
    if (practiceOn) endPractice();
    syncKeepAlive();
  }

  // Tap tempo: average the last few taps; forget them after a 2 s pause.
  tapTempoBtn.addEventListener("click", function () {
    var now = (window.performance && performance.now) ? performance.now() : new Date().getTime();
    if (tapTimes.length && now - tapTimes[tapTimes.length - 1] > 2000) tapTimes = [];
    tapTimes.push(now);
    if (tapTimes.length > 8) tapTimes.shift();

    if (tapTimes.length >= 2) {
      var total = 0;
      for (var i = 1; i < tapTimes.length; i++) total += tapTimes[i] - tapTimes[i - 1];
      var avgMs = total / (tapTimes.length - 1);
      setBpm(Math.round(60000 / avgMs));
    }
  });

  // Play/stop icon: two shapes that we show/hide (innerHTML on <svg> is unreliable in old Safari).
  function setMetroIcon(playing) {
    metroPlayPath.style.display = playing ? "none" : "";
    metroStopRect.style.display = playing ? "" : "none";
  }

  metroBtn.addEventListener("click", function () {
    if (metroBtn.disabled) return;

    if (metroIsPlaying) {
      stopMetronome();
      setClass(metroBtn, "playing", false);
      metroBtn.setAttribute("aria-pressed", "false");
      metroBtn.setAttribute("aria-label", "Start metronome");
      setMetroIcon(false);
    } else {
      metroBtn.disabled = true;
      startMetronome().then(function () {
        setClass(metroBtn, "playing", true);
        metroBtn.setAttribute("aria-pressed", "true");
        metroBtn.setAttribute("aria-label", "Stop metronome");
        setMetroIcon(true);
        metroBtn.disabled = false;
      }, function (err) {
        if (window.console) console.error(err);
        metroBtn.disabled = false;
      });
    }
  });

  // ===== Sargam practice =====
  // Major scale W W H W W W H -> semitone offsets 0 2 4 5 7 9 11 12.
  var SWARAS = [
    { name: "Sa", offset: 0 },
    { name: "Re", offset: 2 },
    { name: "Ga", offset: 4 },
    { name: "Ma", offset: 5 },
    { name: "Pa", offset: 7 },
    { name: "Dha", offset: 9 },
    { name: "Ni", offset: 11 },
    { name: "Sa", offset: 12, high: true }
  ];

  var PATTERNS = {
    up: [0, 1, 2, 3, 4, 5, 6],
    down: [7, 6, 5, 4, 3, 2, 1, 0],
    updown: [0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1]
  };

  var practiceOn = false;
  var practicePattern = "up";
  var practiceStep = 0;
  var currentSwara = 0;
  var practiceShown = -1;

  function swaraNote(i) {
    return NOTES[(NOTES.indexOf(selectedNote) + SWARAS[i].offset) % 12];
  }

  function practiceRunning() { return practiceOn && metroIsPlaying; }

  function droneNote() {
    return practiceRunning() ? swaraNote(currentSwara) : selectedNote;
  }

  function renderScale() {
    scaleNameEl.textContent = selectedNote + " Major";
    swaraGrid.innerHTML = "";
    SWARAS.forEach(function (swara, i) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "swara-btn" + (swara.high ? " swara-btn--high" : "");
      btn.setAttribute("data-index", i);
      btn.setAttribute("aria-label",
        (swara.high ? "Higher " : "") + swara.name + ", note " + swaraNote(i) + ". Play drone.");
      btn.innerHTML =
        '<span class="swara-name">' + swara.name + "</span>" +
        '<span class="swara-note">' + swaraNote(i) + "</span>";
      btn.addEventListener("click", function () { previewSwara(i); });
      swaraGrid.appendChild(btn);
    });
    refreshSwaraHighlight();
  }

  function refreshSwaraHighlight() {
    var active = -1;
    if (practiceRunning()) {
      active = practiceShown;
    } else if (isPlaying && currentDroneFile) {
      for (var i = 0; i < SWARAS.length; i++) {
        if (droneFileFor(swaraNote(i)) === currentDroneFile) { active = i; break; }
      }
    }
    each(swaraGrid.querySelectorAll(".swara-btn"), function (btn, i) {
      var on = i === active;
      setClass(btn, "active", on);
      if (on) btn.setAttribute("aria-current", "step");
      else btn.removeAttribute("aria-current");
    });
  }

  function previewSwara(i) {
    if (practiceRunning()) return; // the metronome is driving the drone
    startTanpura(swaraNote(i)).then(function () {
      setTransportUI(true);
      refreshSwaraHighlight();
    }, function (err) {
      if (window.console) console.error(err);
      alert("Could not load the drone for " + swaraNote(i) + ". Make sure the audio file exists.");
    });
  }

  // Called by the metronome scheduler on every downbeat with its exact audio time.
  function onBarStart(time) {
    if (!practiceOn) return;

    var seq = PATTERNS[practicePattern];
    var idx = seq[practiceStep % seq.length];
    practiceStep++;
    currentSwara = idx;

    if (isPlaying) switchDrone(swaraNote(idx), time);

    var delayMs = Math.max(0, (time - getAudioContext().currentTime) * 1000);
    setTimeout(function () {
      if (!practiceRunning()) return;
      practiceShown = idx;
      refreshSwaraHighlight();
    }, delayMs);
  }

  function beginPractice(immediate) {
    practiceStep = 0;
    currentSwara = 0;
    practiceShown = -1;
    if (!isPlaying) {
      practiceStartedDrone = true;
      if (immediate) {
        startTanpura(selectedNote).then(function () {
          setTransportUI(true);
          refreshSwaraHighlight();
        }, function (e) { if (window.console) console.error(e); });
      } else {
        // The scheduler starts the drone on the very first downbeat.
        isPlaying = true;
        setTransportUI(true);
      }
    }
  }

  function endPractice() {
    practiceShown = -1;
    currentSwara = 0;
    practiceStep = 0;
    if (practiceStartedDrone) {
      stopTanpura();
      setTransportUI(false);
    } else if (isPlaying) {
      switchDrone(selectedNote);
    }
    refreshSwaraHighlight();
  }

  practiceToggle.addEventListener("change", function () {
    practiceOn = practiceToggle.checked;
    if (!metroIsPlaying) return;
    if (practiceOn) beginPractice(true);
    else endPractice();
  });

  each(patternBtns, function (btn) {
    btn.addEventListener("click", function () {
      practicePattern = btn.getAttribute("data-pattern");
      practiceStep = 0;
      each(patternBtns, function (b) {
        var on = b === btn;
        setClass(b, "selected", on);
        b.setAttribute("aria-pressed", String(on));
      });
    });
  });

  renderScale();

  // ===== Madhyam Shruthi toggle =====
  shruthiToggle.addEventListener("change", function () {
    preloadAllNotes(selectedNote); // re-order the background loading for the new mode
    if (isPlaying) {
      reloadDroneWithUI();
    }
  });

  // ===== Background preload =====
  // Loading/decoding needs no user gesture, so start right away (one file at a time).
  try {
    getAudioContext();
    preloadAllNotes("C");
  } catch (e) { }
})();