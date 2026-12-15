/* Stegatrix UI: wizard, image/ASCII, home demo, import and export. Pure crypto and stego logic lives in core.js. */
(function () {
"use strict";

/* --- Utilities --- */
const $ = (id) => document.getElementById(id);
const {
  HTML_PAYLOAD_ID, stringToUtf8Bytes, escapeHtml, hasWebCrypto, applyCipher, payloadMode, embedPayloadKeyed, openPayloadKeyed, keyedMaxBytes, pngBytesNeeded, lsbAgreement, saltRunAgreement, buildAsciiBlock, extractAsciiBlock, embedPayloadInImageData, extractPayloadFromImageData, buildHtmlArtifact, decodeHtmlPayloadText, encodeZeroWidth, decodeZeroWidth
} = StegatrixCore;

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function debounce(fn, ms) {
  let t;
  return function (...args) { clearTimeout(t); t = setTimeout(() => fn.apply(this, args), ms); };
}

const motion = () => matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

async function copyText(text, btn) {
  if (!text) { toast("Nothing to copy yet.", "error", btn); return; }
  try { await navigator.clipboard.writeText(text); } // clipboard is undefined outside secure contexts
  catch (e) { toast("Copy failed.", "error", btn); return; }
  const label = btn.dataset.label ||= btn.textContent; // a second click would otherwise read "Copied!"
  btn.textContent = "Copied!";
  setTimeout(() => (btn.textContent = label), 1200);
}

// Disables the button and shows `label` on it until `work` settles. Errors become a toast and inline text.
async function withBusy(btn, label, work) {
  const text = btn.textContent;
  const focused = document.activeElement === btn;
  btn.disabled = true;
  btn.textContent = label;
  await new Promise((r) => setTimeout(r, 50)); // lets the label paint before heavy synchronous work blocks the page
  try { await work(); }
  catch (e) { toast(e.message || "Something went wrong.", "error", btn); }
  finally {
    btn.textContent = text; btn.disabled = false;
    // Disabling a focused button drops focus to <body>; give it back unless the user moved on.
    if (focused && [btn, document.body, null].includes(document.activeElement)) btn.focus();
  }
}

function wireDropzone(zone, input, onFile) {
  const take = (f) => { clearError(zone); onFile(f); };
  zone.addEventListener("click", () => input.click());
  zone.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
  input.addEventListener("change", () => { if (input.files[0]) take(input.files[0]); input.value = ""; });
  ["dragover", "dragenter"].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove("drag"); }));
  zone.addEventListener("drop", (e) => { const f = e.dataTransfer.files[0]; if (f) take(f); });
}

function syncPanelOpts(selector, attr, activeMode, exact) {
  document.querySelectorAll(selector).forEach((el) => {
    const val = el.getAttribute(attr) || "";
    const show = exact ? val === activeMode : val.split(" ").includes(activeMode);
    el.hidden = !show;
  });
}

/* --- State --- */
const state = {
  imageEl: null,
  coverFile: null, // source File of the loaded image; null for the demo image
  cornerAgreement: 0, // saltRunAgreement of the loaded image
  coverAgreement: 0, // lsbAgreement of the loaded image; near 1 means too smooth to hide in unnoticed
  asciiText: "",
  asciiRows: null,
  encryptedPayload: "",
  extractedPayload: "",
  keyedPng: null, // imported PNG with no visible marker; only a password can open it
  stegoReady: false,
  settings: {
    asciiWidth: 120,
    brightness: 0,
    contrast: 0,
    invert: false,
    charset: "dense",
    customCharset: "@#=-. ",
    fontSize: 7,
    lineHeight: 1.0,
    theme: "mono",
    cipherMode: "aes",
    stegoMode: "png"
  }
};

let rev = 0; // bumped whenever inputs or carriers change, so slow work can tell its result is stale

function dropStego() {
  rev++;
  state.stegoReady = false;
  $("stegoOut").textContent = "";
  setViewer("stego", null);
  refreshWizard();
}

function dropPayload() {
  state.encryptedPayload = "";
  $("payloadOut").textContent = "";
  updatePayloadMeta();
  updateCapacity();
  dropStego();
}

// The cover image stays loaded; everything secret goes.
function resetSession() {
  ["secret", "caesarShift", "vigenereKey", "xorKey", "aesPassword", "importText", "decCaesar", "decKey", "decPassword"]
    .forEach((id) => { $(id).value = $(id).defaultValue; });
  document.querySelectorAll(".pw-toggle").forEach((btn) => { $(btn.dataset.target).type = "password"; btn.setAttribute("aria-pressed", "false"); });
  dropPayload();
  setCarrier("", null, "");
  clearErrors(document);
}

/* --- Wizard (Create / Recover stepped flow) --- */
const PATHS = {
  create: [
    { id: "image", label: "Image" },
    { id: "cipher", label: "Encrypt" },
    { id: "stego", label: "Hide" }
  ],
  recover: [
    { id: "import", label: "Import" },
    { id: "recover", label: "Recover" }
  ]
};
const UNLOCK = {
  image: () => !!state.imageEl && !!state.asciiText,
  cipher: () => !!state.encryptedPayload,
  import: () => !!state.extractedPayload || !!state.keyedPng
};
const LOCKED_WHY = { image: "Pick an image first.", cipher: "Encrypt a message first.", import: "Load a file or paste text first." };
const wizard = { path: null, screen: "home" };

function pathSteps() {
  return wizard.path ? PATHS[wizard.path] : [];
}
function stepIndex(id) {
  return pathSteps().findIndex((s) => s.id === id);
}
function canUnlock(id) {
  return UNLOCK[id] ? UNLOCK[id]() : true;
}
function markStegoReady() {
  state.stegoReady = true;
  refreshWizard();
}

function goTo(screenId) {
  wizard.screen = screenId;
  if (screenId === "home") wizard.path = null;
  document.querySelectorAll(".screen").forEach((el) => { el.hidden = el.dataset.screen !== screenId; });
  refreshWizard();
  document.querySelector(`[data-screen="${screenId}"] h1`).focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: motion() });
}

function refreshWizard() {
  const steps = pathSteps();
  const idx = stepIndex(wizard.screen);
  const bar = $("workflow");
  const nav = $("flowNav");
  const btnNext = $("btnNext");
  const btnBack = $("btnBack");
  const btnRestart = $("btnRestart");
  const onHome = wizard.screen === "home";

  bar.innerHTML = "";
  bar.hidden = nav.hidden = onHome || !steps.length;
  if (bar.hidden) return;

  steps.forEach((s, i) => {
    const btn = document.createElement("button");
    const done = i < idx;
    btn.type = "button";
    btn.className = "step" + (i === idx ? " active" : done ? " done" : "");
    if (i === idx) btn.setAttribute("aria-current", "step");
    if (done) btn.setAttribute("aria-label", `${s.label} (done)`);
    btn.innerHTML = `<b aria-hidden="true">${done ? "\u2713" : i + 1}</b> ${s.label}`;
    btn.disabled = i > idx;
    if (i < idx) btn.addEventListener("click", () => goTo(s.id));
    bar.appendChild(btn);
  });

  const isLast = idx === steps.length - 1;
  btnRestart.hidden = !isLast;
  btnNext.hidden = isLast;
  btnBack.hidden = false;

  const unlocked = isLast || canUnlock(wizard.screen);
  btnNext.disabled = !unlocked;
  $("nextWhy").hidden = unlocked;
  $("nextWhy").textContent = unlocked ? "" : LOCKED_WHY[wizard.screen];

  const showFinish = wizard.screen === "stego" && state.stegoReady;
  $("finishStrip").hidden = !showFinish;
  if (showFinish) {
    const mode = state.settings.stegoMode;
    $("finishHint").textContent = mode === "png" || mode === "html"
      ? "File downloaded. To check it, choose Recover it now and open that file in the next step."
      : "Copy or save the text above. Recover it now loads this text into Recover.";
  }
}

function startPath(path) {
  resetSession();
  wizard.path = path;
  goTo(PATHS[path][0].id);
}

function goHome() {
  resetSession();
  goTo("home");
}

function bindWizard() {
  document.querySelectorAll("[data-path]").forEach((btn) => {
    btn.addEventListener("click", () => startPath(btn.getAttribute("data-path")));
  });
  $("btnBack").addEventListener("click", () => {
    if (wizard.screen === "home") return;
    const idx = stepIndex(wizard.screen);
    if (idx <= 0) goHome();
    else goTo(pathSteps()[idx - 1].id);
  });
  $("btnNext").addEventListener("click", () => {
    const idx = stepIndex(wizard.screen);
    const steps = pathSteps();
    if (idx < 0 || idx >= steps.length - 1) return;
    goTo(steps[idx + 1].id);
  });
  $("btnRestart").addEventListener("click", goHome);
  // A text carrier would be wiped by the reset, so carry it over; a downloaded file has to be opened there.
  $("gotoDecode").addEventListener("click", () => {
    const text = /^(ascii|zw)$/.test(state.settings.stegoMode) ? $("stegoOut").textContent : "";
    startPath("recover");
    const payload = text && extractFromText(text);
    if (payload) { $("importText").value = text; showExtracted(payload, "Your text is loaded. Continue to recover it."); }
  });
  $("homeTitle").addEventListener("click", goHome);
}

const CHARSETS = {
  dense: "@%#*+=-:. ",
  blocks: "\u2588\u2593\u2592\u2591 ",
  binary: "01",
  cyber: "@#&$%*+=-:. ",
  minimal: "# ."
};

/* --- Toast --- */
// Errors go to an assertive region and, given the control that failed, also stay as text beside it.
function toast(msg, type, control) {
  const el = document.createElement("div");
  el.className = "toast" + (type ? " " + type : "");
  el.textContent = msg;
  $("toastAlert").replaceChildren(); // one toast at a time, so they never pile up over the buttons
  $("toastLog").replaceChildren();
  $(type === "error" ? "toastAlert" : "toastLog").appendChild(el);
  if (type === "error" && control) showError(control, msg);
  setTimeout(() => {
    el.style.transition = "opacity .3s";
    el.style.opacity = "0";
    setTimeout(() => el.remove(), 300);
  }, type === "error" ? 5200 : 3200);
}

// The text stays until the user retries the control (clearError) or edits anything on its screen (clearErrors).
function showError(control, msg) {
  const id = control.id + "Err";
  let el = $(id);
  if (!el) {
    el = document.createElement("p");
    el.id = id;
    el.className = "field-error";
    (control.closest(".btns, .output-head") || control).after(el);
  }
  el.textContent = msg;
  control.setAttribute("aria-describedby", id);
}
function clearError(control) {
  const el = $(control.id + "Err");
  if (el) { el.remove(); control.removeAttribute("aria-describedby"); }
}
function clearErrors(scope) {
  scope.querySelectorAll(".field-error").forEach((el) => clearError($(el.id.slice(0, -3))));
}

/* --- Image + ASCII --- */
const work = document.createElement("canvas"); // offscreen sampling canvas
const wctx = work.getContext("2d", { willReadFrequently: true });

function activeCharset() {
  const s = state.settings;
  if (s.charset === "custom") return s.customCharset && s.customCharset.length ? s.customCharset : "@#=-. ";
  return CHARSETS[s.charset] || CHARSETS.dense;
}

function visColor(r, g, b) {
  const lift = (v) => Math.round(70 + v * (185 / 255));
  return [lift(r), lift(g), lift(b)];
}

// 40 MP is about 160 MB of RGBA once read back from a canvas; bigger images can crash the tab.
const MAX_PIXELS = 40e6;
function tooBig(img, zone) {
  if (img.naturalWidth * img.naturalHeight <= MAX_PIXELS) return false;
  toast(`That image is ${img.naturalWidth}×${img.naturalHeight}. Use one under 40 megapixels.`, "error", zone);
  return true;
}

// Native-size crop, flattened onto white: canvas stores premultiplied alpha, which would erase bits in transparent pixels.
function flattenCrop(img, x, y, w, h) {
  const cvs = document.createElement("canvas");
  cvs.width = w; cvs.height = h;
  const c = cvs.getContext("2d");
  c.fillStyle = "#fff";
  c.fillRect(0, 0, w, h);
  c.drawImage(img, -x, -y, img.naturalWidth, img.naturalHeight);
  return cvs;
}

// Crops, not a scaled copy: scaling would blur away the low bits being measured.
function measureCover(img) {
  const W = img.naturalWidth, H = img.naturalHeight;
  const w = Math.min(512, W), h = Math.min(512, H);
  const rows = Math.min(43, H); // the salt fills the first 43 pixels, which is 43 rows at worst
  const read = (x, y, cw, ch) => flattenCrop(img, x, y, cw, ch).getContext("2d").getImageData(0, 0, cw, ch);
  try {
    state.coverAgreement = lsbAgreement(read((W - w) >> 1, (H - h) >> 1, w, h));
    state.cornerAgreement = saltRunAgreement(read(0, 0, W, rows));
  } catch (e) { state.coverAgreement = state.cornerAgreement = 0; }
}

// The whole image at native size, flattened; callers drop it as soon as they are done.
function readPixels(img) {
  return flattenCrop(img, 0, 0, img.naturalWidth, img.naturalHeight).getContext("2d").getImageData(0, 0, img.naturalWidth, img.naturalHeight);
}

function showImagePreview(img, msg, file) {
  if (tooBig(img, $("dropzone"))) return;
  state.imageEl = img;
  state.coverFile = file;
  measureCover(img);
  try { setViewer("own", renderViews(readPixels(img), [], ["image", "lsb"], 0), OWN_VIEWS); }
  catch (e) { setViewer("own", null); }
  renderAscii();
  updateCapacity();
  dropStego();
  toast(msg, "success");
}

function loadImageFile(file) {
  if (!file || !file.type || !file.type.startsWith("image/")) {
    toast("Unsupported file type. Please choose an image.", "error", $("dropzone"));
    return;
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url); // a loaded image keeps its pixels
    showImagePreview(img, "Image loaded.", file);
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast("Could not load that image.", "error", $("dropzone")); };
  img.src = url;
}

// Smooth value noise in [0, 1), seeded so the demo picture is the same on every visit.
function valueNoise(seed) {
  const grid = new Float32Array(65536);
  for (let i = 0; i < grid.length; i++) {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    grid[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const at = (x, y) => grid[((y & 255) << 8) | (x & 255)];
  const ease = (t) => t * t * (3 - 2 * t);
  const layer = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), u = ease(x - xi), v = ease(y - yi);
    return (at(xi, yi) * (1 - u) + at(xi + 1, yi) * u) * (1 - v) + (at(xi, yi + 1) * (1 - u) + at(xi + 1, yi + 1) * u) * v;
  };
  return (x, y) => {
    let sum = 0, total = 0;
    for (let i = 0, f = 1, amp = 1; i < 5; i++, f *= 2, amp /= 2) { sum += amp * layer(x * f + i * 17.3, y * f); total += amp; }
    return sum / total;
  };
}

// The built-in demo picture: hills after sunset, drawn rather than shipped as a file.
function drawDemoCanvas() {
  const w = 480, h = 360;
  const cvs = document.createElement("canvas");
  cvs.width = w; cvs.height = h;
  const c = cvs.getContext("2d", { willReadFrequently: true });
  const px = c.createImageData(w, h);
  const noise = valueNoise(17);
  const sky = [[26, 20, 58], [74, 40, 104], [176, 74, 128], [236, 150, 112]];
  const hills = [ // far to near
    { base: 0.62, height: 0.12, width: 142, rgb: [112, 58, 112], haze: 26 },
    { base: 0.72, height: 0.13, width: 105, rgb: [66, 38, 84], haze: 26 },
    { base: 0.86, height: 0.10, width: 75, rgb: [28, 20, 44], haze: 0 }
  ];
  for (let x = 0; x < w; x++) {
    const tops = hills.map((l, k) => h * (l.base - l.height * (noise(x / l.width + k * 37, k * 8.1) - 0.5) * 2));
    for (let y = 0; y < h; y++) {
      let k = 2;
      while (k >= 0 && y < tops[k]) k--; // nearest hill covering this pixel, or -1 for sky
      let rgb;
      if (k < 0) {
        const cloud = noise(x / 120, y / 24 + 60) - 0.5;
        const t = Math.max(0, Math.min(2.999, (y / h / 0.62 + cloud * 0.35) * 3)), band = Math.floor(t);
        rgb = sky[band].map((v, i) => v + (sky[band + 1][i] - v) * (t - band) + cloud * 26);
      } else {
        const add = (noise(x / (k === 2 ? 3 : 10) + k * 30, y / 10 + 20) - 0.5) * 30 + hills[k].haze * Math.min(1, (y - tops[k]) / 80);
        rgb = hills[k].rgb.map((v) => v + add);
      }
      // Film grain: real photos carry sensor noise, which is why their LSB plane looks like static.
      // Clamping clear of 0 and 255 leaves every value room to move by 1 either way.
      const i = (y * w + x) * 4;
      for (let n = 0; n < 3; n++) px.data[i + n] = Math.max(6, Math.min(249, Math.round(rgb[n] + (Math.random() + Math.random() - 1) * 8)));
      px.data[i + 3] = 255;
    }
  }
  c.putImageData(px, 0, 0);
  return cvs;
}

function generateDemoImage() {
  const cvs = drawDemoCanvas();
  const img = new Image();
  img.onload = () => showImagePreview(img, "Demo image loaded.", null);
  img.src = cvs.toDataURL("image/png");
}

// Contrast factor per standard formula; c in [-100,100]
function contrastFactor(c) { return (259 * (c + 255)) / (255 * (259 - c)); }

// Core conversion: draw resized image, sample pixels, map brightness -> chars.
function buildAscii() {
  const s = state.settings;
  const img = state.imageEl;
  if (!img) return null;

  const w = Math.max(1, Math.min(240, s.asciiWidth | 0));
  // Character cells are taller than wide -> compress height ~0.45
  let h = Math.floor((img.height / img.width) * w * 0.45);
  h = Math.max(1, Math.min(400, h)); // guard against runaway sizes

  work.width = w;
  work.height = h;
  wctx.clearRect(0, 0, w, h);
  wctx.drawImage(img, 0, 0, w, h);

  let data;
  try {
    data = wctx.getImageData(0, 0, w, h).data;
  } catch (e) {
    toast("Cannot read pixels (browser security). Try a different image.", "error", $("dropzone"));
    return null;
  }

  const chars = Array.from(activeCharset()); // by code point, so emoji stay whole
  const nChars = chars.length;
  const cf = contrastFactor(s.contrast);
  const bright = s.brightness;

  const lines = [];
  const colorLines = s.theme === "color" ? [] : null;

  for (let y = 0; y < h; y++) {
    let line = "";
    let colorLine = colorLines ? [] : null;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let r = data[i], g = data[i + 1], b = data[i + 2];
      // luminance
      let lum = 0.299 * r + 0.587 * g + 0.114 * b;
      // brightness + contrast
      lum = cf * (lum - 128) + 128 + bright;
      if (lum < 0) lum = 0; else if (lum > 255) lum = 255;
      if (s.invert) lum = 255 - lum;
      // map brightness -> char index (dark char = index 0)
      let idx = Math.round((lum / 255) * (nChars - 1));
      if (idx < 0) idx = 0; else if (idx >= nChars) idx = nChars - 1;
      line += chars[idx];
      if (colorLine) colorLine.push([r, g, b]);
    }
    lines.push(line);
    if (colorLines) colorLines.push(colorLine);
  }
  return { lines, colorLines, width: w, height: h };
}

// Render ASCII into the <pre>, honoring theme / color mode
function renderAscii() {
  const out = $("asciiOut");
  const empty = $("asciiEmpty");
  if (!state.imageEl) { empty.hidden = false; out.textContent = ""; return; }

  const built = buildAscii();
  if (!built) return;
  empty.hidden = true;
  ["copyAscii", "downloadAscii", "exportAsciiPng"].forEach((id) => { $(id).disabled = false; });

  state.asciiText = built.lines.join("\n");
  state.asciiRows = built;

  const s = state.settings;
  out.className = "ascii" + (s.theme === "amber" ? " theme-amber" : s.theme === "green" ? " theme-green" : "");
  out.style.fontSize = s.fontSize + "px";
  out.style.lineHeight = s.lineHeight;

  const useColor = s.theme === "color";

  if (useColor && built.colorLines) {
    // Build one HTML string (assigned once) with a span per char run.
    let html = "";
    for (let y = 0; y < built.lines.length; y++) {
      const line = Array.from(built.lines[y]);
      const colors = built.colorLines[y];
      for (let x = 0; x < line.length; x++) {
        const c = visColor(colors[x][0], colors[x][1], colors[x][2]);
        html += `<span style="color:rgb(${c[0]},${c[1]},${c[2]})">${escapeHtml(line[x])}</span>`;
      }
      html += "\n";
    }
    out.innerHTML = html;
    out.style.textShadow = "none";
  } else if (s.theme === "split") {
    // magenta/cyan split glow by column position
    let html = "";
    for (let y = 0; y < built.lines.length; y++) {
      const line = Array.from(built.lines[y]);
      for (let x = 0; x < line.length; x++) {
        const color = x < line.length / 2 ? "var(--data)" : "var(--accent)";
        html += `<span style="color:${color};text-shadow:0 0 6px ${color}">${escapeHtml(line[x])}</span>`;
      }
      html += "\n";
    }
    out.innerHTML = html;
  } else {
    out.textContent = state.asciiText; // fast path: single assignment
    out.style.textShadow = "0 0 6px currentColor";
  }
  dropStego(); // the ASCII and HTML carriers contain this art
}

const renderAsciiDebounced = debounce(renderAscii, 120);

// Export ASCII <pre> as a PNG raster
function exportAsciiPng() {
  const s = state.settings;
  const built = state.asciiRows;
  const fs = Math.max(6, s.fontSize + 3); // a touch larger for crisp raster
  const cw = fs * 0.6;
  const ch = fs * s.lineHeight * 1.15;
  const cols = built.width;
  const rows = built.lines.length;
  const cvs = document.createElement("canvas");
  cvs.width = Math.ceil(cols * cw) + 20;
  cvs.height = Math.ceil(rows * ch) + 20;
  const c = cvs.getContext("2d");
  c.fillStyle = cssVar("--bg");
  c.fillRect(0, 0, cvs.width, cvs.height);
  c.font = `${fs}px ${getComputedStyle(document.body).fontFamily}`;
  c.textBaseline = "top";
  const useColor = s.theme === "color";
  const monoColor = cssVar(s.theme === "amber" ? "--warn" : s.theme === "green" ? "--ok" : "--accent");
  for (let y = 0; y < rows; y++) {
    const line = built.lines[y];
    if (useColor && built.colorLines) {
      const chars = Array.from(line);
      for (let x = 0; x < chars.length; x++) {
        const col = visColor(built.colorLines[y][x][0], built.colorLines[y][x][1], built.colorLines[y][x][2]);
        c.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`;
        c.fillText(chars[x], 10 + x * cw, 10 + y * ch);
      }
    } else {
      c.fillStyle = monoColor;
      c.fillText(line, 10, 10 + y * ch);
    }
  }
  canvasToPng(cvs).then((blob) => downloadBlob(blob, `stegatrix-ascii-${timestamp()}.png`)).catch((e) => toast(e.message, "error", $("exportAsciiPng")));
}

/* --- Home demo: hide a real message in the demo image, then show where it went --- */
const DEMO_PASSWORD = "neon-lantern-42";
const DEMO_MESSAGE = "You found it. This sentence was encrypted with AES-256-GCM and scattered across the picture's lowest bits, in an order only the password reproduces.";
const demo = { stego: null, frame: null, changedPixels: [], changedValues: 0, view: "image" };

const DEMO_CAPTIONS = {
  image: () => "The picture as anyone sees it. The message is already inside.",
  lsb: () => "Only the lowest bit of every color value. It looks like static, as it does in any real photo, so there's nothing to spot.",
  changes: () => `<b>${demo.changedValues.toLocaleString()}</b> of ${(demo.stego.data.length / 4 * 3).toLocaleString()} color values changed, each by ±1. ${SALT_NOTE} Without the password or the original image, there's no telling which ones.`
};
const SALT_NOTE = "The labelled run at the top left is the random salt, stored in order; the rest follow a password-keyed order.";

/* --- Viewer: the demo, the image picked in step 1 and the PNG made in step 3 --- */
const lsb3 = (d, i) => (d[i] & 1) | (d[i + 1] & 1) << 1 | (d[i + 2] & 1) << 2;

// Low bits of every pixel, 1 byte each: a quarter of the RGBA copy a before/after diff would otherwise need.
function lsbSnapshot(px) {
  const d = px.data, out = new Uint8Array(d.length / 4);
  for (let p = 0; p < out.length; p++) out[p] = lsb3(d, p * 4);
  return out;
}
function lsbChanges(before, px) {
  const d = px.data, changed = [];
  let values = 0;
  for (let p = 0; p < before.length; p++) {
    const x = before[p] ^ lsb3(d, p * 4);
    if (x) { changed.push(p); values += (x & 1) + (x >> 1 & 1) + (x >> 2); }
  }
  return { changed, values };
}

// Draws one view of `px` (any size) onto `cvs`, sampling whole pixels (nearest-neighbour, never blended), so the
// LSB plane shows real low bits. `changed` holds pixel indices into `px`; `saltK` > 0 labels the salt run and is the
// canvas px per CSS px the label is sized for.
function renderView(cvs, px, changed, view, saltK) {
  const { width: W, height: H, data: src } = px;
  const cw = cvs.width, ch = cvs.height;
  const c = cvs.getContext("2d");
  const frame = c.createImageData(cw, ch), dst = frame.data;
  for (let y = 0, o = 0; y < ch; y++) {
    const row = Math.floor((y + 0.5) * H / ch) * W;
    for (let x = 0; x < cw; x++, o += 4) {
      const i = (row + Math.floor((x + 0.5) * W / cw)) * 4;
      const lum = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
      for (let k = 0; k < 3; k++) dst[o + k] = view === "lsb" ? (src[i + k] & 1) * 255 : view === "changes" ? lum * 0.25 : src[i + k];
      dst[o + 3] = 255;
    }
  }
  c.putImageData(frame, 0, 0);
  if (view !== "changes") return;
  // Bright dots on a grey field: the contrast reads without relying on hue.
  const sx = cw / W, sy = ch / H, mx = Math.max(3, 3 * sx), my = Math.max(3, 3 * sy);
  c.fillStyle = cssVar("--data");
  for (const p of changed) c.fillRect(((p % W) + 0.5) * sx - mx / 2, (((p / W) | 0) + 0.5) * sy - my / 2, mx, my);
  if (!saltK) return;
  // The salt sits in the first 43 pixels, in order; label it so it reads as part of the format, not a glitch.
  const k = saltK;
  c.font = `600 ${Math.round(14 * k)}px ui-monospace, Menlo, Consolas, monospace`;
  const label = "salt, stored in order";
  c.globalAlpha = 0.85;
  c.fillStyle = cssVar("--bg");
  c.fillRect(10, 16, c.measureText(label).width + 12 * k, 24 * k);
  c.globalAlpha = 1;
  c.fillStyle = cssVar("--text");
  c.fillText(label, 10 + 6 * k, 16 + 17 * k);
}

// Renders each view once, at most 960×720, while the full-size pixels exist, so the caller can drop them right after.
function renderViews(px, changed, views, saltK) {
  const k = Math.min(1, 960 / px.width, 720 / px.height);
  const frames = { native: k === 1 };
  for (const v of views) {
    const cvs = document.createElement("canvas");
    cvs.width = Math.max(1, Math.round(px.width * k));
    cvs.height = Math.max(1, Math.round(px.height * k));
    renderView(cvs, px, changed, v, saltK);
    frames[v] = cvs;
  }
  return frames;
}

const SAMPLING = (frames) => frames.native ? " Shown at native size."
  : " Shrunk to fit by picking whole pixels, never blending them, so each dot is a real low bit.";
const OWN_VIEWS = {
  image: { label: "Your image", caption: () => "Your image as anyone sees it." },
  lsb: {
    label: "Lowest bit of every color value in your image",
    caption: (f) => "Only the lowest bit of every color value. A photo looks like static here. Flat patches or bands mean smooth areas, where hidden bits would stand out." + SAMPLING(f)
  }
};
const STEGO_VIEWS = {
  image: { label: "The PNG you downloaded", caption: () => "The PNG you just downloaded. It looks like your image." },
  lsb: { label: "Lowest bit of every color value in the downloaded PNG", caption: (f) => "Only the lowest bit of every color value, now carrying your message." + SAMPLING(f) },
  changes: {
    label: "The downloaded PNG in grey with its changed pixels marked",
    caption: (f) => `<b>${f.values.toLocaleString()}</b> of ${f.total.toLocaleString()} color values changed, each by ±1. `
      + (f.keyed ? SALT_NOTE : "They run in order from the top left, starting with a public marker that anyone can find.") + SAMPLING(f)
  }
};

const viewers = {}; // name -> { frames, views }; ownCanvas, ownCaption and the ownView radios belong to "own"
function setViewer(name, frames, views) {
  viewers[name] = frames && { frames, views };
  $(name + "Viewer").hidden = !frames;
  if (!frames) return;
  document.querySelector(`input[name=${name}View][value=image]`).checked = true;
  drawViewer(name);
}
function drawViewer(name) {
  const v = viewers[name];
  if (!v) return;
  const view = document.querySelector(`input[name=${name}View]:checked`).value;
  const f = v.frames[view], cvs = $(name + "Canvas");
  cvs.width = f.width; cvs.height = f.height;
  cvs.getContext("2d").drawImage(f, 0, 0);
  cvs.setAttribute("aria-label", v.views[view].label);
  $(name + "Caption").innerHTML = v.views[view].caption(v.frames);
}

let demoWipe = 0;
function drawDemoView() {
  const cvs = $("demoCanvas");
  const c = cvs.getContext("2d");
  const next = document.createElement("canvas");
  next.width = cvs.width; next.height = cvs.height;
  renderView(next, demo.stego, demo.changedPixels, demo.view, cvs.width / (cvs.clientWidth || cvs.width));
  const prev = demo.frame;
  demo.frame = next;
  $("demoCaption").innerHTML = DEMO_CAPTIONS[demo.view]();
  cvs.setAttribute("aria-label", { image: "Demo image with a hidden message", lsb: "Least significant bit plane of the demo image: random static", changes: `Demo image in grey with ${demo.changedPixels.length} changed pixels marked` }[demo.view]);
  if (!prev || motion() === "auto") { c.drawImage(next, 0, 0); return; }
  // Signature move: a scan line sweeps across and swaps one plane for the next.
  const id = ++demoWipe, start = performance.now(), W = cvs.width, H = cvs.height;
  const step = (t) => {
    if (id !== demoWipe) return;
    const k = Math.min(1, (t - start) / 420);
    const x = Math.round(W * (1 - Math.pow(1 - k, 3)));
    c.drawImage(prev, 0, 0);
    if (x > 0) c.drawImage(next, 0, 0, x, H, 0, 0, x, H);
    if (k < 1) {
      c.fillStyle = cssVar("--accent");
      c.fillRect(x - 2, 0, 3, H);
      requestAnimationFrame(step);
    }
  };
  requestAnimationFrame(step);
}

async function initDemo() {
  const status = $("demoStatus");
  if (!hasWebCrypto()) { status.textContent = "This browser has no Web Crypto API, so the live demo can't run here."; return; }
  try {
    const cvs = drawDemoCanvas();
    demo.stego = cvs.getContext("2d").getImageData(0, 0, cvs.width, cvs.height);
    const before = lsbSnapshot(demo.stego);
    const payload = await applyCipher("aes", DEMO_MESSAGE, { aesPassword: DEMO_PASSWORD }, true);
    await embedPayloadKeyed(demo.stego, payload, DEMO_PASSWORD);
    ({ changed: demo.changedPixels, values: demo.changedValues } = lsbChanges(before, demo.stego));
    status.hidden = true;
    $("demoReveal").disabled = false;
    drawDemoView();
  } catch (e) {
    status.textContent = "The demo couldn't run: " + e.message;
  }
}

function bindDemo() {
  document.querySelectorAll("input[name=demoView]").forEach((r) => r.addEventListener("change", () => {
    demo.view = r.value;
    if (demo.stego) drawDemoView();
  }));
  $("demoForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = $("demoSecret");
    await withBusy($("demoReveal"), "Deriving key…", async () => {
      out.className = "secret-out";
      out.textContent = "Deriving the key and reading the hidden bits…";
      try {
        const msg = await openPayloadKeyed(demo.stego, $("demoPassword").value);
        out.textContent = msg;
        out.classList.add("revealed");
      } catch (err) {
        out.textContent = err.message;
        out.classList.add("failed");
      }
    });
    out.scrollIntoView({ block: "nearest", behavior: motion() });
  });
}

function cipherFields(source) {
  if (source === "recover") {
    return {
      caesarShift: parseInt($("decCaesar").value, 10) || 0,
      vigenereKey: $("decKey").value,
      xorKey: $("decKey").value,
      aesPassword: $("decPassword").value
    };
  }
  return {
    caesarShift: parseInt($("caesarShift").value, 10) || 0,
    vigenereKey: $("vigenereKey").value,
    xorKey: $("xorKey").value,
    aesPassword: $("aesPassword").value
  };
}


function updatePayloadMeta() {
  const el = $("payloadMeta");
  const payload = state.encryptedPayload;
  if (!payload) { el.textContent = ""; return; }
  const bytes = stringToUtf8Bytes(payload).length;
  el.innerHTML = `${bytes.toLocaleString()} bytes · <span class="rdy">ready to hide</span>`;
}

async function runEncrypt() {
  const text = $("secret").value;
  if (!text) { toast("Type a message first.", "error", $("encryptBtn")); return; }
  const mode = state.settings.cipherMode;
  const fields = cipherFields("encrypt");
  dropPayload();
  const at = rev;
  await withBusy($("encryptBtn"), mode === "aes" ? "Deriving key…" : "Encoding…", async () => {
    const payload = await applyCipher(mode, text, fields, true);
    if (at !== rev) return;
    state.encryptedPayload = payload;
    $("payloadOut").textContent = payload;
    updatePayloadMeta();
    updateCapacity();
    refreshWizard();
    toast(mode === "aes" ? "Encrypted with AES-GCM." : "Encoded (puzzle mode).", "success");
  });
}

// toBlob hands back null when the canvas is past the browser's size limit.
function canvasToPng(cvs) {
  return new Promise((resolve, reject) => cvs.toBlob(
    (blob) => blob ? resolve(blob) : reject(new Error("Your browser couldn't create a PNG this large. Try a smaller image.")),
    "image/png"
  ));
}

// Same name as the source image, so the download doesn't announce itself as a carrier.
function coverPngName() {
  const base = (state.coverFile ? state.coverFile.name : "").replace(/\.[^.]*$/, "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "").replace(/^\.+/, "").trim();
  return (base || "image") + ".png";
}

// PNG blob of the source image (natural resolution) with the payload embedded, plus viewer frames of the result.
// AES payloads use the keyed, marker-free layout; everything else uses the public marker layout.
async function makeStegoPng(payload) {
  const img = state.imageEl;
  const cvs = flattenCrop(img, 0, 0, img.naturalWidth, img.naturalHeight);
  const c = cvs.getContext("2d");
  let imageData;
  try { imageData = c.getImageData(0, 0, cvs.width, cvs.height); }
  catch (e) { throw new Error("Cannot read image pixels for embedding."); }
  const keyed = payloadMode(payload) === "aes";
  const before = lsbSnapshot(imageData);
  if (keyed) await embedPayloadKeyed(imageData, payload, $("aesPassword").value);
  else embedPayloadInImageData(imageData, payload);
  c.putImageData(imageData, 0, 0);
  const { changed, values } = lsbChanges(before, imageData);
  const saltK = keyed ? Math.max(1, Math.min(960, cvs.width) / ($("stegoOut").clientWidth || 960)) : 0;
  const frames = Object.assign(renderViews(imageData, changed, ["image", "lsb", "changes"], saltK), { values, keyed, total: cvs.width * cvs.height * 3 });
  return { blob: await canvasToPng(cvs), frames };
}

// Capacity estimator for PNG mode
function updateCapacity() {
  const box = $("capacityBox");
  const warn = $("stegoWarn");
  const mode = state.settings.stegoMode;
  box.hidden = mode !== "png";
  if (mode !== "png") {
    warn.textContent = "Experimental: may be stripped by websites, editors, or messengers.";
    warn.hidden = mode !== "zw";
    return;
  }
  if (!state.imageEl) { box.innerHTML = "<span class='bad'>Load an image to estimate capacity.</span>"; return; }
  const w = state.imageEl.naturalWidth, h = state.imageEl.naturalHeight;
  const payload = state.encryptedPayload;
  const keyed = payloadMode(payload) === "aes";
  // Compare exactly what embedding checks: ciphertext size for the keyed layout, everything for the marker layout.
  const capBytes = keyed ? keyedMaxBytes(w * h) : Math.floor(w * h * 3 / 8);
  let html = `Capacity: <b>${capBytes.toLocaleString()}</b> bytes (${w}×${h} image).`;
  if (payload) {
    const needBytes = pngBytesNeeded(payload) - (keyed ? 32 : 0); // 32 = salt, length and IV, which the keyed limit already allows for
    html += ` ${keyed ? "Encrypted message" : "Payload"} needs <b>${needBytes.toLocaleString()}</b> bytes — `
      + (needBytes <= capBytes ? `<span class="ok">fits</span>` : `<span class="bad">too large</span>`);
  } else {
    html += " <span class='bad'>No payload yet.</span>";
  }
  box.innerHTML = html;

  const notes = [payload && !keyed
    ? "Without AES-GCM the PNG carries a public marker, so anyone with Stegatrix can read it. JPEG/WebP compression will also destroy the hidden bits."
    : "PNG only — JPEG/WebP compression will destroy hidden bits."];
  if (keyed) {
    if (state.coverAgreement > 0.6) notes.push("This image is very smooth, so the changed bits will show up in its LSB plane. A noisy photo hides a message better.");
    if (state.cornerAgreement >= 0.75) notes.push("The top-left corner of this image is too flat, and part of the hidden data always goes there. A different photo would hide it better.");
    if (state.coverFile && /^image\/(jpeg|webp)$/.test(state.coverFile.type)) notes.push("Good to know: this image was a JPEG or WebP. Compression leaves patterns, so specialised analysis can detect the changes. An image that was never compressed, or one you scaled down first, is safer.");
  }
  warn.innerHTML = notes.map((n) => `<p>${n}</p>`).join("");
  warn.hidden = false;
}

function extractHtmlPayload(htmlText) {
  try {
    const doc = new DOMParser().parseFromString(htmlText, "text/html");
    const el = doc.getElementById(HTML_PAYLOAD_ID);
    if (el) return decodeHtmlPayloadText(el.textContent);
  } catch (e) { /* fall through */ }
  return null;
}


function downloadHtmlArtifact(payload, okMsg) {
  downloadText(buildHtmlArtifact(state.asciiText, payload), `stegatrix-artifact-${timestamp()}.html`, "text/html;charset=utf-8");
  toast(okMsg, "success");
}

const HIDE_LABELS = { png: "Download PNG", html: "Download HTML page", ascii: "Make text", zw: "Make text" };

async function runHide(e) {
  if (e.detail > 1) return; // second half of a double click: fast modes are already done by then
  const btn = $("hideBtn");
  const payload = state.encryptedPayload;
  if (!payload) { toast("Encrypt a message first.", "error", btn); return; }
  const mode = state.settings.stegoMode;
  const out = $("stegoOut");
  if (mode === "png" && !state.imageEl) { toast("Pick an image in step 1 first.", "error", btn); return; }

  dropStego();
  const at = rev;
  const keyed = mode === "png" && payloadMode(payload) === "aes";
  await withBusy(btn, keyed ? "Deriving key…" : "Hiding…", async () => {
    const png = mode === "png" ? await makeStegoPng(payload) : null;
    if (at !== rev) return;
    if (mode === "ascii") {
      out.textContent = buildAsciiBlock(state.asciiText, payload);
      toast("Payload appended to ASCII block. Copy or export the TXT.", "success");
    } else if (mode === "png") {
      downloadBlob(png.blob, coverPngName());
      out.textContent = "PNG exported with hidden payload (LSB). Re-import to extract.";
      setViewer("stego", png.frames, STEGO_VIEWS);
      toast("Stego PNG exported.", "success");
    } else if (mode === "html") {
      downloadHtmlArtifact(payload, "HTML artifact downloaded.");
      out.textContent = "Self-contained HTML artifact downloaded (stegatrix-artifact-*.html). It contains the ASCII art plus the embedded payload. Re-import it to recover.";
    } else if (mode === "zw") {
      const zw = encodeZeroWidth(payload);
      const cover = ($("zwCover").value || "").trim() || "hello there";
      const parts = cover.split(" ");
      parts[0] = parts[0] + zw;
      out.textContent = parts.join(" ");
      toast("Zero-width text ready — use Copy (invisible chars are included).", "warn");
    }
    markStegoReady();
  });
  btn.textContent = HIDE_LABELS[state.settings.stegoMode]; // the carrier may have changed while withBusy held the old label
}
/* --- Import / Decode --- */
// The envelope decides the mode; a PNG without a marker can only be a keyed AES one.
const carrierMode = () => state.keyedPng ? "aes" : payloadMode(state.extractedPayload);

// The one way to load, replace or clear what Recover works on. Nothing from the previous carrier stays on screen.
function setCarrier(payload, keyedPng, shown) {
  rev++;
  state.extractedPayload = payload;
  state.keyedPng = keyedPng;
  $("extractOut").textContent = shown;
  $("recoverOut").textContent = "";
  $("recoverWarn").hidden = true;
  $("allowUnverified").checked = false;
  syncRecoverUi();
  refreshWizard();
}

function showExtracted(payload, okMsg) {
  setCarrier(payload, null, payload);
  if (carrierMode() === "aes") toast(okMsg, "success");
  else toast("Message found, but it is not encrypted. Anyone could have written it.", "warn");
}

function showKeyedPng(imageData) {
  setCarrier("", imageData, "No visible payload. If this PNG was hidden with an AES password, continue and enter it.");
  toast("PNG loaded. Enter the password on the next step.", "success");
}

// Try every text carrier in turn: HTML script tag, ASCII block, zero-width, then a bare envelope.
function extractFromText(text) {
  const payload = extractHtmlPayload(text) || extractAsciiBlock(text) || decodeZeroWidth(text) || text.trim();
  return payloadMode(payload) ? payload : null;
}

function handleImportFile(file) {
  if (!file) return;
  const name = (file.name || "").toLowerCase();
  const isPng = file.type === "image/png" || name.endsWith(".png");
  const isHtml = file.type === "text/html" || name.endsWith(".html") || name.endsWith(".htm");
  const isTxt = file.type === "text/plain" || name.endsWith(".txt");

  if (isPng) {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (tooBig(img, $("importDrop"))) return;
      const cvs = document.createElement("canvas");
      cvs.width = img.naturalWidth; cvs.height = img.naturalHeight;
      const c = cvs.getContext("2d");
      c.drawImage(img, 0, 0);
      let imageData;
      try { imageData = c.getImageData(0, 0, cvs.width, cvs.height); }
      catch (e) { toast("Cannot read PNG pixels.", "error", $("importDrop")); return; }
      let payload = "";
      try { payload = extractPayloadFromImageData(imageData); } catch (e) { /* no public marker */ }
      if (payloadMode(payload)) showExtracted(payload, "Payload extracted from PNG.");
      // It may be a keyed PNG, which can't be told apart from a plain image without the password.
      else showKeyedPng(imageData);
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast("Could not load PNG.", "error", $("importDrop")); };
    img.src = url;
    return;
  }

  if (isHtml || isTxt) {
    const reader = new FileReader();
    reader.onload = () => {
      const payload = extractFromText(String(reader.result || ""));
      if (!payload) { toast("No STEGATRIX payload found in file.", "error", $("importDrop")); return; }
      showExtracted(payload, "Payload extracted.");
    };
    reader.onerror = () => toast("Could not read file.", "error", $("importDrop"));
    reader.readAsText(file);
    return;
  }

  toast("Unsupported file type. Use PNG, TXT, or HTML.", "error", $("importDrop"));
}

async function runRecover() {
  const mode = carrierMode();
  const fields = cipherFields("recover");
  const btn = $("recoverBtn");
  if (!mode) { toast("Nothing extracted yet. Import a carrier first.", "error", btn); return; }
  if (mode !== "aes" && !$("allowUnverified").checked) { toast("This message is not encrypted. Tick the box to show it anyway.", "error", btn); return; }
  if (state.keyedPng && !fields.aesPassword) { toast("Enter the password the PNG was hidden with.", "error", btn); return; }
  const at = rev;
  await withBusy(btn, mode === "aes" ? "Deriving key…" : "Decoding…", async () => {
    const text = state.keyedPng
      ? await openPayloadKeyed(state.keyedPng, fields.aesPassword)
      : await applyCipher(null, state.extractedPayload, fields, false);
    if (at !== rev) return;
    $("recoverOut").textContent = text;
    if (mode === "aes") toast("Message recovered.", "success");
    else {
      $("recoverWarn").hidden = false;
      toast("Message decoded. It was not encrypted, so anyone could have written it.", "warn");
    }
  });
}

/* --- Export --- */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadText(text, filename, mime) {
  downloadBlob(new Blob([text], { type: mime || "text/plain;charset=utf-8" }), filename);
}

function exportPayloadJson() {
  const payload = state.encryptedPayload;
  if (!payload) { toast("Encrypt a message first.", "error", $("expPayloadJson")); return; }
  downloadText(payload, `stegatrix-payload-${timestamp()}.json`, "application/json");
  toast("Payload JSON exported.", "success");
}
function exportReadme() {
  downloadText(README_TEXT, `stegatrix-instructions-${timestamp()}.txt`);
  toast("Instructions exported.", "success");
}

const README_TEXT = [
  "STEGATRIX: hide an encrypted message in an image, text or web page",
  "===================================================================",
  "",
  "Runs entirely in the browser. Nothing is uploaded.",
  "",
  "HIDE A MESSAGE",
  " 1. Image: pick a picture (it also becomes ASCII art for the text carriers).",
  " 2. Encrypt: type the message and a password. AES-256-GCM is the default.",
  "    Base64, Caesar, Atbash, Vigenere and XOR are puzzle modes, not security.",
  " 3. Hide: choose PNG, ASCII text, HTML page or zero-width text.",
  "",
  "RECOVER A MESSAGE",
  " 1. Import: load the PNG, TXT or HTML file, or paste the text.",
  " 2. Recover: enter the password or key. The payload names its own mode.",
  "",
  "LIMITS",
  " - Hidden PNG bits survive only lossless copies. JPEG, WebP, resizing,",
  "   screenshots and most chat apps destroy them.",
  " - AES PNGs have no marker: the password picks which pixels hold the message.",
  " - The ASCII, HTML and zero-width carriers are visible containers.",
  " - Zero-width text is experimental; many apps strip those characters.",
  " - Use a strong password. There is no strength check.",
].join("\n");

/* --- Wiring --- */
function syncCipherUi() {
  const mode = state.settings.cipherMode;
  syncPanelOpts(".cipher-opt", "data-for", mode, true);
  const warn = $("cipherWarn");
  if (mode === "caesar" || mode === "atbash" || mode === "vigenere" || mode === "xor") {
    warn.textContent = "Puzzle cipher only; not secure.";
  } else if (mode === "base64") {
    warn.textContent = "Base64 is an encoding, not encryption — not secure.";
  }
  warn.hidden = mode === "aes";
}

function syncRecoverUi() {
  const mode = carrierMode();
  const unverified = !!mode && mode !== "aes";
  $("importWarn").hidden = !unverified;
  $("unverifiedField").hidden = !unverified;
  syncPanelOpts(".dec-opt", "data-decfor", unverified && !$("allowUnverified").checked ? null : mode, false);
}

function bindRange(id, key, labelId, fmt) {
  const el = $(id);
  el.addEventListener("input", () => {
    let v = parseFloat(el.value);
    state.settings[key] = key === "asciiWidth" ? (v | 0) : v;
    if (labelId) $(labelId).textContent = fmt ? fmt(v) : v;
    renderAsciiDebounced();
  });
}

function init() {
  if (!hasWebCrypto()) toast("Web Crypto API unavailable — AES-GCM disabled.", "warn");

  wireDropzone($("dropzone"), $("fileInput"), loadImageFile);
  wireDropzone($("importDrop"), $("importInput"), handleImportFile);

  // --- Ranges ---
  bindRange("asciiWidth", "asciiWidth", "asciiWidthVal");
  bindRange("brightness", "brightness", "brightnessVal");
  bindRange("contrast", "contrast", "contrastVal");
  bindRange("fontSize", "fontSize", "fontSizeVal");
  bindRange("lineHeight", "lineHeight", "lineHeightVal", (v) => v.toFixed(2));

  // --- Charset + toggles + theme ---
  $("charset").addEventListener("change", (e) => {
    state.settings.charset = e.target.value;
    $("customCharsetField").hidden = e.target.value !== "custom";
    renderAscii();
  });
  $("customCharset").addEventListener("input", (e) => { state.settings.customCharset = e.target.value; renderAsciiDebounced(); });
  $("invert").addEventListener("change", (e) => { state.settings.invert = e.target.checked; renderAscii(); });
  $("theme").addEventListener("change", (e) => {
    state.settings.theme = e.target.value;
    renderAscii();
  });

  // --- ASCII actions ---
  $("copyAscii").addEventListener("click", (e) => copyText(state.asciiText, e.currentTarget));
  $("downloadAscii").addEventListener("click", () => { downloadText(state.asciiText, `stegatrix-ascii-${timestamp()}.txt`); toast("ASCII downloaded.", "success"); });
  $("exportAsciiPng").addEventListener("click", exportAsciiPng);

  // --- Cipher ---
  $("cipherMode").addEventListener("change", (e) => { state.settings.cipherMode = e.target.value; syncCipherUi(); dropPayload(); });
  ["secret", "caesarShift", "vigenereKey", "xorKey", "aesPassword"].forEach((id) => $(id).addEventListener("input", dropPayload));
  $("encryptBtn").addEventListener("click", runEncrypt);
  $("clearCipher").addEventListener("click", () => {
    $("secret").value = "";
    dropPayload();
  });

  // --- Stego ---
  $("stegoMode").addEventListener("change", (e) => {
    const mode = state.settings.stegoMode = e.target.value;
    $("zwCoverField").hidden = mode !== "zw";
    // PNG and HTML are downloaded, so the output box only holds a status line: nothing to copy or save.
    $("copyStego").hidden = $("saveStegoTxt").hidden = mode === "png" || mode === "html";
    if (!$("hideBtn").disabled) $("hideBtn").textContent = HIDE_LABELS[mode]; // runHide resyncs once it is done
    updateCapacity();
    dropStego();
  });
  $("zwCover").addEventListener("input", dropStego);
  $("hideBtn").addEventListener("click", runHide);
  $("saveStegoTxt").addEventListener("click", () => {
    const text = $("stegoOut").textContent;
    if (!text) { toast("Nothing to save yet. Hide the message first.", "error", $("saveStegoTxt")); return; }
    downloadText(text, `stegatrix-stego-${timestamp()}.txt`);
    toast("Stego output saved as .txt", "success");
  });

  // --- Import / decode ---
  $("recoverBtn").addEventListener("click", runRecover);
  $("allowUnverified").addEventListener("change", syncRecoverUi);
  $("decodePaste").addEventListener("click", () => {
    const text = $("importText").value;
    if (!text) { toast("Paste some carrier text first.", "error", $("decodePaste")); return; }
    const payload = extractFromText(text);
    if (!payload) { toast("No STEGATRIX payload found in pasted text.", "error", $("decodePaste")); return; }
    showExtracted(payload, "Payload extracted from pasted text.");
  });

  // --- Demo image ---
  $("demoImage").addEventListener("click", generateDemoImage);

  // --- Copy buttons (copy the textContent of a target output box) ---
  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", () => copyText($(btn.getAttribute("data-copy")).textContent, btn));
  });

  // --- Password show/hide toggles ---
  document.querySelectorAll(".pw-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const show = btn.getAttribute("aria-pressed") !== "true";
      $(btn.dataset.target).type = show ? "text" : "password";
      btn.setAttribute("aria-pressed", show);
    });
  });

  // --- Advanced exports (finish strip) ---
  $("expPayloadJson").addEventListener("click", exportPayloadJson);
  $("expReadme").addEventListener("click", exportReadme);

  $("puzzleModes").addEventListener("change", (e) => {
    $("cipherModeField").hidden = !e.target.checked;
    if (!e.target.checked && state.settings.cipherMode !== "aes") { $("cipherMode").value = state.settings.cipherMode = "aes"; syncCipherUi(); dropPayload(); }
  });

  // --- Viewers on your own image ---
  document.querySelectorAll("input[name=ownView], input[name=stegoView]").forEach((r) => r.addEventListener("change", () => drawViewer(r.name.slice(0, -4))));

  // --- Inline errors: retrying a control or editing its screen clears them ---
  document.addEventListener("click", (e) => { const c = e.target.closest("button[id], .dropzone"); if (c) clearError(c); }, true);
  document.addEventListener("input", (e) => clearErrors(e.target.closest(".screen") || document), true);

  syncCipherUi();
  syncRecoverUi();
  updateCapacity();
  bindWizard();
  bindDemo();
  initDemo();
}

document.addEventListener("DOMContentLoaded", init);
})();
