const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createHarness(decodedAudio = null, AudioContext = undefined, mobile = false) {
  const sent = [];
  let pageListener;
  let storageListener;
  let messageListener;
  const revokedUrls = [];
  let pageHandler = async () => ({
    audioRes: { ok: false, reason: "No alternate audio tracks on this video" },
    subRes: { ok: true },
    caps: { audioTrackCount: 1, hasTargetAudio: false }
  });
  let runtimeHandler = async () => ({ ok: true });
  let storedSettings = {};
  let storageWriteHook = async () => {};
  let decoderRate;
  const audios = [];
  const intervals = new Map();
  const timers = new Map();
  let nextInterval = 0;
  let nextTimer = 0;
  let time = 0;
  let clockOffset = 0;
  let autoSeeked = true;
  const videoListeners = new Map();
  function emitVideo(type) {
    for (const listener of Array.from(videoListeners.get(type) || [])) listener();
  }
  let video = {
    dataset: {}, paused: true, muted: false, playbackRate: 1, volume: 1,
    pauseCount: 0, playCount: 0, seekWasPaused: null,
    get currentTime() { return time; },
    set currentTime(value) {
      time = value;
      this.seekWasPaused = this.paused;
      if (autoSeeked) queueMicrotask(() => emitVideo("seeked"));
    },
    addEventListener(type, listener) {
      if (!videoListeners.has(type)) videoListeners.set(type, new Set());
      videoListeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { videoListeners.get(type)?.delete(listener); },
    pause() { this.pauseCount++; this.paused = true; },
    play() { this.playCount++; this.paused = false; return Promise.resolve(); }
  };
  class MockAudio {
    constructor() {
      this.listeners = new Map();
      this.paused = true;
      this.ended = false;
      this.readyState = 0;
      this.currentTime = 0;
      this.duration = 1;
      this.src = "";
      this.currentSrc = "";
      this.loadCount = 0;
      this.playCount = 0;
      this.volume = 1;
      this.muted = false;
      this.playbackRate = 1;
      this.preservesPitch = true;
      audios.push(this);
    }
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(listener);
    }
    removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
    load() {
      this.loadCount++;
      this.currentSrc = this.src;
      this.readyState = 1;
      for (const listener of Array.from(this.listeners.get("loadedmetadata") || [])) listener();
    }
    play() { this.playCount++; this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
    finish() {
      this.paused = true;
      this.ended = true;
      for (const listener of Array.from(this.listeners.get("ended") || [])) {
        listener({ currentTarget: this });
      }
    }
  }
  const window = {
    location: { href: "https://www.youtube.com/watch?v=video1" },
    matchMedia() { return { matches: mobile }; },
    addEventListener(type, listener) { if (type === "message") pageListener = listener; },
    postMessage(message) {
      if (message.action === "APPLY_PASS" || message.action === "GET_CAPABILITIES" ||
          message.action === "GENERATE_BILINGUAL_SRT") {
        sent.push(message);
        Promise.resolve(pageHandler(message.payload, message.action)).then(result => pageListener({
          source: window,
          data: { source: "yt-lang-loop-page", id: message.id, result }
        }));
      }
    },
    OfflineAudioContext: class {
      constructor(channels, length, sampleRate) { decoderRate = sampleRate; }
      async decodeAudioData() { return decodedAudio; }
    },
    AudioContext
  };
  const browser = {
    runtime: {
      getURL: value => value,
      onMessage: { addListener(listener) { messageListener = listener; } },
      async sendMessage(message) {
        sent.push(message);
        return runtimeHandler(message);
      }
    },
    storage: {
      local: {
        async get() { return structuredClone(storedSettings); },
        async set(value) {
          await storageWriteHook(value);
          Object.assign(storedSettings, structuredClone(value));
        }
      },
      onChanged: { addListener(listener) { storageListener = listener; } }
    }
  };
  class MockURL extends URL {
    static createObjectURL() { return "blob:generated"; }
    static revokeObjectURL(url) { revokedUrls.push(url); }
  }
  const context = {
    window, browser, URL: MockURL, console, structuredClone,
    Date: class extends Date { static now() { return Date.now() + clockOffset; } },
    document: {
      readyState: "loading",
      head: { appendChild() {} },
      createElement() { return {}; },
      addEventListener() {},
      getElementById() { return null; },
      querySelector() { return video; }
    },
    Audio: MockAudio,
    atob: text => Buffer.from(text, "base64").toString("binary"),
    btoa: text => Buffer.from(text, "binary").toString("base64"),
    Blob,
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      if (delay === 80) queueMicrotask(() => { if (timers.delete(id)) callback(); });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(callback) { const id = ++nextInterval; intervals.set(id, callback); return id; },
    clearInterval(id) { intervals.delete(id); }
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "content.js"), "utf8")
    .replace(/\}\)\(\);\s*$/, `
      globalThis.testHooks = {
        setup(newSettings, newTts, newCues) {
          currentVideoId = "video1";
          settings = { ...structuredClone(DEFAULT_SETTINGS), ...newSettings };
          ttsSettings = { ...DEFAULT_TTS_SETTINGS, ...newTts };
          cues = newCues;
          humanTargetCheck = { videoId: currentVideoId, cues, sourceLang: settings.sourceLang,
            targetLang: settings.targetLang, done: true };
          blocks = buildBlocks(cues, settings.subtitlesPerLoop || 5);
          currentBlockIdx = 0;
          currentPassIdx = 0;
          videoCacheSuppressed = true;
        },
        setPass(index) { currentPassIdx = index; },
        setBlock(index) { currentBlockIdx = index; },
        setRetainedCues(active, loaded, starting, preloaded) {
          const key = index => makeDubCueKey(cues[index], index, cueTargetText(cues[index]));
          activeDubCueKey = key(active);
          loadedDubCueKey = key(loaded);
          startingDubCueKey = key(starting);
          preloadedDubCueKey = key(preloaded);
        },
        hasUrl(index) {
          return dubAudioUrls.has(makeDubCueKey(cues[index], index, cueTargetText(cues[index])));
        },
        setTickerState(videoId, enabled, active, waitEnd, waitBuffer) {
          currentVideoId = videoId;
          settings.enabled = enabled;
          loopActive = active;
          waitingForDubEnd = waitEnd;
          waitingForDubBuffer = waitBuffer;
          syncLoopTickerState();
        },
        normalizeTtsSettings, getActiveAzureVoice, loadSettings, pruneVideoDubVoices,
        setNormalizedTts(value) { ttsSettings = normalizeTtsSettings(value); },
        setManualSrt(value) { usingSrt = value; },
        addUrl(index, url) {
          const cue = cues[index];
          dubAudioUrls.set(makeDubCueKey(cue, index, cueTargetText(cue)), url);
        },
        cueTargetText,
        cacheCue(index) {
          const cue = cues[index];
          const key = makeDubCueKey(cue, index, cueTargetText(cue));
          storeDubCueAudio({ key, cueIdx: index, videoId: currentVideoId, generation: dubCacheGeneration }, "", "audio/wav");
        },
        shouldPrefetchAiDub, shouldUseAiDub, ensureDubPrefetchForCurrentBlock, togglePassEnabled,
        handleBlockBoundaryReached, block(index) { return blocks[index]; },
        applyDubAudioVolume, preloadNextDubCue,
        syncDubActivation, syncDubPlayback, setDubMuteActive, attachVideoListeners, stopDubPlayback,
        applyPassSettings, runTransition, seekAndWait, generateBilingualCuesForDubbing,
        buildBlocks, buildDubPhraseGroups, renderCustomSubtitle, unlockDubAudio, findBatchSilences, splitBatchAudio,
        findDubCueIndexForTime, initForCurrentVideo,
        groups(index) { return buildDubPhraseGroups(blocks[index]); },
        addGroupUrl(index, url) {
          const group = buildDubPhraseGroups(blocks[currentBlockIdx])[index];
          dubAudioUrls.set(group.key, url);
        },
        setSubtitleLines(target, source) {
          hud.subtitleOverlay = { style: {} };
          hud.subtitleTargetLine = target;
          hud.subtitleSourceLine = source;
        },
        waiting() { return waitingForDubEnd; },
        group() { return activeDubGroup; },
        queue() { return translationQueue; },
        desired() { return Array.from(dubDesiredCueKeys); },
        currentResult() { return currentPassResult; },
        currentPass() { return currentPassIdx; },
        currentBlock() { return currentBlockIdx; },
        blockStart(index) { return blocks[index].start; },
        playbackRequest() { return dubPlaybackRequest; },
        activeAudio() { return dubAudio; },
        preloadDeck() { return preloadAudio; },
        swapDecks() { const previous = dubAudio; dubAudio = preloadAudio; preloadAudio = previous; },
        setDubMute(value) { dubMuteActive = value; },
        startDubCue,
        loadGroupForPlayback(index, loaded = true) {
          const group = buildDubPhraseGroups(blocks[currentBlockIdx])[index];
          activeDubCueIdx = group.cueIndices[0];
          activeDubGroup = group;
          activeDubPassIdx = currentPassIdx;
          activeDubCueKey = group.key;
          loadedDubCueKey = loaded ? group.key : "";
          startingDubCueKey = "";
          dubAudioUrls.set(group.key, "blob:group");
          return group.key;
        },
        savedMute() { return videoMutedBeforeDub; },
        activeCue() { return activeDubCueIdx; },
        boostActive() { return deadAirBoostActive; },
        videoVoices() { return structuredClone(videoDubVoices); }
      };
    })();`);
  vm.runInNewContext(source, context);
  return {
    hooks: context.testHooks, video, window, sent, audios, revokedUrls,
    intervalCount() { return intervals.size; },
    tick() { for (const callback of [...intervals.values()]) callback(); },
    advanceTo(value) { time = value; },
    advanceClock(ms) { clockOffset += ms; },
    setAutoSeeked(value) { autoSeeked = value; },
    emitVideo,
    fireTimers(delay) {
      for (const [id, timer] of timers) {
        if (timer.delay === delay) {
          timers.delete(id);
          timer.callback();
        }
      }
    },
    volumeChange() { emitVideo("volumechange"); },
    replaceVideo(replacement) { video = replacement; },
    message(message) { return messageListener(message); },
    setPageHandler(handler) { pageHandler = handler; },
    setRuntimeHandler(handler) { runtimeHandler = handler; },
    setStoredSettings(value) { storedSettings = structuredClone(value); },
    setStorageWriteHook(fn) { storageWriteHook = fn; },
    getStoredSettings() { return structuredClone(storedSettings); },
    changeTts(value) { storageListener({ ttsSettings: { newValue: value } }, "local"); },
    changeSettings(value) { storageListener({ settings: { newValue: value } }, "local"); },
    changeVideoDubVoices(value) { storageListener({ videoDubVoices: { newValue: value } }, "local"); },
    changeBoth(settings, tts) {
      storageListener({ settings: { newValue: settings }, ttsSettings: { newValue: tts } }, "local");
    },
    decoderRate: () => decoderRate
  };
}

const passes = [
  { audio: "source", subtitles: "target", speed: 1 },
  { audio: "target", subtitles: "target", speed: 0.75 },
  { audio: "target", subtitles: "target", speed: 1 }
];

test("block pre-roll uses available silence without crossing the preceding cue", () => {
  const h = createHarness();
  const cues = [
    { start: 0.1, end: 1 },
    { start: 1.1, end: 2 },
    { start: 3, end: 4 }
  ];
  const blocks = h.hooks.buildBlocks(cues, 1);
  assert.equal(blocks[0].start, 0);
  assert.equal(blocks[1].start, 1.01);
  assert.equal(blocks[2].start, 2.75);
});

test("warms one silent audio context after unlocking and suspends it when idle", async () => {
  const contexts = [];
  class MockAudioContext {
    constructor() {
      this.state = "suspended";
      this.sampleRate = 24000;
      this.destination = {};
      this.resumeCount = 0;
      this.suspendCount = 0;
      contexts.push(this);
    }
    createBuffer(channels, length, rate) { return { channels, length, rate }; }
    createBufferSource() {
      const context = this;
      return {
        connect(destination) { context.connected = destination; },
        start() { context.source = this; }
      };
    }
    resume() { this.resumeCount++; this.state = "running"; return Promise.resolve(); }
    suspend() { this.suspendCount++; this.state = "suspended"; return Promise.resolve(); }
  }
  const h = createHarness(null, MockAudioContext);
  h.hooks.setTickerState("", true, true, false, false);
  h.hooks.unlockDubAudio();
  assert.equal(contexts.length, 0);
  h.hooks.setTickerState("video1", true, true, false, false);
  h.hooks.unlockDubAudio();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contexts.length, 1);
  assert.deepEqual(contexts[0].source.buffer, { channels: 1, length: 24000, rate: 24000 });
  assert.equal(contexts[0].source.loop, true);
  assert.equal(contexts[0].connected, contexts[0].destination);
  assert.equal(contexts[0].resumeCount, 1);
  h.hooks.setTickerState("video1", false, true, false, false);
  assert.equal(contexts[0].suspendCount, 1);
  h.hooks.setTickerState("video1", true, true, false, false);
  h.hooks.unlockDubAudio();
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].resumeCount, 2);
  h.hooks.setTickerState("", true, true, false, false);
  assert.equal(contexts[0].suspendCount, 2);
});

test("suspends the audio context if a pending resume completes after leaving the video", async () => {
  let context;
  let finishResume;
  class MockAudioContext {
    constructor() {
      context = this;
      this.state = "suspended";
      this.sampleRate = 24000;
      this.destination = {};
      this.suspendCount = 0;
    }
    createBuffer() { return {}; }
    createBufferSource() { return { connect() {}, start() {} }; }
    resume() {
      return new Promise(resolve => {
        finishResume = () => { this.state = "running"; resolve(); };
      });
    }
    suspend() { this.suspendCount++; this.state = "suspended"; return Promise.resolve(); }
  }
  const h = createHarness(null, MockAudioContext);
  h.hooks.setTickerState("video1", true, true, false, false);
  h.hooks.unlockDubAudio();
  h.hooks.setTickerState("", true, true, false, false);
  assert.equal(context.suspendCount, 1);
  finishResume();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.state, "suspended");
  assert.equal(context.suspendCount, 2);
});

test("prunes old and distant dub URLs while retaining adjacent blocks and playback decks", () => {
  const h = createHarness();
  const cues = Array.from({ length: 11 }, (_, i) => ({
    start: i, end: i + 1, sourceText: `source ${i}`, targetText: `target ${i}`
  }));
  h.hooks.setup({ playbacks: passes, subtitlesPerLoop: 1 }, { dubMode: "force", azureKey: "key" }, cues);
  cues.forEach((cue, i) => h.hooks.addUrl(i, `blob:${i}`));
  h.hooks.setBlock(6);
  h.hooks.setRetainedCues(0, 1, 2, 3);
  h.hooks.ensureDubPrefetchForCurrentBlock();
  assert.deepEqual(h.revokedUrls, ["blob:4", "blob:8", "blob:9", "blob:10"]);
  for (const index of [0, 1, 2, 3, 5, 6, 7]) assert.equal(h.hooks.hasUrl(index), true);
  for (const index of [4, 8, 9, 10]) assert.equal(h.hooks.hasUrl(index), false);
  assert.equal(h.hooks.desired().length, 2);
});

test("runs the ticker only for active loops or outstanding dub waits", () => {
  const h = createHarness();
  h.hooks.setTickerState("", true, true, false, false);
  assert.equal(h.intervalCount(), 0);
  h.hooks.setTickerState("video1", true, true, false, false);
  h.hooks.setTickerState("video1", true, true, false, false);
  assert.equal(h.intervalCount(), 1);
  h.hooks.setTickerState("video1", false, true, false, false);
  assert.equal(h.intervalCount(), 0);
  h.hooks.setTickerState("video1", true, false, true, false);
  assert.equal(h.intervalCount(), 1);
  h.hooks.setTickerState("video1", true, false, false, true);
  assert.equal(h.intervalCount(), 1);
  h.hooks.setTickerState("video1", true, false, false, false);
  assert.equal(h.intervalCount(), 0);
});

test("settings and navigation stop and restart the ticker", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "off" }, [
    { start: 0, end: 1, sourceText: "source", targetText: "target" }
  ]);
  h.hooks.setTickerState("video1", true, true, false, false);
  h.changeSettings({ enabled: false });
  assert.equal(h.intervalCount(), 0);
  h.changeSettings({ enabled: true });
  assert.equal(h.intervalCount(), 1);
  h.window.location.href = "https://www.youtube.com/";
  await h.hooks.initForCurrentVideo();
  assert.equal(h.intervalCount(), 0);
});

test("the ticker stops when the final block finishes and restarts for the next video", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes, numPlaybacks: 1 }, { dubMode: "off" }, [
    { start: 0, end: 1, sourceText: "source", targetText: "target" }
  ]);
  h.video.paused = false;
  h.video.currentTime = 1;
  h.hooks.setTickerState("video1", true, true, false, false);
  h.tick();
  assert.equal(h.intervalCount(), 0);
  await h.hooks.initForCurrentVideo();
  assert.equal(h.intervalCount(), 0);
  h.setStoredSettings({ srt_video2: [
    { start: 0, end: 1, sourceText: "next", targetText: "target" }
  ] });
  h.window.location.href = "https://www.youtube.com/watch?v=video2";
  await h.hooks.initForCurrentVideo();
  assert.equal(h.intervalCount(), 1);
});

async function startFinishedDub(cues, initialTime = 0.1) {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes, numPlaybacks: 2, subtitlesPerLoop: 5 },
    { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.setPass(1);
  cues.forEach((cue, index) => h.hooks.addUrl(index, `blob:${index}`));
  h.advanceTo(initialTime);
  h.video.paused = false;
  h.hooks.syncDubActivation(null);
  h.hooks.setTickerState("video1", true, true, false, false);
  h.tick();
  await new Promise(resolve => setImmediate(resolve));
  h.audios[0].finish();
  return h;
}

test("speeds dead air after the dub and restores pass speed before the next cue", async () => {
  const h = await startFinishedDub([
    { start: 0, end: 3, sourceText: "first", targetText: "first" },
    { start: 4, end: 5, sourceText: "second", targetText: "second" }
  ]);
  assert.equal(h.video.muted, true);
  h.tick();
  assert.equal(h.video.playbackRate, 2.5);
  assert.equal(h.hooks.boostActive(), true);
  h.advanceTo(0.5);
  h.tick();
  assert.equal(h.hooks.currentPass(), 1);
  h.advanceTo(1.5);
  h.tick();
  assert.equal(h.hooks.currentPass(), 1);
  assert.equal(h.video.playbackRate, 2.5);
  h.advanceTo(2.5);
  h.tick();
  h.advanceTo(3.5);
  h.tick();
  h.advanceTo(3.79);
  h.tick();
  assert.equal(h.video.playbackRate, 2.5);
  h.advanceTo(3.8);
  h.tick();
  assert.equal(h.video.playbackRate, 0.75);
  assert.equal(h.hooks.boostActive(), false);
  assert.equal(h.hooks.activeCue(), 0);
  h.advanceTo(4.01);
  h.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.activeCue(), 1);
  assert.equal(h.video.playbackRate, 0.75);
});

test("the boost starts and stops at the exact hysteresis thresholds", async () => {
  const h = await startFinishedDub([
    { start: 0, end: 3.8, sourceText: "first", targetText: "first" },
    { start: 4, end: 5, sourceText: "second", targetText: "second" }
  ], 3.55);
  h.tick();
  assert.equal(h.video.playbackRate, 2.5);
  h.advanceTo(3.8);
  h.tick();
  assert.equal(h.video.playbackRate, 0.75);
});

test("uses block end as the boundary and avoids boosting when too close", async () => {
  const cue = { start: 0, end: 3, sourceText: "first", targetText: "first" };
  const h = await startFinishedDub([cue]);
  h.tick();
  assert.equal(h.video.playbackRate, 2.5);
  for (const time of [1.1, 2.1, 2.83]) {
    h.advanceTo(time);
    h.tick();
  }
  assert.equal(h.video.playbackRate, 2.5);
  h.advanceTo(2.85);
  h.tick();
  assert.equal(h.video.playbackRate, 0.75);
  assert.equal(h.hooks.currentPass(), 1);

  const short = await startFinishedDub([cue], 2.6);
  short.tick();
  assert.equal(short.video.playbackRate, 0.75);
  assert.equal(short.hooks.boostActive(), false);
});

test("stopping, disabling dubbing, and large jumps cancel the dead-air boost", async () => {
  const cues = [
    { start: 0, end: 3, sourceText: "first", targetText: "first" },
    { start: 4, end: 5, sourceText: "second", targetText: "second" }
  ];
  const stopped = await startFinishedDub(cues);
  stopped.tick();
  stopped.hooks.stopDubPlayback();
  assert.equal(stopped.hooks.boostActive(), false);
  assert.equal(stopped.video.playbackRate, 0.75);

  const disabled = await startFinishedDub(cues);
  disabled.tick();
  disabled.changeTts({ dubMode: "off", azureKey: "key" });
  assert.equal(disabled.hooks.boostActive(), false);
  assert.equal(disabled.video.playbackRate, 0.75);

  const jumped = await startFinishedDub(cues);
  jumped.tick();
  jumped.advanceTo(1.5);
  jumped.tick();
  assert.equal(jumped.hooks.currentPass(), 1);
  assert.equal(jumped.hooks.boostActive(), false);

  const backwards = await startFinishedDub(cues, 1.5);
  backwards.tick();
  backwards.advanceTo(0.5);
  backwards.tick();
  assert.equal(backwards.hooks.currentPass(), 1);
  assert.equal(backwards.hooks.boostActive(), false);
});

test("normalizes the legacy Gemini key without retaining the obsolete property", () => {
  const h = createHarness();
  const normalized = h.hooks.normalizeTtsSettings({ geminiKey: "legacy" });
  assert.equal(normalized.geminiApiKey, "legacy");
  assert.equal("geminiKey" in normalized, false);
});

test("per-language voices are filtered, selected, and invalidate cached audio when changed", () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 2, sourceText: "source", targetText: "target" }];
  const voices = { ar: "ar-SA-HamedNeural", en: "en-US-AndrewNeural", invalid: 42 };
  const normalized = h.hooks.normalizeTtsSettings({ geminiKey: "legacy", voicesByLang: voices });
  assert.equal(normalized.geminiApiKey, "legacy");
  assert.deepEqual(JSON.parse(JSON.stringify(normalized.voicesByLang)), {
    ar: voices.ar, en: voices.en
  });
  assert.equal("voicesByLang" in h.hooks.normalizeTtsSettings({ voicesByLang: [] }), false);
  assert.equal(h.hooks.normalizeTtsSettings({}).azureVoice, "ar-SA-HamedNeural");

  h.hooks.setup({ enabled: false, targetLang: "ar" }, {}, cues);
  h.hooks.setManualSrt(true);
  h.hooks.setNormalizedTts({ voicesByLang: voices });
  assert.equal(h.hooks.getActiveAzureVoice(), voices.ar);
  h.hooks.addUrl(0, "blob:first");
  h.changeTts({ voicesByLang: { ...voices, ar: "ar-SA-ZariyahNeural" } });
  assert.equal(h.hooks.getActiveAzureVoice(), "ar-SA-ZariyahNeural");
  assert.deepEqual(h.revokedUrls, ["blob:first"]);
  h.hooks.addUrl(0, "blob:second");
  h.changeSettings({ enabled: false, sourceLang: "ar", targetLang: "en" });
  assert.equal(h.hooks.getActiveAzureVoice(), voices.en);
  assert.deepEqual(h.revokedUrls, ["blob:first", "blob:second"]);
  h.changeTts({ azureVoice: "en-GB-SoniaNeural", voicesByLang: voices });
  assert.equal(h.hooks.getActiveAzureVoice(), "en-GB-SoniaNeural");
});

test("monolingual voices must match the target language, but multilingual and custom voices remain usable", () => {
  const h = createHarness();
  const voicesByLang = { ar: "ar-SA-HamedNeural", en: "en-US-AndrewNeural" };
  h.hooks.setup({ targetLang: "ar" }, {}, []);
  h.hooks.setNormalizedTts({ azureVoice: "en-US-AndrewNeural", voicesByLang });
  assert.equal(h.hooks.getActiveAzureVoice(), "ar-SA-HamedNeural");
  h.hooks.setNormalizedTts({ azureVoice: "en-US-AndrewNeural", voicesByLang: { ar: "en-GB-SoniaNeural" } });
  assert.equal(h.hooks.getActiveAzureVoice(), "ar-SA-HamedNeural");
  h.hooks.setNormalizedTts({ azureVoice: "en-US-AndrewMultilingualNeural", voicesByLang });
  assert.equal(h.hooks.getActiveAzureVoice(), "en-US-AndrewMultilingualNeural");
  h.hooks.setNormalizedTts({ azureVoice: "MyCustomVoice", voicesByLang });
  assert.equal(h.hooks.getActiveAzureVoice(), "MyCustomVoice");
  h.hooks.setup({ targetLang: "en" }, {}, []);
  h.hooks.setNormalizedTts({ azureVoice: "en-GB-SoniaNeural", voicesByLang });
  assert.equal(h.hooks.getActiveAzureVoice(), "en-GB-SoniaNeural");
  h.hooks.setNormalizedTts({ azureVoice: "ar-SA-HamedNeural", voicesByLang: { en: "ar-SA-HamedNeural" } });
  assert.equal(h.hooks.getActiveAzureVoice(), "en-US-AndrewNeural");
  h.hooks.setup({ targetLang: "ar-SA" }, {}, []);
  h.hooks.setNormalizedTts({ azureVoice: "ar-EG-SalmaNeural" });
  assert.equal(h.hooks.getActiveAzureVoice(), "ar-EG-SalmaNeural");
});

test("dub synthesis requests use the effective per-language voice", async () => {
  const h = createHarness();
  h.hooks.setup({ targetLang: "en", playbacks: passes }, {}, [
    { start: 0, end: 2, sourceText: "مرحبا", targetText: "Hello" }
  ]);
  h.hooks.setNormalizedTts({
    dubMode: "force", azureKey: "key", voicesByLang: { en: "en-US-AndrewNeural" }
  });
  h.setRuntimeHandler(() => new Promise(() => {}));
  await h.message({ type: "YTLL_TTS_CACHE_CLEARED" });
  const request = h.sent.find(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH");
  assert.equal(request.voice, "en-US-AndrewNeural");
});

test("rotated voices match the target language, stay locked, and change on navigation", async () => {
  const arabicVoices = [
    "ar-EG-SalmaNeural", "ar-EG-ShakirNeural", "ar-SA-ZariyahNeural", "ar-SA-HamedNeural",
    "ar-AE-FatimaNeural", "ar-AE-HamdanNeural", "ar-JO-SanaNeural", "ar-JO-TaimNeural",
    "ar-LB-LaylaNeural", "ar-LB-RamiNeural", "ar-MA-MounaNeural", "ar-MA-JamalNeural"
  ];
  const englishVoices = [
    "en-US-JennyNeural", "en-US-GuyNeural", "en-US-AriaNeural", "en-US-DavisNeural",
    "en-GB-SoniaNeural", "en-GB-RyanNeural", "en-AU-NatashaNeural", "en-AU-WilliamNeural"
  ];
  const h = createHarness();
  assert.equal(h.hooks.normalizeTtsSettings({}).autoRotateVoice, false);
  assert.equal(h.hooks.normalizeTtsSettings({ autoRotateVoice: "true" }).autoRotateVoice, false);
  h.hooks.setup({ enabled: false, targetLang: "ar" }, {
    autoRotateVoice: true
  }, [{ start: 0, end: 2, sourceText: "Hi", targetText: "مرحبا" }]);
  const first = h.hooks.getActiveAzureVoice();
  assert.ok(arabicVoices.includes(first));
  assert.equal(h.hooks.getActiveAzureVoice(), first);
  h.window.location.href = "https://www.youtube.com/watch?v=video2";
  await h.hooks.initForCurrentVideo();
  const second = h.hooks.getActiveAzureVoice();
  assert.ok(arabicVoices.includes(second));
  assert.notEqual(second, first);
  h.hooks.setManualSrt(true);
  h.changeSettings({ enabled: false, sourceLang: "ar", targetLang: "en-US" });
  const english = h.hooks.getActiveAzureVoice();
  assert.ok(englishVoices.includes(english));
  assert.equal(h.hooks.getActiveAzureVoice(), english);
});

test("English rotated voice is reported in status and sent for synthesis", async () => {
  const h = createHarness();
  h.hooks.setup({ targetLang: "en", playbacks: passes }, {
    dubMode: "force", azureKey: "key", autoRotateVoice: true
  }, [{ start: 0, end: 2, sourceText: "مرحبا", targetText: "Hello" }]);
  const status = await h.message({ type: "YTLL_GET_VIDEO_STATUS" });
  assert.match(status.activeDubVoice, /^en-/);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.ensureDubPrefetchForCurrentBlock();
  assert.equal(h.sent.find(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH").voice,
    status.activeDubVoice);
});

test("rotation history survives reload and unsupported languages use the configured voice", async () => {
  const first = createHarness();
  first.hooks.setup({ enabled: false, targetLang: "ar" }, {
    autoRotateVoice: true
  }, []);
  const previous = first.hooks.getActiveAzureVoice();
  await new Promise(resolve => setImmediate(resolve));
  const stored = first.getStoredSettings();
  assert.equal(stored.lastRotatedVoiceByLang.ar, previous);
  assert.equal(stored.videoDubVoices["video1::ar"].voice, previous);

  const reloaded = createHarness();
  reloaded.setStoredSettings({
    ...stored,
    settings: { enabled: false, targetLang: "ar" },
    ttsSettings: { autoRotateVoice: true }
  });
  await reloaded.hooks.loadSettings();
  await reloaded.hooks.initForCurrentVideo();
  assert.equal(reloaded.hooks.getActiveAzureVoice(), previous);
  reloaded.window.location.href = "https://www.youtube.com/watch?v=video2";
  await reloaded.hooks.initForCurrentVideo();
  assert.notEqual(reloaded.hooks.getActiveAzureVoice(), previous);
  reloaded.window.location.href = "https://www.youtube.com/watch?v=video1";
  await reloaded.hooks.initForCurrentVideo();
  assert.equal(reloaded.hooks.getActiveAzureVoice(), previous);

  const expired = createHarness();
  expired.setStoredSettings({
    ...stored,
    settings: { enabled: false, targetLang: "ar" },
    ttsSettings: { autoRotateVoice: true },
    videoDubVoices: { "video1::ar": {
      voice: previous, updatedAt: Date.now() - (7 * 24 * 60 * 60 * 1000 + 1000)
    } }
  });
  await expired.hooks.loadSettings();
  await expired.hooks.initForCurrentVideo();
  assert.notEqual(expired.hooks.getActiveAzureVoice(), previous);

  const otherLanguage = createHarness();
  otherLanguage.hooks.setup({ targetLang: "fr" }, {
    autoRotateVoice: true, azureVoice: "fr-FR-DeniseNeural"
  }, []);
  assert.equal(otherLanguage.hooks.getActiveAzureVoice(), "fr-FR-DeniseNeural");
});

test("video voice pruning keeps valid recent entries and the newest 100", () => {
  const h = createHarness();
  const now = Date.now();
  const voice = "ar-EG-SalmaNeural";
  const entries = Object.fromEntries(Array.from({ length: 105 }, (_, index) =>
    [`video${index}::ar`, { voice, updatedAt: now - index }]));
  entries["expired::ar"] = { voice, updatedAt: now - 7 * 24 * 60 * 60 * 1000 - 1 };
  entries["bad::ar"] = { voice: "en-US-GuyNeural", updatedAt: now };
  entries["bad::constructor"] = { voice, updatedAt: now };
  entries["::ar"] = { voice, updatedAt: now };
  entries["bad::en::ar"] = { voice, updatedAt: now };
  entries["badtime::ar"] = { voice, updatedAt: "today" };
  const result = h.hooks.pruneVideoDubVoices(entries, now);
  assert.equal(Object.keys(result).length, 100);
  assert.ok(result["video0::ar"]);
  assert.ok(result["video99::ar"]);
  assert.equal(result["video100::ar"], undefined);
  assert.equal(result["expired::ar"], undefined);
  assert.equal(result["bad::ar"], undefined);
  assert.equal(Object.keys(h.hooks.pruneVideoDubVoices(null, now)).length, 0);
  const boundary = h.hooks.pruneVideoDubVoices({
    "boundary::ar": { voice, updatedAt: now - 7 * 24 * 60 * 60 * 1000 }
  }, now);
  assert.ok(boundary["boundary::ar"]);
});

test("shuffle persists the new per-video voice across reload", async () => {
  const h = createHarness();
  h.hooks.setup({ enabled: false, targetLang: "ar" }, { autoRotateVoice: true }, []);
  const previous = h.hooks.getActiveAzureVoice();
  const result = await h.message({ type: "YTLL_SHUFFLE_DUB_VOICE" });
  assert.equal(result.ok, true);
  assert.notEqual(result.voice, previous);
  const stored = h.getStoredSettings();
  assert.equal(stored.videoDubVoices["video1::ar"].voice, result.voice);
  const reloaded = createHarness();
  reloaded.setStoredSettings({
    ...stored,
    settings: { enabled: false, targetLang: "ar" },
    ttsSettings: { autoRotateVoice: true }
  });
  await reloaded.hooks.loadSettings();
  await reloaded.hooks.initForCurrentVideo();
  assert.equal(reloaded.hooks.getActiveAzureVoice(), result.voice);
});

test("shuffle reports a voice persistence failure", async () => {
  const h = createHarness();
  h.hooks.setup({ enabled: false, targetLang: "ar" }, { autoRotateVoice: true }, []);
  h.setStorageWriteHook(() => Promise.reject(new Error("Storage unavailable")));
  const result = await h.message({ type: "YTLL_SHUFFLE_DUB_VOICE" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /save voice rotation/);
});

test("video cache clear waits for pending voice writes; audio cache clear keeps voice locks", async () => {
  const h = createHarness();
  h.hooks.setup({ enabled: false, targetLang: "ar" }, { autoRotateVoice: true }, []);
  let finishWrite;
  h.setStorageWriteHook(value => value.lastRotatedVoiceByLang
    ? new Promise(resolve => { finishWrite = resolve; }) : Promise.resolve());
  const previous = h.hooks.getActiveAzureVoice();
  await new Promise(resolve => setImmediate(resolve));
  const clearing = h.message({ type: "YTLL_VIDEO_CACHE_CLEARED" });
  finishWrite();
  await clearing;
  assert.deepEqual(h.getStoredSettings().videoDubVoices, {});
  assert.equal(h.getStoredSettings().lastRotatedVoiceByLang.ar, previous);

  const other = createHarness();
  other.hooks.setup({ enabled: false, targetLang: "ar" }, { autoRotateVoice: true }, []);
  other.hooks.getActiveAzureVoice();
  await new Promise(resolve => setImmediate(resolve));
  const before = other.getStoredSettings().videoDubVoices;
  await other.message({ type: "YTLL_TTS_CACHE_CLEARED" });
  assert.deepEqual(other.getStoredSettings().videoDubVoices, before);
  other.changeVideoDubVoices({});
  assert.equal(Object.keys(other.hooks.videoVoices()).length, 0);
});

test("shuffle changes the locked voice, invalidates audio, and prefetches immediately", async () => {
  const h = createHarness();
  h.hooks.setup({ targetLang: "ar", playbacks: passes }, {
    dubMode: "force", azureKey: "key", autoRotateVoice: true
  }, [{ start: 0, end: 2, sourceText: "Hi", targetText: "مرحبا" }]);
  h.setRuntimeHandler(() => new Promise(() => {}));
  const oldVoice = h.hooks.getActiveAzureVoice();
  h.hooks.addUrl(0, "blob:old-voice");
  const result = await h.message({ type: "YTLL_SHUFFLE_DUB_VOICE" });
  assert.equal(result.ok, true);
  assert.notEqual(result.voice, oldVoice);
  assert.equal(result.voice, h.hooks.getActiveAzureVoice());
  assert.deepEqual(h.revokedUrls, ["blob:old-voice"]);
  const request = h.sent.find(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH");
  assert.equal(request.voice, result.voice);
});

test("shuffle starts new prefetches even when both old requests are still pending", async () => {
  const h = createHarness();
  const cues = Array.from({ length: 10 }, (_, index) => ({
    start: index * 2, end: index * 2 + 1, sourceText: `source ${index}`, targetText: `target ${index}`
  }));
  h.hooks.setup({ targetLang: "en", playbacks: passes }, {
    dubMode: "force", azureKey: "key", autoRotateVoice: true, phraseGrouping: false
  }, cues);
  const pending = [];
  h.setRuntimeHandler(message => new Promise(resolve => pending.push({ message, resolve })));
  h.hooks.ensureDubPrefetchForCurrentBlock();
  assert.equal(pending.length, 2);
  const oldVoice = pending[0].message.voice;
  const shuffled = await h.message({ type: "YTLL_SHUFFLE_DUB_VOICE" });
  assert.notEqual(shuffled.voice, oldVoice);
  assert.equal(pending.length, 4);
  assert.equal(pending[2].message.voice, shuffled.voice);
  for (const request of pending.slice(0, 2)) {
    request.resolve({ ok: true, cachedItems: request.message.items.map(item => ({
      clientKey: item.key, audioBase64: "AQI=", mimeType: "audio/wav"
    })) });
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.hasUrl(0), false);
  pending[2].resolve({ ok: true, cachedItems: pending[2].message.items.map(item => ({
    clientKey: item.key, audioBase64: "AQI=", mimeType: "audio/wav"
  })) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.hasUrl(0), true);
});

test("enabling or disabling rotation clears cached audio and uses the selected voice", () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" },
    [{ start: 0, end: 2, sourceText: "Hi", targetText: "مرحبا" }]);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.addUrl(0, "blob:manual");
  h.changeTts({ dubMode: "force", azureKey: "key", autoRotateVoice: true });
  assert.deepEqual(h.revokedUrls, ["blob:manual"]);
  const rotated = h.hooks.getActiveAzureVoice();
  assert.equal(h.sent.find(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH").voice, rotated);
  h.hooks.addUrl(0, "blob:rotated");
  h.changeTts({ dubMode: "force", azureKey: "key", autoRotateVoice: false });
  assert.deepEqual(h.revokedUrls, ["blob:manual", "blob:rotated"]);
  assert.equal(h.hooks.getActiveAzureVoice(), "ar-SA-HamedNeural");
});

test("changing rotation resumes playback paused for dub buffering", () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" },
    [{ start: 0, end: 2, sourceText: "Hi", targetText: "مرحبا" }]);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.setTickerState("video1", true, true, false, true);
  h.changeTts({ dubMode: "force", azureKey: "key", autoRotateVoice: true });
  assert.equal(h.video.paused, false);
  assert.equal(h.video.playCount, 1);
});

test("Arabic phrase synthesis uses the compatible voice instead of a stale English voice", () => {
  const h = createHarness();
  h.hooks.setup({ targetLang: "ar", playbacks: passes }, {
    dubMode: "force", azureKey: "key", azureVoice: "en-US-AndrewNeural",
    voicesByLang: { ar: "ar-SA-HamedNeural" }
  }, [{ start: 0, end: 1, sourceText: "hello", targetText: "مرحبا" }]);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.ensureDubPrefetchForCurrentBlock();
  assert.equal(h.sent.find(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH").voice,
    "ar-SA-HamedNeural");
});

test("combined language and TTS changes do not prefetch old captions", () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes, sourceLang: "en", targetLang: "ar" },
    { dubMode: "force", azureKey: "key" },
    [{ start: 0, end: 2, sourceText: "old source", targetText: "old target" }]);
  h.hooks.setPass(1);
  h.changeBoth(
    { playbacks: passes, sourceLang: "ar", targetLang: "en" },
    { dubMode: "force", azureKey: "key", geminiApiKey: "key", azureVoice: "en-US-AndrewNeural" }
  );
  assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), false);
  assert.equal(h.sent.some(message => message.type === "YTLL_TRANSLATE_BATCH"), false);
});

test("clearing audio cache revokes in-memory audio and restarts prefetch", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 2, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.addUrl(0, "blob:old");
  h.setRuntimeHandler(() => new Promise(() => {}));
  assert.equal((await h.message({ type: "YTLL_TTS_CACHE_CLEARED" })).ok, true);
  assert.deepEqual(h.revokedUrls, ["blob:old"]);
  assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), true);
});

test("clearing audio cache does not resume a video paused for dub buffering", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, [
    { start: 0, end: 1, sourceText: "source", targetText: "target" }
  ]);
  h.hooks.setTickerState("video1", true, true, false, true);
  h.setRuntimeHandler(() => new Promise(() => {}));
  await h.message({ type: "YTLL_TTS_CACHE_CLEARED" });
  assert.equal(h.video.paused, true);
  assert.equal(h.video.playCount, 0);
});

test("clearing during audio decoding prevents stale split clips from being cached", async () => {
  let finishDecode;
  const decoded = new Promise(resolve => { finishDecode = resolve; });
  const h = createHarness(decoded);
  const cues = [
    { start: 0, end: 1, sourceText: "first", targetText: "one" },
    { start: 1, end: 2, sourceText: "second", targetText: "two" }
  ];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key", phraseGrouping: false }, cues);
  let batchCount = 0;
  h.setRuntimeHandler(message => {
    if (message.type !== "YTLL_TTS_SYNTHESIZE_BATCH") return Promise.resolve({ ok: true });
    if (batchCount++ > 0) return new Promise(() => {});
    return Promise.resolve({
      ok: true,
      batchAudioBase64: "AA==",
      batchedItems: message.items.map(item => ({ clientKey: item.key }))
    });
  });
  h.hooks.ensureDubPrefetchForCurrentBlock();
  for (let i = 0; i < 10 && !h.decoderRate(); i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(h.decoderRate(), 24000);
  await h.message({ type: "YTLL_TTS_CACHE_CLEARED" });
  const samples = new Float32Array(48000).fill(0.1);
  samples.fill(0, 12000, 38000);
  finishDecode({
    sampleRate: 24000, length: samples.length, numberOfChannels: 1,
    getChannelData() { return samples; }
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sent.some(message => message.type === "YTLL_TTS_CACHE_PUT"), false);
});

test("prefetches the whole first block on the source pass without activating dub playback", () => {
  const h = createHarness();
  const cues = Array.from({ length: 5 }, (_, i) => ({
    start: i, end: i + 1, sourceText: `source ${i}`, targetText: `target ${i}`
  }));
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key", phraseGrouping: false }, cues);
  h.video.currentTime = 3.5;
  h.setRuntimeHandler(() => new Promise(() => {}));
  assert.equal(h.hooks.shouldPrefetchAiDub(), true);
  assert.equal(h.hooks.shouldUseAiDub(), false);
  h.hooks.ensureDubPrefetchForCurrentBlock();
  const batch = h.sent.find(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH");
  assert.equal(batch.items.length, 5);
  assert.equal(h.hooks.desired().length, 5);
  assert.equal(h.video.muted, false);
});

test("keeps in-flight first-block audio wanted during the pass rewind", async () => {
  const h = createHarness();
  const cues = Array.from({ length: 5 }, (_, i) => ({
    start: i, end: i + 1, sourceText: `source ${i}`, targetText: `target ${i}`
  }));
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.video.currentTime = 3.5;
  h.setRuntimeHandler(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"
    ? new Promise(() => {}) : Promise.resolve({ ok: true }));
  h.hooks.ensureDubPrefetchForCurrentBlock();
  const keys = Array.from(h.hooks.desired());
  const transition = h.hooks.runTransition(0, 1, null);
  assert.deepEqual(Array.from(h.hooks.desired()), keys);
  await transition;
  assert.deepEqual(Array.from(h.hooks.desired()), keys);
  assert.equal(h.sent.filter(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH").length, 1);
});

test("prefetch policy respects configured target passes, credentials, and native audio", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "auto", azureKey: "key" }, []);
  h.setPageHandler(async () => ({
    audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: true }
  }));
  await h.hooks.applyPassSettings(0);
  assert.equal(h.hooks.shouldPrefetchAiDub(), false);
  let finish;
  h.setPageHandler(() => new Promise(resolve => { finish = resolve; }));
  h.hooks.setPass(1);
  const pending = h.hooks.applyPassSettings(1);
  assert.equal(h.hooks.shouldPrefetchAiDub(), false);
  finish({ audioRes: { ok: true }, subRes: { ok: true }, caps: { audioTrackCount: 2, hasTargetAudio: true } });
  await pending;
  h.hooks.setup({ playbacks: [passes[0]], numPlaybacks: 1 }, { dubMode: "force", azureKey: "key" }, []);
  assert.equal(h.hooks.shouldPrefetchAiDub(), false);
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "" }, []);
  assert.equal(h.hooks.shouldPrefetchAiDub(), false);
});

test("simple auto mode overrides native dubbing and restores it in natural or off mode", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 1, sourceText: "source", targetText: "target" }];
  const simple = { dubMode: "auto", translationLevel: "simple", azureKey: "key" };
  h.hooks.setup({ playbacks: passes }, simple, cues);
  h.hooks.setManualSrt(true);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.setPageHandler(async () => ({
    audioRes: { ok: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: true }
  }));
  assert.equal(h.hooks.shouldPrefetchAiDub(), true);
  assert.equal(h.sent.some(message => message.action === "GET_CAPABILITIES"), false);
  await h.hooks.applyPassSettings(0);
  h.hooks.setPass(1);
  await h.hooks.applyPassSettings(1);
  assert.equal(h.hooks.shouldPrefetchAiDub(), true);
  assert.equal(h.hooks.shouldUseAiDub(), true);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").at(-1).payload.audioLang, "en");
  assert.equal(h.video.muted, true);

  h.changeTts({ ...simple, translationLevel: "natural" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.shouldPrefetchAiDub(), false);
  assert.equal(h.hooks.shouldUseAiDub(), false);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").at(-1).payload.audioLang, "ar");
  assert.equal(h.video.muted, false);

  h.changeTts(simple);
  assert.equal(h.hooks.shouldUseAiDub(), true);
  assert.equal(h.video.muted, true);
  h.changeTts({ ...simple, dubMode: "off" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.shouldPrefetchAiDub(), false);
  assert.equal(h.hooks.shouldUseAiDub(), false);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").at(-1).payload.audioLang, "ar");
  assert.equal(h.video.muted, false);
});

test("simple auto mode starts AI dubbing without waiting for capabilities but still requires credentials", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "auto", translationLevel: "simple", azureKey: "key" }, []);
  h.hooks.setPass(1);
  let finish;
  h.setPageHandler(() => new Promise(resolve => { finish = resolve; }));
  assert.equal(h.hooks.shouldPrefetchAiDub(), true);
  assert.equal(h.hooks.shouldUseAiDub(), true);
  const pending = h.hooks.applyPassSettings(1);
  const request = h.sent.find(message => message.action === "APPLY_PASS");
  assert.equal(request.payload.audioLang, "en");
  assert.equal(request.payload.unmutePlayer, false);
  assert.equal(h.sent.some(message => message.action === "GET_CAPABILITIES"), false);
  finish({ audioRes: { ok: true }, subRes: { ok: true }, caps: { audioTrackCount: 2, hasTargetAudio: true } });
  await pending;
  assert.equal(h.video.muted, true);
  h.changeTts({ dubMode: "auto", translationLevel: "simple", azureKey: "" });
  assert.equal(h.hooks.shouldPrefetchAiDub(), false);
  assert.equal(h.hooks.shouldUseAiDub(), false);
});

test("prefetch ignores disabled target-audio passes and resumes when one is enabled", () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: structuredClone(passes) }, { dubMode: "force", azureKey: "key" },
    [{ start: 0, end: 1, sourceText: "source", targetText: "target" }]);
  h.setRuntimeHandler(() => new Promise(() => {}));
  assert.equal(h.hooks.shouldPrefetchAiDub(), true);
  h.hooks.togglePassEnabled(1, false);
  h.hooks.togglePassEnabled(2, false);
  assert.equal(h.hooks.shouldPrefetchAiDub(), false);
  assert.equal(h.hooks.desired().length, 0);
  h.hooks.togglePassEnabled(1, true);
  assert.equal(h.hooks.shouldPrefetchAiDub(), true);
  assert.ok(h.hooks.desired().length > 0);
});

test("automatic block boundaries skip disabled passes and start each block on the first enabled pass", async () => {
  const h = createHarness();
  const configured = [
    { ...passes[0], enabled: false },
    { ...passes[0] },
    { ...passes[0], enabled: false },
    { ...passes[0] }
  ];
  h.hooks.setup({ playbacks: configured, numPlaybacks: 4, subtitlesPerLoop: 1 }, { dubMode: "off" }, [
    { start: 0, end: 1, sourceText: "first", targetText: "one" },
    { start: 3, end: 4, sourceText: "second", targetText: "two" }
  ]);
  h.hooks.setPass(1);
  h.hooks.setTickerState("video1", true, true, false, false);
  h.video.paused = false;
  h.advanceTo(1.02);
  h.tick();
  assert.equal(h.hooks.currentPass(), 3);
  await new Promise(resolve => setImmediate(resolve));
  h.advanceTo(1.02);
  h.tick();
  assert.equal(h.hooks.currentBlock(), 1);
  assert.equal(h.hooks.currentPass(), 1);
});

test("pending dub boundary respects pass changes made while audio finishes", async () => {
  const h = createHarness();
  const configured = Array.from({ length: 3 }, () => ({ ...passes[1] }));
  h.hooks.setup({ playbacks: configured }, { dubMode: "force", azureKey: "key" }, [
    { start: 0, end: 2, sourceText: "first", targetText: "one" }
  ]);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.syncDubActivation(null);
  h.hooks.loadGroupForPlayback(0);
  const audio = h.hooks.activeAudio();
  audio.paused = false;
  h.video.paused = false;
  h.hooks.handleBlockBoundaryReached(h.video, h.hooks.block(0), true);
  assert.equal(h.hooks.waiting(), true);
  h.hooks.togglePassEnabled(1, false);
  audio.finish();
  assert.equal(h.hooks.currentPass(), 2);
  await new Promise(resolve => setImmediate(resolve));
});

test("disabling a pass during a pending transition selects an enabled pass after the seek", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: structuredClone(passes) }, { dubMode: "off" }, [
    { start: 0, end: 2, sourceText: "first", targetText: "one" }
  ]);
  h.setAutoSeeked(false);
  const transition = h.hooks.runTransition(0, 1, 0);
  h.hooks.togglePassEnabled(1, false);
  h.setAutoSeeked(true);
  h.emitVideo("seeked");
  await transition;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.currentPass(), 2);
});

test("auto prefetch waits for capabilities and respects native audio; force bypasses the wait", async () => {
  for (const native of [true, false]) {
    const h = createHarness();
    h.hooks.setup({ playbacks: passes }, { dubMode: "auto", azureKey: "key" },
      [{ start: 0, end: 1, sourceText: "source", targetText: "target" }]);
    let finish;
    h.setPageHandler((payload, action) => action === "GET_CAPABILITIES"
      ? new Promise(resolve => { finish = resolve; })
      : Promise.resolve({}));
    h.setRuntimeHandler(() => new Promise(() => {}));
    assert.equal(h.hooks.shouldPrefetchAiDub(), false);
    h.hooks.ensureDubPrefetchForCurrentBlock();
    assert.equal(h.sent.filter(message => message.action === "GET_CAPABILITIES").length, 1);
    assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), false);
    finish({ audioTrackCount: 2, hasTargetAudio: native });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), !native);
  }
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" },
    [{ start: 0, end: 1, sourceText: "source", targetText: "target" }]);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.ensureDubPrefetchForCurrentBlock();
  assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), true);
  assert.equal(h.sent.some(message => message.action === "GET_CAPABILITIES"), false);
});

test("ready capabilities with zero audio tracks enable AI dubbing; unready ones keep waiting", async () => {
  for (const ready of [true, false]) {
    const h = createHarness();
    h.hooks.setup({ playbacks: passes }, { dubMode: "auto", azureKey: "key" },
      [{ start: 0, end: 1, sourceText: "source", targetText: "target" }]);
    h.setPageHandler((payload, action) => action === "GET_CAPABILITIES"
      ? Promise.resolve({ audioTrackCount: 0, hasTargetAudio: false, ready })
      : Promise.resolve({}));
    h.setRuntimeHandler(() => new Promise(() => {}));
    h.hooks.ensureDubPrefetchForCurrentBlock();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), ready);
    assert.equal(h.hooks.shouldPrefetchAiDub(), ready);
  }
});

test("single-track pass results are not permanently cached", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "off" }, []);
  h.hooks.setPass(1);
  await h.hooks.applyPassSettings(1);
  await h.hooks.applyPassSettings(1);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").length, 2);
});

test("capability responses from a previous video cannot start prefetch on the next video", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "auto", azureKey: "key" },
    [{ start: 0, end: 1, sourceText: "source", targetText: "target" }]);
  const responses = [];
  h.setPageHandler(() => new Promise(resolve => responses.push(resolve)));
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.ensureDubPrefetchForCurrentBlock();
  h.hooks.setTickerState("video2", true, true, false, false);
  responses[0]({ audioTrackCount: 1, hasTargetAudio: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), false);
  assert.equal(responses.length, 2);
  responses[1]({ audioTrackCount: 2, hasTargetAudio: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), false);
});

test("native target audio skips TTS but not YouTube subtitle generation", async () => {
  for (const mode of ["auto", "off"]) {
    const h = createHarness();
    const cues = [{ start: 0, end: 1, sourceText: "source", targetText: "" }];
    h.hooks.setup({ playbacks: passes }, { dubMode: mode, azureKey: "key" }, cues);
    const caps = { audioTrackCount: 2, hasTargetAudio: true };
    h.setPageHandler((_payload, action) => Promise.resolve(action === "GET_CAPABILITIES"
      ? caps
      : action === "GENERATE_BILINGUAL_SRT"
        ? { ok: true, srt: "1\n00:00:00,000 --> 00:00:01,000\nsource\n\n" +
          "2\n00:00:00,000 --> 00:00:01,000\ntranslated\n" }
        : { audioRes: { ok: true }, subRes: { ok: true }, caps }));
    h.hooks.ensureDubPrefetchForCurrentBlock();
    await new Promise(resolve => setImmediate(resolve));
    await h.hooks.generateBilingualCuesForDubbing(cues);
    assert.equal(h.sent.some(message => message.action === "GENERATE_BILINGUAL_SRT"), true);
    assert.equal(cues[0].targetText, "translated");
    assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), false);
  }
});

test("native target audio skips TTS while LLM subtitle translation runs", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 1, sourceText: "source", targetText: "" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "auto", azureKey: "key", geminiApiKey: "key" }, cues);
  h.setPageHandler(async () => ({ audioTrackCount: 2, hasTargetAudio: true }));
  h.setRuntimeHandler(async message => message.type === "YTLL_TRANSLATE_BATCH"
    ? { ok: true, translations: { 0: "translated" } } : { ok: true });
  h.hooks.ensureDubPrefetchForCurrentBlock();
  await new Promise(resolve => setImmediate(resolve));
  await h.hooks.generateBilingualCuesForDubbing(cues);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sent.some(message => message.type === "YTLL_TRANSLATE_BATCH"), true);
  assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), false);
  assert.equal(cues[0].targetText, "translated");
});

test("ready APPLY_PASS capabilities unblock AI dubbing despite the capability retry lock", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "auto", azureKey: "key" },
    [{ start: 0, end: 1, sourceText: "source", targetText: "target" }]);
  let ready = false;
  h.setPageHandler((payload, action) => Promise.resolve(action === "GET_CAPABILITIES"
    ? { audioTrackCount: 0, hasTargetAudio: false, ready: false }
    : { audioRes: { ok: false }, subRes: { ok: true },
        caps: { audioTrackCount: 0, hasTargetAudio: false, ready } }));
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.ensureDubPrefetchForCurrentBlock();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.shouldPrefetchAiDub(), false);
  ready = true;
  h.hooks.setPass(1);
  await h.hooks.applyPassSettings(1);
  assert.equal(h.hooks.shouldPrefetchAiDub(), true);
  assert.equal(h.sent.some(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"), true);
});

test("does not rebuild translation queue while needed batches are in flight or queued", () => {
  const h = createHarness();
  const cues = Array.from({ length: 30 }, (_, i) => ({
    start: i, end: i + 1, sourceText: `source ${i}`, targetText: ""
  }));
  h.hooks.setup({ playbacks: passes, subtitlesPerLoop: 25 },
    { dubMode: "force", azureKey: "key", geminiApiKey: "key" }, cues);
  h.setRuntimeHandler(message => message.type === "YTLL_TRANSLATE_BATCH"
    ? new Promise(() => {}) : Promise.resolve({ ok: true }));
  h.hooks.ensureDubPrefetchForCurrentBlock();
  const queue = h.hooks.queue();
  assert.equal(queue.length, 0);
  for (let i = 0; i < 10; i++) h.hooks.ensureDubPrefetchForCurrentBlock();
  assert.equal(h.hooks.queue(), queue);
  assert.equal(h.sent.filter(message => message.type === "YTLL_TRANSLATE_BATCH").length, 1);
});

test("keeps the current pass if proactive caption generation finishes after a transition", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 2, sourceText: "source", targetText: "" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  let finish;
  h.setPageHandler((payload, action) => action === "GENERATE_BILINGUAL_SRT"
    ? new Promise(resolve => { finish = resolve; })
    : Promise.resolve({
      audioRes: { ok: false, reason: "No alternate audio tracks on this video" },
      subRes: { ok: true }, caps: { audioTrackCount: 1, hasTargetAudio: false }
    }));
  const pending = h.hooks.generateBilingualCuesForDubbing(cues);
  await new Promise(resolve => setImmediate(resolve));
  h.hooks.setPass(1);
  finish({
    ok: true,
    srt: "1\n00:00:00,000 --> 00:00:02,000\nsource\n\n" +
      "2\n00:00:00,000 --> 00:00:02,000\ntranslated\n"
  });
  await pending;
  assert.equal(h.hooks.currentPass(), 1);
});

test("reuses matching applied pass configuration, but invalidates it on settings changes", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, {}, []);
  h.setPageHandler(async () => ({
    audioRes: { ok: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: true }
  }));
  await h.hooks.applyPassSettings(1);
  h.hooks.setPass(1);
  await h.hooks.applyPassSettings(1);
  h.hooks.setPass(2);
  const result = await h.hooks.applyPassSettings(2);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").length, 2);
  assert.equal(h.video.playbackRate, 1);
  assert.equal(result.audioRes.unchanged, true);
  h.changeTts({ dubMode: "off" });
  await h.hooks.applyPassSettings(2);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").length, 3);
});

test("first AI dub pass keeps the source track and restores native audio after mobile play remutes", async () => {
  const h = createHarness();
  h.window.location.href = "https://m.youtube.com/watch?v=video1";
  const playbacks = [
    { audio: "target", subtitles: "target", speed: 1 },
    { audio: "source", subtitles: "target", speed: 1 }
  ];
  h.hooks.setup({ sourceLang: "ar", targetLang: "en", playbacks, numPlaybacks: 2 },
    { dubMode: "force", azureKey: "key" }, []);
  let mutedAfterPlayerUnmute;
  h.setPageHandler(async payload => {
    if (payload.unmutePlayer) {
      h.video.muted = false;
      h.volumeChange();
      mutedAfterPlayerUnmute = h.video.muted;
    }
    return {
      audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
      caps: { audioTrackCount: 2, hasTargetAudio: true }
    };
  });
  h.hooks.attachVideoListeners();
  await h.hooks.applyPassSettings(0);
  assert.equal(h.sent.find(message => message.action === "APPLY_PASS").payload.audioLang, "ar");
  assert.equal(h.video.muted, true);
  h.video.paused = false;
  h.video.play = () => Promise.resolve().then(() => {
    h.video.paused = false;
    h.video.muted = true;
  });
  await h.hooks.runTransition(0, 1, 0);
  await new Promise(resolve => setImmediate(resolve));
  const requests = h.sent.filter(message => message.action === "APPLY_PASS");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].payload.audioLang, "ar");
  assert.equal(requests[1].payload.unmutePlayer, true);
  assert.equal(mutedAfterPlayerUnmute, false);
  assert.equal(h.video.muted, false);
  assert.equal(h.hooks.savedMute(), false);
});

test("a TTS update during transition cannot save the temporary mute", async () => {
  const h = createHarness();
  h.hooks.setup({ sourceLang: "ar", targetLang: "en", playbacks: passes },
    { dubMode: "force", azureKey: "key" }, [
      { start: 0, end: 2, sourceText: "source", targetText: "target" }
    ]);
  h.setPageHandler(async () => ({
    audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: true }
  }));
  h.hooks.attachVideoListeners();
  await h.hooks.applyPassSettings(0);
  h.video.paused = false;
  const transition = h.hooks.runTransition(0, 1, 0);
  assert.equal(h.video.muted, true);
  h.changeTts({ dubMode: "force", azureKey: "key", azureVoice: "en-US-AndrewNeural" });
  assert.equal(h.hooks.savedMute(), false);
  await transition;
  await h.hooks.runTransition(0, 0, 0);
  assert.equal(h.video.muted, false);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").at(-1).payload.unmutePlayer, true);
});

test("native mute changes are remembered and replacement video is restored when the dub ends", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, []);
  h.video.muted = true;
  h.hooks.attachVideoListeners();
  await h.hooks.applyPassSettings(0);
  assert.equal(h.sent.find(message => message.action === "APPLY_PASS").payload.unmutePlayer, false);
  h.video.muted = false;
  h.volumeChange();
  assert.equal(h.hooks.savedMute(), false);
  h.hooks.setPass(1);
  await h.hooks.applyPassSettings(1);
  const replacement = { ...h.video, dataset: {}, muted: true };
  h.replaceVideo(replacement);
  h.hooks.setDubMuteActive(false, replacement, null, false);
  assert.equal(h.video.muted, false);
  assert.equal(replacement.muted, false);
});

test("a deliberately muted video stays muted when returning to native audio", async () => {
  const h = createHarness();
  const playbacks = [
    { audio: "target", subtitles: "target", speed: 1 },
    { audio: "source", subtitles: "source", speed: 1 }
  ];
  h.hooks.setup({ playbacks, numPlaybacks: 2 }, { dubMode: "force", azureKey: "key" }, []);
  h.video.muted = true;
  h.hooks.attachVideoListeners();
  await h.hooks.applyPassSettings(0);
  h.video.paused = false;
  await h.hooks.runTransition(0, 1, 0);
  const requests = h.sent.filter(message => message.action === "APPLY_PASS");
  assert.equal(requests.length, 2);
  assert.equal(requests.at(-1).payload.unmutePlayer, false);
  assert.equal(h.video.muted, true);
});

test("attaching a replacement during a transition preserves the saved mute state", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, [
    { start: 0, end: 2, sourceText: "source", targetText: "target" }
  ]);
  h.setPageHandler(async () => ({
    audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: true }
  }));
  h.hooks.attachVideoListeners();
  await h.hooks.applyPassSettings(0);
  const transition = h.hooks.runTransition(0, 1, 0);
  h.changeTts({ dubMode: "force", azureKey: "key" });
  const replacement = { ...h.video, dataset: {}, muted: true };
  h.replaceVideo(replacement);
  h.hooks.attachVideoListeners();
  assert.equal(h.hooks.savedMute(), false);
  await transition;
  h.hooks.setDubMuteActive(false, replacement, null, false);
  assert.equal(replacement.muted, false);
});

test("reuses the source track and custom overlay for both AI dub passes", async () => {
  const h = createHarness();
  const cues = [{ start: 2, end: 3, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.addUrl(0, "blob:first");
  h.setPageHandler(async () => ({
    audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: true }
  }));
  await h.hooks.applyPassSettings(0);
  h.video.currentTime = 2.8;
  h.video.paused = false;

  const transition = h.hooks.runTransition(0, 1, 1.97);
  assert.equal(h.video.seekWasPaused, true);
  assert.equal(h.audios[1].src, "blob:first");
  assert.equal(h.audios[1].loadCount, 1);
  assert.equal(h.audios[1].playCount, 0);
  await transition;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.video.pauseCount, 1);
  assert.equal(h.video.playCount, 1);
  assert.equal(h.audios[1].playCount, 1);
  assert.equal(h.audios[0].loadCount, 0);
  assert.equal(h.hooks.activeCue(), 0);
  assert.equal(h.video.muted, true);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").length, 1);

  h.video.currentTime = 2.8;
  await h.hooks.runTransition(0, 2, 1.97);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.video.seekWasPaused, true);
  assert.equal(h.video.playCount, 2);
  assert.equal(h.audios[0].playCount, 1);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").length, 1);
});

test("seekAndWait ignores seeked events far from the target and still times out", async () => {
  const h = createHarness();
  h.setAutoSeeked(false);
  let finished = false;
  const seek = h.hooks.seekAndWait(10).then(() => { finished = true; });
  h.advanceTo(2);
  h.emitVideo("seeked");
  await Promise.resolve();
  assert.equal(finished, false);
  h.advanceTo(9);
  h.emitVideo("seeked");
  await seek;
  assert.equal(finished, true);

  finished = false;
  const timedSeek = h.hooks.seekAndWait(10).then(() => { finished = true; });
  h.advanceTo(2);
  h.emitVideo("seeked");
  await Promise.resolve();
  assert.equal(finished, false);
  h.fireTimers(2500);
  await timedSeek;
  assert.equal(finished, true);
});

test("delayed seek events and ticker jumps near a transition preserve the dub", async () => {
  for (const target of [1.97, null]) {
    const h = createHarness();
    const cues = [{ start: 2, end: 10, sourceText: "source", targetText: "target" }];
    h.hooks.setup({ playbacks: passes, numPlaybacks: 3 },
      { dubMode: "force", azureKey: "key" }, cues);
    h.hooks.addUrl(0, "blob:first");
    h.advanceTo(1.97);
    h.hooks.attachVideoListeners();
    h.hooks.setTickerState("video1", true, true, false, false);
    await h.hooks.applyPassSettings(0);
    h.video.paused = false;
    await h.hooks.runTransition(0, 1, target);
    h.tick();
    await new Promise(resolve => setImmediate(resolve));
    const audio = h.hooks.activeAudio();
    assert.equal(audio.playCount, 1);
    audio.currentTime = 0.5;
    const request = h.hooks.playbackRequest();

    h.advanceClock(500);
    h.advanceTo(2.87);
    h.tick();
    assert.equal(h.hooks.currentPass(), 1);
    assert.equal(h.hooks.playbackRequest(), request);
    h.emitVideo("seeking");
    assert.equal(h.hooks.currentPass(), 1);
    assert.equal(h.hooks.playbackRequest(), request);
    h.emitVideo("seeked");
    assert.equal(h.hooks.currentPass(), 1);
    assert.equal(h.hooks.playbackRequest(), request);
    assert.equal(h.hooks.activeCue(), 0);
    assert.equal(audio.currentTime, 0.5);
    assert.equal(audio.playCount, 1);
    assert.equal(audio.paused, false);
  }
});

test("manual scrubs stop the dub and reset the pass only across blocks", async () => {
  for (const [elapsed, position] of [[500, 4], [2300, 2.5]]) {
    const h = createHarness();
    const cues = [
      { start: 2, end: 10, sourceText: "source", targetText: "target" },
      { start: 12, end: 16, sourceText: "next", targetText: "next" }
    ];
    h.hooks.setup({ playbacks: passes, numPlaybacks: 3, subtitlesPerLoop: 1 },
      { dubMode: "force", azureKey: "key" }, cues);
    h.hooks.addUrl(0, "blob:first");
    h.hooks.attachVideoListeners();
    h.hooks.setTickerState("video1", true, true, false, false);
    await h.hooks.applyPassSettings(0);
    h.video.paused = false;
    await h.hooks.runTransition(0, 1, 2);
    await new Promise(resolve => setImmediate(resolve));
    const audio = h.hooks.activeAudio();
    audio.currentTime = 0.5;
    const request = h.hooks.playbackRequest();
    const result = h.hooks.currentResult();

    h.advanceClock(elapsed);
    h.advanceTo(position);
    h.emitVideo("seeking");
    assert.equal(h.hooks.currentPass(), 1);
    assert.equal(h.hooks.currentResult(), result);
    assert.equal(h.hooks.playbackRequest(), request + 1);
    assert.equal(audio.currentTime, 0);
    assert.equal(audio.paused, true);
    h.emitVideo("seeked");
    assert.equal(h.hooks.currentPass(), 1);
    assert.equal(h.video.playbackRate, 0.75);
    await new Promise(resolve => setImmediate(resolve));

    h.advanceTo(12);
    h.emitVideo("seeking");
    assert.equal(h.hooks.currentPass(), 0);
    assert.equal(h.hooks.currentResult(), null);
    h.emitVideo("seeked");
    assert.equal(h.hooks.currentPass(), 0);
    assert.equal(h.video.playbackRate, 1);

    h.hooks.setPass(1);
    h.advanceTo(4);
    h.emitVideo("seeked");
    assert.equal(h.hooks.currentPass(), 0);
  }
});

test("ticker detects a manual jump beyond the transition grace distance", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes, numPlaybacks: 3, subtitlesPerLoop: 1 }, { dubMode: "off" }, [
    { start: 2, end: 10, sourceText: "source", targetText: "target" },
    { start: 12, end: 16, sourceText: "next", targetText: "next" }
  ]);
  h.hooks.attachVideoListeners();
  h.hooks.setTickerState("video1", true, true, false, false);
  await h.hooks.runTransition(0, 1, 1.97);
  h.advanceClock(500);
  h.advanceTo(4.5);
  const request = h.hooks.playbackRequest();
  h.tick();
  assert.equal(h.hooks.currentPass(), 1);
  assert.equal(h.hooks.playbackRequest(), request + 1);
  h.advanceTo(12);
  h.tick();
  assert.equal(h.hooks.currentPass(), 0);
  assert.equal(h.hooks.playbackRequest(), request + 2);
});

test("short cross-block seeks during grace reset the pass and apply its settings", async () => {
  for (const method of ["events", "ticker", "ticker-while-seeking"]) {
    const h = createHarness();
    h.hooks.setup({ playbacks: passes, numPlaybacks: 3, subtitlesPerLoop: 1 }, { dubMode: "off" }, [
      { start: 2, end: 2.6, sourceText: "first" },
      { start: 3, end: 4, sourceText: "second" }
    ]);
    h.hooks.attachVideoListeners();
    h.hooks.setTickerState("video1", true, true, false, false);
    await h.hooks.runTransition(0, 1, 2);
    assert.equal(h.video.playbackRate, 0.75);
    h.advanceClock(500);
    h.advanceTo(2.8);
    if (method === "events") {
      h.emitVideo("seeking");
      assert.equal(h.hooks.currentBlock(), 1);
      assert.equal(h.hooks.currentPass(), 0);
      h.emitVideo("seeked");
    } else {
      h.video.seeking = method === "ticker-while-seeking";
      h.tick();
      if (h.video.seeking) {
        h.video.seeking = false;
        h.emitVideo("seeked");
      }
    }
    assert.equal(h.hooks.currentBlock(), 1);
    assert.equal(h.hooks.currentPass(), 0);
    assert.equal(h.video.playbackRate, 1);
  }
});

test("seeking to a block start switches blocks even when pre-roll overlaps the previous end", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes, numPlaybacks: 3, subtitlesPerLoop: 1 }, { dubMode: "off" }, [
    { start: 2, end: 2.6, sourceText: "first" },
    { start: 2.7, end: 4, sourceText: "second" }
  ]);
  h.hooks.attachVideoListeners();
  h.hooks.setTickerState("video1", true, true, false, false);
  await h.hooks.runTransition(0, 1, 2);
  h.advanceClock(500);
  h.advanceTo(h.hooks.blockStart(1));
  h.emitVideo("seeking");
  h.emitVideo("seeked");
  assert.equal(h.hooks.currentBlock(), 1);
  assert.equal(h.hooks.currentPass(), 0);
  assert.equal(h.video.playbackRate, 1);
});

test("a short gap seek during grace does not loop the previous block", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes, numPlaybacks: 3, subtitlesPerLoop: 1 }, { dubMode: "off" }, [
    { start: 2, end: 2.2, sourceText: "first" },
    { start: 3.5, end: 4, sourceText: "second" }
  ]);
  h.hooks.attachVideoListeners();
  h.hooks.setTickerState("video1", true, true, false, false);
  h.video.paused = false;
  await h.hooks.runTransition(0, 1, 2);
  h.advanceClock(500);
  h.advanceTo(2.5);
  h.emitVideo("seeking");
  h.emitVideo("seeked");
  h.advanceTo(2.6);
  h.tick();
  assert.equal(h.video.currentTime, 2.6);
  assert.equal(h.hooks.currentBlock(), 0);
  assert.equal(h.hooks.currentPass(), 1);
});

test("manual and transcript gap seeks wait for the next block start without looping", async () => {
  for (const method of ["manual", "transcript"]) {
    const h = createHarness();
    h.hooks.setup({ playbacks: passes, numPlaybacks: 3, subtitlesPerLoop: 1 }, { dubMode: "off" }, [
      { start: 2, end: 10, sourceText: "first" },
      { start: 18, end: 24, sourceText: "second" }
    ]);
    h.hooks.attachVideoListeners();
    h.hooks.setTickerState("video1", true, true, false, false);
    h.video.paused = false;
    await h.hooks.runTransition(0, 1, 2);
    h.advanceClock(500);
    if (method === "manual") {
      h.advanceTo(14);
      h.emitVideo("seeking");
      h.emitVideo("seeked");
    } else {
      assert.equal((await h.message({ type: "YTLL_SEEK_TO_TIME", time: 14 })).ok, true);
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(h.hooks.currentBlock(), 0);
    assert.equal(h.hooks.currentPass(), 1);
    for (const time of [14.5, 15, 15.5, 16, 16.5, 17, 17.5]) {
      h.advanceTo(time);
      h.tick();
      assert.equal(h.video.currentTime, time);
      assert.equal(h.hooks.currentBlock(), 0);
      assert.equal(h.hooks.currentPass(), 1);
    }
    h.advanceTo(h.hooks.blockStart(1));
    h.tick();
    assert.equal(h.hooks.currentBlock(), 1);
    assert.equal(h.hooks.currentPass(), 0);
    assert.equal(h.video.playbackRate, 1);
  }
});

test("manual seeks do not change loop state while the loop is paused", () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes, numPlaybacks: 3, subtitlesPerLoop: 1 }, { dubMode: "off" }, [
    { start: 2, end: 10, sourceText: "first" },
    { start: 12, end: 16, sourceText: "second" }
  ]);
  h.hooks.attachVideoListeners();
  h.hooks.setPass(1);
  h.hooks.setTickerState("video1", true, false, false, false);
  h.advanceTo(12);
  h.emitVideo("seeking");
  h.emitVideo("seeked");
  assert.equal(h.hooks.currentBlock(), 0);
  assert.equal(h.hooks.currentPass(), 1);
});

test("delayed keyframe seek 1.2s from the target does not restart the dub or pass", async () => {
  const h = createHarness();
  const cues = [{ start: 2, end: 10, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes, numPlaybacks: 3 },
    { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.addUrl(0, "blob:first");
  h.hooks.attachVideoListeners();
  h.hooks.setTickerState("video1", true, true, false, false);
  await h.hooks.applyPassSettings(0);
  h.video.paused = false;
  await h.hooks.runTransition(0, 1, 2);
  await new Promise(resolve => setImmediate(resolve));
  const request = h.hooks.playbackRequest();

  h.advanceTo(3.2);
  h.advanceClock(1500);
  h.emitVideo("seeking");
  h.emitVideo("seeked");
  assert.equal(h.hooks.currentPass(), 1);
  assert.equal(h.hooks.playbackRequest(), request);
});

test("ended final block on pass 0 still transitions to the next pass", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes, numPlaybacks: 3 }, { dubMode: "off" }, [
    { start: 2, end: 10, sourceText: "source", targetText: "target" }
  ]);
  h.hooks.attachVideoListeners();
  h.hooks.setTickerState("video1", true, true, false, false);
  h.video.duration = 10;
  h.advanceTo(10);
  h.video.ended = true;
  h.video.paused = true;
  const playCount = h.video.playCount;
  h.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.currentPass(), 1);
  assert.ok(h.video.currentTime < 2);
  assert.equal(h.video.playCount, playCount + 1);
});

test("auto dubbing reuses source audio when no native target track exists", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 1, sourceText: "source", targetText: "target" }];
  const differentSubtitles = [
    { ...passes[0], subtitles: "source" },
    { ...passes[1], subtitles: "target" }
  ];
  h.hooks.setup({ playbacks: differentSubtitles, numPlaybacks: 2 },
    { dubMode: "auto", azureKey: "key" }, cues);
  h.hooks.addUrl(0, "blob:first");
  h.setPageHandler(async () => ({
    audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: false }
  }));
  await h.hooks.applyPassSettings(0);
  h.hooks.setPass(1);
  await h.hooks.applyPassSettings(1);
  assert.equal(h.sent.filter(message => message.action === "APPLY_PASS").length, 1);
  assert.equal(h.hooks.shouldUseAiDub(), true);
  assert.equal(h.video.muted, true);
});

test("phrase groups respect punctuation, pause, size, duration, skipped cues and block boundaries", () => {
  const h = createHarness();
  const makeCue = (start, end, text, target = text) => ({ start, end, sourceText: text, targetText: target });
  const cues = [
    makeCue(0, 1, "one"), makeCue(1.15, 2, "two"), makeCue(2.39, 3, "three"),
    makeCue(3, 4, "four?"), makeCue(4, 5, "five"),
    makeCue(5.4, 6, "six"), makeCue(6, 7, "seven", ""),
    makeCue(7, 8, "eight"), makeCue(8, 9, "nine")
  ];
  h.hooks.setup({ subtitlesPerLoop: 8 }, { phraseGrouping: true }, cues);
  const groups = h.hooks.groups(0);
  assert.deepEqual(Array.from(groups, group => Array.from(group.cueIndices)), [[0, 1, 2], [3], [4], [5], [7]]);
  assert.deepEqual(Array.from(groups[0].segments, segment => segment.breakBeforeMs), [0, 150, 250]);
  assert.deepEqual(Array.from(h.hooks.groups(1)[0].cueIndices), [8]);
  assert.equal(h.hooks.groups(0)[0].key, groups[0].key);

  for (const punctuation of [".", "?", "!", "؟"]) {
    h.hooks.setup({}, { phraseGrouping: true }, [makeCue(0, 1, `done${punctuation}`), makeCue(1, 2, "next")]);
    assert.equal(h.hooks.groups(0).length, 2);
    h.hooks.setup({}, { phraseGrouping: true }, [makeCue(0, 1, "source", `target${punctuation}`), makeCue(1, 2, "next")]);
    assert.equal(h.hooks.groups(0).length, 2);
  }
  h.hooks.setup({}, { phraseGrouping: true }, [makeCue(0, 5, "long"), makeCue(5, 10.01, "later")]);
  assert.equal(h.hooks.groups(0).length, 2);
  h.hooks.setup({}, { phraseGrouping: true }, [makeCue(0, 5, "long"), makeCue(5, 10, "later")]);
  assert.equal(h.hooks.groups(0).length, 1);
  h.hooks.setup({}, { phraseGrouping: false }, cues.slice(0, 3));
  assert.equal(h.hooks.groups(0).length, 3);
  h.hooks.setup({}, { phraseGrouping: true }, cues.slice(0, 3));
  h.hooks.addUrl(1, "blob:override");
  assert.deepEqual(Array.from(h.hooks.groups(0), group => Array.from(group.cueIndices)), [[0], [1], [2]]);
});

test("phrase audio plays continuously, flips subtitles, and waits only at the phrase end", async () => {
  const h = createHarness();
  const cues = [
    { start: 0, end: 1, sourceText: "one", targetText: "aaa" },
    { start: 1, end: 2, sourceText: "two", targetText: "bbb" },
    { start: 2, end: 3, sourceText: "three", targetText: "ccc" },
    { start: 3.6, end: 4.5, sourceText: "four", targetText: "ddd" }
  ];
  h.hooks.setup({ playbacks: [{ audio: "target", subtitles: "target", speed: 1 }], numPlaybacks: 1 },
    { dubMode: "force", azureKey: "key", phraseGrouping: true }, cues);
  h.hooks.setTickerState("video1", true, true, false, false);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.addGroupUrl(0, "blob:phrase");
  const target = {};
  const source = {};
  h.hooks.setSubtitleLines(target, source);
  h.video.paused = false;
  h.hooks.activeAudio().duration = 2.4;
  h.advanceTo(0.1);
  h.tick();
  await new Promise(resolve => setImmediate(resolve));
  const audio = h.hooks.activeAudio();
  assert.equal(audio.playCount, 1);
  assert.equal(audio.playbackRate, 1);
  assert.deepEqual(Array.from(h.hooks.group().cueIndices), [0, 1, 2]);
  for (const [time, audioTime, expected] of [[0.7, 0.2, "aaa"], [1.3, 1, "bbb"], [1.9, 1.9, "ccc"], [2.5, 2, "ccc"]]) {
    h.advanceTo(time);
    audio.currentTime = audioTime;
    h.tick();
    assert.equal(target.textContent, expected);
    assert.equal(audio.playCount, 1);
    assert.equal(audio.paused, false);
    assert.equal(h.hooks.waiting(), false);
    assert.equal(h.hooks.boostActive(), false);
  }
  h.advanceTo(2.96);
  h.tick();
  assert.equal(h.hooks.waiting(), true);
  assert.equal(h.video.paused, true);
  audio.finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.waiting(), false);
  assert.equal(h.video.paused, false);
  h.tick();
  assert.equal(h.hooks.boostActive(), true);
  h.advanceTo(3.4);
  h.hooks.renderCustomSubtitle();
  assert.equal(target.hidden, true);
});

test("starting inside a phrase seeks the loaded audio to a proportional offset", async () => {
  const h = createHarness();
  const cues = [
    { start: 0, end: 1, sourceText: "one", targetText: "aaa" },
    { start: 1, end: 2, sourceText: "two", targetText: "bbb" },
    { start: 2, end: 3, sourceText: "three", targetText: "ccc" }
  ];
  h.hooks.setup({ playbacks: [{ audio: "target", subtitles: "target", speed: 1 }], numPlaybacks: 1 },
    { dubMode: "force", azureKey: "key", phraseGrouping: true }, cues);
  h.hooks.addGroupUrl(0, "blob:phrase");
  const audio = h.hooks.activeAudio();
  audio.duration = 6;
  audio.load = function () { this.currentSrc = this.src; };
  h.video.paused = false;
  h.advanceTo(1);
  h.hooks.syncDubPlayback(h.video);
  assert.equal(audio.playCount, 0);
  audio.readyState = 1;
  for (const listener of audio.listeners.get("loadedmetadata")) listener();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio.currentTime, 2);
  assert.equal(audio.playCount, 1);
});

test("ending a phrase can start the next nearby cue early", async () => {
  const h = createHarness();
  const cues = [
    { start: 0, end: 1, sourceText: "one", targetText: "one" },
    { start: 1, end: 2, sourceText: "two", targetText: "two" },
    { start: 2, end: 3, sourceText: "three", targetText: "three" },
    { start: 3.2, end: 4, sourceText: "four", targetText: "four" }
  ];
  h.hooks.setup({ playbacks: [{ audio: "target", subtitles: "target", speed: 1 }], numPlaybacks: 1 },
    { dubMode: "force", azureKey: "key", phraseGrouping: true }, cues);
  h.hooks.addGroupUrl(0, "blob:phrase");
  h.hooks.addUrl(3, "blob:next");
  h.video.paused = false;
  h.advanceTo(0.1);
  h.hooks.syncDubPlayback(h.video);
  await new Promise(resolve => setImmediate(resolve));
  const firstAudio = h.hooks.activeAudio();
  h.advanceTo(3.13);
  firstAudio.finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Array.from(h.hooks.group().cueIndices), [3]);
  assert.equal(h.hooks.activeAudio().playCount, 1);
});

test("changing phrase grouping stops playback, invalidates URLs and prefetches new groups", async () => {
  const h = createHarness();
  const cues = [
    { start: 0, end: 1, sourceText: "one", targetText: "one" },
    { start: 1, end: 2, sourceText: "two", targetText: "two" }
  ];
  h.hooks.setup({ playbacks: [{ audio: "target", subtitles: "target", speed: 1 }], numPlaybacks: 1 },
    { dubMode: "force", azureKey: "key", phraseGrouping: true }, cues);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.hooks.addGroupUrl(0, "blob:phrase");
  h.video.paused = false;
  h.hooks.syncDubPlayback(h.video);
  await new Promise(resolve => setImmediate(resolve));
  const audio = h.hooks.activeAudio();
  assert.equal(audio.paused, false);
  h.changeTts({ dubMode: "force", azureKey: "key", phraseGrouping: false, dubVolume: 0.8 });
  assert.equal(audio.paused, true);
  assert.ok(h.revokedUrls.includes("blob:phrase"));
  const batch = h.sent.find(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH");
  assert.equal(batch.items.length, 2);
  assert.equal(batch.items[0].segments[0].text, "one");
});

test("a buffering phrase remains wanted when a neighboring translation arrives", async () => {
  const h = createHarness();
  const cues = [
    { start: 0, end: 1, sourceText: "one", targetText: "one" },
    { start: 1, end: 2, sourceText: "two", targetText: "" }
  ];
  h.hooks.setup({ playbacks: [{ audio: "target", subtitles: "target", speed: 1 }], numPlaybacks: 1 },
    { dubMode: "force", azureKey: "key", phraseGrouping: true }, cues);
  let resolveFirst;
  h.setRuntimeHandler(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"
    ? new Promise(resolve => { if (!resolveFirst) resolveFirst = resolve; })
    : Promise.resolve({ ok: true }));
  h.hooks.setTickerState("video1", true, true, false, false);
  h.hooks.ensureDubPrefetchForCurrentBlock();
  const first = h.sent.find(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH").items[0];
  h.video.paused = false;
  h.advanceTo(0.1);
  h.hooks.syncDubPlayback(h.video);
  assert.equal(h.video.paused, true);
  cues[1].targetText = "two";
  h.hooks.ensureDubPrefetchForCurrentBlock();
  assert.ok(h.hooks.desired().includes(first.key));
  resolveFirst({ ok: true, cachedItems: [{ clientKey: first.key, audioBase64: "AA==", mimeType: "audio/mpeg" }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.video.paused, false);
  assert.equal(h.hooks.activeAudio().playCount, 1);
});

test("phrase segments survive batch splitting and individual synthesis fallback", async () => {
  const samples = new Float32Array(48000).fill(0.1);
  samples.fill(0, 12000, 38000);
  const decoded = {
    sampleRate: 24000, length: samples.length, numberOfChannels: 1,
    getChannelData() { return samples; }
  };
  const cues = [
    { start: 0, end: 1, sourceText: "one", targetText: "one" },
    { start: 1.2, end: 2, sourceText: "two", targetText: "two" },
    { start: 2.5, end: 3, sourceText: "three", targetText: "three" }
  ];
  for (const canSplit of [true, false]) {
    const h = createHarness(canSplit ? decoded : null);
    h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key", phraseGrouping: true }, cues);
    h.setRuntimeHandler(message => {
      if (message.type === "YTLL_TTS_SYNTHESIZE_BATCH") {
        return Promise.resolve({
          ok: true, batchAudioBase64: "AA==",
          batchedItems: message.items.map(item => ({ clientKey: item.key }))
        });
      }
      if (message.type === "YTLL_TTS_SYNTHESIZE") {
        return Promise.resolve({ ok: true, audioBase64: "AA==" });
      }
      return Promise.resolve({ ok: true });
    });
    h.hooks.ensureDubPrefetchForCurrentBlock();
    await new Promise(resolve => setImmediate(resolve));
    const batch = h.sent.find(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH");
    assert.equal(batch.items.length, 2);
    assert.equal(batch.items[0].segments[1].breakBeforeMs, 200);
    const request = h.sent.find(message => message.type ===
      (canSplit ? "YTLL_TTS_CACHE_PUT" : "YTLL_TTS_SYNTHESIZE"));
    assert.equal(request.segments.length, 2);
    assert.equal(request.segments[1].breakBeforeMs, 200);
  }
});

test("preloads the first cue if its audio arrives while seeking", async () => {
  const h = createHarness();
  const cues = [{ start: 2, end: 3, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.setRuntimeHandler(message => message.type === "YTLL_TTS_SYNTHESIZE_BATCH"
    ? new Promise(() => {}) : Promise.resolve({ ok: true }));
  await h.hooks.applyPassSettings(0);
  h.video.currentTime = 2.8;
  h.video.paused = false;
  const transition = h.hooks.runTransition(0, 1, 1.97);
  assert.equal(h.audios[1].loadCount, 0);
  h.hooks.cacheCue(0);
  assert.equal(h.audios[1].src, "blob:generated");
  assert.equal(h.audios[1].loadCount, 1);
  await transition;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.audios[1].playCount, 1);
});

test("starts the first cue after an asynchronously resumed video begins playing", async () => {
  const h = createHarness();
  const cues = [{ start: 2, end: 3, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.addUrl(0, "blob:first");
  await h.hooks.applyPassSettings(0);
  h.video.currentTime = 2.8;
  h.video.paused = false;
  let resume;
  h.video.play = () => new Promise(resolve => {
    resume = () => { h.video.paused = false; resolve(); };
  });
  await h.hooks.runTransition(0, 1, 1.97);
  assert.equal(h.audios[1].playCount, 0);
  resume();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.audios[1].playCount, 1);
});

test("does not resume a video that was already paused", async () => {
  const h = createHarness();
  const cues = [{ start: 2, end: 3, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.addUrl(0, "blob:first");
  await h.hooks.applyPassSettings(0);
  await h.hooks.runTransition(0, 1, 1.97);
  assert.equal(h.video.paused, true);
  assert.equal(h.video.playCount, 0);
  assert.equal(h.audios[1].playCount, 0);
});

test("switches the native track when AI dubbing cannot handle the target pass", async () => {
  for (const [mode, key, hasTargetAudio] of [
    ["off", "key", false], ["force", "", false], ["auto", "key", true]
  ]) {
    const h = createHarness();
    const cues = [{ start: 0, end: 1, sourceText: "source", targetText: "target" }];
    h.hooks.setup({ playbacks: passes }, { dubMode: mode, azureKey: key }, cues);
    h.setPageHandler(async () => ({
      audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
      caps: { audioTrackCount: 2, hasTargetAudio }
    }));
    await h.hooks.applyPassSettings(0);
    h.hooks.setPass(1);
    await h.hooks.applyPassSettings(1);
    const requests = h.sent.filter(message => message.action === "APPLY_PASS");
    assert.equal(requests.length, 2);
    assert.equal(requests[1].payload.audioLang, "ar");
  }
});

test("restores the target track if AI dubbing is disabled after source-track reuse", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 1, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.addUrl(0, "blob:first");
  h.setPageHandler(async () => ({
    audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: true }
  }));
  await h.hooks.applyPassSettings(0);
  h.hooks.setPass(1);
  await h.hooks.applyPassSettings(1);
  h.changeTts({ dubMode: "force", azureKey: "key", azureVoice: "ar-SA-ZariyahNeural" });
  h.changeTts({ dubMode: "off", azureKey: "key" });
  await new Promise(resolve => setImmediate(resolve));
  const requests = h.sent.filter(message => message.action === "APPLY_PASS");
  assert.equal(requests.length, 2);
  assert.equal(requests[1].payload.audioLang, "ar");
  assert.equal(h.video.muted, false);
});

test("does not use a source-track failure to activate auto dub while restoring native audio", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 1, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.addUrl(0, "blob:first");
  h.setPageHandler(async () => ({
    audioRes: { ok: false, reason: 'No audio track found for "en"' },
    subRes: { ok: true }, caps: { audioTrackCount: 2, hasTargetAudio: true }
  }));
  await h.hooks.applyPassSettings(0);
  h.hooks.setPass(1);
  await h.hooks.applyPassSettings(1);
  let finish;
  h.setPageHandler(() => new Promise(resolve => { finish = resolve; }));
  h.changeTts({ dubMode: "auto", azureKey: "key" });
  assert.equal(h.hooks.shouldUseAiDub(), false);
  assert.equal(h.video.muted, false);
  finish({
    audioRes: { ok: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: true }
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.hooks.shouldUseAiDub(), false);
});

test("recognizes the first cue up to 120ms before its start", () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, {}, [
    { start: 2, end: 3, sourceText: "source", targetText: "target" }
  ]);
  assert.equal(h.hooks.findDubCueIndexForTime(1.879), -1);
  assert.equal(h.hooks.findDubCueIndexForTime(1.881), 0);
  assert.equal(h.hooks.findDubCueIndexForTime(3), -1);
});

test("ignores an in-flight pass result after settings disable the extension", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, []);
  h.hooks.setPass(1);
  let finish;
  h.setPageHandler(() => new Promise(resolve => { finish = resolve; }));
  const pending = h.hooks.applyPassSettings(1);
  h.changeSettings({ enabled: false, playbacks: passes });
  finish({
    audioRes: { ok: false, reason: "No alternate audio tracks on this video" },
    subRes: { ok: true },
    caps: { audioTrackCount: 1, hasTargetAudio: false }
  });
  await pending;
  assert.equal(h.hooks.currentResult(), null);
  assert.equal(h.video.muted, false);
});

function audioBuffer(parts) {
  const rate = 24000;
  const length = parts.reduce((sum, [seconds]) => sum + Math.round(seconds * rate), 0);
  const samples = new Float32Array(length);
  let offset = 0;
  for (const [seconds, amplitude] of parts) {
    const end = offset + Math.round(seconds * rate);
    samples.fill(amplitude, offset, end);
    offset = end;
  }
  return { sampleRate: rate, numberOfChannels: 1, length, getChannelData: () => samples };
}

test("detects silence runs at the 0.55-second and 0.005 amplitude thresholds", () => {
  const h = createHarness();
  const minFrames = Math.ceil(24000 * 0.55);
  const audio = audioBuffer([
    [minFrames / 24000, 0.004], [0.01, 0.006], [0.549, 0],
    [0.01, 0.006], [minFrames / 24000, 0]
  ]);
  const runs = h.hooks.findBatchSilences(audio);
  assert.deepEqual(JSON.parse(JSON.stringify(runs)), [
    { start: 0, end: minFrames },
    { start: minFrames + 240 + 13176 + 240, end: audio.length }
  ]);
});

test("splits at silence edges with 100ms leading and 20ms trailing pads", async () => {
  const audio = audioBuffer([[0.2, 0], [0.3, 0.5], [1.1, 0], [0.35, 0.5], [0.15, 0]]);
  const h = createHarness(audio);
  const chunks = await h.hooks.splitBatchAudio("", 2);
  assert.equal(h.decoderRate(), 24000);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].byteLength, 44 + 2 * Math.round(24000 * 0.42));
  assert.equal(chunks[1].byteLength, 44 + 2 * Math.round(24000 * 0.47));
  assert.equal(new DataView(chunks[0]).getUint32(24, true), 24000);
});

test("chooses longest separators when natural pauses occur, but rejects ambiguous short runs", async () => {
  const audio = audioBuffer([[0.3, 0.5], [0.6, 0], [0.2, 0.5], [1.1, 0], [0.3, 0.5]]);
  const h = createHarness(audio);
  const chunks = await h.hooks.splitBatchAudio("", 2);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].byteLength, 44 + 2 * Math.round(24000 * 1.12));
  assert.equal(chunks[1].byteLength, 44 + 2 * Math.round(24000 * 0.40));
  const ambiguous = createHarness(audioBuffer([[0.3, 0.5], [0.6, 0], [0.2, 0.5], [0.6, 0], [0.3, 0.5]]));
  assert.equal(await ambiguous.hooks.splitBatchAudio("", 2), null);
});

test("dubVolume: 0.6 scales dubAudio.volume to video.volume * 0.6 without creating a GainNode", () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 1, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key", dubVolume: 0.6 }, cues);
  h.hooks.addUrl(0, "blob:first");
  assert.equal(h.audios[1].volume, 1);
  h.video.volume = 0.8;
  h.volumeChange();
  assert.equal(h.audios[1].volume, 1);
  h.changeTts({ dubVolume: 0.75, voice: "en-US-AvaNeural" });
  assert.equal(h.audios[1].volume, 1);
  h.hooks.setNormalizedTts({ dubVolume: 0.75 });
  assert.equal(h.audios[1].volume, 1);
});

test("dubVolume: 1.5 would attach a GainNode with gain.value = 1.5 when dubAudio plays", () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 1, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key", dubVolume: 1.5 }, cues);
  h.hooks.addUrl(0, "blob:first");
  assert.equal(h.audios[1].volume, 1);
  h.video.volume = 0.8;
  h.volumeChange();
  assert.equal(h.audios[1].volume, 1);
  h.changeTts({ dubVolume: 0.8, voice: "en-US-AvaNeural" });
  assert.equal(h.audios[1].volume, 1);
});

test("mobile gain scales both decks and tracks storage updates after a preload swap", async () => {
  let context;
  class MockAudioContext {
    constructor() {
      context = this;
      this.state = "suspended";
      this.sampleRate = 24000;
      this.destination = {};
      this.gains = new Map();
    }
    createBuffer() { return {}; }
    createBufferSource() { return { connect() {}, start() {} }; }
    createMediaElementSource(audio) {
      assert.equal(this.state, "running");
      return { connect: gain => this.gains.set(audio, gain) };
    }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    resume() { this.state = "running"; return Promise.resolve(); }
    suspend() { this.state = "suspended"; return Promise.resolve(); }
  }
  const h = createHarness(null, MockAudioContext, true);
  const cues = [
    { start: 0, end: 1, sourceText: "one", targetText: "one." },
    { start: 2, end: 3, sourceText: "two", targetText: "two." }
  ];
  h.hooks.setup({ playbacks: [{ audio: "target", subtitles: "target", speed: 1 }], numPlaybacks: 1 },
    { dubMode: "force", azureKey: "key", phraseGrouping: false, dubVolume: 0.5 }, cues);
  h.hooks.setTickerState("video1", true, true, false, false);
  h.setRuntimeHandler(() => new Promise(() => {}));
  h.video.volume = 0.8;
  h.hooks.unlockDubAudio();
  await new Promise(resolve => setImmediate(resolve));
  h.hooks.addGroupUrl(0, "blob:first");
  h.hooks.addGroupUrl(1, "blob:second");
  h.video.paused = false;
  h.advanceTo(0.1);
  h.tick();
  await new Promise(resolve => setImmediate(resolve));
  const first = h.hooks.activeAudio();
  assert.equal(context.gains.get(first).gain.value, 0.4);
  assert.equal(first.volume, 1);
  h.changeTts({ dubMode: "force", azureKey: "key", phraseGrouping: false, dubVolume: 1.5 });
  assert.equal(context.gains.get(first).gain.value, 0.8 * 1.5);
  h.hooks.preloadNextDubCue(0);
  assert.ok(h.audios.some(audio => audio !== first && audio.src === "blob:second"));
  first.finish();
  for (const time of [0.6, 1.1, 1.6, 2.1]) {
    h.advanceTo(time);
    h.tick();
  }
  await new Promise(resolve => setImmediate(resolve));
  const second = h.hooks.activeAudio();
  assert.notEqual(second, first);
  assert.equal(context.gains.get(second).gain.value, 0.8 * 1.5);
  h.changeTts({ dubMode: "force", azureKey: "key", phraseGrouping: false, dubVolume: 0.6 });
  assert.equal(context.gains.get(second).gain.value, 0.8 * 0.6);
});

test("mobile volume does not route audio into a suspended context", async () => {
  let resume;
  let context;
  class MockAudioContext {
    constructor() { context = this; this.state = "suspended"; this.sampleRate = 24000; this.destination = {}; this.sources = 0; }
    createBuffer() { return {}; }
    createBufferSource() { return { connect() {}, start() {} }; }
    createMediaElementSource() { this.sources++; return { connect() {} }; }
    createGain() { return { gain: {}, connect() {} }; }
    resume() { return new Promise(resolve => { resume = () => { this.state = "running"; resolve(); }; }); }
    suspend() { this.state = "suspended"; return Promise.resolve(); }
  }
  const h = createHarness(null, MockAudioContext, true);
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key", dubVolume: 0.5 }, []);
  h.hooks.unlockDubAudio();
  h.hooks.applyDubAudioVolume();
  assert.equal(context.sources, 0);
  resume();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.sources, 1);
});

test("unlock restores the scaled volume when playback changes during the unlock", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key", dubVolume: 0.5 }, []);
  const audio = h.hooks.activeAudio();
  let finish;
  audio.play = () => new Promise(resolve => { finish = resolve; });
  h.hooks.unlockDubAudio();
  h.hooks.stopDubPlayback(false);
  h.video.volume = 0.8;
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio.volume, 0.4);
});

test("a stale unlock keeps the swapped-out deck paused", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 2, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.setRetainedCues(0, 0, 0, 0);
  const oldDeck = h.hooks.activeAudio();
  oldDeck.src = "blob:old";
  let finish;
  oldDeck.play = () => new Promise(resolve => { oldDeck.paused = false; finish = resolve; });
  h.hooks.unlockDubAudio();
  h.hooks.stopDubPlayback(false);
  h.hooks.swapDecks();
  assert.notEqual(h.hooks.activeAudio(), oldDeck);
  oldDeck.paused = false;
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(oldDeck.paused, true);
});

test("startDubCue pauses audio whose play resolves after the deck was swapped", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 2, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.setPass(1);
  const key = h.hooks.loadGroupForPlayback(0, false);
  h.video.paused = false;
  const resolvers = [];
  for (const deck of [h.hooks.activeAudio(), h.hooks.preloadDeck()]) {
    deck.play = () => new Promise(resolve => { deck.paused = false; resolvers.push(resolve); });
  }
  h.hooks.startDubCue(cues[0], key, h.video);
  await new Promise(resolve => setImmediate(resolve));
  const started = h.hooks.activeAudio();
  assert.equal(started.paused, false);
  h.hooks.stopDubPlayback(false);
  h.hooks.swapDecks();
  started.paused = false;
  resolvers.forEach(resolve => resolve());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started.paused, true);
});

test("syncDubPlayback pauses a stale deck when its resumed play resolves late", async () => {
  const h = createHarness();
  const cues = [{ start: 0, end: 2, sourceText: "source", targetText: "target" }];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.setPass(1);
  h.hooks.loadGroupForPlayback(0);
  h.advanceTo(0.5);
  h.video.paused = false;
  const deck = h.hooks.activeAudio();
  const other = h.hooks.preloadDeck();
  other.paused = false;
  let finish;
  deck.play = () => new Promise(resolve => { deck.paused = false; finish = resolve; });
  h.hooks.syncDubPlayback(h.video);
  assert.equal(other.paused, true);
  h.hooks.stopDubPlayback(false);
  h.hooks.swapDecks();
  deck.paused = false;
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(deck.paused, true);
});

test("ticker re-mutes a video unmuted without a volumechange during an AI dub pass", async () => {
  const h = await startFinishedDub([
    { start: 0, end: 3, sourceText: "first", targetText: "first" }
  ]);
  h.hooks.setDubMute(true);
  h.video.muted = false;
  h.tick();
  assert.equal(h.video.muted, true);
  assert.equal(h.hooks.savedMute(), false);
});

test("runTransition play resolution re-mutes a video flipped unmuted during an AI dub pass", async () => {
  const h = createHarness();
  h.hooks.setup({ sourceLang: "ar", targetLang: "en", playbacks: passes },
    { dubMode: "force", azureKey: "key" }, [
      { start: 0, end: 2, sourceText: "source", targetText: "target" }
    ]);
  h.setPageHandler(async () => ({
    audioRes: { ok: true, unchanged: true }, subRes: { ok: true },
    caps: { audioTrackCount: 2, hasTargetAudio: true }
  }));
  h.hooks.attachVideoListeners();
  await h.hooks.applyPassSettings(0);
  h.video.paused = false;
  h.video.play = () => Promise.resolve().then(() => {
    h.video.paused = false;
    h.video.muted = false;
  });
  await h.hooks.runTransition(0, 1, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.video.muted, true);
});

test("APPLY_PASS does not unmute the player while capabilities are unresolved for an AI dub pass", async () => {
  const h = createHarness();
  h.hooks.setup({ playbacks: passes }, { dubMode: "auto", azureKey: "key" }, []);
  h.hooks.setPass(1);
  h.hooks.attachVideoListeners();
  await h.hooks.applyPassSettings(1);
  const request = h.sent.find(message => message.action === "APPLY_PASS");
  assert.equal(request.payload.unmutePlayer, false);
});

test("cueTargetText skips unspeakable cues (only non-speech tags) silently", () => {
  const h = createHarness();
  const cues = [
    { start: 0, end: 1, sourceText: "first", targetText: "spoken text" },
    { start: 1, end: 2, sourceText: "second", targetText: "[Music]" },
    { start: 2, end: 3, sourceText: "third", targetText: "[applause] (laughter)" }
  ];
  h.hooks.setup({ playbacks: passes }, { dubMode: "force", azureKey: "key" }, cues);
  h.hooks.addUrl(0, "blob:first");

  assert.equal(h.hooks.cueTargetText(cues[0]), "spoken text");
  assert.equal(h.hooks.cueTargetText(cues[1]), "");
  assert.equal(h.hooks.cueTargetText(cues[2]), "");
});

