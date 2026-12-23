const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

function createHarness(fetch, model = "test-model", extraSettings = {}, timerOptions = {}) {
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
    AbortController,
    Date: timerOptions.Date || Date,
    fetch,
    setTimeout(callback, delay) {
      const timer = { canceled: false };
      if (delay === 15000) {
        if (timerOptions.fireTimeout) setImmediate(() => { if (!timer.canceled) callback(); });
      } else {
        delays.push(delay);
        queueMicrotask(callback);
      }
      return timer;
    },
    clearTimeout(timer) { timer.canceled = true; },
    btoa: text => Buffer.from(text, "binary").toString("base64"),
    atob: text => Buffer.from(text, "base64").toString("binary"),
    browser: {
      storage: { local: { async get() {
        return { ttsSettings: {
          geminiApiKey: "test-key", geminiModel: model,
          azureKey: "azure-key", azureRegion: "eastus", azureVoice: "ar-SA-HamedNeural",
          ...extraSettings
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
    "\nglobalThis.testHooks = { createTranslationCacheKey, createCacheKey, getVoiceLocale, getTestPhraseForVoice, textToInnerSsml, textToSsml, itemsToBatchSsml, requestGeminiTranslation, requestGeminiBatchTranslation, getModelFallbackChain, cleanText, cleanTranslationText, normalizeArabicFathatayn, stripFillerSounds };";
  vm.runInNewContext(source, context);
  return { message: (message, sender) => listener(message, sender), hooks: context.testHooks,
    translations, audio, calls, delays, openedTabs };
}

function geminiResponse(text) {
  return { ok: true, async json() { return { candidates: [{ content: { parts: [{ text }] } }] }; } };
}

function groqResponse(text) {
  return { ok: true, async json() { return { choices: [{ message: { content: text } }] }; } };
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

test("translations are reused across providers while retaining language and context", async () => {
  const settings = { groqApiKey: "groq-key" };
  let calls = 0;
  const { hooks, message } = createHarness(async () => { calls++; return geminiResponse("translated"); },
    "gemini-3.8-flash", settings);
  const request = { type: "YTLL_TRANSLATE", text: "hello", contextSentences: ["previous"] };
  assert.equal((await message(request)).cached, false);
  settings.geminiModel = "another-model";
  assert.equal((await message(request)).cached, true);
  settings.geminiApiKey = "";
  const cached = await message(request);
  assert.equal(cached.cached, true);
  assert.equal(cached.translatedText, "translated");
  assert.equal(calls, 1);
  const key = await hooks.createTranslationCacheKey("hello", "en", "ar", ["previous"]);
  assert.notEqual(key, await hooks.createTranslationCacheKey("hello", "en", "fr", ["previous"]));
  assert.notEqual(key, await hooks.createTranslationCacheKey("hello", "en", "ar", ["other"]));
});

test("Groq works without Gemini and its test message uses the configured model", async () => {
  const requests = [];
  const h = createHarness(async (url, options) => {
    requests.push({ url, options, body: JSON.parse(options.body) });
    const prompt = requests.at(-1).body.messages[0].content;
    return groqResponse(prompt.includes("JSON array")
      ? '[{"id":0,"translation":"one"},{"id":1,"translation":"two"}]' : "translated");
  }, "test-model", { geminiApiKey: "", groqApiKey: "groq-key", groqModel: "qwen/qwen3-32b" });
  const single = await h.message({ type: "YTLL_TRANSLATE", text: "hello" });
  assert.equal(single.usedModel, "groq/qwen/qwen3-32b");
  assert.equal(single.fallbackFrom, null);
  const batch = await h.message({ type: "YTLL_TRANSLATE_BATCH", items: [
    { index: 4, text: "first" }, { index: 5, text: "second" }
  ] });
  assert.deepEqual(JSON.parse(JSON.stringify(batch.translations)), { 4: "one", 5: "two" });
  const tested = await h.message({ type: "YTLL_GROQ_TEST", groqApiKey: "another-key", groqModel: "other-model" });
  assert.equal(tested.translatedText, "translated");
  assert.equal(requests.at(-1).body.model, "other-model");
  assert.equal(requests.at(-1).options.headers.Authorization, "Bearer another-key");
  assert.ok(requests.every(request => request.url === "https://api.groq.com/openai/v1/chat/completions"));
  assert.ok(requests.every(request => request.body.temperature === 0.2));
  assert.match(requests[1].body.messages[0].content, /Modern Standard Arabic/);
});

test("simple translation level changes Gemini and Groq prompts and keeps caches separate", async () => {
  const prompts = [];
  const settings = { geminiApiKey: "", groqApiKey: "groq-key", translationLevel: "simple" };
  const h = createHarness(async (_url, options) => {
    const prompt = JSON.parse(options.body).messages[0].content;
    prompts.push(prompt);
    return groqResponse(prompt.includes("JSON array")
      ? '[{"id":0,"translation":"b-1"},{"id":1,"translation":"b-2"}]'
      : `single-${prompts.length}`);
  }, "test-model", settings);
  const simpleArabic = /simple, high-frequency everyday Modern Standard Arabic words.*A2-B1 language learner/;

  const first = await h.message({ type: "YTLL_TRANSLATE", text: "hello" });
  assert.match(prompts[0], simpleArabic);
  settings.translationLevel = "natural";
  const second = await h.message({ type: "YTLL_TRANSLATE", text: "hello" });
  assert.equal(second.cached, false);
  assert.notEqual(second.translatedText, first.translatedText);
  assert.match(prompts[1], /Use natural Modern Standard Arabic where appropriate\./);
  assert.doesNotMatch(prompts[1], /A2-B1/);
  assert.equal((await h.message({ type: "YTLL_TRANSLATE", text: "hello" })).translatedText, second.translatedText);
  settings.translationLevel = "simple";
  assert.equal((await h.message({ type: "YTLL_TRANSLATE", text: "hello" })).translatedText, first.translatedText);

  const items = [{ index: 0, text: "one" }, { index: 1, text: "two" }];
  await h.message({ type: "YTLL_TRANSLATE_BATCH", items });
  assert.match(prompts.at(-1), simpleArabic);
  settings.translationLevel = "natural";
  const naturalBatch = await h.message({ type: "YTLL_TRANSLATE_BATCH", items });
  assert.equal(naturalBatch.cachedCount, 0);
  assert.doesNotMatch(prompts.at(-1), /A2-B1/);

  const key = await h.hooks.createTranslationCacheKey("hello", "en", "ar", []);
  assert.equal(key, await h.hooks.createTranslationCacheKey("hello", "en", "ar", [], "natural"));
  assert.notEqual(key, await h.hooks.createTranslationCacheKey("hello", "en", "ar", [], "simple"));
});

test("simple Gemini prompts use the non-Arabic learner instruction", async () => {
  const prompts = [];
  const h = createHarness((_url, options) => {
    const body = JSON.parse(options.body);
    prompts.push(body.contents[0].parts[0].text);
    return Promise.resolve(geminiResponse(body.generationConfig.responseMimeType
      ? '[{"id":0,"translation":"translated"}]' : "translated"));
  });
  await h.hooks.requestGeminiTranslation("text", "source", "fr", "key", "model", [], "simple");
  await h.hooks.requestGeminiBatchTranslation([{ text: "text" }], "source", "fr", "key", "model", "simple");
  for (const prompt of prompts) {
    assert.ok(prompt.includes("Use simple, high-frequency everyday fr vocabulary and short, direct sentences suitable for an A2-B1 language learner while preserving the full meaning."));
  }
});

for (const failure of ["timeout", "429", "503", "network"]) {
  test(`Gemini ${failure} falls back to Groq`, async () => {
    const requests = [];
    const h = createHarness(async (url, options) => {
      requests.push(url);
      if (url.includes("api.groq.com")) return groqResponse("from groq");
      if (failure === "timeout") return new Promise((resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
      if (failure === "network") throw new TypeError("disconnected");
      return httpError(Number(failure));
    }, "gemini-3.8-flash", { groqApiKey: "groq-key" }, { fireTimeout: failure === "timeout" });
    const result = await h.message({ type: "YTLL_TRANSLATE", text: "hello" });
    assert.equal(result.ok, true);
    assert.equal(result.translatedText, "from groq");
    assert.equal(result.usedModel, "groq/qwen3.8-27b");
    assert.equal(result.fallbackFrom, "gemini-3.8-flash");
    assert.equal(requests.filter(url => !url.includes("api.groq.com")).length,
      failure === "503" ? 2 : failure === "network" ? 3 : 1);
    const cached = await h.message({ type: "YTLL_TRANSLATE", text: "hello" });
    assert.equal(cached.cached, true);
    assert.equal(cached.usedModel, result.usedModel);
  });
}

test("429 cooldown respects a capped Retry-After and skips that model for later batches", async () => {
  let now = Date.now();
  class Clock extends Date { static now() { return now; } }
  let geminiCalls = 0;
  const h = createHarness(async url => {
    if (url.includes("api.groq.com")) return groqResponse("translated");
    geminiCalls++;
    return { ...httpError(429), headers: { get: () => "120" } };
  }, "gemini-3.8-flash", { groqApiKey: "key" }, { Date: Clock });
  for (const text of ["first", "second"]) {
    assert.equal((await h.message({ type: "YTLL_TRANSLATE", text })).ok, true);
  }
  assert.equal(geminiCalls, 1);
  now += 60001;
  await h.message({ type: "YTLL_TRANSLATE", text: "third" });
  assert.equal(geminiCalls, 2);
});

test("a stalled Gemini response body times out and falls back", async () => {
  const h = createHarness(async (url, options) => {
    if (url.includes("api.groq.com")) return groqResponse("from groq");
    return { ok: true, json: () => new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }) };
  }, "gemini-3.8-flash", { groqApiKey: "key" }, { fireTimeout: true });
  const result = await h.message({ type: "YTLL_TRANSLATE", text: "hello" });
  assert.equal(result.translatedText, "from groq");
  assert.equal(result.fallbackFrom, "gemini-3.8-flash");
});

test("503 Retry-After skips the model and Groq handles the batch", async () => {
  let geminiCalls = 0;
  let groqCalls = 0;
  const h = createHarness(async url => {
    if (url.includes("api.groq.com")) {
      groqCalls++;
      return groqResponse(groqCalls === 1 ? '[{"id":0,"translation":"one"}]' : "two");
    }
    geminiCalls++;
    return { ...httpError(503), headers: { get: () => "20" } };
  }, "gemini-3.8-flash", { groqApiKey: "key" });
  const result = await h.message({ type: "YTLL_TRANSLATE_BATCH", items: [
    { index: 0, text: "first" }, { index: 1, text: "second" }
  ] });
  assert.equal(result.usedModel, "groq/qwen3.8-27b");
  assert.equal(result.fallbackFrom, "gemini-3.8-flash");
  assert.equal(result.translations[1], "two");
  assert.equal(geminiCalls, 1);
  assert.equal(groqCalls, 2);
  assert.deepEqual(h.delays, []);
});

test("fatal Gemini errors do not fall back to Groq", async () => {
  let calls = 0;
  const h = createHarness(async () => { calls++; return httpError(401); },
    "gemini-3.8-flash", { groqApiKey: "key" });
  const result = await h.message({ type: "YTLL_TRANSLATE", text: "hello" });
  assert.equal(result.ok, false);
  assert.match(result.reason, /HTTP 401/);
  assert.equal(calls, 1);
});

test("partial batch translations survive and are cached when missing cue fails", async () => {
  const h = createHarness(async (_url, options) => {
    const body = JSON.parse(options.body);
    return body.generationConfig.responseMimeType
      ? geminiResponse('[{"id":0,"translation":"preserved"}]')
      : httpError(401);
  }, "gemini-3.8-flash");
  const result = await h.message({ type: "YTLL_TRANSLATE_BATCH", items: [
    { index: 2, text: "first" }, { index: 3, text: "second" }
  ] });
  assert.equal(result.ok, true);
  assert.equal(result.translations[2], "preserved");
  assert.equal(result.translations[3], undefined);
  assert.match(result.reason, /HTTP 401/);
  assert.equal(h.translations.size, 1);
  const cached = await h.message({ type: "YTLL_TRANSLATE", text: "first" });
  assert.equal(cached.cached, true);
  assert.equal(cached.translatedText, "preserved");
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
    primary, primary,
    "gemini-3.5-flash-lite", "gemini-3.5-flash-lite",
    "gemini-3.8-flash"
  ]);
  assert.deepEqual(h.delays, [400, 400]);
  const cached = await h.message(message);
  assert.equal(cached.cached, true);
  assert.equal(cached.usedModel, "gemini-3.8-flash");
  assert.equal(cached.fallbackFrom, primary);
  assert.equal(models.length, 5);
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
  assert.equal(exhausted.delays.length, 3);
});

test("batch fallback translates missing ids and caches results", async () => {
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
    primary, primary, "gemini-3.5-flash-lite", "gemini-3.5-flash-lite"
  ]);
  assert.equal(requests.at(-1).batch, false);
  const cached = await h.message(message);
  assert.equal(cached.usedModel, "gemini-3.5-flash-lite");
  assert.equal(cached.fallbackFrom, primary);
  assert.equal(cached.cachedCount, 2);
  assert.equal(requests.length, 4);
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

test("a missing-id failure falls back without repeating successful batch cues", async () => {
  const requests = [];
  const h = createHarness(async (url, options) => {
    const model = requestedModel(url);
    const batch = Boolean(JSON.parse(options.body).generationConfig.responseMimeType);
    requests.push({ model, batch });
    if (model === "gemini-3.1-flash-lite") return httpError(404);
    if (model === "gemini-3.5-flash-lite") {
      return batch ? geminiResponse('[{"id":0,"translation":"one"}]') : httpError(503);
    }
    return geminiResponse("two");
  }, "gemini-3.1-flash-lite");
  const result = await h.message({ type: "YTLL_TRANSLATE_BATCH", items: [
    { index: 0, text: "first" }, { index: 1, text: "second" }
  ] });
  assert.equal(result.ok, true);
  assert.equal(result.usedModel, "gemini-3.8-flash");
  assert.equal(result.translations[0], "one");
  assert.equal(result.translations[1], "two");
  assert.equal(h.translations.size, 2);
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

test("Arabic fathatayn and language-safe filler cleanup are shared by TTS text and cache keys", async () => {
  const { hooks } = createHarness(() => { throw new Error("Unexpected network request"); });
  assert.equal(hooks.normalizeArabicFathatayn("شكراً"), "شكرًا");
  assert.equal(hooks.cleanText("شكراً، um، همم، مرحباً", "ar-SA-HamedNeural"), "شكرًا، مرحبًا");
  assert.equal(hooks.cleanText("هم أم أمم ممّا إمّا 5 mm ER hum", "en-US-AndrewNeural"),
    "هم أم أمم ممّا إمّا 5 mm ER hum");
  assert.equal(hooks.cleanText("um er", "fr-FR-DeniseNeural"), "um er");
  assert.equal(hooks.cleanTranslationText("شكراً همّاً أمّاً ممم", "ar"), "شكرًا أمًّا");
  assert.equal(
    await hooks.createCacheKey("ar-SA-HamedNeural", "شكراً um"),
    await hooks.createCacheKey("ar-SA-HamedNeural", "شكرًا")
  );
});

test("Arabic SSML normalizes fathatayn without changing real words or measurements", () => {
  const { hooks } = createHarness(() => { throw new Error("Unexpected network request"); });
  const voice = "ar-SA-HamedNeural";
  for (const [input, expected] of [
    ["حقّاً شكرَاً هدىً جزءاً خطأً", "حقًّا شكرًا هدًى جزءًا خطأً"],
    ["همم، أهلاً", "أهلًا"],
    ["هممم ممم ممًا أهلاً", "أهلًا"],
    ["الأمم المتحدة هم يذهبون أصبحت أمّاً ممّا إمّا 5 مم",
      "الأمم المتحدة هم يذهبون أصبحت أمًّا ممّا إمّا 5 مم"]
  ]) {
    assert.equal(hooks.textToInnerSsml(input, voice), expected);
    assert.ok(hooks.textToSsml(input, voice).includes(expected));
  }
});

test("single translation responses and stored cache values use normalized Arabic text", async () => {
  const prompts = [];
  const h = createHarness((_url, options) => {
    prompts.push(JSON.parse(options.body).contents[0].parts[0].text);
    return Promise.resolve(geminiResponse("شكراً همّاً ممم"));
  });
  const result = await h.message({
    type: "YTLL_TRANSLATE", text: "um hello", sourceLang: "en", targetLang: "ar"
  });
  assert.equal(result.translatedText, "شكرًا");
  assert.match(prompts[0], /Omit spoken hesitation fillers/);
  assert.match(prompts[0], /شكرًا, not شكراً/);
  const key = await h.hooks.createTranslationCacheKey("hello", "en", "ar", []);
  assert.equal(h.translations.get(key).translatedText, "شكرًا");
  h.translations.set(key, { key, translatedText: "همم، أهلاً" });
  assert.equal((await h.message({ type: "YTLL_TRANSLATE", text: "hello" })).translatedText, "أهلًا");
});

test("batch prompts omit fillers and normalize fresh, fallback, and cached translations", async () => {
  const prompts = [];
  const h = createHarness((_url, options) => {
    const body = JSON.parse(options.body);
    prompts.push(body.contents[0].parts[0].text);
    return Promise.resolve(geminiResponse(body.generationConfig.responseMimeType
      ? '[{"id":0,"translation":"همم، أهلاً"}]' : "حقّاً"));
  });
  const cachedKey = await h.hooks.createTranslationCacheKey("cached", "en", "ar", []);
  h.translations.set(cachedKey, { key: cachedKey, translatedText: "شكراً هممم" });
  const result = await h.message({
    type: "YTLL_TRANSLATE_BATCH",
    items: [{ index: 0, text: "cached" }, { index: 1, text: "Um, first" }, { index: 2, text: "second" }]
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result.translations)), { 0: "شكرًا", 1: "أهلًا", 2: "حقًّا" });
  for (const prompt of prompts) {
    assert.match(prompt, /Omit spoken hesitation fillers/);
    assert.match(prompt, /شكرًا, not شكراً/);
  }
  assert.match(prompts[0], /"text":"first"/);
  const firstKey = await h.hooks.createTranslationCacheKey("first", "en", "ar", []);
  const secondKey = await h.hooks.createTranslationCacheKey("second", "en", "ar", []);
  assert.equal(h.translations.get(firstKey).translatedText, "أهلًا");
  assert.equal(h.translations.get(secondKey).translatedText, "حقًّا");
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
    ["ar-SA-HamedNeural", "مرحبًا بكم، هذا اختبار للصوت العربي الفصيح."],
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

test("batch translations cache partial results and fetch missing cues sequentially", async () => {
  const requests = [];
  let active = 0;
  let maxActive = 0;
  const h = createHarness(async (url, options) => {
    requests.push({ url, options });
    const body = JSON.parse(options.body);
    if (body.generationConfig.responseMimeType) {
      return geminiResponse('[{"id":0,"translation":"batch"}]');
    }
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return geminiResponse(`fallback-${requests.length - 1}`);
  });
  const cachedKey = await h.hooks.createTranslationCacheKey("cached", "en", "ar", []);
  h.translations.set(cachedKey, { key: cachedKey, translatedText: "cached-result" });
  const result = await h.message({
    type: "YTLL_TRANSLATE_BATCH",
    items: [
      { index: 0, text: "cached" }, { index: 1, text: "one" },
      { index: 2, text: "two" }, { index: 3, text: "three" }
    ]
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result.translations)), {
    0: "cached-result", 1: "batch", 2: "fallback-1", 3: "fallback-2"
  });
  assert.equal(maxActive, 1);
  assert.equal(result.cachedCount, 1);
  assert.equal(result.fetchedCount, 3);
  assert.equal(h.calls.translationGetBatch, 1);
  assert.equal(h.calls.translationPutBatch, 3);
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

test("batch voice overrides select synthesis and separate audio cache entries", async () => {
  const requests = [];
  const h = createHarness(async (_url, options) => {
    requests.push(options.body);
    return { ok: true, async arrayBuffer() { return Uint8Array.from([1, 2]).buffer; } };
  });
  const items = [{ key: "a", text: "Hello" }];
  for (const voice of ["en-US-JennyNeural", "en-US-GuyNeural", "en-US-JennyNeural", "  "]) {
    const result = await h.message({ type: "YTLL_TTS_SYNTHESIZE_BATCH", voice, items });
    assert.equal(result.ok, true);
  }
  assert.equal(requests.length, 3);
  assert.match(requests[0], /name="en-US-JennyNeural"/);
  assert.match(requests[1], /name="en-US-GuyNeural"/);
  assert.match(requests[2], /name="ar-SA-HamedNeural"/);
  for (const voice of ["en-US-JennyNeural", "en-US-GuyNeural", "ar-SA-HamedNeural"]) {
    assert.equal(h.audio.has(await h.hooks.createCacheKey(voice, "Hello")), true);
  }
  const batch = await h.message({
    type: "YTLL_TTS_SYNTHESIZE_BATCH", voice: "en-GB-RyanNeural",
    items: [{ key: "b", text: "First" }, { key: "c", text: "Second" }]
  });
  assert.equal(batch.ok, true);
  assert.match(requests[3], /name="en-GB-RyanNeural"/);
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
