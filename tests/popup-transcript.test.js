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

function createHarness(initialStored = {}, initialize = false, options = {}) {
  const elements = new Map();
  const sent = [];
  const writes = [];
  const downloads = [];
  const revokedUrls = [];
  const downloadTimers = [];
  const stored = structuredClone(initialStored);
  let onMessage;
  let onStorageChanged;
  let onActivated;
  let onUpdated;
  let currentTabId = 7;
  let queryTabs = async () => [{ id: currentTabId }];
  let timer = null;
  let onGetTranscript = async () => ({ ok: true, videoId: "", cues: [] });
  let onGetVideoStatus = async () => ({ ok: true, stored: false });
  let onShuffleVoice = async () => ({ ok: true, voice: "ar-EG-SalmaNeural" });
  const document = {
    body: new Element(),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement(tag) {
      const element = new Element();
      if (tag === "a") {
        element.click = () => downloads.push({ href: element.href, filename: element.download });
        element.remove = () => {
          const index = document.body.children.indexOf(element);
          if (index >= 0) document.body.children.splice(index, 1);
        };
      }
      return element;
    },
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
      onChanged: { addListener(listener) { onStorageChanged = listener; } },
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
      onActivated: { addListener(listener) { onActivated = listener; } },
      onUpdated: { addListener(listener) { onUpdated = listener; } },
      async query() { return queryTabs(); },
      async sendMessage(id, message) {
        sent.push({ id, ...message });
        if (message.type === "YTLL_GET_TRANSCRIPT") return onGetTranscript(id);
        if (message.type === "YTLL_GET_VIDEO_STATUS") return onGetVideoStatus(id);
        if (message.type === "YTLL_SHUFFLE_DUB_VOICE") return onShuffleVoice(id);
        return { ok: true };
      }
    }
  };
  const context = {
    document,
    browser,
    window: { addEventListener() {}, location: { search: options.search || "" } },
    URLSearchParams,
    URL: {
      createObjectURL(blob) { downloads.blob = blob; return "blob:transcript"; },
      revokeObjectURL(url) { revokedUrls.push(url); }
    },
    Blob,
    console,
    structuredClone,
    setInterval(callback) { timer = callback; return 1; },
    clearInterval() { timer = null; },
    setTimeout(callback, delay) { if (delay === 1000) downloadTimers.push(callback); return 1; },
    clearTimeout() {}
  };
  if (options.withoutOptionalApis) {
    delete document.body;
    delete context.window.location;
    delete browser.tabs.onActivated;
    delete browser.tabs.onUpdated;
  }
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
    downloads,
    revokedUrls,
    runDownloadTimers() { downloadTimers.splice(0).forEach(callback => callback()); },
    body: document.body,
    message: (payload, tabId) => onMessage(payload, { tab: { id: tabId } }),
    changeStoredSettings(value) { onStorageChanged({ settings: { newValue: value } }, "local"); },
    activate(id) { currentTabId = id; return onActivated?.({ tabId: id }); },
    updateTab(id, changeInfo) { return onUpdated?.(id, changeInfo); },
    setQuery(fn) { queryTabs = fn; },
    setGetTranscript(fn) { onGetTranscript = fn; },
    setGetVideoStatus(fn) { onGetVideoStatus = fn; },
    setShuffleVoice(fn) { onShuffleVoice = fn; },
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

test("phrase grouping defaults on and the popup saves and restores its choice", async () => {
  const h = createHarness({}, true);
  await h.hooks.init();
  assert.equal(h.element("phraseGrouping").checked, true);
  h.element("phraseGrouping").checked = false;
  await h.element("phraseGrouping").dispatch("change");
  assert.equal(h.stored.ttsSettings.phraseGrouping, false);

  const restored = createHarness({ ttsSettings: h.stored.ttsSettings }, true);
  await restored.hooks.init();
  assert.equal(restored.element("phraseGrouping").checked, false);
});

test("voice rotation persists and the active tab can shuffle its displayed voice", async () => {
  const h = createHarness({}, true);
  h.setGetVideoStatus(async () => ({ ok: true, videoId: "video1", activeDubVoice: "ar-SA-HamedNeural" }));
  await h.hooks.init();
  assert.equal(h.element("ttsAutoRotateVoice").checked, false);
  assert.equal(h.element("activeDubVoiceLabel").textContent, "Active voice: ar-SA-HamedNeural");
  assert.equal(h.element("shuffleVoiceBtn").disabled, true);
  h.element("ttsAutoRotateVoice").checked = true;
  await h.element("ttsAutoRotateVoice").dispatch("change");
  assert.equal(h.stored.ttsSettings.autoRotateVoice, true);
  assert.equal(h.element("shuffleVoiceBtn").disabled, false);
  await h.element("shuffleVoiceBtn").dispatch("click");
  assert.equal(h.sent.find(item => item.type === "YTLL_SHUFFLE_DUB_VOICE").id, 7);
  assert.equal(h.element("activeDubVoiceLabel").textContent, "Active voice: ar-EG-SalmaNeural");

  const restored = createHarness({ ttsSettings: h.stored.ttsSettings }, true);
  await restored.hooks.init();
  assert.equal(restored.element("ttsAutoRotateVoice").checked, true);
  assert.equal(restored.element("shuffleVoiceBtn").disabled, true);
});

test("transcript download follows the latest cues, formats UTF-8 text, and clears when empty", async () => {
  const h = createHarness();
  const button = h.element("downloadTranscriptBtn");
  assert.equal(button.disabled, true);
  h.hooks.renderTranscript({
    ...payload(), title: "Video: Lesson/One", channel: "Channel", sourceLang: "en", targetLang: "ar"
  });
  assert.equal(button.disabled, false);
  button.dispatch("click");
  assert.deepEqual(h.downloads.map(({ href, filename }) => ({ href, filename })), [{
    href: "blob:transcript", filename: "Video_ Lesson_One-transcript.txt"
  }]);
  assert.equal(h.downloads.blob.type, "text/plain;charset=utf-8");
  const text = await h.downloads.blob.text();
  assert.match(text, /^Title: Video: Lesson\/One\nVideo ID: video1\nChannel: Channel\nLanguages: en -> ar\n\n/);
  assert.match(text, /\[00:00\] #1\n<b>source<\/b>\ntranslated/);
  assert.match(text, /\[01:05\] #2\nsecond\n/);
  assert.deepEqual(h.revokedUrls, []);
  h.runDownloadTimers();
  assert.deepEqual(h.revokedUrls, ["blob:transcript"]);

  h.hooks.renderTranscript({ ...payload(), title: "", sourceLang: "fr", targetLang: "ar" });
  button.dispatch("click");
  assert.equal(h.downloads.at(-1).filename, "video1-transcript.txt");
  assert.match(await h.downloads.blob.text(), /Languages: fr -> ar/);
  h.hooks.renderTranscript({ ...payload(), cues: [], translatedCount: 0 });
  assert.equal(button.disabled, true);
  button.dispatch("click");
  assert.equal(h.downloads.length, 2);
  h.hooks.renderTranscript({ ...payload(), videoId: "" });
  assert.equal(button.disabled, true);
});

test("Groq settings persist, normalize, and are sent to the test action", async () => {
  const h = createHarness({}, true);
  await h.hooks.init();
  assert.equal(h.element("groqModel").value, "qwen3.8-27b");
  h.element("groqApiKey").value = "secret";
  h.element("groqModel").value = " qwen/qwen3-32b ";
  await h.element("groqModel").dispatch("change");
  assert.equal(h.stored.ttsSettings.groqApiKey, "secret");
  assert.equal(h.stored.ttsSettings.groqModel, "qwen/qwen3-32b");
  await h.element("testGroqBtn").dispatch("click");
  const message = h.sent.find(item => item.type === "YTLL_GROQ_TEST");
  assert.equal(message.groqApiKey, "secret");
  assert.equal(message.groqModel, "qwen/qwen3-32b");
  const restored = createHarness({ ttsSettings: h.stored.ttsSettings }, true);
  await restored.hooks.init();
  assert.equal(restored.element("groqApiKey").value, "secret");
  assert.equal(restored.element("groqModel").value, "qwen/qwen3-32b");
});

test("tab-mode settings route transcript, retry, seek, reload and cache actions to the originating tab", async () => {
  const h = createHarness({}, true, { search: "?tabId=42" });
  h.setGetTranscript(async () => ({ ...payload(), translationError: "Test failure" }));
  await h.hooks.init();
  assert.equal(h.body.classList.contains("is-tab"), true);
  assert.equal(h.body.classList.contains("is-sidebar"), false);
  await h.element("transcriptList").children[0].dispatch("click");
  await h.element("transcriptFeedback").children[0].children[1].dispatch("click");
  await h.element("reloadCaptionsBtn").dispatch("click");
  await h.element("clearTtsCacheBtn").dispatch("click");
  await h.element("clearVideoCacheBtn").dispatch("click");
  await h.element("clearTranslationCacheBtn").dispatch("click");
  for (const type of ["YTLL_GET_TRANSCRIPT", "YTLL_GET_VIDEO_STATUS", "YTLL_SEEK_TO_TIME",
    "YTLL_RETRY_TRANSLATION", "YTLL_RELOAD_CAPTIONS", "YTLL_TTS_CACHE_CLEARED", "YTLL_VIDEO_CACHE_CLEARED"]) {
    const messages = h.sent.filter(message => message.type === type);
    assert.ok(messages.length > 0, `missing ${type}`);
    assert.ok(messages.every(message => message.id === 42), `${type} targeted another tab`);
  }
});

test("sidebar follows the active tab and refreshes when its URL changes", async () => {
  const h = createHarness({}, true, { search: "?sidebar=1" });
  h.setGetTranscript(async id => ({ ...payload(), videoId: `video${id}` }));
  await h.hooks.init();
  assert.equal(h.body.classList.contains("is-sidebar"), true);
  assert.equal(h.body.classList.contains("is-tab"), false);
  await h.activate(42);
  assert.ok(h.sent.some(message => message.id === 42 && message.type === "YTLL_GET_TRANSCRIPT"));
  assert.ok(h.sent.some(message => message.id === 42 && message.type === "YTLL_GET_VIDEO_STATUS"));
  const before = h.sent.length;
  h.updateTab(7, { url: "https://www.youtube.com/watch?v=other" });
  h.updateTab(42, { status: "loading" });
  assert.equal(h.sent.length, before);
  h.updateTab(42, { url: "https://www.youtube.com/watch?v=new" });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.sent.slice(before).some(message => message.id === 42 && message.type === "YTLL_GET_TRANSCRIPT"));
  assert.ok(h.sent.slice(before).some(message => message.id === 42 && message.type === "YTLL_GET_VIDEO_STATUS"));
  const afterUrl = h.sent.length;
  h.updateTab(42, { status: "complete" });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.sent.slice(afterUrl).some(message => message.id === 42 && message.type === "YTLL_GET_TRANSCRIPT"));
});

test("sidebar disables transcript download while switching tabs", async () => {
  const h = createHarness({}, true, { search: "?sidebar=1" });
  h.setGetTranscript(async id => ({ ...payload(), videoId: `video${id}` }));
  await h.hooks.init();
  assert.equal(h.element("downloadTranscriptBtn").disabled, false);
  let finishQuery;
  let queries = 0;
  h.setQuery(() => ++queries === 1
    ? new Promise(resolve => { finishQuery = resolve; })
    : Promise.resolve([{ id: 42 }]));
  const switching = h.activate(42);
  assert.equal(h.element("downloadTranscriptBtn").disabled, true);
  finishQuery([{ id: 42 }]);
  await switching;
  assert.equal(h.element("downloadTranscriptBtn").disabled, false);
  h.element("downloadTranscriptBtn").dispatch("click");
  assert.equal(h.downloads.at(-1).filename, "video42-transcript.txt");
});

test("a stale active-tab query cannot retarget the sidebar after a tab switch", async () => {
  const h = createHarness({}, true, { search: "?sidebar=1" });
  h.setGetTranscript(async id => ({ ...payload(), videoId: `video${id}` }));
  await h.hooks.init();
  let finishOldQuery;
  let count = 0;
  h.setQuery(() => {
    count++;
    return count === 1
      ? new Promise(resolve => { finishOldQuery = resolve; })
      : Promise.resolve([{ id: 42 }]);
  });
  const oldStatus = h.hooks.refreshVideoCacheStatus();
  await h.activate(42);
  finishOldQuery([{ id: 7 }]);
  await oldStatus;
  const before = h.sent.length;
  await h.element("transcriptList").children[0].dispatch("click");
  assert.ok(h.sent.slice(before).some(message => message.type === "YTLL_SEEK_TO_TIME" && message.id === 42));
});

test("invalid tab IDs and missing optional popup APIs fall back to the active tab", async () => {
  const invalid = createHarness({}, true, { search: "?tabId=42x" });
  await invalid.hooks.init();
  assert.equal(invalid.body.classList.contains("is-tab"), false);
  assert.ok(invalid.sent.some(message => message.id === 7 && message.type === "YTLL_GET_TRANSCRIPT"));
  const minimal = createHarness({}, true, { withoutOptionalApis: true });
  await minimal.hooks.init();
  assert.ok(minimal.sent.some(message => message.id === 7 && message.type === "YTLL_GET_VIDEO_STATUS"));
});

test("subtitle size loads clamped, updates its percentage, and persists", async () => {
  const h = createHarness({ settings: { subtitleScale: 2 } }, true);
  await h.hooks.init();
  assert.equal(h.element("subtitleScale").value, 1.5);
  assert.equal(h.element("subtitleScaleValue").textContent, "150%");
  h.element("subtitleScale").value = "0.85";
  await h.element("subtitleScale").dispatch("input");
  assert.equal(h.element("subtitleScaleValue").textContent, "85%");
  assert.equal(h.stored.settings.subtitleScale, 0.85);
  h.element("subtitleScale").value = "0.5";
  await h.element("subtitleScale").dispatch("change");
  assert.equal(h.element("subtitleScaleValue").textContent, "50%");
  assert.equal(h.stored.settings.subtitleScale, 0.5);
  await h.element("resetBtn").dispatch("click");
  assert.equal(h.stored.settings.subtitleScale, 1);
  assert.equal(h.element("subtitleScaleValue").textContent, "100%");
  const invalid = createHarness({ settings: { subtitleScale: "invalid" } }, true);
  await invalid.hooks.init();
  assert.equal(invalid.element("subtitleScaleValue").textContent, "100%");
});

test("dub volume loads clamped, updates its percentage, and persists", async () => {
  const h = createHarness({ ttsSettings: { dubVolume: 1.75 } }, true);
  await h.hooks.init();
  assert.equal(Number(h.element("dubVolume").value), 1.5);
  assert.equal(h.element("dubVolumeValue").textContent, "150%");
  h.element("dubVolume").value = "0.6";
  await h.element("dubVolume").dispatch("input");
  assert.equal(h.element("dubVolumeValue").textContent, "60%");
  assert.equal(h.stored.ttsSettings.dubVolume, 0.6);
  h.element("dubVolume").value = "1.2";
  await h.element("dubVolume").dispatch("input");
  assert.equal(h.element("dubVolumeValue").textContent, "120%");
  await h.element("dubVolume").dispatch("change");
  assert.equal(h.stored.ttsSettings.dubVolume, 1.2);
  const invalid = createHarness({ ttsSettings: { dubVolume: "invalid" } }, true);
  await invalid.hooks.init();
  assert.equal(invalid.element("dubVolumeValue").textContent, "100%");
});

test("popup saves preserve HUD preferences, including changes while open", async () => {
  const h = createHarness({ settings: { mobileSubtitleBottomPct: 24.5, mobileTabTopPct: 67,
    hudMinimized: true } }, true);
  await h.hooks.init();
  h.element("subtitleScale").value = "1.1";
  await h.element("subtitleScale").dispatch("input");
  assert.equal(h.stored.settings.mobileSubtitleBottomPct, 24.5);
  assert.equal(h.stored.settings.mobileTabTopPct, 67);
  assert.equal(h.stored.settings.hudMinimized, true);
  h.changeStoredSettings({ mobileSubtitleBottomPct: 38.2, mobileTabTopPct: 80.4, hudMinimized: false });
  await h.element("subtitleScale").dispatch("change");
  assert.equal(h.stored.settings.mobileSubtitleBottomPct, 38.2);
  assert.equal(h.stored.settings.mobileTabTopPct, 80.4);
  assert.equal(h.stored.settings.hudMinimized, false);
});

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

test("translation level defaults to natural, persists simple, and restores on init", async () => {
  const h = createHarness({}, true);
  await h.hooks.init();
  assert.equal(h.element("translationLevel").value, "natural");
  h.element("translationLevel").value = "simple";
  await h.element("translationLevel").dispatch("change");
  assert.equal(h.stored.ttsSettings.translationLevel, "simple");

  const restored = createHarness({ ttsSettings: h.stored.ttsSettings }, true);
  await restored.hooks.init();
  assert.equal(restored.element("translationLevel").value, "simple");

  const invalid = createHarness({ ttsSettings: { translationLevel: "expert" } }, true);
  await invalid.hooks.init();
  assert.equal(invalid.element("translationLevel").value, "natural");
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

test("initialization and reset correct incompatible Arabic and English voice settings", async () => {
  const legacy = createHarness({
    settings: { targetLang: "ar" },
    ttsSettings: { azureVoice: "en-US-AndrewNeural" }
  }, true);
  await legacy.hooks.init();
  assert.equal(legacy.element("azureVoice").value, "ar-SA-HamedNeural");
  await legacy.element("resetBtn").dispatch("click");
  assert.equal(legacy.stored.ttsSettings.azureVoice, "ar-SA-HamedNeural");
  assert.equal(legacy.stored.ttsSettings.voicesByLang.ar, "ar-SA-HamedNeural");

  const saved = createHarness({
    settings: { targetLang: "ar" },
    ttsSettings: {
      azureVoice: "en-GB-SoniaNeural",
      voicesByLang: { ar: "en-US-AvaNeural", en: "ar-SA-HamedNeural", fr: "en-US-AvaNeural" }
    }
  }, true);
  await saved.hooks.init();
  assert.equal(saved.element("azureVoice").value, "ar-SA-HamedNeural");
  await saved.element("resetBtn").dispatch("click");
  assert.equal(saved.stored.ttsSettings.voicesByLang.ar, "ar-SA-HamedNeural");
  assert.equal(saved.stored.ttsSettings.voicesByLang.en, "en-US-AndrewNeural");
  assert.equal("fr" in saved.stored.ttsSettings.voicesByLang, false);

  saved.element("azureVoice").value = "en-US-AvaNeural";
  await saved.element("azureVoice").dispatch("change");
  await saved.element("resetBtn").dispatch("click");
  assert.equal(saved.stored.ttsSettings.azureVoice, "ar-SA-HamedNeural");
  assert.equal(saved.stored.ttsSettings.voicesByLang.ar, "ar-SA-HamedNeural");
});

test("initialization preserves compatible multilingual and custom voices", async () => {
  for (const voice of ["en-US-AndrewMultilingualNeural", "MyCustomVoice"]) {
    const h = createHarness({ settings: { targetLang: "ar" }, ttsSettings: { azureVoice: voice } }, true);
    await h.hooks.init();
    await h.element("resetBtn").dispatch("click");
    assert.equal(h.stored.ttsSettings.azureVoice, voice);
    assert.equal(h.stored.ttsSettings.voicesByLang.ar, voice);
  }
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

function findByLabel(element, label) {
  if (element["aria-label"] === label) return element;
  for (const child of element.children) {
    const found = findByLabel(child, label);
    if (found) return found;
  }
  return null;
}

function findById(element, id) {
  if (element.id === id) return element;
  for (const child of element.children) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

test("swap reverses audio and subtitles for every cached pass and persists them", async () => {
  const h = createHarness({
    settings: { targetLang: "ar", sourceLang: "en", numPlaybacks: 3, playbacks: [
      { audio: "target", subtitles: "target", speed: 1 },
      { audio: "source", subtitles: "both", speed: 0.75 },
      { audio: "target", subtitles: "off", speed: 1 },
      { audio: "target", subtitles: "target", speed: 1 }
    ] }
  }, true);
  await h.hooks.init();
  await h.element("swapLangsBtn").dispatch("click");
  assert.deepEqual(h.stored.settings.playbacks, [
    { audio: "source", subtitles: "source", speed: 1 },
    { audio: "target", subtitles: "both", speed: 0.75 },
    { audio: "source", subtitles: "off", speed: 1 }
  ]);
  h.element("numPlaybacks").value = "4";
  await h.element("numPlaybacks").dispatch("change");
  assert.deepEqual(h.stored.settings.playbacks[3], { audio: "source", subtitles: "source", speed: 1 });
});

test("subtitles-before-loop steppers step by one and clamp", async () => {
  const h = createHarness({ settings: { subtitlesPerLoop: 2 } }, true);
  await h.hooks.init();
  await h.element("subtitlesDecBtn").dispatch("click");
  assert.equal(h.stored.settings.subtitlesPerLoop, 1);
  await h.element("subtitlesDecBtn").dispatch("click");
  assert.equal(h.stored.settings.subtitlesPerLoop, 1);
  h.element("subtitlesPerLoop").value = "50";
  await h.element("subtitlesIncBtn").dispatch("click");
  assert.equal(h.stored.settings.subtitlesPerLoop, 50);
  assert.equal(h.element("subtitlesPerLoop").value, 50);
  h.element("subtitlesPerLoop").value = "49";
  await h.element("subtitlesIncBtn").dispatch("click");
  assert.equal(h.element("subtitlesPerLoop").value, 50);
});

test("per-playback speed steppers avoid float drift and clamp", async () => {
  const h = createHarness({ settings: { numPlaybacks: 1, playbacks: [
    { audio: "target", subtitles: "target", speed: 0.75 }
  ] } }, true);
  await h.hooks.init();
  const list = h.element("playback-list");
  await findByLabel(list, "Increase Playback 1 speed").dispatch("click");
  assert.equal(h.stored.settings.playbacks[0].speed, 0.8);
  await findByLabel(list, "Decrease Playback 1 speed").dispatch("click");
  assert.equal(h.stored.settings.playbacks[0].speed, 0.75);
  for (let i = 0; i < 12; i++) await findByLabel(list, "Decrease Playback 1 speed").dispatch("click");
  assert.equal(h.stored.settings.playbacks[0].speed, 0.25);
  for (let i = 0; i < 80; i++) await findByLabel(list, "Increase Playback 1 speed").dispatch("click");
  assert.equal(h.stored.settings.playbacks[0].speed, 4);
  const input = findById(list, "speed-0");
  assert.equal(input.max, "4.0");
  input.value = "3.5";
  await input.dispatch("input");
  assert.equal(h.stored.settings.playbacks[0].speed, 3.5);
  await input.dispatch("change");
  assert.equal(h.stored.settings.playbacks[0].speed, 3.5);
});

test("external playback changes refresh rows and survive a later settings save", async () => {
  const h = createHarness({ settings: { numPlaybacks: 2, playbacks: [
    { audio: "target", subtitles: "target", speed: 1 },
    { audio: "source", subtitles: "both", speed: 0.75 }
  ] } }, true);
  await h.hooks.init();
  const list = h.element("playback-list");
  h.changeStoredSettings({ numPlaybacks: 2, playbacks: [
    { audio: "target", subtitles: "target", speed: 3.25 },
    { audio: "source", subtitles: "both", speed: 4.5 }
  ] });
  assert.equal(findById(list, "speed-0").value, "3.25");
  assert.equal(findById(list, "speed-1").value, "4.00");
  h.element("subtitlesPerLoop").value = "4";
  await h.element("subtitlesPerLoop").dispatch("change");
  assert.deepEqual(h.stored.settings.playbacks.map(pb => pb.speed), [3.25, 4]);

  h.changeStoredSettings({ numPlaybacks: 1, playbacks: [
    { audio: "target", subtitles: "target", speed: 0.9 }
  ] });
  assert.equal(Number(h.element("numPlaybacks").value), 1);
  assert.equal(findById(list, "speed-0").value, "0.90");
  assert.equal(findById(list, "speed-1"), null);
  h.element("numPlaybacks").value = "2";
  await h.element("numPlaybacks").dispatch("change");
  assert.equal(h.stored.settings.playbacks[1].speed, 4);
});

test("popup preserves disabled passes and keeps one enabled when reducing the pass count", async () => {
  const playbacks = [
    { audio: "source", subtitles: "both", speed: 0.9, enabled: false },
    { audio: "target", subtitles: "off", speed: 1.25 }
  ];
  const h = createHarness({ settings: { numPlaybacks: 2, playbacks } }, true);
  await h.hooks.init();
  assert.ok(descendantText(h.element("playback-list")).includes("Playback 1 (Disabled)"));
  h.element("subtitlesPerLoop").value = "4";
  await h.element("subtitlesPerLoop").dispatch("change");
  assert.deepEqual(h.stored.settings.playbacks, playbacks);

  h.changeStoredSettings({ ...h.stored.settings, playbacks: [
    playbacks[0], { ...playbacks[1], speed: 1.5 }
  ] });
  assert.ok(descendantText(h.element("playback-list")).includes("Playback 1 (Disabled)"));
  h.element("numPlaybacks").value = "1";
  await h.element("numPlaybacks").dispatch("change");
  assert.deepEqual(h.stored.settings.playbacks[0], { audio: "source", subtitles: "both", speed: 0.9 });
});

test("external language swaps update an open popup's languages, voice, labels and later saves", async () => {
  const h = createHarness({
    settings: { targetLang: "ar", sourceLang: "en", numPlaybacks: 1, playbacks: [
      { audio: "target", subtitles: "both", speed: 3.25 }
    ] },
    ttsSettings: { voicesByLang: { ar: "ar-SA-ZariyahNeural", en: "en-US-AvaNeural" } }
  }, true);
  await h.hooks.init();
  h.sent.length = 0;
  h.changeStoredSettings({ targetLang: "en", sourceLang: "ar", numPlaybacks: 1, playbacks: [
    { audio: "source", subtitles: "both", speed: 3.25 }
  ] });
  assert.equal(h.element("targetLang").value, "en");
  assert.equal(h.element("sourceLang").value, "ar");
  assert.equal(h.element("azureVoice").value, "en-US-AvaNeural");
  let labels = descendantText(h.element("playback-list"));
  assert.ok(labels.includes("Target (en)"));
  assert.ok(labels.includes("Source (ar)"));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.sent.some(message => message.type === "YTLL_GET_VIDEO_STATUS" &&
    message.sourceLang === "ar" && message.targetLang === "en"));
  h.element("subtitlesPerLoop").value = "4";
  await h.element("subtitlesPerLoop").dispatch("change");
  assert.equal(h.stored.settings.targetLang, "en");
  assert.equal(h.stored.settings.sourceLang, "ar");
  assert.equal(h.stored.settings.playbacks[0].audio, "source");

  h.changeStoredSettings({ targetLang: "en", sourceLang: "fr", numPlaybacks: 1,
    playbacks: h.stored.settings.playbacks });
  labels = descendantText(h.element("playback-list"));
  assert.ok(labels.includes("Source (fr)"));
  assert.equal(h.element("azureVoice").value, "en-US-AvaNeural");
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

test("clearing video cache also clears persistent voice locks", async () => {
  const h = createHarness({ videoDubVoices: {
    "video1::ar": { voice: "ar-EG-SalmaNeural", updatedAt: Date.now() }
  } }, true);
  await h.hooks.init();
  await h.element("clearVideoCacheBtn").dispatch("click");
  assert.deepEqual(h.stored.videoDubVoices, {});
  assert.ok(h.sent.some(message => message.type === "YTLL_VIDEO_CACHE_CLEARED"));

  const noTab = createHarness({ videoDubVoices: {
    "video1::ar": { voice: "ar-EG-SalmaNeural", updatedAt: Date.now() }
  } }, true);
  await noTab.hooks.init();
  noTab.hooks.setTab(null);
  noTab.setQuery(async () => []);
  await noTab.element("clearVideoCacheBtn").dispatch("click");
  assert.deepEqual(noTab.stored.videoDubVoices, {});
  assert.equal(noTab.sent.some(message => message.type === "YTLL_VIDEO_CACHE_CLEARED"), false);
});

test("clearing audio cache notifies the active tab after storage is cleared", async () => {
  const h = createHarness();
  await h.element("clearTtsCacheBtn").dispatch("click");
  assert.deepEqual(h.sent.map(message => message.type), [
    "YTLL_TTS_CLEAR_CACHE", "YTLL_TTS_CACHE_CLEARED"
  ]);
  assert.equal(h.sent[1].id, 7);
});
