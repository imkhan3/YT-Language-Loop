const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function hudActions(root) {
  const actions = root.children.find(child => child.className === "ytll-actions");
  const popover = root.children.find(child => child.className === "ytll-mobile-popover");
  const secondary = popover.children.find(child => child.className === "ytll-mobile-secondary");
  return { children: [...actions.children, ...secondary.children] };
}

class PlayerElement {
  constructor() {
    this.children = [];
    this._textContent = "";
    this.listeners = {};
    this.isConnected = false;
    this.parentElement = null;
    this.style = {
      setProperty(name, value) { this[name] = value; },
      removeProperty(name) { delete this[name]; }
    };
    const classes = new Set();
    this.classList = {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); },
      toggle(name, force) {
        const enabled = force === undefined ? !classes.has(name) : force;
        if (enabled) classes.add(name); else classes.delete(name);
        return enabled;
      }
    };
  }
  appendChild(child) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    child.setConnected(this.isConnected);
    this.children.push(child);
  }
  insertBefore(child, reference) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    child.setConnected(this.isConnected);
    const index = this.children.indexOf(reference);
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
  }
  get lastChild() { return this.children.at(-1); }
  get textContent() { return this._textContent + this.children.map(child => child.textContent).join(""); }
  set textContent(value) {
    for (const child of this.children) {
      child.parentElement = null;
      child.setConnected(false);
    }
    this.children = [];
    this._textContent = value;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentElement = null;
    child.setConnected(false);
  }
  remove() { this.parentElement?.removeChild(this); }
  setConnected(connected) {
    this.isConnected = connected;
    for (const child of this.children) child.setConnected(connected);
  }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  setAttribute(name, value) { this[name] = value; }
  dispatch(type, props = {}) {
    return this.listeners[type]?.({ stopPropagation() {}, preventDefault() {}, ...props });
  }
  dispatchBubbling(type) {
    const event = {
      stopped: false,
      stopPropagation() { this.stopped = true; },
      preventDefault() {}
    };
    let node = this;
    let result;
    while (node && !event.stopped) {
      const currentResult = node.listeners[type]?.(event);
      if (currentResult !== undefined) result = currentResult;
      node = node.parentElement;
    }
    return result;
  }
  getBoundingClientRect() { return { height: 400 }; }
}

function createHarness(options = {}) {
  const updates = [];
  const cacheWrites = [];
  const cacheRequests = [];
  const pageRequests = [];
  const runtimeMessages = [];
  const storageWrites = [];
  const copied = [];
  const copyTimers = new Map();
  let selectedTextarea;
  let clipboardWriter = async text => { copied.push(text); };
  let clipboardFallbackOk = true;
  let openSettings = async () => ({ ok: true });
  let storageError = null;
  let storageWriteWait = async () => {};
  let mobile = Boolean(options.mobile);
  let messageListener;
  let storageListener;
  let translate = async () => ({ ok: true, translations: {} });
  let pageResult;
  let capabilities = async () => ({ audioTrackCount: 1, hasTargetAudio: false });
  let fetchCaptions;
  let fetchHumanCaptions = async () => ({ ok: false, reason: 'No human target caption track found.' });
  const timers = new Map();
  let timerId = 0;
  let intervalCallback;
  let cachedVideo;
  let windowMessageListener;
  let stored = {};
  const videoListeners = new Map();
  const emitVideo = type => {
    for (const listener of Array.from(videoListeners.get(type) || [])) listener();
  };
  let currentTime = 0;
  const audios = [];
  const video = {
    dataset: {},
    paused: true,
    muted: false,
    volume: 1,
    addEventListener(type, listener) {
      if (!videoListeners.has(type)) videoListeners.set(type, new Set());
      videoListeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { videoListeners.get(type)?.delete(listener); },
    get currentTime() { return currentTime; },
    set currentTime(value) {
      currentTime = value;
      queueMicrotask(() => emitVideo("seeked"));
    }
  };
  const window = {
    location: { href: "https://www.youtube.com/watch?v=video1" },
    addEventListener(type, listener) {
      if (type === "message") windowMessageListener = listener;
    },
    innerHeight: 600,
    matchMedia() { return { matches: mobile }; },
    postMessage(message) {
      pageRequests.push(message);
      if (message.action === "GET_CAPABILITIES") {
        Promise.resolve(capabilities(message.payload)).then(result => windowMessageListener({
          source: window,
          data: { source: "yt-lang-loop-page", id: message.id, result }
        }));
      } else if (message.action === "APPLY_PASS" && options.respondApply) {
        queueMicrotask(() => windowMessageListener({
          source: window,
          data: { source: "yt-lang-loop-page", id: message.id, result: {
            audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
            caps: { audioTrackCount: 1, hasTargetAudio: false }
          } }
        }));
      } else if (message.action === "FETCH_SOURCE_EVENTS" && fetchCaptions) {
        Promise.resolve(fetchCaptions(message.payload.langCode)).then(result => windowMessageListener({
          source: window,
          data: { source: "yt-lang-loop-page", id: message.id, result }
        }));
      } else if (message.action === "FETCH_HUMAN_TARGET_EVENTS") {
        Promise.resolve(fetchHumanCaptions(message.payload.langCode)).then(result => windowMessageListener({
          source: window,
          data: { source: "yt-lang-loop-page", id: message.id, result }
        }));
      } else if (message.action === "GENERATE_BILINGUAL_SRT") {
        queueMicrotask(() => windowMessageListener({
          source: window,
          data: { source: "yt-lang-loop-page", id: message.id,
            result: pageResult || { ok: false, reason: "No captions available" } }
        }));
      }
    }
  };
  if (options.pointer) window.PointerEvent = class {};
  const player = options.player ? new PlayerElement() : null;
  const documentElement = new PlayerElement();
  documentElement.isConnected = true;
  if (player) player.isConnected = true;
  const document = {
    readyState: "loading",
    head: { appendChild() {} },
    documentElement,
    createElement(tag) {
      const element = options.player ? new PlayerElement() : {};
      if (tag === "textarea") element.select = () => { selectedTextarea = element; };
      return element;
    },
    createElementNS(namespace, tag) {
      const element = new PlayerElement();
      element.tagName = tag;
      element.namespaceURI = namespace;
      return element;
    },
    execCommand(command) {
      if (command !== "copy" || !clipboardFallbackOk) return false;
      copied.push(selectedTextarea.value);
      return true;
    },
    addEventListener() {},
    getElementById(id) { return id === "movie_player" ? player : null; },
    querySelector() { return video; },
    querySelectorAll(selector) {
      const found = [];
      const visit = element => {
        if (!element) return;
        if (`#${element.id}` === selector) found.push(element);
        element.children.forEach(visit);
      };
      visit(documentElement);
      visit(player);
      return found;
    }
  };
  const browser = {
    runtime: {
      getURL: value => value,
      onMessage: { addListener(listener) { messageListener = listener; } },
      async sendMessage(message) {
        if (message.type === "YTLL_OPEN_SETTINGS") {
          runtimeMessages.push(message);
          return openSettings();
        }
        if (message.type === "YTLL_TRANSCRIPT_UPDATED") updates.push(message);
        if (message.type === "YTLL_TRANSLATE_BATCH") return translate(message);
        if (message.type === "YTLL_VIDEO_CACHE_PUT") cacheWrites.push(message);
        if (message.type === "YTLL_VIDEO_CACHE_GET" || message.type === "YTLL_VIDEO_CACHE_DELETE") {
          cacheRequests.push(message);
        }
        if (message.type === "YTLL_VIDEO_CACHE_GET" && cachedVideo) return cachedVideo;
        return { ok: true };
      }
    },
    storage: {
      local: {
        async get() { return stored; },
        async set(value) {
          if (storageError) throw storageError;
          storageWrites.push(structuredClone(value));
          await storageWriteWait(value);
        }
      },
      onChanged: { addListener(listener) { storageListener = listener; } }
    }
  };
  const context = {
    Audio: class {
      constructor() {
        this.listeners = new Map();
        this.paused = true;
        this.src = "";
        this.currentSrc = "";
        this.currentTime = 0;
        this.duration = 1;
        this.readyState = 0;
        audios.push(this);
      }
      pause() { this.paused = true; }
      play() { this.paused = false; return Promise.resolve(); }
      load() {
        this.currentSrc = this.src;
        this.readyState = 1;
        for (const listener of this.listeners.get("loadedmetadata") || []) listener();
      }
      addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(listener);
      }
      removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
      removeAttribute(name) { if (name === "src") this.src = ""; }
    },
    URL,
    browser,
    document,
    window,
    navigator: { clipboard: { writeText: text => clipboardWriter(text) } },
    console,
    structuredClone,
    btoa: text => Buffer.from(text, "binary").toString("base64"),
    setTimeout(callback, delay) {
      const id = ++timerId;
      if (delay === 600) queueMicrotask(callback);
      if (delay === 20000) timers.set(id, callback);
      if (delay === 1500) copyTimers.set(id, callback);
      return id;
    },
    clearTimeout(id) { timers.delete(id); copyTimers.delete(id); },
    setInterval(callback) { intervalCallback = callback; return 1; },
    clearInterval() { intervalCallback = null; }
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "content.js"), "utf8")
    .replace(/\}\)\(\);\s*$/, `
      globalThis.testHooks = {
        seed(videoId, newCues, blockSize = 5) {
          currentVideoId = videoId;
          verifiedCaps = ${options.unresolvedCaps ? "null" : `{ videoId, sourceLang: settings.sourceLang, targetLang: settings.targetLang,
            caps: { audioTrackCount: 1, hasTargetAudio: false } }`};
          cues = newCues;
          settings.enabled = false;
          settings.subtitlesPerLoop = blockSize;
          videoCacheSuppressed = true;
          usingSrt = false;
          usingGeneratedSrt = false;
          rebuildBlocksAndSync();
          if (!${Boolean(options.checkHumanCaptions)}) humanTargetCheck = {
            videoId, cues, sourceLang: settings.sourceLang, targetLang: settings.targetLang, done: true
          };
        },
        enableTranslation() {
          settings.enabled = true;
          ttsSettings.geminiApiKey = "test-key";
          scheduleTranslationBatches();
        },
        setTranslationKey(key) { ttsSettings.geminiApiKey = key; },
        setVerifiedCaps(caps) {
          verifiedCaps = { videoId: currentVideoId, sourceLang: settings.sourceLang, targetLang: settings.targetLang, caps };
        },
        setBlock(index) { currentBlockIdx = index; },
        setPass(index) { currentPassIdx = index; },
        setPlaybacks(playbacks) { settings.playbacks = playbacks; },
        disableLoop() { loopActive = false; },
        setDubEnabled() { ttsSettings.dubMode = "force"; ttsSettings.azureKey = "key"; },
        setOverflowBehavior(value) { ttsSettings.overflowBehavior = value; },
        finishDubForBoost() {
          finishedDubCueKey = activeDubGroup.key;
          dubAudio.paused = true;
        },
        prepareDub() {
          settings.enabled = true;
          settings.playbacks[0] = { audio: "target", subtitles: "target", speed: 1 };
          ttsSettings.dubMode = "force";
          ttsSettings.azureKey = "key";
        },
        playPhrase(audioTime) {
          activeDubGroup = buildDubPhraseGroups(blocks[0])[0];
          dubAudio.paused = false;
          dubAudio.ended = false;
          dubAudio.duration = 2;
          dubAudio.currentTime = audioTime;
        },
        setVideoMetadata(title, channel) { videoMetadata = { title, channel }; },
        addDubAudio(index) {
          const cue = cues[index];
          dubAudioUrls.set(makeDubCueKey(cue, index, cueTargetText(cue)), "blob:cue" + index);
        },
        syncDubPlayback,
        setEnabled(enabled) { settings.enabled = enabled; },
        allowCache() { videoCacheSuppressed = false; },
        fetchCaptions(maxAttempts) {
          return fetchSingleLanguageCaptions(currentVideoId, captionGenerationRequest, maxAttempts);
        },
        captionError() { return captionLoadError; },
        saveCache() {
          videoCacheSuppressed = false;
          return saveVideoCache();
        },
        initForCurrentVideo, loadSettings,
        scheduleTranslationBatches, ensureDubPrefetchForCurrentBlock,
        failedBatches() { return Array.from(translationFailedBatches); },
        showDubFeedback,
        reloadGeneratedCaptions,
        reloadCaptionsForCurrentVideo,
        parseSrt, parseSubtitles, segmentRawEvents, renderCustomSubtitle,
        stripNonSpeechAnnotations, cleanCaptionText, cueTargetText, makeDubCueKey,
        ensureHudMounted, attachVideoListeners, applyPassSettings,
        statusText() { return hud.statusText?.textContent; },
        setBothSubtitles() { settings.playbacks[0].subtitles = "both"; },
        subtitleText() { return [hud.subtitleSourceLine.textContent, hud.subtitleTargetLine.textContent]; },
        settingsSnapshot() { return structuredClone(settings); },
        navigationState() { return { block: currentBlockIdx, pass: currentPassIdx }; },
        setLanguages(source, target) { settings.sourceLang = source; settings.targetLang = target; },
        loadManualSrt(raw, cueList) {
          usingSrt = true; usingGeneratedSrt = false; srtRawText = raw;
          cues = cueList || parseSrt(raw);
        },
        currentCues() { return structuredClone(cues); },
        setOverlay(overlay, source, target) {
          hud.subtitleOverlay = overlay;
          hud.subtitleSourceLine = source;
          hud.subtitleTargetLine = target;
          settings.enabled = true;
          settings.playbacks[0].subtitles = "both";
        },
        skipCaptionGeneration() { generatedCueAttemptVideoId = currentVideoId; }
      };
    })();`);
  vm.runInNewContext(source, context);
  return {
    hooks: context.testHooks,
    message: message => messageListener(message),
    updates,
    cacheWrites,
    cacheRequests,
    pageRequests,
    runtimeMessages,
    storageWrites,
    copied,
    audios,
    video,
    emitVideo,
    window,
    player,
    documentElement,
    runTicker() { assert.ok(intervalCallback); intervalCallback(); },
    createElement() { return new PlayerElement(); },
    queryAll(selector) { return document.querySelectorAll(selector); },
    setMobile(value) { mobile = value; },
    capture(payload) {
      return windowMessageListener({ source: window, data: {
        source: "yt-lang-loop-page", type: "TIMEDTEXT_CAPTURED", payload
      } });
    },
    setTranslate(fn) { translate = fn; },
    setCapabilities(fn) { capabilities = fn; },
    setOpenSettings(fn) { openSettings = fn; },
    setStorageError(error) { storageError = error; },
    setStorageWriteWait(fn) { storageWriteWait = fn; },
    setPageResult(result) { pageResult = result; },
    setFetchCaptions(fn) { fetchCaptions = fn; },
    setFetchHumanCaptions(fn) { fetchHumanCaptions = fn; },
    runRetryTimers() {
      const pending = Array.from(timers.values());
      timers.clear();
      pending.forEach(callback => callback());
    },
    retryTimerCount() { return timers.size; },
    setClipboardWriter(fn) { clipboardWriter = fn; },
    setClipboardFallbackOk(value) { clipboardFallbackOk = value; },
    runCopyTimers() {
      const pending = Array.from(copyTimers.values());
      copyTimers.clear();
      pending.forEach(callback => callback());
    },
    setCachedVideo(value) { cachedVideo = value; },
    changeSettings(value) { storageListener({ settings: { newValue: value } }, "local"); },
    changeTts(value) { storageListener({ ttsSettings: { newValue: value } }, "local"); },
    setStored(value) { stored = value; }
  };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const sampleCues = [
  { start: 0, end: 2, sourceText: "first", targetText: "one" },
  { start: 2, end: 4, sourceText: "second", targetText: "" },
  { start: 4, end: 6, sourceText: "third", targetText: "  " }
];

test("SRT assigns RTL source and target cues by script independent of order", () => {
  const h = createHarness();
  const srt = (first, second) => `1
00:00:00,000 --> 00:00:02,000
${first}

2
00:00:00,000 --> 00:00:02,000
${second}`;
  h.hooks.setLanguages("ar", "en");
  for (const [first, second] of [["مرحبا", "Hello"], ["Hello", "مرحبا"]]) {
    const [cue] = h.hooks.parseSrt(srt(first, second));
    assert.equal(cue.sourceText, "مرحبا");
    assert.equal(cue.targetText, "Hello");
  }
  const [unpaired] = h.hooks.parseSrt(srt("Hello", "Welcome"));
  assert.equal(unpaired.sourceText, "");
  assert.equal(unpaired.targetText, "Hello\nWelcome");
  h.hooks.setLanguages("en", "ar");
  assert.equal(h.hooks.parseSrt(srt("مرحبا", "Hello"))[0].targetText, "مرحبا");
  assert.equal(h.hooks.parseSrt(srt("Hello", "Welcome"))[0].targetText, "Welcome");
  for (const [source, target] of [["ar", "he"], ["en", "fr"]]) {
    h.hooks.setLanguages(source, target);
    const [cue] = h.hooks.parseSrt(srt("مرحبا", "Hello"));
    assert.equal(cue.sourceText, "مرحبا");
    assert.equal(cue.targetText, "Hello");
  }
  h.hooks.setLanguages("ar-SA", "en-US");
  assert.equal(h.hooks.parseSrt(srt("Hello", "مرحبا"))[0].sourceText, "مرحبا");
});

test("SRT splits single-cue bilingual lines, keeps wrapped single-language cues, and tolerates formatting", () => {
  const h = createHarness();
  const one = text => `1\n00:00:00,000 --> 00:00:02,000\n${text}`;
  for (const [source, target] of [["ar", "en"], ["en", "ar"]]) {
    h.hooks.setLanguages(source, target);
    for (const text of ["مرحبا\nHello", "Hello\nمرحبا"]) {
      const [cue] = h.hooks.parseSrt(one(text));
      assert.equal(cue[source === "ar" ? "sourceText" : "targetText"], "مرحبا");
      assert.equal(cue[source === "ar" ? "targetText" : "sourceText"], "Hello");
    }
  }
  h.hooks.setLanguages("en", "ar");
  let [cue] = h.hooks.parseSrt(one("Hello\nworld"));
  assert.equal(cue.sourceText, "Hello\nworld");
  assert.equal(cue.targetText, "");
  h.hooks.setLanguages("ar", "en");
  [cue] = h.hooks.parseSrt(one("مرحبا\nبكم"));
  assert.equal(cue.sourceText, "مرحبا\nبكم");
  assert.equal(cue.targetText, "");

  const messy = "\uFEFF\u200F1\u200E\n0:00:01,5 --> 0:00:03.25 align:start position:0%\nمرحبا\nHello\n\n" +
    "00:00:04,000  -->  00:00:05,000\nمرحبا\nHello";
  const parsed = h.hooks.parseSrt(messy);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].start, 1.5);
  assert.equal(parsed[0].end, 3.25);
  assert.equal(parsed[1].sourceText, "مرحبا");
});

test("SRT pairs opposite-script cues with slightly offset timestamps", () => {
  const h = createHarness();
  const srt = `1\n00:00:00,000 --> 00:00:02,000\nمرحبا\n\n2\n00:00:00,150 --> 00:00:02,150\nHello`;
  for (const [source, target] of [["ar", "en"], ["en", "ar"]]) {
    h.hooks.setLanguages(source, target);
    const cues = h.hooks.parseSrt(srt);
    assert.equal(cues.length, 1);
    assert.equal(cues[0].sourceText, source === "ar" ? "مرحبا" : "Hello");
    assert.equal(cues[0].targetText, source === "ar" ? "Hello" : "مرحبا");
  }
  const overlap = `1\n00:00:00,000 --> 00:00:04,000\nمرحبا\n\n2\n00:00:01,000 --> 00:00:03,500\nHello`;
  assert.equal(h.hooks.parseSrt(overlap).length, 1);
});

test("language swap re-parses raw SRT or flips legacy saved cues", () => {
  const raw = "1\n00:00:00,000 --> 00:00:02,000\nمرحبا\nHello";
  const h = createHarness();
  h.hooks.setLanguages("ar", "en");
  h.hooks.loadManualSrt(raw);
  assert.equal(h.hooks.currentCues()[0].sourceText, "مرحبا");
  h.changeSettings({ ...h.hooks.settingsSnapshot(), sourceLang: "en", targetLang: "ar" });
  assert.equal(h.hooks.currentCues()[0].sourceText, "Hello");
  assert.equal(h.hooks.currentCues()[0].targetText, "مرحبا");

  const legacy = createHarness();
  legacy.hooks.setLanguages("ar", "en");
  legacy.hooks.loadManualSrt("", [{ start: 0, end: 2, sourceText: "مرحبا", targetText: "Hello" }]);
  legacy.changeSettings({ ...legacy.hooks.settingsSnapshot(), sourceLang: "en", targetLang: "ar" });
  assert.equal(legacy.hooks.currentCues()[0].sourceText, "Hello");
  assert.equal(legacy.hooks.currentCues()[0].targetText, "مرحبا");
});

test("Arabic clause punctuation splits cues at both duration thresholds", () => {
  const h = createHarness();
  for (const punctuation of ["،", "؛"]) {
    for (const lastDuration of [3000, 8000]) {
      const events = [
        { tStartMs: 0, dDurationMs: 3000, segs: [{ utf8: "واحد" }] },
        { tStartMs: 3000, dDurationMs: 3000, segs: [{ utf8: `اثنان${punctuation}` }] },
        { tStartMs: 6000, dDurationMs: lastDuration, segs: [{ utf8: "ثلاثة" }] }
      ];
      const segments = h.hooks.segmentRawEvents(events);
      assert.equal(segments.length, 2);
      assert.equal(segments[0].sourceText, `واحد اثنان${punctuation}`);
      assert.equal(segments[1].sourceText, "ثلاثة");
    }
  }
});

test("subtitle overlay sets direction on both lines", () => {
  const h = createHarness();
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "مرحبا", targetText: "Hello" }]);
  h.hooks.setLanguages("ar-SA", "en-US");
  const overlay = {}, source = {}, target = {};
  h.hooks.setOverlay(overlay, source, target);
  h.hooks.renderCustomSubtitle();
  assert.equal(source.dir, "rtl");
  assert.equal(target.dir, "ltr");
  assert.equal(source.textContent, "مرحبا");
  assert.equal(target.textContent, "Hello");
  h.hooks.setLanguages("en", "ar");
  h.hooks.renderCustomSubtitle();
  assert.equal(source.dir, "ltr");
  assert.equal(target.dir, "rtl");
});

test("pass progress follows the ticker and immediately updates after changing block size", () => {
  const h = createHarness({ player: true });
  const cues = Array.from({ length: 5 }, (_, i) => ({
    start: i * 2, end: (i + 1) * 2, sourceText: `source ${i}`, targetText: `target ${i}`
  }));
  h.hooks.seed("video1", cues);
  h.changeSettings({ ...h.hooks.settingsSnapshot(), enabled: true });
  const root = h.queryAll("#yt-lang-loop-hud")[0];
  const track = root.children.find(child => child.className === "ytll-pass-progress");
  assert.ok(track);
  assert.equal(track.hidden, false);
  const fill = track.children[0];
  assert.equal(fill.className, "ytll-pass-progress-fill");
  assert.equal(fill.style.width, "0%");
  assert.equal(track.children.length - 1, 4);

  h.video.currentTime = 1;
  h.runTicker();
  assert.equal(fill.style.width, "10%");
  assert.equal(root.style["--ytll-pass-progress"], "10%");

  h.changeSettings({ ...h.hooks.settingsSnapshot(), subtitlesPerLoop: 2 });
  assert.equal(fill.style.width, "25.2%");
  assert.equal(root.style["--ytll-pass-progress"], "25.2%");
  assert.equal(track.children.length - 1, 1);
  assert.equal(track.children[1].style.left, "50.25%");

  cues[1].start = 2.5;
  h.runTicker();
  assert.equal(track.children[1].style.left, "62.81%");

  h.hooks.disableLoop();
  h.changeSettings({ ...h.hooks.settingsSnapshot(), subtitleScale: 1.1 });
  assert.equal(track.hidden, true);
  assert.equal(fill.style.width, "0%");

  h.changeSettings({ ...h.hooks.settingsSnapshot(), enabled: false });
  assert.equal(track.hidden, true);
  assert.equal(fill.style.width, "0%");
  assert.equal(root.style["--ytll-pass-progress"], "0%");
});

test("pass progress uses the playable video end and clamps outside the block", () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 10, sourceText: "hello", targetText: "مرحبا" }]);
  h.video.duration = 8;
  h.changeSettings({ ...h.hooks.settingsSnapshot(), enabled: true });
  const root = h.queryAll("#yt-lang-loop-hud")[0];
  const track = root.children.find(child => child.className === "ytll-pass-progress");

  h.video.currentTime = 3.775;
  h.runTicker();
  assert.equal(track.children[0].style.width, "50%");
  assert.equal(root.style["--ytll-pass-progress"], "50%");
  h.video.currentTime = 9;
  h.runTicker();
  assert.equal(track.children[0].style.width, "100%");
});

test("pass toggles persist configurations, skip disabled passes, and lock the final pass", async () => {
  for (const mobile of [false, true]) {
    const h = createHarness({ player: true, mobile, respondApply: true });
    const playbacks = [
      { audio: "source", subtitles: "both", speed: 0.9 },
      { audio: "target", subtitles: "source", speed: 0.75 },
      { audio: "target", subtitles: "off", speed: 1.25 }
    ];
    h.hooks.seed("video1", [
      { start: 0, end: 2, sourceText: "first", targetText: "one" },
      { start: 6, end: 8, sourceText: "second", targetText: "two" }
    ], 1);
    h.changeSettings({ ...h.hooks.settingsSnapshot(), enabled: true, playbacks, numPlaybacks: 3 });
    await new Promise(resolve => setImmediate(resolve));
    const root = h.queryAll("#yt-lang-loop-hud")[0];
    const info = mobile
      ? root.children.find(child => child.className === "ytll-mobile-popover").children[0]
      : root.children.find(child => child.className === "ytll-info");
    const bar = info.children.find(child => child.className === "ytll-passes");
    const checkbox = index => bar.children[index].children[0];
    const toggle = async (index, checked) => {
      const input = checkbox(index);
      input.checked = checked;
      input.dispatch("change");
      await new Promise(resolve => setImmediate(resolve));
    };
    const click = async title => {
      hudActions(root).children.find(child => child.title === title).dispatch("click");
      await new Promise(resolve => setImmediate(resolve));
    };
    assert.equal(bar.children.length, 3);
    assert.ok(bar.children.every(pill => pill.children[0].checked));
    h.video.currentTime = 1;
    await toggle(0, false);
    assert.deepEqual(plain(h.hooks.navigationState()), { block: 0, pass: 1 });
    assert.equal(h.video.currentTime, 0);
    assert.match(h.hooks.statusText(), /Pass 2 \(1\/2\)/);
    assert.deepEqual(h.storageWrites.at(-1).settings.playbacks[0], { ...playbacks[0], enabled: false });

    await click("Next pass");
    assert.deepEqual(plain(h.hooks.navigationState()), { block: 0, pass: 2 });
    await click("Next pass");
    assert.deepEqual(plain(h.hooks.navigationState()), { block: 1, pass: 1 });
    await click("Previous pass");
    assert.deepEqual(plain(h.hooks.navigationState()), { block: 0, pass: 2 });
    await toggle(2, false);
    assert.deepEqual(plain(h.hooks.navigationState()), { block: 0, pass: 1 });
    assert.equal(checkbox(1).disabled, true);
    const writes = h.storageWrites.length;
    await toggle(1, false);
    assert.equal(checkbox(1).checked, true);
    assert.equal(h.storageWrites.length, writes);

    await toggle(0, true);
    const saved = h.storageWrites.at(-1).settings;
    assert.equal(saved.numPlaybacks, 3);
    assert.deepEqual(saved.playbacks[0], playbacks[0]);
    assert.equal("enabled" in saved.playbacks[0], false);
    assert.equal(checkbox(1).disabled, false);
    await click("Previous pass");
    assert.deepEqual(plain(h.hooks.navigationState()), { block: 0, pass: 0 });
  }
});

test("external pass changes select an enabled pass and recover from all-disabled settings", async () => {
  const h = createHarness({ player: true, respondApply: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  const playbacks = [
    { audio: "source", subtitles: "both", speed: 0.9, enabled: false },
    { audio: "target", subtitles: "off", speed: 1.25 }
  ];
  h.changeSettings({ ...h.hooks.settingsSnapshot(), enabled: true, numPlaybacks: 2, playbacks });
  assert.equal(h.hooks.navigationState().pass, 1);
  const root = h.queryAll("#yt-lang-loop-hud")[0];
  const bar = root.children.find(child => child.className === "ytll-info").children
    .find(child => child.className === "ytll-passes");
  h.changeSettings({ ...h.hooks.settingsSnapshot(), playbacks: [
    playbacks[0], { ...playbacks[1], enabled: false }
  ] });
  assert.equal(h.hooks.navigationState().pass, 0);
  assert.equal(bar.children[0].children[0].checked, true);
  assert.equal(bar.children[0].children[0].disabled, true);
  const second = bar.children[1].children[0];
  second.checked = true;
  second.dispatch("change");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.storageWrites.at(-1).settings.playbacks.every(pass => pass.enabled !== false));
});

test("HUD Copy copies the active bilingual cue on desktop and mobile without bubbling", async () => {
  for (const mobile of [false, true]) {
    const h = createHarness({ player: true, mobile });
    h.hooks.seed("video1", [
      { start: 0, end: 1, sourceText: " source ", targetText: " target " }
    ]);
    h.hooks.setEnabled(true);
    const root = h.queryAll("#yt-lang-loop-hud")[0];
    const actions = hudActions(root);
    const copy = actions.children.find(child => child.title === "Copy current and previous bilingual subtitle");
    const icon = copy.children[0];
    assert.equal(icon.tagName, "svg");
    let bubbled = 0;
    root.addEventListener("click", () => { bubbled++; });
    await copy.dispatchBubbling("click");
    assert.deepEqual(h.copied, ["target\nsource"]);
    assert.equal(copy.textContent, "Copied!");
    assert.equal(copy.children[0], icon);
    assert.equal(copy.classList.contains("ytll-copy-ok"), true);
    assert.equal(copy.classList.contains("ytll-copy-fail"), false);
    assert.equal(copy["aria-label"], "Copied!");
    assert.equal(bubbled, 0);
    assert.equal(copy.className, undefined);
    h.runCopyTimers();
    assert.equal(copy.textContent, "Copy");
    assert.equal(copy.classList.contains("ytll-copy-ok"), false);
    assert.equal(copy["aria-label"], copy.title);
  }
});

test("HUD Copy includes the previous cue and handles short gaps and empty text", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [
    { start: 0, end: 1, sourceText: " first ", targetText: " one " },
    { start: 2, end: 3, sourceText: " second ", targetText: " two " }
  ]);
  const root = h.queryAll("#yt-lang-loop-hud")[0];
  const copy = root.children.find(child => child.className === "ytll-actions")
    .children.find(child => child.title === "Copy current and previous bilingual subtitle");

  await copy.dispatch("click");
  assert.deepEqual(h.copied, ["one\nfirst"]);
  h.video.currentTime = 1.5;
  await copy.dispatch("click");
  assert.equal(h.copied.at(-1), "one\nfirst");
  h.video.currentTime = 2.5;
  await copy.dispatch("click");
  assert.equal(h.copied.at(-1), "one\nfirst\n\ntwo\nsecond");
  h.video.currentTime = 5.5;
  await copy.dispatch("click");
  assert.equal(h.copied.at(-1), "one\nfirst\n\ntwo\nsecond");
  assert.equal(h.copied.length, 4);
  h.video.currentTime = 5.501;
  await copy.dispatch("click");
  assert.equal(copy.textContent, "No sub");
  assert.equal(copy.classList.contains("ytll-copy-fail"), true);
  assert.equal(copy["aria-label"], "No sub");
  assert.equal(h.copied.length, 4);
  h.video.currentTime = -0.1;
  await copy.dispatch("click");
  assert.equal(copy.textContent, "No sub");
  assert.equal(h.copied.length, 4);

  h.hooks.seed("video1", [
    { start: 0, end: 1, sourceText: " ", targetText: "" },
    { start: 2, end: 3, sourceText: " source ", targetText: " target " }
  ]);
  h.video.currentTime = 2;
  await copy.dispatch("click");
  assert.equal(h.copied.at(-1), "target\nsource");
  h.hooks.seed("video1", [
    { start: 0, end: 1, sourceText: "", targetText: " " },
    { start: 2, end: 3, sourceText: "", targetText: "" }
  ]);
  await copy.dispatch("click");
  assert.equal(copy.textContent, "No sub");
  assert.equal(h.copied.length, 5);
});

test("HUD Copy follows the active phrase cue rather than the video clock", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [
    { start: 0, end: 1, sourceText: "first", targetText: "one" },
    { start: 1, end: 2, sourceText: "second", targetText: "two" }
  ]);
  h.hooks.prepareDub();
  h.hooks.playPhrase(1.9);
  h.video.currentTime = 0.1;
  const root = h.queryAll("#yt-lang-loop-hud")[0];
  const copy = root.children.find(child => child.className === "ytll-actions")
    .children.find(child => child.title === "Copy current and previous bilingual subtitle");
  await copy.dispatch("click");
  assert.deepEqual(h.copied, ["one\nfirst\n\ntwo\nsecond"]);
});

test("HUD Copy reports empty cues and uses a fallback when clipboard access fails", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [{ start: 0, end: 1, sourceText: "", targetText: "" }]);
  const root = h.queryAll("#yt-lang-loop-hud")[0];
  const copy = root.children.find(child => child.className === "ytll-actions")
    .children.find(child => child.title === "Copy current and previous bilingual subtitle");
  await copy.dispatch("click");
  assert.equal(copy.textContent, "No sub");
  h.video.currentTime = 5;
  await copy.dispatch("click");
  assert.equal(copy.textContent, "No sub");
  assert.deepEqual(h.copied, []);
  h.hooks.seed("video1", [{ start: 0, end: 1, sourceText: "source only", targetText: "" }]);
  h.video.currentTime = 0;
  h.setClipboardWriter(async () => { throw new Error("Document is not focused"); });
  await copy.dispatch("click");
  assert.equal(copy.textContent, "Copied!");
  assert.deepEqual(h.copied, ["source only"]);
  h.setClipboardFallbackOk(false);
  await copy.dispatch("click");
  assert.equal(copy.textContent, "Copy failed");
  assert.equal(copy.classList.contains("ytll-copy-ok"), false);
  assert.equal(copy.classList.contains("ytll-copy-fail"), true);
  assert.equal(copy["aria-label"], "Copy failed");
  h.runCopyTimers();
  assert.equal(copy.textContent, "Copy");
  assert.equal(copy.classList.contains("ytll-copy-fail"), false);
  assert.equal(copy["aria-label"], copy.title);
});

test("HUD Copy ignores stale clipboard completions after another click", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [{ start: 0, end: 1, sourceText: "first", targetText: "" }]);
  const root = h.queryAll("#yt-lang-loop-hud")[0];
  const copy = root.children.find(child => child.className === "ytll-actions")
    .children.find(child => child.title === "Copy current and previous bilingual subtitle");
  let finish;
  h.setClipboardWriter(() => new Promise(resolve => { finish = resolve; }));
  const pending = copy.dispatch("click");
  h.video.currentTime = 5;
  await copy.dispatch("click");
  assert.equal(copy.textContent, "No sub");
  finish();
  await pending;
  assert.equal(copy.textContent, "No sub");
  assert.equal(copy.classList.contains("ytll-copy-fail"), true);
  h.video.currentTime = 0;
  const retry = copy.dispatch("click");
  assert.equal(copy.classList.contains("ytll-copy-fail"), false);
  finish();
  await retry;
  assert.equal(copy.classList.contains("ytll-copy-ok"), true);
  h.runCopyTimers();
  assert.equal(copy.textContent, "Copy");
});

test("layout-only settings update subtitle scale and mobile positions without restarting playback", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.ensureHudMounted();
  const overlay = h.player.children.find(child => child.id === "yt-lang-loop-subtitle");
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  h.changeSettings({ ...h.hooks.settingsSnapshot(), subtitleScale: 1.35,
    mobileSubtitleBottomPct: 28, mobileTabTopPct: 71 });
  assert.equal(overlay.style["--ytll-sub-scale"], "1.35");
  assert.equal(overlay.style.bottom, "28%");
  assert.equal(root.style.top, "71%");
  assert.equal(root.style["--ytll-mobile-top"], "71vh");
  assert.equal(h.pageRequests.filter(request => request.action === "APPLY_PASS").length, 0);
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).cues.length, 1);
  h.changeSettings({ ...h.hooks.settingsSnapshot(), subtitleScale: 4, mobileSubtitleBottomPct: -10,
    mobileTabTopPct: 100 });
  assert.equal(overlay.style["--ytll-sub-scale"], "1.5");
  assert.equal(overlay.style.bottom, "4%");
  assert.equal(root.style.top, "88%");

  h.setMobile(false);
  h.hooks.ensureHudMounted();
  h.hooks.renderCustomSubtitle();
  assert.equal(overlay.style.bottom, "4%");
  assert.equal(root.style.top, undefined);
  assert.equal(root.style["--ytll-mobile-top"], undefined);
  assert.equal(overlay.style["--ytll-sub-scale"], "1.5");
  h.changeSettings({ ...h.hooks.settingsSnapshot(), mobileSubtitleBottomPct: 33 });
  assert.equal(overlay.style.bottom, "33%");
});

test("desktop minimize button persists its state and updates accessible controls", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.ensureHudMounted();
  const root = h.player.children.find(child => child.id === "yt-lang-loop-hud");
  const button = root.children.find(child => child.className === "ytll-minimize-btn");
  assert.equal(button.textContent, "−");
  assert.equal(button["aria-expanded"], "true");
  await button.dispatch("click");
  assert.equal(root.classList.contains("ytll-minimized"), true);
  assert.equal(button.textContent, "+");
  assert.equal(button.title, "Expand loop controls");
  assert.equal(button["aria-label"], "Expand loop controls");
  assert.equal(button["aria-expanded"], "false");
  assert.equal(h.storageWrites.at(-1).settings.hudMinimized, true);
  await button.dispatch("click");
  assert.equal(root.classList.contains("ytll-minimized"), false);
  assert.equal(button.textContent, "−");
  assert.equal(button["aria-expanded"], "true");
  assert.equal(h.storageWrites.at(-1).settings.hudMinimized, false);
  assert.equal(h.pageRequests.filter(request => request.action === "APPLY_PASS").length, 0);
});

test("external minimize changes update the HUD without resetting captions or playback", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.ensureHudMounted();
  const root = h.player.children.find(child => child.id === "yt-lang-loop-hud");
  const button = root.children.find(child => child.className === "ytll-minimize-btn");
  h.changeSettings({ ...h.hooks.settingsSnapshot(), hudMinimized: true });
  assert.equal(root.classList.contains("ytll-minimized"), true);
  assert.equal(button.textContent, "+");
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).cues.length, 1);
  assert.equal(h.pageRequests.filter(request => request.action === "APPLY_PASS").length, 0);
});

test("saved minimize state is applied when the HUD is first mounted", async () => {
  const h = createHarness({ player: true });
  h.setStored({ settings: { hudMinimized: true } });
  await h.hooks.loadSettings();
  h.hooks.ensureHudMounted();
  const root = h.player.children.find(child => child.id === "yt-lang-loop-hud");
  assert.equal(root.classList.contains("ytll-minimized"), true);
  assert.equal(root.children.find(child => child.className === "ytll-minimize-btn").textContent, "+");
});

test("mobile Settings button opens settings and reports failures", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.ensureHudMounted();
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const actions = hudActions(root);
  const button = actions.children.find(child => child.title === "Open full extension settings");
  assert.equal(button.className, "ytll-mobile-only");
  await button.dispatch("click");
  assert.deepEqual(plain(h.runtimeMessages), [{ type: "YTLL_OPEN_SETTINGS" }]);
  h.setOpenSettings(async () => ({ ok: false, reason: "Cannot open settings tab" }));
  await button.dispatch("click");
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).dubError,
    "AI Dub: Cannot open settings tab");
  h.setOpenSettings(async () => { throw new Error("Extension disconnected"); });
  await button.dispatch("click");
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).dubError,
    "AI Dub: Extension disconnected");
});

test("minimize persistence errors are shown to the user", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.setStorageError(new Error("Storage unavailable"));
  const root = h.player.children.find(child => child.id === "yt-lang-loop-hud");
  await root.children.find(child => child.className === "ytll-minimize-btn").dispatch("click");
  assert.match((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).dubError, /Storage unavailable/);
});

test("subtitle pointer drag persists a clamped position without ticker redraw undoing it", () => {
  const h = createHarness({ player: true, mobile: true, pointer: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.ensureHudMounted();
  const overlay = h.player.children.find(child => child.id === "yt-lang-loop-subtitle");
  let stoppedClick = false;
  overlay.dispatch("click", { stopPropagation() { stoppedClick = true; } });
  assert.equal(stoppedClick, true);
  overlay.dispatch("pointerdown", { pointerId: 1, clientY: 200, button: 0 });
  overlay.dispatch("pointermove", { pointerId: 2, clientY: 50 });
  assert.equal(overlay.style.bottom, "12%");
  overlay.dispatch("pointermove", { pointerId: 1, clientY: 100 });
  assert.equal(overlay.style.bottom, "37%");
  h.hooks.renderCustomSubtitle();
  assert.equal(overlay.style.bottom, "37%");
  overlay.dispatch("pointerup", { pointerId: 1 });
  assert.equal(h.storageWrites.at(-1).settings.mobileSubtitleBottomPct, 37);
  overlay.dispatch("pointerdown", { pointerId: 3, clientY: 200, button: 0 });
  overlay.dispatch("pointermove", { pointerId: 3, clientY: -1000 });
  overlay.dispatch("pointercancel", { pointerId: 3 });
  assert.equal(h.storageWrites.at(-1).settings.mobileSubtitleBottomPct, 82);
  assert.equal(overlay.style.bottom, "82%");
});

test("subtitle pointer drag works on desktop and stops propagation", () => {
  const h = createHarness({ player: true, pointer: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.ensureHudMounted();
  const overlay = h.player.children.find(child => child.id === "yt-lang-loop-subtitle");
  let stopped = 0;
  const stopPropagation = () => { stopped++; };
  overlay.dispatch("mousedown", { stopPropagation });
  overlay.dispatch("pointerdown", { pointerId: 1, clientY: 200, button: 0, stopPropagation });
  overlay.dispatch("pointermove", { pointerId: 1, clientY: 100, stopPropagation });
  assert.equal(overlay.style.bottom, "37%");
  overlay.dispatch("pointerup", { pointerId: 1, stopPropagation });
  assert.equal(h.storageWrites.at(-1).settings.mobileSubtitleBottomPct, 37);
  assert.ok(stopped >= 4);
});

test("mobile bubble toggles controls, leaves actions open, and resets on desktop resize", () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.ensureHudMounted();
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const tab = root.children[0];
  const actions = hudActions(root);
  const more = actions.children.find(child => child.title === "More loop controls");
  assert.deepEqual(root.children.find(child => child.className === "ytll-actions").children
    .map(child => child.title || child.className), [
    "Previous subtitle", "Previous subtitle segment", "Next subtitle segment",
    "Copy current and previous bilingual subtitle",
    "Increase current pass speed", "ytll-speed-readout", "Decrease current pass speed",
    "More loop controls"
  ]);
  const popover = root.children.find(child => child.className === "ytll-mobile-popover");
  assert.equal(popover.children[0].className, "ytll-info");
  assert.equal(popover.children[1].children.length, 6);
  assert.equal(tab.textContent, "Loop");
  assert.equal(root.classList.contains("ytll-mobile-open"), false);
  assert.equal(tab["aria-expanded"], "false");
  assert.equal(tab.title, "Open loop controls");
  tab.dispatchBubbling("click");
  assert.equal(root.classList.contains("ytll-mobile-open"), true);
  assert.equal(tab["aria-expanded"], "true");
  assert.equal(tab.title, "Close loop controls");
  assert.equal(tab["aria-label"], tab.title);
  actions.children.find(child => child.title === "Increase current pass speed").dispatchBubbling("click");
  assert.equal(root.classList.contains("ytll-mobile-open"), true);
  more.dispatchBubbling("click");
  assert.equal(root.classList.contains("ytll-mobile-more-open"), true);
  assert.equal(more["aria-expanded"], "true");
  more.dispatchBubbling("click");
  assert.equal(root.classList.contains("ytll-mobile-more-open"), false);
  more.dispatchBubbling("click");
  tab.dispatchBubbling("click");
  assert.equal(root.classList.contains("ytll-mobile-open"), false);
  assert.equal(root.classList.contains("ytll-mobile-more-open"), false);
  assert.equal(more["aria-expanded"], "false");
  assert.equal(tab["aria-expanded"], "false");
  assert.equal(tab["aria-label"], "Open loop controls");
  tab.dispatchBubbling("click");
  more.dispatchBubbling("click");
  h.setMobile(false);
  h.hooks.ensureHudMounted();
  assert.equal(root.parentElement, h.player);
  assert.equal(root.children.find(child => child.className === "ytll-actions").children
    .some(child => child.title === "Previous pass"), true);
  assert.equal(root.classList.contains("ytll-mobile-open"), false);
  assert.equal(root.classList.contains("ytll-mobile-more-open"), false);
  assert.equal(more["aria-expanded"], "false");
  assert.equal(tab["aria-expanded"], "false");
  assert.equal(tab.title, "Open loop controls");
  assert.equal(tab["aria-label"], tab.title);
  h.setMobile(true);
  h.hooks.ensureHudMounted();
  assert.equal(root.parentElement, h.documentElement);
  assert.equal(root.classList.contains("ytll-mobile-open"), false);
});

test("mobile bubble CSS hides closed controls and preserves the disabled HUD", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "content.css"), "utf8");
  const mobile = css.slice(css.indexOf("@media (max-width: 700px)"), css.indexOf("#yt-lang-loop-subtitle {"));
  const rules = Array.from(mobile.matchAll(/([^{}]+)\{([^{}]*)\}/g), match => ({
    selectors: match[1].split(",").map(selector => selector.trim()),
    body: match[2]
  }));
  const bodyFor = selector => {
    const rule = rules.find(item => item.selectors.includes(selector));
    assert.ok(rule, `Missing mobile CSS rule: ${selector}`);
    return rule.body;
  };
  const closedInfo = "#yt-lang-loop-hud:not(.ytll-mobile-open) .ytll-info";
  const closedActions = "#yt-lang-loop-hud:not(.ytll-mobile-open) .ytll-actions";
  assert.match(bodyFor(closedInfo), /display:\s*none\s*;/);
  assert.match(bodyFor(closedActions), /display:\s*none\s*;/);
  assert.match(bodyFor("#yt-lang-loop-hud.ytll-minimized:not(.ytll-mobile-open)"), /padding:\s*0\s*;/);
  const tab = bodyFor("#yt-lang-loop-hud .ytll-mobile-tab");
  assert.match(tab, /width:\s*46px\s*;/);
  assert.match(tab, /height:\s*46px\s*;/);
  assert.match(tab, /box-sizing:\s*border-box\s*;/);
  assert.match(tab, /border-radius:\s*50%\s*;/);
  assert.match(tab, /opacity:\s*0\.72\s*;/);
  assert.match(bodyFor("#yt-lang-loop-hud.ytll-mobile-open .ytll-mobile-tab"), /opacity:\s*1\s*;/);
  assert.match(bodyFor("#yt-lang-loop-hud.ytll-hud-error .ytll-mobile-tab"), /opacity:\s*1\s*;/);
  const open = bodyFor("#yt-lang-loop-hud.ytll-mobile-open:not(.ytll-hidden)");
  assert.match(open, /display:\s*flex\s*;/);
  assert.match(open, /flex-direction:\s*column\s*;/);
  assert.match(open, /max-height:\s*calc\(100vh - 16px\)/);
  assert.match(open, /transform:\s*translateY\(clamp\(/);
  assert.match(css, /#yt-lang-loop-hud\.ytll-hidden\s*\{\s*display:\s*none\s*;/);
  assert.match(bodyFor("#yt-lang-loop-hud.ytll-mobile-open .ytll-actions"), /overflow-y:\s*auto/);
  assert.match(bodyFor("#yt-lang-loop-hud .ytll-mobile-secondary"), /grid-template-columns:\s*repeat\(2,/);
  assert.match(bodyFor("#yt-lang-loop-hud.ytll-mobile-open.ytll-mobile-more-open .ytll-mobile-popover"),
    /right:\s*calc\(100% \+ 8px\)/);
});

test("mobile Loop tab supports drag without swallowing later taps", () => {
  const h = createHarness({ player: true, mobile: true, pointer: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.ensureHudMounted();
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const tab = root.children[0];
  tab.dispatch("pointerdown", { pointerId: 1, clientY: 300, button: 0 });
  tab.dispatch("pointerup", { pointerId: 1 });
  tab.dispatch("click", { detail: 1 });
  assert.equal(root.classList.contains("ytll-mobile-open"), true);
  assert.equal(h.storageWrites.length, 0);

  tab.dispatch("pointerdown", { pointerId: 2, clientY: 300, button: 0 });
  tab.dispatch("pointermove", { pointerId: 2, clientY: 420 });
  assert.equal(root.style.top, "70%");
  assert.equal(root.style["--ytll-mobile-top"], "70vh");
  h.hooks.ensureHudMounted();
  assert.equal(root.style.top, "70%");
  tab.dispatch("pointerup", { pointerId: 2 });
  assert.equal(h.storageWrites.at(-1).settings.mobileTabTopPct, 70);
  tab.dispatch("click", { detail: 1 });
  assert.equal(root.classList.contains("ytll-mobile-open"), true);
  tab.dispatch("pointerdown", { pointerId: 3, clientY: 420, button: 0 });
  tab.dispatch("pointerup", { pointerId: 3 });
  tab.dispatch("click", { detail: 1 });
  assert.equal(root.classList.contains("ytll-mobile-open"), false);

  tab.dispatch("pointerdown", { pointerId: 4, clientY: 420, button: 0 });
  tab.dispatch("pointermove", { pointerId: 4, clientY: -1000 });
  tab.dispatch("pointerup", { pointerId: 4 });
  tab.dispatch("pointerdown", { pointerId: 5, clientY: 200, button: 0 });
  tab.dispatch("pointerup", { pointerId: 5 });
  tab.dispatch("click", { detail: 1 });
  assert.equal(root.classList.contains("ytll-mobile-open"), true);
  assert.equal(h.storageWrites.at(-1).settings.mobileTabTopPct, 12);
});

test("touch fallback drags subtitles on mobile and desktop but the Loop tab stays mobile-only", () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.ensureHudMounted();
  const overlay = h.player.children.find(child => child.id === "yt-lang-loop-subtitle");
  const touch = (y, id = 5) => ({ identifier: id, clientY: y });
  let stopped = 0;
  const stop = () => { stopped++; };
  overlay.dispatch("touchstart", { changedTouches: [touch(200)], stopPropagation: stop });
  overlay.dispatch("touchmove", { touches: [touch(160)], stopPropagation: stop });
  overlay.dispatch("touchend", { changedTouches: [touch(160)], stopPropagation: stop });
  assert.equal(h.storageWrites.at(-1).settings.mobileSubtitleBottomPct, 22);
  assert.ok(stopped >= 3);
  h.setMobile(false);
  h.hooks.ensureHudMounted();
  h.hooks.renderCustomSubtitle();
  overlay.dispatch("touchstart", { changedTouches: [touch(200)], stopPropagation: stop });
  overlay.dispatch("touchmove", { touches: [touch(100)], stopPropagation: stop });
  assert.equal(overlay.style.bottom, "47%");
  overlay.dispatch("touchend", { changedTouches: [touch(100)], stopPropagation: stop });
  assert.equal(h.storageWrites.at(-1).settings.mobileSubtitleBottomPct, 47);
  overlay.dispatch("touchstart", { changedTouches: [touch(200)], stopPropagation: stop });
  overlay.dispatch("touchmove", { touches: [touch(-5000)], stopPropagation: stop });
  overlay.dispatch("touchend", { changedTouches: [touch(-5000)], stopPropagation: stop });
  assert.equal(h.storageWrites.at(-1).settings.mobileSubtitleBottomPct, 82);
  let prevented = false;
  overlay.dispatch("click", { stopPropagation: stop, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);

  const root = h.player.children.find(child => child.id === "yt-lang-loop-hud");
  const tab = root.children[0];
  const writes = h.storageWrites.length;
  tab.dispatch("touchstart", { changedTouches: [touch(300, 9)] });
  tab.dispatch("touchmove", { touches: [touch(400, 9)] });
  tab.dispatch("touchend", { changedTouches: [touch(400, 9)] });
  assert.equal(h.storageWrites.length, writes);
});

test("translation requests carry duration and sentence continuity hints", async () => {
  const h = createHarness();
  let items;
  h.setTranslate(message => {
    items = message.items;
    return Promise.resolve({ ok: true, translations: { 0: "one", 1: "two", 2: "three" } });
  });
  h.hooks.seed("video1", [
    { start: 0, end: 0.2, sourceText: "unfinished", targetText: "" },
    { start: 0.5, end: 1.5, sourceText: "finished.", targetText: "" },
    { start: 1.6, end: 2.1, sourceText: "last", targetText: "" }
  ]);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Array.from(items, item => [item.approxSec, item.continues]),
    [[0.5, true], [1, false], [0.5, false]]);
});

test("subtitle translation runs independently of dubbing mode and native audio", async () => {
  for (const mode of ["auto", "off"]) {
    for (const caps of [null, { audioTrackCount: 2, hasTargetAudio: true }]) {
      const h = createHarness({ unresolvedCaps: true });
      let requests = 0;
      h.setTranslate(() => {
        requests++;
        return Promise.resolve({ ok: true, translations: { 0: "translated" } });
      });
      h.hooks.seed("video1", [{ start: 0, end: 1, sourceText: "hello", targetText: "" }]);
      if (caps) h.hooks.setVerifiedCaps(caps);
      h.changeTts({ dubMode: mode, geminiApiKey: "test-key" });
      h.hooks.enableTranslation();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(requests, 1);
      assert.equal(h.hooks.currentCues()[0].targetText, "translated");
    }
  }
});

test("removing the LLM key starts YouTube caption fallback with dubbing off", async () => {
  const h = createHarness();
  h.hooks.seed("video1", [{ start: 0, end: 1, sourceText: "source", targetText: "" }]);
  h.hooks.disableLoop();
  h.setTranslate(() => new Promise(() => {}));
  h.setPageResult({ ok: true, srt: "1\n00:00:00,000 --> 00:00:01,000\nsource\n\n" +
    "2\n00:00:00,000 --> 00:00:01,000\ntranslated\n" });
  h.hooks.enableTranslation();
  h.changeTts({ dubMode: "off" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.pageRequests.some(request => request.action === "GENERATE_BILINGUAL_SRT"), true);
  assert.equal(h.hooks.currentCues()[0].targetText, "translated");
});

test("captured timedtext only populates the configured source language", async () => {
  const h = createHarness();
  h.hooks.seed("video1", []);
  h.hooks.setLanguages("ar", "en");
  h.hooks.skipCaptionGeneration();
  const raw = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "مرحبا" }] }] });
  await h.capture({ videoId: "video1", lang: "en", raw });
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).cues.length, 0);
  await h.capture({ videoId: "video1", lang: "ar-SA", raw });
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).cues[0].sourceText, "مرحبا");

  h.hooks.seed("video1", []);
  h.hooks.setLanguages("", "en");
  h.hooks.skipCaptionGeneration();
  await h.capture({ videoId: "video1", lang: "en", raw });
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).cues.length, 1);
});

test("caption fetch retries the source before loading target-only captions", async () => {
  const h = createHarness();
  h.hooks.seed("video1", []);
  h.hooks.setLanguages("ar", "en");
  h.hooks.setEnabled(true);
  h.hooks.setTranslationKey("key");
  const raw = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "Hello" }] }] });
  let translations = 0;
  h.setTranslate(() => { translations++; return Promise.resolve({ ok: true, translations: {} }); });
  h.setFetchCaptions(lang => lang === "en" ? { ok: true, raw } : { ok: false, reason: "missing" });
  assert.equal((await h.hooks.fetchCaptions(2)).ok, true);
  assert.deepEqual(h.pageRequests.filter(request => request.action === "FETCH_SOURCE_EVENTS")
    .map(request => request.payload.langCode), ["ar", "ar", "en"]);
  const [cue] = (await h.message({ type: "YTLL_GET_TRANSCRIPT" })).cues;
  assert.equal(cue.sourceText, "");
  assert.equal(cue.targetText, "Hello");
  assert.equal(h.hooks.captionError(), 'Source "ar" captions not found (loaded "en")');
  assert.equal(translations, 0);
});

test("caption fetch uses a source track that appears on a later attempt", async () => {
  const h = createHarness();
  h.hooks.seed("video1", []);
  h.hooks.setLanguages("ar", "en");
  h.hooks.setEnabled(true);
  h.hooks.setTranslationKey("key");
  const raw = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "مرحبا" }] }] });
  let requests = 0;
  h.setFetchCaptions(() => ++requests === 1 ? { ok: false } : { ok: true, raw });
  await h.hooks.fetchCaptions(2);
  assert.deepEqual(h.pageRequests.filter(request => request.action === "FETCH_SOURCE_EVENTS")
    .map(request => request.payload.langCode), ["ar", "ar"]);
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).cues[0].sourceText, "مرحبا");
});

test("human target captions are paired before any LLM request", async () => {
  const h = createHarness({ checkHumanCaptions: true });
  let finishHuman;
  let translations = 0;
  h.setTranslate(async () => { translations++; return { ok: true, translations: {} }; });
  h.setFetchHumanCaptions(() => new Promise(resolve => { finishHuman = resolve; }));
  h.hooks.seed("video1", []);
  h.hooks.setEnabled(true);
  h.hooks.setTranslationKey("key");
  const source = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "Hello" }] }
  ] });
  h.setFetchCaptions(async () => ({ ok: true, raw: source }));
  await h.hooks.fetchCaptions(1);
  assert.equal(translations, 0);
  const target = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "مرحبا" }] }
  ] });
  finishHuman({ ok: true, raw: target });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.currentCues()[0].targetText, "مرحبا");
  assert.equal(translations, 0);
});

test("only the current translation batch is fetched until playback is three cues from its end", async () => {
  const h = createHarness();
  const requests = [];
  h.setTranslate(async message => {
    requests.push(message.items.map(item => item.index));
    return { ok: true, translations: Object.fromEntries(message.items.map(item => [item.index, `t${item.index}`])) };
  });
  const cueList = Array.from({ length: 60 }, (_, index) => ({
    start: index * 2, end: index * 2 + 1, sourceText: `cue ${index}`, targetText: ""
  }));
  h.hooks.seed("video1", cueList, 5);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.deepEqual(Array.from(requests[0]), Array.from({ length: 25 }, (_, i) => i));
  h.hooks.setBlock(4);
  h.video.currentTime = 40;
  h.hooks.scheduleTranslationBatches();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  h.video.currentTime = 44;
  h.hooks.scheduleTranslationBatches();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 2);
  assert.deepEqual(Array.from(requests[1]), Array.from({ length: 25 }, (_, i) => i + 25));
});

test("partial translations are cached, retried once, and merged with YouTube fallback", async () => {
  const h = createHarness();
  let requests = 0;
  h.setTranslate(async () => ++requests === 1
    ? { ok: false, translations: { 0: "LLM result" }, reason: "HTTP 503" }
    : { ok: false, reason: "HTTP 503" });
  h.setPageResult({ ok: true, srt:
    "1\n00:00:00,000 --> 00:00:01,000\nfirst\n\n" +
    "2\n00:00:00,000 --> 00:00:01,000\nالأول\n\n" +
    "3\n00:00:02,000 --> 00:00:03,000\nsecond\n\n" +
    "4\n00:00:02,000 --> 00:00:03,000\nالثاني\n" });
  h.hooks.seed("video1", [
    { start: 0, end: 1, sourceText: "first", targetText: "" },
    { start: 2, end: 3, sourceText: "second", targetText: "" }
  ]);
  h.hooks.disableLoop();
  h.hooks.allowCache();
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.equal(h.retryTimerCount(), 1);
  assert.equal(h.cacheWrites.at(-1).cues[0].targetText, "LLM result");
  assert.equal(h.pageRequests.filter(request => request.action === "GENERATE_BILINGUAL_SRT").length, 0);
  h.runRetryTimers();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.equal(h.retryTimerCount(), 0);
  const transcript = await h.message({ type: "YTLL_GET_TRANSCRIPT" });
  assert.equal(transcript.cues[0].targetText, "LLM result");
  assert.equal(transcript.cues[1].targetText, "الثاني");
  assert.equal(transcript.translationError, "");
  assert.equal(transcript.translationNotice, "Using YouTube auto-translate (LLM unavailable)");
  assert.equal(h.cacheWrites.at(-1).cues[1].targetText, "الثاني");
});

test("translation errors suppress lookahead while a cooldown retry is pending", async () => {
  const h = createHarness();
  const requests = [];
  h.setTranslate(async message => {
    requests.push(message.items.map(item => item.index));
    return { ok: false, reason: "HTTP 429" };
  });
  h.hooks.seed("video1", Array.from({ length: 50 }, (_, index) => ({
    start: index * 2, end: index * 2 + 1, sourceText: `cue ${index}`, targetText: ""
  })), 5);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  h.hooks.setBlock(4);
  h.video.currentTime = 44;
  h.hooks.scheduleTranslationBatches();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.equal(h.retryTimerCount(), 1);
});

test("changing translation settings cancels a pending cooldown retry", async () => {
  const h = createHarness();
  let requests = 0;
  h.setTranslate(async () => {
    requests++;
    return requests === 1 ? { ok: false, reason: "HTTP 429" }
      : { ok: true, translations: { 0: "done" } };
  });
  h.hooks.seed("video1", [{ start: 0, end: 1, sourceText: "hello", targetText: "" }]);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.retryTimerCount(), 1);
  h.changeTts({ groqApiKey: "new-key" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.retryTimerCount(), 0);
  h.runRetryTimers();
  assert.equal(requests, 2);
});

test("disabled initialization and block rebuild do not start translation or caption generation", async () => {
  const h = createHarness();
  let translations = 0;
  h.setTranslate(() => { translations++; return Promise.resolve({ ok: true, translations: {} }); });
  h.hooks.setTranslationKey("key");
  h.hooks.seed("video1", structuredClone(sampleCues));
  assert.equal(translations, 0);
  h.hooks.seed("", []);
  h.setCachedVideo({ ok: true, found: true, cues: structuredClone(sampleCues) });
  await h.hooks.initForCurrentVideo();
  assert.equal(translations, 0);
  assert.equal(h.pageRequests.some(request => request.action === "GENERATE_BILINGUAL_SRT"), false);
  h.changeSettings({ enabled: true, sourceLang: "en", targetLang: "ar" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(translations, 1);

  const noKey = createHarness();
  noKey.hooks.setEnabled(false);
  noKey.setCachedVideo({ ok: true, found: true, cues: structuredClone(sampleCues) });
  await noKey.hooks.initForCurrentVideo();
  assert.equal(noKey.pageRequests.some(request => request.action === "GENERATE_BILINGUAL_SRT"), false);
});

test("cached target-only captions retain a missing-source status", async () => {
  const h = createHarness();
  h.setStored({ settings: { sourceLang: "ar", targetLang: "en" } });
  h.setCachedVideo({ ok: true, found: true, cues: [
    { start: 0, end: 1, sourceText: "", targetText: "Hello" }
  ] });
  await h.hooks.initForCurrentVideo();
  assert.equal(h.hooks.captionError(), 'Source "ar" captions not found (loaded "en")');
});

test("publishes and returns transcript snapshots, including empty navigation state", async () => {
  const h = createHarness();
  h.video.currentTime = 2.5;
  h.hooks.setVideoMetadata("A title", "A channel");
  h.hooks.seed("video1", structuredClone(sampleCues));
  const expected = {
    ok: true, videoId: "video1", title: "A title", channel: "A channel", sourceLang: "en", targetLang: "ar",
    subtitlesPerLoop: 5, currentBlockIdx: 0, activeCueIdx: 1, translatedCount: 1,
    translationError: "", translationNotice: "", captionLoadError: "", dubError: "",
    cues: sampleCues.map((cue, index) => ({ index, ...cue }))
  };
  assert.deepEqual(plain(await h.message({ type: "YTLL_GET_TRANSCRIPT" })), expected);
  assert.deepEqual(plain(h.updates.at(-1)), { type: "YTLL_TRANSCRIPT_UPDATED", ...expected });

  h.window.location.href = "https://www.youtube.com/";
  const empty = await h.message({ type: "YTLL_GET_TRANSCRIPT" });
  assert.equal(empty.videoId, "");
  assert.equal(empty.title, "");
  assert.equal(empty.channel, "");
  assert.equal(empty.activeCueIdx, -1);
  assert.equal(empty.translatedCount, 0);
  assert.deepEqual(plain(empty.cues), []);
  await h.hooks.initForCurrentVideo();
  assert.deepEqual(plain(h.updates.at(-1).cues), []);
});

test("streams translation results and ignores stale batches", async () => {
  const h = createHarness();
  h.hooks.seed("video1", structuredClone(sampleCues));
  let finishTranslation;
  h.setTranslate(() => new Promise(resolve => { finishTranslation = resolve; }));
  h.hooks.enableTranslation();
  finishTranslation({ ok: true, translations: { 1: " two ", 2: "three" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.updates.at(-1).translatedCount, 3);
  assert.equal(h.updates.at(-1).cues[1].targetText, "two");

  h.hooks.seed("video1", structuredClone(sampleCues));
  h.hooks.enableTranslation();
  h.hooks.seed("video1", []);
  const updateCount = h.updates.length;
  finishTranslation({ ok: true, translations: { 1: "stale" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.updates.length, updateCount);
});

test("failed translation is not repeatedly queued and retry restores mobile feedback", async () => {
  const h = createHarness({ player: true, mobile: true });
  let requests = 0;
  h.setTranslate(async () => {
    requests++;
    return requests === 1
      ? { ok: false, reason: "Gemini HTTP 503" }
      : { ok: true, translations: { 0: "translated" }, usedModel: "fallback", fallbackFrom: "primary" };
  });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "" }]);
  h.hooks.setDubEnabled();
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(h.hooks.failedBatches()), [0]);
  for (let i = 0; i < 10; i++) {
    h.hooks.scheduleTranslationBatches();
    h.hooks.ensureDubPrefetchForCurrentBlock();
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  const transcript = await h.message({ type: "YTLL_GET_TRANSCRIPT" });
  assert.equal(transcript.translationError, "Gemini HTTP 503");
  assert.equal((await h.message({ type: "YTLL_GET_VIDEO_STATUS" })).translationError, "Gemini HTTP 503");
  const alert = h.documentElement.children.find(child => child.id === "yt-lang-loop-alert");
  const hud = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  assert.equal(alert.hidden, false);
  assert.equal(alert.children[0].textContent, "Gemini HTTP 503");
  assert.equal(hud.classList.contains("ytll-hud-error"), true);
  assert.equal(hud.children[0].textContent, "Loop !");
  alert.children[2].dispatch("click");
  h.hooks.scheduleTranslationBatches();
  assert.equal(alert.hidden, true);
  assert.equal(hud.children[0].textContent, "Loop !");

  assert.equal((await h.message({ type: "YTLL_RETRY_TRANSLATION" })).ok, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.deepEqual(plain(h.hooks.failedBatches()), []);
  const updated = await h.message({ type: "YTLL_GET_TRANSCRIPT" });
  assert.equal(updated.translationError, "");
  assert.equal(updated.translationNotice, "Using fallback (primary unavailable)");
  assert.equal(updated.cues[0].targetText, "translated");
  assert.equal(hud.children[0].textContent, "Loop");
  assert.equal(alert.hidden, false);
  assert.equal(alert.children[0].textContent, updated.translationNotice);
});

test("mobile alert stops bubbling and its retry and dismiss buttons remain functional", async () => {
  const h = createHarness({ player: true, mobile: true });
  let requests = 0;
  h.setTranslate(async () => ++requests === 1
    ? { ok: false, reason: "Gemini unavailable" }
    : { ok: true, translations: { 0: "translated" } });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "" }]);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  const alert = h.documentElement.children.find(child => child.id === "yt-lang-loop-alert");
  assert.ok(alert);
  let bubbled = 0;
  for (const type of ["pointerdown", "mousedown", "touchstart", "touchend", "click"]) {
    h.documentElement.addEventListener(type, () => { bubbled++; });
    h.player.addEventListener(type, () => { bubbled++; });
    alert.children[0].dispatchBubbling(type);
    if (type !== "click") alert.children[1].dispatchBubbling(type);
  }
  assert.equal(bubbled, 0);
  alert.children[1].dispatchBubbling("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).translationError, "");
  h.hooks.showDubFeedback("Audio unavailable", true);
  assert.equal(alert.hidden, false);
  alert.children[2].dispatchBubbling("click");
  assert.equal(alert.hidden, true);
  assert.equal(bubbled, 0);
});

test("desktop alerts stop player events while dismiss remains clickable", () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.showDubFeedback("Audio unavailable", true);
  const alert = h.player.children.find(child => child.id === "yt-lang-loop-alert");
  let bubbled = 0;
  for (const type of ["pointerdown", "mousedown", "touchstart", "touchend", "click"]) {
    h.player.addEventListener(type, () => { bubbled++; });
    alert.children[0].dispatchBubbling(type);
  }
  alert.children[2].dispatchBubbling("click");
  assert.equal(alert.hidden, true);
  assert.equal(bubbled, 0);
});

test("mounting removes stale elements and replaces an orphaned subtitle when the HUD is detached", () => {
  const h = createHarness({ player: true });
  const addStale = (parent, id, fallback = false) => {
    const element = h.createElement();
    element.id = id;
    if (fallback) element.remove = undefined;
    parent.appendChild(element);
    return element;
  };
  const staleHud = addStale(h.documentElement, "yt-lang-loop-hud");
  const staleAlert = addStale(h.player, "yt-lang-loop-alert", true);
  const staleSubtitle = addStale(h.player, "yt-lang-loop-subtitle");
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  assert.equal(staleHud.isConnected, false);
  assert.equal(staleAlert.isConnected, false);
  assert.equal(staleSubtitle.isConnected, false);
  const hud = h.queryAll("#yt-lang-loop-hud")[0];
  const alert = h.queryAll("#yt-lang-loop-alert")[0];
  const subtitle = h.queryAll("#yt-lang-loop-subtitle")[0];
  for (const id of ["yt-lang-loop-hud", "yt-lang-loop-alert", "yt-lang-loop-subtitle"]) {
    assert.equal(h.queryAll(`#${id}`).length, 1);
    addStale(h.documentElement, id);
  }
  h.hooks.ensureHudMounted();
  assert.deepEqual(h.queryAll("#yt-lang-loop-hud"), [hud]);
  assert.deepEqual(h.queryAll("#yt-lang-loop-alert"), [alert]);
  assert.deepEqual(h.queryAll("#yt-lang-loop-subtitle"), [subtitle]);

  h.setMobile(true);
  h.hooks.ensureHudMounted();
  assert.equal(alert.parentElement, h.documentElement);
  assert.equal(hud.parentElement, h.documentElement);
  h.setMobile(false);
  h.hooks.ensureHudMounted();
  assert.equal(alert.parentElement, h.player);
  assert.equal(hud.parentElement, h.player);

  hud.remove();
  h.hooks.ensureHudMounted();
  assert.equal(subtitle.isConnected, false);
  for (const id of ["yt-lang-loop-hud", "yt-lang-loop-alert", "yt-lang-loop-subtitle"]) {
    assert.equal(h.queryAll(`#${id}`).length, 1);
  }
});

test("incomplete responses stay failed until Gemini settings change and stale failures are ignored", async () => {
  const h = createHarness();
  let requests = 0;
  let rejectOld;
  h.setTranslate(() => {
    requests++;
    if (requests === 1) return Promise.resolve({ ok: true, translations: {} });
    if (requests === 2) return new Promise((resolve, reject) => { rejectOld = reject; });
    return Promise.resolve({ ok: true, translations: { 0: "done" } });
  });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "" }]);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.match((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).translationError, /incomplete/);
  h.hooks.scheduleTranslationBatches();
  assert.equal(requests, 1);
  h.changeTts({ geminiApiKey: "test-key", geminiModel: "new-model" });
  assert.equal(requests, 2);
  h.changeTts({ geminiApiKey: "new-key", geminiModel: "new-model" });
  rejectOld(new Error("stale failure"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 3);
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).translationError, "");
  assert.deepEqual(plain(h.hooks.failedBatches()), []);
});

test("Groq-only settings schedule translations and changing Groq settings retries failures", async () => {
  const h = createHarness();
  let requests = 0;
  h.setTranslate(async () => {
    requests++;
    return requests === 1
      ? { ok: false, reason: "Groq unavailable" }
      : { ok: true, translations: { 0: "translated" } };
  });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "" }]);
  h.hooks.setEnabled(true);
  h.changeTts({ groqApiKey: "groq-key", groqModel: "model" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.deepEqual(plain(h.hooks.failedBatches()), [0]);
  h.changeTts({ groqApiKey: "groq-key", groqModel: "other-model" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.equal(h.hooks.currentCues()[0].targetText, "translated");
  assert.deepEqual(plain(h.hooks.failedBatches()), []);
});

test("partial translations remain visible while the failure is reported", async () => {
  const h = createHarness();
  h.setTranslate(async () => ({
    ok: true, translations: { 0: "translated" }, reason: "Provider unavailable"
  }));
  h.hooks.seed("video1", [
    { start: 0, end: 2, sourceText: "first", targetText: "" },
    { start: 2, end: 4, sourceText: "second", targetText: "" }
  ]);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.currentCues()[0].targetText, "translated");
  assert.equal(h.hooks.currentCues()[1].targetText, "");
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).translationError, "Provider unavailable");
  assert.deepEqual(plain(h.hooks.failedBatches()), [0]);
});

test("language changes and caption reload clear translation failures", async () => {
  const h = createHarness();
  h.setTranslate(async () => ({ ok: false, reason: "translation failed" }));
  const cue = { start: 0, end: 2, sourceText: "hello", targetText: "" };
  h.hooks.seed("video1", [cue]);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(h.hooks.failedBatches()), [0]);
  h.changeSettings({ enabled: false, sourceLang: "ar", targetLang: "en" });
  assert.deepEqual(plain(h.hooks.failedBatches()), []);
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).translationError, "");

  h.hooks.seed("video1", [cue]);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(h.hooks.failedBatches()), [0]);
  h.setFetchCaptions(async () => ({ ok: false, reason: "Captions unavailable" }));
  await h.message({ type: "YTLL_RELOAD_CAPTIONS" });
  assert.deepEqual(plain(h.hooks.failedBatches()), []);
  const transcript = await h.message({ type: "YTLL_GET_TRANSCRIPT" });
  assert.equal(transcript.translationError, "");
  assert.equal(transcript.captionLoadError, "Captions unavailable");
});

test("dub errors are published persistently and cleared when credentials change", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.hooks.showDubFeedback("Audio unavailable", true);
  assert.equal(h.updates.at(-1).dubError, "AI Dub: Audio unavailable");
  const alert = h.player.children.find(child => child.id === "yt-lang-loop-alert");
  assert.equal(alert.children[0].textContent, "AI Dub: Audio unavailable");
  h.changeTts({ azureKey: "new-key" });
  assert.equal((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).dubError, "");
});

test("mobile Loop tap unlocks the blocked cue and clears the error banner", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "translated" }]);
  h.hooks.prepareDub();
  h.hooks.addDubAudio(0);
  h.video.paused = false;
  h.video.currentTime = 0.1;
  const audio = h.audios[0];
  const play = audio.play.bind(audio);
  let attempts = 0;
  audio.play = () => {
    if (++attempts === 1) {
      const error = new Error("Autoplay blocked");
      error.name = "NotAllowedError";
      return Promise.reject(error);
    }
    return play();
  };
  h.hooks.syncDubPlayback(h.video);
  await new Promise(resolve => setImmediate(resolve));
  const hud = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const alert = h.documentElement.children.find(child => child.id === "yt-lang-loop-alert");
  const tab = hud.children.find(child => child.className === "ytll-mobile-tab");
  assert.equal(tab.textContent, "Loop !");
  assert.match(tab["aria-label"], /error/);
  assert.equal(alert.hidden, false);
  tab.dispatch("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 3);
  assert.equal(audio.src, "blob:cue0");
  assert.equal(audio.paused, false);
  assert.equal(tab.textContent, "Loop");
  assert.equal(alert.hidden, true);
  assert.equal(h.updates.at(-1).dubError, "");
});

test("playing a later dub cue clears a previous error from the HUD and alert", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [
    { start: 0, end: 1, sourceText: "first", targetText: "one" },
    { start: 1, end: 2, sourceText: "second", targetText: "two" }
  ]);
  h.hooks.prepareDub();
  h.hooks.addDubAudio(1);
  h.video.paused = false;
  h.video.currentTime = 1.1;
  h.hooks.showDubFeedback("Cue synthesis failed", true);
  const hud = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const alert = h.documentElement.children.find(child => child.id === "yt-lang-loop-alert");
  const tab = hud.children.find(child => child.className === "ytll-mobile-tab");
  assert.equal(tab.textContent, "Loop !");
  assert.equal(alert.hidden, false);
  h.hooks.syncDubPlayback(h.video);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.audios[0].src, "blob:cue1");
  assert.equal(tab.textContent, "Loop");
  assert.equal(alert.hidden, true);
});

test("seeks through block transitions and rejects invalid requests", async () => {
  const h = createHarness();
  h.hooks.seed("video1", structuredClone(sampleCues), 2);
  assert.deepEqual(plain(await h.message({ type: "YTLL_SEEK_TO_TIME", time: NaN })), {
    ok: false, reason: "A valid time and loaded subtitles are required."
  });
  h.hooks.setPass(1);
  assert.deepEqual(plain(await h.message({ type: "YTLL_SEEK_TO_TIME", time: 1 })), { ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(h.hooks.navigationState()), { block: 0, pass: 1 });
  assert.deepEqual(plain(await h.message({ type: "YTLL_SEEK_TO_TIME", time: 4.5 })), { ok: true });
  assert.equal(h.video.currentTime, 4.5);
  assert.deepEqual(plain(h.hooks.navigationState()), { block: 1, pass: 0 });
  const payload = await h.message({ type: "YTLL_GET_TRANSCRIPT" });
  assert.equal(payload.currentBlockIdx, 1);
  assert.equal(payload.activeCueIdx, 2);

  h.hooks.seed("video1", []);
  assert.equal((await h.message({ type: "YTLL_SEEK_TO_TIME", time: 1 })).ok, false);
});

test("manual seeking updates the HUD and transcript before pass settings resolve", () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [
    { start: 0, end: 2, sourceText: "first", targetText: "one" },
    { start: 6, end: 8, sourceText: "second", targetText: "two" }
  ], 1);
  h.hooks.setEnabled(true);
  h.hooks.attachVideoListeners();
  h.hooks.setBothSubtitles();
  h.hooks.setPass(1);
  h.hooks.applyPassSettings(1);
  assert.match(h.hooks.statusText(), /\(1\/2\).*Pass 2\//);
  assert.equal(h.pageRequests.at(-1).action, "APPLY_PASS");
  h.video.currentTime = 6;
  h.emitVideo("seeking");
  assert.match(h.hooks.statusText(), /\(2\/2\).*Pass 1\//);
  assert.deepEqual(Array.from(h.hooks.subtitleText()), ["second", "two"]);
  assert.equal(h.updates.at(-1).currentBlockIdx, 1);
  h.emitVideo("seeked");
  assert.equal(h.pageRequests.at(-1).action, "APPLY_PASS");
  assert.match(h.hooks.statusText(), /\(2\/2\).*Pass 1\//);
});

test("transcript seeks map gaps to the preceding block until the next block starts", async () => {
  const h = createHarness();
  h.hooks.seed("video1", [
    { start: 0, end: 2, sourceText: "first" },
    { start: 6, end: 8, sourceText: "second" }
  ], 1);
  h.hooks.setPass(1);
  await h.message({ type: "YTLL_SEEK_TO_TIME", time: 4 });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(h.hooks.navigationState()), { block: 0, pass: 1 });
  await h.message({ type: "YTLL_SEEK_TO_TIME", time: 5.75 });
  assert.deepEqual(plain(h.hooks.navigationState()), { block: 1, pass: 0 });
});

test("transcript transitions publish the destination cue before pass settings resolve", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [
    { start: 0, end: 2, sourceText: "first", targetText: "one" },
    { start: 6, end: 8, sourceText: "second", targetText: "two" }
  ], 1);
  h.hooks.setEnabled(true);
  h.hooks.setBothSubtitles();
  await h.message({ type: "YTLL_SEEK_TO_TIME", time: 6 });
  assert.equal(h.updates.at(-1).currentBlockIdx, 1);
  assert.equal(h.updates.at(-1).activeCueIdx, 1);
  assert.deepEqual(Array.from(h.hooks.subtitleText()), ["second", "two"]);
});

test("HUD subtitle controls navigate cues, preserve passes within blocks, and handle gaps and boundaries", async () => {
  for (const mobile of [false, true]) {
    const h = createHarness({ player: true, mobile });
    h.hooks.seed("video1", [
      { start: 1, end: 2, sourceText: "one", targetText: "one" },
      { start: 3, end: 4, sourceText: "two", targetText: "two" },
      { start: 6, end: 7, sourceText: "three", targetText: "three" }
    ], 2);
    h.hooks.ensureHudMounted();
    const root = (mobile ? h.documentElement : h.player).children
      .find(child => child.id === "yt-lang-loop-hud");
    const actions = hudActions(root);
    const prev = actions.children.find(child => child.title === "Previous subtitle");
    assert.equal(prev.title, "Previous subtitle");
    assert.equal(prev["aria-label"], prev.title);
    assert.equal(actions.children.some(child => child.title === "Next subtitle"), false);
    assert.ok(actions.children.some(child => child.title === "Previous pass"));
    assert.ok(actions.children.some(child => child.title === "Next pass"));
    let bubbled = 0;
    root.addEventListener("click", () => { bubbled++; });
    const click = async button => {
      button.dispatchBubbling("click");
      await new Promise(resolve => setImmediate(resolve));
    };
    const check = (block, pass, time) => {
      assert.deepEqual(plain(h.hooks.navigationState()), { block, pass });
      assert.equal(h.video.currentTime, time);
    };

    h.hooks.setPass(1);
    h.video.currentTime = 4.5;
    await click(prev); check(0, 1, 3);
    await click(prev); check(0, 1, 1);
    h.hooks.setBlock(1);
    h.video.currentTime = 6;
    await click(prev); check(0, 0, 3);
    await click(prev); check(0, 0, 1);
    await click(prev); check(0, 0, 1);
    h.video.currentTime = 1.5;
    await click(prev); check(0, 0, 1);
    assert.equal(bubbled, 0);

    h.hooks.seed("video1", []);
    await click(prev);
    assert.equal(h.video.currentTime, 1);
  }
});

test("subtitle stepping finds the target block by cue index when cues overlap", async () => {
  const h = createHarness({ player: true });
  h.hooks.seed("video1", [
    { start: 0, end: 3, sourceText: "one", targetText: "one" },
    { start: 0, end: 4, sourceText: "two", targetText: "two" }
  ], 1);
  h.hooks.ensureHudMounted();
  const root = h.player.children.find(child => child.id === "yt-lang-loop-hud");
  const actions = hudActions(root);
  const prev = actions.children.find(child => child.title === "Previous subtitle");
  h.hooks.setBlock(1);
  h.hooks.setPass(1);
  h.video.currentTime = 3.5;
  prev.dispatchBubbling("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(h.hooks.navigationState()), { block: 0, pass: 0 });
  assert.equal(h.video.currentTime, 0);
});

test("HUD segment controls navigate blocks and reset passes", async () => {
  for (const mobile of [false, true]) {
    const h = createHarness({ player: true, mobile });
    h.hooks.seed("video1", [
      { start: 1, end: 2, sourceText: "one", targetText: "one" },
      { start: 3, end: 4, sourceText: "two", targetText: "two" },
      { start: 6, end: 7, sourceText: "three", targetText: "three" },
      { start: 8, end: 9, sourceText: "four", targetText: "four" }
    ], 2);
    h.hooks.ensureHudMounted();
    const root = (mobile ? h.documentElement : h.player).children
      .find(child => child.id === "yt-lang-loop-hud");
    const actions = hudActions(root);
    const prev = actions.children.find(child => child.title === "Previous subtitle segment");
    const next = actions.children.find(child => child.title === "Next subtitle segment");
    assert.equal(prev.title, "Previous subtitle segment");
    assert.equal(prev["aria-label"], prev.title);
    assert.equal(next.title, "Next subtitle segment");
    assert.equal(next["aria-label"], next.title);
    for (const [title, label, iconAfter] of [
      ["Previous subtitle segment", "Seg", false],
      ["Next subtitle segment", "Seg", true],
      ["Previous subtitle", "Sub", false],
      ["Previous pass", "Pass", false],
      ["Next pass", "Pass", true]
    ]) {
      const button = actions.children.find(child => child.title === title);
      assert.equal(button.textContent, label);
      assert.doesNotMatch(button.textContent, /[◀▶]/);
      assert.equal(button.children[iconAfter ? 1 : 0].tagName, "svg");
      assert.equal(button.children[iconAfter ? 0 : 1].className, "ytll-btn-label");
    }
    assert.equal(actions.children.some(child => child.title === "Next subtitle"), false);
    assert.ok(actions.children.some(child => child.title === "Previous pass"));
    assert.ok(actions.children.some(child => child.title === "Next pass"));
    let bubbled = 0;
    root.addEventListener("click", () => { bubbled++; });
    const click = async button => {
      button.dispatchBubbling("click");
      await new Promise(resolve => setImmediate(resolve));
    };
    const check = (block, pass, time) => {
      assert.deepEqual(plain(h.hooks.navigationState()), { block, pass });
      assert.equal(h.video.currentTime, time);
    };

    await click(next); check(1, 0, 5.75);
    await click(next); check(1, 0, 5.75);
    await click(prev); check(0, 0, 0.75);
    await click(prev); check(0, 0, 0.75);
    await click(next); check(1, 0, 5.75);
    await click(next); check(1, 0, 5.75);
    assert.equal(bubbled, 0);

    h.hooks.seed("video1", []);
    await click(prev);
    await click(next);
    assert.equal(h.video.currentTime, 5.75);
  }
});

test("HUD pass controls navigate within and across blocks and clamp at both ends", async () => {
  for (const mobile of [false, true]) {
    const h = createHarness({ player: true, mobile });
    h.hooks.seed("video1", [
      { start: 1, end: 2, sourceText: "one", targetText: "one" },
      { start: 6, end: 7, sourceText: "two", targetText: "two" }
    ], 1);
    h.hooks.ensureHudMounted();
    const root = (mobile ? h.documentElement : h.player).children
      .find(child => child.id === "yt-lang-loop-hud");
    const actions = hudActions(root);
    assert.equal(actions.children.some(child => /^(Pause|Resume) Loop$/.test(child.textContent)), false);
    const prev = actions.children.find(child => child.title === "Previous pass");
    const next = actions.children.find(child => child.title === "Next pass");
    for (const [button, label] of [[prev, "Previous pass"], [next, "Next pass"]]) {
      assert.equal(button.title, label);
      assert.equal(button["aria-label"], label);
      assert.notEqual(button.className, "ytll-mobile-only");
    }
    let bubbled = 0;
    root.addEventListener("click", () => { bubbled++; });
    const click = async (button, block, pass, time) => {
      button.dispatchBubbling("click");
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(plain(h.hooks.navigationState()), { block, pass });
      assert.equal(h.video.currentTime, time);
    };
    await click(prev, 0, 0, 0.75);
    await click(next, 0, 1, 0.75);
    await click(prev, 0, 0, 0.75);
    await click(next, 0, 1, 0.75);
    await click(next, 0, 2, 0.75);
    await click(next, 1, 0, 5.75);
    await click(prev, 0, 2, 0.75);
    await click(next, 1, 0, 5.75);
    await click(next, 1, 1, 5.75);
    await click(next, 1, 2, 5.75);
    await click(next, 1, 2, 5.75);
    assert.equal(bubbled, 0);
    h.hooks.seed("video1", []);
    await click(next, 0, 0, 5.75);
    await click(prev, 0, 0, 5.75);
  }
});

test("the HUD reports finished loops without a pause or resume control", () => {
  for (const mobile of [false, true]) {
    const h = createHarness({ player: true, mobile });
    h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "hello", targetText: "مرحبا" }]);
    h.hooks.setEnabled(true);
    h.hooks.disableLoop();
    h.changeSettings(h.hooks.settingsSnapshot());
    const root = (mobile ? h.documentElement : h.player).children
      .find(child => child.id === "yt-lang-loop-hud");
    const actions = hudActions(root);
    assert.equal(h.hooks.statusText(), "Loop Finished (1.00x)");
    assert.equal(actions.children.some(child => /^(Pause|Resume) Loop$/.test(child.textContent)), false);
  }
});

test("mobile speed controls adjust only the current pass, persist, and avoid reapplying it", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 1, end: 3, sourceText: "one", targetText: "one" }]);
  h.hooks.ensureHudMounted();
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const actions = hudActions(root);
  const dec = actions.children.find(child => child.title === "Decrease current pass speed");
  const inc = actions.children.find(child => child.title === "Increase current pass speed");
  for (const [button, label] of [[dec, "Decrease current pass speed"], [inc, "Increase current pass speed"]]) {
    assert.equal(button.className, "ytll-mobile-only");
    assert.equal(button.title, label);
    assert.equal(button["aria-label"], label);
  }
  let bubbled = 0;
  root.addEventListener("click", () => { bubbled++; });
  inc.dispatchBubbling("click");
  assert.equal(h.storageWrites.length, 0);
  h.hooks.setEnabled(true);
  h.hooks.setPass(1);
  h.hooks.setPlaybacks([{ audio: "source", subtitles: "off", speed: 0.9 },
    { audio: "target", subtitles: "target", speed: 0.75 }]);
  h.changeSettings(h.hooks.settingsSnapshot());
  const readout = actions.children.find(child => child.className === "ytll-speed-readout");
  assert.equal(readout.textContent, "0.75x");
  inc.dispatchBubbling("click");
  assert.equal(readout.textContent, "0.80x");
  assert.equal(h.storageWrites.at(-1).settings.playbacks[1].speed, 0.8);
  assert.equal(h.storageWrites.at(-1).settings.playbacks[0].speed, 0.9);
  assert.equal(h.video.playbackRate, 0.8);
  assert.match(h.hooks.statusText(), /Pass 2\/3.*0\.80x/);
  dec.dispatchBubbling("click");
  assert.equal(h.storageWrites.at(-1).settings.playbacks[1].speed, 0.75);
  for (let i = 0; i < 12; i++) dec.dispatchBubbling("click");
  assert.equal(h.video.playbackRate, 0.25);
  for (let i = 0; i < 36; i++) inc.dispatchBubbling("click");
  assert.equal(h.video.playbackRate, 2.05);
  assert.equal(h.storageWrites.at(-1).settings.playbacks[1].speed, 2.05);
  for (let i = 0; i < 29; i++) inc.dispatchBubbling("click");
  assert.equal(h.storageWrites.at(-1).settings.playbacks[1].speed, 3.5);
  for (let i = 0; i < 15; i++) inc.dispatchBubbling("click");
  assert.equal(h.video.playbackRate, 4);
  assert.equal(h.storageWrites.at(-1).settings.playbacks[1].speed, 4);
  const saved = h.storageWrites.at(-1).settings;
  h.changeSettings(saved);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.video.playbackRate, 4);
  assert.equal(h.pageRequests.filter(request => request.action === "APPLY_PASS").length, 0);
  assert.equal(bubbled, 0);

  h.hooks.setPlaybacks([]);
  h.hooks.setPass(0);
  inc.dispatchBubbling("click");
  assert.deepEqual(h.storageWrites.at(-1).settings.playbacks[0],
    { audio: "target", subtitles: "target", speed: 1.05 });
  h.hooks.disableLoop();
  h.video.playbackRate = 1;
  inc.dispatchBubbling("click");
  assert.equal(h.video.playbackRate, 1);
  assert.equal(h.storageWrites.at(-1).settings.playbacks[0].speed, 1.1);
});

test("mobile speed readout follows pass navigation", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "one", targetText: "one" }]);
  h.hooks.setPlaybacks([{ audio: "source", subtitles: "off", speed: 0.9 },
    { audio: "target", subtitles: "target", speed: 0.75 }]);
  h.hooks.setEnabled(true);
  h.changeSettings(h.hooks.settingsSnapshot());
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const actions = hudActions(root);
  const readout = actions.children.find(child => child.className === "ytll-speed-readout");
  assert.equal(readout.textContent, "0.90x");
  actions.children.find(child => child.title === "Next pass").dispatchBubbling("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(readout.textContent, "0.75x");
});

test("mobile speed changes recalculate a playing dub without interrupting it", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "one", targetText: "one" }]);
  h.hooks.prepareDub();
  h.hooks.setOverflowBehavior("speedup");
  h.hooks.addDubAudio(0);
  h.video.paused = false;
  h.video.currentTime = 1;
  h.audios[0].duration = 4;
  h.hooks.syncDubPlayback(h.video);
  await new Promise(resolve => setImmediate(resolve));
  const audio = h.audios[0];
  assert.equal(audio.paused, false);
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const actions = hudActions(root);
  const inc = actions.children.find(child => child.title === "Increase current pass speed");
  inc.dispatchBubbling("click");
  assert.equal(h.video.playbackRate, 1.05);
  assert.equal(audio.playbackRate, 1.05 * 1.45);
  const src = audio.src;
  h.changeSettings(h.storageWrites.at(-1).settings);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio.paused, false);
  assert.equal(audio.src, src);
  assert.equal(h.pageRequests.filter(request => request.action === "APPLY_PASS").length, 0);

  h.hooks.setPlaybacks([{ audio: "target", subtitles: "target", speed: 3 }]);
  inc.dispatchBubbling("click");
  assert.equal(h.video.playbackRate, 3.05);
  assert.equal(audio.playbackRate, 4);
  h.hooks.setOverflowBehavior("wait");
  inc.dispatchBubbling("click");
  assert.equal(audio.playbackRate, 3.1);
  h.hooks.finishDubForBoost();
  h.hooks.setPlaybacks([{ audio: "target", subtitles: "target", speed: 1.1 }]);
  inc.dispatchBubbling("click");
  assert.equal(h.video.playbackRate, 2.5);
  assert.equal(h.storageWrites.at(-1).settings.playbacks[0].speed, 1.15);
});

test("mobile language swap flips passes and reparses manual SRT without duplicate pass application", async () => {
  for (const raw of ["1\n00:00:00,000 --> 00:00:02,000\nHello\nمرحبا", ""]) {
    const h = createHarness({ player: true, mobile: true });
    h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "Hello", targetText: "مرحبا" }]);
    h.hooks.loadManualSrt(raw, raw ? null :
      [{ start: 0, end: 2, sourceText: "Hello", targetText: "مرحبا" }]);
    h.hooks.setPlaybacks([
      { audio: "target", subtitles: "source", speed: 1 },
      { audio: "source", subtitles: "both", speed: 3.5 },
      { audio: "target", subtitles: "off", speed: 1 }
    ]);
    h.hooks.setEnabled(true);
    h.hooks.ensureHudMounted();
    const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
    const actions = hudActions(root);
    const button = actions.children.find(child => child.title === "Swap target and source languages");
    const icon = button.children[0];
    assert.equal(icon.tagName, "svg");
    assert.equal(button.className, "ytll-mobile-only");
    assert.equal(button["aria-label"], button.title);
    assert.equal(button.textContent, "EN→AR");
    let bubbled = 0;
    root.addEventListener("click", () => { bubbled++; });
    button.dispatchBubbling("click");
    await new Promise(resolve => setImmediate(resolve));
    const saved = h.storageWrites.find(write => write.settings).settings;
    assert.equal(saved.sourceLang, "ar");
    assert.equal(saved.targetLang, "en");
    assert.deepEqual(saved.playbacks, [
      { audio: "source", subtitles: "target", speed: 1 },
      { audio: "target", subtitles: "both", speed: 3.5 },
      { audio: "source", subtitles: "off", speed: 1 }
    ]);
    assert.equal(button.textContent, "AR→EN");
    assert.equal(button.children[0], icon);
    assert.equal(h.hooks.currentCues()[0].sourceText, "مرحبا");
    assert.equal(h.hooks.currentCues()[0].targetText, "Hello");
    assert.equal(bubbled, 0);
    const count = h.pageRequests.filter(request => request.action === "APPLY_PASS").length;
    h.changeSettings(saved);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.pageRequests.filter(request => request.action === "APPLY_PASS").length, count);
    assert.equal(button.textContent, "AR→EN");
  }
});

test("mobile language swap reloads non-SRT captions with the swapped source despite stale stored settings", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "stale", targetText: "old" }]);
  h.hooks.setEnabled(true);
  h.setStored({ settings: { sourceLang: "en", targetLang: "ar" } });
  const raw = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "مرحبا" }] }] });
  h.setFetchCaptions(async () => ({ ok: true, raw }));
  h.hooks.ensureHudMounted();
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const button = hudActions(root).children
    .find(child => child.title === "Swap target and source languages");
  button.dispatchBubbling("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.pageRequests.find(request => request.action === "FETCH_SOURCE_EVENTS").payload.langCode, "ar");
  assert.equal(h.hooks.currentCues()[0].sourceText, "مرحبا");
  assert.equal(h.hooks.settingsSnapshot().sourceLang, "ar");
  assert.equal(h.hooks.settingsSnapshot().targetLang, "en");
  assert.equal(button.textContent, "AR→EN");
  const generated = h.pageRequests.find(request => request.action === "GENERATE_BILINGUAL_SRT");
  assert.equal(generated.payload.sourceLang, "ar");
  assert.equal(generated.payload.targetLang, "en");
  const count = h.pageRequests.filter(request => request.action === "APPLY_PASS").length;
  h.changeSettings(h.storageWrites.find(write => write.settings).settings);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.pageRequests.filter(request => request.action === "APPLY_PASS").length, count);
});

test("language swap reports save failures and restores the previous direction", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "Hello", targetText: "مرحبا" }]);
  h.hooks.loadManualSrt("", [{ start: 0, end: 2, sourceText: "Hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  h.setStorageError(new Error("Storage unavailable"));
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const button = hudActions(root).children
    .find(child => child.title === "Swap target and source languages");
  button.dispatchBubbling("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.textContent, "EN→AR");
  assert.equal(h.hooks.settingsSnapshot().sourceLang, "en");
  assert.equal(h.hooks.settingsSnapshot().targetLang, "ar");
  assert.equal(h.hooks.currentCues()[0].sourceText, "Hello");
  assert.match((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).dubError, /Storage unavailable/);
});

test("language swap ignores repeated clicks while saving", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "Hello", targetText: "مرحبا" }]);
  h.hooks.loadManualSrt("", [{ start: 0, end: 2, sourceText: "Hello", targetText: "مرحبا" }]);
  h.hooks.setEnabled(true);
  let finishSave;
  h.setStorageWriteWait(value => value.settings
    ? new Promise(resolve => { finishSave = resolve; }) : Promise.resolve());
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const button = hudActions(root).children
    .find(child => child.title === "Swap target and source languages");
  button.dispatchBubbling("click");
  button.dispatchBubbling("click");
  assert.equal(h.storageWrites.filter(write => write.settings).length, 1);
  finishSave();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.textContent, "AR→EN");
  assert.equal(button.disabled, false);
  assert.equal(h.hooks.currentCues()[0].sourceText, "مرحبا");
});

test("a failed swap restarts an interrupted caption load in the original language", async () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", []);
  h.hooks.setEnabled(true);
  h.hooks.setTranslationKey("key");
  h.setStorageError(new Error("Storage unavailable"));
  const raw = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "Hello" }] }] });
  h.setFetchCaptions(async () => ({ ok: true, raw }));
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const button = hudActions(root).children
    .find(child => child.title === "Swap target and source languages");
  button.dispatchBubbling("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.pageRequests.find(request => request.action === "FETCH_SOURCE_EVENTS").payload.langCode, "en");
  assert.equal(h.hooks.currentCues()[0].sourceText, "Hello");
  assert.equal(button.textContent, "EN→AR");
  assert.match((await h.message({ type: "YTLL_GET_TRANSCRIPT" })).dubError, /Storage unavailable/);
});

test("an external language change updates the mobile swap label even when disabled", () => {
  const h = createHarness({ player: true, mobile: true });
  h.hooks.seed("video1", []);
  const root = h.documentElement.children.find(child => child.id === "yt-lang-loop-hud");
  const button = hudActions(root).children
    .find(child => child.title === "Swap target and source languages");
  h.changeSettings({ ...h.hooks.settingsSnapshot(), sourceLang: "fr", targetLang: "en" });
  assert.equal(button.textContent, "FR→EN");
});

test("publishes loaded SRT cues and generated translations", async () => {
  const h = createHarness();
  h.setStored({ srt_video1: structuredClone(sampleCues) });
  await h.hooks.initForCurrentVideo();
  assert.equal(h.updates.at(-1).cues.length, 3);

  h.hooks.seed("video1", structuredClone(sampleCues));
  h.hooks.allowCache();
  h.setPageResult({
    ok: true,
    srt: "1\n00:00:02,000 --> 00:00:04,000\nsecond\n\n" +
      "2\n00:00:02,000 --> 00:00:04,000\ntranslated\n"
  });
  await h.hooks.reloadGeneratedCaptions("video1", { sourceLang: "en", targetLang: "ar" }, 0);
  assert.equal(h.updates.at(-1).cues[1].targetText, "translated");
  assert.equal(h.cacheWrites.at(-1).cues[1].targetText, "translated");
});

test("video cache messages carry the translation level and changing it reloads non-SRT cues", async () => {
  const h = createHarness();
  h.setStored({ ttsSettings: { translationLevel: "simple" } });
  await h.hooks.loadSettings();
  h.setCachedVideo({ ok: true, found: true, cues: structuredClone(sampleCues) });
  await h.hooks.initForCurrentVideo();
  assert.equal(h.cacheRequests.at(-1).type, "YTLL_VIDEO_CACHE_GET");
  assert.equal(h.cacheRequests.at(-1).translationLevel, "simple");
  await h.message({ type: "YTLL_GET_VIDEO_STATUS" });
  assert.equal(h.cacheRequests.at(-1).translationLevel, "simple");

  h.hooks.seed("video1", structuredClone(sampleCues));
  h.hooks.allowCache();
  h.setPageResult({
    ok: true,
    srt: "1\n00:00:02,000 --> 00:00:04,000\nsecond\n\n" +
      "2\n00:00:02,000 --> 00:00:04,000\ntranslated\n"
  });
  await h.hooks.reloadGeneratedCaptions("video1", { sourceLang: "en", targetLang: "ar" }, 0);
  assert.equal(h.cacheWrites.at(-1).translationLevel, "simple");

  const reloaded = [{ start: 0, end: 2, sourceText: "first", targetText: "simple one" }];
  h.hooks.seed("video1", structuredClone(sampleCues));
  h.hooks.setEnabled(true);
  h.setCachedVideo({ ok: true, found: true, cues: structuredClone(reloaded) });
  h.changeTts({ translationLevel: "natural" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.cacheRequests.at(-1).type, "YTLL_VIDEO_CACHE_GET");
  assert.equal(h.cacheRequests.at(-1).translationLevel, "natural");
  assert.equal(h.hooks.currentCues()[0].targetText, "simple one");
});

test("changing the translation level leaves manual SRT cues untouched", async () => {
  const h = createHarness();
  h.hooks.seed("video1", []);
  h.hooks.loadManualSrt("raw", structuredClone(sampleCues));
  h.hooks.setEnabled(true);
  const before = h.cacheRequests.length;
  h.changeTts({ translationLevel: "simple" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.cacheRequests.length, before);
  assert.deepEqual(plain(h.hooks.currentCues()), sampleCues);
});

test("publishes cue resets on reload and preserves cues when cache is cleared", async () => {
  const h = createHarness();
  h.hooks.seed("video1", structuredClone(sampleCues));
  await h.message({ type: "YTLL_VIDEO_CACHE_CLEARED" });
  assert.equal(h.updates.at(-1).cues.length, 3);
  h.hooks.reloadCaptionsForCurrentVideo();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(h.updates.at(-1).cues), []);
});

test("caches new translations after clearing the current video cache", async () => {
  const h = createHarness();
  h.hooks.seed("video1", structuredClone(sampleCues));
  await h.message({ type: "YTLL_VIDEO_CACHE_CLEARED" });
  h.setTranslate(async () => ({ ok: true, translations: { 1: "new translation" } }));
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.cacheWrites.length, 1);
  assert.equal(h.cacheWrites[0].cues[1].targetText, "new translation");
});

test("publishes an update after video cache persistence", async () => {
  const h = createHarness();
  h.hooks.seed("video1", structuredClone(sampleCues));
  const updateCount = h.updates.length;
  await h.hooks.saveCache();
  assert.equal(h.updates.length, updateCount + 1);
  assert.equal(h.updates.at(-1).translatedCount, 1);
});

test("parseSubtitles strips inline and standalone non-speech annotations", () => {
  const h = createHarness();
  h.hooks.setLanguages("en", "ar");

  const json1 = JSON.stringify({
    events: [
      { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "hello [music] world" }] },
      { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: "[applause]" }] },
      { tStartMs: 4000, dDurationMs: 2000, segs: [{ utf8: "test (laughter) speech" }] },
      { tStartMs: 6000, dDurationMs: 2000, segs: [{ utf8: "*sighs* okay" }] },
      { tStartMs: 8000, dDurationMs: 2000, segs: [{ utf8: "♪ music only ♪" }] }
    ]
  });

  const cues1 = h.hooks.parseSubtitles(json1);
  assert.equal(cues1.length, 4);
  assert.equal(cues1[0].text, "hello world");
  assert.equal(cues1[1].text, "test speech");
  assert.equal(cues1[2].text, "okay");
  assert.equal(cues1[3].text, "music only");
});

test("segmentRawEvents strips non-speech annotations from events", () => {
  const h = createHarness();
  const events = [
    { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "first [music]" }] },
    { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: "second (snorts) part" }] },
    { tStartMs: 4000, dDurationMs: 8000, segs: [{ utf8: "third" }] }
  ];

  const segments = h.hooks.segmentRawEvents(events);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].sourceText, "first second part third");
});

test("stripNonSpeechAnnotations removes bracket tags, notes, and sound descriptions", () => {
  const h = createHarness();

  assert.equal(h.hooks.stripNonSpeechAnnotations("hello [music] world"), "hello world");
  assert.equal(h.hooks.stripNonSpeechAnnotations("[applause]"), "");
  assert.equal(h.hooks.stripNonSpeechAnnotations("test (laughter) text"), "test text");
  assert.equal(h.hooks.stripNonSpeechAnnotations("*sighs* okay"), "okay");
  assert.equal(h.hooks.stripNonSpeechAnnotations("♪ ♫ notes ♪"), "notes");
  assert.equal(h.hooks.stripNonSpeechAnnotations("hello [موسيقى] world"), "hello world");
  assert.equal(h.hooks.stripNonSpeechAnnotations("text (تصفيق) more"), "text more");
  assert.equal(h.hooks.stripNonSpeechAnnotations("(The Act Man) spoke"), "(The Act Man) spoke");
  assert.equal(h.hooks.stripNonSpeechAnnotations("text (cheering) more"), "text more");
  assert.equal(h.hooks.stripNonSpeechAnnotations("test\n(laughter)\nmore"), "test more");
});

test("caption filler removal respects language, words, and measurement units", () => {
  const { hooks } = createHarness();
  for (const [text, lang, expected] of [
    ["Um, I think, uh, so", "en", "I think, so"],
    ["Hmm.", "en", ""],
    ["Er, well", "en", "well"],
    ["I am in the ER.", "en", "I am in the ER."],
    ["5 mm hum uh-oh", "en", "5 mm hum uh-oh"],
    ["um er", "pt", "um er"],
    ["um er", "de", "um er"],
    ["أصبحت أمّاً ممّا إمّا 5 مم", "ar", "أصبحت أمًّا ممّا إمّا 5 مم"]
  ]) {
    assert.equal(hooks.stripNonSpeechAnnotations(text, lang), expected);
  }
});

test("SRT parsing and video cache loading normalize Arabic orthography", async () => {
  const h = createHarness();
  const srt = "1\n00:00:00,000 --> 00:00:01,000\nHello\nشكراً\n";
  assert.equal(h.hooks.parseSrt(srt)[0].targetText, "شكرًا");
  h.setCachedVideo({ ok: true, found: true, cues: [
    { start: 0, end: 1, sourceText: "شكراً", targetText: "حقّاً" }
  ] });
  await h.hooks.initForCurrentVideo();
  assert.equal(h.hooks.currentCues()[0].sourceText, "شكرًا");
  assert.equal(h.hooks.currentCues()[0].targetText, "حقًّا");
});

test("subtitle overlay normalizes legacy Arabic cue text", () => {
  const h = createHarness();
  h.hooks.seed("video1", [{ start: 0, end: 2, sourceText: "شكراً", targetText: "حقّاً" }]);
  const overlay = {}, source = {}, target = {};
  h.hooks.setOverlay(overlay, source, target);
  h.hooks.renderCustomSubtitle();
  assert.equal(source.textContent, "شكرًا");
  assert.equal(target.textContent, "حقًّا");
});

test("translation queue ignores filler-only cues and cleans retained source and context", async () => {
  const h = createHarness();
  let request;
  h.setTranslate(async message => {
    request = message;
    return { ok: true, translations: { 1: "مرحبًا" } };
  });
  h.hooks.seed("video1", [
    { start: 0, end: 1, sourceText: "Hmm.", targetText: "" },
    { start: 1, end: 2, sourceText: "Um, hello", targetText: "" }
  ]);
  h.hooks.enableTranslation();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(request.items.length, 1);
  assert.equal(request.items[0].index, 1);
  assert.equal(request.items[0].text, "hello");
  assert.deepEqual(plain(request.items[0].prevContext), []);
});

test("source caption and dub key normalization removes only language-safe filler tokens", () => {
  const h = createHarness();
  assert.equal(h.hooks.cleanCaptionText("Um, hello, hmm!", "en"), "hello!");
  assert.equal(h.hooks.cleanCaptionText("um er 5 mm ER hum", "fr"), "um er 5 mm ER hum");
  assert.equal(h.hooks.cleanCaptionText("شكراً همم هم أم أمم ممّا إمّا", "ar"),
    "شكرًا هم أم أمم ممّا إمّا");
  assert.equal(h.hooks.cueTargetText({ targetText: "شكراً همم هم أم أمم ممّا إمّا" }),
    "شكرًا هم أم أمم ممّا إمّا");
  const cue = { start: 0 };
  assert.equal(
    h.hooks.makeDubCueKey(cue, 0, "شكراً um"),
    h.hooks.makeDubCueKey(cue, 0, "شكرًا")
  );
});
