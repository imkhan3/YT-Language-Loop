const LANGUAGES = [
  { code: "ar", name: "Arabic (ar)" },
  { code: "en", name: "English (en)" },
  { code: "es", name: "Spanish (es)" },
  { code: "fr", name: "French (fr)" },
  { code: "de", name: "German (de)" },
  { code: "tr", name: "Turkish (tr)" },
  { code: "ja", name: "Japanese (ja)" },
  { code: "ko", name: "Korean (ko)" },
  { code: "zh", name: "Chinese (zh)" },
  { code: "hi", name: "Hindi (hi)" },
  { code: "pt", name: "Portuguese (pt)" },
  { code: "ru", name: "Russian (ru)" }
];

const DEFAULT_SETTINGS = {
  enabled: true,
  targetLang: "ar",
  sourceLang: "en",
  subtitlesPerLoop: 5,
  subtitleScale: 1.0,
  mobileSubtitleBottomPct: 12,
  mobileTabTopPct: 50,
  hudMinimized: false,
  numPlaybacks: 3,
  playbacks: [
    { audio: "source", subtitles: "target", speed: 1.0 },
    { audio: "target", subtitles: "target", speed: 0.75 },
    { audio: "target", subtitles: "target", speed: 1.0 }
  ]
};

const DEFAULT_TTS_SETTINGS = {
  dubMode: "auto",
  translationLevel: "natural",
  geminiApiKey: "",
  geminiModel: "gemini-3.1-flash-lite",
  groqApiKey: "",
  groqModel: "qwen3.8-27b",
  azureKey: "",
  azureRegion: "eastus",
  azureVoice: "ar-SA-HamedNeural",
  autoRotateVoice: false,
  voicesByLang: { ar: "ar-SA-HamedNeural", en: "en-US-AndrewNeural" },
  overflowBehavior: "speedup",
  phraseGrouping: true,
  dubVolume: 1.0
};

let state = structuredClone(DEFAULT_SETTINGS);
let ttsSettings = structuredClone(DEFAULT_TTS_SETTINGS);
// Keeps previously configured rows in memory if user temporarily lowers numPlaybacks
let playbackCache = structuredClone(DEFAULT_SETTINGS.playbacks);
let statusTimer = null;
let testAudio = null;
const params = new URLSearchParams(window.location?.search || "");
const isSidebar = params.get("sidebar") === "1";
const explicitTabId = /^\d+$/.test(params.get("tabId") || "") ? Number(params.get("tabId")) : null;
document.body?.classList?.toggle("is-sidebar", isSidebar);
document.body?.classList?.toggle("is-tab", !isSidebar && explicitTabId !== null);
let activeTabId = explicitTabId;
let sidebarRefreshVersion = 0;
let transcriptPollTimer = null;
let transcriptRequestVersion = 0;
let transcriptAppliedVersion = 0;
let transcriptVideoId = "";
let transcriptCues = [];
let transcriptMetadata = null;
let transcriptItems = [];
let transcriptActiveCueIdx = -1;
let transcriptFeedbackSignature = "";
let dismissedTranscriptFeedback = new Set();
let lastTranscriptInteraction = 0;
let scrollToActiveOnNextTranscript = false;
let videoCacheStatusRequest = 0;

const els = {
  enabled: document.getElementById("enabled"),
  main: document.getElementById("settings-form"),
  targetLang: document.getElementById("targetLang"),
  sourceLang: document.getElementById("sourceLang"),
  swapLangsBtn: document.getElementById("swapLangsBtn"),
  subtitlesPerLoop: document.getElementById("subtitlesPerLoop"),
  subtitlesDecBtn: document.getElementById("subtitlesDecBtn"),
  subtitlesIncBtn: document.getElementById("subtitlesIncBtn"),
  subtitleScale: document.getElementById("subtitleScale"),
  subtitleScaleValue: document.getElementById("subtitleScaleValue"),
  numPlaybacks: document.getElementById("numPlaybacks"),
  playbackList: document.getElementById("playback-list"),
  resetBtn: document.getElementById("resetBtn"),
  reloadCaptionsBtn: document.getElementById("reloadCaptionsBtn"),
  status: document.getElementById("status"),
  videoCacheStatus: document.getElementById("videoCacheStatus"),
  transcriptCard: document.getElementById("transcriptCard"),
  transcriptProgress: document.getElementById("transcriptProgress"),
  downloadTranscriptBtn: document.getElementById("downloadTranscriptBtn"),
  transcriptFeedback: document.getElementById("transcriptFeedback"),
  transcriptList: document.getElementById("transcriptList"),
  dubMode: document.getElementById("dubMode"),
  translationLevel: document.getElementById("translationLevel"),
  geminiApiKey: document.getElementById("geminiApiKey"),
  geminiModel: document.getElementById("geminiModel"),
  testGeminiBtn: document.getElementById("testGeminiBtn"),
  groqApiKey: document.getElementById("groqApiKey"),
  groqModel: document.getElementById("groqModel"),
  testGroqBtn: document.getElementById("testGroqBtn"),
  clearTranslationCacheBtn: document.getElementById("clearTranslationCacheBtn"),
  clearVideoCacheBtn: document.getElementById("clearVideoCacheBtn"),
  azureKey: document.getElementById("azureKey"),
  azureRegion: document.getElementById("azureRegion"),
  azureVoice: document.getElementById("azureVoice"),
  ttsAutoRotateVoice: document.getElementById("ttsAutoRotateVoice"),
  activeDubVoiceLabel: document.getElementById("activeDubVoiceLabel"),
  shuffleVoiceBtn: document.getElementById("shuffleVoiceBtn"),
  customAzureVoice: document.getElementById("customAzureVoice"),
  overflowBehavior: document.getElementById("overflowBehavior"),
  phraseGrouping: document.getElementById("phraseGrouping"),
  testVoiceBtn: document.getElementById("testVoiceBtn"),
  clearTtsCacheBtn: document.getElementById("clearTtsCacheBtn"),
  dubVolume: document.getElementById("dubVolume"),
  dubVolumeValue: document.getElementById("dubVolumeValue")
};

function populateLanguageSelect(selectEl) {
  const frag = document.createDocumentFragment();
  for (const lang of LANGUAGES) {
    const opt = document.createElement("option");
    opt.value = lang.code;
    opt.textContent = lang.name;
    frag.appendChild(opt);
  }
  selectEl.appendChild(frag);
}

function clamp(val, min, max, fallback) {
  if (Number.isNaN(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

function normalizeSpeed(val, fallback = 1.0) {
  const clamped = clamp(Number(val), 0.25, 4.0, fallback);
  return Math.round(clamped * 100) / 100;
}

function createStepperButton(text, label, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "stepper-btn";
  btn.textContent = text;
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", onClick);
  return btn;
}

function normalizeSubtitleScale(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? clamp(value, 0.5, 1.5, DEFAULT_SETTINGS.subtitleScale)
    : DEFAULT_SETTINGS.subtitleScale;
}

function normalizeDubVolume(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? clamp(value, 0.5, 1.5, DEFAULT_TTS_SETTINGS.dubVolume)
    : DEFAULT_TTS_SETTINGS.dubVolume;
}

async function getTargetTabId() {
  if (explicitTabId !== null) return explicitTabId;
  const request = sidebarRefreshVersion;
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (request !== sidebarRefreshVersion) return getTargetTabId();
  if (typeof tab?.id === "number") activeTabId = tab.id;
  return activeTabId;
}

async function refreshSidebarTarget() {
  const request = ++sidebarRefreshVersion;
  transcriptAppliedVersion = ++transcriptRequestVersion;
  videoCacheStatusRequest++;
  try {
    await getTargetTabId();
    if (request !== sidebarRefreshVersion) return;
    await Promise.all([refreshTranscript(), refreshVideoCacheStatus()]);
  } catch (error) {
    console.error("Failed to refresh sidebar tab:", error);
    showStatus(`Could not update active tab: ${error.message}`, true);
  }
}

function showStatus(message, isError = false) {
  els.status.textContent = message;
  els.status.classList.toggle("error", isError);
  els.status.classList.add("visible");
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    els.status.classList.remove("visible");
  }, isError ? 5000 : 1400);
}

function showSavedStatus() {
  showStatus("Saved");
}

async function saveSettings(includeTts = false) {
  try {
    state.playbacks = playbackCache.slice(0, state.numPlaybacks);
    if (includeTts) updateTtsSettingsFromForm();
    await browser.storage.local.set(includeTts ? { settings: state, ttsSettings } : { settings: state });
    showSavedStatus();
  } catch (err) {
    console.error("Failed to save settings:", err);
    if (includeTts) showStatus(`Settings save failed: ${err.message}`, true);
  }
}

function selectedAzureVoice() {
  return els.azureVoice.value === "custom"
    ? els.customAzureVoice.value.trim()
    : els.azureVoice.value;
}

function isVoiceIncompatibleWithTarget(voice, targetLang) {
  const locale = typeof voice === "string" ? voice.match(/^([a-z]{2,3})-[A-Z]{2}-/i) : null;
  const target = typeof targetLang === "string" ? targetLang.toLowerCase() : "";
  const language = locale?.[1].toLowerCase();
  return Boolean(locale && !/multilingual/i.test(voice) &&
    target !== language && !target.startsWith(`${language}-`));
}

function defaultVoiceForLang(language) {
  if (language === "en" || language === "ar") return DEFAULT_TTS_SETTINGS.voicesByLang[language];
  return ttsSettings.azureVoice || DEFAULT_TTS_SETTINGS.azureVoice;
}

function updateTtsSettingsFromForm() {
  const azureVoice = selectedAzureVoice() || defaultVoiceForLang(state.targetLang);
  ttsSettings = {
    dubMode: els.dubMode.value,
    translationLevel: els.translationLevel.value === "simple" ? "simple" : "natural",
    geminiApiKey: els.geminiApiKey.value,
    geminiModel: els.geminiModel.value.trim() || DEFAULT_TTS_SETTINGS.geminiModel,
    groqApiKey: els.groqApiKey.value,
    groqModel: els.groqModel.value.trim() || DEFAULT_TTS_SETTINGS.groqModel,
    azureKey: els.azureKey.value,
    azureRegion: els.azureRegion.value.trim() || DEFAULT_TTS_SETTINGS.azureRegion,
    azureVoice,
    autoRotateVoice: els.ttsAutoRotateVoice.checked,
    voicesByLang: { ...ttsSettings.voicesByLang, [state.targetLang]: azureVoice },
    overflowBehavior: els.overflowBehavior.value,
    phraseGrouping: els.phraseGrouping.checked,
    dubVolume: normalizeDubVolume(Number(els.dubVolume.value))
  };
}

async function saveTtsSettings(showSaved = true) {
  updateTtsSettingsFromForm();
  try {
    await browser.storage.local.set({ ttsSettings });
    if (showSaved) showSavedStatus();
    return true;
  } catch (err) {
    console.error("Failed to save TTS settings:", err);
    showStatus(`TTS settings save failed: ${err.message}`, true);
    return false;
  }
}

function syncTtsFormFromSettings() {
  els.dubMode.value = ttsSettings.dubMode;
  els.translationLevel.value = ttsSettings.translationLevel === "simple" ? "simple" : "natural";
  els.geminiApiKey.value = ttsSettings.geminiApiKey;
  els.geminiModel.value = ttsSettings.geminiModel;
  els.groqApiKey.value = ttsSettings.groqApiKey;
  els.groqModel.value = ttsSettings.groqModel;
  els.azureKey.value = ttsSettings.azureKey;
  els.azureRegion.value = ttsSettings.azureRegion;
  els.ttsAutoRotateVoice.checked = ttsSettings.autoRotateVoice;
  els.overflowBehavior.value = ttsSettings.overflowBehavior;
  els.phraseGrouping.checked = ttsSettings.phraseGrouping;
  els.dubVolume.value = ttsSettings.dubVolume;
  els.dubVolumeValue.textContent = `${Math.round(ttsSettings.dubVolume * 100)}%`;

  const knownVoice = Array.from(els.azureVoice.options).some(option => option.value === ttsSettings.azureVoice);
  if (knownVoice) {
    els.azureVoice.value = ttsSettings.azureVoice;
    els.customAzureVoice.hidden = true;
  } else {
    els.azureVoice.value = "custom";
    els.customAzureVoice.value = ttsSettings.azureVoice;
    els.customAzureVoice.hidden = false;
  }
}

async function testVoice() {
  els.testVoiceBtn.disabled = true;
  showStatus("Testing Azure voice…");
  try {
    if (!await saveTtsSettings(false)) {
      throw new Error("Could not save TTS settings. Check the extension's storage permissions.");
    }
    const result = await browser.runtime.sendMessage({
      type: "YTLL_TTS_TEST",
      azureKey: els.azureKey.value,
      azureRegion: els.azureRegion.value.trim() || DEFAULT_TTS_SETTINGS.azureRegion,
      azureVoice: ttsSettings.azureVoice
    });
    if (!result || !result.ok) {
      throw new Error(result?.reason || "Could not synthesize the test voice.");
    }

    if (testAudio) testAudio.pause();
    testAudio = new Audio(`data:${result.mimeType};base64,${result.audioBase64}`);
    await testAudio.play();
    showStatus("Playing test voice");
  } catch (err) {
    console.error("Azure voice test failed:", err);
    showStatus(`Voice test failed: ${err.message}`, true);
  } finally {
    els.testVoiceBtn.disabled = false;
  }
}

async function testGemini() {
  els.testGeminiBtn.disabled = true;
  showStatus("Testing Gemini…");
  try {
    if (!await saveTtsSettings(false)) {
      throw new Error("Could not save Gemini settings.");
    }
    const result = await browser.runtime.sendMessage({
      type: "YTLL_GEMINI_TEST",
      geminiApiKey: els.geminiApiKey.value,
      geminiModel: els.geminiModel.value.trim() || DEFAULT_TTS_SETTINGS.geminiModel
    });
    if (!result || !result.ok) {
      throw new Error(result?.reason || "Could not translate with Gemini.");
    }
    showStatus("Gemini translation works");
  } catch (err) {
    console.error("Gemini test failed:", err);
    showStatus(`Gemini test failed: ${err.message}`, true);
  } finally {
    els.testGeminiBtn.disabled = false;
  }
}

async function testGroq() {
  els.testGroqBtn.disabled = true;
  showStatus("Testing Groq…");
  try {
    if (!await saveTtsSettings(false)) throw new Error("Could not save Groq settings.");
    const result = await browser.runtime.sendMessage({
      type: "YTLL_GROQ_TEST",
      groqApiKey: els.groqApiKey.value,
      groqModel: els.groqModel.value.trim() || DEFAULT_TTS_SETTINGS.groqModel
    });
    if (!result || !result.ok) throw new Error(result?.reason || "Could not translate with Groq.");
    showStatus("Groq translation works");
  } catch (err) {
    console.error("Groq test failed:", err);
    showStatus(`Groq test failed: ${err.message}`, true);
  } finally {
    els.testGroqBtn.disabled = false;
  }
}

async function clearTranslationCache() {
  els.clearTranslationCacheBtn.disabled = true;
  try {
    const result = await browser.runtime.sendMessage({ type: "YTLL_TRANSLATION_CLEAR_CACHE" });
    if (!result || !result.ok) {
      throw new Error(result?.reason || "Could not clear the translation cache.");
    }
    await refreshAfterVideoCacheClear();
    showStatus("Translation cache cleared");
  } catch (err) {
    console.error("Failed to clear translation cache:", err);
    showStatus(`Translation cache clear failed: ${err.message}`, true);
  } finally {
    els.clearTranslationCacheBtn.disabled = false;
  }
}

function formatCacheAge(savedAt) {
  if (!Number.isFinite(savedAt)) return "";
  const ageMinutes = Math.max(0, Math.floor((Date.now() - savedAt) / 60000));
  if (ageMinutes < 1) return "saved just now";
  if (ageMinutes < 60) return `saved ${ageMinutes}m ago`;
  const ageHours = Math.floor(ageMinutes / 60);
  if (ageHours < 24) return `saved ${ageHours}h ago`;
  return `saved ${Math.floor(ageHours / 24)}d ago`;
}

function formatTranscriptTime(time) {
  const seconds = Math.max(0, Math.floor(time));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function showTranscriptEmpty(message) {
  transcriptVideoId = "";
  transcriptCues = [];
  transcriptMetadata = null;
  els.downloadTranscriptBtn.disabled = true;
  transcriptItems = [];
  transcriptActiveCueIdx = -1;
  els.transcriptProgress.textContent = "0/0 translated";
  const empty = document.createElement("p");
  empty.className = "transcript-empty";
  empty.textContent = message;
  els.transcriptList.replaceChildren(empty);
}

function downloadTranscript() {
  if (!transcriptMetadata || !transcriptVideoId || transcriptCues.length === 0) return;
  const { title, channel, sourceLang, targetLang } = transcriptMetadata;
  const header = [
    `Title: ${title || transcriptVideoId}`,
    `Video ID: ${transcriptVideoId}`,
    ...(channel ? [`Channel: ${channel}`] : []),
    ...((sourceLang || targetLang) ? [`Languages: ${sourceLang || "?"} -> ${targetLang || "?"}`] : [])
  ];
  const entries = transcriptCues.map((cue, index) => {
    const time = Number.isFinite(cue.start) ? cue.start : 0;
    const number = Number.isInteger(cue.index) ? cue.index + 1 : index + 1;
    return `[${formatTranscriptTime(time)}] #${number}\n${cue.sourceText || ""}\n${cue.targetText || ""}`;
  });
  const name = (title || transcriptVideoId).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/g, "").trim().slice(0, 120) || "video";
  let url;
  let link;
  try {
    const blob = new Blob([[...header, "", entries.join("\n\n")].join("\n")], {
      type: "text/plain;charset=utf-8"
    });
    url = URL.createObjectURL(blob);
    link = document.createElement("a");
    link.href = url;
    link.download = `${name}-transcript.txt`;
    document.body.appendChild(link);
    link.click();
    const downloadUrl = url;
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    url = null;
  } catch (error) {
    console.error("Failed to download transcript:", error);
    showStatus(`Transcript download failed: ${error.message}`, true);
  } finally {
    link?.remove();
    if (url) URL.revokeObjectURL(url);
  }
}

async function retryTranscriptAction(type) {
  if (activeTabId === null) {
    showStatus("Open a YouTube video to retry.", true);
    return;
  }
  try {
    const result = await browser.tabs.sendMessage(activeTabId, { type });
    if (!result?.ok) throw new Error(result?.reason || "Retry failed.");
    await Promise.all([refreshTranscript(), refreshVideoCacheStatus()]);
  } catch (error) {
    console.error("Failed to retry:", error);
    showStatus(`Retry failed: ${error.message}`, true);
  }
}

function renderTranscriptFeedback(payload) {
  const entries = [
    { type: "translation", text: payload.translationError, retry: "YTLL_RETRY_TRANSLATION" },
    { type: "caption", text: payload.captionLoadError, retry: "YTLL_RELOAD_CAPTIONS" },
    { type: "dub", text: payload.dubError, retry: "YTLL_RETRY_DUB" },
    { type: "notice", text: payload.translationNotice }
  ].filter(entry => typeof entry.text === "string" && entry.text);
  const keys = new Set(entries.map(entry => `${payload.videoId}:${entry.type}:${entry.text}`));
  dismissedTranscriptFeedback = new Set([...dismissedTranscriptFeedback].filter(key => keys.has(key)));
  const signature = JSON.stringify([payload.videoId, entries, [...dismissedTranscriptFeedback]]);
  if (signature === transcriptFeedbackSignature) return;
  transcriptFeedbackSignature = signature;
  const visible = entries.filter(entry => !dismissedTranscriptFeedback.has(`${payload.videoId}:${entry.type}:${entry.text}`));
  const nodes = visible.map(entry => {
    const item = document.createElement("div");
    item.className = entry.type === "notice" ? "transcript-notice" : "transcript-error";
    const text = document.createElement("span");
    text.textContent = entry.text;
    item.appendChild(text);
    if (entry.retry) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn-secondary";
      retry.textContent = "Retry";
      retry.addEventListener("click", async () => {
        retry.disabled = true;
        try {
          await retryTranscriptAction(entry.retry);
        } finally {
          retry.disabled = false;
        }
      });
      item.appendChild(retry);
    }
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "btn-secondary";
    dismiss.textContent = "×";
    dismiss.setAttribute("aria-label", "Dismiss message");
    dismiss.addEventListener("click", () => {
      dismissedTranscriptFeedback.add(`${payload.videoId}:${entry.type}:${entry.text}`);
      renderTranscriptFeedback(payload);
    });
    item.appendChild(dismiss);
    return item;
  });
  els.transcriptFeedback.replaceChildren(...nodes);
  els.transcriptFeedback.hidden = nodes.length === 0;
}

async function seekToTranscriptCue(index) {
  const cue = transcriptCues[index];
  if (!cue || activeTabId === null) return;
  try {
    const result = await browser.tabs.sendMessage(activeTabId, {
      type: "YTLL_SEEK_TO_TIME",
      time: cue.start
    });
    if (!result?.ok) throw new Error(result?.reason || "Could not seek to this subtitle.");
    await refreshTranscript();
  } catch (error) {
    console.error("Failed to seek to transcript cue:", error);
    showStatus(`Seek failed: ${error.message}`, true);
  }
}

function renderTranscript(payload) {
  renderTranscriptFeedback(payload);
  if (!payload.videoId) {
    showTranscriptEmpty("Open a YouTube video to view the transcript.");
    return;
  }

  const cues = payload.cues;
  els.transcriptProgress.textContent = `${payload.translatedCount}/${cues.length} translated`;
  if (cues.length === 0) {
    showTranscriptEmpty("No captions loaded for this video.");
    return;
  }

  if (transcriptVideoId !== payload.videoId || transcriptItems.length !== cues.length) {
    transcriptItems = cues.map((cue, index) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "transcript-item";
      const meta = document.createElement("div");
      meta.className = "transcript-meta";
      const source = document.createElement("div");
      source.className = "transcript-source";
      const target = document.createElement("div");
      target.className = "transcript-target";
      item.append(meta, source, target);
      item.addEventListener("click", () => seekToTranscriptCue(index));
      return { item, meta, source, target };
    });
    els.transcriptList.replaceChildren(...transcriptItems.map(entry => entry.item));
  }

  const activeChanged = transcriptVideoId !== payload.videoId ||
    transcriptActiveCueIdx !== payload.activeCueIdx;
  transcriptVideoId = payload.videoId;
  transcriptCues = cues;
  transcriptMetadata = {
    title: typeof payload.title === "string" ? payload.title.trim() : "",
    channel: typeof payload.channel === "string" ? payload.channel.trim() : "",
    sourceLang: typeof payload.sourceLang === "string" ? payload.sourceLang : "",
    targetLang: typeof payload.targetLang === "string" ? payload.targetLang : ""
  };
  els.downloadTranscriptBtn.disabled = false;
  transcriptActiveCueIdx = payload.activeCueIdx;
  const rtl = /^(ar|he|fa|ur)(-|$)/i.test(payload.targetLang || "");
  const sourceRtl = /^(ar|he|fa|ur)(-|$)/i.test(payload.sourceLang || "");
  const blockSize = payload.subtitlesPerLoop || 5;

  cues.forEach((cue, index) => {
    const { item, meta, source, target } = transcriptItems[index];
    const metaText = `${formatTranscriptTime(cue.start)} · #${cue.index + 1}`;
    const sourceText = cue.sourceText || "";
    const targetText = cue.targetText?.trim() ? cue.targetText : "Pending";
    if (meta.textContent !== metaText) meta.textContent = metaText;
    if (source.textContent !== sourceText) source.textContent = sourceText;
    if (target.textContent !== targetText) target.textContent = targetText;
    source.dir = sourceRtl ? "rtl" : "auto";
    target.dir = rtl ? "rtl" : "auto";
    target.classList.toggle("pending", !cue.targetText?.trim());
    item.classList.toggle("block-start", index % blockSize === 0);
    item.classList.toggle("active", cue.index === payload.activeCueIdx);
  });

  if (
    els.transcriptCard.open &&
    (scrollToActiveOnNextTranscript || (activeChanged && Date.now() - lastTranscriptInteraction > 1200))
  ) {
    const active = transcriptItems.find((entry, index) => cues[index].index === payload.activeCueIdx);
    active?.item.scrollIntoView({ block: "nearest" });
    scrollToActiveOnNextTranscript = false;
  }
}

async function refreshTranscript() {
  const requestVersion = ++transcriptRequestVersion;
  if (activeTabId === null) {
    transcriptAppliedVersion = requestVersion;
    renderTranscriptFeedback({});
    showTranscriptEmpty("Open a YouTube video to view the transcript.");
    return;
  }
  try {
    const payload = await browser.tabs.sendMessage(activeTabId, { type: "YTLL_GET_TRANSCRIPT" });
    if (requestVersion < transcriptAppliedVersion) return;
    transcriptAppliedVersion = requestVersion;
    if (!payload?.ok || !Array.isArray(payload.cues)) {
      const reason = payload?.reason || "Could not read the transcript.";
      console.error("Invalid transcript response:", reason);
      renderTranscriptFeedback({});
      showTranscriptEmpty(reason);
      return;
    }
    renderTranscript(payload);
  } catch (error) {
    if (requestVersion < transcriptAppliedVersion) return;
    transcriptAppliedVersion = requestVersion;
    console.warn("Could not load transcript:", error);
    renderTranscriptFeedback({});
    showTranscriptEmpty("Open a YouTube video to view the transcript.");
  }
}

async function refreshVideoCacheStatus() {
  const request = ++videoCacheStatusRequest;
  els.videoCacheStatus.textContent = "Video cache: Checking…";
  try {
    const tabId = await getTargetTabId();
    if (request !== videoCacheStatusRequest) return;
    if (tabId === null) {
      els.videoCacheStatus.textContent = "Video cache: No active tab";
      updateActiveDubVoice("");
      return;
    }
    const result = await browser.tabs.sendMessage(tabId, {
      type: "YTLL_GET_VIDEO_STATUS",
      sourceLang: state.sourceLang,
      targetLang: state.targetLang
    });
    if (request !== videoCacheStatusRequest) return;
    if (!result?.ok) {
      throw new Error(result?.reason || "Could not read video cache status.");
    }
    updateActiveDubVoice(result.activeDubVoice || "");
    let status;
    if (result.usingSrt) {
      status = `Video cache: SRT: ${result.cueCount} segments`;
    } else if (!result.stored) {
      status = "Video cache: Not stored yet";
    } else {
      const age = formatCacheAge(result.savedAt);
      status = `Video cache: Stored (${result.translatedCount}/${result.cueCount} cues translated${age ? `, ${age}` : ""})`;
    }
    els.videoCacheStatus.textContent = [status, result.translationError, result.captionLoadError, result.dubError,
      result.translationNotice].filter(Boolean).join(" | ");
  } catch (err) {
    if (request !== videoCacheStatusRequest) return;
    console.error("Failed to load video cache status:", err);
    els.videoCacheStatus.textContent = "Video cache: Status unavailable";
    updateActiveDubVoice("");
  }
}

function updateActiveDubVoice(voice) {
  els.activeDubVoiceLabel.textContent = `Active voice: ${voice || "—"}`;
  els.shuffleVoiceBtn.disabled = !voice || !ttsSettings.autoRotateVoice ||
    !/^(ar|en)(-|$)/i.test(state.targetLang);
}

async function shuffleDubVoice() {
  els.shuffleVoiceBtn.disabled = true;
  ++videoCacheStatusRequest;
  try {
    const tabId = await getTargetTabId();
    if (tabId === null) throw new Error("No active tab found.");
    const result = await browser.tabs.sendMessage(tabId, { type: "YTLL_SHUFFLE_DUB_VOICE" });
    if (!result?.ok || !result.voice) throw new Error(result?.reason || "Could not shuffle the voice.");
    updateActiveDubVoice(result.voice);
  } catch (error) {
    console.error("Failed to shuffle voice:", error);
    showStatus(`Voice shuffle failed: ${error.message}`, true);
    await refreshVideoCacheStatus();
  }
}

async function refreshAfterVideoCacheClear() {
  try {
    const tabId = await getTargetTabId();
    if (tabId !== null) {
      await browser.tabs.sendMessage(tabId, { type: "YTLL_VIDEO_CACHE_CLEARED" });
    }
  } catch (error) {
    console.warn("Could not notify the active tab that video cache was cleared:", error);
  }
  await refreshVideoCacheStatus();
}

async function clearVideoCache() {
  els.clearVideoCacheBtn.disabled = true;
  try {
    const result = await browser.runtime.sendMessage({ type: "YTLL_VIDEO_CACHE_CLEAR" });
    if (!result?.ok) {
      throw new Error(result?.reason || "Could not clear the video cache.");
    }
    await browser.storage.local.set({ videoDubVoices: {} });
    await refreshAfterVideoCacheClear();
    showStatus("Video cache cleared");
  } catch (err) {
    console.error("Failed to clear video cache:", err);
    showStatus(`Video cache clear failed: ${err.message}`, true);
  } finally {
    els.clearVideoCacheBtn.disabled = false;
  }
}

async function clearTtsCache() {
  els.clearTtsCacheBtn.disabled = true;
  try {
    const result = await browser.runtime.sendMessage({ type: "YTLL_TTS_CLEAR_CACHE" });
    if (!result || !result.ok) {
      throw new Error(result?.reason || "Could not clear the audio cache.");
    }
    try {
      const tabId = await getTargetTabId();
      if (tabId !== null) {
        const response = await browser.tabs.sendMessage(tabId, { type: "YTLL_TTS_CACHE_CLEARED" });
        if (response?.ok === false) throw new Error(response.reason || "Could not clear active audio.");
      }
    } catch (error) {
      console.warn("Could not notify the active tab that audio cache was cleared:", error);
    }
    showStatus("Audio cache cleared");
  } catch (err) {
    console.error("Failed to clear TTS cache:", err);
    showStatus(`Cache clear failed: ${err.message}`, true);
  } finally {
    els.clearTtsCacheBtn.disabled = false;
  }
}

function ensurePlaybackCacheSize(count) {
  while (playbackCache.length < count) {
    playbackCache.push({ audio: "target", subtitles: "target", speed: 1.0 });
  }
}

function normalizePlaybacks(playbacks, firstSpeed = 1.0, speedIncrement = 0) {
  return playbacks.map((pb, idx) => ({
    audio: pb.audio === "source" ? "source" : "target",
    subtitles: ["target", "source", "both", "off"].includes(pb.subtitles) ? pb.subtitles : "target",
    speed: normalizeSpeed(pb.speed, firstSpeed + idx * speedIncrement),
    ...(pb.enabled === false ? { enabled: false } : {})
  }));
}

function renderPlaybacks() {
  ensurePlaybackCacheSize(state.numPlaybacks);
  els.playbackList.textContent = "";

  const frag = document.createDocumentFragment();

  for (let i = 0; i < state.numPlaybacks; i++) {
    const pb = playbackCache[i];
    if (typeof pb.speed !== "number") {
      pb.speed = 1.0;
    }

    const row = document.createElement("div");
    row.className = "playback-row";

    // Top line: Playback # and per-pass Speed input
    const top = document.createElement("div");
    top.className = "playback-top";

    const title = document.createElement("span");
    title.className = "playback-title";
    title.textContent = `Playback ${i + 1}${pb.enabled === false ? " (Disabled)" : ""}`;

    const speedControl = document.createElement("div");
    speedControl.className = "speed-control";

    const speedLabel = document.createElement("span");
    speedLabel.textContent = "Speed:";

    const speedInput = document.createElement("input");
    speedInput.type = "number";
    speedInput.id = `speed-${i}`;
    speedInput.className = "speed-input";
    speedInput.min = "0.25";
    speedInput.max = "4.0";
    speedInput.step = "0.05";
    speedInput.value = normalizeSpeed(pb.speed, 1.0).toFixed(2);

    speedInput.addEventListener("input", () => {
      const parsed = parseFloat(speedInput.value);
      if (!Number.isNaN(parsed) && parsed >= 0.25 && parsed <= 4.0) {
        playbackCache[i].speed = normalizeSpeed(parsed, 1.0);
        saveSettings();
      }
    });

    speedInput.addEventListener("change", () => {
      const val = normalizeSpeed(parseFloat(speedInput.value), 1.0);
      playbackCache[i].speed = val;
      speedInput.value = val.toFixed(2);
      saveSettings();
    });

    const speedUnit = document.createElement("span");
    speedUnit.className = "speed-unit";
    speedUnit.textContent = "x";

    const stepSpeed = delta => {
      const val = normalizeSpeed((playbackCache[i].speed ?? 1.0) + delta, 1.0);
      playbackCache[i].speed = val;
      speedInput.value = val.toFixed(2);
      saveSettings();
    };
    const speedDec = createStepperButton("\u2212", `Decrease Playback ${i + 1} speed`, () => stepSpeed(-0.05));
    const speedInc = createStepperButton("+", `Increase Playback ${i + 1} speed`, () => stepSpeed(0.05));

    speedControl.appendChild(speedLabel);
    speedControl.appendChild(speedDec);
    speedControl.appendChild(speedInput);
    speedControl.appendChild(speedInc);
    speedControl.appendChild(speedUnit);

    top.appendChild(title);
    top.appendChild(speedControl);
    row.appendChild(top);

    // Controls line: Audio radio pills + Subtitles select
    const controls = document.createElement("div");
    controls.className = "playback-controls";

    // Audio group
    const audioGroup = document.createElement("div");
    audioGroup.className = "control-group";

    const audioLabel = document.createElement("span");
    audioLabel.className = "control-label";
    audioLabel.textContent = "Audio";
    audioGroup.appendChild(audioLabel);

    const pills = document.createElement("div");
    pills.className = "radio-pills";

    for (const mode of ["target", "source"]) {
      const label = document.createElement("label");
      label.className = "radio-pill";

      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = `audio-${i}`;
      radio.value = mode;
      radio.checked = pb.audio === mode;

      radio.addEventListener("change", () => {
        playbackCache[i].audio = mode;
        saveSettings();
      });

      const span = document.createElement("span");
      span.textContent =
        mode === "target"
          ? `Target (${state.targetLang})`
          : `Source (${state.sourceLang})`;

      label.appendChild(radio);
      label.appendChild(span);
      pills.appendChild(label);
    }

    audioGroup.appendChild(pills);
    controls.appendChild(audioGroup);

    // Subtitles group
    const subGroup = document.createElement("div");
    subGroup.className = "control-group";

    const subLabel = document.createElement("label");
    subLabel.className = "control-label";
    subLabel.setAttribute("for", `subs-${i}`);
    subLabel.textContent = "Subtitles";
    subGroup.appendChild(subLabel);

    const subSelect = document.createElement("select");
    subSelect.id = `subs-${i}`;

    const subOptions = [
      { value: "target", text: `Target (${state.targetLang})` },
      { value: "source", text: `Source (${state.sourceLang})` },
      { value: "both", text: "Both (dual-language SRT)" },
      { value: "off", text: "Off" }
    ];

    for (const optData of subOptions) {
      const opt = document.createElement("option");
      opt.value = optData.value;
      opt.textContent = optData.text;
      subSelect.appendChild(opt);
    }

    subSelect.value = pb.subtitles;
    subSelect.addEventListener("change", () => {
      playbackCache[i].subtitles = subSelect.value;
      saveSettings();
    });

    subGroup.appendChild(subSelect);
    controls.appendChild(subGroup);

    row.appendChild(controls);
    frag.appendChild(row);
  }

  els.playbackList.appendChild(frag);
}

async function reloadCaptions() {
  els.reloadCaptionsBtn.disabled = true;
  showStatus("Reloading…");
  try {
    const tabId = await getTargetTabId();
    if (tabId === null) {
      throw new Error("No active tab found");
    }

    const result = await browser.tabs.sendMessage(tabId, { type: "YTLL_RELOAD_CAPTIONS" });
    if (!result?.ok) {
      throw new Error(result?.reason || "Could not reload captions on this tab");
    }

    await refreshVideoCacheStatus();
    showStatus(
      result.manual
        ? "Manual SRT active"
        : `Loaded ${result.segments} caption segments`
    );
  } catch (err) {
    console.error("Failed to reload captions:", err);
    showStatus(`Reload failed: ${err.message}`, true);
  } finally {
    els.reloadCaptionsBtn.disabled = false;
  }
}

function syncFormFromState() {
  els.enabled.checked = state.enabled;
  els.main.classList.toggle("disabled", !state.enabled);

  els.targetLang.value = state.targetLang;
  els.sourceLang.value = state.sourceLang;
  els.subtitlesPerLoop.value = state.subtitlesPerLoop;
  els.subtitleScale.value = state.subtitleScale;
  els.subtitleScaleValue.textContent = `${Math.round(state.subtitleScale * 100)}%`;
  els.numPlaybacks.value = state.numPlaybacks;

  renderPlaybacks();
}

function switchVoiceForTargetLanguage() {
  const voice = ttsSettings.voicesByLang[state.targetLang];
  ttsSettings.azureVoice = voice && !isVoiceIncompatibleWithTarget(voice, state.targetLang)
    ? voice : defaultVoiceForLang(state.targetLang);
  syncTtsFormFromSettings();
}

function bindEvents() {
  els.downloadTranscriptBtn.disabled = !transcriptVideoId || transcriptCues.length === 0;
  els.downloadTranscriptBtn.addEventListener("click", downloadTranscript);
  browser.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !changes.settings) return;
    const saved = changes.settings.newValue || {};
    state.mobileSubtitleBottomPct = typeof saved.mobileSubtitleBottomPct === "number" &&
      Number.isFinite(saved.mobileSubtitleBottomPct)
      ? clamp(saved.mobileSubtitleBottomPct, 4, 82, 12) : 12;
    state.mobileTabTopPct = typeof saved.mobileTabTopPct === "number" && Number.isFinite(saved.mobileTabTopPct)
      ? clamp(saved.mobileTabTopPct, 12, 88, 50) : 50;
    state.hudMinimized = saved.hudMinimized === true;
    const nextTargetLang = typeof saved.targetLang === "string" && saved.targetLang
      ? saved.targetLang : state.targetLang;
    const nextSourceLang = typeof saved.sourceLang === "string" && saved.sourceLang
      ? saved.sourceLang : state.sourceLang;
    const targetChanged = nextTargetLang !== state.targetLang;
    const langsChanged = targetChanged || nextSourceLang !== state.sourceLang;
    if (langsChanged) {
      state.targetLang = nextTargetLang;
      state.sourceLang = nextSourceLang;
      els.targetLang.value = state.targetLang;
      els.sourceLang.value = state.sourceLang;
      if (targetChanged) switchVoiceForTargetLanguage();
      refreshVideoCacheStatus();
    }
    const count = typeof saved.numPlaybacks === "number"
      ? clamp(saved.numPlaybacks, 1, 10, 3) : state.numPlaybacks;
    const playbacks = Array.isArray(saved.playbacks)
      ? normalizePlaybacks(saved.playbacks,
        typeof saved.firstSpeed === "number" ? saved.firstSpeed : 1.0,
        typeof saved.speedIncrement === "number" ? saved.speedIncrement : 0)
      : null;
    const playbacksChanged = count !== state.numPlaybacks ||
      (playbacks && JSON.stringify(playbacks) !== JSON.stringify(state.playbacks));
    if (playbacksChanged) {
      state.numPlaybacks = count;
      if (playbacks) {
        playbacks.forEach((pb, idx) => { playbackCache[idx] = pb; });
      }
      ensurePlaybackCacheSize(count);
      state.playbacks = playbackCache.slice(0, count);
      els.numPlaybacks.value = count;
    }
    if (playbacksChanged || langsChanged) renderPlaybacks();
  });
  if (isSidebar) {
    browser.tabs?.onActivated?.addListener(() => {
      showTranscriptEmpty("Loading transcript…");
      return refreshSidebarTarget();
    });
    browser.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
      if (tabId === activeTabId && (changeInfo.url || changeInfo.status === "complete")) {
        if (changeInfo.url) showTranscriptEmpty("Loading transcript…");
        refreshSidebarTarget();
      }
    });
  }
  els.transcriptCard.addEventListener("toggle", () => {
    if (els.transcriptCard.open) {
      scrollToActiveOnNextTranscript = true;
      refreshTranscript();
      if (transcriptPollTimer === null) {
        transcriptPollTimer = setInterval(refreshTranscript, 1000);
      }
    } else {
      clearInterval(transcriptPollTimer);
      transcriptPollTimer = null;
    }
  });
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    els.transcriptList.addEventListener(event, () => {
      lastTranscriptInteraction = Date.now();
    }, { passive: true });
  }
  window.addEventListener("unload", () => clearInterval(transcriptPollTimer));
  browser.runtime.onMessage.addListener((message, sender) => {
    if (message?.type !== "YTLL_TRANSCRIPT_UPDATED" || sender.tab?.id !== activeTabId) return;
    if (!message.ok || !Array.isArray(message.cues)) {
      console.error("Invalid transcript update received.");
      return;
    }
    transcriptAppliedVersion = ++transcriptRequestVersion;
    renderTranscript(message);
    refreshVideoCacheStatus();
  });

  els.enabled.addEventListener("change", () => {
    state.enabled = els.enabled.checked;
    els.main.classList.toggle("disabled", !state.enabled);
    saveSettings();
  });

  els.swapLangsBtn.addEventListener("click", async () => {
    [state.targetLang, state.sourceLang] = [state.sourceLang, state.targetLang];
    const flip = value => value === "target" ? "source" : value === "source" ? "target" : value;
    for (const pb of playbackCache) {
      pb.audio = flip(pb.audio);
      pb.subtitles = flip(pb.subtitles);
    }
    syncFormFromState();
    switchVoiceForTargetLanguage();
    await saveSettings(true);
    await Promise.all([refreshVideoCacheStatus(), refreshTranscript()]);
  });

  els.targetLang.addEventListener("change", async () => {
    state.targetLang = els.targetLang.value;
    switchVoiceForTargetLanguage();
    renderPlaybacks();
    await saveSettings(true);
    await refreshVideoCacheStatus();
  });

  els.sourceLang.addEventListener("change", async () => {
    state.sourceLang = els.sourceLang.value;
    renderPlaybacks();
    await saveSettings();
    await refreshVideoCacheStatus();
  });

  els.subtitlesPerLoop.addEventListener("change", () => {
    const val = clamp(parseInt(els.subtitlesPerLoop.value, 10), 1, 50, 5);
    state.subtitlesPerLoop = val;
    els.subtitlesPerLoop.value = val;
    saveSettings();
  });

  const stepSubtitles = delta => {
    const val = clamp((parseInt(els.subtitlesPerLoop.value, 10) || state.subtitlesPerLoop) + delta, 1, 50, 5);
    state.subtitlesPerLoop = val;
    els.subtitlesPerLoop.value = val;
    saveSettings();
  };
  els.subtitlesDecBtn.addEventListener("click", () => stepSubtitles(-1));
  els.subtitlesIncBtn.addEventListener("click", () => stepSubtitles(1));

  const updateSubtitleScale = () => {
    state.subtitleScale = normalizeSubtitleScale(Number(els.subtitleScale.value));
    els.subtitleScale.value = state.subtitleScale;
    els.subtitleScaleValue.textContent = `${Math.round(state.subtitleScale * 100)}%`;
    return saveSettings();
  };
  els.subtitleScale.addEventListener("input", updateSubtitleScale);
  els.subtitleScale.addEventListener("change", updateSubtitleScale);

  els.numPlaybacks.addEventListener("change", () => {
    const val = clamp(parseInt(els.numPlaybacks.value, 10), 1, 10, 3);
    state.numPlaybacks = val;
    els.numPlaybacks.value = val;
    ensurePlaybackCacheSize(val);
    if (playbackCache.slice(0, val).every(pass => pass.enabled === false)) {
      delete playbackCache[0].enabled;
    }
    renderPlaybacks();
    saveSettings();
  });

  els.resetBtn.addEventListener("click", async () => {
    state = structuredClone(DEFAULT_SETTINGS);
    playbackCache = structuredClone(DEFAULT_SETTINGS.playbacks);
    syncFormFromState();
    switchVoiceForTargetLanguage();
    await saveSettings(true);
    await refreshVideoCacheStatus();
  });

  els.reloadCaptionsBtn.addEventListener("click", reloadCaptions);

  els.dubMode.addEventListener("change", () => saveTtsSettings());
  els.translationLevel.addEventListener("change", () => saveTtsSettings());
  els.geminiApiKey.addEventListener("change", () => saveTtsSettings());
  els.geminiModel.addEventListener("change", () => saveTtsSettings());
  els.groqApiKey.addEventListener("change", () => saveTtsSettings());
  els.groqModel.addEventListener("change", () => saveTtsSettings());
  els.azureKey.addEventListener("change", () => saveTtsSettings());
  els.azureRegion.addEventListener("change", () => saveTtsSettings());
  els.ttsAutoRotateVoice.addEventListener("change", async () => {
    if (await saveTtsSettings()) await refreshVideoCacheStatus();
  });
  els.shuffleVoiceBtn.addEventListener("click", shuffleDubVoice);
  els.azureVoice.addEventListener("change", () => {
    els.customAzureVoice.hidden = els.azureVoice.value !== "custom";
    saveTtsSettings();
  });
  els.customAzureVoice.addEventListener("change", () => saveTtsSettings());
  els.overflowBehavior.addEventListener("change", () => saveTtsSettings());
  els.phraseGrouping.addEventListener("change", () => saveTtsSettings());
  els.dubVolume.addEventListener("input", () => {
    els.dubVolumeValue.textContent = `${Math.round(Number(els.dubVolume.value) * 100)}%`;
    saveTtsSettings(true);
  });
  els.dubVolume.addEventListener("change", () => saveTtsSettings());
  els.testGeminiBtn.addEventListener("click", testGemini);
  els.testGroqBtn.addEventListener("click", testGroq);
  els.clearTranslationCacheBtn.addEventListener("click", clearTranslationCache);
  els.clearVideoCacheBtn.addEventListener("click", clearVideoCache);
  els.testVoiceBtn.addEventListener("click", testVoice);
  els.clearTtsCacheBtn.addEventListener("click", clearTtsCache);
}

async function init() {
  populateLanguageSelect(els.targetLang);
  populateLanguageSelect(els.sourceLang);

  try {
    const stored = await browser.storage.local.get(["settings", "ttsSettings"]);
    if (stored.settings) {
      const prev = stored.settings;
      const oldFirst = typeof prev.firstSpeed === "number" ? prev.firstSpeed : 1.0;
      const oldInc = typeof prev.speedIncrement === "number" ? prev.speedIncrement : 0;

      state = {
        enabled: prev.enabled ?? DEFAULT_SETTINGS.enabled,
        targetLang: prev.targetLang || DEFAULT_SETTINGS.targetLang,
        sourceLang: prev.sourceLang || DEFAULT_SETTINGS.sourceLang,
        subtitlesPerLoop: prev.subtitlesPerLoop ?? DEFAULT_SETTINGS.subtitlesPerLoop,
        subtitleScale: normalizeSubtitleScale(prev.subtitleScale),
        mobileSubtitleBottomPct: typeof prev.mobileSubtitleBottomPct === "number" && Number.isFinite(prev.mobileSubtitleBottomPct)
          ? clamp(prev.mobileSubtitleBottomPct, 4, 82, 12) : DEFAULT_SETTINGS.mobileSubtitleBottomPct,
        mobileTabTopPct: typeof prev.mobileTabTopPct === "number" && Number.isFinite(prev.mobileTabTopPct)
          ? clamp(prev.mobileTabTopPct, 12, 88, 50) : DEFAULT_SETTINGS.mobileTabTopPct,
        hudMinimized: prev.hudMinimized === true,
        numPlaybacks: prev.numPlaybacks ?? DEFAULT_SETTINGS.numPlaybacks,
        playbacks: []
      };

      if (Array.isArray(prev.playbacks) && prev.playbacks.length > 0) {
        playbackCache = normalizePlaybacks(prev.playbacks, oldFirst, oldInc);
      }
      state.playbacks = playbackCache.slice(0, state.numPlaybacks);
    }
    if (stored.ttsSettings) {
      const prevTts = stored.ttsSettings;
      const savedVoices = prevTts.voicesByLang && typeof prevTts.voicesByLang === "object" &&
        !Array.isArray(prevTts.voicesByLang) ? prevTts.voicesByLang : null;
      const voicesByLang = {
        ...DEFAULT_TTS_SETTINGS.voicesByLang,
        ...Object.fromEntries(Object.entries(savedVoices || {})
          .filter(([, voice]) => typeof voice === "string")
          .map(([language, voice]) => [language, isVoiceIncompatibleWithTarget(voice, language)
            ? DEFAULT_TTS_SETTINGS.voicesByLang[language] : voice])
          .filter(([, voice]) => voice))
      };
      if (!savedVoices && typeof prevTts.azureVoice === "string" && prevTts.azureVoice &&
          !isVoiceIncompatibleWithTarget(prevTts.azureVoice, state.targetLang)) {
        voicesByLang[state.targetLang] = prevTts.azureVoice;
      }
      ttsSettings = {
        dubMode: ["auto", "off", "force"].includes(prevTts.dubMode) ? prevTts.dubMode : DEFAULT_TTS_SETTINGS.dubMode,
        translationLevel: ["natural", "simple"].includes(prevTts.translationLevel)
          ? prevTts.translationLevel
          : DEFAULT_TTS_SETTINGS.translationLevel,
        geminiApiKey: typeof prevTts.geminiApiKey === "string" ? prevTts.geminiApiKey : DEFAULT_TTS_SETTINGS.geminiApiKey,
        geminiModel: typeof prevTts.geminiModel === "string" && prevTts.geminiModel.trim()
          ? prevTts.geminiModel.trim()
          : DEFAULT_TTS_SETTINGS.geminiModel,
        groqApiKey: typeof prevTts.groqApiKey === "string" ? prevTts.groqApiKey : DEFAULT_TTS_SETTINGS.groqApiKey,
        groqModel: typeof prevTts.groqModel === "string" && prevTts.groqModel.trim()
          ? prevTts.groqModel.trim()
          : DEFAULT_TTS_SETTINGS.groqModel,
        azureKey: typeof prevTts.azureKey === "string" ? prevTts.azureKey : DEFAULT_TTS_SETTINGS.azureKey,
        azureRegion: typeof prevTts.azureRegion === "string" ? prevTts.azureRegion : DEFAULT_TTS_SETTINGS.azureRegion,
        azureVoice: (typeof prevTts.azureVoice === "string" && prevTts.azureVoice &&
          !isVoiceIncompatibleWithTarget(prevTts.azureVoice, state.targetLang) && prevTts.azureVoice) ||
          voicesByLang[state.targetLang] || DEFAULT_TTS_SETTINGS.azureVoice,
        autoRotateVoice: typeof prevTts.autoRotateVoice === "boolean"
          ? prevTts.autoRotateVoice : DEFAULT_TTS_SETTINGS.autoRotateVoice,
        voicesByLang,
        overflowBehavior: ["speedup", "pause"].includes(prevTts.overflowBehavior) ? prevTts.overflowBehavior : DEFAULT_TTS_SETTINGS.overflowBehavior,
        phraseGrouping: typeof prevTts.phraseGrouping === "boolean" ? prevTts.phraseGrouping : DEFAULT_TTS_SETTINGS.phraseGrouping,
        dubVolume: normalizeDubVolume(prevTts.dubVolume)
      };
    } else {
      ttsSettings.azureVoice = defaultVoiceForLang(state.targetLang);
      await browser.storage.local.set({ ttsSettings });
    }
  } catch (err) {
    console.error("Failed to load settings:", err);
  }

  bindEvents();
  syncFormFromState();
  syncTtsFormFromSettings();
  try {
    activeTabId = await getTargetTabId();
  } catch (error) {
    console.error("Failed to identify active tab:", error);
  }
  await refreshTranscript();
  await refreshVideoCacheStatus();
}

init();