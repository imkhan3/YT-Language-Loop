const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createHarness() {
  const updates = [];
  const cacheWrites = [];
  const pageRequests = [];
  let messageListener;
  let storageListener;
  let translate = async () => ({ ok: true, translations: {} });
  let pageResult;
  let fetchCaptions;
  let cachedVideo;
  let windowMessageListener;
  let stored = {};
  let seekListener;
  let currentTime = 0;
  const video = {
    dataset: {},
    paused: true,
    muted: false,
    addEventListener(type, listener) {
      if (type === "seeked") seekListener = listener;
    },
    removeEventListener() {},
    get currentTime() { return currentTime; },
    set currentTime(value) {
      currentTime = value;
      queueMicrotask(() => seekListener?.());
    }
  };
  const window = {
    location: { href: "https://www.youtube.com/watch?v=video1" },
    addEventListener(type, listener) {
      if (type === "message") windowMessageListener = listener;
    },
    postMessage(message) {
      pageRequests.push(message);
      if (message.action === "FETCH_SOURCE_EVENTS" && fetchCaptions) {
        Promise.resolve(fetchCaptions(message.payload.langCode)).then(result => windowMessageListener({
          source: window,
          data: { source: "yt-lang-loop-page", id: message.id, result }
        }));
      } else if (message.action === "GENERATE_BILINGUAL_SRT" && pageResult) {
        queueMicrotask(() => windowMessageListener({
          source: window,
          data: { source: "yt-lang-loop-page", id: message.id, result: pageResult }
        }));
      }
    }
  };
  const document = {
    readyState: "loading",
    head: { appendChild() {} },
    createElement() { return {}; },
    addEventListener() {},
    getElementById() { return null; },
    querySelector() { return video; }
  };
  const browser = {
    runtime: {
      getURL: value => value,
      onMessage: { addListener(listener) { messageListener = listener; } },
      async sendMessage(message) {
        if (message.type === "YTLL_TRANSCRIPT_UPDATED") updates.push(message);
        if (message.type === "YTLL_TRANSLATE_BATCH") return translate(message);
        if (message.type === "YTLL_VIDEO_CACHE_PUT") cacheWrites.push(message);
        if (message.type === "YTLL_VIDEO_CACHE_GET" && cachedVideo) return cachedVideo;
        return { ok: true };
      }
    },
    storage: {
      local: { async get() { return stored; } },
      onChanged: { addListener(listener) { storageListener = listener; } }
    }
  };
  const context = {
    Audio: class {
      pause() {}
      addEventListener() {}
    },
    URL,
    browser,
    document,
    window,
    console,
    structuredClone,
    setTimeout(callback, delay) { if (delay === 600) queueMicrotask(callback); return 1; },
    clearTimeout() {},
    setInterval() { return 1; },
    clearInterval() {}
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "content.js"), "utf8")
    .replace(/\}\)\(\);\s*$/, `
      globalThis.testHooks = {
        seed(videoId, newCues, blockSize = 5) {
          currentVideoId = videoId;
          cues = newCues;
          settings.enabled = false;
          settings.subtitlesPerLoop = blockSize;
          videoCacheSuppressed = true;
          usingSrt = false;
          usingGeneratedSrt = false;
          rebuildBlocksAndSync();
        },
        enableTranslation() {
          settings.enabled = true;
          ttsSettings.geminiApiKey = "test-key";
          scheduleTranslationBatches();
        },
        setTranslationKey(key) { ttsSettings.geminiApiKey = key; },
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
        initForCurrentVideo,
        reloadGeneratedCaptions,
        reloadCaptionsForCurrentVideo,
        parseSrt, segmentRawEvents, renderCustomSubtitle,
        setLanguages(source, target) { settings.sourceLang = source; settings.targetLang = target; },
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
    pageRequests,
    video,
    window,
    capture(payload) {
      return windowMessageListener({ source: window, data: {
        source: "yt-lang-loop-page", type: "TIMEDTEXT_CAPTURED", payload
      } });
    },
    setTranslate(fn) { translate = fn; },
    setPageResult(result) { pageResult = result; },
    setFetchCaptions(fn) { fetchCaptions = fn; },
    setCachedVideo(value) { cachedVideo = value; },
    changeSettings(value) { storageListener({ settings: { newValue: value } }, "local"); },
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
  h.hooks.seed("video1", structuredClone(sampleCues));
  const expected = {
    ok: true, videoId: "video1", sourceLang: "en", targetLang: "ar",
    subtitlesPerLoop: 5, currentBlockIdx: 0, activeCueIdx: 1, translatedCount: 1,
    cues: sampleCues.map((cue, index) => ({ index, ...cue }))
  };
  assert.deepEqual(plain(await h.message({ type: "YTLL_GET_TRANSCRIPT" })), expected);
  assert.deepEqual(plain(h.updates.at(-1)), { type: "YTLL_TRANSCRIPT_UPDATED", ...expected });

  h.window.location.href = "https://www.youtube.com/";
  const empty = await h.message({ type: "YTLL_GET_TRANSCRIPT" });
  assert.equal(empty.videoId, "");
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

test("seeks through block transitions and rejects invalid requests", async () => {
  const h = createHarness();
  h.hooks.seed("video1", structuredClone(sampleCues), 2);
  assert.deepEqual(plain(await h.message({ type: "YTLL_SEEK_TO_TIME", time: NaN })), {
    ok: false, reason: "A valid time and loaded subtitles are required."
  });
  assert.deepEqual(plain(await h.message({ type: "YTLL_SEEK_TO_TIME", time: 4.5 })), { ok: true });
  assert.equal(h.video.currentTime, 4.5);
  const payload = await h.message({ type: "YTLL_GET_TRANSCRIPT" });
  assert.equal(payload.currentBlockIdx, 1);
  assert.equal(payload.activeCueIdx, 2);

  h.hooks.seed("video1", []);
  assert.equal((await h.message({ type: "YTLL_SEEK_TO_TIME", time: 1 })).ok, false);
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
