const TTS_TEST_PHRASE = "مرحبًا بكم، هذا اختبار للصوت العربي الفصيح.";
const inFlight = new Map();
const translationInFlight = new Map();
let audioCacheGeneration = 0;
const BATCH_SSML_BREAK = '<break time="1100ms"/>';
const GEMINI_FALLBACK_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash"
];
const GEMINI_MAX_ATTEMPTS_PER_MODEL = 3;
const geminiCooldowns = new Map();
const DEFAULT_TTS_SETTINGS = {
  azureKey: "",
  azureRegion: "eastus",
  azureVoice: "ar-SA-HamedNeural",
  autoRotateVoice: false
};

class GeminiRequestError extends Error {
  constructor(message, category, retryAfterMs = 0) {
    super(message);
    this.category = category;
    this.retryAfterMs = retryAfterMs;
  }
}

function getModelFallbackChain(configuredModel) {
  const model = typeof configuredModel === "string" && configuredModel.trim()
    ? configuredModel.trim()
    : GEMINI_FALLBACK_MODELS[0];
  const index = GEMINI_FALLBACK_MODELS.indexOf(model);
  return index < 0 ? [model, ...GEMINI_FALLBACK_MODELS] : GEMINI_FALLBACK_MODELS.slice(index);
}

async function executeGeminiWithFallback(configuredModel, runForModel, options = {}) {
  const models = getModelFallbackChain(configuredModel);
  const wait = options.delay || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const tried = [];
  let lastError;
  for (const model of models) {
    const cooldownKey = `${options.apiKey || ""}::${model}`;
    if ((geminiCooldowns.get(cooldownKey) || 0) > Date.now()) {
      tried.push(model);
      continue;
    }
    geminiCooldowns.delete(cooldownKey);
    tried.push(model);
    for (let attempt = 0; attempt < GEMINI_MAX_ATTEMPTS_PER_MODEL; attempt++) {
      try {
        const value = await runForModel(model);
        return { value, usedModel: model, fallbackFrom: model === models[0] ? null : models[0] };
      } catch (error) {
        if (!(error instanceof GeminiRequestError) || error.category === "fatal") throw error;
        lastError = error;
        if (error.category === "rate-limited") {
          geminiCooldowns.set(cooldownKey, Date.now() + Math.max(30000, Math.min(error.retryAfterMs || 30000, 60000)));
          break;
        }
        if (error.retryAfterMs > 0) {
          geminiCooldowns.set(cooldownKey, Date.now() + Math.min(error.retryAfterMs, 60000));
          break;
        }
        if (error.category === "unavailable") break;
        if (error.category === "overloaded" && attempt >= 1) break;
        if (attempt + 1 < GEMINI_MAX_ATTEMPTS_PER_MODEL) await wait(400 * (2 ** attempt));
      }
    }
  }
  throw new GeminiRequestError(
    `Gemini failed across ${tried.join(", ")} (${lastError?.message || "models are cooling down"})`,
    "unavailable"
  );
}

async function fetchGemini(url, options, processResponse) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let receivedResponse = false;
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    receivedResponse = true;
    return await processResponse(response);
  } catch (error) {
    const aborted = error?.name === "AbortError";
    if (error instanceof GeminiRequestError || (receivedResponse && !aborted && error?.name !== "TypeError")) {
      throw error;
    }
    throw new GeminiRequestError(
      aborted ? "Gemini request timed out." : `Gemini network error: ${error?.message || String(error)}`,
      aborted ? "unavailable" : "retryable"
    );
  } finally {
    clearTimeout(timeout);
  }
}

async function throwGeminiHttpError(response) {
  let details;
  try {
    details = (await response.text()).trim().slice(0, 300);
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new GeminiRequestError(`Gemini network error: ${error?.message || String(error)}`, "retryable");
  }
  const retryAfter = response.headers?.get("Retry-After");
  const seconds = Number(retryAfter);
  const retryAfterMs = retryAfter
    ? Math.max(0, Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now()) || 0
    : 0;
  const category = response.status === 404 || response.status === 410 ? "unavailable" :
    response.status === 429 ? "rate-limited" : response.status === 503 ? "overloaded" :
    response.status >= 500 && response.status <= 599 ? "retryable" : "fatal";
  throw new GeminiRequestError(`Gemini returned HTTP ${response.status}${details ? `: ${details}` : ""}`, category, retryAfterMs);
}

async function readGeminiJson(response) {
  try {
    return await response.json();
  } catch (error) {
    if (error?.name === "TypeError") {
      throw new GeminiRequestError(`Gemini network error: ${error.message}`, "retryable");
    }
    throw error;
  }
}

function cachedModelInfo(records, configuredModel) {
  const models = new Set(records.map(record => record.usedModel || null));
  const usedModel = models.size === 1 ? models.values().next().value : null;
  return { usedModel, fallbackFrom: configuredModel && usedModel && usedModel !== configuredModel ? configuredModel : null };
}

async function createTranslationCacheKey(text, sourceLang, targetLang, contextSentences = [], translationLevel = "natural") {
  const normalized = normalizeText(text);
  const context = Array.isArray(contextSentences)
    ? contextSentences.map(item => normalizeText(String(item))).join("||")
    : "";
  const levelPart = translationLevel === "simple" ? "simple::" : "";
  const identity = `${sourceLang.trim().toLowerCase()}::${targetLang.trim().toLowerCase()}::${levelPart}${context}::${normalized}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return `gemini::${hash}`;
}

function makeVideoCacheKey(videoId, sourceLang, targetLang, translationLevel = "natural") {
  const base = `${String(videoId || "").trim()}::${String(sourceLang || "").trim().toLowerCase()}::${String(targetLang || "").trim().toLowerCase()}`;
  return translationLevel === "simple" ? `${base}::simple` : base;
}

async function getTranslationSettings() {
  const stored = await browser.storage.local.get("ttsSettings");
  const settings = stored.ttsSettings || {};
  return {
    geminiApiKey: typeof settings.geminiApiKey === "string" ? settings.geminiApiKey : "",
    geminiModel: typeof settings.geminiModel === "string" && settings.geminiModel.trim()
      ? settings.geminiModel.trim()
      : "gemini-3.1-flash-lite",
    groqApiKey: typeof settings.groqApiKey === "string" ? settings.groqApiKey : "",
    groqModel: typeof settings.groqModel === "string" && settings.groqModel.trim()
      ? settings.groqModel.trim()
      : "qwen3.8-27b",
    translationLevel: settings.translationLevel === "simple" ? "simple" : "natural"
  };
}

function validateGeminiSettings(apiKey, model) {
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw new Error("Enter a Gemini API key.");
  }
  if (typeof model !== "string" || !/^[A-Za-z0-9._-]+$/.test(model.trim())) {
    throw new Error("Enter a valid Gemini model name.");
  }
}

function extractGeminiText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const text = parts.map(part => typeof part?.text === "string" ? part.text : "").join("").trim();
    if (text) return text;
  }
  throw new Error("Gemini returned no translated text.");
}

function getTranslationStyleInstruction(targetLang, translationLevel = "natural") {
  const language = targetLang.trim();
  const normalized = language.toLowerCase();
  const arabic = normalized === "ar" || normalized.startsWith("ar-");
  if (translationLevel === "simple") {
    return arabic
      ? "Use simple, high-frequency everyday Modern Standard Arabic words and short, direct sentences suitable for an A2-B1 language learner. Avoid rare, overly formal, or literary vocabulary while preserving the full meaning."
      : `Use simple, high-frequency everyday ${language} vocabulary and short, direct sentences suitable for an A2-B1 language learner while preserving the full meaning.`;
  }
  return arabic
    ? "Use natural Modern Standard Arabic where appropriate."
    : `Use natural, idiomatic ${language} suitable for spoken subtitles.`;
}

function normalizeArabicFathatayn(text) {
  return String(text ?? "").replace(
    /([\u0621-\u064A])([\u064B-\u065F\u0670]*)([اى])\u064B/g,
    (match, letter, marks, alif) => letter + marks.replace(/[\u064B\u064E]/g, "") + "\u064B" + alif
  );
}

function stripFillerSounds(text, options = {}) {
  const allowEnShort = options.allowEnShort !== false;
  let result = normalizeArabicFathatayn(text);
  let removed = false;
  result = result.replace(/[\p{L}\p{M}\p{N}]+(?:[-'’][\p{L}\p{M}\p{N}]+)*/gu, (word, offset, source) => {
    const arabic = /^(?:ه[\u064B-\u065F\u0670]*م(?:[\u064B-\u065F\u0670]*م)+[\u064B-\u065F\u0670]*ا?|م(?:[\u064B-\u065F\u0670]*م){2,}[\u064B-\u065F\u0670]*ا?|هم\u0651\u064Bا?|مم\u064Bا)$/u.test(word);
    const english = allowEnShort && word !== word.toUpperCase() && /^(?:um+|uh+|hm+|mm+|erm+|er)$/i.test(word);
    if ((!arabic && !english) || /\p{N}\s+$/u.test(source.slice(0, offset))) return word;
    removed = true;
    return "";
  });
  if (!removed) return result;
  return result
    .replace(/(^|[\s([{])[,،]\s*/gu, "$1")
    .replace(/([,،;؛])\s*[,،;؛]+/gu, "$1")
    .replace(/[,،;؛]\s*([.!?؟])/gu, "$1")
    .replace(/\s+([.!?؟،,؛;])/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanTranslationText(text, targetLang) {
  const language = String(targetLang || "").trim().toLowerCase();
  return stripFillerSounds(normalizeArabicFathatayn(text), {
    allowEnShort: !language || language === "en" || language.startsWith("en-") ||
      language === "ar" || language.startsWith("ar-")
  });
}

function getFillerAndOrthographyInstruction(targetLang) {
  const language = targetLang.trim().toLowerCase();
  if (language === "ar" || language.startsWith("ar-")) {
    return "Omit spoken hesitation fillers such as um, uh, hmm, and erm rather than translating or transliterating them. When using fathatayn with a trailing alif or alif maqṣūra, place fathatayn on the preceding consonant (for example, شكرًا, not شكراً).";
  }
  return "Omit spoken hesitation fillers such as um, uh, hmm, and erm instead of translating them.";
}

function makeTranslationPrompt(text, sourceLang, targetLang, contextSentences = [], translationLevel = "natural") {
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("Translation text must not be empty.");
  }
  if (typeof sourceLang !== "string" || !sourceLang.trim() ||
      typeof targetLang !== "string" || !targetLang.trim()) {
    throw new Error("A source and target language are required.");
  }

  const contextBlock = Array.isArray(contextSentences) && contextSentences.length > 0
    ? `\nContext from preceding cues:\n${contextSentences.map(item => String(item).trim()).filter(Boolean).join("\n")}\n`
    : "";
  return (
    `Translate the following text from ${sourceLang.trim()} to ${targetLang.trim()}.\n` +
    contextBlock +
    `${getTranslationStyleInstruction(targetLang, translationLevel)} ${getFillerAndOrthographyInstruction(targetLang)} Return only the translation, with no notes or quotations.\n\n` +
    text.trim()
  );
}

async function requestGeminiTranslation(text, sourceLang, targetLang, apiKey, model, contextSentences = [], translationLevel = "natural") {
  validateGeminiSettings(apiKey, model);
  const prompt = makeTranslationPrompt(text, sourceLang, targetLang, contextSentences, translationLevel);
  const modelName = encodeURIComponent(model.trim());
  const response = await fetchGemini(
    `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey.trim() },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 2048
        }
      })
    },
    async response => {
      if (!response.ok) await throwGeminiHttpError(response);
      return extractGeminiText(await readGeminiJson(response));
    }
  );
  return response;
}

function parseBatchTranslationJson(rawText) {
  const stripped = String(rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(stripped);
  if (!Array.isArray(parsed)) {
    throw new Error("Batch translation did not return a JSON array.");
  }
  const byId = new Map();
  for (const entry of parsed) {
    if (
      entry &&
      Number.isInteger(entry.id) &&
      typeof entry.translation === "string" &&
      entry.translation.trim()
    ) {
      byId.set(entry.id, entry.translation.trim());
    }
  }
  return byId;
}

function makeBatchTranslationPrompt(items, sourceLang, targetLang, translationLevel = "natural") {
  const firstContext = Array.isArray(items[0]?.prevContext) && items[0].prevContext.length > 0
    ? `\nPreceding context (do not translate these, use only for continuity):\n${items[0].prevContext.join("\n")}\n`
    : "";

  const payloadItems = items.map((item, idx) => ({
    id: idx,
    text: String(item.text || "").trim(),
    ...(Number.isFinite(item.approxSec) && item.approxSec > 0
      ? { targetSec: Number(item.approxSec.toFixed(1)) } : {}),
    ...(item.continues === true ? { continues: true } : {})
  }));

  return (
    `Translate each subtitle cue in the JSON array from ${sourceLang.trim()} to ${targetLang.trim()}.\n` +
    firstContext +
    `${getTranslationStyleInstruction(targetLang, translationLevel)} ${getFillerAndOrthographyInstruction(targetLang)} Keep each translation aligned 1-to-1 with its id.\n` +
    (payloadItems.some(item => "targetSec" in item || item.continues)
      ? "Keep each translation concise and roughly match its targetSec spoken duration when provided. When continues is true, the cue continues mid-sentence into the next id—keep the phrasing connected and do not end it with a period.\n"
      : "") +
    'Return ONLY a JSON array of objects in the form [{"id": 0, "translation": "..."}].\n\n' +
    JSON.stringify(payloadItems)
  );
}

async function requestGeminiBatchTranslation(items, sourceLang, targetLang, apiKey, model, translationLevel = "natural") {
  validateGeminiSettings(apiKey, model);
  if (!Array.isArray(items) || items.length === 0) return new Map();
  const prompt = makeBatchTranslationPrompt(items, sourceLang, targetLang, translationLevel);

  const modelName = encodeURIComponent(model.trim());
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;

  const sendRequest = async (useSchema) => {
    const generationConfig = {
      temperature: 0.2,
      maxOutputTokens: 8192
    };
    if (useSchema) {
      generationConfig.responseMimeType = "application/json";
      generationConfig.responseSchema = {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            id: { type: "INTEGER" },
            translation: { type: "STRING" }
          },
          required: ["id", "translation"]
        }
      };
    }
    return fetchGemini(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey.trim() },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig
      })
    }, async response => {
      if (!response.ok && response.status === 400 && useSchema) return null;
      if (!response.ok) await throwGeminiHttpError(response);
      return extractGeminiText(await readGeminiJson(response));
    });
  };

  let rawText = await sendRequest(true);
  if (rawText === null) rawText = await sendRequest(false);
  return parseBatchTranslationJson(rawText);
}

async function requestGroq(prompt, apiKey, model) {
  if (typeof apiKey !== "string" || !apiKey.trim()) throw new Error("Enter a Groq API key.");
  if (typeof model !== "string" || !/^[A-Za-z0-9._/-]+$/.test(model.trim())) {
    throw new Error("Enter a valid Groq model name.");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey.trim()}` },
      body: JSON.stringify({ model: model.trim(), messages: [{ role: "user", content: prompt }], temperature: 0.2 }),
      signal: controller.signal
    });
    if (!response.ok) {
      const details = (await response.text()).trim().slice(0, 300);
      throw new Error(`Groq returned HTTP ${response.status}${details ? `: ${details}` : ""}`);
    }
    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) throw new Error("Groq returned no translated text.");
    return text.trim();
  } finally {
    clearTimeout(timeout);
  }
}

async function requestGroqTranslation(text, sourceLang, targetLang, apiKey, model, contextSentences = [], translationLevel = "natural") {
  return requestGroq(makeTranslationPrompt(text, sourceLang, targetLang, contextSentences, translationLevel), apiKey, model);
}

async function requestGroqBatchTranslation(items, sourceLang, targetLang, apiKey, model, translationLevel = "natural") {
  if (!Array.isArray(items) || items.length === 0) return new Map();
  const text = await requestGroq(makeBatchTranslationPrompt(items, sourceLang, targetLang, translationLevel), apiKey, model);
  return parseBatchTranslationJson(text);
}

async function executeTranslation(settings, runGemini, runGroq) {
  const hasGemini = Boolean(settings.geminiApiKey.trim());
  if (hasGemini) {
    try {
      return await executeGeminiWithFallback(settings.geminiModel, runGemini, { apiKey: settings.geminiApiKey.trim() });
    } catch (error) {
      if (!(error instanceof GeminiRequestError) || error.category === "fatal" || !settings.groqApiKey.trim()) throw error;
    }
  } else if (!settings.groqApiKey.trim()) {
    throw new Error("Enter a Gemini or Groq API key.");
  }
  const value = await runGroq(settings.groqModel);
  return { value, usedModel: `groq/${settings.groqModel}`, fallbackFrom: hasGemini ? settings.geminiModel : null };
}

async function translateCached(text, sourceLang, targetLang, forceRefresh, contextSentences = []) {
  const settings = await getTranslationSettings();
  const model = settings.geminiApiKey.trim() ? settings.geminiModel : null;
  const sourceText = stripFillerSounds(text, {
    allowEnShort: /^(?:en|ar)(?:-|$)/i.test(String(sourceLang || "").trim())
  });
  const key = await createTranslationCacheKey(sourceText, sourceLang, targetLang, contextSentences, settings.translationLevel);

  if (!forceRefresh) {
    const cached = await YTLLTranslationCache.get(key);
    if (cached?.translatedText) {
      return { ok: true, translatedText: cleanTranslationText(cached.translatedText, targetLang), cached: true, ...cachedModelInfo([cached], model) };
    }
  }

  if (translationInFlight.has(key)) {
    const result = await translationInFlight.get(key);
    return { ok: true, translatedText: cleanTranslationText(result.value, targetLang), cached: false, usedModel: result.usedModel, fallbackFrom: result.fallbackFrom };
  }

  const translation = (async () => {
    const result = await executeTranslation(
      settings,
      selectedModel => requestGeminiTranslation(
        sourceText, sourceLang, targetLang, settings.geminiApiKey, selectedModel, contextSentences, settings.translationLevel
      ),
      selectedModel => requestGroqTranslation(
        sourceText, sourceLang, targetLang, settings.groqApiKey, selectedModel, contextSentences, settings.translationLevel
      )
    );
    const value = cleanTranslationText(result.value, targetLang);
    await YTLLTranslationCache.put({ key, translatedText: value, usedModel: result.usedModel, createdAt: Date.now() });
    return { ...result, value };
  })();
  translationInFlight.set(key, translation);
  try {
    const result = await translation;
    return { ok: true, translatedText: result.value, cached: false, usedModel: result.usedModel, fallbackFrom: result.fallbackFrom };
  } finally {
    translationInFlight.delete(key);
  }
}

async function translateBatchCached(items, sourceLang, targetLang, forceRefresh) {
  const settings = await getTranslationSettings();
  const model = settings.geminiApiKey.trim() ? settings.geminiModel : null;

  if (!Array.isArray(items) || items.length === 0) {
    return { ok: true, translations: {}, cachedCount: 0, fetchedCount: 0, usedModel: null, fallbackFrom: null };
  }

  const translations = {};
  const uncached = [];
  const matchedRecords = [];
  let cachedCount = 0;

  const validItems = [];
  for (const item of items) {
    const index = item?.index;
    const text = typeof item?.text === "string" ? stripFillerSounds(item.text.trim(), {
      allowEnShort: /^(?:en|ar)(?:-|$)/i.test(String(sourceLang || "").trim())
    }) : "";
    const prevContext = Array.isArray(item?.prevContext) ? item.prevContext : [];
    if (!Number.isInteger(index) || !text) continue;
    validItems.push({ index, text, prevContext, approxSec: item.approxSec, continues: item.continues });
  }
  const candidates = await Promise.all(validItems.map(async item => ({
    ...item,
    key: await createTranslationCacheKey(item.text, sourceLang, targetLang, item.prevContext, settings.translationLevel)
  })));
  const cachedRecords = forceRefresh ? [] : await YTLLTranslationCache.getBatch(candidates.map(item => item.key));
  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    if (cachedRecords[i]?.translatedText) {
      translations[item.index] = cleanTranslationText(cachedRecords[i].translatedText, targetLang);
      cachedCount += 1;
      matchedRecords.push(cachedRecords[i]);
    } else {
      uncached.push(item);
    }
  }

  if (uncached.length === 0) {
    return { ok: true, translations, cachedCount, fetchedCount: 0, ...cachedModelInfo(matchedRecords, model) };
  }

  const batchKey = `batch::${uncached.map(item => item.key).join(",")}`;
  if (translationInFlight.has(batchKey)) {
    const shared = await translationInFlight.get(batchKey);
    uncached.forEach((item, index) => {
      if (shared.value[index]) translations[item.index] = shared.value[index];
    });
    return { ok: true, translations, cachedCount, fetchedCount: 0, usedModel: shared.usedModel,
      fallbackFrom: shared.fallbackFrom, reason: shared.reason };
  }

  const batchJob = (async () => {
    const singleRequest = async (item, preferred) => {
      const requestGroq = selectedModel => requestGroqTranslation(
        item.text, sourceLang, targetLang, settings.groqApiKey, selectedModel, item.prevContext, settings.translationLevel
      );
      if (preferred?.usedModel.startsWith("groq/")) {
        return { value: await requestGroq(settings.groqModel), usedModel: preferred.usedModel, fallbackFrom: preferred.fallbackFrom };
      }
      const selectedSettings = preferred
        ? { ...settings, geminiModel: preferred.usedModel }
        : settings;
      const result = await executeTranslation(selectedSettings,
        selectedModel => requestGeminiTranslation(item.text, sourceLang, targetLang, settings.geminiApiKey, selectedModel, item.prevContext, settings.translationLevel),
        requestGroq
      );
      if (result.usedModel !== settings.geminiModel && settings.geminiApiKey.trim()) {
        result.fallbackFrom = settings.geminiModel;
      }
      return result;
    };
    const single = uncached.length === 1 &&
      !(Number.isFinite(uncached[0].approxSec) && uncached[0].approxSec > 0) &&
      uncached[0].continues !== true;
    const result = single
      ? await singleRequest(uncached[0])
      : await executeTranslation(settings,
        selectedModel => requestGeminiBatchTranslation(uncached, sourceLang, targetLang, settings.geminiApiKey, selectedModel, settings.translationLevel),
        selectedModel => requestGroqBatchTranslation(uncached, sourceLang, targetLang, settings.groqApiKey, selectedModel, settings.translationLevel)
      );
    const byId = single ? new Map([[0, result.value]]) : result.value;
    const values = uncached.map((_, index) => {
      const value = byId.get(index);
      return typeof value === "string" ? cleanTranslationText(value, targetLang) : value;
    });
    const records = uncached.flatMap((item, index) => values[index] ? [{
      key: item.key, translatedText: values[index], usedModel: result.usedModel, createdAt: Date.now()
    }] : []);
    if (records.length) await YTLLTranslationCache.putTranslationBatch(records);
    let reason;
    for (let index = 0; index < uncached.length; index++) {
      if (values[index]) continue;
      try {
        const missing = await singleRequest(uncached[index], result);
        const translatedText = cleanTranslationText(missing.value, targetLang);
        await YTLLTranslationCache.putTranslationBatch([{
          key: uncached[index].key, translatedText, usedModel: missing.usedModel, createdAt: Date.now()
        }]);
        values[index] = translatedText;
        result.usedModel = missing.usedModel;
        result.fallbackFrom = missing.fallbackFrom;
      } catch (error) {
        if (!values.some(Boolean)) throw error;
        reason = error?.message || String(error);
        break;
      }
    }
    return { ...result, value: values, reason };
  })();

  translationInFlight.set(batchKey, batchJob);
  try {
    const result = await batchJob;
    uncached.forEach((item, index) => {
      if (result.value[index]) translations[item.index] = result.value[index];
    });
    return {
      ok: true,
      translations,
      cachedCount,
      fetchedCount: result.value.filter(Boolean).length,
      usedModel: result.usedModel,
      fallbackFrom: result.fallbackFrom,
      reason: result.reason
    };
  } finally {
    translationInFlight.delete(batchKey);
  }
}

function normalizeText(text) {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function normalizePhraseSegments(item) {
  if (!Array.isArray(item?.segments) || item.segments.length === 0) return null;
  return item.segments.map(seg => {
    const breakMs = Number(seg?.breakBeforeMs);
    return {
      text: String(seg?.text || ""),
      breakBeforeMs: Number.isFinite(breakMs) && breakMs > 0 ? Math.min(400, Math.max(100, breakMs)) : 0
    };
  });
}

async function createCacheKey(voice, text, segments = null) {
  const identity = segments
    ? `phrase:${JSON.stringify(segments.map(seg => [normalizeText(cleanText(seg.text, voice)), seg.breakBeforeMs]))}`
    : cleanText(text, voice);
  const normalized = normalizeText(identity);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return `${voice}::${hash}`;
}

function cleanText(text, voice) {
  let result = String(text ?? "");
  
  result = result.replace(/\[[^\]\r\n]{1,60}\]/g, "");
  result = result.replace(/[\u266A\u266B\u{1F3B5}\u{1F3B6}]+/gu, "");
  result = result.replace(/\(\s*(?:music|applause|laughter|laughing|laughs|chuckles|snorts?|sighs?|groans?|coughs?|sneezes?|gasps?|cheering|cheers|crying|sobbing|screaming|yelling|whispering|bleep|censored|inaudible|indistinct|crosstalk|sfx|sound\s+effects?|background\s+noise|silence|موسيقى|تصفيق|ضحك|تنهد|سعال|صمت)(?:\s|[^)\r\n]){0,40}\)/gi, "");
  result = result.replace(/\*\s*(?:music|applause|laughter|laughing|laughs|chuckles|snorts?|sighs?|groans?|coughs?|cheering|crying|gasps?|sfx)\s*\*/gi, "");
  
  result = result.replace(/\s*\(([^()]*)\)/g, (match, contents, offset, source) => {
    const isLatinGloss = /^[A-Za-z0-9\s'".,!?:;&-]+$/.test(contents);
    const hasArabicBefore = /[\u0600-\u06FF]/.test(source.slice(0, offset));
    return isLatinGloss && hasArabicBefore ? "" : match;
  });
  const locale = voice ? getVoiceLocale(voice).toLowerCase() : "";
  const allowEnShort = !locale || locale.startsWith("en-") || locale.startsWith("ar-");
  result = normalizeArabicFathatayn(result);
  result = stripFillerSounds(result, { allowEnShort });
  return result.replace(/\s+/g, " ").trim();
}

function escapeXml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function getVoiceLocale(voice) {
  const match = String(voice || "").match(/^[a-z]{2,3}-[A-Z]{2}/);
  return match ? match[0] : "ar-SA";
}

function getTestPhraseForVoice(voice) {
  const normalized = String(voice || "").trim().toLowerCase();
  if (normalized.startsWith("en-")) return "Hello, this is a test of the English dubbing voice.";
  if (normalized.startsWith("ar-")) return TTS_TEST_PHRASE;
  return "Hello, this is a test of the dubbing voice.";
}

function textToInnerSsml(text, voice) {
  if (Array.isArray(text)) {
    const segments = text.map(seg => ({
      inner: textToInnerSsml(seg.text, voice),
      breakBeforeMs: seg.breakBeforeMs
    })).filter(seg => seg.inner);
    return segments.map((seg, index) =>
      (index === 0 ? "" : seg.breakBeforeMs > 0 ? ` <break time="${seg.breakBeforeMs}ms"/> ` : " ") +
      seg.inner
    ).join("");
  }
  const cleaned = cleanText(text, voice);
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return "";

  const normalizedVoice = voice.toLowerCase();
  if (!normalizedVoice.includes("multilingual") || normalizedVoice.startsWith("en-")) {
    return escapeXml(cleaned);
  }

  const parts = cleaned.split(/([A-Za-z][A-Za-z0-9'’.-]*(?:\s+[A-Za-z][A-Za-z0-9'’.-]*)*)/g);
  return parts.map((part, index) => {
    const escaped = escapeXml(part);
    return index % 2 === 1 ? `<lang xml:lang="en-US">${escaped}</lang>` : escaped;
  }).join("");
}

function textToSsml(text, voice) {
  const inner = textToInnerSsml(text, voice);
  if (!inner) return "";
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(getVoiceLocale(voice))}"><voice name="${escapeXml(voice)}">${inner}</voice></speak>`;
}

function itemsToBatchSsml(texts, voice) {
  const segments = [];
  for (const text of texts) {
    const inner = textToInnerSsml(text, voice);
    if (!inner) return "";
    segments.push(inner);
  }
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(getVoiceLocale(voice))}"><voice name="${escapeXml(voice)}">${segments.join(` ${BATCH_SSML_BREAK} `)}</voice></speak>`;
}

function validateVoice(voice) {
  if (typeof voice !== "string" || !/^[A-Za-z0-9-]{1,100}$/.test(voice.trim())) {
    throw new Error("Select or enter a valid Azure voice name.");
  }
}

function validateCredentials(key, region, voice) {
  if (typeof key !== "string" || !key.trim()) {
    throw new Error("Enter an Azure Speech Key.");
  }
  if (typeof region !== "string" || !/^[a-z0-9-]+$/i.test(region.trim())) {
    throw new Error("Enter a valid Azure region, such as eastus.");
  }
  validateVoice(voice);
}

async function requestSpeechFromSsml(ssml, key, region, voice) {
  validateCredentials(key, region, voice);
  if (!ssml) {
    throw new Error("No speakable letters or numbers remain after text cleaning.");
  }
  const response = await fetch(`https://${region.trim()}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": key.trim(),
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3"
    },
    body: ssml
  });

  if (!response.ok) {
    const details = (await response.text()).trim().slice(0, 300);
    throw new Error(`Azure Speech returned HTTP ${response.status}${details ? `: ${details}` : ""}`);
  }
  return await response.arrayBuffer();
}

async function requestSpeech(text, key, region, voice) {
  const ssml = textToSsml(text, voice.trim());
  return requestSpeechFromSsml(ssml, key, region, voice);
}

function toBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function fromBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getTtsSettings() {
  const stored = await browser.storage.local.get("ttsSettings");
  return {
    ...DEFAULT_TTS_SETTINGS,
    ...stored.ttsSettings,
    autoRotateVoice: typeof stored.ttsSettings?.autoRotateVoice === "boolean"
      ? stored.ttsSettings.autoRotateVoice : DEFAULT_TTS_SETTINGS.autoRotateVoice
  };
}

async function synthesizeCached(text, voice, forceRefresh, segments = null) {
  const generation = audioCacheGeneration;
  const settings = await getTtsSettings();
  const selectedVoice = voice || settings.azureVoice;
  validateVoice(selectedVoice);
  const voiceName = selectedVoice.trim();
  const key = await createCacheKey(voiceName, text, segments);

  if (!forceRefresh) {
    const cached = await YTLLTTSCache.get(key);
    if (cached) {
      return {
        ok: true,
        audioBase64: toBase64(cached.arrayBuffer),
        mimeType: cached.mimeType || "audio/mpeg",
        cached: true
      };
    }
  }

  if (generation !== audioCacheGeneration) {
    throw new Error("Audio cache was cleared during the request.");
  }
  if (inFlight.has(key)) {
    const audio = await inFlight.get(key);
    return {
      ok: true,
      audioBase64: toBase64(audio.arrayBuffer),
      mimeType: audio.mimeType || "audio/mpeg",
      cached: false
    };
  }

  const synthesis = (async () => {
    validateCredentials(settings.azureKey, settings.azureRegion, voiceName);
    const arrayBuffer = await requestSpeech(segments || text, settings.azureKey, settings.azureRegion, voiceName);
    const mimeType = "audio/mpeg";
    if (generation === audioCacheGeneration) {
      await YTLLTTSCache.put({ key, arrayBuffer, mimeType, createdAt: Date.now() });
    }
    return { arrayBuffer, mimeType };
  })();
  inFlight.set(key, synthesis);
  try {
    const audio = await synthesis;
    return {
      ok: true,
      audioBase64: toBase64(audio.arrayBuffer),
      mimeType: audio.mimeType,
      cached: false
    };
  } finally {
    if (inFlight.get(key) === synthesis) inFlight.delete(key);
  }
}

async function synthesizeBatchCached(items, voice) {
  const generation = audioCacheGeneration;
  const settings = await getTtsSettings();
  const selectedVoice = (typeof voice === "string" && voice.trim()) || settings.azureVoice;
  validateVoice(selectedVoice);
  const voiceName = selectedVoice.trim();

  if (!Array.isArray(items) || items.length === 0) {
    return { ok: true, cachedItems: [], failedItems: [], batchAudioBase64: null, batchedItems: [] };
  }

  const cachedItems = [];
  const failedItems = [];
  const uncachedItems = [];

  const validItems = [];
  for (const item of items) {
    const clientKey = item?.key;
    const text = typeof item?.text === "string" ? item.text : "";
    const segments = normalizePhraseSegments(item);
    if (!clientKey || (!segments && !text.trim())) continue;

    if (!textToInnerSsml(segments || text, voiceName)) {
      failedItems.push({ clientKey, reason: "No speakable letters or numbers remain after text cleaning." });
      continue;
    }

    validItems.push({ clientKey, text, segments });
  }
  const candidates = await Promise.all(validItems.map(async item => ({
    ...item,
    cacheKey: await createCacheKey(voiceName, item.text, item.segments)
  })));
  const cachedRecords = await YTLLTTSCache.getBatch(candidates.map(item => item.cacheKey));
  if (generation !== audioCacheGeneration) {
    throw new Error("Audio cache was cleared during the request.");
  }
  for (let i = 0; i < candidates.length; i++) {
    const { clientKey, text, segments, cacheKey } = candidates[i];
    const cached = cachedRecords[i];
    if (cached) {
      cachedItems.push({
        clientKey,
        audioBase64: toBase64(cached.arrayBuffer),
        mimeType: cached.mimeType || "audio/mpeg",
        cached: true
      });
    } else {
      uncachedItems.push({ clientKey, text, segments, cacheKey });
    }
  }

  if (uncachedItems.length === 0) {
    return { ok: true, cachedItems, failedItems, batchAudioBase64: null, batchedItems: [] };
  }

  if (uncachedItems.length === 1) {
    const single = uncachedItems[0];
    const singleRes = await synthesizeCached(single.text, voiceName, false, single.segments);
    cachedItems.push({
      clientKey: single.clientKey,
      audioBase64: singleRes.audioBase64,
      mimeType: singleRes.mimeType,
      cached: singleRes.cached
    });
    return { ok: true, cachedItems, failedItems, batchAudioBase64: null, batchedItems: [] };
  }

  const batchCacheIdentity = `ttsbatch::${voiceName}::${uncachedItems.map(i => i.cacheKey).join(",")}`;
  if (inFlight.has(batchCacheIdentity)) {
    const shared = await inFlight.get(batchCacheIdentity);
    return {
      ok: true,
      cachedItems,
      failedItems,
      batchAudioBase64: shared.batchAudioBase64,
      batchMimeType: shared.batchMimeType,
      batchedItems: uncachedItems.map(i => ({
        clientKey: i.clientKey, text: i.text, ...(i.segments ? { segments: i.segments } : {})
      }))
    };
  }

  const batchSynthesis = (async () => {
    validateCredentials(settings.azureKey, settings.azureRegion, voiceName);
    const ssml = itemsToBatchSsml(uncachedItems.map(i => i.segments || i.text), voiceName);
    const arrayBuffer = await requestSpeechFromSsml(ssml, settings.azureKey, settings.azureRegion, voiceName);
    return {
      batchAudioBase64: toBase64(arrayBuffer),
      batchMimeType: "audio/mpeg"
    };
  })();

  inFlight.set(batchCacheIdentity, batchSynthesis);
  try {
    const result = await batchSynthesis;
    return {
      ok: true,
      cachedItems,
      failedItems,
      batchAudioBase64: result.batchAudioBase64,
      batchMimeType: result.batchMimeType,
      batchedItems: uncachedItems.map(i => ({
        clientKey: i.clientKey, text: i.text, ...(i.segments ? { segments: i.segments } : {})
      }))
    };
  } finally {
    if (inFlight.get(batchCacheIdentity) === batchSynthesis) inFlight.delete(batchCacheIdentity);
  }
}

browser.runtime.onMessage.addListener(async (message, sender) => {
  if (!message || typeof message.type !== "string") {
    return undefined;
  }

  try {
    if (message.type === "YTLL_OPEN_SETTINGS") {
      const tabId = sender?.tab?.id;
      const suffix = Number.isInteger(tabId) ? `?tabId=${tabId}` : "";
      await browser.tabs.create({ url: browser.runtime.getURL(`popup.html${suffix}`) });
      return { ok: true };
    }
    if (message.type === "YTLL_TTS_SYNTHESIZE") {
      const segments = normalizePhraseSegments(message);
      if (!segments && (typeof message.text !== "string" || !message.text.trim())) {
        throw new Error("TTS text must not be empty.");
      }
      return await synthesizeCached(message.text || "", message.voice, message.forceRefresh === true, segments);
    }
    if (message.type === "YTLL_TTS_SYNTHESIZE_BATCH") {
      return await synthesizeBatchCached(message.items, message.voice);
    }
    if (message.type === "YTLL_TTS_CACHE_PUT") {
      const generation = audioCacheGeneration;
      const settings = await getTtsSettings();
      const selectedVoice = message.voice || settings.azureVoice;
      validateVoice(selectedVoice);
      const segments = normalizePhraseSegments(message);
      if ((!segments && (typeof message.text !== "string" || !message.text.trim())) ||
          (segments && !textToInnerSsml(segments, selectedVoice.trim())) ||
          typeof message.audioBase64 !== "string") {
        throw new Error("Invalid TTS cache payload.");
      }
      const key = await createCacheKey(selectedVoice.trim(), message.text || "", segments);
      if (generation !== audioCacheGeneration) {
        throw new Error("Audio cache was cleared during the request.");
      }
      await YTLLTTSCache.put({
        key,
        arrayBuffer: fromBase64(message.audioBase64),
        mimeType: message.mimeType || "audio/wav",
        createdAt: Date.now()
      });
      return { ok: true };
    }
    if (message.type === "YTLL_TTS_TEST") {
      const { azureKey, azureRegion, azureVoice } = message;
      const audio = await requestSpeech(getTestPhraseForVoice(azureVoice), azureKey, azureRegion, azureVoice);
      return { ok: true, audioBase64: toBase64(audio), mimeType: "audio/mpeg" };
    }
    if (message.type === "YTLL_TTS_CLEAR_CACHE") {
      audioCacheGeneration++;
      inFlight.clear();
      await YTLLTTSCache.clear();
      return { ok: true };
    }
    if (
      message.type === "YTLL_TRANSLATE" ||
      message.type === "YTLL_TRANSLATE_TEXT" ||
      message.type === "YTLL_GEMINI_TRANSLATE"
    ) {
      return await translateCached(
        message.text,
        message.sourceLang || "en",
        message.targetLang || "ar",
        message.forceRefresh === true,
        Array.isArray(message.contextSentences) ? message.contextSentences : []
      );
    }
    if (message.type === "YTLL_TRANSLATE_BATCH") {
      return await translateBatchCached(
        message.items,
        message.sourceLang || "en",
        message.targetLang || "ar",
        message.forceRefresh === true
      );
    }
    if (
      message.type === "YTLL_TRANSLATION_TEST" ||
      message.type === "YTLL_GEMINI_TEST"
    ) {
      const apiKey = typeof message.geminiApiKey === "string"
        ? message.geminiApiKey
        : (await getTranslationSettings()).geminiApiKey;
      const model = typeof message.geminiModel === "string"
        ? message.geminiModel
        : (await getTranslationSettings()).geminiModel;
      validateGeminiSettings(apiKey, model);
      const result = await executeGeminiWithFallback(
        model,
        selectedModel => requestGeminiTranslation(
          "Hello, this is a translation test.", "English", "Arabic", apiKey, selectedModel
        ),
        { apiKey: apiKey.trim() }
      );
      return { ok: true, translatedText: result.value, usedModel: result.usedModel, fallbackFrom: result.fallbackFrom };
    }
    if (message.type === "YTLL_GROQ_TEST") {
      const settings = await getTranslationSettings();
      const apiKey = typeof message.groqApiKey === "string" ? message.groqApiKey : settings.groqApiKey;
      const model = typeof message.groqModel === "string" ? message.groqModel : settings.groqModel;
      const translatedText = await requestGroqTranslation(
        "Hello, this is a translation test.", "English", "Arabic", apiKey, model
      );
      return { ok: true, translatedText, usedModel: `groq/${model.trim()}`, fallbackFrom: null };
    }
    if (
      message.type === "YTLL_TRANSLATION_CLEAR_CACHE" ||
      message.type === "YTLL_GEMINI_CLEAR_CACHE"
    ) {
      await YTLLTranslationCache.clear();
      await YTLLVideoCache.clear();
      return { ok: true };
    }
    if (message.type === "YTLL_VIDEO_CACHE_GET") {
      const key = makeVideoCacheKey(message.videoId, message.sourceLang, message.targetLang, message.translationLevel);
      const record = await YTLLVideoCache.get(key);
      if (!record) return { ok: true, found: false };
      return {
        ok: true,
        found: true,
        cues: record.cues,
        metadata: record.metadata,
        updatedAt: record.updatedAt
      };
    }
    if (message.type === "YTLL_VIDEO_CACHE_PUT") {
      if (!message.videoId || !Array.isArray(message.cues) || message.cues.length === 0) {
        return { ok: false, reason: "Invalid video cache payload." };
      }
      const key = makeVideoCacheKey(message.videoId, message.sourceLang, message.targetLang, message.translationLevel);
      const savedAt = await YTLLVideoCache.put({
        key,
        videoId: message.videoId,
        sourceLang: message.sourceLang || "en",
        targetLang: message.targetLang || "ar",
        cues: message.cues,
        metadata: message.metadata || { title: "", channel: "" }
      });
      return { ok: true, savedAt };
    }
    if (message.type === "YTLL_VIDEO_CACHE_DELETE") {
      const key = makeVideoCacheKey(message.videoId, message.sourceLang, message.targetLang, message.translationLevel);
      await YTLLVideoCache.delete(key);
      return { ok: true };
    }
    if (message.type === "YTLL_VIDEO_CACHE_CLEAR") {
      await YTLLVideoCache.clear();
      return { ok: true };
    }
    if (message.type === "YTLL_CLEAR_ALL_CACHE") {
      audioCacheGeneration++;
      inFlight.clear();
      await YTLLCache.clearAll();
      return { ok: true };
    }
    return undefined;
  } catch (error) {
    return { ok: false, reason: error && error.message ? error.message : "Request failed." };
  }
});