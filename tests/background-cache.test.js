const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

function createHarness(fetch, model = "test-model") {
  const translations = new Map();
  const audio = new Map();
  const delays = [];
  const calls = { translationGetBatch: 0, translationPutBatch: 0, audioGetBatch: 0 };
  const openedTabs = [];
  let listener;
  const context = {
    crypto: webcrypto,
    TextEncoder,
    Uint8Array,
    fetch,
    setTimeout(callback, delay) { delays.push(delay); queueMicrotask(callback); },
    btoa: text => Buffer.from(text, "binary").toString("base64"),
    atob: text => Buffer.from(text, "base64").toString("binary"),
    browser: {
      storage: { local: { async get() {
        return { ttsSettings: {
          geminiApiKey: "test-key", geminiModel: model,
          azureKey: "azure-key", azureRegion: "eastus", azureVoice: "ar-SA-HamedNeural"
        } };
      } } },
      runtime: {
        getURL: value => `moz-extension://test/${value}`,
        onMessage: { addListener(fn) { listener = fn; } }
      },
      tabs: { async create(details) { openedTabs.push(details.url); } }
    },
    YTLLTranslationCache: {
      async get(key) { return translations.get(key) || null; },
      async getBatch(keys) { calls.translationGetBatch++; return keys.map(key => translations.get(key) || null); },
      async put(record) { translations.set(record.key, record); },
      async putTranslationBatch(records) {
        calls.translationPutBatch++;
        for (const record of records) translations.set(record.key, record);
      }
    },
    YTLLTTSCache: {
      async get(key) { return audio.get(key) || null; },
      async getBatch(keys) { calls.audioGetBatch++; return keys.map(key => audio.get(key) || null); },
      async put(record) { audio.set(record.key, record); },
      async clear() { audio.clear(); }
    }
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8") +
    "\nglobalThis.testHooks = { createTranslationCacheKey, createCacheKey, getVoiceLocale, getTestPhraseForVoice, textToInnerSsml, textToSsml, itemsToBatchSsml, requestGeminiTranslation, requestGeminiBatchTranslation, getModelFallbackChain };";
  vm.runInNewContext(source, context);
  return { message: (message, sender) => listener(message, sender), hooks: context.testHooks,
    translations, audio, calls, delays, openedTabs };
}

function geminiResponse(text) {
  return { ok: true, async json() { return { candidates: [{ content: { parts: [{ text }] } }] }; } };
}

function httpError(status) {
  return { ok: false, status, async text() { return `error ${status}`; } };
}

function requestedModel(url) {
  return new URL(url).pathname.split("/").at(-1).split(":")[0];
}

test("settings tabs retain the sender tab ID when available", async () => {
  const h = createHarness(() => { throw new Error("Unexpected network request"); });
  assert.equal((await h.message({ type: "YTLL_OPEN_SETTINGS" }, { tab: { id: 42 } })).ok, true);
  assert.equal((await h.message({ type: "YTLL_OPEN_SETTINGS" }, {})).ok, true);
  assert.deepEqual(h.openedTabs, [
    "moz-extension://test/popup.html?tabId=42",
    "moz-extension://test/popup.html"
  ]);
});

test("Gemini fallback chains start at the configured model", () => {
  const { hooks } = createHarness(() => { throw new Error("Unexpected network request"); });
  const defaults = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3.8-flash"];
  assert.deepEqual(Array.from(hooks.getModelFallbackChain("")), defaults);
  assert.deepEqual(Array.from(hooks.getModelFallbackChain(" gemini-3.5-flash-lite ")), defaults.slice(1));
  assert.deepEqual(Array.from(hooks.getModelFallbackChain("custom-model")), ["custom-model", ...defaults]);
});

test("single translation retries unavailable services, falls back, and caches the used model", async () => {
  const models = [];
  const primary = "gemini-3.1-flash-lite";
  const h = createHarness(async url => {
    const model = requestedModel(url);
    models.push(model);
    return model === "gemini-3.8-flash" ? geminiResponse("translated") : httpError(503);
  }, primary);
  const message = { type: "YTLL_TRANSLATE", text: "hello" };
  const result = await h.message(message);
  assert.equal(result.ok, true);
  assert.equal(result.usedModel, "gemini-3.8-flash");
  assert.equal(result.fallbackFrom, primary);
  assert.deepEqual(models, [
    primary, primary, primary,
    "gemini-3.5-flash-lite", "gemini-3.5-flash-lite", "gemini-3.5-flash-lite",
    "gemini-3.8-flash"
  ]);
  assert.deepEqual(h.delays, [400, 800, 400, 800]);
  const cached = await h.message(message);
  assert.equal(cached.cached, true);
  assert.equal(cached.usedModel, "gemini-3.8-flash");
  assert.equal(cached.fallbackFrom, primary);
  assert.equal(models.length, 7);
});

test("404 skips a model while authentication and invalid requests fail immediately", async () => {
  const models = [];
  const h = createHarness(async url => {
    const model = requestedModel(url);
    models.push(model);
    return model === "gemini-3.1-flash-lite" ? httpError(404) : geminiResponse("translated");
  }, "gemini-3.1-flash-lite");
  const result = await h.message({ type: "YTLL_GEMINI_TEST", geminiApiKey: "key", geminiModel: "gemini-3.1-flash-lite" });
  assert.equal(result.usedModel, "gemini-3.5-flash-lite");
  assert.equal(result.fallbackFrom, "gemini-3.1-flash-lite");
  assert.deepEqual(models, ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"]);
  assert.deepEqual(h.delays, []);
  for (const status of [400, 401, 403]) {
    let calls = 0;
    const failed = createHarness(async () => { calls++; return httpError(status); }, "gemini-3.1-flash-lite");
    const response = await failed.message({ type: "YTLL_TRANSLATE", text: "hello" });
    assert.equal(response.ok, false);
    assert.match(response.reason, new RegExp(`HTTP ${status}`));
    assert.equal(calls, 1);
    assert.deepEqual(failed.delays, []);
  }
});

test("network failures retry and exhaustion reports all models and the underlying reason", async () => {
  let calls = 0;
  const h = createHarness(async () => {
    calls++;
    throw new TypeError("network disconnected");
  }, "gemini-3.5-flash-lite");
  const response = await h.message({ type: "YTLL_TRANSLATE", text: "hello" });
  assert.equal(response.ok, false);
  assert.match(response.reason, /gemini-3\.5-flash-lite, gemini-3\.8-flash/);
  assert.match(response.reason, /network disconnected/);
  assert.equal(calls, 6);
  assert.deepEqual(h.delays, [400, 800, 400, 800]);
});

test("retryable response body failures are retried and all-model HTTP failures are summarized", async () => {
  let calls = 0;
  const h = createHarness(async () => {
    calls++;
    return calls === 1
      ? { ok: true, async json() { throw new TypeError("response stream interrupted"); } }
      : geminiResponse("translated");
  }, "gemini-3.1-flash-lite");
  assert.equal((await h.message({ type: "YTLL_TRANSLATE", text: "hello" })).usedModel, "gemini-3.1-flash-lite");
  assert.equal(calls, 2);
  assert.deepEqual(h.delays, [400]);

  const exhausted = createHarness(async () => httpError(503), "gemini-3.1-flash-lite");
  const response = await exhausted.message({ type: "YTLL_TRANSLATE", text: "hello" });
  assert.equal(response.ok, false);
  assert.match(response.reason, /gemini-3\.1-flash-lite, gemini-3\.5-flash-lite, gemini-3\.8-flash/);
  assert.match(response.reason, /HTTP 503/);
  assert.equal(exhausted.delays.length, 6);
});

test("batch fallback keeps missing-id requests on the selected model and caches results", async () => {
  const requests = [];
  const primary = "gemini-3.1-flash-lite";
  const h = createHarness(async (url, options) => {
    const model = requestedModel(url);
    const batch = Boolean(JSON.parse(options.body).generationConfig.responseMimeType);
    requests.push({ model, batch });
    if (model === primary) return httpError(503);
    return geminiResponse(batch ? '[{"id":0,"translation":"one"}]' : "two");
  }, primary);
  const message = { type: "YTLL_TRANSLATE_BATCH", items: [
    { index: 4, text: "first" }, { index: 8, text: "second" }
  ] };
  const result = await h.message(message);
  assert.deepEqual(JSON.parse(JSON.stringify(result.translations)), { 4: "one", 8: "two" });
  assert.equal(result.usedModel, "gemini-3.5-flash-lite");
  assert.equal(result.fallbackFrom, primary);
  assert.deepEqual(requests.map(request => request.model), [
    primary, primary, primary, "gemini-3.5-flash-lite", "gemini-3.5-flash-lite"
  ]);
  assert.equal(requests.at(-1).batch, false);
  const cached = await h.message(message);
  assert.equal(cached.usedModel, "gemini-3.5-flash-lite");
  assert.equal(cached.fallbackFrom, primary);
  assert.equal(cached.cachedCount, 2);
  assert.equal(requests.length, 5);
});

test("batch schema rejection retries without schema, but a second 400 is fatal", async () => {
  let calls = 0;
  const h = createHarness(async () => { calls++; return httpError(400); }, "gemini-3.1-flash-lite");
  const result = await h.message({ type: "YTLL_TRANSLATE_BATCH", items: [
    { index: 0, text: "one" }, { index: 1, text: "two" }
  ] });
  assert.equal(result.ok, false);
  assert.match(result.reason, /HTTP 400/);
  assert.equal(calls, 2);
  assert.deepEqual(h.delays, []);
});

test("a missing-id failure retries the batch on the selected model before moving on", async () => {
  const requests = [];
  const h = createHarness(async (url, options) => {
    const model = requestedModel(url);
    const batch = Boolean(JSON.parse(options.body).generationConfig.responseMimeType);
    requests.push({ model, batch });
    if (model === "gemini-3.1-flash-lite") return httpError(404);
    if (model === "gemini-3.5-flash-lite") {
      return batch ? geminiResponse('[{"id":0,"translation":"one"}]') : httpError(503);
    }
    return geminiResponse('[{"id":0,"translation":"one"},{"id":1,"translation":"two"}]');
  }, "gemini-3.1-flash-lite");
  const result = await h.message({ type: "YTLL_TRANSLATE_BATCH", items: [
    { index: 0, text: "first" }, { index: 1, text: "second" }
  ] });
  assert.equal(result.ok, true);
  assert.equal(result.usedModel, "gemini-3.8-flash");
  assert.deepEqual(requests.map(({ model }) => model), [
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite", "gemini-3.5-flash-lite",
    "gemini-3.5-flash-lite", "gemini-3.5-flash-lite",
    "gemini-3.5-flash-lite", "gemini-3.5-flash-lite",
    "gemini-3.8-flash"
  ]);
  assert.deepEqual(h.delays, [400, 800]);
});

test("single and batch SSML use the voice locale, with an Arabic fallback", () => {
  const { hooks } = createHarness(() => { throw new Error("Unexpected network request"); });
  for (const [voice, locale] of [
    ["en-US-AndrewNeural", "en-US"],
    ["ar-SA-HamedNeural", "ar-SA"],
    ["en-GB-SoniaNeural", "en-GB"],
    ["invalid-voice", "ar-SA"]
  ]) {
    assert.equal(hooks.getVoiceLocale(voice), locale);
    assert.match(hooks.textToSsml("Hello", voice), new RegExp(`<speak [^>]*xml:lang="${locale}"`));
    assert.match(hooks.itemsToBatchSsml(["Hello", "world"], voice), new RegExp(`<speak [^>]*xml:lang="${locale}"`));
  }
});

test("phrase SSML keeps subtle pauses inside items and batch separators between items", () => {
  const { hooks } = createHarness(() => { throw new Error("Unexpected network request"); });
  const voice = "en-US-AndrewNeural";
  const phrase = [
    { text: "Today I want to", breakBeforeMs: 0 },
    { text: "show you this.", breakBeforeMs: 250 }
  ];
  assert.match(hooks.textToSsml(phrase, voice), /Today I want to <break time="250ms"\/> show you this\./);
  const batch = hooks.itemsToBatchSsml([phrase, "Another phrase"], voice);
  assert.match(batch, /show you this\. <break time="1100ms"\/> Another phrase/);
  assert.equal((batch.match(/1100ms/g) || []).length, 1);
  assert.equal(hooks.textToInnerSsml([
    { text: "[music]", breakBeforeMs: 250 },
    { text: "Hello", breakBeforeMs: 250 },
    { text: "world", breakBeforeMs: 0 }
  ], voice), "Hello world");
  assert.equal(hooks.textToSsml([{ text: "[music]", breakBeforeMs: 0 }], voice), "");
});

test("only non-English multilingual voices wrap Latin runs", () => {
  const { hooks } = createHarness(() => { throw new Error("Unexpected network request"); });
  assert.equal(hooks.textToInnerSsml("Hello world", "en-US-AndrewMultilingualNeural"), "Hello world");
  assert.equal(hooks.textToInnerSsml("مرحبا Hello world", "ar-SA-HamedMultilingualNeural"),
    'مرحبا <lang xml:lang="en-US">Hello world</lang>');
});

test("TTS test sends a phrase appropriate to the voice", async () => {
  const bodies = [];
  const h = createHarness((_url, options) => {
    bodies.push(options.body);
    return Promise.resolve({ ok: true, async arrayBuffer() { return Uint8Array.from([1]).buffer; } });
  });
  for (const [voice, phrase] of [
    ["en-US-AndrewNeural", "Hello, this is a test of the English dubbing voice."],
    ["ar-SA-HamedNeural", "مرحباً بكم، هذا اختبار للصوت العربي الفصيح."],
    ["fr-FR-DeniseNeural", "Hello, this is a test of the dubbing voice."]
  ]) {
    const result = await h.message({
      type: "YTLL_TTS_TEST", azureKey: "key", azureRegion: "eastus", azureVoice: voice
    });
    assert.equal(result.ok, true);
    assert.ok(bodies.at(-1).includes(phrase));
  }
  assert.equal(h.hooks.getTestPhraseForVoice(" EN-us-voice "), "Hello, this is a test of the English dubbing voice.");
  assert.equal(h.hooks.getTestPhraseForVoice(null), "Hello, this is a test of the dubbing voice.");
});

test("single and batch Gemini prompts use the target language's style", async () => {
  const prompts = [];
  const h = createHarness((_url, options) => {
    const body = JSON.parse(options.body);
    prompts.push(body.contents[0].parts[0].text);
    return Promise.resolve(geminiResponse(body.generationConfig.responseMimeType
      ? '[{"id":0,"translation":"translated"}]' : "translated"));
  });
  for (const [target, instruction] of [
    [" en ", "Use natural, idiomatic en suitable for spoken subtitles."],
    [" AR ", "Use natural Modern Standard Arabic where appropriate."],
    ["ar-SA", "Use natural Modern Standard Arabic where appropriate."],
    ["fr", "Use natural, idiomatic fr suitable for spoken subtitles."]
  ]) {
    await h.hooks.requestGeminiTranslation("text", "source", target, "key", "model");
    await h.hooks.requestGeminiBatchTranslation([{ text: "text" }], "source", target, "key", "model");
    for (const prompt of prompts.splice(0)) {
      assert.ok(prompt.includes(instruction));
      if (target.trim() === "en") assert.ok(!prompt.includes("Modern Standard Arabic"));
    }
  }
});

test("translation batches propagate optional pacing hints without changing unhinted prompts", async () => {
  const prompts = [];
  const h = createHarness(async (_url, options) => {
    prompts.push(JSON.parse(options.body).contents[0].parts[0].text);
    return geminiResponse('[{"id":0,"translation":"one"},{"id":1,"translation":"two"}]');
  });
  const result = await h.message({ type: "YTLL_TRANSLATE_BATCH", items: [
    { index: 0, text: "first", approxSec: 1.26, continues: true },
    { index: 1, text: "second", approxSec: -1, continues: false }
  ] });
  assert.equal(result.ok, true);
  assert.match(prompts[0], /"targetSec":1\.3,"continues":true/);
  assert.match(prompts[0], /"id":1,"text":"second"\}/);
  assert.match(prompts[0], /roughly match its targetSec spoken duration/);
  assert.match(prompts[0], /do not end it with a period/);

  await h.hooks.requestGeminiBatchTranslation([{ text: "plain" }], "en", "ar", "key", "model");
  assert.doesNotMatch(prompts[1], /targetSec|continues/);

  await h.message({ type: "YTLL_TRANSLATE_BATCH", items: [
    { index: 2, text: "single hinted", approxSec: 2 }
  ] });
  assert.match(prompts[2], /"targetSec":2/);
});

test("batch translations use one cache read and write, header auth, and parallel missing fallbacks", { timeout: 5000 }, async () => {
  const requests = [];
  const fallbackResolvers = [];
  let bothStarted;
  const started = new Promise(resolve => { bothStarted = resolve; });
  const h = createHarness((url, options) => {
    requests.push({ url, options });
    const body = JSON.parse(options.body);
    if (body.generationConfig.responseMimeType) {
      return Promise.resolve(geminiResponse('[{"id":0,"translation":"batch"}]'));
    }
    return new Promise(resolve => {
      fallbackResolvers.push(resolve);
      if (fallbackResolvers.length === 2) bothStarted();
    });
  });
  const cachedKey = await h.hooks.createTranslationCacheKey("cached", "en", "ar", "test-model", []);
  h.translations.set(cachedKey, { key: cachedKey, translatedText: "cached-result" });
  const request = h.message({
    type: "YTLL_TRANSLATE_BATCH",
    items: [
      { index: 0, text: "cached" }, { index: 1, text: "one" },
      { index: 2, text: "two" }, { index: 3, text: "three" }
    ]
  });
  await started;
  assert.equal(fallbackResolvers.length, 2, "both fallbacks must start before either completes");
  fallbackResolvers[0](geminiResponse("fallback-one"));
  fallbackResolvers[1](geminiResponse("fallback-two"));
  const result = await request;
  assert.deepEqual(JSON.parse(JSON.stringify(result.translations)), {
    0: "cached-result", 1: "batch", 2: "fallback-one", 3: "fallback-two"
  });
  assert.equal(result.cachedCount, 1);
  assert.equal(result.fetchedCount, 3);
  assert.equal(h.calls.translationGetBatch, 1);
  assert.equal(h.calls.translationPutBatch, 1);
  for (const { url, options } of requests) {
    assert.equal(url.includes("?"), false);
    assert.equal(url.includes("test-key"), false);
    assert.equal(options.headers["x-goog-api-key"], "test-key");
  }
});

test("shared translation batches map results to each caller's cue indices", async () => {
  let finish;
  let requested;
  const started = new Promise(resolve => { requested = resolve; });
  const h = createHarness(() => {
    requested();
    return new Promise(resolve => { finish = resolve; });
  });
  const first = h.message({ type: "YTLL_TRANSLATE_BATCH", items: [{ index: 1, text: "same" }] });
  await started;
  const second = h.message({ type: "YTLL_TRANSLATE_BATCH", items: [{ index: 9, text: "same" }] });
  await new Promise(resolve => setImmediate(resolve));
  finish(geminiResponse("translated"));
  assert.equal((await first).translations[1], "translated");
  assert.equal((await second).translations[9], "translated");
  assert.equal(h.calls.translationPutBatch, 1);
});

test("audio batches read all cache keys together", async () => {
  const h = createHarness(() => { throw new Error("Unexpected network request"); });
  for (const text of ["first", "second"]) {
    const key = await h.hooks.createCacheKey("ar-SA-HamedNeural", text);
    h.audio.set(key, { key, arrayBuffer: Uint8Array.from([1, 2]).buffer, mimeType: "audio/wav" });
  }
  const result = await h.message({
    type: "YTLL_TTS_SYNTHESIZE_BATCH",
    items: [{ key: "a", text: "first" }, { key: "b", text: "second" }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.cachedItems.length, 2);
  assert.equal(result.cachedItems[1].clientKey, "b");
  assert.equal(h.calls.audioGetBatch, 1);
});

test("phrase synthesis and cache puts use normalized segments and distinguish pauses", async () => {
  const requests = [];
  const h = createHarness(async (_url, options) => {
    requests.push(options.body);
    return { ok: true, async arrayBuffer() { return Uint8Array.from([1, 2]).buffer; } };
  });
  const segments = [
    { text: "Today I want to", breakBeforeMs: 0 },
    { text: "show you this.", breakBeforeMs: 250 }
  ];
  const other = [{ text: "Another", breakBeforeMs: 0 }, { text: "phrase", breakBeforeMs: 1 }];
  const result = await h.message({ type: "YTLL_TTS_SYNTHESIZE_BATCH", items: [
    { key: "phrase", segments },
    { key: "other", segments: other },
    { key: "empty", text: "ignored", segments: [{ text: "[music]", breakBeforeMs: 0 }] }
  ] });
  assert.equal(result.ok, true);
  assert.equal(result.failedItems[0].clientKey, "empty");
  assert.equal(result.batchedItems.length, 2);
  assert.match(requests[0], /<break time="250ms"\/>/);
  assert.match(requests[0], /<break time="100ms"\/>/);
  assert.equal((requests[0].match(/1100ms/g) || []).length, 1);
  assert.equal(result.batchedItems[1].segments[1].breakBeforeMs, 100);

  const put = await h.message({ type: "YTLL_TTS_CACHE_PUT", segments, audioBase64: "AQI=" });
  assert.equal(put.ok, true);
  const cached = await h.message({ type: "YTLL_TTS_SYNTHESIZE_BATCH", items: [
    { key: "cached", text: "ignored", segments },
    { key: "different", segments: [segments[0], { ...segments[1], breakBeforeMs: 999 }] }
  ] });
  assert.equal(cached.cachedItems[0].clientKey, "cached");
  assert.equal(cached.cachedItems[0].cached, true);
  assert.equal(cached.cachedItems[1].cached, false);
  assert.match(requests[1], /<break time="400ms"\/>/);

  const single = await h.message({ type: "YTLL_TTS_SYNTHESIZE", segments });
  assert.equal(single.cached, true);
  const normalized = await h.message({ type: "YTLL_TTS_SYNTHESIZE", segments: [
    { text: " Today   I want to ", breakBeforeMs: -1 },
    { text: "show you this.", breakBeforeMs: 250 }
  ] });
  assert.equal(normalized.cached, true);
  const clamped = await h.message({ type: "YTLL_TTS_SYNTHESIZE", segments: [
    segments[0], { ...segments[1], breakBeforeMs: 400 }
  ] });
  assert.equal(clamped.cached, true);
  assert.equal(requests.length, 2);
  const empty = await h.message({ type: "YTLL_TTS_SYNTHESIZE", segments: [{ text: "[music]" }] });
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /No speakable/);
});

test("clearing audio cache prevents an earlier synthesis from repopulating it", async () => {
  let finish;
  let requested;
  const started = new Promise(resolve => { requested = resolve; });
  const h = createHarness(() => {
    requested();
    return new Promise(resolve => { finish = resolve; });
  });
  const pending = h.message({ type: "YTLL_TTS_SYNTHESIZE", text: "hello" });
  await started;
  assert.equal((await h.message({ type: "YTLL_TTS_CLEAR_CACHE" })).ok, true);
  finish({ ok: true, async arrayBuffer() { return Uint8Array.from([1]).buffer; } });
  assert.equal((await pending).ok, true);
  assert.equal(h.audio.size, 0);
});
