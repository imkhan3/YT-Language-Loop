(() => {
  if (window.__ytLangLoopContentLoaded) return;
  window.__ytLangLoopContentLoaded = true;

  const SOURCE_PAGE = "yt-lang-loop-page";
  const SOURCE_CONTENT = "yt-lang-loop-content";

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
    overflowBehavior: "speedup",
    phraseGrouping: true,
    dubVolume: 1.0
  };
  const TRANSLATION_BATCH_SIZE = 25;
  const DUB_VOICE_POOLS = {
    ar: [
      "ar-EG-SalmaNeural", "ar-EG-ShakirNeural", "ar-SA-ZariyahNeural", "ar-SA-HamedNeural",
      "ar-AE-FatimaNeural", "ar-AE-HamdanNeural", "ar-JO-SanaNeural", "ar-JO-TaimNeural",
      "ar-LB-LaylaNeural", "ar-LB-RamiNeural", "ar-MA-MounaNeural", "ar-MA-JamalNeural"
    ],
    en: [
      "en-US-JennyNeural", "en-US-GuyNeural", "en-US-AriaNeural", "en-US-DavisNeural",
      "en-GB-SoniaNeural", "en-GB-RyanNeural", "en-AU-NatashaNeural", "en-AU-WilliamNeural"
    ]
  };
  const VIDEO_DUB_VOICE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const MAX_VIDEO_DUB_VOICES = 100;

  let settings = structuredClone(DEFAULT_SETTINGS);
  let ttsSettings = { ...DEFAULT_TTS_SETTINGS };
  let currentVideoId = "";
  let activeVideoDubVoice = "";
  const lastRotatedVoiceByLang = {};
  let videoDubVoices = {};
  let voiceRotationSavePromise = Promise.resolve(true);
  let cues = [];
  let blocks = [];
  let videoMetadata = { title: "", channel: "" };
  let videoCacheSource = "none";
  let videoCacheSavedAt = null;
  let videoCacheGeneration = 0;
  let videoCacheSuppressed = false;
  let videoCacheSavePromise = Promise.resolve();
  let translationQueue = [];
  let translationRunning = false;
  let translationGeneration = 0;
  const translationInFlight = new Set();
  const translationFailedBatches = new Set();
  const translationRetryTimers = new Map();
  const translationRetriedBatches = new Set();
  let humanTargetCheck = null;
  let translationError = "";
  let translationNotice = "";
  let currentBlockIdx = 0;
  let currentPassIdx = 0;
  let loopActive = true;
  let programmaticSeekTarget = null;
  let transitionInProgress = false;
  let transitionMutingVideo = false;
  let ignoreManualSeekUntil = 0;
  let manualSeeking = false;
  let seekedPastBlockEnd = false;
  let lastTickTime = null;
  let lastProgrammaticSeekTo = null;
  let lastPostTransitionTime = null;
  let usingSrt = false;
  let srtRawText = "";
  let usingGeneratedSrt = false;
  let captionLoadError = "";
  let captionGenerationRequest = 0;
  let generatedCueAttemptVideoId = "";
  let navigationTimer = null;
  let tickTimer = null;
  let reqCounter = 0;
  const pendingRequests = new Map();
  let dubAudio = new Audio();
  dubAudio.preload = "auto";
  dubAudio.preservesPitch = true;
  let preloadAudio = new Audio();
  preloadAudio.preload = "auto";
  preloadAudio.preservesPitch = true;
  const dubGainNodes = new WeakMap();
  let preloadedDubCueKey = "";
  let preloadPromise = null;
  let cancelDubPreload = null;
  let cancelDubAudioLoad = null;
  let dubAudioUnlocked = false;
  let dubAudioUnlocking = false;
  let dubAudioPlayBlocked = false;
  let silentAudioDataUrl = "";
  let warmAudioContext = null;
  let warmAudioRequested = false;
  let warmAudioRevision = 0;
  let dubMuteActive = false;
  let videoMutedBeforeDub = false;
  let dubMutedVideo = null;
  let currentPassResult = null;
  let lastKnownCaps = null;
  let verifiedCaps = null;
  let capsRequest = null;
  let capsRetryAfter = 0;
  let lastAppliedPassConfig = null;
  let lastAppliedPassResult = null;
  let lastPlayerAudio = null;
  let passConfigRevision = 0;
  let passRequestsInFlight = 0;
  let passSettingsRequestId = 0;
  let dubAudioUrls = new Map();
  let dubPrefetchInFlight = new Map();
  let dubFailedCueKeys = new Set();
  let dubDesiredCueKeys = new Set();
  let dubPrefetchSignature = "";
  let dubCacheGeneration = 0;
  let dubPrefetchQueue = [];
  let dubPrefetchRunning = 0;
  let dubPlaybackRequest = 0;
  let activeDubCueIdx = -1;
  let activeDubGroup = null;
  let activeDubPassIdx = -1;
  let activeDubCueKey = "";
  let loadedDubCueKey = "";
  let startingDubCueKey = "";
  let finishedDubCueKey = "";
  let deadAirBoostActive = false;
  let waitingForDubEnd = false;
  let waitingForDubBuffer = false;
  let pendingBlockTransition = null;
  let dubFeedback = "";
  let dubFeedbackIsError = false;
  let dubFeedbackTimer = null;
  let lastMissingKeyNotice = "";
  let alertBanner = null;
  let dismissedAlertKey = "";
  let lastAlertKey = "";
  let subtitleDrag = null;
  let suppressNextSubtitleClick = false;
  let tabDrag = null;

  let hud = {
    root: null,
    statusText: null,
    metaText: null,
    prevBtn: null,
    nextBtn: null,
    prevCueBtn: null,
    prevPassBtn: null,
    nextPassBtn: null,
    speedDecBtn: null,
    speedIncBtn: null,
    speedReadout: null,
    swapLangsBtn: null,
    copyBtn: null,
    loadSrtBtn: null,
    clearSrtBtn: null,
    mobileTabBtn: null,
    mobileMoreBtn: null,
    mobilePopover: null,
    mobileSecondary: null,
    info: null,
    actions: null,
    minimizeBtn: null,
    settingsBtn: null,
    subtitleOverlay: null,
    subtitleTargetLine: null,
    subtitleSourceLine: null,
    passesBar: null,
    passesSignature: "",
    progressTrack: null,
    progressFill: null,
    progressTicksSignature: ""
  };

  // Inject page-context bridge script ASAP (at document_start)
  function injectPageScript() {
    const script = document.createElement("script");
    script.src = browser.runtime.getURL("injected.js");
    script.onload = () => script.remove();
    (document.head || document.documentElement).appendChild(script);
  }

  injectPageScript();

  function sendToPage(action, payload = {}, timeoutMs = 6000) {
    return new Promise((resolve) => {
      const id = ++reqCounter;
      pendingRequests.set(id, resolve);
      window.postMessage({ source: SOURCE_CONTENT, id, action, payload }, "*");

      setTimeout(() => {
        if (pendingRequests.has(id)) {
          pendingRequests.delete(id);
          resolve({ ok: false, reason: "Timeout communicating with YouTube player" });
        }
      }, timeoutMs);
    });
  }

  async function loadLanguageSettings() {
    let sourceLang = "en";
    let targetLang = "ar";
    try {
      const stored = await browser.storage.local.get("settings");
      if (typeof stored.settings?.sourceLang === "string" && stored.settings.sourceLang) {
        sourceLang = stored.settings.sourceLang;
      }
      if (typeof stored.settings?.targetLang === "string" && stored.settings.targetLang) {
        targetLang = stored.settings.targetLang;
      }
    } catch (err) {
      console.error("[YT Lang Loop] Failed to load caption languages:", err);
    }
    const previousVoice = getActiveAzureVoice();
    if (settings.targetLang !== targetLang) activeVideoDubVoice = "";
    settings.sourceLang = sourceLang;
    settings.targetLang = targetLang;
    if (previousVoice !== getActiveAzureVoice()) {
      stopDubPlayback();
      clearDubAudioUrls();
    }
    return { sourceLang, targetLang };
  }

  function matchesLanguageCode(candidate, configured) {
    if (typeof candidate !== "string" || typeof configured !== "string") return false;
    const candidateCode = candidate.toLowerCase();
    const configuredCode = configured.toLowerCase();
    return candidateCode === configuredCode || candidateCode.startsWith(`${configuredCode}-`);
  }

  function isRtlLang(lang) {
    return /^(ar|he|fa|ur)(-|$)/i.test(lang || "");
  }

  window.addEventListener("message", async (event) => {
    if (event.source !== window || !event.data || event.data.source !== SOURCE_PAGE) {
      return;
    }

    const { id, result, type, payload } = event.data;
    if (id && pendingRequests.has(id)) {
      const resolve = pendingRequests.get(id);
      pendingRequests.delete(id);
      resolve(result);
    }

    if (
      type === "TIMEDTEXT_CAPTURED" &&
      payload?.videoId === currentVideoId &&
      !usingSrt &&
      cues.length === 0 &&
      (!settings.sourceLang || matchesLanguageCode(payload.lang, settings.sourceLang))
    ) {
      let segmented = [];
      try {
        const json = JSON.parse(payload.raw);
        if (Array.isArray(json.events)) segmented = segmentRawEvents(json.events, settings.sourceLang);
      } catch (_) {}
      if (segmented.length === 0) {
        segmented = parseSubtitles(payload.raw, settings.sourceLang).map(cue => ({
          start: cue.start,
          end: cue.end,
          sourceText: cue.text,
          targetText: ""
        }));
      }
      if (segmented.length > 0) {
        cues = segmented;
        videoCacheSource = "live";
        captionLoadError = "";
        rebuildBlocksAndSync();
        if (hasLlmTranslationKey()) {
          scheduleTranslationBatches();
        } else if (cues.some(cueNeedsGeneratedTranslation)) {
          generateBilingualCuesForDubbing(cues);
        }
        await saveVideoCache();
        updateHud();
      }
    }
  });

  // Parse YouTube JSON3 or XML subtitle formats into [{ start, end, text }] (seconds)
  function parseSubtitles(raw, language = settings.sourceLang) {
    if (!raw || typeof raw !== "string") return [];
    const trimmed = raw.trim();

    // Format 1: JSON3
    if (trimmed.startsWith("{")) {
      try {
        const json = JSON.parse(trimmed);
        const events = json.events || [];
        const out = [];
        for (const ev of events) {
          if (!ev.segs || typeof ev.tStartMs !== "number") continue;
          const rawText = ev.segs.map((s) => s.utf8 || "").join("").replace(/\s+/g, " ").trim();
          const text = stripNonSpeechAnnotations(rawText, language);
          if (!text) continue;
          const start = ev.tStartMs / 1000;
          const dur = (ev.dDurationMs || 2000) / 1000;
          out.push({ start, end: start + dur, text });
        }
        return normalizeCues(out);
      } catch (_) {}
    }

    // Format 2: XML (<text> or <p>)
    try {
      const doc = new DOMParser().parseFromString(trimmed, "text/xml");
      const out = [];

      const textNodes = doc.querySelectorAll("text");
      if (textNodes.length > 0) {
        for (const node of textNodes) {
          const start = parseFloat(node.getAttribute("start") || "0");
          const dur = parseFloat(node.getAttribute("dur") || "2");
          const rawText = (node.textContent || "").replace(/\s+/g, " ").trim();
          const text = stripNonSpeechAnnotations(rawText, language);
          if (text) out.push({ start, end: start + dur, text });
        }
        return normalizeCues(out);
      }

      const pNodes = doc.querySelectorAll("p");
      for (const node of pNodes) {
        const t = parseFloat(node.getAttribute("t") || "0") / 1000;
        const d = parseFloat(node.getAttribute("d") || "2000") / 1000;
        const rawText = (node.textContent || "").replace(/\s+/g, " ").trim();
        const text = stripNonSpeechAnnotations(rawText, language);
        if (text) out.push({ start: t, end: t + d, text });
      }
      return normalizeCues(out);
    } catch (_) {}

    return [];
  }

  function normalizeCues(list) {
    list.sort((a, b) => a.start - b.start);
    // Prevent overlapping durations from causing premature jumps
    for (let i = 0; i < list.length - 1; i++) {
      if (list[i].end > list[i + 1].start + 0.5) {
        list[i].end = Math.max(list[i].start + 0.3, list[i + 1].start);
      }
    }
    return list;
  }

  function stripNonSpeechAnnotations(text, lang = settings.sourceLang) {
    if (typeof text !== "string") return "";
    let result = text;

    result = result.replace(/\[[^\]\r\n]{1,60}\]/g, "");
    result = result.replace(/[\u266A\u266B\u{1F3B5}\u{1F3B6}]+/gu, "");
    result = result.replace(/^\s*[\u266A\u266B].*[\u266A\u266B]\s*$/gm, "");
    result = result.replace(/\(\s*(?:music|applause|laughter|laughing|laughs|chuckles|snorts?|sighs?|groans?|coughs?|sneezes?|gasps?|cheering|cheers|crying|sobbing|screaming|yelling|whispering|bleep|censored|inaudible|indistinct|crosstalk|sfx|sound\s+effects?|background\s+noise|silence|موسيقى|تصفيق|ضحك|تنهد|سعال|صمت)(?:\s|[^)\r\n]){0,40}\)/gi, "");
    result = result.replace(/\*\s*(?:music|applause|laughter|laughing|laughs|chuckles|snorts?|sighs?|groans?|coughs?|cheering|crying|gasps?|sfx)\s*\*/gi, "");
    const allowEnShort = !lang || matchesLanguageCode(lang.trim(), "en") || matchesLanguageCode(lang.trim(), "ar");
    result = normalizeArabicFathatayn(result);
    result = stripFillerSounds(result, { allowEnShort });
    result = result.replace(/\s+/g, " ").trim();

    if (!/[\p{L}\p{N}]/u.test(result)) return "";
    return result;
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

  function cleanCaptionText(text, language = settings.sourceLang) {
    if (typeof text !== "string") return "";
    return stripNonSpeechAnnotations(text, language);
  }

  function segmentRawEvents(events, language = settings.sourceLang) {
    if (!Array.isArray(events)) return [];

    const fragments = [];
    for (const ev of events) {
      if (!ev?.segs || typeof ev.tStartMs !== "number") continue;
      const text = cleanCaptionText(ev.segs.map(seg => seg?.utf8 || "").join(""), language);
      if (!text) continue;
      const start = ev.tStartMs / 1000;
      const end = start + ((ev.dDurationMs || 2000) / 1000);
      fragments.push({ start, end: Math.max(end, start + 0.1), text });
    }

    const segments = [];
    let current = [];
    const flush = () => {
      if (current.length === 0) return;
      const sourceText = cleanCaptionText(current.map(fragment => fragment.text).join(" "), language);
      if (sourceText) {
        segments.push({
          start: current[0].start,
          end: current[current.length - 1].end,
          sourceText,
          targetText: ""
        });
      }
      current = [];
    };

    const splitAtIndex = (fragmentIndex) => {
      const cut = Math.max(1, Math.min(fragmentIndex, current.length));
      const before = current.slice(0, cut);
      const after = current.slice(cut);
      if (before.length > 0) {
        current = before;
        flush();
      }
      current = after;
    };

    for (const fragment of fragments) {
      if (current.length > 0) {
        const previousEnd = current[current.length - 1].end;
        if (fragment.start - previousEnd > 1.5) flush();
      }
      current.push(fragment);

      const sourceText = current.map(item => item.text).join(" ");
      const duration = current[current.length - 1].end - current[0].start;
      const wordCount = sourceText.split(/\s+/).filter(Boolean).length;
      const endsInSentence = /[.!?。！？۔؟]$/.test(sourceText.trim());

      if (endsInSentence && (duration >= 3.5 || wordCount >= 7)) {
        flush();
        continue;
      }

      if (duration > 13 || wordCount > 20) {
        let cutIndex = -1;
        for (let i = 0; i < current.length - 1; i++) {
          if (/[.!?。！？۔؟]$/.test(current[i].text.trim())) {
            cutIndex = i + 1;
          }
        }
        for (let i = 0; i < current.length; i++) {
          if (cutIndex < 0 && /[,;，；、،؛]$/.test(current[i].text.trim()) && i < current.length - 1) {
            cutIndex = i + 1;
          }
        }

        if (cutIndex < 0) {
          let largestGap = -1;
          for (let i = 1; i < current.length; i++) {
            const gap = current[i].start - current[i - 1].end;
            if (gap > largestGap) {
              largestGap = gap;
              cutIndex = i;
            }
          }
        }

        if (cutIndex > 0) splitAtIndex(cutIndex);
        else flush();
        continue;
      }

      if (duration >= 8) {
        let cutIndex = -1;
        for (let i = 0; i < current.length; i++) {
          if (/[,;，；、،؛]$/.test(current[i].text.trim()) && i < current.length - 1) {
            cutIndex = i + 1;
          }
        }
        if (cutIndex < 0) {
          let largestGap = 0;
          let largestGapIndex = -1;
          for (let i = 1; i < current.length; i++) {
            const gap = current[i].start - current[i - 1].end;
            if (gap > largestGap) {
              largestGap = gap;
              largestGapIndex = i;
            }
          }
          if (largestGap > 0.35) cutIndex = largestGapIndex;
        }
        if (cutIndex > 0) splitAtIndex(cutIndex);
      }
    }
    flush();

    return normalizeCues(segments);
  }

  function parseSrtTimestamp(value) {
    const match = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(value);
    if (!match) return null;
    const [, hours, minutes, seconds, milliseconds] = match;
    return (
      Number(hours) * 3600 +
      Number(minutes) * 60 +
      Number(seconds) +
      Number(milliseconds.padEnd(3, "0")) / 1000
    );
  }

  const SRT_BIDI_CHARS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
  const SRT_TIMING_LINE =
    /^(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})(?:\s+.*)?$/;
  const RTL_SCRIPT = /[\u0590-\u08FF]/;

  function parseSrt(raw) {
    if (typeof raw !== "string" || !raw.trim()) return [];

    const targetIsRtl = isRtlLang(settings.targetLang);
    const sourceIsRtl = isRtlLang(settings.sourceLang);
    const mixedScripts = targetIsRtl !== sourceIsRtl;
    const rawCues = [];
    const cueBlocks = raw.replace(/^\uFEFF/, "").trim().split(/\r?\n[ \t\u200E\u200F\uFEFF]*\r?\n/);
    let order = 0;
    for (const cueBlock of cueBlocks) {
      const lines = cueBlock.split(/\r?\n/);
      const first = lines[0].replace(SRT_BIDI_CHARS, "").trim();
      let timing = SRT_TIMING_LINE.exec(first);
      let textStart = 1;
      if (!timing) {
        if (lines.length < 2 || !/^\d+$/.test(first)) continue;
        timing = SRT_TIMING_LINE.exec(lines[1].replace(SRT_BIDI_CHARS, "").trim());
        textStart = 2;
      }
      if (!timing) continue;

      const start = parseSrtTimestamp(timing[1]);
      const end = parseSrtTimestamp(timing[2]);
      const text = lines.slice(textStart).join("\n").trim();
      if (start === null || end === null || end <= start || !text) continue;
      rawCues.push({ start, end, text, order: order++ });
    }

    rawCues.sort((a, b) => a.start - b.start || a.end - b.end || a.order - b.order);

    const scriptOf = (texts) => {
      const lines = texts.join("\n").split(/\r?\n/).filter((line) => line.trim());
      const rtl = lines.filter((line) => RTL_SCRIPT.test(line)).length;
      if (rtl === 0) return "other";
      return rtl === lines.length ? "rtl" : "mixed";
    };
    const pairsAcrossScripts = (group, cue) => {
      const groupScript = scriptOf(group.cues.map((c) => c.text));
      const cueScript = scriptOf([cue.text]);
      if (groupScript === "mixed" || cueScript === "mixed" || groupScript === cueScript) return false;
      if (Math.abs(cue.start - group.start) <= 0.25 && Math.abs(cue.end - group.end) <= 0.25) {
        return true;
      }
      const overlap = Math.min(cue.end, group.end) - Math.max(cue.start, group.start);
      const shorter = Math.min(cue.end - cue.start, group.end - group.start);
      return overlap >= shorter * 0.5;
    };

    const groups = [];
    for (const cue of rawCues) {
      let group = groups[groups.length - 1];
      if (
        !group ||
        (
          (Math.abs(cue.start - group.start) > 0.05 || Math.abs(cue.end - group.end) > 0.05) &&
          !(mixedScripts && pairsAcrossScripts(group, cue))
        )
      ) {
        group = { start: cue.start, end: cue.end, cues: [] };
        groups.push(group);
      }
      group.cues.push(cue);
      group.start = Math.min(group.start, cue.start);
      group.end = Math.max(group.end, cue.end);
    }

    return normalizeCues(
      groups.map((group) => {
        let sourceText;
        let targetText;
        const lines = mixedScripts
          ? group.cues.flatMap((cue) => cue.text.split(/\r?\n/)).filter((line) => line.trim())
          : [];
        const rtlLines = lines.filter((line) => RTL_SCRIPT.test(line));
        const otherLines = lines.filter((line) => !RTL_SCRIPT.test(line));

        if (mixedScripts && (
          (rtlLines.length > 0 && otherLines.length > 0) ||
          (group.cues.length > 1 && sourceIsRtl) ||
          (rtlLines.length > 0 && group.cues.length === 1)
        )) {
          const rtlText = rtlLines.join("\n");
          const otherText = otherLines.join("\n");
          sourceText = sourceIsRtl ? rtlText : otherText;
          targetText = targetIsRtl ? rtlText : otherText;
        } else {
          sourceText = group.cues[0].text;
          targetText = group.cues.slice(1).map((cue) => cue.text).join("\n");
        }

        return {
          start: Math.min(...group.cues.map((cue) => cue.start)),
          end: Math.max(...group.cues.map((cue) => cue.end)),
          sourceText: normalizeArabicFathatayn(sourceText),
          targetText: normalizeArabicFathatayn(targetText)
        };
      })
    );
  }

  async function reloadGeneratedCaptions(videoId, languages = null, preservePassIdx = null, options = {}) {
    const keepManualSrt = usingSrt && !usingGeneratedSrt;
    const requestId = ++captionGenerationRequest;
    const { sourceLang, targetLang } = languages || (await loadLanguageSettings());
    let reason = "Could not generate bilingual subtitles";

    for (let attempt = 0; attempt < 3; attempt++) {
      if (
        requestId !== captionGenerationRequest ||
        currentVideoId !== videoId ||
        getVideoIdFromUrl() !== videoId ||
        (options.isCurrent && !options.isCurrent())
      ) {
        return { ok: false, canceled: true };
      }

      const result = await sendToPage(
        "GENERATE_BILINGUAL_SRT",
        { sourceLang, targetLang, useCustomSubs: hasCustomOverlaySubs() },
        12000
      );
      if (
        requestId !== captionGenerationRequest ||
        getVideoIdFromUrl() !== videoId ||
        (options.isCurrent && !options.isCurrent())
      ) {
        return { ok: false, canceled: true };
      }

      if (result?.ok && typeof result.srt === "string") {
        const segments = parseSrt(result.srt);
        if (segments.length === 0) {
          reason = "Generated captions did not contain valid SRT cues";
          break;
        }

        if (keepManualSrt) {
          return { ok: true, manual: true, generatedSegments: segments.length };
        }

        usingSrt = false;
        usingGeneratedSrt = true;
        captionLoadError = "";
        if (preservePassIdx === null) {
          cues = segments;
          rebuildBlocksAndSync();
        } else {
          stopDubPlayback();
          clearDubAudioUrls();
          const updatedExistingCues = cues.length > 0;
          if (updatedExistingCues) {
            for (const cue of cues) {
              if (typeof cue.targetText === "string" && cue.targetText.trim()) continue;
              const midpoint = (cue.start + cue.end) / 2;
              const overlapMatches = segments.filter(segment => {
                const overlap = Math.min(cue.end, segment.end) - Math.max(cue.start, segment.start);
                return overlap > 0 || (midpoint >= segment.start && midpoint < segment.end);
              });
              cue.targetText = overlapMatches
                .map(segment => segment.targetText)
                .filter(Boolean)
                .join("\n")
                .trim();
            }
          } else {
            cues = segments;
            blocks = buildBlocks(cues, settings.subtitlesPerLoop || 5);
            currentBlockIdx = findBlockIndexForTime(getVideoElement()?.currentTime || 0);
          }
          if (!isPassEnabled(currentPassIdx)) currentPassIdx = getFirstEnabledPassIdx();
          notifyTranscriptUpdated();
          if (settings.enabled && loopActive && blocks.length > 0) {
            await applyPassSettings(currentPassIdx);
          }
          updateHud();
          renderCustomSubtitle();
          if (updatedExistingCues) await saveVideoCache();
        }
        updateHud();
        return { ok: true, segments: segments.length };
      }

      reason = result?.reason || reason;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 600));
    }

    if (!keepManualSrt && !options.suppressError) {
      captionLoadError = reason;
      notifyTranscriptUpdated();
      updateHud();
    }
    console.error("[YT Lang Loop] Failed to generate bilingual subtitles:", reason);
    return { ok: false, reason };
  }

  function isStoredSrt(value) {
    return (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every(
        (segment) =>
          Number.isFinite(segment.start) &&
          Number.isFinite(segment.end) &&
          segment.end > segment.start &&
          typeof segment.sourceText === "string" &&
          typeof segment.targetText === "string"
      )
    );
  }

  async function fetchSingleLanguageCaptions(videoId, requestId, maxAttempts = 8) {
    const sourceLang = settings.sourceLang;
    const targetLang = settings.targetLang;
    const languages = [sourceLang];
    if (targetLang && targetLang !== sourceLang) languages.push(targetLang);
    let reason = `No "${sourceLang}" captions found`;

    for (const langCode of languages.filter(Boolean)) {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (requestId !== captionGenerationRequest || getVideoIdFromUrl() !== videoId) {
          return { ok: false, canceled: true };
        }
        if (usingSrt) return { ok: true, manual: true, segments: cues.length };
        if (cues.length > 0) return { ok: true, segments: cues.length };

        const result = await sendToPage("FETCH_SOURCE_EVENTS", {
          langCode, useCustomSubs: hasCustomOverlaySubs()
        });
        if (requestId !== captionGenerationRequest || getVideoIdFromUrl() !== videoId) {
          return { ok: false, canceled: true };
        }
        if (usingSrt) return { ok: true, manual: true, segments: cues.length };
        if (cues.length > 0) return { ok: true, segments: cues.length };

        if (result?.ok && result.raw) {
          videoMetadata = {
            title: typeof result.metadata?.title === "string" ? result.metadata.title : "",
            channel: typeof result.metadata?.channel === "string" ? result.metadata.channel : ""
          };
          const segmented = Array.isArray(result.events) && result.events.length > 0
            ? segmentRawEvents(result.events, langCode)
            : (() => {
              const parsed = parseSubtitles(result.raw, langCode);
              return parsed.map(cue => ({
                start: cue.start,
                end: cue.end,
                sourceText: cue.text,
                targetText: ""
              }));
            })();
          if (segmented.length > 0) {
            const targetOnly = langCode !== sourceLang;
            cues = targetOnly
              ? segmented.map(cue => ({ ...cue, sourceText: "", targetText: cue.sourceText }))
              : segmented;
            videoCacheSource = "live";
            captionLoadError = targetOnly
              ? `Source "${sourceLang}" captions not found (loaded "${targetLang}")`
              : "";
            rebuildBlocksAndSync();
            if (settings.enabled && !hasLlmTranslationKey() && cues.some(cueNeedsGeneratedTranslation)) {
              generateBilingualCuesForDubbing(cues);
            }
            await saveVideoCache();
            updateHud();
            return { ok: true, segments: cues.length };
          }
          reason = `Could not parse "${langCode}" YouTube captions`;
        } else if (result?.reason) {
          reason = result.reason;
        }
        if (attempt < maxAttempts - 1) await new Promise((resolve) => setTimeout(resolve, 600));
      }
    }

    captionLoadError = reason;
    notifyTranscriptUpdated();
    updateHud();
    return { ok: false, reason };
  }

  function buildBlocks(cueList, size) {
    const result = [];
    for (let i = 0; i < cueList.length; i += size) {
      const slice = cueList.slice(i, i + size);
      const lastCue = slice[slice.length - 1];
      const prevCue = cueList[i - 1];
      const nextCue = cueList[i + size];
      result.push({
        index: result.length,
        subStartNum: i + 1,
        subEndNum: i + slice.length,
        start: Math.max(prevCue ? prevCue.end + 0.01 : 0, slice[0].start - 0.25),
        end: nextCue
          ? Math.min(lastCue.end + 0.04, nextCue.start - 0.02)
          : lastCue.end + 0.04
      });
    }
    return result;
  }

  function getVideoElement() {
    return document.querySelector("video.html5-main-video") || document.querySelector("video");
  }

  function isMobileLayout() {
    return typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 700px), (max-height: 500px) and (pointer: coarse)").matches;
  }

  function clampNumber(value, min, max, fallback) {
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  }

  function ensureAudioGainNode(audio) {
    if (dubGainNodes.has(audio)) {
      const { gainNode } = dubGainNodes.get(audio);
      return gainNode;
    }

    if (!warmAudioContext || warmAudioContext.state !== "running" ||
        typeof warmAudioContext.createMediaElementSource !== "function" ||
        typeof warmAudioContext.createGain !== "function") {
      return null;
    }

    try {
      const context = warmAudioContext;
      const gainNode = context.createGain();
      const source = context.createMediaElementSource(audio);
      source.connect(gainNode);
      gainNode.connect(context.destination);
      dubGainNodes.set(audio, { context, gainNode });
      return gainNode;
    } catch (err) {
      console.warn("[YT Lang Loop] Could not create audio gain node:", err);
      return null;
    }
  }

  function applyDubAudioVolume(audio = dubAudio, video = getVideoElement()) {
    const scale = clampNumber(Number(ttsSettings.dubVolume), 0.5, 1.5, 1.0);
    const baseVol = clampNumber(Number(video?.volume), 0, 1, 1);

    const mobile = isMobileLayout();
    if (dubGainNodes.has(audio) || scale > 1 || mobile) {
      try {
        const gainNode = ensureAudioGainNode(audio);
        if (gainNode) {
          audio.volume = mobile ? 1 : baseVol;
          gainNode.gain.value = mobile ? baseVol * scale : scale;
          return;
        }
      } catch (err) {
        console.warn("[YT Lang Loop] Error applying gain node:", err);
      }
    }

    // Fallback: scale <= 1, use audio.volume directly
    audio.volume = clampNumber(baseVol * scale, 0, 1, baseVol);
  }

  function samePlaybackSettings(previous, next) {
    return previous.enabled === next.enabled &&
      previous.sourceLang === next.sourceLang && previous.targetLang === next.targetLang &&
      previous.subtitlesPerLoop === next.subtitlesPerLoop && previous.numPlaybacks === next.numPlaybacks &&
      previous.firstSpeed === next.firstSpeed && previous.speedIncrement === next.speedIncrement &&
      JSON.stringify(previous.playbacks) === JSON.stringify(next.playbacks);
  }

  function getVideoIdFromUrl() {
    try {
      const url = new URL(window.location.href);
      if (url.pathname !== "/watch") return "";
      return url.searchParams.get("v") || "";
    } catch {
      return "";
    }
  }

  function computePassSpeed(passIdx) {
    const pass = settings.playbacks?.[passIdx];
    let raw = pass?.speed;
    if (typeof raw !== "number" || Number.isNaN(raw)) {
      const first = typeof settings.firstSpeed === "number" ? settings.firstSpeed : 1.0;
      const inc = typeof settings.speedIncrement === "number" ? settings.speedIncrement : 0;
      raw = first + passIdx * inc;
    }
    const clamped = Math.min(4.0, Math.max(0.25, raw));
    return Math.round(clamped * 100) / 100;
  }

  function getPassConfig(passIdx) {
    const p = settings.playbacks?.[passIdx] || { audio: "target", subtitles: "target" };
    const audioLang = p.audio === "source" ? settings.sourceLang : settings.targetLang;
    const subMode = p.subtitles;
    const subLang =
      subMode === "source"
        ? settings.sourceLang
        : subMode === "target"
          ? settings.targetLang
          : "";
    return {
      audioMode: p.audio,
      audioLang,
      subMode,
      subLang,
      speed: computePassSpeed(passIdx)
    };
  }

  function getTotalPassCount() {
    return Math.max(1, settings.numPlaybacks || 1);
  }

  function getEnabledPassIndices() {
    const enabled = [];
    for (let i = 0; i < getTotalPassCount(); i++) {
      if (settings.playbacks?.[i]?.enabled !== false) enabled.push(i);
    }
    return enabled.length ? enabled : [0];
  }

  function isPassEnabled(passIdx) {
    return getEnabledPassIndices().includes(passIdx);
  }

  function getFirstEnabledPassIdx() {
    return getEnabledPassIndices()[0];
  }

  function getLastEnabledPassIdx() {
    const enabled = getEnabledPassIndices();
    return enabled[enabled.length - 1];
  }

  function getNextEnabledPassIdx(passIdx) {
    return getEnabledPassIndices().find(index => index > passIdx) ?? -1;
  }

  function getPrevEnabledPassIdx(passIdx) {
    const enabled = getEnabledPassIndices();
    for (let i = enabled.length - 1; i >= 0; i--) {
      if (enabled[i] < passIdx) return enabled[i];
    }
    return -1;
  }

  function hasEnabledTargetPass() {
    return getEnabledPassIndices().some(index => getPassConfig(index).audioMode === "target");
  }

  function discardUnneededDubPrefetch() {
    if (hasEnabledTargetPass()) return;
    dubPrefetchQueue = [];
    dubDesiredCueKeys.clear();
  }

  function togglePassEnabled(passIdx, enabled) {
    if (!Number.isInteger(passIdx) || passIdx < 0 || passIdx >= getTotalPassCount()) return;
    const currentlyEnabled = getEnabledPassIndices();
    if (!enabled && currentlyEnabled.length === 1 && currentlyEnabled[0] === passIdx) {
      hud.passesSignature = "";
      renderPassToggles();
      return;
    }
    if (!Array.isArray(settings.playbacks)) settings.playbacks = [];
    while (settings.playbacks.length <= passIdx) {
      const index = settings.playbacks.length;
      settings.playbacks.push({ audio: "target", subtitles: "target", speed: computePassSpeed(index) });
    }
    if (currentlyEnabled.length === 1 && settings.playbacks[currentlyEnabled[0]]?.enabled === false) {
      delete settings.playbacks[currentlyEnabled[0]].enabled;
    }
    const pass = settings.playbacks[passIdx] || {
      audio: "target", subtitles: "target", speed: computePassSpeed(passIdx)
    };
    if (enabled) delete pass.enabled;
    else pass.enabled = false;
    settings.playbacks[passIdx] = pass;

    discardUnneededDubPrefetch();
    lastAppliedPassConfig = null;
    passConfigRevision++;
    saveHudSettings();
    if (!enabled && passIdx === currentPassIdx && settings.enabled && loopActive && blocks.length > 0) {
      if (transitionInProgress) {
        passSettingsRequestId++;
        updateHud();
      } else {
        const nextIdx = getNextEnabledPassIdx(passIdx);
        runTransition(currentBlockIdx, nextIdx >= 0 ? nextIdx : getFirstEnabledPassIdx(), blocks[currentBlockIdx].start);
      }
      return;
    }
    syncDubActivation(currentPassResult);
    updateHud(currentPassResult?.caps, currentPassResult?.audioRes, currentPassResult?.subRes);
  }

  function showDubFeedback(message, isError = false, durationMs = isError ? 6000 : 3500) {
    if (!isError && dubFeedbackIsError) return;
    dubFeedback = `AI Dub: ${message}`;
    dubFeedbackIsError = isError;
    if (isError) {
      dismissedAlertKey = "";
      durationMs = 0;
    }
    clearTimeout(dubFeedbackTimer);
    if (durationMs > 0) {
      dubFeedbackTimer = setTimeout(() => {
        dubFeedback = "";
        dubFeedbackIsError = false;
        updateHud(currentPassResult?.caps, currentPassResult?.audioRes, currentPassResult?.subRes);
      }, durationMs);
    }
    updateHud(currentPassResult?.caps, currentPassResult?.audioRes, currentPassResult?.subRes);
    if (isError) notifyTranscriptUpdated();
  }

  function clearDubFeedback() {
    clearTimeout(dubFeedbackTimer);
    dubFeedback = "";
    dubFeedbackIsError = false;
    updateHud(currentPassResult?.caps, currentPassResult?.audioRes, currentPassResult?.subRes);
    notifyTranscriptUpdated();
  }

  function getSilentAudioDataUrl() {
    if (silentAudioDataUrl) return silentAudioDataUrl;
    const sampleRate = 8000;
    const sampleCount = 640;
    const dataSize = sampleCount * 2;
    const bytes = new Uint8Array(44 + dataSize);
    const view = new DataView(bytes.buffer);
    const writeText = (offset, value) => {
      for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i);
    };

    writeText(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeText(8, "WAVE");
    writeText(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeText(36, "data");
    view.setUint32(40, dataSize, true);

    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    silentAudioDataUrl = `data:audio/wav;base64,${btoa(binary)}`;
    return silentAudioDataUrl;
  }

  function keepAudioPipelineWarm() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioContext !== "function" || !settings.enabled || !loopActive || !currentVideoId) return;

    if (!warmAudioContext || warmAudioContext.state === "closed") {
      let context;
      try {
        context = new AudioContext();
        const source = context.createBufferSource();
        source.buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
        source.loop = true;
        source.connect(context.destination);
        source.start();
        warmAudioContext = context;
        warmAudioRequested = false;
      } catch (error) {
        console.warn("[YT Lang Loop] Could not initialize the audio pipeline:", error);
        if (context) {
          try {
            Promise.resolve(context.close()).catch(closeError => {
              console.warn("[YT Lang Loop] Could not close the audio pipeline:", closeError);
            });
          } catch (closeError) {
            console.warn("[YT Lang Loop] Could not close the audio pipeline:", closeError);
          }
        }
        return;
      }
    }

    if (!warmAudioRequested || warmAudioContext.state !== "running") {
      warmAudioRequested = true;
      const revision = ++warmAudioRevision;
      const context = warmAudioContext;
      try {
        Promise.resolve(context.resume()).then(() => {
          if (context === warmAudioContext && !warmAudioRequested && context.state !== "closed") {
            suspendAudioContext(context);
          } else if (context === warmAudioContext && context.state === "running") {
            applyDubAudioVolume(dubAudio, getVideoElement());
          }
        }).catch(error => {
          console.warn("[YT Lang Loop] Could not resume the audio pipeline:", error);
          if (revision === warmAudioRevision) warmAudioRequested = false;
        });
      } catch (error) {
        warmAudioRequested = false;
        console.warn("[YT Lang Loop] Could not resume the audio pipeline:", error);
      }
    }
  }

  function suspendAudioContext(context) {
    try {
      Promise.resolve(context.suspend()).catch(error => {
        console.warn("[YT Lang Loop] Could not suspend the audio pipeline:", error);
      });
    } catch (error) {
      console.warn("[YT Lang Loop] Could not suspend the audio pipeline:", error);
    }
  }

  function suspendAudioPipelineWhenIdle() {
    if (!warmAudioContext || !warmAudioRequested ||
        (settings.enabled && loopActive && currentVideoId)) return;
    warmAudioRequested = false;
    warmAudioRevision++;
    suspendAudioContext(warmAudioContext);
  }

  function unlockDubAudio() {
    keepAudioPipelineWarm();
    if (dubAudioUnlocked || dubAudioUnlocking) return;
    if (dubAudio.src && !dubAudio.paused && dubAudio.src !== silentAudioDataUrl) return;

    dubAudioUnlocking = true;
    const audio = dubAudio;
    const previousMuted = audio.muted;
    const previousVolume = audio.volume;
    const previousSrc = audio.src;
    const previousTime = audio.currentTime;
    const requestId = dubPlaybackRequest;
    const keepCurrentSource = Boolean(loadedDubCueKey && previousSrc);
    if (!keepCurrentSource) audio.src = getSilentAudioDataUrl();
    audio.muted = true;
    audio.volume = 0;

    const finishUnlock = (unlocked) => {
      const isStale = requestId !== dubPlaybackRequest || audio !== dubAudio;
      audio.pause?.();
      if (!isStale) {
        if (keepCurrentSource) {
          audio.currentTime = previousTime;
        } else {
          audio.currentTime = 0;
          audio.removeAttribute?.("src");
          audio.load?.();
        }
      }
      audio.muted = previousMuted;
      if (!isStale) audio.volume = previousVolume;
      else applyDubAudioVolume(audio, getVideoElement());
      if (unlocked && !isStale) {
        const wasBlocked = dubAudioPlayBlocked;
        dubAudioUnlocked = true;
        dubAudioPlayBlocked = false;
        if (wasBlocked || dubFeedback === "AI Dub: Tap video or Loop to enable dub audio") {
          clearDubFeedback();
        }
        const video = getVideoElement();
        if (video && !video.paused) syncDubPlayback(video);
      }
    };

    let playPromise;
    try {
      playPromise = audio.play?.();
    } catch (error) {
      playPromise = Promise.reject(error);
    }
    Promise.resolve(playPromise).then(
      () => finishUnlock(true),
      () => finishUnlock(false)
    ).finally(() => {
      dubAudioUnlocking = false;
    });
  }

  function clearDubPreload() {
    if (cancelDubPreload) cancelDubPreload();
    preloadedDubCueKey = "";
    preloadPromise = null;
    preloadAudio.pause?.();
    try {
      preloadAudio.currentTime = 0;
    } catch (_) {}
  }

  function stopDubPlayback(resumeAfterWait = false) {
    const shouldResumeVideo = (waitingForDubEnd || waitingForDubBuffer) && resumeAfterWait;
    if (deadAirBoostActive) {
      const video = getVideoElement();
      if (video) video.playbackRate = computePassSpeed(currentPassIdx);
    }
    deadAirBoostActive = false;
    dubPlaybackRequest += 1;
    if (cancelDubAudioLoad) cancelDubAudioLoad();
    dubAudio.pause?.();
    try {
      dubAudio.currentTime = 0;
    } catch (_) {}
    clearDubPreload();
    activeDubCueIdx = -1;
    activeDubGroup = null;
    activeDubPassIdx = -1;
    activeDubCueKey = "";
    loadedDubCueKey = "";
    startingDubCueKey = "";
    finishedDubCueKey = "";
    waitingForDubEnd = false;
    waitingForDubBuffer = false;
    pendingBlockTransition = null;
    syncLoopTickerState();
    dubPrefetchSignature = "";
    dubPrefetchQueue = [];
    dubDesiredCueKeys = new Set();
    dubFailedCueKeys.clear();
    if (shouldResumeVideo) {
      const video = getVideoElement();
      if (video?.paused) {
        video.play().catch(error => {
          showDubFeedback(error.message || "Could not resume video after stopping the dub", true);
        });
      }
    }
  }

  function clearDubAudioUrls() {
    dubCacheGeneration += 1;
    clearDubPreload();
    for (const url of dubAudioUrls.values()) {
      URL.revokeObjectURL(url);
    }
    dubAudioUrls.clear();
    dubPrefetchInFlight.clear();
    dubFailedCueKeys.clear();
    dubDesiredCueKeys.clear();
    dubPrefetchQueue = [];
    dubPrefetchRunning = 0;
    dubPrefetchSignature = "";
  }

  function setDubMuteActive(active, video, userMutedOverride = null, resumeAfterWait = true) {
    if (active) {
      if (!video) return;
      if (!dubMuteActive) {
        if (userMutedOverride !== null) videoMutedBeforeDub = userMutedOverride;
        else if (!transitionMutingVideo) videoMutedBeforeDub = video.muted;
        dubMutedVideo = video;
      }
      dubMuteActive = true;
      video.muted = true;
      return;
    }

    const mutedVideo = dubMutedVideo || video;
    if (dubMuteActive && mutedVideo) {
      dubMuteActive = false;
      mutedVideo.muted = videoMutedBeforeDub;
      if (video && video !== mutedVideo && !videoMutedBeforeDub) video.muted = false;
      dubMutedVideo = null;
    } else {
      dubMuteActive = false;
    }
    stopDubPlayback(resumeAfterWait);
  }

  function shouldOverrideNativeDub() {
    return ttsSettings.dubMode === "force" ||
      (ttsSettings.dubMode === "auto" && ttsSettings.translationLevel === "simple");
  }

  function isAiDubCandidate(passResult = currentPassResult) {
    const cfg = getPassConfig(currentPassIdx);
    if (
      !settings.enabled ||
      !loopActive ||
      cfg.audioMode !== "target" ||
      ttsSettings.dubMode === "off"
    ) {
      return false;
    }
    const caps = resolvedAiCapabilities();
    const noNativeTargetAudio = Boolean(caps) &&
      !(caps.audioTrackCount > 1 && caps.hasTargetAudio);
    return shouldOverrideNativeDub() || noNativeTargetAudio;
  }

  function shouldUseAiDub(passResult = currentPassResult) {
    return isAiDubCandidate(passResult) && Boolean(ttsSettings.azureKey.trim());
  }

  function getDeadAirTargetTime() {
    if (
      !shouldUseAiDub() ||
      !activeDubGroup ||
      finishedDubCueKey !== activeDubGroup.key ||
      waitingForDubEnd ||
      waitingForDubBuffer ||
      !dubAudio.paused
    ) return null;
    const block = blocks[currentBlockIdx];
    if (!block) return null;
    const nextCue = cues.slice(activeDubGroup.cueIndices[activeDubGroup.cueIndices.length - 1] + 1, block.subEndNum)
      .find(cue => cueTargetText(cue) && !cueNeedsGeneratedTranslation(cue));
    const video = getVideoElement();
    const blockEnd = getEffectiveBlockEnd(block, video);
    return nextCue ? Math.min(nextCue.start, blockEnd) : blockEnd;
  }

  function getEffectiveBlockEnd(block, video) {
    let end = block.end;
    if (block.index === blocks.length - 1 && video && Number.isFinite(video.duration) && video.duration > 0) {
      const safeEnd = Math.max(block.start + 0.1, video.duration - 0.45);
      end = Math.min(end, safeEnd);
    }
    return end;
  }

  function updatePassProgress(video = getVideoElement()) {
    if (!hud.progressTrack || !hud.progressFill) return;
    const block = blocks[currentBlockIdx];
    const visible = Boolean(settings.enabled && loopActive && block);
    hud.progressTrack.hidden = !visible;
    if (!visible) {
      hud.progressFill.style.width = "0%";
      hud.root?.style?.setProperty?.("--ytll-pass-progress", "0%");
      hud.progressTicksSignature = "";
      return;
    }

    const blockEnd = getEffectiveBlockEnd(block, video);
    const span = blockEnd - block.start;
    const nowTime = video ? video.currentTime : block.start;
    const ratio = span > 0 ? clampNumber((nowTime - block.start) / span, 0, 1, 0) : 0;
    const pctText = `${Math.round(ratio * 500) / 5}%`;
    if (hud.progressFill.style.width !== pctText) {
      hud.progressFill.style.width = pctText;
      hud.root?.style?.setProperty?.("--ytll-pass-progress", pctText);
    }

    const tickStarts = cues.slice(block.subStartNum, block.subEndNum).map(cue => cue?.start);
    const signature = JSON.stringify([currentVideoId, currentBlockIdx, block.start, blockEnd, tickStarts]);
    if (signature === hud.progressTicksSignature) return;
    hud.progressTicksSignature = signature;
    const ticks = [];
    if (span > 0) {
      for (const start of tickStarts) {
        const leftPct = clampNumber((start - block.start) / span, 0, 1, 0) * 100;
        if (leftPct <= 1 || leftPct >= 99) continue;
        const tick = document.createElement("span");
        tick.className = "ytll-pass-progress-tick";
        tick.style.left = `${leftPct.toFixed(2)}%`;
        ticks.push(tick);
      }
    }
    if (typeof hud.progressTrack.replaceChildren === "function") {
      hud.progressTrack.replaceChildren(hud.progressFill, ...ticks);
    } else {
      hud.progressTrack.textContent = "";
      hud.progressTrack.appendChild(hud.progressFill);
      ticks.forEach(tick => hud.progressTrack.appendChild(tick));
    }
  }

  function getDesiredVideoPlaybackRate(nowTime) {
    const passSpeed = computePassSpeed(currentPassIdx);
    const targetTime = getDeadAirTargetTime();
    if (targetTime === null) {
      deadAirBoostActive = false;
      return passSpeed;
    }
    if (!deadAirBoostActive && nowTime <= targetTime - 0.45) {
      deadAirBoostActive = true;
    } else if (deadAirBoostActive && nowTime >= targetTime - 0.20) {
      deadAirBoostActive = false;
    }
    return deadAirBoostActive ? Math.max(passSpeed, 2.5) : passSpeed;
  }

  function willAiDubHandlePass(passIdx, caps) {
    return Boolean(
      settings.enabled &&
      loopActive &&
      getPassConfig(passIdx).audioMode === "target" &&
      ttsSettings.dubMode !== "off" &&
      ttsSettings.azureKey.trim() &&
      (shouldOverrideNativeDub() ||
        (caps && !(caps.audioTrackCount > 1 && caps.hasTargetAudio)))
    );
  }

  function resolvedAiCapabilities() {
    if (verifiedCaps?.videoId === currentVideoId &&
        verifiedCaps.sourceLang === settings.sourceLang &&
        verifiedCaps.targetLang === settings.targetLang) return verifiedCaps.caps;
    const caps = lastKnownCaps?.videoId === currentVideoId ? lastKnownCaps.caps : null;
    return caps?.audioTrackCount > 1 ? caps : null;
  }

  function requestAiCapabilities() {
    if (!currentVideoId || capsRequest || Date.now() < capsRetryAfter) return;
    const videoId = currentVideoId;
    const { sourceLang, targetLang } = settings;
    const request = sendToPage("GET_CAPABILITIES", { sourceLang, targetLang });
    capsRequest = request;
    request.then(caps => {
      if (capsRequest !== request) return;
      capsRequest = null;
      if (videoId !== currentVideoId || sourceLang !== settings.sourceLang ||
          targetLang !== settings.targetLang) {
        requestAiCapabilities();
        return;
      }
      if (caps?.ready === false ||
          !Number.isInteger(caps?.audioTrackCount) || caps.audioTrackCount < 0 ||
          typeof caps.hasTargetAudio !== "boolean") {
        console.warn("[YT Lang Loop] Could not resolve audio capabilities:", caps?.reason || "Audio tracks unavailable");
        const retryMs = caps?.ready === false ? 1000 : 3000;
        capsRetryAfter = Date.now() + retryMs;
        setTimeout(() => {
          if (videoId === currentVideoId && settings.enabled) {
            ensureDubPrefetchForCurrentBlock();
          }
        }, retryMs);
        return;
      }
      capsRetryAfter = 0;
      const currentCaps = lastKnownCaps?.videoId === videoId ? lastKnownCaps.caps : null;
      if (currentCaps?.audioTrackCount > 1 && caps.audioTrackCount <= 1) caps = currentCaps;
      verifiedCaps = { videoId, sourceLang, targetLang, caps };
      lastKnownCaps = { videoId, caps };
      lastAppliedPassConfig = null;
      if (currentPassResult) currentPassResult = { ...currentPassResult, caps };
      syncDubActivation(currentPassResult);
      ensureDubPrefetchForCurrentBlock();
    });
  }

  function aiWorkAllowed() {
    if (shouldOverrideNativeDub()) return true;
    const caps = resolvedAiCapabilities();
    if (!caps) {
      requestAiCapabilities();
      return false;
    }
    return !(caps.audioTrackCount > 1 && caps.hasTargetAudio);
  }

  function shouldPrefetchAiDub(passResult = currentPassResult) {
    if (
      !settings.enabled ||
      !loopActive ||
      ttsSettings.dubMode === "off" ||
      !ttsSettings.azureKey.trim() ||
      !hasEnabledTargetPass()
    ) return false;
    return aiWorkAllowed();
  }

  function syncDubActivation(passResult, userMutedOverride = null) {
    const video = getVideoElement();
    const active = shouldUseAiDub(passResult);
    setDubMuteActive(active, video, userMutedOverride);

    if (
      !active &&
      isAiDubCandidate(passResult) &&
      !ttsSettings.azureKey.trim()
    ) {
      const noticeKey = `${currentVideoId}:${currentPassIdx}`;
      if (lastMissingKeyNotice !== noticeKey) {
        lastMissingKeyNotice = noticeKey;
        showDubFeedback("Azure Speech key is missing", true);
      }
    } else if (active) {
      lastMissingKeyNotice = "";
      if (dubFeedback === "AI Dub: Azure Speech key is missing") clearDubFeedback();
    }
    if (shouldPrefetchAiDub(passResult)) ensureDubPrefetchForCurrentBlock();
  }

  function cueTargetText(cue) {
    if (typeof cue?.targetText === "string" && cue.targetText.trim()) {
      return stripNonSpeechAnnotations(cue.targetText, settings.targetLang);
    }
    return "";
  }

  function cueNeedsGeneratedTranslation(cue) {
    const rawSource = typeof cue?.sourceText === "string"
      ? cue.sourceText
      : (typeof cue?.text === "string" ? cue.text : "");
    return (
      !usingSrt &&
      Boolean(stripNonSpeechAnnotations(rawSource, settings.sourceLang)) &&
      !(typeof cue?.targetText === "string" && cue.targetText.trim())
    );
  }

  function hasLlmTranslationKey() {
    return Boolean(ttsSettings.geminiApiKey.trim() || ttsSettings.groqApiKey.trim());
  }

  function humanTargetsReady() {
    if (!cues.some(cueNeedsGeneratedTranslation)) return true;
    const videoId = currentVideoId;
    const cueList = cues;
    const sourceLang = settings.sourceLang;
    const targetLang = settings.targetLang;
    if (humanTargetCheck && humanTargetCheck.videoId === videoId &&
        humanTargetCheck.cues === cueList && humanTargetCheck.sourceLang === sourceLang &&
        humanTargetCheck.targetLang === targetLang) return humanTargetCheck.done;
    const check = { videoId, cues: cueList, sourceLang, targetLang, done: false };
    humanTargetCheck = check;
    (async () => {
      try {
        const result = await sendToPage("FETCH_HUMAN_TARGET_EVENTS", {
          langCode: targetLang, useCustomSubs: hasCustomOverlaySubs()
        }, 12000);
        if (humanTargetCheck !== check || currentVideoId !== videoId || cues !== cueList ||
            settings.sourceLang !== sourceLang || settings.targetLang !== targetLang || usingSrt) return;
        if (result?.ok && result.raw) {
          const targets = parseSubtitles(result.raw, targetLang);
          if (targets.length === 0) {
            console.warn("[YT Lang Loop] Human target captions contained no readable cues.");
          }
          let changed = false;
          for (const cue of cueList) {
            if (!cueNeedsGeneratedTranslation(cue)) continue;
            const matches = targets.filter(target => {
              const overlap = Math.min(cue.end, target.end) - Math.max(cue.start, target.start);
              return overlap > 0;
            });
            const text = matches.map(target => target.text).filter(Boolean).join(" ").trim();
            if (text) { cue.targetText = text; changed = true; }
          }
          if (changed) {
            notifyTranscriptUpdated();
            renderCustomSubtitle();
            await saveVideoCache();
          }
        } else if (result?.reason && !result.reason.startsWith("No human ")) {
          console.warn("[YT Lang Loop] Could not load human target captions:", result.reason);
        }
      } catch (error) {
        console.error("[YT Lang Loop] Failed to check human target captions:", error);
      } finally {
        if (humanTargetCheck === check) {
          check.done = true;
          if (currentVideoId === videoId && cues === cueList && settings.enabled && !usingSrt) {
            if (hasLlmTranslationKey()) scheduleTranslationBatches();
            else if (cues.some(cueNeedsGeneratedTranslation)) generateBilingualCuesForDubbing(cues);
          }
        }
      }
    })();
    return false;
  }

  async function generateBilingualCuesForDubbing(cuesToCheck) {
    if (!settings.enabled || usingSrt || !currentVideoId || !cuesToCheck.some(cueNeedsGeneratedTranslation)) return;
    if (!humanTargetsReady()) return;
    if (hasLlmTranslationKey()) {
      scheduleTranslationBatches();
      return;
    }

    if (generatedCueAttemptVideoId === currentVideoId) return;
    const videoId = currentVideoId;
    const passIdx = currentPassIdx;
    generatedCueAttemptVideoId = videoId;
    showDubFeedback("Loading target captions…");
    const result = await reloadGeneratedCaptions(videoId,
      { sourceLang: settings.sourceLang, targetLang: settings.targetLang }, passIdx);
    if (!result?.ok && !result?.canceled && currentVideoId === videoId) {
      showDubFeedback(result?.reason || "Could not load target captions", true);
    }
  }

  function saveVideoCache() {
    if (!currentVideoId || usingSrt || videoCacheSuppressed || cues.length === 0) return Promise.resolve();
    const videoId = currentVideoId;
    const generation = videoCacheGeneration;
    const sourceLang = settings.sourceLang;
    const targetLang = settings.targetLang;
    const snapshot = cues.map(cue => ({
      start: cue.start,
      end: cue.end,
      sourceText: cue.sourceText || "",
      targetText: cue.targetText || ""
    }));
    const metadata = { ...videoMetadata };

    videoCacheSavePromise = videoCacheSavePromise.then(async () => {
      if (videoId !== currentVideoId || generation !== videoCacheGeneration || videoCacheSuppressed) return;
      const result = await browser.runtime.sendMessage({
        type: "YTLL_VIDEO_CACHE_PUT",
        videoId,
        sourceLang,
        targetLang,
        translationLevel: ttsSettings.translationLevel,
        cues: snapshot,
        metadata
      });
      if (!result?.ok) throw new Error(result?.reason || "Could not save this video's caption cache.");
      if (videoId === currentVideoId && generation === videoCacheGeneration && !videoCacheSuppressed) {
        videoCacheSavedAt = result.savedAt || Date.now();
        if (videoCacheSource === "none") videoCacheSource = "live";
        updateHud();
        notifyTranscriptUpdated();
      }
    }).catch(error => {
      if (videoId === currentVideoId) {
        console.error("[YT Lang Loop] Failed to save video cache:", error);
        showDubFeedback(error.message || "Could not save video cache", true);
      }
    });
    return videoCacheSavePromise;
  }

  async function invalidatePendingTranslationsAndCacheWrites() {
    translationGeneration += 1;
    translationQueue = [];
    translationInFlight.clear();
    clearTranslationRetries();
    videoCacheGeneration += 1;
    await videoCacheSavePromise;
  }

  function resetTranslationState() {
    translationGeneration += 1;
    translationQueue = [];
    translationInFlight.clear();
    clearTranslationRetries();
    translationFailedBatches.clear();
    translationError = "";
    translationNotice = "";
  }

  function clearTranslationRetries() {
    for (const timer of translationRetryTimers.values()) clearTimeout(timer);
    translationRetryTimers.clear();
    translationRetriedBatches.clear();
  }

  function scheduleTranslationBatches() {
    if (
      !settings.enabled ||
      usingSrt ||
      !currentVideoId ||
      !hasLlmTranslationKey() ||
      cues.length === 0
    ) {
      return;
    }
    if (!humanTargetsReady()) return;

    const currentBlock = blocks[currentBlockIdx];
    if (!currentBlock) return;
    const blockStart = currentBlock.subStartNum - 1;
    const activeCue = findCueIndexForTime(getVideoElement()?.currentTime ?? -1);
    const cueIndex = activeCue >= blockStart && activeCue < currentBlock.subEndNum ? activeCue : blockStart;
    const firstBatchId = Math.floor(cueIndex / TRANSLATION_BATCH_SIZE);
    const batchIds = new Set([firstBatchId]);
    const firstBatchEnd = Math.min(cues.length, (firstBatchId + 1) * TRANSLATION_BATCH_SIZE);
    if (!translationError && firstBatchEnd - cueIndex <= 3 && firstBatchEnd < cues.length) {
      batchIds.add(firstBatchId + 1);
    }

    const nextQueue = Array.from(batchIds)
      .sort((a, b) => a - b)
      .map(id => ({
        id,
        start: id * TRANSLATION_BATCH_SIZE,
        end: Math.min(cues.length, (id + 1) * TRANSLATION_BATCH_SIZE)
      }))
      .filter(batch =>
        !translationInFlight.has(batch.id) &&
        !translationFailedBatches.has(batch.id) &&
        cues.slice(batch.start, batch.end).some(cueNeedsGeneratedTranslation)
      );
    if (translationQueue.length !== nextQueue.length ||
        translationQueue.some((batch, index) => batch.id !== nextQueue[index].id ||
          batch.start !== nextQueue[index].start || batch.end !== nextQueue[index].end)) {
      translationQueue = nextQueue;
    }

    pumpTranslationQueue();
  }

  async function pumpTranslationQueue() {
    if (translationRunning) return;
    translationRunning = true;
    try {
      while (translationQueue.length > 0) {
        const batch = translationQueue.shift();
        if (translationInFlight.has(batch.id)) continue;
        if (translationFailedBatches.has(batch.id)) continue;
        if (!cues.slice(batch.start, batch.end).some(cueNeedsGeneratedTranslation)) continue;

        const generation = translationGeneration;
        const videoId = currentVideoId;
        const cueList = cues;
        let savedPartial = false;
        translationInFlight.add(batch.id);
        try {
          const batchItems = [];
          for (let cueIndex = batch.start; cueIndex < batch.end; cueIndex++) {
            const cue = cueList[cueIndex];
            if (!cue || !cueNeedsGeneratedTranslation(cue)) continue;
            const rawText = typeof cue.sourceText === "string"
              ? cue.sourceText
              : (typeof cue.text === "string" ? cue.text : "");
            const text = stripNonSpeechAnnotations(rawText, settings.sourceLang);
            if (!text) continue;
            batchItems.push({
              index: cueIndex,
              text,
              approxSec: Math.max(0.5, cue.end - cue.start),
              continues: cueIndex < cueList.length - 1 &&
                !/[.!?。！？۔؟]["'”’)\]]*$/.test(text) &&
                cueList[cueIndex + 1].start - cue.end < 0.4,
              prevContext: cueList
                .slice(Math.max(0, cueIndex - 2), cueIndex)
                .map(previous => stripNonSpeechAnnotations(previous.sourceText, settings.sourceLang))
                .filter(Boolean)
            });
          }
          if (batchItems.length > 0) {
            const result = await browser.runtime.sendMessage({
              type: "YTLL_TRANSLATE_BATCH",
              items: batchItems,
              sourceLang: settings.sourceLang,
              targetLang: settings.targetLang
            });
            if (!result) throw new Error("Translation batch failed");
            if (generation === translationGeneration && videoId === currentVideoId && cueList === cues) {
              for (const item of batchItems) {
                const translatedText = result.translations?.[item.index];
                if (cueList[item.index] && typeof translatedText === "string" && translatedText.trim()) {
                  cueList[item.index].targetText = translatedText.trim();
                }
              }
              const incomplete = !result.ok || batchItems.some(item =>
                typeof result.translations?.[item.index] !== "string" || !result.translations[item.index].trim());
              if (incomplete && batchItems.some(item => typeof result.translations?.[item.index] === "string" &&
                  result.translations[item.index].trim())) {
                notifyTranscriptUpdated();
                renderCustomSubtitle();
                await saveVideoCache();
                savedPartial = true;
              }
              if (generation !== translationGeneration || videoId !== currentVideoId || cueList !== cues) continue;
              if (incomplete) {
                throw new Error(result.reason || (result.ok
                  ? "Translation batch returned incomplete results." : "Translation batch failed"));
              }
              translationFailedBatches.delete(batch.id);
              if (translationFailedBatches.size === 0) translationError = "";
              if (result.fallbackFrom && result.usedModel) {
                translationNotice = `Using ${result.usedModel} (${result.fallbackFrom} unavailable)`;
                showDubFeedback(translationNotice);
              }
              notifyTranscriptUpdated();
            }
          }
        } catch (error) {
          if (generation === translationGeneration && videoId === currentVideoId && cueList === cues) {
            translationFailedBatches.add(batch.id);
            translationError = error?.message || "Translation failed";
            translationQueue = [];
            dismissedAlertKey = "";
            notifyTranscriptUpdated();
            updateHud();
            const transient = /(?:429|503|rate.?limit|quota|timed?\s*out|timeout|network|unavailable|fetch|disconnect|abort)/i
              .test(translationError);
            if (transient && !translationRetriedBatches.has(batch.id)) {
              const timer = setTimeout(() => {
                translationRetryTimers.delete(batch.id);
                if (generation !== translationGeneration || videoId !== currentVideoId ||
                    cueList !== cues || !settings.enabled) return;
                translationRetriedBatches.add(batch.id);
                translationFailedBatches.delete(batch.id);
                scheduleTranslationBatches();
              }, 20000);
              translationRetryTimers.set(batch.id, timer);
            } else {
              const isCurrent = () => generation === translationGeneration && videoId === currentVideoId &&
                cueList === cues && settings.enabled && !usingSrt;
              const fallback = await reloadGeneratedCaptions(videoId,
                { sourceLang: settings.sourceLang, targetLang: settings.targetLang }, currentPassIdx,
                { isCurrent, suppressError: true });
              if (isCurrent() && fallback?.ok &&
                  !cueList.slice(batch.start, batch.end).some(cueNeedsGeneratedTranslation)) {
                translationFailedBatches.delete(batch.id);
                if (translationFailedBatches.size === 0) translationError = "";
                translationNotice = "Using YouTube auto-translate (LLM unavailable)";
                showDubFeedback(translationNotice);
                notifyTranscriptUpdated();
              }
            }
          }
        } finally {
          translationInFlight.delete(batch.id);
        }

        if (generation === translationGeneration && videoId === currentVideoId) {
          if (!savedPartial) await saveVideoCache();
          renderCustomSubtitle();
          ensureDubPrefetchForCurrentBlock();
          updateHud();
        }
      }
    } finally {
      translationRunning = false;
      if (translationQueue.length > 0) pumpTranslationQueue();
    }
  }

  function isVoiceIncompatibleWithTarget(voice, targetLang) {
    const locale = typeof voice === "string" ? voice.match(/^([a-z]{2,3})-[A-Z]{2}-/i) : null;
    return Boolean(locale && !/multilingual/i.test(voice) &&
      !matchesLanguageCode(locale[1], targetLang) && !matchesLanguageCode(targetLang, locale[1]));
  }

  function defaultVoiceForTargetLang(targetLang) {
    if (matchesLanguageCode(targetLang, "en")) return "en-US-AndrewNeural";
    if (matchesLanguageCode(targetLang, "ar")) return "ar-SA-HamedNeural";
    return DEFAULT_TTS_SETTINGS.azureVoice;
  }

  function getConfiguredAzureVoice() {
    const voices = ttsSettings.voicesByLang;
    const languageVoice = voices && Object.prototype.hasOwnProperty.call(voices, settings.targetLang)
      ? voices[settings.targetLang]
      : "";
    if (ttsSettings.azureVoice && !isVoiceIncompatibleWithTarget(ttsSettings.azureVoice, settings.targetLang)) {
      return ttsSettings.azureVoice;
    }
    if (languageVoice && !isVoiceIncompatibleWithTarget(languageVoice, settings.targetLang)) return languageVoice;
    return defaultVoiceForTargetLang(settings.targetLang);
  }

  function pruneVideoDubVoices(rawMap, now = Date.now()) {
    if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return {};
    return Object.fromEntries(Object.entries(rawMap).reverse().filter(([key, entry]) => {
      const match = /^([A-Za-z0-9_-]+)::([a-z]+)$/.exec(key);
      const pool = match && DUB_VOICE_POOLS[match[2]];
      return Array.isArray(pool) && entry && typeof entry.voice === "string" &&
        pool.includes(entry.voice) && Number.isFinite(entry.updatedAt) &&
        now - entry.updatedAt <= VIDEO_DUB_VOICE_TTL_MS;
    }).sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_VIDEO_DUB_VOICES)
      .map(([key, entry]) => [key, { voice: entry.voice, updatedAt: entry.updatedAt }]));
  }

  function pickDubVoiceForVideo(targetLang, { forceNew = false } = {}) {
    const baseLang = typeof targetLang === "string" ? targetLang.toLowerCase().split("-")[0] : "";
    const pool = DUB_VOICE_POOLS[baseLang];
    if (!ttsSettings.autoRotateVoice || !Array.isArray(pool)) return getConfiguredAzureVoice();
    if (activeVideoDubVoice && !forceNew) return activeVideoDubVoice;
    const now = Date.now();
    videoDubVoices = pruneVideoDubVoices(videoDubVoices, now);
    const videoKey = `${currentVideoId}::${baseLang}`;
    const savedEntry = currentVideoId && videoDubVoices[videoKey];
    if (!forceNew && savedEntry && pool.includes(savedEntry.voice)) {
      activeVideoDubVoice = savedEntry.voice;
      return activeVideoDubVoice;
    }
    const choices = pool.filter(voice => voice !== lastRotatedVoiceByLang[baseLang] &&
      (!forceNew || voice !== activeVideoDubVoice));
    const candidates = choices.length ? choices : pool;
    activeVideoDubVoice = candidates[Math.floor(Math.random() * candidates.length)];
    lastRotatedVoiceByLang[baseLang] = activeVideoDubVoice;
    if (currentVideoId) {
      delete videoDubVoices[videoKey];
      videoDubVoices[videoKey] = { voice: activeVideoDubVoice, updatedAt: now };
      videoDubVoices = pruneVideoDubVoices(videoDubVoices, now);
    }
    const savedVoices = { ...lastRotatedVoiceByLang };
    const savedVideoVoices = { ...videoDubVoices };
    voiceRotationSavePromise = voiceRotationSavePromise
      .then(() => browser.storage.local.set({
        lastRotatedVoiceByLang: savedVoices, videoDubVoices: savedVideoVoices
      })).then(() => true)
      .catch(error => {
        console.error("[YT Lang Loop] Failed to save voice rotation history:", error);
        return false;
      });
    return activeVideoDubVoice;
  }

  function getActiveAzureVoice() {
    return currentVideoId ? pickDubVoiceForVideo(settings.targetLang) : getConfiguredAzureVoice();
  }

  function makeDubCueKey(cue, cueIdx, text) {
    const normalizedText = stripNonSpeechAnnotations(text, settings.targetLang);
    return `${currentVideoId}::${getActiveAzureVoice()}::${cueIdx}::${cue.start}::${normalizedText}`;
  }

  function buildDubPhraseGroups(block) {
    if (!block) return [];
    const groups = [];
    let group = null;
    const endsSentence = text => /[.!?。！？۔؟]["'”’)\]]*$/.test(String(text || "").trim());
    for (let cueIdx = block.subStartNum - 1; cueIdx < block.subEndNum; cueIdx++) {
      if (activeDubGroup && activeDubPassIdx === currentPassIdx &&
          cueIdx === activeDubGroup.cueIndices[0] &&
          activeDubGroup.cueIndices[activeDubGroup.cueIndices.length - 1] < block.subEndNum) {
        groups.push(activeDubGroup);
        cueIdx = activeDubGroup.cueIndices[activeDubGroup.cueIndices.length - 1];
        group = null;
        continue;
      }
      const cue = cues[cueIdx];
      const text = cueTargetText(cue);
      if (!cue || !text || cueNeedsGeneratedTranslation(cue)) {
        group = null;
        continue;
      }
      const singleKey = makeDubCueKey(cue, cueIdx, text);
      const previousIdx = group?.cueIndices[group.cueIndices.length - 1];
      const previous = cues[previousIdx];
      const gap = previous ? cue.start - previous.end : 0;
      const merge = ttsSettings.phraseGrouping && group && previousIdx === cueIdx - 1 &&
        !dubAudioUrls.has(singleKey) && !group.hasCachedSingle &&
        group.cueIndices.length < 3 && cue.end - group.start <= 10 + 1e-9 &&
        !endsSentence(previous.sourceText) && !endsSentence(previous.targetText) && gap < 0.4 - 1e-9;
      const breakBeforeMs = merge && gap >= 0.15 - 1e-9
        ? Math.round(clampNumber(gap * 1000, 150, 250, 200)) : 0;
      if (!merge) {
        group = {
          cue, cueIdx, cueIndices: [cueIdx], start: cue.start, end: cue.end,
          segments: [{ text, breakBeforeMs: 0 }], text,
          hasCachedSingle: dubAudioUrls.has(singleKey), key: singleKey
        };
        groups.push(group);
      } else {
        group.cueIndices.push(cueIdx);
        group.end = cue.end;
        group.segments.push({ text, breakBeforeMs });
        group.text += ` ${text}`;
        group.key = `${currentVideoId}::${getActiveAzureVoice()}::phrase::${group.cueIndices.join(",")}::${group.start}::${JSON.stringify(group.segments)}`;
      }
    }
    return groups;
  }

  function phraseSegmentWeights(group) {
    // Approximate pause duration in character-time units, shared by seeking and subtitle timing.
    return group.segments.map((segment, index) => ({
      text: Math.max(1, segment.text.length),
      pause: index === 0 ? 0 : segment.breakBeforeMs * 0.012
    }));
  }

  function phraseCueAtAudioTime(group, audio) {
    const weights = phraseSegmentWeights(group);
    const total = weights.reduce((sum, weight) => sum + weight.text + weight.pause, 0);
    let position = clampNumber(audio.currentTime / audio.duration, 0, 1, 0) * total;
    for (let i = 0; i < weights.length; i++) {
      position -= weights[i].pause + weights[i].text;
      if (position < 0) return group.cueIndices[i];
    }
    return group.cueIndices[group.cueIndices.length - 1];
  }

  function phraseAudioOffset(group, cueIdx, videoTime, duration) {
    const weights = phraseSegmentWeights(group);
    const total = weights.reduce((sum, weight) => sum + weight.text + weight.pause, 0);
    const index = group.cueIndices.indexOf(cueIdx);
    const cue = cues[cueIdx];
    const fraction = clampNumber((videoTime - cue.start) / (cue.end - cue.start), 0, 1, 0);
    const before = weights.slice(0, index).reduce((sum, weight) => sum + weight.text + weight.pause, 0);
    return duration * (before + weights[index].pause + weights[index].text * fraction) / total;
  }

  function audioBase64ToBlob(audioBase64, mimeType) {
    const binary = atob(audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mimeType || "audio/mpeg" });
  }

  function base64ToArrayBuffer(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
  }

  function findBatchSilences(audioBuffer) {
    const sampleRate = audioBuffer.sampleRate;
    const minFrames = Math.ceil(sampleRate * 0.55);
    const channels = Array.from({ length: audioBuffer.numberOfChannels }, (_, i) => audioBuffer.getChannelData(i));
    const runs = [];
    let runStart = -1;

    for (let frame = 0; frame < audioBuffer.length; frame++) {
      let peak = 0;
      for (const channel of channels) {
        peak = Math.max(peak, Math.abs(channel[frame]));
      }
      if (peak < 0.005) {
        if (runStart < 0) runStart = frame;
      } else if (runStart >= 0) {
        if (frame - runStart >= minFrames) {
          runs.push({ start: runStart, end: frame });
        }
        runStart = -1;
      }
    }
    if (runStart >= 0 && audioBuffer.length - runStart >= minFrames) {
      runs.push({ start: runStart, end: audioBuffer.length });
    }
    return runs;
  }

  function encodeMonoWav(audioBuffer, startFrame, endFrame) {
    const sampleRate = audioBuffer.sampleRate;
    const frameCount = endFrame - startFrame;
    if (frameCount <= 0) return null;
    const channelData = Array.from(
      { length: audioBuffer.numberOfChannels },
      (_, i) => audioBuffer.getChannelData(i)
    );
    const buffer = new ArrayBuffer(44 + frameCount * 2);
    const view = new DataView(buffer);
    const writeString = (offset, value) => {
      for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
    };
    writeString(0, "RIFF");
    view.setUint32(4, 36 + frameCount * 2, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, "data");
    view.setUint32(40, frameCount * 2, true);
    for (let i = 0; i < frameCount; i++) {
      let sample = 0;
      for (const channel of channelData) sample += channel[startFrame + i] / channelData.length;
      const clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    }
    return buffer;
  }

  async function splitBatchAudio(batchAudioBase64, itemCount) {
    const OfflineContext = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OfflineContext || itemCount < 2) return null;
    const decoder = new OfflineContext(1, 1, 24000);
    const decoded = await decoder.decodeAudioData(base64ToArrayBuffer(batchAudioBase64));
    let silences = findBatchSilences(decoded)
      .filter(silence => silence.start > 0 && silence.end < decoded.length);
    if (silences.length < itemCount - 1) return null;
    if (silences.length > itemCount - 1) {
      silences = silences
        .filter(silence => silence.end - silence.start >= decoded.sampleRate * 0.75)
        .sort((a, b) => (b.end - b.start) - (a.end - a.start))
        .slice(0, itemCount - 1);
      if (silences.length < itemCount - 1) return null;
    }

    const selected = silences.sort((a, b) => a.start - b.start);
    const leadingPaddingFrames = Math.floor(decoded.sampleRate * 0.10);
    const trailingPaddingFrames = Math.floor(decoded.sampleRate * 0.02);
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
    const isSilentFrame = frame => channels.every(channel => Math.abs(channel[frame]) < 0.005);
    let firstSound = 0;
    while (firstSound < decoded.length && isSilentFrame(firstSound)) firstSound++;
    let lastSound = decoded.length;
    while (lastSound > firstSound && isSilentFrame(lastSound - 1)) lastSound--;
    const ranges = [];
    let startFrame = Math.max(0, firstSound - leadingPaddingFrames);
    for (const silence of selected) {
      const endFrame = Math.min(decoded.length, silence.start + trailingPaddingFrames);
      ranges.push([startFrame, endFrame]);
      startFrame = Math.max(0, silence.end - leadingPaddingFrames);
    }
    ranges.push([startFrame, Math.min(decoded.length, lastSound + trailingPaddingFrames)]);
    if (ranges.length !== itemCount || ranges.some(([start, end]) => end - start < decoded.sampleRate * 0.08)) {
      return null;
    }
    return ranges.map(([start, end]) => encodeMonoWav(decoded, start, end));
  }

  function markDubCueFailed(entry, error) {
    if (dubCacheGeneration !== entry.generation ||
        entry.videoId !== currentVideoId ||
        !dubDesiredCueKeys.has(entry.key)) return;
    dubFailedCueKeys.add(entry.key);
    showDubFeedback(error.message || "Cue synthesis failed", true);
    console.error("[YT Lang Loop] AI dub synthesis failed:", error);
    if (entry.key === activeDubCueKey && waitingForDubBuffer) {
      waitingForDubBuffer = false;
      syncLoopTickerState();
      const video = getVideoElement();
      if (video?.paused) {
        video.play().catch(playError => {
          showDubFeedback(playError.message || "Could not resume video after buffering failed", true);
        });
      }
    }
  }

  function storeDubCueAudio(entry, audioBase64, mimeType) {
    if (
      entry.generation !== dubCacheGeneration ||
      entry.videoId !== currentVideoId ||
      !dubDesiredCueKeys.has(entry.key)
    ) return;
    const url = URL.createObjectURL(audioBase64ToBlob(audioBase64, mimeType));
    const previousUrl = dubAudioUrls.get(entry.key);
    if (previousUrl) URL.revokeObjectURL(previousUrl);
    dubAudioUrls.set(entry.key, url);
    if (entry.key === activeDubCueKey && waitingForDubBuffer) {
      startDubCue(cues[activeDubCueIdx], entry.key, getVideoElement());
    } else if (transitionInProgress && entry.cueIdx === blocks[currentBlockIdx]?.subStartNum - 1 &&
        getPassConfig(currentPassIdx).audioMode === "target" && shouldPrefetchAiDub()) {
      preloadNextDubCue(entry.cueIdx - 1);
    } else if (loadedDubCueKey && activeDubCueIdx >= 0) {
      preloadNextDubCue(activeDubCueIdx);
    }
  }

  async function synthesizeCueIndividually(entry) {
    const result = await browser.runtime.sendMessage({
      type: "YTLL_TTS_SYNTHESIZE",
      text: entry.text,
      segments: entry.segments,
      voice: getActiveAzureVoice()
    });
    if (!result?.ok || !result.audioBase64) {
      throw new Error(result?.reason || "Could not synthesize this cue.");
    }
    storeDubCueAudio(entry, result.audioBase64, result.mimeType);
  }

  async function prefetchDubBatch(entries) {
    const generation = dubCacheGeneration;
    const videoId = currentVideoId;
    const activeEntries = entries.map(entry => ({ ...entry, generation, videoId }));
    try {
      const result = await browser.runtime.sendMessage({
        type: "YTLL_TTS_SYNTHESIZE_BATCH",
        items: activeEntries.map(entry => ({ key: entry.key, text: entry.text, segments: entry.segments })),
        voice: getActiveAzureVoice()
      });
      if (!result?.ok) throw new Error(result?.reason || "Could not synthesize these cues.");
      if (generation !== dubCacheGeneration || videoId !== currentVideoId) return;

      const byKey = new Map(activeEntries.map(entry => [entry.key, entry]));
      for (const cached of result.cachedItems || []) {
        const entry = byKey.get(cached.clientKey);
        if (entry && cached.audioBase64) storeDubCueAudio(entry, cached.audioBase64, cached.mimeType);
      }

      const batchedItems = Array.isArray(result.batchedItems) ? result.batchedItems : [];
      let splitAudio = null;
      if (result.batchAudioBase64 && batchedItems.length > 0) {
        try {
          splitAudio = await splitBatchAudio(
            result.batchAudioBase64,
            batchedItems.length
          );
        } catch (error) {
          console.warn("[YT Lang Loop] Could not decode batched speech audio; retrying cues individually:", error);
        }
      }

      if (generation !== dubCacheGeneration || videoId !== currentVideoId) return;
      if (splitAudio) {
        for (let i = 0; i < batchedItems.length; i++) {
          const entry = byKey.get(batchedItems[i].clientKey);
          if (!entry || !splitAudio[i]) continue;
          const audioBase64 = arrayBufferToBase64(splitAudio[i]);
          storeDubCueAudio(entry, audioBase64, "audio/wav");
          browser.runtime.sendMessage({
            type: "YTLL_TTS_CACHE_PUT",
            text: entry.text,
            segments: entry.segments,
            audioBase64,
            mimeType: "audio/wav",
            voice: getActiveAzureVoice()
          }).then(cacheResult => {
            if (!cacheResult?.ok) throw new Error(cacheResult?.reason || "Could not persist split cue audio.");
          }).catch(error => {
            console.error("[YT Lang Loop] Failed to persist split cue audio:", error);
            if (generation === dubCacheGeneration && videoId === currentVideoId) {
              showDubFeedback(error.message || "Could not cache split cue audio", true);
            }
          });
        }
      } else {
        const fallbackItems = batchedItems
          .map(item => byKey.get(item.clientKey))
          .filter(Boolean);
        for (const entry of fallbackItems) {
          if (generation !== dubCacheGeneration || videoId !== currentVideoId) return;
          try {
            await synthesizeCueIndividually(entry);
          } catch (error) {
            markDubCueFailed(entry, error);
          }
        }
      }

      for (const failed of result.failedItems || []) {
        if (generation !== dubCacheGeneration || videoId !== currentVideoId) return;
        const entry = byKey.get(failed.clientKey);
        if (!entry) continue;
        if (failed.reason === "No speakable letters or numbers remain after text cleaning.") {
          continue;
        }
        try {
          await synthesizeCueIndividually(entry);
        } catch (error) {
          markDubCueFailed(entry, error);
        }
      }
    } catch (error) {
      for (const entry of activeEntries) markDubCueFailed(entry, error);
    }
  }

  function pumpDubPrefetchQueue() {
    if (!shouldPrefetchAiDub()) return;
    while (dubPrefetchRunning < 2 && dubPrefetchQueue.length > 0) {
      const batch = [];
      let chars = 0;
      while (dubPrefetchQueue.length > 0 && batch.length < 8) {
        const entry = dubPrefetchQueue[0];
        if (
          !dubDesiredCueKeys.has(entry.key) ||
          dubAudioUrls.has(entry.key) ||
          dubFailedCueKeys.has(entry.key) ||
          dubPrefetchInFlight.has(entry.key)
        ) {
          dubPrefetchQueue.shift();
          continue;
        }
        const nextChars = entry.text.length;
        if (batch.length > 0 && chars + nextChars > 2200) break;
        dubPrefetchQueue.shift();
        batch.push(entry);
        chars += nextChars;
      }
      if (batch.length === 0) break;

      dubPrefetchRunning += 1;
      const generation = dubCacheGeneration;
      const request = prefetchDubBatch(batch).finally(() => {
        for (const entry of batch) {
          if (dubPrefetchInFlight.get(entry.key) === request) {
            dubPrefetchInFlight.delete(entry.key);
          }
        }
        if (generation === dubCacheGeneration) {
          dubPrefetchRunning -= 1;
          pumpDubPrefetchQueue();
        }
      });
      for (const entry of batch) dubPrefetchInFlight.set(entry.key, request);
    }
  }

  function ensureDubPrefetchForCurrentBlock() {
    if (!shouldPrefetchAiDub()) return;

    const video = getVideoElement();
    const activeCueIdx = video ? findCueIndexForTime(video.currentTime) : -1;
    const entries = [];
    const cuesNeedingTranslation = [];
    const lookaheadBlocks = blocks.slice(currentBlockIdx, currentBlockIdx + 2);
    for (let blockOffset = 0; blockOffset < lookaheadBlocks.length; blockOffset++) {
      const block = lookaheadBlocks[blockOffset];
      const firstCueIdx = block.subStartNum - 1;
      for (let cueIdx = firstCueIdx; cueIdx < block.subEndNum; cueIdx++) {
        const cue = cues[cueIdx];
        if (!cue) continue;
        const batchId = Math.floor(cueIdx / TRANSLATION_BATCH_SIZE);
        if (
          cueNeedsGeneratedTranslation(cue) &&
          (!hasLlmTranslationKey() ||
            (!translationFailedBatches.has(batchId) &&
              !translationInFlight.has(batchId) && !translationQueue.some(batch => batch.id === batchId)))
        ) {
          cuesNeedingTranslation.push(cue);
        }
      }
      entries.push(...buildDubPhraseGroups(block));
    }
    if (cuesNeedingTranslation.length > 0) {
      generateBilingualCuesForDubbing(cuesNeedingTranslation);
    }

    const keepKeys = new Set(entries.map(entry => entry.key));
    dubDesiredCueKeys = keepKeys;
    const retainedKeys = new Set([
      ...keepKeys, activeDubCueKey, loadedDubCueKey, startingDubCueKey, preloadedDubCueKey
    ]);
    for (const block of blocks.slice(Math.max(0, currentBlockIdx - 1), currentBlockIdx)) {
      for (const group of buildDubPhraseGroups(block)) retainedKeys.add(group.key);
    }
    for (const [key, url] of dubAudioUrls) {
      if (!retainedKeys.has(key)) {
        URL.revokeObjectURL(url);
        dubAudioUrls.delete(key);
      }
    }
    const signature = `${currentVideoId}:${currentBlockIdx}:${getActiveAzureVoice()}:${activeCueIdx}`;
    const currentBlock = blocks[currentBlockIdx];
    const hasMissingTargetText = usingSrt && currentBlock &&
      cues.slice(currentBlock.subStartNum - 1, currentBlock.subEndNum).some(cue => !cueTargetText(cue));
    if (signature !== dubPrefetchSignature) {
      dubPrefetchSignature = signature;
      if (hasMissingTargetText) {
        showDubFeedback("The current SRT has cues without target text", true);
      } else if (entries.some(entry => !dubAudioUrls.has(entry.key))) {
        showDubFeedback("Preparing cue audio…");
      }
    }
    dubPrefetchQueue = entries.filter(entry =>
      !dubAudioUrls.has(entry.key) &&
      !dubFailedCueKeys.has(entry.key) &&
      !dubPrefetchInFlight.has(entry.key)
    );
    pumpDubPrefetchQueue();
  }

  function preloadNextDubCue(fromCueIdx) {
    const lastBlock = blocks[Math.min(currentBlockIdx + 1, blocks.length - 1)];
    if (!lastBlock || fromCueIdx < -1) return;
    const groups = blocks.slice(currentBlockIdx, currentBlockIdx + 2).flatMap(buildDubPhraseGroups);
    for (const group of groups) {
      if (group.cueIdx <= fromCueIdx) continue;
      const key = group.key;
      const url = dubAudioUrls.get(key);
      if (!url || key === loadedDubCueKey) continue;
      if (key === preloadedDubCueKey && preloadAudio.src === url) return;

      clearDubPreload();
      const audio = preloadAudio;
      if (typeof audio.addEventListener !== "function" || typeof audio.load !== "function") return;
      preloadedDubCueKey = key;
      preloadPromise = new Promise(resolve => {
        let finished = false;
        let metadataTimeout = null;
        const finish = ready => {
          if (finished) return;
          finished = true;
          clearTimeout(timeout);
          if (metadataTimeout !== null) clearTimeout(metadataTimeout);
          audio.removeEventListener?.("loadedmetadata", onLoaded);
          audio.removeEventListener?.("canplay", onCanPlay);
          audio.removeEventListener?.("error", onError);
          cancelDubPreload = null;
          if (!ready && preloadedDubCueKey === key) preloadedDubCueKey = "";
          resolve(ready);
        };
        const onLoaded = () => {
          if (audio.readyState >= 3) finish(true);
          else if (metadataTimeout === null) {
            metadataTimeout = setTimeout(() => finish(true), 80);
          }
        };
        const onCanPlay = () => {
          if (audio.readyState >= 3) finish(true);
        };
        const onError = () => {
          console.warn("[YT Lang Loop] Could not preload synthesized audio.");
          finish(false);
        };
        const timeout = setTimeout(() => {
          console.warn("[YT Lang Loop] Timed out preloading synthesized audio.");
          finish(false);
        }, 8000);
        cancelDubPreload = () => finish(false);
        audio.addEventListener("loadedmetadata", onLoaded);
        audio.addEventListener("canplay", onCanPlay);
        audio.addEventListener("error", onError);
        try {
          audio.src = url;
          audio.load();
          if (audio.readyState >= 1) onLoaded();
        } catch (error) {
          console.warn("[YT Lang Loop] Could not preload synthesized audio:", error);
          finish(false);
        }
      });
      return;
    }
  }

  async function loadDubAudioSource(url, key) {
    const requestId = dubPlaybackRequest;
    if (!dubAudioUnlocking && preloadedDubCueKey === key && preloadAudio.src === url) {
      const ready = preloadAudio.readyState >= 1 || (preloadPromise && await preloadPromise);
      if (requestId !== dubPlaybackRequest) return;
      if (!dubAudioUnlocking && ready && preloadedDubCueKey === key &&
          preloadAudio.src === url && preloadAudio.readyState >= 1) {
        if (cancelDubPreload) cancelDubPreload();
        const previousAudio = dubAudio;
        dubAudio = preloadAudio;
        preloadAudio = previousAudio;
        preloadedDubCueKey = "";
        preloadPromise = null;
        preloadAudio.pause?.();
        try {
          preloadAudio.currentTime = 0;
        } catch (_) {}
        return;
      }
    }
    const audio = dubAudio;
    if (
      audio.currentSrc === url &&
      audio.readyState >= 1 &&
      Number.isFinite(audio.duration) &&
      audio.duration > 0
    ) {
      return;
    }
    await new Promise((resolve, reject) => {
      let finished = false;
      const cleanup = () => {
        clearTimeout(timeout);
        audio.removeEventListener?.("loadedmetadata", onLoaded);
        audio.removeEventListener?.("error", onError);
        if (cancelDubAudioLoad === cancel) cancelDubAudioLoad = null;
      };
      const finish = error => {
        if (finished) return;
        finished = true;
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const cancel = () => finish();
      const onLoaded = () => finish();
      const onError = () => finish(new Error("Could not load synthesized audio"));
      const timeout = setTimeout(() => {
        finish(new Error("Timed out loading synthesized audio"));
      }, 8000);
      cancelDubAudioLoad = cancel;
      if (typeof audio.addEventListener !== "function" || typeof audio.load !== "function") {
        finish(new Error("Synthesized audio loading is unavailable"));
        return;
      }
      audio.addEventListener("loadedmetadata", onLoaded);
      audio.addEventListener("error", onError);
      try {
        audio.src = url;
        audio.load();
      } catch (error) {
        finish(error);
      }
    });
  }

  function computeDubPlaybackRate(audio, video, cue, group, passSpeed) {
    const block = blocks[currentBlockIdx];
    const lastInBlock = group && group.cueIndices[group.cueIndices.length - 1] === block.subEndNum - 1;
    const cueEnd = lastInBlock ? Math.min(group.end, getEffectiveBlockEnd(block, video)) : (group?.end ?? cue.end);
    const availableVideoSec = Math.max(0, cueEnd - Math.max(cue.start, video.currentTime)) / passSpeed;
    const remainingAudioSec = Math.max(0, audio.duration - audio.currentTime);
    if (ttsSettings.overflowBehavior === "speedup" && availableVideoSec > 0 &&
        remainingAudioSec / passSpeed > availableVideoSec) {
      return Math.min(remainingAudioSec / availableVideoSec, passSpeed * 1.45, 4.0);
    }
    return passSpeed;
  }

  async function startDubCue(cue, key, video) {
    const url = dubAudioUrls.get(key);
    if (!cue || !video || !url || startingDubCueKey === key || loadedDubCueKey === key) return;
    const requestId = ++dubPlaybackRequest;
    if (cancelDubAudioLoad) cancelDubAudioLoad();
    startingDubCueKey = key;

    try {
      await loadDubAudioSource(url, key);
      if (
        requestId !== dubPlaybackRequest ||
        activeDubCueKey !== key ||
        !shouldUseAiDub() ||
        (video.paused && !waitingForDubBuffer) ||
        video.seeking ||
        transitionInProgress ||
        manualSeeking
      ) {
        return;
      }

      const audio = dubAudio;
      const group = activeDubGroup;
      const passSpeed = computePassSpeed(currentPassIdx);
      if (group && group.cueIndices.length > 1 && activeDubCueIdx !== group.cueIndices[0] &&
          Number.isFinite(audio.duration) && audio.duration > 0) {
        audio.currentTime = phraseAudioOffset(group, activeDubCueIdx, video.currentTime, audio.duration);
      }
      audio.playbackRate = computeDubPlaybackRate(audio, video, cue, group, passSpeed);
      keepAudioPipelineWarm();
      applyDubAudioVolume(audio, video);
      finishedDubCueKey = "";
      loadedDubCueKey = key;
      if (typeof audio.play !== "function") throw new Error("Synthesized audio playback is unavailable");
      if (preloadAudio && preloadAudio !== audio) preloadAudio.pause?.();
      await audio.play();
      if (requestId !== dubPlaybackRequest || audio !== dubAudio) {
        audio.pause?.();
        return;
      }
      dubAudioUnlocked = true;
      dubAudioPlayBlocked = false;
      if (dubFeedbackIsError) clearDubFeedback();
      preloadNextDubCue(group ? group.cueIndices[group.cueIndices.length - 1] : activeDubCueIdx);
      if (waitingForDubBuffer) {
        waitingForDubBuffer = false;
        syncLoopTickerState();
        if (dubFeedback === "AI Dub: Buffering cue…") clearDubFeedback();
        if (video.paused) {
          video.play().catch(error => {
            showDubFeedback(error.message || "Could not resume video after buffering", true);
          });
        }
      }
    } catch (error) {
      if (requestId === dubPlaybackRequest) {
        const autoplayBlocked = error?.name === "NotAllowedError";
        dubAudioPlayBlocked = autoplayBlocked;
        if (autoplayBlocked) dubAudioUnlocked = false;
        else dubFailedCueKeys.add(key);
        loadedDubCueKey = "";
        showDubFeedback(autoplayBlocked
          ? "Tap video or Loop to enable dub audio"
          : error.message || "Could not play synthesized audio", true);
        console.error("[YT Lang Loop] AI dub playback failed:", error);
        if (waitingForDubBuffer) {
          waitingForDubBuffer = false;
          syncLoopTickerState();
          if (video.paused) {
            video.play().catch(playError => {
              showDubFeedback(playError.message || "Could not resume video after buffering failed", true);
            });
          }
        }
      }
    } finally {
      if (requestId === dubPlaybackRequest && startingDubCueKey === key) startingDubCueKey = "";
    }
  }

  function findDubCueIndexForTime(timeSec) {
    const block = blocks[currentBlockIdx];
    if (block && activeDubCueIdx < 0) {
      const firstIdx = block.subStartNum - 1;
      const firstCue = cues[firstIdx];
      if (firstCue && timeSec >= firstCue.start - 0.12 && timeSec < firstCue.end) {
        return firstIdx;
      }
    }
    if (block && activeDubPassIdx === currentPassIdx && activeDubCueIdx >= block.subStartNum - 1 &&
        activeDubCueIdx < block.subEndNum) {
      const activeCue = cues[activeDubCueIdx];
      if (activeCue && activeDubCueKey && timeSec < activeCue.start && timeSec >= activeCue.start - 0.08) {
        return activeDubCueIdx;
      }
      const lastIdx = activeDubGroup
        ? activeDubGroup.cueIndices[activeDubGroup.cueIndices.length - 1] : activeDubCueIdx;
      const lastCue = cues[lastIdx];
      const nextIdx = lastIdx + 1;
      const nextCue = nextIdx < block.subEndNum ? cues[nextIdx] : null;
      if (
        nextCue && lastCue && finishedDubCueKey && finishedDubCueKey === activeDubCueKey &&
        nextCue.start - lastCue.end <= 0.25 &&
        timeSec >= nextCue.start - 0.08 && timeSec < nextCue.end
      ) {
        return nextIdx;
      }
    }
    return findCueIndexForTime(timeSec);
  }

  function syncDubPlayback(video) {
    if (!shouldUseAiDub() || transitionInProgress || video.seeking || manualSeeking) {
      if (!waitingForDubEnd && !waitingForDubBuffer) dubAudio.pause?.();
      return;
    }

    if (waitingForDubEnd || waitingForDubBuffer) return;

    const cueIdx = findDubCueIndexForTime(video.currentTime);
    if (cueIdx < 0) {
      return;
    }

    const cue = cues[cueIdx];
    if (cueNeedsGeneratedTranslation(cue)) {
      return;
    }
    const text = cueTargetText(cue);
    if (!text) return;
    const group = activeDubGroup && activeDubPassIdx === currentPassIdx &&
      activeDubGroup.cueIndices.includes(cueIdx)
      ? activeDubGroup
      : buildDubPhraseGroups(blocks[currentBlockIdx]).find(item => item.cueIndices.includes(cueIdx));
    if (!group) return;
    const key = group.key;

    if (key !== activeDubCueKey || currentPassIdx !== activeDubPassIdx) {
      if (!dubAudio.paused && !dubAudio.ended && loadedDubCueKey) return;
      activeDubCueIdx = cueIdx;
      activeDubGroup = group;
      activeDubPassIdx = currentPassIdx;
      activeDubCueKey = key;
      loadedDubCueKey = "";
      startingDubCueKey = "";
      finishedDubCueKey = "";
      if (dubAudioUnlocked) dubAudioPlayBlocked = false;
    }

    if (dubFailedCueKeys.has(key)) return;
    if (finishedDubCueKey === key) return;
    if (dubAudioPlayBlocked && !dubAudioUnlocked) return;
    if (!dubAudioUrls.has(key) || (startingDubCueKey === key && loadedDubCueKey !== key)) {
      if (!video.paused) {
        waitingForDubBuffer = true;
        showDubFeedback("Buffering cue…", false, 0);
        video.pause();
      }
      return;
    }

    if (loadedDubCueKey === key) {
      if (
        !dubAudioPlayBlocked &&
        finishedDubCueKey !== key &&
        startingDubCueKey !== key &&
        dubAudio.paused &&
        !video.paused
      ) {
        const audio = dubAudio;
        const requestId = dubPlaybackRequest;
        keepAudioPipelineWarm();
        applyDubAudioVolume(audio, video);
        if (preloadAudio && preloadAudio !== audio) preloadAudio.pause?.();
        Promise.resolve(audio.play?.()).then(() => {
          if (requestId !== dubPlaybackRequest || audio !== dubAudio || loadedDubCueKey !== key) {
            if (audio !== dubAudio || !loadedDubCueKey || requestId !== dubPlaybackRequest) {
              audio.pause?.();
            }
            return;
          }
          dubAudioUnlocked = true;
          dubAudioPlayBlocked = false;
          if (dubFeedbackIsError) clearDubFeedback();
        }).catch(error => {
          if (requestId !== dubPlaybackRequest || audio !== dubAudio || loadedDubCueKey !== key) return;
          dubAudioPlayBlocked = true;
          const autoplayBlocked = error?.name === "NotAllowedError";
          if (autoplayBlocked) dubAudioUnlocked = false;
          showDubFeedback(autoplayBlocked
            ? "Tap video or Loop to enable dub audio"
            : error.message || "Could not resume synthesized audio", true);
        });
      }
      return;
    }
    startDubCue(cue, key, video);
  }

  function onDubAudioEnded(event) {
    if (event.currentTarget !== dubAudio || !loadedDubCueKey) return;
    finishedDubCueKey = activeDubCueKey;
    loadedDubCueKey = "";
    startingDubCueKey = "";
    dubAudioPlayBlocked = false;
    if (waitingForDubEnd) {
      const pending = pendingBlockTransition && blocks[currentBlockIdx]
        ? getNextBoundaryTransition(blocks[currentBlockIdx]) : pendingBlockTransition;
      if (pending) {
        pendingBlockTransition = null;
        if (pending.finish) {
          waitingForDubEnd = false;
          loopActive = false;
          currentPassIdx = getFirstEnabledPassIdx();
          setDubMuteActive(false, getVideoElement(), null, false);
          const video = getVideoElement();
          if (video) {
            video.playbackRate = 1.0;
            if (video.paused) {
              video.play().catch(error => {
                showDubFeedback(error.message || "Could not resume video after the final dub", true);
              });
            }
          }
          syncLoopTickerState();
          updateHud();
          return;
        }
        runTransition(pending.nextBlockIdx, pending.nextPassIdx, pending.seekTarget);
        return;
      }
      waitingForDubEnd = false;
      syncLoopTickerState();
      const video = getVideoElement();
      if (video) {
        const nextIdx = activeDubGroup
          ? activeDubGroup.cueIndices[activeDubGroup.cueIndices.length - 1] + 1 : activeDubCueIdx + 1;
        const nextCue = nextIdx < (blocks[currentBlockIdx]?.subEndNum || 0) ? cues[nextIdx] : null;
        const syncNext = nextCue && Math.abs(nextCue.start - video.currentTime) <= 0.15;
        const requestId = dubPlaybackRequest;
        Promise.resolve(video.play?.()).then(() => {
          if (syncNext && requestId === dubPlaybackRequest && getVideoElement() === video && !video.paused) {
            syncDubPlayback(video);
          }
        }).catch(error => {
          showDubFeedback(error.message || "Could not resume video after the dub", true);
        });
      }
      return;
    }

    const video = getVideoElement();
    if (video && !video.paused && shouldUseAiDub()) {
      syncDubPlayback(video);
    }
  }

  dubAudio.addEventListener?.("ended", onDubAudioEnded);
  preloadAudio.addEventListener?.("ended", onDubAudioEnded);

  async function applyPassSettings(passIdx, userMutedOverride = null) {
    const video = getVideoElement();
    if (!video || !settings.enabled) {
      passSettingsRequestId += 1;
      currentPassResult = null;
      setDubMuteActive(false, video);
      return null;
    }

    const requestId = ++passSettingsRequestId;
    const cfg = getPassConfig(passIdx);
    if (loopActive) video.playbackRate = cfg.speed;

    const customOverlay = hasCustomOverlaySubs();
    const subMode = cfg.subMode === "both" && !customOverlay ? "target" : cfg.subMode;
    const subLang = subMode === "source" ? settings.sourceLang : settings.targetLang;
    const caps = resolvedAiCapabilities();
    const aiDubAudio = willAiDubHandlePass(passIdx, caps);
    if (!dubMuteActive && !transitionMutingVideo && userMutedOverride === null) {
      videoMutedBeforeDub = video.muted;
    }
    const pendingAiDubCheck =
      cfg.audioMode === "target" &&
      ttsSettings.dubMode !== "off" &&
      Boolean(String(ttsSettings.azureKey || "").trim()) &&
      !shouldOverrideNativeDub() &&
      !caps;
    const unmutePlayer = !aiDubAudio && !pendingAiDubCheck &&
      !(userMutedOverride ?? videoMutedBeforeDub);
    const passConfig = {
      videoId: currentVideoId,
      audioLang: aiDubAudio
        ? (lastAppliedPassConfig?.videoId === currentVideoId
          ? lastAppliedPassConfig.audioLang : settings.sourceLang)
        : cfg.audioLang,
      subMode: customOverlay ? "__custom__" : subMode,
      subLang: customOverlay ? "__custom__" : subLang,
      useCustomSubs: customOverlay
    };
    if (
      passRequestsInFlight === 0 &&
      lastKnownCaps?.videoId === currentVideoId &&
      lastAppliedPassResult &&
      lastAppliedPassConfig &&
      !(dubMuteActive && unmutePlayer) &&
      Object.keys(passConfig).every(key => passConfig[key] === lastAppliedPassConfig[key])
    ) {
      currentPassResult = lastAppliedPassResult;
      syncDubActivation(currentPassResult, userMutedOverride);
      updateHud(currentPassResult.caps, currentPassResult.audioRes, currentPassResult.subRes);
      return {
        ...currentPassResult,
        audioRes: { ...currentPassResult.audioRes, unchanged: true }
      };
    }

    currentPassResult = null;
    lastAppliedPassConfig = null;
    updateHud();
    if (cfg.audioMode !== "target" && dubMuteActive) {
      setDubMuteActive(false, video, userMutedOverride, false);
    }
    const revision = passConfigRevision;
    passRequestsInFlight++;
    let res;
    try {
      res = await sendToPage("APPLY_PASS", {
        audioLang: passConfig.audioLang,
        subMode,
        subLang,
        useCustomSubs: passConfig.useCustomSubs,
        targetLang: settings.targetLang,
        sourceLang: settings.sourceLang,
        unmutePlayer
      });
    } finally {
      passRequestsInFlight--;
    }

    if (requestId !== passSettingsRequestId || passIdx !== currentPassIdx) {
      lastAppliedPassConfig = null;
      if (passConfig.videoId === currentVideoId) lastPlayerAudio = null;
      return res;
    }
    const passCaps = res?.caps;
    const capsValid = passCaps?.ready !== false &&
      Number.isInteger(passCaps?.audioTrackCount) && typeof passCaps?.hasTargetAudio === "boolean";
    const unverified = !(verifiedCaps?.videoId === currentVideoId &&
      verifiedCaps.sourceLang === settings.sourceLang &&
      verifiedCaps.targetLang === settings.targetLang);
    if (capsValid && (passCaps.audioTrackCount > 1 || (unverified && passCaps.ready === true))) {
      verifiedCaps = {
        videoId: currentVideoId, sourceLang: settings.sourceLang,
        targetLang: settings.targetLang, caps: res.caps
      };
      capsRetryAfter = 0;
    } else if (res?.caps && resolvedAiCapabilities()) {
      res = { ...res, caps: resolvedAiCapabilities() };
    }
    currentPassResult = res;
    if (res?.caps) {
      lastKnownCaps = { videoId: currentVideoId, caps: res.caps };
      if (res.audioRes) {
        lastPlayerAudio = { videoId: currentVideoId, audioLang: passConfig.audioLang };
      }
      const audioReason = res.audioRes?.reason || "";
      const stableAudioResult = res.caps.audioTrackCount > 1 &&
        (res.audioRes?.ok || audioReason.startsWith("No audio track found for "));
      if (revision === passConfigRevision && stableAudioResult && res.subRes?.ok) {
        lastAppliedPassConfig = passConfig;
        lastAppliedPassResult = res;
      }
    }
    syncDubActivation(res, userMutedOverride);
    scheduleTranslationBatches();
    updateHud(res?.caps, res?.audioRes, res?.subRes);
    return res;
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function seekAndWait(targetSeconds) {
    return new Promise((resolve) => {
      const video = getVideoElement();
      if (!video) {
        resolve();
        return;
      }

      const target = Math.max(0, targetSeconds);
      let done = false;
      let timer = null;

      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.removeEventListener("seeked", onSeeked);
        resolve();
      };

      const onSeeked = () => {
        if (Math.abs(video.currentTime - target) < 1.5) {
          finish();
        }
      };

      programmaticSeekTarget = target;
      video.addEventListener("seeked", onSeeked);
      timer = setTimeout(finish, 2500);
      video.currentTime = target;
    });
  }

  async function runTransition(nextBlockIdx, nextPassIdx, seekTarget, forceResume = false) {
    if (transitionInProgress) return;
    const video = getVideoElement();
    const shouldResumeAfterTransition = Boolean(
      video && (forceResume || waitingForDubEnd || waitingForDubBuffer || !video.paused)
    );
    transitionInProgress = true;
    const userMuted = video
      ? dubMuteActive
        ? videoMutedBeforeDub
        : video.muted
      : false;
    if (video && !video.paused && seekTarget !== null) video.pause?.();
    stopDubPlayback(false);

    try {
      const blockChanged = nextBlockIdx !== currentBlockIdx;
      currentBlockIdx = nextBlockIdx;
      currentPassIdx = nextPassIdx;
      currentPassResult = null;
      seekedPastBlockEnd = seekTarget !== null && isTimeInBlockGap(nextBlockIdx, seekTarget);
      updateHud();
      renderCustomSubtitle();
      scheduleTranslationBatches();
      ensureDubPrefetchForCurrentBlock();

      transitionMutingVideo = true;
      if (video) video.muted = true;
      const blk = blocks[currentBlockIdx];
      if (blk && getPassConfig(currentPassIdx).audioMode === "target" && shouldPrefetchAiDub()) {
        preloadNextDubCue(blk.subStartNum - 2);
      }
      const target = seekTarget === null ? null : Math.max(0, seekTarget);
      const seekPromise = target === null ? null : seekAndWait(target);
      if (seekPromise) renderCustomSubtitle();
      if (blockChanged && settings.enabled && loopActive) notifyTranscriptUpdated();
      if (seekPromise) await seekPromise;

      const res = isPassEnabled(currentPassIdx)
        ? await applyPassSettings(currentPassIdx, userMuted) : null;

      if (target !== null && res?.audioRes?.ok && !res.audioRes.unchanged) {
        await wait(350);
        if (video && Math.abs(video.currentTime - target) > 0.25) {
          await seekAndWait(target);
        }
      }
    } finally {
      if (dubMuteActive && !shouldUseAiDub()) {
        setDubMuteActive(false, video, userMuted, false);
      }
      if (video) video.muted = shouldUseAiDub() ? true : userMuted;
      transitionMutingVideo = false;
      programmaticSeekTarget = null;
      ignoreManualSeekUntil = Date.now() + 2200;
      lastProgrammaticSeekTo = seekTarget === null ? (video ? video.currentTime : null) : Math.max(0, seekTarget);
      lastPostTransitionTime = video ? video.currentTime : lastProgrammaticSeekTo;
      lastTickTime = video ? video.currentTime : null;
      manualSeeking = false;
      transitionInProgress = false;
      const needsEnabledPass = settings.enabled && loopActive && blocks[currentBlockIdx] &&
        !isPassEnabled(currentPassIdx);
      if (needsEnabledPass) {
        const nextIdx = getNextEnabledPassIdx(currentPassIdx);
        runTransition(currentBlockIdx, nextIdx >= 0 ? nextIdx : getFirstEnabledPassIdx(),
          blocks[currentBlockIdx].start, shouldResumeAfterTransition);
      }
      ensureDubPrefetchForCurrentBlock();
      updateHud();
      renderCustomSubtitle();
      if (!needsEnabledPass && shouldResumeAfterTransition && video?.paused) {
        const requestId = passSettingsRequestId;
        const playPromise = video.play();
        if (shouldUseAiDub()) syncDubPlayback(video);
        Promise.resolve(playPromise).then(() => {
          if (requestId === passSettingsRequestId && getVideoElement() === video) {
            if (dubMuteActive) {
              video.muted = true;
            } else if (!userMuted && video.muted) {
              video.muted = false;
            }
            if (!video.paused && !startingDubCueKey && !loadedDubCueKey && shouldUseAiDub()) {
              syncDubPlayback(video);
            }
          }
        }).catch(error => {
          if (requestId === passSettingsRequestId && getVideoElement() === video) {
            dubAudio.pause?.();
          }
          showDubFeedback(error.message || "Could not resume video after transition", true);
        });
      }
    }
  }

  function seekVideoTo(seconds) {
    const video = getVideoElement();
    if (!video) return false;
    const target = Math.max(0, seconds);
    if (!video.seeking && Math.abs(video.currentTime - target) < 0.05) return false;
    programmaticSeekTarget = target;
    video.currentTime = target;
    return true;
  }

  function isWithinProgrammaticSeekGrace(timeSec) {
    if (Date.now() >= ignoreManualSeekUntil) return false;
    return (lastProgrammaticSeekTo !== null && Math.abs(timeSec - lastProgrammaticSeekTo) < 1.8) ||
      (lastPostTransitionTime !== null && Math.abs(timeSec - lastPostTransitionTime) < 1.5);
  }

  function findBlockIndexForTime(timeSec) {
    if (blocks.length === 0) return 0;
    for (let i = 0; i < blocks.length; i++) {
      if (i + 1 < blocks.length && timeSec >= blocks[i + 1].start) {
        continue;
      }
      if (timeSec <= blocks[i].end) {
        return i;
      }
      if (i + 1 < blocks.length && timeSec < blocks[i + 1].start) {
        return i;
      }
    }
    return blocks.length - 1;
  }

  function isTimeInBlockGap(blockIdx, timeSec) {
    const blk = blocks[blockIdx];
    const nextBlk = blocks[blockIdx + 1];
    return Boolean(blk && nextBlk && timeSec > blk.end && timeSec < nextBlk.start);
  }

  function syncStateForManualSeek(timeSec, { applySettings = false } = {}) {
    if (!settings.enabled || !loopActive || blocks.length === 0) return;
    const nextBlockIdx = findBlockIndexForTime(timeSec);
    const blockChanged = nextBlockIdx !== currentBlockIdx;
    if (blockChanged) {
      currentBlockIdx = nextBlockIdx;
      currentPassIdx = getFirstEnabledPassIdx();
      currentPassResult = null;
    }
    seekedPastBlockEnd = isTimeInBlockGap(currentBlockIdx, timeSec);
    scheduleTranslationBatches();
    updateHud();
    renderCustomSubtitle();
    if (blockChanged) notifyTranscriptUpdated();
    if (applySettings) applyPassSettings(currentPassIdx);
  }

  function findBlockIndexForCueIndex(cueIdx) {
    for (let i = 0; i < blocks.length; i++) {
      if (cueIdx >= blocks[i].subStartNum - 1 && cueIdx < blocks[i].subEndNum) {
        return i;
      }
    }
    return findBlockIndexForTime(cues[cueIdx]?.start ?? 0);
  }

  function findCueIndexForTime(timeSec) {
    let low = 0;
    let high = cues.length - 1;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const cue = cues[mid];
      if (timeSec < cue.start) {
        high = mid - 1;
      } else if (timeSec >= cue.end) {
        low = mid + 1;
      } else {
        return mid;
      }
    }
    return -1;
  }

  function stepCue(delta) {
    if (cues.length === 0) return;
    const now = getVideoElement()?.currentTime ?? 0;
    const idx = findCueIndexForTime(now);
    let targetIdx;
    if (idx >= 0) {
      targetIdx = clampNumber(idx + delta, 0, cues.length - 1, 0);
    } else if (delta > 0) {
      let found = -1;
      for (let i = 0; i < cues.length; i++) {
        if (cues[i].start > now) {
          found = i;
          break;
        }
      }
      targetIdx = found >= 0 ? found : cues.length - 1;
    } else {
      let found = -1;
      for (let i = cues.length - 1; i >= 0; i--) {
        if (cues[i].start < now - 0.1) {
          found = i;
          break;
        }
      }
      targetIdx = found >= 0 ? found : 0;
    }
    const targetCue = cues[targetIdx];
    const targetBlockIdx = findBlockIndexForCueIndex(targetIdx);
    const nextPassIdx = targetBlockIdx === currentBlockIdx ? currentPassIdx : getFirstEnabledPassIdx();
    runTransition(targetBlockIdx, nextPassIdx, targetCue.start);
    scheduleTranslationBatches();
  }

  function stepPass(delta) {
    if (blocks.length === 0) return;
    let nextBlockIdx = currentBlockIdx;
    let nextPassIdx = currentPassIdx;
    if (delta > 0) {
      const next = getNextEnabledPassIdx(currentPassIdx);
      if (next >= 0) {
        nextPassIdx = next;
      } else if (currentBlockIdx < blocks.length - 1) {
        nextBlockIdx++;
        nextPassIdx = getFirstEnabledPassIdx();
      } else {
        nextPassIdx = getLastEnabledPassIdx();
      }
    } else if (delta < 0) {
      const previous = getPrevEnabledPassIdx(currentPassIdx);
      if (previous >= 0) {
        nextPassIdx = previous;
      } else if (currentBlockIdx > 0) {
        nextBlockIdx--;
        nextPassIdx = getLastEnabledPassIdx();
      } else {
        nextPassIdx = getFirstEnabledPassIdx();
      }
    }
    runTransition(nextBlockIdx, nextPassIdx, blocks[nextBlockIdx].start);
    scheduleTranslationBatches();
  }

  function buildTranscriptPayload() {
    return {
      ok: true,
      videoId: currentVideoId,
      title: videoMetadata.title || "",
      channel: videoMetadata.channel || "",
      sourceLang: settings.sourceLang,
      targetLang: settings.targetLang,
      subtitlesPerLoop: settings.subtitlesPerLoop || 5,
      currentBlockIdx,
      translationError,
      translationNotice,
      captionLoadError,
      dubError: dubFeedbackIsError ? dubFeedback : "",
      activeCueIdx: findCueIndexForTime(getVideoElement()?.currentTime ?? -1),
      translatedCount: cues.filter(cue =>
        Boolean(cueTargetText(cue))
      ).length,
      cues: cues.map((cue, index) => ({
        index,
        start: cue.start,
        end: cue.end,
        sourceText: typeof cue.sourceText === "string" && !cue.sourceText.trim()
          ? cue.sourceText : cleanCaptionText(cue.sourceText || "", settings.sourceLang),
        targetText: typeof cue.targetText === "string" && !cue.targetText.trim()
          ? cue.targetText : cueTargetText(cue)
      }))
    };
  }

  function notifyTranscriptUpdated() {
    browser.runtime.sendMessage({ type: "YTLL_TRANSCRIPT_UPDATED", ...buildTranscriptPayload() })
      .catch(() => {});
  }

  function rebuildBlocksAndSync() {
    seekedPastBlockEnd = false;
    stopDubPlayback();
    clearDubAudioUrls();
    translationGeneration += 1;
    clearTranslationRetries();
    translationFailedBatches.clear();
    translationError = "";
    translationQueue = [];
    translationInFlight.clear();
    blocks = buildBlocks(cues, settings.subtitlesPerLoop || 5);
    const video = getVideoElement();
    const curTime = video ? video.currentTime : 0;
    currentBlockIdx = findBlockIndexForTime(curTime);
    currentPassIdx = getFirstEnabledPassIdx();
    notifyTranscriptUpdated();
    if (settings.enabled && loopActive && blocks.length > 0) {
      applyPassSettings(currentPassIdx);
    }
    updateHud();
    renderCustomSubtitle();
    if (settings.enabled && !usingSrt && hasLlmTranslationKey()) {
      scheduleTranslationBatches();
    }
  }

  function hasCustomOverlaySubs() {
    return usingSrt || cues.length > 0;
  }

  function activeSubtitleCueIndex(video) {
    if (!video) return -1;
    let cueIdx = findCueIndexForTime(video.currentTime);
    if (shouldUseAiDub() && activeDubGroup?.cueIndices.length > 1 &&
        !dubAudio.paused && !dubAudio.ended && Number.isFinite(dubAudio.duration) && dubAudio.duration > 0) {
      cueIdx = phraseCueAtAudioTime(activeDubGroup, dubAudio);
    }
    return cueIdx;
  }

  function formatCueForCopy(cue) {
    return [cue?.targetText, cue?.sourceText]
      .filter(line => typeof line === "string" && line.trim())
      .map(line => line.trim())
      .join("\n");
  }

  function findCopyCueIndex(video) {
    if (!video || cues.length === 0) return -1;
    const activeIdx = activeSubtitleCueIndex(video);
    if (activeIdx >= 0) return activeIdx;
    const now = video.currentTime;
    for (let i = cues.length - 1; i >= 0; i--) {
      if (cues[i].end <= now) {
        return now - cues[i].end <= 2.5 ? i : -1;
      }
    }
    return -1;
  }

  async function copySubtitleText(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
    } catch (error) {
      console.warn("[YT Lang Loop] Clipboard API unavailable; trying the document clipboard:", error);
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.cssText = "position:fixed;left:-9999px;top:0";
    const previousFocus = document.activeElement;
    (document.body || document.documentElement).appendChild(textarea);
    try {
      textarea.select();
      if (!document.execCommand("copy")) throw new Error("Clipboard copy was rejected.");
    } finally {
      textarea.remove();
      try {
        previousFocus?.focus?.();
      } catch (error) {
        console.warn("[YT Lang Loop] Could not restore focus after copying:", error);
      }
    }
  }

  function renderCustomSubtitle() {
    if (!hud.subtitleOverlay) return;

    const overlay = hud.subtitleOverlay;
    overlay.style?.setProperty?.("--ytll-sub-scale",
      String(clampNumber(Number(settings.subtitleScale), 0.5, 1.5, 1)));
    if (overlay.style) {
      overlay.style.bottom = `${subtitleDrag?.value ??
        clampNumber(Number(settings.mobileSubtitleBottomPct), 4, 82, 12)}%`;
    }
    const video = getVideoElement();
    const subMode = getPassConfig(currentPassIdx).subMode;
    const targetLine = hud.subtitleTargetLine;
    const sourceLine = hud.subtitleSourceLine;
    targetLine.dir = isRtlLang(settings.targetLang) ? "rtl" : "ltr";
    sourceLine.dir = isRtlLang(settings.sourceLang) ? "rtl" : "ltr";
    if (!hasCustomOverlaySubs() || !settings.enabled || !video || subMode === "off") {
      targetLine.hidden = true;
      sourceLine.hidden = true;
      overlay.hidden = true;
      return;
    }

    const cueIdx = activeSubtitleCueIndex(video);
    const segment = cueIdx >= 0 ? cues[cueIdx] : null;
    const targetText = segment && (subMode === "target" || subMode === "both")
      ? normalizeArabicFathatayn(segment.targetText)
      : "";
    const sourceText = segment && (subMode === "source" || subMode === "both")
      ? normalizeArabicFathatayn(segment.sourceText)
      : "";
    targetLine.textContent = targetText;
    sourceLine.textContent = sourceText;
    targetLine.hidden = !targetText;
    sourceLine.hidden = !sourceText;
    overlay.hidden = !targetText && !sourceText;
  }

  function setHudStatus(message) {
    if (!hud.root) ensureHudMounted();
    if (hud.statusText) hud.statusText.textContent = message;
  }

  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(String(reader.result || "")), { once: true });
      reader.addEventListener(
        "error",
        () => reject(reader.error || new Error("Could not read the selected file")),
        { once: true }
      );
      reader.readAsText(file);
    });
  }

  async function handleSrtFile(file, videoId) {
    captionGenerationRequest++;
    try {
      const rawText = await readFileAsText(file);
      const segments = parseSrt(rawText);
      if (segments.length === 0) {
        throw new Error("No valid dual-language SRT cues were found");
      }

      await browser.storage.local.set({
        [`srt_${videoId}`]: segments,
        [`srtRaw_${videoId}`]: rawText
      });
      if (getVideoIdFromUrl() !== videoId) {
        setHudStatus(`SRT saved for video ${videoId}`);
        return;
      }

      currentVideoId = videoId;
      usingSrt = true;
      srtRawText = rawText;
      resetTranslationState();
      usingGeneratedSrt = false;
      videoCacheSource = "none";
      videoCacheSavedAt = null;
      captionLoadError = "";
      generatedCueAttemptVideoId = "";
      cues = segments;
      rebuildBlocksAndSync();
      updateHud();
    } catch (err) {
      console.error("[YT Lang Loop] Failed to load SRT:", err);
      setHudStatus(`SRT load failed: ${err.message}`);
    }
  }

  function reprocessManualSrt(prevSource, prevTarget) {
    let next = null;
    if (srtRawText) {
      const parsed = parseSrt(srtRawText);
      if (parsed.length > 0) next = parsed;
    } else if (settings.sourceLang === prevTarget && settings.targetLang === prevSource) {
      next = cues.map(cue => ({ ...cue, sourceText: cue.targetText, targetText: cue.sourceText }));
    }
    if (!next) return;
    cues = next;
    if (currentVideoId) {
      Promise.resolve(browser.storage.local.set?.({ [`srt_${currentVideoId}`]: next })).catch(err =>
        console.error("[YT Lang Loop] Failed to save re-parsed SRT:", err));
    }
    rebuildBlocksAndSync();
  }

  async function clearSrtForCurrentVideo() {
    const videoId = getVideoIdFromUrl();
    if (!videoId) return;
    captionGenerationRequest++;
    passSettingsRequestId++;
    setDubMuteActive(false, getVideoElement());

    try {
      await browser.storage.local.remove([`srt_${videoId}`, `srtRaw_${videoId}`]);
      if (getVideoIdFromUrl() !== videoId) return;
      usingSrt = false;
      srtRawText = "";
      resetTranslationState();
      usingGeneratedSrt = false;
      captionLoadError = "";
      generatedCueAttemptVideoId = "";
      cues = [];
      blocks = [];
      await initForCurrentVideo();
    } catch (err) {
      console.error("[YT Lang Loop] Failed to clear SRT:", err);
      setHudStatus(`SRT clear failed: ${err.message}`);
    }
  }

  function retryTranslation() {
    resetTranslationState();
    notifyTranscriptUpdated();
    updateHud();
    scheduleTranslationBatches();
  }

  function retryDub() {
    dubFailedCueKeys.clear();
    dubPrefetchSignature = "";
    clearDubFeedback();
    ensureDubPrefetchForCurrentBlock();
  }

  function removeStaleElements(selector, keep) {
    for (const element of document.querySelectorAll?.(selector) || []) {
      if (element === keep) continue;
      if (typeof element.remove === "function") element.remove();
      else element.parentElement?.removeChild?.(element);
    }
  }

  function ensureAlertMounted(player) {
    removeStaleElements("#yt-lang-loop-alert", alertBanner?.root);
    const alertParent = isMobileLayout() ? document.documentElement : player;
    if (alertBanner?.root.isConnected) {
      if (alertBanner.root.parentElement !== alertParent) alertParent.appendChild(alertBanner.root);
      return;
    }
    const root = document.createElement("div");
    root.id = "yt-lang-loop-alert";
    root.hidden = true;
    root.setAttribute("role", "status");
    root.setAttribute("aria-live", "polite");
    for (const type of ["pointerdown", "mousedown", "touchstart", "touchend", "click"]) {
      root.addEventListener(type, event => event.stopPropagation());
    }
    const text = document.createElement("span");
    text.className = "ytll-alert-text";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "Retry";
    retry.addEventListener("click", event => {
      event.stopPropagation();
      if (alertBanner.action === "translation") retryTranslation();
      else if (alertBanner.action === "dub") retryDub();
    });
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "×";
    dismiss.setAttribute("aria-label", "Dismiss message");
    dismiss.addEventListener("click", event => {
      event.stopPropagation();
      dismissedAlertKey = lastAlertKey;
      root.hidden = true;
    });
    root.appendChild(text);
    root.appendChild(retry);
    root.appendChild(dismiss);
    alertParent.appendChild(root);
    alertBanner = { root, text, retry, action: "" };
  }

  function renderPlayerAlert() {
    if (!alertBanner) return;
    const action = translationError ? "translation" : captionLoadError ? "caption" :
      dubFeedbackIsError ? "dub" : translationNotice ? "notice" : "";
    const message = translationError || captionLoadError ||
      (dubFeedbackIsError ? dubFeedback : translationNotice);
    const key = action ? `${action}:${message}` : "";
    if (key !== lastAlertKey) {
      dismissedAlertKey = "";
      lastAlertKey = key;
    }
    alertBanner.action = action;
    alertBanner.text.textContent = message;
    alertBanner.retry.hidden = action !== "translation" && action !== "dub";
    alertBanner.root.classList.toggle("ytll-alert-notice", action === "notice");
    alertBanner.root.hidden = !settings.enabled || !currentVideoId || !key || dismissedAlertKey === key;
  }

  function bindMobileVerticalDrag(element, start, move, finish, options = {}) {
    const { mobileOnly = true } = options;
    const pointerEvents = typeof window.PointerEvent === "function";
    let active = null;
    const findTouch = (touches, id) => Array.from(touches || []).find(touch => touch.identifier === id);
    element.addEventListener(pointerEvents ? "pointerdown" : "touchstart", event => {
      if ((mobileOnly && !isMobileLayout()) || active || event.isPrimary === false ||
          (event.button !== undefined && event.button !== 0)) return;
      const point = pointerEvents ? event : event.changedTouches?.[0];
      if (!point || !Number.isFinite(point.clientY)) return;
      active = { id: pointerEvents ? event.pointerId : point.identifier };
      start(point.clientY, event);
      if (pointerEvents) element.setPointerCapture?.(event.pointerId);
    }, { passive: false });
    element.addEventListener(pointerEvents ? "pointermove" : "touchmove", event => {
      if (!active) return;
      const point = pointerEvents
        ? (event.pointerId === active.id ? event : null)
        : findTouch(event.touches, active.id);
      if (point && Number.isFinite(point.clientY)) move(point.clientY, event);
    }, { passive: false });
    const end = event => {
      if (!active) return;
      const point = pointerEvents
        ? (event.pointerId === active.id ? event : null)
        : findTouch(event.changedTouches, active.id);
      if (!point) return;
      active = null;
      finish(event);
    };
    element.addEventListener(pointerEvents ? "pointerup" : "touchend", end, { passive: false });
    element.addEventListener(pointerEvents ? "pointercancel" : "touchcancel", end, { passive: false });
  }

  function saveHudSettings() {
    return browser.storage.local.set({ settings }).then(() => true).catch(error => {
      console.error("[YT Lang Loop] Failed to save HUD settings:", error);
      showDubFeedback(`Could not save HUD settings: ${error.message}`, true);
      return false;
    });
  }

  function adjustCurrentPassSpeed(delta) {
    if (!settings.enabled) return;
    const nextSpeed = Math.round(
      clampNumber(computePassSpeed(currentPassIdx) + delta, 0.25, 4.0, 1.0) * 100
    ) / 100;
    if (!Array.isArray(settings.playbacks)) settings.playbacks = [];
    if (!settings.playbacks[currentPassIdx]) {
      settings.playbacks[currentPassIdx] = { audio: "target", subtitles: "target", speed: nextSpeed };
    } else {
      settings.playbacks[currentPassIdx].speed = nextSpeed;
    }
    if (loopActive) {
      const video = getVideoElement();
      if (video) {
        video.playbackRate = getDesiredVideoPlaybackRate(video.currentTime);
        const cue = cues[activeDubCueIdx];
        if (cue && shouldUseAiDub() && loadedDubCueKey && !dubAudio.paused && !dubAudio.ended) {
          dubAudio.playbackRate = computeDubPlaybackRate(dubAudio, video, cue, activeDubGroup, nextSpeed);
        }
      }
    }
    updateHud(currentPassResult?.caps, currentPassResult?.audioRes, currentPassResult?.subRes);
    saveHudSettings();
  }

  async function swapHudLanguages() {
    const prevTarget = settings.targetLang;
    const prevSource = settings.sourceLang;
    const prevPlaybacks = settings.playbacks;
    const previousVoice = getActiveAzureVoice();
    [settings.targetLang, settings.sourceLang] = [settings.sourceLang, settings.targetLang];
    const flip = value => value === "target" ? "source" : value === "source" ? "target" : value;
    if (Array.isArray(settings.playbacks)) {
      settings.playbacks = settings.playbacks.map(pb => ({
        ...pb, audio: flip(pb.audio), subtitles: flip(pb.subtitles)
      }));
    }
    activeVideoDubVoice = "";
    if (previousVoice !== getActiveAzureVoice()) {
      stopDubPlayback();
      clearDubAudioUrls();
    }
    lastAppliedPassConfig = null;
    passConfigRevision++;
    passSettingsRequestId++;
    resetTranslationState();
    notifyTranscriptUpdated();
    currentPassResult = null;
    lastKnownCaps = null;
    verifiedCaps = null;
    capsRequest = null;
    capsRetryAfter = 0;
    if (!usingSrt || usingGeneratedSrt) captionGenerationRequest++;
    updateHud();
    if (!await saveHudSettings()) {
      settings.targetLang = prevTarget;
      settings.sourceLang = prevSource;
      settings.playbacks = prevPlaybacks;
      notifyTranscriptUpdated();
      updateHud();
      if (settings.enabled && loopActive && blocks.length > 0) applyPassSettings(currentPassIdx);
      if (settings.enabled && !usingSrt) {
        if (cues.length === 0) {
          const saveError = dubFeedback;
          await initForCurrentVideo({ skipLanguageLoad: true });
          showDubFeedback(saveError.replace(/^AI Dub: /, ""), true);
        } else if (hasLlmTranslationKey()) {
          scheduleTranslationBatches();
        } else if (cues.some(cueNeedsGeneratedTranslation)) {
          generateBilingualCuesForDubbing(cues);
        }
      }
      return;
    }

    if (usingSrt && !usingGeneratedSrt) {
      reprocessManualSrt(prevSource, prevTarget);
      notifyTranscriptUpdated();
    } else {
      generatedCueAttemptVideoId = "";
      usingSrt = false;
      usingGeneratedSrt = false;
      cues = [];
      blocks = [];
      if (!settings.enabled) {
        const video = getVideoElement();
        setDubMuteActive(false, video);
        waitingForDubEnd = false;
        if (video) video.playbackRate = 1.0;
        notifyTranscriptUpdated();
      } else {
        await initForCurrentVideo({ skipLanguageLoad: true });
      }
    }
    updateHud();
  }

  function saveMobilePosition(key, value) {
    const rounded = Math.round(value * 10) / 10;
    if (settings[key] === rounded) return;
    settings[key] = rounded;
    saveHudSettings();
  }

  function applyMobileTabPosition(root) {
    if (!root?.style) return;
    if (isMobileLayout()) {
      const position = tabDrag?.value ?? clampNumber(Number(settings.mobileTabTopPct), 12, 88, 50);
      root.style.top = `${position}%`;
      root.style.setProperty("--ytll-mobile-top", `${position}vh`);
    } else {
      root.style.removeProperty?.("top");
      root.style.removeProperty?.("--ytll-mobile-top");
    }
  }

  function applyHudMinimized(root, button) {
    const minimized = Boolean(settings.hudMinimized);
    root.classList.toggle("ytll-minimized", minimized);
    button.textContent = minimized ? "+" : "−";
    button.title = minimized ? "Expand loop controls" : "Minimize loop controls";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-expanded", String(!minimized));
  }

  function createSvgIcon(paths, viewBox = "0 0 24 24") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [name, value] of Object.entries({
      viewBox, width: "18", height: "18", "aria-hidden": "true", fill: "none",
      stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round",
      "stroke-linejoin": "round"
    })) svg.setAttribute(name, value);
    for (const d of paths) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    }
    return svg;
  }

  function setHudButtonIcon(button, paths, label, iconAfter = false) {
    if (!iconAfter || label === undefined) button.appendChild(createSvgIcon(paths));
    if (label !== undefined) {
      const span = document.createElement("span");
      span.className = "ytll-btn-label";
      span.textContent = label;
      button.appendChild(span);
      if (iconAfter) button.appendChild(createSvgIcon(paths));
    }
    button.setAttribute("aria-label", button.title);
  }

  function arrangeHudForLayout(mobile) {
    if (mobile) {
      hud.mobilePopover.insertBefore(hud.info, hud.mobileSecondary);
      for (const button of [hud.prevPassBtn, hud.nextPassBtn, hud.swapLangsBtn,
        hud.loadSrtBtn, hud.clearSrtBtn, hud.settingsBtn]) hud.mobileSecondary.appendChild(button);
      for (const element of [hud.prevCueBtn, hud.prevBtn, hud.nextBtn, hud.copyBtn, hud.speedIncBtn,
        hud.speedReadout, hud.speedDecBtn, hud.mobileMoreBtn]) hud.actions.appendChild(element);
    } else {
      hud.root.insertBefore(hud.info, hud.actions);
      for (const element of [hud.prevBtn, hud.nextBtn, hud.prevCueBtn, hud.prevPassBtn,
        hud.nextPassBtn, hud.speedDecBtn, hud.speedIncBtn, hud.speedReadout, hud.copyBtn,
        hud.loadSrtBtn, hud.clearSrtBtn, hud.swapLangsBtn, hud.settingsBtn, hud.mobileMoreBtn]) {
        hud.actions.appendChild(element);
      }
    }
  }

  function ensureHudMounted() {
    const player = document.getElementById("movie_player");
    if (!player) return;

    removeStaleElements("#yt-lang-loop-hud", hud.root);
    removeStaleElements("#yt-lang-loop-subtitle", hud.root?.isConnected ? hud.subtitleOverlay : null);
    ensureAlertMounted(player);
    const mobileLayout = isMobileLayout();
    const hudParent = mobileLayout ? document.documentElement : player;
    if (hud.root && hud.root.isConnected) {
      if (!mobileLayout) {
        hud.root.classList.remove("ytll-mobile-open");
        hud.root.classList.remove("ytll-mobile-more-open");
        hud.mobileMoreBtn.setAttribute("aria-expanded", "false");
        hud.mobileTabBtn.title = "Open loop controls";
        hud.mobileTabBtn.setAttribute("aria-label",
          `${hud.mobileTabBtn.title}${hud.root.classList.contains("ytll-hud-error") ? " (error)" : ""}`);
        hud.mobileTabBtn.setAttribute("aria-expanded", "false");
      }
      if (hud.mobileLayout !== mobileLayout) {
        arrangeHudForLayout(mobileLayout);
        hud.mobileLayout = mobileLayout;
      }
      if (hud.root.parentElement !== hudParent) hudParent.appendChild(hud.root);
      if (hud.subtitleOverlay && hud.subtitleOverlay.parentElement !== player) {
        player.appendChild(hud.subtitleOverlay);
      }
      applyMobileTabPosition(hud.root);
      return;
    }

    const root = document.createElement("div");
    root.id = "yt-lang-loop-hud";
    applyMobileTabPosition(root);

    const mobileTabBtn = document.createElement("button");
    let suppressNextTabClick = false;
    mobileTabBtn.type = "button";
    mobileTabBtn.className = "ytll-mobile-tab";
    mobileTabBtn.textContent = "Loop";
    mobileTabBtn.title = "Open loop controls";
    mobileTabBtn.setAttribute("aria-label", "Open loop controls");
    mobileTabBtn.setAttribute("aria-expanded", "false");
    mobileTabBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (suppressNextTabClick) {
        suppressNextTabClick = false;
        if (e.detail !== 0) return;
      }
      unlockDubAudio();
      const isOpen = root.classList.toggle("ytll-mobile-open");
      if (!isOpen) {
        root.classList.remove("ytll-mobile-more-open");
        mobileMoreBtn.setAttribute("aria-expanded", "false");
      }
      mobileTabBtn.title = isOpen ? "Close loop controls" : "Open loop controls";
      mobileTabBtn.setAttribute("aria-label",
        `${mobileTabBtn.title}${root.classList.contains("ytll-hud-error") ? " (error)" : ""}`);
      mobileTabBtn.setAttribute("aria-expanded", String(isOpen));
    });
    bindMobileVerticalDrag(mobileTabBtn, (startY, event) => {
      suppressNextTabClick = false;
      event.stopPropagation();
      const value = clampNumber(Number(settings.mobileTabTopPct), 12, 88, 50);
      tabDrag = { startY, startValue: value, value, moved: false };
    }, (currentY, event) => {
      if (!tabDrag) return;
      const delta = currentY - tabDrag.startY;
      if (Math.abs(delta) >= 8) tabDrag.moved = true;
      if (!tabDrag.moved) return;
      event.preventDefault();
      event.stopPropagation();
      tabDrag.value = clampNumber(tabDrag.startValue + delta / (window.innerHeight || 600) * 100, 12, 88, 50);
      applyMobileTabPosition(root);
    }, event => {
      if (!tabDrag) return;
      const drag = tabDrag;
      tabDrag = null;
      if (drag.moved) {
        event.stopPropagation();
        suppressNextTabClick = true;
        saveMobilePosition("mobileTabTopPct", drag.value);
      }
      applyMobileTabPosition(root);
    });

    const info = document.createElement("div");
    info.className = "ytll-info";

    const statusText = document.createElement("span");
    statusText.className = "ytll-status";

    const metaText = document.createElement("span");
    metaText.className = "ytll-meta";

    info.appendChild(statusText);
    info.appendChild(metaText);

    const passesBar = document.createElement("div");
    passesBar.className = "ytll-passes";
    for (const type of ["pointerdown", "mousedown", "touchstart", "click"]) {
      passesBar.addEventListener(type, event => event.stopPropagation());
    }
    info.appendChild(passesBar);

    const actions = document.createElement("div");
    actions.className = "ytll-actions";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.title = "Previous subtitle segment";
    prevBtn.setAttribute("aria-label", prevBtn.title);

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.title = "Next subtitle segment";
    nextBtn.setAttribute("aria-label", nextBtn.title);

    const prevCueBtn = document.createElement("button");
    prevCueBtn.type = "button";
    prevCueBtn.title = "Previous subtitle";
    prevCueBtn.setAttribute("aria-label", prevCueBtn.title);

    const prevPassBtn = document.createElement("button");
    prevPassBtn.type = "button";
    prevPassBtn.title = "Previous pass";
    prevPassBtn.setAttribute("aria-label", prevPassBtn.title);

    const nextPassBtn = document.createElement("button");
    nextPassBtn.type = "button";
    nextPassBtn.title = "Next pass";
    nextPassBtn.setAttribute("aria-label", nextPassBtn.title);

    const speedDecBtn = document.createElement("button");
    speedDecBtn.type = "button";
    speedDecBtn.className = "ytll-mobile-only";
    speedDecBtn.title = "Decrease current pass speed";
    speedDecBtn.setAttribute("aria-label", speedDecBtn.title);

    const speedIncBtn = document.createElement("button");
    speedIncBtn.type = "button";
    speedIncBtn.className = "ytll-mobile-only";
    speedIncBtn.title = "Increase current pass speed";
    speedIncBtn.setAttribute("aria-label", speedIncBtn.title);

    const speedReadout = document.createElement("span");
    speedReadout.className = "ytll-speed-readout";

    const mobileMoreBtn = document.createElement("button");
    mobileMoreBtn.type = "button";
    mobileMoreBtn.className = "ytll-mobile-only";
    mobileMoreBtn.title = "More loop controls";
    mobileMoreBtn.setAttribute("aria-expanded", "false");
    mobileMoreBtn.addEventListener("click", event => {
      event.stopPropagation();
      unlockDubAudio();
      const open = root.classList.toggle("ytll-mobile-more-open");
      mobileMoreBtn.setAttribute("aria-expanded", String(open));
    });

    const mobilePopover = document.createElement("div");
    mobilePopover.className = "ytll-mobile-popover";
    for (const type of ["click", "touchstart", "touchmove", "mousedown"]) {
      mobilePopover.addEventListener(type, event => event.stopPropagation());
    }
    const mobileSecondary = document.createElement("div");
    mobileSecondary.className = "ytll-mobile-secondary";
    mobilePopover.appendChild(mobileSecondary);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.title = "Copy current and previous bilingual subtitle";
    let copyResetTimer = null;
    let copyRequest = 0;
    copyBtn.addEventListener("click", async event => {
      event.stopPropagation();
      clearTimeout(copyResetTimer);
      copyBtn.classList.remove("ytll-copy-ok");
      copyBtn.classList.remove("ytll-copy-fail");
      const request = ++copyRequest;
      const cueIdx = findCopyCueIndex(getVideoElement());
      const prevCue = cueIdx > 0 ? cues[cueIdx - 1] : null;
      const currentCue = cueIdx >= 0 ? cues[cueIdx] : null;
      const text = [prevCue, currentCue].map(formatCueForCopy).filter(Boolean).join("\n\n");
      let label = "No sub";
      if (text) {
        try {
          await copySubtitleText(text);
          label = "Copied!";
        } catch (error) {
          console.error("[YT Lang Loop] Failed to copy subtitle:", error);
          label = "Copy failed";
        }
      }
      if (request !== copyRequest) return;
      copyLabel.textContent = label;
      copyBtn.classList.toggle("ytll-copy-ok", label === "Copied!");
      copyBtn.classList.toggle("ytll-copy-fail", label !== "Copied!");
      copyBtn.setAttribute("aria-label", label);
      copyResetTimer = setTimeout(() => {
        copyLabel.textContent = "Copy";
        copyBtn.classList.remove("ytll-copy-ok");
        copyBtn.classList.remove("ytll-copy-fail");
        copyBtn.setAttribute("aria-label", copyBtn.title);
      }, 1500);
    });

    const loadSrtBtn = document.createElement("button");
    loadSrtBtn.type = "button";
    loadSrtBtn.title = "Load dual-language subtitles for this video";

    const clearSrtBtn = document.createElement("button");
    clearSrtBtn.type = "button";
    clearSrtBtn.title = "Remove saved SRT subtitles for this video";
    clearSrtBtn.hidden = !usingSrt;

    const swapLangsBtn = document.createElement("button");
    swapLangsBtn.type = "button";
    swapLangsBtn.className = "ytll-mobile-only";
    swapLangsBtn.title = "Swap target and source languages";
    swapLangsBtn.setAttribute("aria-label", swapLangsBtn.title);
    swapLangsBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (swapLangsBtn.disabled) return;
      unlockDubAudio();
      swapLangsBtn.disabled = true;
      try {
        await swapHudLanguages();
      } catch (error) {
        console.error("[YT Lang Loop] Failed to swap languages:", error);
        showDubFeedback(`Could not swap languages: ${error.message}`, true);
      } finally {
        swapLangsBtn.disabled = false;
      }
    });

    const settingsBtn = document.createElement("button");
    settingsBtn.type = "button";
    settingsBtn.className = "ytll-mobile-only";
    settingsBtn.title = "Open full extension settings";
    settingsBtn.addEventListener("click", async event => {
      event.stopPropagation();
      try {
        const result = await browser.runtime.sendMessage({ type: "YTLL_OPEN_SETTINGS" });
        if (!result?.ok) throw new Error(result?.reason || "Could not open settings");
      } catch (error) {
        console.error("[YT Lang Loop] Failed to open settings:", error);
        showDubFeedback(error.message || "Could not open settings", true);
      }
    });

    const minimizeBtn = document.createElement("button");
    minimizeBtn.type = "button";
    minimizeBtn.className = "ytll-minimize-btn";
    applyHudMinimized(root, minimizeBtn);
    minimizeBtn.addEventListener("click", event => {
      event.stopPropagation();
      settings.hudMinimized = !settings.hudMinimized;
      updateHud(currentPassResult?.caps, currentPassResult?.audioRes, currentPassResult?.subRes);
      return saveHudSettings();
    });

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ".srt,text/plain";
    fileInput.className = "ytll-file-input";
    fileInput.tabIndex = -1;
    fileInput.setAttribute("aria-label", "Choose a dual-language SRT file");
    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      const videoId = fileInput.dataset.videoId;
      fileInput.value = "";
      if (file && videoId) handleSrtFile(file, videoId);
    });

    loadSrtBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const videoId = getVideoIdFromUrl();
      if (!videoId) {
        setHudStatus("Open a YouTube video before loading an SRT");
        return;
      }
      fileInput.dataset.videoId = videoId;
      try {
        if (typeof fileInput.showPicker === "function") {
          fileInput.showPicker();
        } else {
          fileInput.click();
        }
      } catch (err) {
        try {
          fileInput.click();
        } catch (fallbackErr) {
          console.error("[YT Lang Loop] Failed to open the SRT file picker:", fallbackErr);
          setHudStatus(`Could not open the file picker: ${fallbackErr.message || err.message}`);
        }
      }
    });

    clearSrtBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      clearSrtForCurrentVideo();
    });

    prevBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      unlockDubAudio();
      if (blocks.length === 0) return;
      const idx = Math.max(0, currentBlockIdx - 1);
      runTransition(idx, getFirstEnabledPassIdx(), blocks[idx].start);
      scheduleTranslationBatches();
    });

    nextBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      unlockDubAudio();
      if (blocks.length === 0) return;
      const idx = Math.min(blocks.length - 1, currentBlockIdx + 1);
      runTransition(idx, getFirstEnabledPassIdx(), blocks[idx].start);
    });

    prevCueBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      unlockDubAudio();
      stepCue(-1);
    });

    prevPassBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      unlockDubAudio();
      stepPass(-1);
    });

    nextPassBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      unlockDubAudio();
      stepPass(1);
    });

    speedDecBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      unlockDubAudio();
      adjustCurrentPassSpeed(-0.05);
    });

    speedIncBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      unlockDubAudio();
      adjustCurrentPassSpeed(0.05);
    });

    setHudButtonIcon(prevBtn, ["M6 5v14", "M18 6l-9 6 9 6V6z"], "Seg");
    setHudButtonIcon(nextBtn, ["M6 6l9 6-9 6V6z", "M18 5v14"], "Seg", true);
    setHudButtonIcon(prevCueBtn, ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5", "M9 12h6", "M9 16h4"], "Sub");
    setHudButtonIcon(prevPassBtn, ["M11 6l-6 6 6 6", "M19 6l-6 6 6 6"], "Pass");
    setHudButtonIcon(nextPassBtn, ["M5 6l6 6-6 6", "M13 6l6 6-6 6"], "Pass", true);
    setHudButtonIcon(speedIncBtn, ["M12 5v14", "M5 12h14"]);
    setHudButtonIcon(speedDecBtn, ["M5 12h14"]);
    setHudButtonIcon(mobileMoreBtn, ["M5 12h.01", "M12 12h.01", "M19 12h.01"]);
    setHudButtonIcon(copyBtn, ["M8 8h11v13H8z", "M16 8V3H4v13h4"], "Copy");
    const copyLabel = copyBtn.lastChild;
    setHudButtonIcon(swapLangsBtn, ["M4 8h15l-3-3", "M20 16H5l3 3"], "");
    setHudButtonIcon(loadSrtBtn, ["M6 3h8l4 4v14H6z", "M14 3v5h4", "M12 18v-7", "M9 14l3-3 3 3"], "Load .SRT");
    setHudButtonIcon(clearSrtBtn, ["M6 3h8l4 4v14H6z", "M14 3v5h4", "M9 12l6 6", "M15 12l-6 6"], "Clear .SRT");
    setHudButtonIcon(settingsBtn, ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 2v3", "M12 19v3", "M2 12h3", "M19 12h3", "M4.9 4.9L7 7", "M17 17l2.1 2.1", "M19.1 4.9L17 7", "M7 17l-2.1 2.1"], "Settings");

    actions.appendChild(prevBtn);
    actions.appendChild(nextBtn);
    actions.appendChild(prevCueBtn);
    actions.appendChild(prevPassBtn);
    actions.appendChild(nextPassBtn);
    actions.appendChild(speedDecBtn);
    actions.appendChild(speedIncBtn);
    actions.appendChild(speedReadout);
    actions.appendChild(copyBtn);
    actions.appendChild(loadSrtBtn);
    actions.appendChild(clearSrtBtn);
    actions.appendChild(swapLangsBtn);
    actions.appendChild(settingsBtn);
    actions.appendChild(mobileMoreBtn);

    root.appendChild(mobileTabBtn);
    root.appendChild(info);
    root.appendChild(actions);
    root.appendChild(mobilePopover);
    root.appendChild(minimizeBtn);
    root.appendChild(fileInput);

    const progressTrack = document.createElement("div");
    progressTrack.className = "ytll-pass-progress";
    progressTrack.hidden = true;
    progressTrack.setAttribute("aria-hidden", "true");
    const progressFill = document.createElement("div");
    progressFill.className = "ytll-pass-progress-fill";
    progressTrack.appendChild(progressFill);
    root.appendChild(progressTrack);

    const subtitleOverlay = document.createElement("div");
    subtitleOverlay.id = "yt-lang-loop-subtitle";
    subtitleOverlay.hidden = true;
    const subtitleTargetLine = document.createElement("div");
    subtitleTargetLine.className = "ytll-subtitle-target-line";
    subtitleTargetLine.hidden = true;
    const subtitleSourceLine = document.createElement("div");
    subtitleSourceLine.className = "ytll-subtitle-source-line";
    subtitleSourceLine.hidden = true;
    subtitleOverlay.appendChild(subtitleTargetLine);
    subtitleOverlay.appendChild(subtitleSourceLine);
    subtitleOverlay.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      if (suppressNextSubtitleClick) suppressNextSubtitleClick = false;
    });
    for (const type of ["touchstart", "touchmove", "mousedown"]) {
      subtitleOverlay.addEventListener(type, event => event.stopPropagation(), { passive: true });
    }
    bindMobileVerticalDrag(subtitleOverlay, (startY, event) => {
      suppressNextSubtitleClick = false;
      event.stopPropagation();
      event.preventDefault();
      const height = document.getElementById("movie_player")?.getBoundingClientRect?.()?.height ||
        window.innerHeight || 400;
      const value = clampNumber(Number(settings.mobileSubtitleBottomPct), 4, 82, 12);
      subtitleDrag = { startY, startValue: value, value, height };
    }, (currentY, event) => {
      if (!subtitleDrag) return;
      event.stopPropagation();
      event.preventDefault();
      if (Math.abs(subtitleDrag.startY - currentY) >= 4) suppressNextSubtitleClick = true;
      subtitleDrag.value = clampNumber(subtitleDrag.startValue +
        (subtitleDrag.startY - currentY) / subtitleDrag.height * 100, 4, 82, 12);
      if (subtitleOverlay.style) subtitleOverlay.style.bottom = `${subtitleDrag.value}%`;
    }, event => {
      if (!subtitleDrag) return;
      event.stopPropagation();
      const value = subtitleDrag.value;
      subtitleDrag = null;
      saveMobilePosition("mobileSubtitleBottomPct", value);
      renderCustomSubtitle();
    }, { mobileOnly: false });
    player.appendChild(subtitleOverlay);
    hudParent.appendChild(root);

    hud = {
      root,
      statusText,
      metaText,
      prevBtn,
      nextBtn,
      prevCueBtn,
      prevPassBtn,
      nextPassBtn,
      speedDecBtn,
      speedIncBtn,
      speedReadout,
      swapLangsBtn,
      copyBtn,
      loadSrtBtn,
      clearSrtBtn,
      mobileTabBtn,
      mobileMoreBtn,
      mobilePopover,
      mobileSecondary,
      info,
      actions,
      mobileLayout: null,
      minimizeBtn,
      settingsBtn,
      subtitleOverlay,
      subtitleTargetLine,
      subtitleSourceLine,
      passesBar,
      passesSignature: "",
      progressTrack,
      progressFill,
      progressTicksSignature: ""
    };
    arrangeHudForLayout(mobileLayout);
    hud.mobileLayout = mobileLayout;
  }

  function videoStorageStatus() {
    if (usingSrt) return `SRT: ${cues.length} segments`;
    if (videoCacheSource === "none") return "Not stored";
    if (!videoCacheSavedAt) return "Not stored";
    const ageHours = Math.floor(Math.max(0, Date.now() - videoCacheSavedAt) / 3600000);
    return ageHours > 0 ? `Stored (${ageHours}h ago)` : "Stored";
  }

  function renderPassToggles() {
    if (!hud.passesBar) return;
    const total = getTotalPassCount();
    const enabledList = getEnabledPassIndices();
    hud.passesBar.hidden = !settings.enabled;
    if (!settings.enabled) return;

    const signature = JSON.stringify([
      total, currentPassIdx, loopActive, settings.sourceLang, settings.targetLang,
      Array.from({ length: total }, (_, i) => {
        const cfg = getPassConfig(i);
        return [cfg.audioMode, cfg.subMode, cfg.speed, isPassEnabled(i)];
      })
    ]);
    if (signature === hud.passesSignature) return;
    hud.passesSignature = signature;

    const nodes = [];
    for (let i = 0; i < total; i++) {
      const cfg = getPassConfig(i);
      const enabled = isPassEnabled(i);
      const locked = enabled && enabledList.length === 1;
      const label = document.createElement("label");
      label.className = "ytll-pass-pill";
      if (loopActive && i === currentPassIdx) label.classList.add("ytll-pass-active");
      if (!enabled) label.classList.add("ytll-pass-off");
      if (locked) label.classList.add("ytll-pass-locked");
      label.title = `Pass ${i + 1}: ${cfg.audioLang} audio, ${cfg.subMode} subs, ${cfg.speed.toFixed(2)}x`;

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = enabled;
      checkbox.disabled = locked;
      checkbox.setAttribute("aria-label", `Enable Pass ${i + 1} (${cfg.audioLang} ${cfg.speed.toFixed(2)}x)`);
      checkbox.addEventListener("click", event => event.stopPropagation());
      checkbox.addEventListener("change", event => {
        event.stopPropagation();
        unlockDubAudio();
        togglePassEnabled(i, checkbox.checked);
      });

      const text = document.createElement("span");
      const langCode = String(cfg.audioLang || "").toUpperCase();
      text.textContent = `${i + 1}·${langCode} ${cfg.speed.toFixed(2).replace(/\.00$/, "")}x`;
      label.appendChild(checkbox);
      label.appendChild(text);
      nodes.push(label);
    }
    if (typeof hud.passesBar.replaceChildren === "function") {
      hud.passesBar.replaceChildren(...nodes);
    } else {
      hud.passesBar.textContent = "";
      nodes.forEach(node => hud.passesBar.appendChild(node));
    }
  }

  function updateHud(caps, audioRes, subRes) {
    ensureHudMounted();
    renderPlayerAlert();
    if (!hud.root) return;

    if (hud.swapLangsBtn) {
      const src = (settings.sourceLang || "en").toUpperCase();
      const tgt = (settings.targetLang || "ar").toUpperCase();
      hud.swapLangsBtn.lastChild.textContent = `${src}→${tgt}`;
    }
    hud.speedReadout.textContent = `${computePassSpeed(currentPassIdx).toFixed(2)}x`;
    hud.clearSrtBtn.hidden = !usingSrt;
    applyHudMinimized(hud.root, hud.minimizeBtn);
    const hasError = Boolean(translationError || dubFeedbackIsError || captionLoadError);
    hud.root.classList.toggle("ytll-hud-error", hasError);
    hud.mobileTabBtn.textContent = hasError ? "Loop !" : "Loop";
    hud.mobileTabBtn.setAttribute("aria-label",
      `${hud.mobileTabBtn.title}${hasError ? " (error)" : ""}`);
    hud.metaText.classList.toggle("ytll-ai-dub-active", dubMuteActive);
    hud.metaText.classList.toggle("ytll-ai-dub-error", hasError);
    renderCustomSubtitle();
    updatePassProgress();
    renderPassToggles();

    if (!settings.enabled) {
      hud.root.classList.add("ytll-hidden");
      return;
    }
    hud.root.classList.remove("ytll-hidden");

    if (blocks.length === 0) {
      hud.statusText.textContent = "Loop: Waiting for captions (enable CC or Load .SRT)...";
      hud.metaText.textContent = [videoStorageStatus(), captionLoadError, translationError, translationNotice, dubFeedback].filter(Boolean).join(" | ");
      return;
    }

    if (!loopActive) {
      hud.statusText.textContent = "Loop Finished (1.00x)";
      hud.metaText.textContent = [
        `Block ${currentBlockIdx + 1}/${blocks.length}`,
        videoStorageStatus(),
        captionLoadError,
        translationError,
        translationNotice,
        dubFeedback
      ].filter(Boolean).join(" | ");
      return;
    }

    const blk = blocks[currentBlockIdx];
    const cfg = getPassConfig(currentPassIdx);
    const totalPasses = getTotalPassCount();
    const enabledPasses = getEnabledPassIndices();
    const enabledPos = Math.max(0, enabledPasses.indexOf(currentPassIdx));
    const passLabel = enabledPasses.length === totalPasses
      ? `Pass ${currentPassIdx + 1}/${totalPasses}`
      : `Pass ${currentPassIdx + 1} (${enabledPos + 1}/${enabledPasses.length})`;

    hud.statusText.textContent =
      `Subs ${blk.subStartNum}–${blk.subEndNum} (${currentBlockIdx + 1}/${blocks.length}) • ` +
      `${passLabel} • ${cfg.speed.toFixed(2)}x`;

    const subDisplay =
      cfg.subMode === "off"
        ? "Off"
        : cfg.subMode === "both"
          ? hasCustomOverlaySubs()
            ? "Both"
            : "Both (load dual-language SRT)"
          : cfg.subLang;
    const audioDescription = dubMuteActive
      ? `Audio: ${cfg.audioLang} (AI Dub)`
      : `Audio: ${cfg.audioLang}`;
    let meta = `${videoStorageStatus()} | ${audioDescription} | Subs: ${subDisplay}`;

    if (!dubMuteActive) {
      if (caps && caps.audioTrackCount <= 1) {
        meta += " (single audio track)";
      } else if (audioRes && !audioRes.ok) {
        meta += ` (${audioRes.reason})`;
      }
    }
    if (subRes && !subRes.ok) {
      meta += ` (subtitles: ${subRes.reason})`;
    }
    if (captionLoadError) {
      meta += ` | ${captionLoadError}`;
    }
    if (translationError) {
      meta += ` | ${translationError}`;
    }
    if (translationNotice) {
      meta += ` | ${translationNotice}`;
    }
    if (dubFeedback) {
      meta += ` | ${dubFeedback}`;
    }

    hud.metaText.textContent = meta;
  }

  function syncLoopTickerState() {
    suspendAudioPipelineWhenIdle();
    const shouldRun = (currentVideoId && settings.enabled && loopActive) ||
      waitingForDubEnd || waitingForDubBuffer;
    if (shouldRun && tickTimer === null) {
      startLoopTicker();
    } else if (!shouldRun && tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
      lastTickTime = null;
    }
  }

  function getNextBoundaryTransition(block) {
    const nextPassIdx = getNextEnabledPassIdx(currentPassIdx);
    if (nextPassIdx >= 0) {
      return { nextBlockIdx: currentBlockIdx, nextPassIdx, seekTarget: block.start };
    }
    if (currentBlockIdx < blocks.length - 1) {
      const nextBlockIdx = currentBlockIdx + 1;
      return { nextBlockIdx, nextPassIdx: getFirstEnabledPassIdx(), seekTarget: blocks[nextBlockIdx].start };
    }
    return { finish: true };
  }

  function advanceAtBlockBoundary(video, block, forceResume = false) {
    const next = getNextBoundaryTransition(block);
    if (!next.finish) {
      runTransition(next.nextBlockIdx, next.nextPassIdx, next.seekTarget, forceResume);
      return;
    }
    currentPassIdx = getFirstEnabledPassIdx();
    loopActive = false;
    setDubMuteActive(false, video);
    if (video) video.playbackRate = 1.0;
    syncLoopTickerState();
    updateHud();
  }

  function handleBlockBoundaryReached(video, blk, isEnded = false) {
    if (!blk) return;
    const nowTime = video ? video.currentTime : 0;
    const blockEnd = getEffectiveBlockEnd(blk, video);
    const dubStillSpeaking = 
      shouldUseAiDub() && 
      activeDubCueIdx >= 0 && 
      loadedDubCueKey !== "" && 
      !dubAudio.paused && 
      !dubAudio.ended;
    
    if (dubStillSpeaking) {
      const checkThreshold = isEnded ? blockEnd : Math.min((activeDubGroup?.end ?? cues[activeDubCueIdx]?.end) - 0.05, blockEnd - 0.05);
      if (isEnded || nowTime >= checkThreshold) {
        pendingBlockTransition = getNextBoundaryTransition(blk);
        waitingForDubEnd = true;
        if (video) video.pause();
        return;
      }
    }

    advanceAtBlockBoundary(video, blk, isEnded);
  }
  function startLoopTicker() {
    tickTimer = setInterval(() => {
      const video = getVideoElement();
      if (video) attachVideoListeners();
      renderCustomSubtitle();
      updatePassProgress(video);
      if (!video) {
        lastTickTime = null;
        return;
      }

      const nowTime = video.currentTime;
      const elapsed = nowTime - lastTickTime;
      const nextBlockIdx = blocks.length > 0 ? findBlockIndexForTime(nowTime) : currentBlockIdx;
      const blockChanged = nextBlockIdx !== currentBlockIdx;
      const enteredGap = isTimeInBlockGap(currentBlockIdx, nowTime) && !seekedPastBlockEnd;
      if (
        settings.enabled &&
        loopActive &&
        blocks.length > 0 &&
        lastTickTime !== null &&
        !manualSeeking &&
        !transitionInProgress &&
        programmaticSeekTarget === null &&
        (blockChanged || enteredGap || !isWithinProgrammaticSeekGrace(nowTime)) &&
        (elapsed < -0.75 || elapsed > Math.max(0.75, (video.playbackRate || 1) * 0.5))
      ) {
        stopDubPlayback();
        if (video.seeking) manualSeeking = true;
        syncStateForManualSeek(nowTime, { applySettings: blockChanged && !video.seeking });
      }
      lastTickTime = nowTime;

      if (!settings.enabled || !loopActive || blocks.length === 0 || manualSeeking) {
        if (!waitingForDubEnd && !waitingForDubBuffer) dubAudio.pause();
        return;
      }

      if (dubMuteActive && !video.muted) {
        videoMutedBeforeDub = false;
        video.muted = true;
      }

      ensureDubPrefetchForCurrentBlock();

      if (waitingForDubEnd || waitingForDubBuffer) return;

      // video.ended implies paused, so handle it before the paused guard
      const blk = blocks[currentBlockIdx];
      if (
        settings.enabled &&
        loopActive &&
        blk &&
        !manualSeeking &&
        video.ended &&
        !waitingForDubEnd &&
        !waitingForDubBuffer &&
        !transitionInProgress
      ) {
        handleBlockBoundaryReached(video, blk, true);
        return;
      }

      if (
        video.paused ||
        video.seeking ||
        programmaticSeekTarget !== null ||
        transitionInProgress
      ) {
        if (!waitingForDubEnd && !waitingForDubBuffer) dubAudio.pause();
        return;
      }

      if (!blk) return;

      if (seekedPastBlockEnd) {
        if (nowTime <= blk.end) {
          seekedPastBlockEnd = false;
        } else if (blocks[currentBlockIdx + 1] && nowTime >= blocks[currentBlockIdx + 1].start) {
          stopDubPlayback();
          syncStateForManualSeek(nowTime, { applySettings: true });
          return;
        } else {
          const passSpeed = computePassSpeed(currentPassIdx);
          if (Math.abs(video.playbackRate - passSpeed) > 0.01) video.playbackRate = passSpeed;
          return;
        }
      }

      // Enforce speed in case YouTube resets it
      const expectedSpeed = getDesiredVideoPlaybackRate(nowTime);
      if (Math.abs(video.playbackRate - expectedSpeed) > 0.01) {
        video.playbackRate = expectedSpeed;
      }
      syncDubPlayback(video);
      if (waitingForDubEnd || waitingForDubBuffer) return;

      if (nowTime > blocks[blocks.length - 1].end + 0.5) return;

      const blockEnd = getEffectiveBlockEnd(blk, video);
      const endThreshold = blockEnd - Math.min(0.14, 0.04 * (video.playbackRate || 1));
      const dubStillSpeaking =
        shouldUseAiDub() &&
        activeDubCueIdx >= 0 &&
        loadedDubCueKey !== "" &&
        !dubAudio.paused &&
        !dubAudio.ended;
      if (dubStillSpeaking) {
        const cueEndThreshold = (activeDubGroup?.end ?? cues[activeDubCueIdx]?.end) - 0.05;
        if (nowTime >= endThreshold) {
          pendingBlockTransition = getNextBoundaryTransition(blk);
          waitingForDubEnd = true;
          video.pause();
          return;
        }
        if (Number.isFinite(cueEndThreshold) && nowTime >= cueEndThreshold) {
          waitingForDubEnd = true;
          video.pause();
          return;
        }
      }

      if (nowTime >= endThreshold) {
        advanceAtBlockBoundary(video, blk);
      }
    }, 30);
  }

  function attachVideoListeners() {
    const video = getVideoElement();
    if (!video) return;
    if (dubMuteActive && dubMutedVideo !== video) {
      if (dubMutedVideo) dubMutedVideo.muted = videoMutedBeforeDub;
      if (!transitionMutingVideo) videoMutedBeforeDub = video.muted;
      dubMutedVideo = video;
      video.muted = true;
    } else if (!dubMuteActive && !transitionMutingVideo) {
      videoMutedBeforeDub = video.muted;
    }
    if (video.dataset.ytllAttached) return;
    programmaticSeekTarget = null;
    transitionInProgress = false;
    ignoreManualSeekUntil = 0;
    manualSeeking = false;
    lastTickTime = video.currentTime;
    lastProgrammaticSeekTo = null;
    video.dataset.ytllAttached = "true";

    video.addEventListener("timeupdate", () => {
      renderCustomSubtitle();
      if (!translationError && settings.enabled && hasLlmTranslationKey()) {
        const index = findCueIndexForTime(video.currentTime);
        if (index >= 0 && TRANSLATION_BATCH_SIZE - (index % TRANSLATION_BATCH_SIZE) <= 3) {
          scheduleTranslationBatches();
        }
      }
    });
    video.addEventListener("play", unlockDubAudio);
    video.addEventListener("pause", () => {
      if (!waitingForDubEnd && !waitingForDubBuffer) dubAudio.pause();
    });
    video.addEventListener("volumechange", () => {
      if (dubMuteActive && !video.muted) {
        videoMutedBeforeDub = false;
        video.muted = true;
      } else if (!dubMuteActive && !transitionMutingVideo) {
        videoMutedBeforeDub = video.muted;
      }
      if (dubMuteActive) applyDubAudioVolume(dubAudio, video);
    });
    video.addEventListener("seeking", () => {
      const blockChanged = blocks.length > 0 && findBlockIndexForTime(video.currentTime) !== currentBlockIdx;
      const enteredGap = isTimeInBlockGap(currentBlockIdx, video.currentTime) && !seekedPastBlockEnd;
      if (transitionInProgress || programmaticSeekTarget !== null ||
          (!blockChanged && !enteredGap && isWithinProgrammaticSeekGrace(video.currentTime))) return;
      manualSeeking = true;
      stopDubPlayback();
      syncStateForManualSeek(video.currentTime);
    });
    video.addEventListener("seeked", () => {
      if (transitionInProgress || programmaticSeekTarget !== null) return;

      const blockChanged = blocks.length > 0 && findBlockIndexForTime(video.currentTime) !== currentBlockIdx;
      const enteredGap = isTimeInBlockGap(currentBlockIdx, video.currentTime) && !seekedPastBlockEnd;
      const isRecentProgrammaticSeek = !manualSeeking && !blockChanged && !enteredGap &&
        isWithinProgrammaticSeekGrace(video.currentTime);
      if (isRecentProgrammaticSeek) {
        manualSeeking = false;
        lastTickTime = video.currentTime;
        return;
      }
      manualSeeking = false;
      lastTickTime = video.currentTime;
      syncStateForManualSeek(video.currentTime, { applySettings: true });
    });
    video.addEventListener("ended", () => {
      if (!settings.enabled || !loopActive || manualSeeking || transitionInProgress) return;
      const blk = blocks[currentBlockIdx];
      if (blk) {
        handleBlockBoundaryReached(video, blk, true);
      }
    });
  }

  async function initForCurrentVideo(options = {}) {
    const videoId = getVideoIdFromUrl();
    if (videoId !== currentVideoId) {
      activeVideoDubVoice = "";
      loopActive = true;
      resetTranslationState();
    }
    if (!videoId) {
      const previousVideo = getVideoElement();
      setDubMuteActive(false, getVideoElement(), null, false);
      clearDubAudioUrls();
      if (previousVideo) previousVideo.playbackRate = 1.0;
      captionGenerationRequest++;
      passSettingsRequestId++;
      clearTimeout(dubFeedbackTimer);
      dubFeedback = "";
      dubFeedbackIsError = false;
      currentVideoId = "";
      syncLoopTickerState();
      videoCacheSource = "none";
      videoCacheSavedAt = null;
      videoCacheSuppressed = false;
      videoMetadata = { title: "", channel: "" };
      currentPassResult = null;
      lastKnownCaps = null;
      verifiedCaps = null;
      capsRequest = null;
      capsRetryAfter = 0;
      lastAppliedPassConfig = null;
      lastAppliedPassResult = null;
      lastPlayerAudio = null;
      passConfigRevision++;
      generatedCueAttemptVideoId = "";
      usingSrt = false;
      usingGeneratedSrt = false;
      captionLoadError = "";
      programmaticSeekTarget = null;
      transitionInProgress = false;
      ignoreManualSeekUntil = 0;
      manualSeeking = false;
      seekedPastBlockEnd = false;
      lastTickTime = null;
      lastProgrammaticSeekTo = null;
      cues = [];
      blocks = [];
      currentBlockIdx = 0;
      notifyTranscriptUpdated();
      renderCustomSubtitle();
      renderPlayerAlert();
      if (hud.root) hud.root.classList.add("ytll-hidden");
      return;
    }

    if (videoId === currentVideoId && cues.length > 0) {
      syncLoopTickerState();
      ensureHudMounted();
      attachVideoListeners();
      updateHud();
      return;
    }

    const previousVideo = getVideoElement();
    setDubMuteActive(false, getVideoElement(), null, false);
    clearDubAudioUrls();
    if (previousVideo) previousVideo.playbackRate = 1.0;
    passSettingsRequestId++;
    clearTimeout(dubFeedbackTimer);
    dubFeedback = "";
    dubFeedbackIsError = false;
    currentVideoId = videoId;
    srtRawText = "";
    syncLoopTickerState();
    videoCacheSource = "none";
    videoCacheSavedAt = null;
    videoCacheSuppressed = false;
    videoMetadata = { title: "", channel: "" };
    currentPassResult = null;
    lastKnownCaps = null;
    verifiedCaps = null;
    capsRequest = null;
    capsRetryAfter = 0;
    lastAppliedPassConfig = null;
    lastAppliedPassResult = null;
    lastPlayerAudio = null;
    passConfigRevision++;
    generatedCueAttemptVideoId = "";
    lastMissingKeyNotice = "";
    const loadRequest = ++captionGenerationRequest;
    programmaticSeekTarget = null;
    transitionInProgress = false;
    ignoreManualSeekUntil = 0;
    manualSeeking = false;
    seekedPastBlockEnd = false;
    lastTickTime = null;
    lastProgrammaticSeekTo = null;
    usingSrt = false;
    usingGeneratedSrt = false;
    captionLoadError = "";
    cues = [];
    blocks = [];
    currentBlockIdx = 0;
    currentPassIdx = getFirstEnabledPassIdx();
    notifyTranscriptUpdated();

    ensureHudMounted();
    attachVideoListeners();
    updateHud();

    if (!options.skipLanguageLoad) await loadLanguageSettings();
    if (loadRequest !== captionGenerationRequest || getVideoIdFromUrl() !== videoId) return;

    const storageKey = `srt_${videoId}`;
    const rawKey = `srtRaw_${videoId}`;
    try {
      const stored = await browser.storage.local.get([storageKey, rawKey]);
      if (loadRequest !== captionGenerationRequest || getVideoIdFromUrl() !== videoId) return;
      if (isStoredSrt(stored[storageKey])) {
        usingSrt = true;
        usingGeneratedSrt = false;
        srtRawText = typeof stored[rawKey] === "string" ? stored[rawKey] : "";
        cues = srtRawText ? parseSrt(srtRawText) : stored[storageKey];
        if (cues.length === 0) cues = stored[storageKey];
        rebuildBlocksAndSync();
        updateHud();
        return;
      }
      if (stored[storageKey] !== undefined) {
        console.warn(`[YT Lang Loop] Ignoring invalid saved SRT data for ${videoId}`);
      }
    } catch (err) {
      console.error("[YT Lang Loop] Failed to load saved SRT:", err);
    }

    try {
      const cached = await browser.runtime.sendMessage({
        type: "YTLL_VIDEO_CACHE_GET",
        videoId,
        sourceLang: settings.sourceLang,
        targetLang: settings.targetLang,
        translationLevel: ttsSettings.translationLevel
      });
      if (loadRequest !== captionGenerationRequest || getVideoIdFromUrl() !== videoId) return;
      if (cached?.ok && cached.found && isStoredSrt(cached.cues)) {
        cues = cached.cues.map(cue => ({
          ...cue,
          sourceText: normalizeArabicFathatayn(cue.sourceText),
          targetText: normalizeArabicFathatayn(cue.targetText)
        }));
        videoMetadata = {
          title: typeof cached.metadata?.title === "string" ? cached.metadata.title : "",
          channel: typeof cached.metadata?.channel === "string" ? cached.metadata.channel : ""
        };
        videoCacheSource = "cache";
        videoCacheSavedAt = Number.isFinite(cached.updatedAt) ? cached.updatedAt : null;
        if (cues.every(cue => !cue.sourceText.trim()) && cues.some(cue => cue.targetText.trim())) {
          captionLoadError = `Source "${settings.sourceLang}" captions not found (loaded "${settings.targetLang}")`;
        }
        rebuildBlocksAndSync();
        if (settings.enabled && !hasLlmTranslationKey() && cues.some(cueNeedsGeneratedTranslation)) {
          generateBilingualCuesForDubbing(cues);
        }
        updateHud();
        return;
      }
      if (cached && !cached.ok) {
        console.error("[YT Lang Loop] Failed to load video cache:", cached.reason);
      }
    } catch (err) {
      console.error("[YT Lang Loop] Failed to load video cache:", err);
    }

    if (!settings.enabled) return;
    return fetchSingleLanguageCaptions(videoId, loadRequest);
  }

  function normalizeTtsSettings(value) {
    const stored = value && typeof value === "object" ? value : {};
    const voices = stored.voicesByLang;
    const prototype = voices && typeof voices === "object" ? Object.getPrototypeOf(voices) : undefined;
    const voicesByLang = prototype === null || (prototype && Object.getPrototypeOf(prototype) === null)
      ? Object.fromEntries(Object.entries(voices).filter(([, voice]) => typeof voice === "string"))
      : undefined;
    const geminiApiKey =
      typeof stored.geminiApiKey === "string" ? stored.geminiApiKey :
      typeof stored.geminiKey === "string" ? stored.geminiKey :
      DEFAULT_TTS_SETTINGS.geminiApiKey;
    return {
      dubMode: ["auto", "force", "off"].includes(stored.dubMode)
        ? stored.dubMode
        : DEFAULT_TTS_SETTINGS.dubMode,
      translationLevel: stored.translationLevel === "simple" ? "simple" : "natural",
      geminiApiKey,
      geminiModel: typeof stored.geminiModel === "string" && stored.geminiModel.trim()
        ? stored.geminiModel.trim()
        : DEFAULT_TTS_SETTINGS.geminiModel,
      groqApiKey: typeof stored.groqApiKey === "string" ? stored.groqApiKey : DEFAULT_TTS_SETTINGS.groqApiKey,
      groqModel: typeof stored.groqModel === "string" && stored.groqModel.trim()
        ? stored.groqModel.trim()
        : DEFAULT_TTS_SETTINGS.groqModel,
      azureKey: typeof stored.azureKey === "string" ? stored.azureKey : DEFAULT_TTS_SETTINGS.azureKey,
      azureRegion: typeof stored.azureRegion === "string" ? stored.azureRegion : DEFAULT_TTS_SETTINGS.azureRegion,
      azureVoice: typeof stored.azureVoice === "string" ? stored.azureVoice :
        voicesByLang ? "" : DEFAULT_TTS_SETTINGS.azureVoice,
      autoRotateVoice: typeof stored.autoRotateVoice === "boolean"
        ? stored.autoRotateVoice : DEFAULT_TTS_SETTINGS.autoRotateVoice,
      ...(voicesByLang ? { voicesByLang } : {}),
      overflowBehavior: ["speedup", "pause"].includes(stored.overflowBehavior)
        ? stored.overflowBehavior
        : DEFAULT_TTS_SETTINGS.overflowBehavior,
      phraseGrouping: typeof stored.phraseGrouping === "boolean"
        ? stored.phraseGrouping
        : DEFAULT_TTS_SETTINGS.phraseGrouping,
      dubVolume: typeof stored.dubVolume === "number" && Number.isFinite(stored.dubVolume)
        ? clampNumber(stored.dubVolume, 0.5, 1.5, DEFAULT_TTS_SETTINGS.dubVolume)
        : DEFAULT_TTS_SETTINGS.dubVolume
    };
  }

  async function loadSettings() {
    try {
      const stored = await browser.storage.local.get([
        "settings", "ttsSettings", "lastRotatedVoiceByLang", "videoDubVoices"
      ]);
      if (stored.settings) {
        settings = { ...structuredClone(DEFAULT_SETTINGS), ...stored.settings };
      }
      ttsSettings = normalizeTtsSettings(stored.ttsSettings);
      videoDubVoices = pruneVideoDubVoices(stored.videoDubVoices);
      for (const [language, pool] of Object.entries(DUB_VOICE_POOLS)) {
        const voice = stored.lastRotatedVoiceByLang?.[language];
        if (pool.includes(voice)) lastRotatedVoiceByLang[language] = voice;
      }
    } catch (err) {
      console.error("[YT Lang Loop] Failed to load extension settings:", err);
    }
  }

  async function reloadCaptionsForCurrentVideo() {
    const videoId = getVideoIdFromUrl();
    if (!videoId) {
      return { ok: false, reason: "Open a YouTube video before reloading captions" };
    }
    seekedPastBlockEnd = false;
    resetTranslationState();
    notifyTranscriptUpdated();
    updateHud();

    if (videoId !== currentVideoId) {
      await loadLanguageSettings();
      videoCacheSuppressed = true;
      await invalidatePendingTranslationsAndCacheWrites();
      const deleted = await browser.runtime.sendMessage({
        type: "YTLL_VIDEO_CACHE_DELETE",
        videoId,
        sourceLang: settings.sourceLang,
        targetLang: settings.targetLang,
        translationLevel: ttsSettings.translationLevel
      });
      if (!deleted?.ok) throw new Error(deleted?.reason || "Could not delete the saved video cache.");
      videoCacheSuppressed = false;
      const initialized = await initForCurrentVideo();
      if (getVideoIdFromUrl() !== videoId || currentVideoId !== videoId) {
        return { ok: false, canceled: true };
      }
      if (usingSrt) return { ok: true, manual: true, segments: cues.length };
      if (cues.length > 0) return { ok: true, segments: cues.length };
      if (initialized?.ok === false) return initialized;
    }

    if (usingSrt) return { ok: true, manual: true, segments: cues.length };

    videoCacheSuppressed = true;
    await invalidatePendingTranslationsAndCacheWrites();
    const deleted = await browser.runtime.sendMessage({
      type: "YTLL_VIDEO_CACHE_DELETE",
      videoId,
      sourceLang: settings.sourceLang,
      targetLang: settings.targetLang,
      translationLevel: ttsSettings.translationLevel
    });
    if (!deleted?.ok) throw new Error(deleted?.reason || "Could not delete the saved video cache.");
    videoCacheSuppressed = false;
    const requestId = ++captionGenerationRequest;
    passSettingsRequestId++;
    setDubMuteActive(false, getVideoElement());
    cues = [];
    blocks = [];
    currentBlockIdx = 0;
    currentPassIdx = getFirstEnabledPassIdx();
    generatedCueAttemptVideoId = "";
    videoCacheSource = "none";
    videoCacheSavedAt = null;
    videoMetadata = { title: "", channel: "" };
    captionLoadError = "";
    notifyTranscriptUpdated();
    updateHud();
    return fetchSingleLanguageCaptions(videoId, requestId);
  }

  browser.runtime.onMessage.addListener(async message => {
    if (message?.type === "YTLL_RETRY_TRANSLATION") {
      retryTranslation();
      return { ok: true };
    }
    if (message?.type === "YTLL_RETRY_DUB") {
      retryDub();
      return { ok: true };
    }
    if (message?.type === "YTLL_TTS_CACHE_CLEARED") {
      stopDubPlayback(false);
      clearDubAudioUrls();
      if (shouldPrefetchAiDub()) ensureDubPrefetchForCurrentBlock();
      return { ok: true };
    }
    if (message?.type === "YTLL_SHUFFLE_DUB_VOICE") {
      if (!currentVideoId || getVideoIdFromUrl() !== currentVideoId) {
        return { ok: false, reason: "Open a YouTube video before shuffling the voice." };
      }
      const voice = pickDubVoiceForVideo(settings.targetLang, { forceNew: true });
      stopDubPlayback(true);
      clearDubAudioUrls();
      ensureDubPrefetchForCurrentBlock();
      if (!await voiceRotationSavePromise) {
        return { ok: false, reason: "Could not save voice rotation history." };
      }
      return { ok: true, voice };
    }
    if (message?.type === "YTLL_GET_TRANSCRIPT") {
      if (!getVideoIdFromUrl()) {
        return {
          ...buildTranscriptPayload(),
          videoId: "",
          title: "",
          channel: "",
          currentBlockIdx: 0,
          activeCueIdx: -1,
          translatedCount: 0,
          cues: []
        };
      }
      return buildTranscriptPayload();
    }
    if (message?.type === "YTLL_SEEK_TO_TIME") {
      if (!Number.isFinite(message.time) || blocks.length === 0) {
        return { ok: false, reason: "A valid time and loaded subtitles are required." };
      }
      const blockIdx = findBlockIndexForTime(message.time);
      const nextPassIdx = blockIdx === currentBlockIdx ? currentPassIdx : getFirstEnabledPassIdx();
      runTransition(blockIdx, nextPassIdx, message.time);
      scheduleTranslationBatches();
      return { ok: true };
    }
    if (message?.type === "YTLL_RELOAD_CAPTIONS") {
      return reloadCaptionsForCurrentVideo();
    }
    if (message?.type === "YTLL_VIDEO_CACHE_CLEARED") {
      videoCacheSuppressed = true;
      videoCacheGeneration += 1;
      await videoCacheSavePromise;
      if (currentVideoId) {
        const deleted = await browser.runtime.sendMessage({
          type: "YTLL_VIDEO_CACHE_DELETE",
          videoId: currentVideoId,
          sourceLang: settings.sourceLang,
          targetLang: settings.targetLang,
          translationLevel: ttsSettings.translationLevel
        });
        if (!deleted?.ok) throw new Error(deleted?.reason || "Could not delete the active video cache.");
      }
      videoCacheSuppressed = false;
      videoCacheSource = "none";
      videoCacheSavedAt = null;
      videoDubVoices = {};
      const clearVoices = voiceRotationSavePromise.then(() =>
        browser.storage.local.set({ videoDubVoices: {} }));
      voiceRotationSavePromise = clearVoices.then(() => true).catch(error => {
        console.error("[YT Lang Loop] Failed to clear video dub voices:", error);
        return false;
      });
      await clearVoices;
      notifyTranscriptUpdated();
      updateHud();
      return { ok: true };
    }
    if (message?.type !== "YTLL_GET_VIDEO_STATUS") return undefined;

    const videoId = message.videoId || getVideoIdFromUrl();
    if (!videoId) {
      return {
        ok: true,
        videoId: "",
        stored: false,
        usingSrt: false,
        cacheSource: "none",
        savedAt: null,
        cueCount: 0,
        translatedCount: 0,
        translationError: "",
        translationNotice: "",
        captionLoadError: "",
        dubError: "",
        activeDubVoice: ""
      };
    }

    const sourceLang = message.sourceLang || settings.sourceLang;
    const targetLang = message.targetLang || settings.targetLang;
    const sameVideo = videoId === currentVideoId;
    const sameLanguages = sameVideo && sourceLang === settings.sourceLang && targetLang === settings.targetLang;
    const cache = await browser.runtime.sendMessage({
      type: "YTLL_VIDEO_CACHE_GET",
      videoId,
      sourceLang,
      targetLang,
      translationLevel: ttsSettings.translationLevel
    });
    if (!cache?.ok) return { ok: false, reason: cache?.reason || "Could not read video cache status." };

    const usingManualSrt = sameVideo && usingSrt;
    const statusCues = sameVideo ? cues : (cache.found && Array.isArray(cache.cues) ? cache.cues : []);
    const stored = Boolean(cache.found);
    return {
      ok: true,
      videoId,
      stored,
      usingSrt: usingManualSrt,
      cacheSource: sameVideo ? videoCacheSource : (stored ? "cache" : "none"),
      savedAt: cache.updatedAt || (sameVideo ? videoCacheSavedAt : null),
      translationError: sameLanguages ? translationError : "",
      translationNotice: sameLanguages ? translationNotice : "",
      captionLoadError: sameLanguages ? captionLoadError : "",
      dubError: sameLanguages && dubFeedbackIsError ? dubFeedback : "",
      activeDubVoice: sameVideo ? getActiveAzureVoice() : "",
      cueCount: statusCues.length,
      translatedCount: statusCues.filter(cue =>
        typeof cue.targetText === "string" && cue.targetText.trim()
      ).length
    };
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;

    if (changes.videoDubVoices) {
      const savedVoices = changes.videoDubVoices.newValue;
      if (!savedVoices || (typeof savedVoices === "object" && Object.keys(savedVoices).length === 0)) {
        videoDubVoices = {};
      }
    }

    let geminiSettingsChanged = false;
    let dubModeChanged = false;
    let translationLevelChanged = false;
    if (changes.ttsSettings) {
      const previousTts = ttsSettings;
      const newTtsSettings = normalizeTtsSettings(changes.ttsSettings.newValue);
      
      // Check if only dubVolume and/or overflowBehavior changed
      const onlySafeSettingsChanged = 
        previousTts.azureVoice === newTtsSettings.azureVoice &&
        previousTts.autoRotateVoice === newTtsSettings.autoRotateVoice &&
        JSON.stringify(previousTts.voicesByLang) === JSON.stringify(newTtsSettings.voicesByLang) &&
        previousTts.phraseGrouping === newTtsSettings.phraseGrouping &&
        previousTts.azureKey === newTtsSettings.azureKey &&
        previousTts.azureRegion === newTtsSettings.azureRegion &&
        previousTts.dubMode === newTtsSettings.dubMode &&
        previousTts.translationLevel === newTtsSettings.translationLevel &&
        previousTts.geminiApiKey === newTtsSettings.geminiApiKey &&
        previousTts.geminiModel === newTtsSettings.geminiModel &&
        previousTts.groqApiKey === newTtsSettings.groqApiKey &&
        previousTts.groqModel === newTtsSettings.groqModel &&
        (previousTts.dubVolume !== newTtsSettings.dubVolume || 
         previousTts.overflowBehavior !== newTtsSettings.overflowBehavior);
      
      if (onlySafeSettingsChanged) {
        ttsSettings = newTtsSettings;
        const video = getVideoElement();
        if (dubAudio && video) {
          applyDubAudioVolume(dubAudio, video);
        }
        return;
      }
      
      lastAppliedPassConfig = null;
      passConfigRevision++;
      const previousVoice = getActiveAzureVoice();
      const previousGeminiKey = previousTts.geminiApiKey;
      const previousGeminiModel = previousTts.geminiModel;
      ttsSettings = newTtsSettings;
      const rotationChanged = previousTts.autoRotateVoice !== ttsSettings.autoRotateVoice;
      if (rotationChanged) activeVideoDubVoice = "";
      dubModeChanged = previousTts.dubMode !== ttsSettings.dubMode;
      translationLevelChanged = previousTts.translationLevel !== ttsSettings.translationLevel;
      geminiSettingsChanged = ttsSettings.geminiApiKey !== previousGeminiKey ||
        ttsSettings.geminiModel !== previousGeminiModel ||
        ttsSettings.groqApiKey !== previousTts.groqApiKey ||
        ttsSettings.groqModel !== previousTts.groqModel;
      if (geminiSettingsChanged || translationLevelChanged) {
        resetTranslationState();
        if (!hasLlmTranslationKey()) generatedCueAttemptVideoId = "";
        notifyTranscriptUpdated();
      }
      lastMissingKeyNotice = "";
      const groupingChanged = previousTts.phraseGrouping !== ttsSettings.phraseGrouping;
      stopDubPlayback(groupingChanged || rotationChanged);
      if (rotationChanged || translationLevelChanged || previousVoice !== getActiveAzureVoice() || groupingChanged) clearDubAudioUrls();
      if (translationLevelChanged && !usingSrt && settings.enabled && currentVideoId) {
        cues = [];
        blocks = [];
        initForCurrentVideo({ skipLanguageLoad: true });
      }
      if (dubFeedbackIsError && (previousVoice !== getActiveAzureVoice() ||
          previousTts.azureKey !== ttsSettings.azureKey || previousTts.azureRegion !== ttsSettings.azureRegion ||
          previousTts.dubMode !== ttsSettings.dubMode)) {
        clearDubFeedback();
      }
      if (!changes.settings) {
        if (geminiSettingsChanged || dubModeChanged) generateBilingualCuesForDubbing(cues);
        const caps = lastKnownCaps?.videoId === currentVideoId ? lastKnownCaps.caps : null;
        const currentConfig = getPassConfig(currentPassIdx);
        const needsAudioRestore = settings.enabled && loopActive &&
          currentConfig.audioMode === "target" &&
          (lastPlayerAudio?.videoId !== currentVideoId || lastPlayerAudio.audioLang !== currentConfig.audioLang) &&
          !willAiDubHandlePass(currentPassIdx, caps);
        if (needsAudioRestore) currentPassResult = null;
        syncDubActivation(currentPassResult);
        updateHud(currentPassResult?.caps, currentPassResult?.audioRes, currentPassResult?.subRes);
        if (needsAudioRestore) {
          applyPassSettings(currentPassIdx);
        }
      }
    }

    if (!changes.settings) return;
    const newSettings = { ...structuredClone(DEFAULT_SETTINGS), ...changes.settings.newValue };
    if (!changes.ttsSettings && samePlaybackSettings(settings, newSettings)) {
      settings = newSettings;
      updateHud(currentPassResult?.caps, currentPassResult?.audioRes, currentPassResult?.subRes);
      return;
    }
    lastAppliedPassConfig = null;
    passConfigRevision++;
    passSettingsRequestId++;
    const prevTarget = settings.targetLang;
    const prevSource = settings.sourceLang;
    const prevSize = settings.subtitlesPerLoop;
    const prevEnabled = settings.enabled;
    const previousVoice = getActiveAzureVoice();

    settings = newSettings;
    if (!isPassEnabled(currentPassIdx)) currentPassIdx = getFirstEnabledPassIdx();
    discardUnneededDubPrefetch();
    if (settings.targetLang !== prevTarget) activeVideoDubVoice = "";
    if (previousVoice !== getActiveAzureVoice()) {
      stopDubPlayback();
      clearDubAudioUrls();
    }
    if (prevEnabled && !settings.enabled) {
      translationGeneration += 1;
      translationQueue = [];
      translationInFlight.clear();
      clearTranslationRetries();
    }
    syncLoopTickerState();

    const video = getVideoElement();
    const languagesChanged =
      settings.targetLang !== prevTarget || settings.sourceLang !== prevSource;
    if (languagesChanged) {
      resetTranslationState();
      notifyTranscriptUpdated();
      currentPassResult = null;
      lastKnownCaps = null;
      verifiedCaps = null;
      capsRequest = null;
      capsRetryAfter = 0;
    }
    if (languagesChanged && usingSrt && !usingGeneratedSrt) {
      reprocessManualSrt(prevSource, prevTarget);
    }
    if (
      languagesChanged &&
      (usingGeneratedSrt || !usingSrt)
    ) {
      captionGenerationRequest++;
      generatedCueAttemptVideoId = "";
      usingSrt = false;
      usingGeneratedSrt = false;
      cues = [];
      blocks = [];
      if (!settings.enabled) {
        setDubMuteActive(false, video);
        waitingForDubEnd = false;
        if (video) video.playbackRate = 1.0;
        notifyTranscriptUpdated();
      }
      if (settings.enabled) initForCurrentVideo({ skipLanguageLoad: true });
      updateHud();
      return;
    }

    if (!settings.enabled) {
      setDubMuteActive(false, video);
      waitingForDubEnd = false;
      if (video) video.playbackRate = 1.0;
      notifyTranscriptUpdated();
      updateHud();
      return;
    }

    if (!prevEnabled) {
      if (cues.length > 0) {
        applyPassSettings(currentPassIdx);
        if (hasLlmTranslationKey()) scheduleTranslationBatches();
        else if (cues.some(cueNeedsGeneratedTranslation)) generateBilingualCuesForDubbing(cues);
      } else {
        initForCurrentVideo();
      }
      updateHud();
      return;
    }

    if ((geminiSettingsChanged || dubModeChanged) && !languagesChanged) {
      generateBilingualCuesForDubbing(cues);
    }
    if (changes.ttsSettings && !languagesChanged) syncDubActivation(currentPassResult);

    if (settings.targetLang !== prevTarget) {
      if (usingSrt) {
        applyPassSettings(currentPassIdx);
        updateHud();
      } else {
        cues = [];
        blocks = [];
        initForCurrentVideo();
      }
    } else if (settings.subtitlesPerLoop !== prevSize) {
      rebuildBlocksAndSync();
    } else if (usingSrt && settings.sourceLang !== prevSource) {
      applyPassSettings(currentPassIdx);
      updateHud();
    } else {
      if (loopActive) applyPassSettings(currentPassIdx);
      else updateHud();
    }
    if (languagesChanged && usingSrt) notifyTranscriptUpdated();
  });

  // Start once DOM is ready
  async function boot() {
    await loadSettings();
    syncLoopTickerState();

    const unlockFromGesture = event => {
      const target = event.target;
      if (target && typeof target.closest === "function" && target.closest("#movie_player, #yt-lang-loop-hud")) {
        unlockDubAudio();
      }
    };
    document.addEventListener("click", unlockFromGesture, true);
    document.addEventListener("pointerdown", unlockFromGesture, true);
    document.addEventListener("touchstart", unlockFromGesture, true);

    window.addEventListener("resize", () => {
      ensureHudMounted();
      renderCustomSubtitle();
    });
    const handleNavigation = () => {
      clearTimeout(navigationTimer);
      navigationTimer = setTimeout(initForCurrentVideo, 300);
    };
    window.addEventListener("yt-navigate-finish", handleNavigation);
    document.addEventListener("yt-navigate-finish", handleNavigation);
    window.addEventListener("popstate", handleNavigation);
    setInterval(() => {
      if (getVideoIdFromUrl() !== currentVideoId) initForCurrentVideo();
    }, 1000);

    // Fallback watcher for initial load
    setTimeout(initForCurrentVideo, 800);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();