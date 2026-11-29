const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

class Element {
  constructor() {
    this.children = [];
    this.listeners = {};
    this._textContent = "";
    this.value = "";
    this.open = false;
    this.scrollCount = 0;
    const classes = new Set();
    this.classList = {
      toggle(name, enabled) {
        if (enabled) classes.add(name);
        else classes.delete(name);
      },
      contains: name => classes.has(name),
      add: name => classes.add(name),
      remove: name => classes.delete(name)
    };
  }
  get textContent() { return this._textContent; }
  set textContent(value) { this._textContent = value; this.children = []; }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  dispatch(type) { return this.listeners[type]?.({}); }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.children.push(child); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this[name] = value; }
  scrollIntoView() { this.scrollCount++; }
}

function createHarness(initialStored = {}, initialize = false) {
  const elements = new Map();
  const sent = [];
  const writes = [];
  const stored = structuredClone(initialStored);
  let onMessage;
  let timer = null;
  let onGetTranscript = async () => ({ ok: true, videoId: "", cues: [] });
  let onGetVideoStatus = async () => ({ ok: true, stored: false });
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement() { return new Element(); },
    createDocumentFragment() { return new Element(); }
  };
  const voiceOptions = fs.readFileSync(path.join(__dirname, "..", "popup.html"), "utf8")
    .match(/<select id="azureVoice">([\s\S]*?)<\/select>/)[1];
  document.getElementById("azureVoice").options = Array.from(
    voiceOptions.matchAll(/<option value="([^"]+)">/g), match => ({ value: match[1] })
  );
  const browser = {
    runtime: {
      onMessage: { addListener(listener) { onMessage = listener; } },
      async sendMessage(message) { sent.push(message); return { ok: true }; }
    },
    storage: {
      local: {
        async get() { return structuredClone(stored); },
        async set(value) {
          const snapshot = structuredClone(value);
          Object.assign(stored, snapshot);
          writes.push(snapshot);
        }
      }
    },
    tabs: {
      async query() { return [{ id: 7 }]; },
      async sendMessage(id, message) {
        sent.push({ id, ...message });
        if (message.type === "YTLL_GET_TRANSCRIPT") return onGetTranscript();
        if (message.type === "YTLL_GET_VIDEO_STATUS") return onGetVideoStatus();
        return { ok: true };
      }
    }
  };
  const context = {
    document,
    browser,
    window: { addEventListener() {} },
    console,
    structuredClone,
    setInterval(callback) { timer = callback; return 1; },
    clearInterval() { timer = null; },
    setTimeout() { return 1; },
    clearTimeout() {}
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "popup.js"), "utf8")
    .replace(/init\(\);\s*$/, `
      globalThis.testHooks = {
        bindEvents, renderTranscript, refreshTranscript, refreshVideoCacheStatus, init,
        setTab(id) { activeTabId = id; }
      };
    `);
  vm.runInNewContext(source, context);
  context.testHooks.setTab(7);
  if (!initialize) context.testHooks.bindEvents();
  return {
    hooks: context.testHooks,
    element: id => elements.get(id),
    sent,
    stored,
    writes,
    message: (payload, tabId) => onMessage(payload, { tab: { id: tabId } }),
    setGetTranscript(fn) { onGetTranscript = fn; },
    setGetVideoStatus(fn) { onGetVideoStatus = fn; },
    hasTimer: () => timer !== null
  };
}

function payload() {
  return {
    ok: true, videoId: "video1", targetLang: "ar", subtitlesPerLoop: 2,
    translatedCount: 1, activeCueIdx: 0,
    cues: [
      { index: 0, start: 0, sourceText: "<b>source</b>", targetText: "translated" },
      { index: 1, start: 65, sourceText: "second", targetText: "" },
      { index: 2, start: 70, sourceText: "third", targetText: "" }
    ]
  };
}

function descendantText(element) {
  return [element.textContent, ...element.children.flatMap(descendantText)];
}

test("renders safe cue text, progress, direction, blocks, and seeks", async () => {
  const h = createHarness();
  h.hooks.renderTranscript(payload());
  const items = h.element("transcriptList").children;
  assert.equal(h.element("transcriptProgress").textContent, "1/3 translated");
  assert.equal(items[0].children[1].textContent, "<b>source</b>");
  assert.equal(items[0].children[2].dir, "rtl");
  assert.equal(items[1].children[0].textContent, "01:05 · #2");
  assert.equal(items[1].children[2].textContent, "Pending");
  assert.equal(items[1].children[2].classList.contains("pending"), true);
  assert.equal(items[0].classList.contains("active"), true);
  assert.equal(items[1].classList.contains("block-start"), false);
  assert.equal(items[2].classList.contains("block-start"), true);
  await items[1].dispatch("click");
  assert.equal(h.sent.find(message => message.type === "YTLL_SEEK_TO_TIME").time, 65);
});

test("transcript source direction follows its language, including on updates", () => {
  const h = createHarness();
  const data = { ...payload(), sourceLang: "ar-SA", targetLang: "en" };
  h.hooks.renderTranscript(data);
  const [item] = h.element("transcriptList").children;
  assert.equal(item.children[1].dir, "rtl");
  assert.equal(item.children[2].dir, "auto");
  data.sourceLang = "en";
  data.targetLang = "ar";
  h.hooks.renderTranscript(data);
  assert.equal(item.children[1].dir, "auto");
  assert.equal(item.children[2].dir, "rtl");
});

test("translation errors remain visible for empty transcripts, can be dismissed, and can be retried", async () => {
  const h = createHarness();
  const data = { ...payload(), cues: [], translatedCount: 0, translationError: "Gemini HTTP 503" };
  h.hooks.renderTranscript(data);
  const feedback = h.element("transcriptFeedback");
  assert.equal(feedback.hidden, false);
  assert.equal(feedback.children[0].className, "transcript-error");
  assert.equal(feedback.children[0].children[0].textContent, "Gemini HTTP 503");
  assert.ok(descendantText(h.element("transcriptList")).includes("No captions loaded for this video."));
  feedback.children[0].children[2].dispatch("click");
  assert.equal(feedback.hidden, true);
  h.hooks.renderTranscript(data);
  assert.equal(feedback.hidden, true);
  h.hooks.renderTranscript({ ...data, translationError: "New failure" });
  assert.equal(feedback.hidden, false);
  await feedback.children[0].children[1].dispatch("click");
  assert.ok(h.sent.some(message => message.id === 7 && message.type === "YTLL_RETRY_TRANSLATION"));
  assert.ok(h.sent.some(message => message.type === "YTLL_GET_TRANSCRIPT"));
  assert.ok(h.sent.some(message => message.type === "YTLL_GET_VIDEO_STATUS"));
});

test("fallback notices and cache status expose translation and caption feedback", async () => {
  const h = createHarness();
  h.hooks.renderTranscript({ ...payload(), captionLoadError: "Source missing", translationNotice: "Using fallback" });
  const feedback = h.element("transcriptFeedback");
  assert.equal(feedback.children[0].children[0].textContent, "Source missing");
  assert.equal(feedback.children[1].className, "transcript-notice");
  assert.equal(feedback.children[1].children[0].textContent, "Using fallback");
  await feedback.children[0].children[1].dispatch("click");
  assert.ok(h.sent.some(message => message.type === "YTLL_RELOAD_CAPTIONS"));
  h.setGetVideoStatus(async () => ({ ok: true, stored: false, translationError: "Gemini HTTP 503" }));
  await h.hooks.refreshVideoCacheStatus();
  assert.match(h.element("videoCacheStatus").textContent, /Gemini HTTP 503/);
});

test("switching target languages restores saved preset and custom voices", async () => {
  const h = createHarness({
    settings: { targetLang: "ar" },
    ttsSettings: { azureVoice: "ar-SA-ZariyahNeural" }
  }, true);
  await h.hooks.init();
  assert.equal(h.element("azureVoice").value, "ar-SA-ZariyahNeural");
  h.element("targetLang").value = "en";
  await h.element("targetLang").dispatch("change");
  assert.equal(h.element("azureVoice").value, "en-US-AndrewNeural");
  assert.equal(h.stored.settings.targetLang, "en");
  assert.equal(h.stored.ttsSettings.azureVoice, "en-US-AndrewNeural");
  assert.equal(h.stored.ttsSettings.voicesByLang.ar, "ar-SA-ZariyahNeural");
  assert.ok(h.writes.at(-1).settings && h.writes.at(-1).ttsSettings);

  h.element("azureVoice").value = "custom";
  h.element("customAzureVoice").value = "en-GB-CustomNeural";
  h.element("customAzureVoice").dispatch("change");
  h.element("targetLang").value = "ar";
  await h.element("targetLang").dispatch("change");
  assert.equal(h.element("azureVoice").value, "ar-SA-ZariyahNeural");
  h.element("targetLang").value = "en";
  await h.element("targetLang").dispatch("change");
  assert.equal(h.element("azureVoice").value, "custom");
  assert.equal(h.element("customAzureVoice").value, "en-GB-CustomNeural");
  assert.equal(h.stored.ttsSettings.azureVoice, "en-GB-CustomNeural");
  await h.element("resetBtn").dispatch("click");
  assert.equal(h.stored.settings.targetLang, "ar");
  assert.equal(h.element("azureVoice").value, "ar-SA-ZariyahNeural");
  assert.equal(h.stored.ttsSettings.voicesByLang.en, "en-GB-CustomNeural");
});

test("initialization loads voice maps and seeds legacy voices for the stored target", async () => {
  const legacy = createHarness({
    settings: { targetLang: "en" },
    ttsSettings: { azureVoice: "en-US-JennyNeural" }
  }, true);
  await legacy.hooks.init();
  legacy.element("targetLang").value = "ar";
  await legacy.element("targetLang").dispatch("change");
  legacy.element("targetLang").value = "en";
  await legacy.element("targetLang").dispatch("change");
  assert.equal(legacy.element("azureVoice").value, "en-US-JennyNeural");

  const saved = createHarness({
    settings: { targetLang: "en" },
    ttsSettings: { voicesByLang: { en: "en-US-AvaNeural", ar: "ar-AE-FatimaNeural", fr: 42 } }
  }, true);
  await saved.hooks.init();
  assert.equal(saved.element("azureVoice").value, "en-US-AvaNeural");
  saved.element("targetLang").value = "ar";
  await saved.element("targetLang").dispatch("change");
  assert.equal(saved.element("azureVoice").value, "ar-AE-FatimaNeural");
  assert.equal("fr" in saved.stored.ttsSettings.voicesByLang, false);

  const fresh = createHarness({ settings: { targetLang: "en" } }, true);
  await fresh.hooks.init();
  assert.equal(fresh.element("azureVoice").value, "en-US-AndrewNeural");
  assert.equal(fresh.stored.ttsSettings.azureVoice, "en-US-AndrewNeural");
});

test("swap updates languages, voice, playback labels, cache status, and transcript", async () => {
  const h = createHarness({
    settings: { targetLang: "ar", sourceLang: "en" },
    ttsSettings: {
      azureVoice: "ar-SA-ZariyahNeural",
      voicesByLang: { ar: "ar-SA-ZariyahNeural", en: "en-US-AvaNeural" }
    }
  }, true);
  await h.hooks.init();
  h.sent.length = 0;
  h.setGetTranscript(async () => {
    assert.equal(h.stored.settings.targetLang, "en");
    assert.equal(h.stored.ttsSettings.azureVoice, "en-US-AvaNeural");
    return { ...payload(), sourceLang: "ar", targetLang: "en" };
  });
  await h.element("swapLangsBtn").dispatch("click");
  assert.equal(h.element("targetLang").value, "en");
  assert.equal(h.element("sourceLang").value, "ar");
  assert.equal(h.element("azureVoice").value, "en-US-AvaNeural");
  assert.equal(h.stored.settings.sourceLang, "ar");
  assert.equal(h.stored.ttsSettings.voicesByLang.ar, "ar-SA-ZariyahNeural");
  assert.ok(h.writes.at(-1).settings && h.writes.at(-1).ttsSettings);
  const labels = descendantText(h.element("playback-list"));
  assert.ok(labels.includes("Target (en)"));
  assert.ok(labels.includes("Source (ar)"));
  assert.ok(!labels.includes("Target (ar)"));
  const statusRequest = h.sent.find(message => message.type === "YTLL_GET_VIDEO_STATUS");
  assert.equal(statusRequest.sourceLang, "ar");
  assert.equal(statusRequest.targetLang, "en");
  assert.equal(h.element("videoCacheStatus").textContent, "Video cache: Not stored yet");
  assert.ok(h.sent.some(message => message.type === "YTLL_GET_TRANSCRIPT"));
  assert.equal(h.element("transcriptList").children[0].children[1].dir, "rtl");

  h.setGetTranscript(async () => ({ ...payload(), sourceLang: "en", targetLang: "ar" }));
  await h.element("swapLangsBtn").dispatch("click");
  assert.equal(h.element("azureVoice").value, "ar-SA-ZariyahNeural");
  assert.equal(h.stored.settings.targetLang, "ar");
  assert.equal(h.stored.settings.sourceLang, "en");
});

test("changing languages or resetting refreshes cache status for the current pair", async () => {
  const h = createHarness({}, true);
  await h.hooks.init();
  h.sent.length = 0;
  h.element("targetLang").value = "en";
  await h.element("targetLang").dispatch("change");
  h.element("sourceLang").value = "ar";
  await h.element("sourceLang").dispatch("change");
  await h.element("resetBtn").dispatch("click");
  const requests = h.sent.filter(message => message.type === "YTLL_GET_VIDEO_STATUS");
  assert.deepEqual(requests.map(({ sourceLang, targetLang }) => [sourceLang, targetLang]), [
    ["en", "en"], ["ar", "en"], ["en", "ar"]
  ]);
});

test("accepts only active-tab updates and preserves the user's scroll position", () => {
  const h = createHarness();
  const data = payload();
  h.hooks.renderTranscript(data);
  const items = h.element("transcriptList").children;
  h.element("transcriptCard").open = true;
  h.element("transcriptList").dispatch("wheel");
  data.activeCueIdx = 2;
  data.cues[1].targetText = "new translation";
  data.translatedCount = 2;
  h.message({ type: "YTLL_TRANSCRIPT_UPDATED", ...data }, 8);
  assert.equal(h.element("transcriptProgress").textContent, "1/3 translated");
  h.message({ type: "YTLL_TRANSCRIPT_UPDATED", ...data }, 7);
  assert.equal(h.element("transcriptProgress").textContent, "2/3 translated");
  assert.equal(items[1].children[2].textContent, "new translation");
  assert.equal(items[2].classList.contains("active"), true);
  assert.equal(items[2].scrollCount, 0);
});

test("polls only when open and ignores stale responses after a live update", async () => {
  const h = createHarness();
  let finishRequest;
  h.setGetTranscript(() => new Promise(resolve => { finishRequest = resolve; }));
  const card = h.element("transcriptCard");
  card.open = true;
  card.dispatch("toggle");
  assert.equal(h.hasTimer(), true);
  const updated = payload();
  updated.translatedCount = 2;
  h.message({ type: "YTLL_TRANSCRIPT_UPDATED", ...updated }, 7);
  finishRequest(payload());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.element("transcriptProgress").textContent, "2/3 translated");
  assert.equal(h.element("transcriptList").children[0].scrollCount, 1);
  card.open = false;
  card.dispatch("toggle");
  assert.equal(h.hasTimer(), false);
});

test("accepts a slow poll even if a newer poll is still pending", async () => {
  const h = createHarness();
  const pending = [];
  h.setGetTranscript(() => new Promise(resolve => pending.push(resolve)));
  const first = h.hooks.refreshTranscript();
  const second = h.hooks.refreshTranscript();
  pending[0](payload());
  await first;
  assert.equal(h.element("transcriptProgress").textContent, "1/3 translated");
  const newer = payload();
  newer.translatedCount = 2;
  pending[1](newer);
  await second;
  assert.equal(h.element("transcriptProgress").textContent, "2/3 translated");
});

test("shows a helpful empty state when the active tab cannot provide a transcript", async () => {
  const h = createHarness();
  h.setGetTranscript(async () => { throw new Error("No receiving end"); });
  await h.hooks.refreshTranscript();
  assert.equal(
    h.element("transcriptList").children[0].textContent,
    "Open a YouTube video to view the transcript."
  );
});

test("clearing audio cache notifies the active tab after storage is cleared", async () => {
  const h = createHarness();
  await h.element("clearTtsCacheBtn").dispatch("click");
  assert.deepEqual(h.sent.map(message => message.type), [
    "YTLL_TTS_CLEAR_CACHE", "YTLL_TTS_CACHE_CLEARED"
  ]);
  assert.equal(h.sent[1].id, 7);
});
