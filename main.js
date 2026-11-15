// ===== Audio engine — real .wav samples, seamless loop =====
//
// Files live in audio/ folder:
//   Pancham: audio/c.wav, audio/cs.wav, ... audio/b.wav
//   Madhyam: audio/mc.wav, audio/mcs.wav, ... audio/mb.wav
//
// Note name → filename mapping:
//   C→c, C#→cs, D→d, D#→ds, E→e, F→f,
//   F#→fs, G→g, G#→gs, A→a, A#→as, B→b

const NOTE_FILE = {
  "C": "c", "C#": "cs", "D": "d", "D#": "ds",
  "E": "e", "F": "f", "F#": "fs", "G": "g",
  "G#": "gs", "A": "a", "A#": "as", "B": "b"
};

let audioCtx = null;
let gainNode = null;
let sourceNode = null;
let sourceGain = null;       // per-source fade envelope (lets us crossfade between notes)
let sourceNorm = 1;          // loudness-normalisation gain of the sounding sample
let audioBuffer = null;
let isPlaying = false;
let currentDroneFile = null; // e.g. "c" or "mc" — which sample is sounding right now
let practiceStartedDrone = false; // true if Scale Practice (not the Start button) turned the drone on
let droneRequestId = 0;      // lets a late-loading sample be ignored if something newer was requested

const DRONE_FADE = 0.04;     // seconds — short crossfade so note changes never click

function getAudioContext() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    gainNode = audioCtx.createGain();
    gainNode.gain.value = volSlider.value / 100;
    gainNode.connect(audioCtx.destination);
  }
  return audioCtx;
}

// ===== Loudness normalisation =====
// The recordings were not all captured at the same level, so some notes sounded
// louder than others. When a file is decoded we measure its average loudness
// (RMS) and work out the gain that brings it to one common level. The gain is
// capped so a sample's peaks never clip.
const TARGET_RMS = 0.12;   // common loudness every note is brought to (about -18 dBFS)
const PEAK_CEILING = 0.9;  // never boost a sample's loudest peak past this

function loudnessGainFor(buffer) {
  let sumSq = 0;
  let count = 0;
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      sumSq += v * v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    count += data.length;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, count));
  if (rms < 1e-6 || peak < 1e-6) return 1; // silent file: leave alone
  return Math.min(TARGET_RMS / rms, PEAK_CEILING / peak);
}

// Start `buffer` looping at audio-clock time `when` (default: now),
// crossfading out whatever drone is currently sounding.
function playBuffer(buffer, when) {
  const ctx = getAudioContext();
  const t = Math.max(when || 0, ctx.currentTime);
  const norm = buffer.normGain || 1;

  if (sourceNode) {
    try {
      sourceGain.gain.cancelScheduledValues(t);
      sourceGain.gain.setValueAtTime(sourceNorm, t);
      sourceGain.gain.linearRampToValueAtTime(0, t + DRONE_FADE);
      sourceNode.stop(t + DRONE_FADE + 0.02);
    } catch (e) { }
  }

  const src = ctx.createBufferSource();
  const g = ctx.createGain();
  src.buffer = buffer;
  src.loop = true;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(norm, t + DRONE_FADE);
  src.connect(g);
  g.connect(gainNode);
  src.start(t);

  sourceNode = src;
  sourceGain = g;
  sourceNorm = norm;
}

// Cache of decoded buffers, keyed by filename (e.g. "c", "mc")
const bufferCache = new Map();
// Tracks in-flight loads so we never fetch/decode the same file twice in parallel
const loadingPromises = new Map();

async function loadAndDecode(filename) {
  if (bufferCache.has(filename)) return bufferCache.get(filename);
  if (loadingPromises.has(filename)) return loadingPromises.get(filename);

  const ctx = getAudioContext();
  const url = `audio/${filename}.wav`;

  const promise = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`Failed to load ${url}`);
      return res.arrayBuffer();
    })
    .then((arr) => ctx.decodeAudioData(arr))
    .then((buffer) => {
      buffer.normGain = loudnessGainFor(buffer);
      bufferCache.set(filename, buffer);
      loadingPromises.delete(filename);
      return buffer;
    })
    .catch((err) => {
      loadingPromises.delete(filename);
      throw err;
    });

  loadingPromises.set(filename, promise);
  return promise;
}

// Quietly preload every note (both shruthi modes) in the background
// so switching pitch/mode later is instant. The currently-selected note
// (default "C") goes first so it's ready as fast as possible.
function preloadAllNotes(priorityNote) {
  const priorityBase = priorityNote ? NOTE_FILE[priorityNote] : null;
  const bases = Object.values(NOTE_FILE);
  const ordered = priorityBase
    ? [priorityBase, ...bases.filter((b) => b !== priorityBase)]
    : bases;

  ordered.forEach((base) => {
    loadAndDecode(base).catch(() => { });       // Pancham
    loadAndDecode("m" + base).catch(() => { }); // Madhyam
  });
}

function droneFileFor(note) {
  return (shruthiToggle.checked ? "m" : "") + NOTE_FILE[note];
}

async function startTanpura(note) {
  const ctx = getAudioContext();
  if (ctx.state === "suspended") await ctx.resume();

  const filename = droneFileFor(note);
  const requestId = ++droneRequestId;

  const buffer = await loadAndDecode(filename);
  if (requestId !== droneRequestId) return; // something newer took over while loading
  audioBuffer = buffer;
  playBuffer(buffer);
  currentDroneFile = filename;
  isPlaying = true;
  refreshSwaraHighlight();
}

function stopTanpura() {
  droneRequestId++;
  if (sourceNode) {
    try { sourceNode.stop(0); } catch (e) { }
    sourceNode = null;
    sourceGain = null;
  }
  audioBuffer = null;
  currentDroneFile = null;
  isPlaying = false;
  practiceStartedDrone = false;
  refreshSwaraHighlight();
}

// Change the drone to `note` at audio-clock time `when` (used by Scale Practice).
// If that sample is already sounding, leave it alone so it doesn't restart.
function switchDrone(note, when) {
  const ctx = getAudioContext();
  const filename = droneFileFor(note);
  if (filename === currentDroneFile && sourceNode) return;

  const requestId = ++droneRequestId;
  const go = (buffer, t) => {
    if (requestId !== droneRequestId) return;
    audioBuffer = buffer;
    playBuffer(buffer, t);
    currentDroneFile = filename;
    refreshSwaraHighlight();
  };

  const cached = bufferCache.get(filename);
  if (cached) {
    go(cached, when);
  } else {
    loadAndDecode(filename).then((b) => go(b, 0)).catch(console.error);
  }
}

// ===== Volume slider =====
const volSlider = document.getElementById("volSlider");
const volValue = document.getElementById("volValue");

volSlider.addEventListener("input", () => {
  volValue.textContent = volSlider.value + "%";
  volSlider.style.setProperty("--fill", volSlider.value + "%");
  if (gainNode) {
    gainNode.gain.setTargetAtTime(volSlider.value / 100, audioCtx.currentTime, 0.05);
  }
});

// ===== Pitch grid =====
const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const grid = document.getElementById("pitchGrid");
const selectedPitch = document.getElementById("selectedPitch");
let selectedNote = "C";

// Single place that changes the pitch (Sa). Both the main pitch grid and the
// scale picker in the Sargam Practice panel call this, so they never disagree.
async function selectPitch(note) {
  document.querySelectorAll(".pitch-btn").forEach(b => {
    const on = b.dataset.note === note;
    b.classList.toggle("selected", on);
    b.setAttribute("aria-pressed", String(on));
  });
  selectedNote = note;
  selectedPitch.textContent = note;
  renderScale();

  if (isPlaying) {
    transportBtn.textContent = "… Loading";
    transportBtn.disabled = true;
    try {
      await startTanpura(droneNote());
      transportBtn.textContent = "■ Stop";
    } catch (err) {
      console.error(err);
      stopTanpura();
      transportBtn.textContent = "▶ Start";
      transportBtn.classList.remove("playing");
      transportBtn.setAttribute("aria-pressed", "false");
      alert(`Could not load audio for ${note}. Make sure audio/${NOTE_FILE[note]}.wav exists.`);
    } finally {
      transportBtn.disabled = false;
    }
  }
}

// Fill a grid with the 12 pitch buttons.
function buildPitchButtons(container) {
  NOTES.forEach(note => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pitch-btn" + (note === selectedNote ? " selected" : "");
    btn.dataset.note = note;
    btn.textContent = note;
    btn.setAttribute("aria-pressed", String(note === selectedNote));
    btn.addEventListener("click", () => selectPitch(note));
    container.appendChild(btn);
  });
}

buildPitchButtons(grid);

// ===== Play / Stop button =====
const transportBtn = document.getElementById("transportBtn");

transportBtn.addEventListener("click", async () => {
  if (isPlaying) {
    stopTanpura();
    transportBtn.textContent = "▶ Start";
    transportBtn.classList.remove("playing");
    transportBtn.setAttribute("aria-pressed", "false");
  } else {
    transportBtn.textContent = "… Loading";
    transportBtn.disabled = true;
    try {
      await startTanpura(droneNote());
      transportBtn.textContent = "■ Stop";
      transportBtn.classList.add("playing");
      transportBtn.setAttribute("aria-pressed", "true");
    } catch (err) {
      console.error(err);
      transportBtn.textContent = "▶ Start";
      alert(`Could not load audio/${NOTE_FILE[selectedNote]}.wav — make sure the file exists.`);
    } finally {
      transportBtn.disabled = false;
    }
  }
});

// ===== Theme switcher (Light / System / Dark) =====
(function () {
  const THEME_KEY = "theme";
  const root = document.documentElement;
  const lightBtn = document.getElementById("themeLightBtn");
  const systemBtn = document.getElementById("themeSystemBtn");
  const darkBtn = document.getElementById("themeDarkBtn");
  const btns = { light: lightBtn, system: systemBtn, dark: darkBtn };
  const mql = window.matchMedia("(prefers-color-scheme: light)");

  function getSavedChoice() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch (e) { }
    return "system"; // default
  }

  function applyChoice(choice) {
    if (choice === "system") {
      root.removeAttribute("data-theme");
      try { localStorage.removeItem(THEME_KEY); } catch (e) { }
    } else {
      root.setAttribute("data-theme", choice);
      try { localStorage.setItem(THEME_KEY, choice); } catch (e) { }
    }

    Object.entries(btns).forEach(([key, btn]) => {
      const isActive = key === choice;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });
  }

  lightBtn.addEventListener("click", () => applyChoice("light"));
  systemBtn.addEventListener("click", () => applyChoice("system"));
  darkBtn.addEventListener("click", () => applyChoice("dark"));

  // Keep the UI in sync if the OS theme changes while in "system" mode.
  mql.addEventListener("change", () => {
    if (getSavedChoice() === "system") applyChoice("system");
  });

  applyChoice(getSavedChoice());
})();

// ===== Keyboard shortcut: Spacebar toggles tanpura start/stop =====
document.addEventListener("keydown", (e) => {
  if (e.code !== "Space" && e.key !== " ") return;

  // Don't hijack space if it's already meant for a focused control
  // (buttons, sliders, checkboxes all use space natively).
  const tag = document.activeElement?.tagName;
  const isFocusableControl =
    tag === "BUTTON" ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    document.activeElement?.isContentEditable;

  if (isFocusableControl) return;

  e.preventDefault();
  if (!transportBtn.disabled) {
    transportBtn.click();
  }
});

// ===== Keyboard shortcut: "M" toggles metronome start/stop =====
document.addEventListener("keydown", (e) => {
  if (e.key !== "m" && e.key !== "M") return;

  const tag = document.activeElement?.tagName;
  const isFocusableControl =
    tag === "BUTTON" ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    document.activeElement?.isContentEditable;

  if (isFocusableControl) return;

  e.preventDefault();
  if (!metroBtn.disabled) {
    metroBtn.click();
  }
});

// ===== Background preload =====
// Fetching + decodeAudioData do NOT require a user gesture — only actually
// starting sound output does. So we kick off preloading immediately when the
// page loads, well before the user ever touches Start. By the time they
// click, the buffer for the selected note (and usually all of them) is
// already decoded and sitting in memory, so playback starts with ~0 delay.
getAudioContext();          // safe to create early; starts "suspended", that's fine
preloadAllNotes("C");       // starts fetch+decode for all 24 files, "C" first

// ===== Metronome =====
// Uses the standard Web Audio "lookahead scheduler" pattern: a JS timer
// wakes up frequently just to check the clock, but the actual click sounds
// are scheduled against audioCtx.currentTime, which is sample-accurate and
// immune to JS/UI thread jitter. This is what keeps tempo rock-solid even
// if the tab is busy re-rendering something else.
const bpmSlider = document.getElementById("bpmSlider");
const bpmMainWrap = document.getElementById("bpmMainWrap");
const bpmMainEl = document.getElementById("bpmMain");
const bpmGhostUpEl = document.getElementById("bpmGhostUp");
const bpmGhostDnEl = document.getElementById("bpmGhostDown");
const tempoNameEl = document.getElementById("tempoName");
const tapTempoBtn = document.getElementById("tapTempoBtn");
const metroLightsEl = document.getElementById("metroLights");
const metroBtn = document.getElementById("metroBtn");
const metroPlayIcon = document.getElementById("metroPlayIcon");

const beatsValueEl = document.getElementById("beatsValue");
const beatsMinusBtn = document.getElementById("beatsMinusBtn");
const beatsPlusBtn = document.getElementById("beatsPlusBtn");

const bpmMinus1Btn = document.getElementById("bpmMinus1");
const bpmMinus5Btn = document.getElementById("bpmMinus5");
const bpmPlus1Btn = document.getElementById("bpmPlus1");
const bpmPlus5Btn = document.getElementById("bpmPlus5");

const SCHEDULE_AHEAD_TIME = 0.1;  // seconds — how far ahead we schedule audio
const LOOKAHEAD_INTERVAL = 25;   // ms — how often the scheduler wakes up
const BPM_MIN = 40;
const BPM_MAX = 208;
const BEATS_MIN = 1;
const BEATS_MAX = 16;

let bpm = parseInt(bpmSlider.value, 10);
let beatsPerBar = 4;
let accents = [true, false, false, false]; // which beats are checkpoints (louder click, orange light)
let metroIsPlaying = false;
let metroTimerId = null;
let nextNoteTime = 0;
let currentBeat = 0;
let tapTimes = [];

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

// Classic Italian tempo markings, used just for the label next to the slider.
const TEMPO_NAMES = [
  { max: 45, name: "Larghissimo" },
  { max: 60, name: "Largo" },
  { max: 66, name: "Larghetto" },
  { max: 76, name: "Adagio" },
  { max: 108, name: "Andante" },
  { max: 120, name: "Moderato" },
  { max: 156, name: "Allegro" },
  { max: 176, name: "Vivace" },
  { max: 200, name: "Presto" },
  { max: Infinity, name: "Prestissimo" },
];

function tempoNameFor(value) {
  return TEMPO_NAMES.find((t) => value <= t.max).name;
}

function updateBpmDisplay(syncSlider = true) {
  bpmGhostUpEl.textContent = bpm > BPM_MIN ? bpm - 1 : "";
  bpmGhostDnEl.textContent = bpm < BPM_MAX ? bpm + 1 : "";
  tempoNameEl.textContent = tempoNameFor(bpm);
  if (syncSlider) bpmSlider.value = bpm;
  const pct = ((bpm - BPM_MIN) / (BPM_MAX - BPM_MIN)) * 100;
  bpmSlider.style.setProperty("--fill", pct + "%");
}

function setBpm(value) {
  cancelBpmRoll();
  bpm = clamp(value, BPM_MIN, BPM_MAX);
  bpmMainEl.textContent = bpm;
  bpmMainEl.setAttribute("aria-label", `${bpm} beats per minute`);
  updateBpmDisplay();
}

// One continuously moving strip, rather than separate animations per BPM.
// A +5 therefore glides through 85, 86, 87, 88, 89 and 90 without pausing.
let bpmRollEl = null;

function cancelBpmRoll() {
  if (!bpmRollEl) return;
  bpmRollEl.remove();
  bpmRollEl = null;
  bpmMainEl.style.opacity = "1";
}

function setBpmAnimated(value) {
  const target = clamp(value, BPM_MIN, BPM_MAX);
  if (target === bpm) return;

  cancelBpmRoll();
  const start = bpm;
  const direction = target > start ? 1 : -1;
  const steps = Math.abs(target - start);
  const values = Array.from({ length: steps + 1 }, (_, index) => start + (index * direction));
  const roll = document.createElement("span");
  roll.className = "bpm-roll-track";
  roll.innerHTML = values.map((number) => `<span>${number}</span>`).join("");
  bpmMainWrap.appendChild(roll);
  bpmRollEl = roll;

  bpmMainEl.style.opacity = "0";
  bpm = target;
  bpmMainEl.textContent = bpm;
  bpmMainEl.setAttribute("aria-label", `${bpm} beats per minute`);
  updateBpmDisplay();

  const distance = steps * bpmMainWrap.clientHeight;
  const duration = Math.max(220, steps * 95);
  requestAnimationFrame(() => {
    if (bpmRollEl !== roll) return;
    roll.style.transition = `transform ${duration}ms linear`;
    roll.style.transform = `translateY(${-distance}px)`;
  });

  roll.addEventListener("transitionend", () => {
    if (bpmRollEl !== roll) return;
    roll.remove();
    bpmRollEl = null;
    bpmMainEl.style.opacity = "1";
  }, { once: true });

  // Reduced-motion preferences or an interrupted browser animation should
  // never leave the main number hidden.
  setTimeout(() => {
    if (bpmRollEl !== roll) return;
    roll.remove();
    bpmRollEl = null;
    bpmMainEl.style.opacity = "1";
  }, duration + 100);
}

updateBpmDisplay();

bpmSlider.addEventListener("input", () => {
  setBpmAnimated(parseInt(bpmSlider.value, 10));
});

bpmMinus1Btn.addEventListener("click", () => setBpmAnimated(bpm - 1));
bpmPlus1Btn.addEventListener("click", () => setBpmAnimated(bpm + 1));
bpmMinus5Btn.addEventListener("click", () => setBpmAnimated(bpm - 5));
bpmPlus5Btn.addEventListener("click", () => setBpmAnimated(bpm + 5));

// Beats per bar: simple 1-16 stepper.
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

beatsMinusBtn.addEventListener("click", () => setBeatsPerBar(beatsPerBar - 1));
beatsPlusBtn.addEventListener("click", () => setBeatsPerBar(beatsPerBar + 1));

function buildMetroLights() {
  // Keep the person's choices when beats-per-bar changes; new beats start unmarked.
  accents = Array.from({ length: beatsPerBar }, (_, i) => (i < accents.length ? accents[i] : false));

  metroLightsEl.innerHTML = "";
  for (let i = 0; i < beatsPerBar; i++) {
    const light = document.createElement("button");
    light.type = "button";
    light.className = "metro-light" + (accents[i] ? " accent" : "");
    light.dataset.beat = i;
    updateLightLabel(light, i);
    light.addEventListener("click", () => toggleAccent(i));
    metroLightsEl.appendChild(light);
  }
}

function updateLightLabel(light, i) {
  light.setAttribute("aria-pressed", String(accents[i]));
  light.setAttribute("aria-label", `Beat ${i + 1}, checkpoint ${accents[i] ? "on" : "off"}`);
}

// Tap a light to mark / unmark that beat as a checkpoint.
function toggleAccent(i) {
  accents[i] = !accents[i];
  const light = metroLightsEl.children[i];
  light.classList.toggle("accent", accents[i]);
  updateLightLabel(light, i);
}
buildMetroLights();
updateBeatsDisplay();

function flashBeat(beatIndex) {
  const lights = metroLightsEl.querySelectorAll(".metro-light");
  lights.forEach((l) => l.classList.remove("lit"));
  if (lights[beatIndex]) {
    lights[beatIndex].classList.add("lit");
    setTimeout(() => lights[beatIndex].classList.remove("lit"), 100);
  }
}

// Short synthesized click — accented beat is higher pitched/louder.
function scheduleClick(beatIndex, time) {
  const ctx = getAudioContext();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  const isAccent = !!accents[beatIndex];
  osc.frequency.value = isAccent ? 1500 : 1000;

  gain.gain.setValueAtTime(0, time);
  gain.gain.linearRampToValueAtTime(isAccent ? 0.9 : 0.55, time + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.06);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(time);
  osc.stop(time + 0.07);

  // Sync the visual flash to when the click actually sounds, not to "now".
  const delayMs = Math.max(0, (time - ctx.currentTime) * 1000);
  setTimeout(() => flashBeat(beatIndex), delayMs);
}

function metroScheduler() {
  const ctx = getAudioContext();
  while (nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD_TIME) {
    if (currentBeat === 0) onBarStart(nextNoteTime); // Scale Practice: move the drone on the downbeat
    scheduleClick(currentBeat, nextNoteTime);
    nextNoteTime += 60.0 / bpm;
    currentBeat = (currentBeat + 1) % beatsPerBar;
  }
  metroTimerId = setTimeout(metroScheduler, LOOKAHEAD_INTERVAL);
}

async function startMetronome() {
  const ctx = getAudioContext();
  if (ctx.state === "suspended") await ctx.resume();
  currentBeat = 0;
  nextNoteTime = ctx.currentTime + 0.05;
  metroIsPlaying = true;
  if (practiceOn) beginPractice(false);
  metroScheduler();
}

function stopMetronome() {
  clearTimeout(metroTimerId);
  metroTimerId = null;
  metroIsPlaying = false;
  metroLightsEl.querySelectorAll(".metro-light").forEach((l) => l.classList.remove("lit"));
  if (practiceOn) endPractice();
}

// Tap tempo: average the gaps between the last few taps (up to 8),
// discarding stale taps if the user pauses for more than 2 seconds.
tapTempoBtn.addEventListener("click", () => {
  const now = performance.now();
  if (tapTimes.length && now - tapTimes[tapTimes.length - 1] > 2000) {
    tapTimes = [];
  }
  tapTimes.push(now);
  if (tapTimes.length > 8) tapTimes.shift();

  if (tapTimes.length >= 2) {
    const intervals = [];
    for (let i = 1; i < tapTimes.length; i++) {
      intervals.push(tapTimes[i] - tapTimes[i - 1]);
    }
    const avgMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    setBpm(Math.round(60000 / avgMs));
  }
});

const PLAY_ICON = '<path d="M8 5v14l11-7Z" />';
const STOP_ICON = '<rect x="6" y="6" width="12" height="12" rx="1.5" />';

metroBtn.addEventListener("click", async () => {
  if (metroBtn.disabled) return;

  if (metroIsPlaying) {
    stopMetronome();
    metroBtn.classList.remove("playing");
    metroBtn.setAttribute("aria-pressed", "false");
    metroBtn.setAttribute("aria-label", "Start metronome");
    metroPlayIcon.innerHTML = PLAY_ICON;
  } else {
    metroBtn.disabled = true;
    try {
      await startMetronome();
      metroBtn.classList.add("playing");
      metroBtn.setAttribute("aria-pressed", "true");
      metroBtn.setAttribute("aria-label", "Stop metronome");
      metroPlayIcon.innerHTML = STOP_ICON;
    } finally {
      metroBtn.disabled = false;
    }
  }
});


// ===== Scale practice (sargam ladder) =====
// Walks the drone up (and/or down) the major scale of the selected pitch,
// one swara per bar of the metronome.
//   Ascending:  Sa Re Ga Ma Pa Dha Ni            (then back to Sa)
//   Descending: Sa' Ni Dha Pa Ma Ga Re Sa        (higher Sa down to Sa)
//   Up & down:  Sa ... Ni Sa' Ni ... Re          (Sa to higher Sa and back)
// Major scale = W W H W W W H  →  semitone offsets 0 2 4 5 7 9 11 12.
// Each swara's drone is the tanpura sample tuned to that note, so the ear
// hears "Sa", then the whole drone moves to "Re", and so on.
const SWARAS = [
  { name: "Sa", offset: 0 },
  { name: "Re", offset: 2 },
  { name: "Ga", offset: 4 },
  { name: "Ma", offset: 5 },
  { name: "Pa", offset: 7 },
  { name: "Dha", offset: 9 },
  { name: "Ni", offset: 11 },
  { name: "Sa", offset: 12, high: true },
];

// Order of swara indices, repeated forever. Index 7 is the higher Sa.
// Ascending stops at Ni; Descending and Up & Down use the full Sa to higher Sa.
// Up & Down leaves out the repeated end notes so the turnaround never plays
// the same note twice in a row.
const PATTERNS = {
  up: [0, 1, 2, 3, 4, 5, 6],
  down: [7, 6, 5, 4, 3, 2, 1, 0],
  updown: [0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1],
};

const practiceToggle = document.getElementById("practiceToggle");
const swaraGrid = document.getElementById("swaraGrid");
const scaleNameEl = document.getElementById("scaleName");
const patternBtns = document.querySelectorAll(".seg-btn[data-pattern]");

let practiceOn = false;
let practicePattern = "up";
let practiceStep = 0;   // position in the pattern
let currentSwara = 0;   // swara index of the bar being scheduled
let practiceShown = -1; // swara index lit up while practice is running

function swaraNote(i) {
  return NOTES[(NOTES.indexOf(selectedNote) + SWARAS[i].offset) % 12];
}

function practiceRunning() {
  return practiceOn && metroIsPlaying;
}

// Which note should the drone be on right now?
function droneNote() {
  return practiceRunning() ? swaraNote(currentSwara) : selectedNote;
}

function setTransportUI(playing) {
  transportBtn.textContent = playing ? "■ Stop" : "▶ Start";
  transportBtn.classList.toggle("playing", playing);
  transportBtn.setAttribute("aria-pressed", String(playing));
}

// Build the 8 swara buttons for the selected pitch.
function renderScale() {
  scaleNameEl.textContent = selectedNote + " Major";
  swaraGrid.innerHTML = "";
  SWARAS.forEach((swara, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "swara-btn" + (swara.high ? " swara-btn--high" : "");
    btn.dataset.index = i;
    btn.setAttribute("aria-label",
      `${swara.high ? "Higher " : ""}${swara.name}, note ${swaraNote(i)}. Play drone.`);
    btn.innerHTML =
      `<span class="swara-name">${swara.name}</span>` +
      `<span class="swara-note">${swaraNote(i)}</span>`;
    btn.addEventListener("click", () => previewSwara(i));
    swaraGrid.appendChild(btn);
  });
  refreshSwaraHighlight();
}

// Light up the swara that is sounding. While practice runs that follows the
// bars; otherwise it follows whichever drone sample is currently playing.
function refreshSwaraHighlight() {
  let active = -1;
  if (practiceRunning()) {
    active = practiceShown;
  } else if (isPlaying && currentDroneFile) {
    active = SWARAS.findIndex((_, i) => droneFileFor(swaraNote(i)) === currentDroneFile);
  }
  swaraGrid.querySelectorAll(".swara-btn").forEach((btn, i) => {
    const on = i === active;
    btn.classList.toggle("active", on);
    if (on) btn.setAttribute("aria-current", "step");
    else btn.removeAttribute("aria-current");
  });
}

// Tap a swara to hear its drone (ear-check without running the metronome).
async function previewSwara(i) {
  if (practiceRunning()) return; // the metronome is driving the drone
  try {
    await startTanpura(swaraNote(i));
    setTransportUI(true);
    refreshSwaraHighlight();
  } catch (err) {
    console.error(err);
    alert(`Could not load the drone for ${swaraNote(i)}. Make sure the audio file exists.`);
  }
}

// Called by the metronome scheduler on every downbeat, with the exact audio
// time of that beat, so the drone change lands on the click.
function onBarStart(time) {
  if (!practiceOn) return;

  const seq = PATTERNS[practicePattern];
  const idx = seq[practiceStep % seq.length];
  practiceStep++;
  currentSwara = idx;

  if (isPlaying) switchDrone(swaraNote(idx), time);

  const delayMs = Math.max(0, (time - getAudioContext().currentTime) * 1000);
  setTimeout(() => {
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
      startTanpura(selectedNote)
        .then(() => { setTransportUI(true); refreshSwaraHighlight(); })
        .catch(console.error);
    } else {
      // The scheduler starts the drone on the very first downbeat.
      isPlaying = true;
      setTransportUI(true);
    }
  }
}

// Leave practice: go back to plain Sa. If practice is what turned the drone
// on, turn it off again; if the person already had it playing, keep it going.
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

practiceToggle.addEventListener("change", () => {
  practiceOn = practiceToggle.checked;
  if (!metroIsPlaying) return;
  if (practiceOn) beginPractice(true);
  else endPractice();
});

patternBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    practicePattern = btn.dataset.pattern;
    practiceStep = 0; // next bar starts the new pattern from its beginning
    patternBtns.forEach((b) => {
      const on = b === btn;
      b.classList.toggle("selected", on);
      b.setAttribute("aria-pressed", String(on));
    });
  });
});

renderScale();

// ===== Madhyam Shruthi toggle =====
const shruthiToggle = document.getElementById("shruthiToggle");

shruthiToggle.addEventListener("change", async () => {
  if (isPlaying) {
    transportBtn.textContent = "… Loading";
    transportBtn.disabled = true;
    try {
      await startTanpura(droneNote());
      transportBtn.textContent = "■ Stop";
    } catch (err) {
      console.error(err);
      stopTanpura();
      transportBtn.textContent = "▶ Start";
      transportBtn.classList.remove("playing");
      transportBtn.setAttribute("aria-pressed", "false");
    } finally {
      transportBtn.disabled = false;
    }
  }
});