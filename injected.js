(() => {
  if (window.__ytLangLoopInjected) return;
  window.__ytLangLoopInjected = true;

  const SOURCE_PAGE = "yt-lang-loop-page";
  const SOURCE_CONTENT = "yt-lang-loop-content";

  const LANG_NAMES = {
    ar: "arabic",
    en: "english",
    es: "spanish",
    fr: "french",
    de: "german",
    tr: "turkish",
    ja: "japanese",
    ko: "korean",
    zh: "chinese",
    hi: "hindi",
    pt: "portuguese",
    ru: "russian"
  };

  // Cache captured timedtext responses by videoId + languageCode
  const timedtextCache = new Map();
  const timedtextMetadata = new Map();
  const MAX_TIMEDTEXT_ENTRIES = 12;
  let timedtextSequence = 0;
  let lastSetAudioTrack = null;
  let customSubsActive = false;

  function cacheTimedtext(key, text, metadata = {}) {
    if (!timedtextCache.has(key) && timedtextCache.size >= MAX_TIMEDTEXT_ENTRIES) {
      const oldest = timedtextCache.keys().next().value;
      timedtextCache.delete(oldest);
      timedtextMetadata.delete(oldest);
    }
    timedtextCache.set(key, text);
    timedtextMetadata.set(key, { ...metadata, sequence: ++timedtextSequence });
  }

  function postToContent(type, payload = {}) {
    window.postMessage({ source: SOURCE_PAGE, type, payload }, "*");
  }

  function getPlayer() {
    return document.getElementById("movie_player");
  }

  function getVideoId() {
    try {
      const url = new URL(window.location.href);
      return url.searchParams.get("v") || "";
    } catch {
      return "";
    }
  }

  function matchesLang(candidateStr, targetCode) {
    if (!candidateStr || !targetCode) return false;
    const lower = String(candidateStr).toLowerCase().trim();
    const code = targetCode.toLowerCase();
    const langName = LANG_NAMES[code] || "";

    if (lower === code || lower.startsWith(code + "-") || lower.startsWith(code + ".")) {
      return true;
    }
    if (langName && lower.includes(langName)) {
      return true;
    }
    return false;
  }

  // Hook fetch & XHR so if YouTube loads captions internally (with PoTokens), we capture them
  function handleCapturedTimedtext(urlStr, text) {
    try {
      if (!urlStr || !urlStr.includes("/api/timedtext")) return;
      const url = new URL(urlStr, window.location.origin);
      const v = url.searchParams.get("v") || getVideoId();
      const lang = url.searchParams.get("tlang") || url.searchParams.get("lang") || "";
      if (v && lang && text && text.trim().length > 0) {
        cacheTimedtext(`${v}:${lang.toLowerCase()}`, text, {
          human: !url.searchParams.has("tlang") && url.searchParams.get("kind") !== "asr"
        });
        postToContent("TIMEDTEXT_CAPTURED", { videoId: v, lang: lang.toLowerCase(), raw: text });
      }
    } catch (_) {}
  }

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await origFetch.apply(this, args);
    try {
      const reqUrl = typeof args[0] === "string" ? args[0] : args[0]?.url;
      if (reqUrl && reqUrl.includes("/api/timedtext")) {
        const clone = response.clone();
        clone.text().then((txt) => handleCapturedTimedtext(reqUrl, txt)).catch(() => {});
      }
    } catch (_) {}
    return response;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__ytLoopUrl = typeof url === "string" ? url : "";
    return origOpen.apply(this, [method, url, ...rest]);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (this.__ytLoopUrl && this.__ytLoopUrl.includes("/api/timedtext")) {
      this.addEventListener("load", () => {
        try {
          if (typeof this.responseText === "string") {
            handleCapturedTimedtext(this.__ytLoopUrl, this.responseText);
          }
        } catch (_) {}
      });
    }
    return origSend.apply(this, args);
  };

  // Inspect YouTube's obfuscated audio track object safely
  // Read only the track's own language info (do NOT walk captionTracks)
  function inspectAudioTrack(track) {
    const strings = [];
    try {
      if (typeof track?.getLanguageInfo === "function") {
        const info = track.getLanguageInfo();
        if (info?.id) strings.push(String(info.id));
        if (info?.name) strings.push(String(info.name));
      }
    } catch (_) {}

    if (track && typeof track === "object") {
      for (const key of ["id", "name", "languageCode", "languageName"]) {
        if (typeof track[key] === "string") strings.push(track[key]);
      }
    }
    return strings;
  }

  async function trySetAudioLanguage(langCode) {
    const player = getPlayer();
    if (!player || typeof player.getAvailableAudioTracks !== "function") {
      return { ok: false, reason: "Audio track API unavailable" };
    }

    const tracks = player.getAvailableAudioTracks() || [];
    if (tracks.length === 0) {
      return { ok: false, reason: "Audio tracks are not available yet" };
    }
    if (tracks.length === 1) {
      return { ok: false, reason: "No alternate audio tracks on this video" };
    }

    for (const track of tracks) {
      const infoStrings = inspectAudioTrack(track);
      if (infoStrings.some((s) => matchesLang(s, langCode))) {
        const hasCurrentTrackApi = typeof player.getAudioTrack === "function";
        let currentTrack = null;
        if (hasCurrentTrackApi) {
          try {
            currentTrack = player.getAudioTrack();
          } catch (err) {
            return { ok: false, reason: err.message };
          }
        }

        const currentTrackId = currentTrack?.getLanguageInfo?.()?.id || currentTrack?.id;
        const targetTrackId = track?.getLanguageInfo?.()?.id || track?.id;

        if (
          currentTrack === track ||
          (currentTrackId && targetTrackId && currentTrackId === targetTrackId) ||
          (!hasCurrentTrackApi &&
            lastSetAudioTrack?.player === player &&
            lastSetAudioTrack.track === track)
        ) {
          return { ok: true, matched: infoStrings.join(" | "), unchanged: true };
        }

        try {
          await player.setAudioTrack(track);
          lastSetAudioTrack = { player, track };
          return { ok: true, matched: infoStrings.join(" | ") };
        } catch (err) {
          return { ok: false, reason: err.message };
        }
      }
    }

    return { ok: false, reason: `No audio track found for "${langCode}"` };
  }

  async function setAudioLanguage(langCode) {
    let result;
    for (let attempt = 0; attempt < 5; attempt++) {
      result = await trySetAudioLanguage(langCode);
      const reason = result.reason || "";
      const retryable =
        reason === "Audio track API unavailable" ||
        reason === "Audio tracks are not available yet" ||
        reason === "No alternate audio tracks on this video";
      if (
        result.ok ||
        !retryable ||
        attempt === 4
      ) {
        return result;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return result;
  }

  function setSubtitleLanguage(mode, langCode) {
    const player = getPlayer();
    if (!player || typeof player.setOption !== "function") {
      return { ok: false, reason: "Player captions API unavailable" };
    }

    try {
      if (mode === "off") {
        player.setOption("captions", "track", {});
        if (typeof player.unloadModule === "function") {
          player.unloadModule("captions");
          player.unloadModule("cc");
        }
        return { ok: true };
      }

      player.loadModule("captions");
      const tracklist = player.getOption("captions", "tracklist") || [];

      // Prefer exact match, then prefix match (e.g. ar-SA for ar), then non-ASR over ASR
      const matching = tracklist.filter((t) =>
        matchesLang(t.languageCode, langCode) || matchesLang(t.languageName, langCode)
      );

      if (matching.length === 0) {
        return { ok: false, reason: `No subtitle track found for "${langCode}"` };
      }

      matching.sort((a, b) => {
        const aExact = (a.languageCode || "").toLowerCase() === langCode.toLowerCase() ? 0 : 1;
        const bExact = (b.languageCode || "").toLowerCase() === langCode.toLowerCase() ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
        const aAsr = a.kind === "asr" ? 1 : 0;
        const bAsr = b.kind === "asr" ? 1 : 0;
        return aAsr - bAsr;
      });

      player.setOption("captions", "track", matching[0]);
      return { ok: true, track: matching[0].languageCode };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }

  async function getCaptionTracks() {
    const player = getPlayer();
    let tracks = [];

    try {
      const resp = player?.getPlayerResponse?.();
      tracks = resp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    } catch (_) {}

    if (tracks.length === 0 && window.ytInitialPlayerResponse) {
      tracks =
        window.ytInitialPlayerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks ||
        [];
    }

    return tracks;
  }

  function getVideoMetadata() {
    const player = getPlayer();
    let details = null;
    try {
      details = player?.getPlayerResponse?.()?.videoDetails ||
        window.ytInitialPlayerResponse?.videoDetails ||
        null;
    } catch (_) {}

    return {
      title: typeof details?.title === "string" ? details.title : "",
      channel: typeof details?.author === "string"
        ? details.author
        : (typeof details?.channelTitle === "string" ? details.channelTitle : "")
    };
  }

  function extractJson3Events(raw) {
    if (typeof raw !== "string") return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed.events) ? parsed.events : [];
    } catch (_) {
      return [];
    }
  }

  function sortCaptionTracks(tracks, langCode) {
    return tracks.sort((a, b) => {
      const aExact = (a.languageCode || "").toLowerCase() === langCode.toLowerCase() ? 0 : 1;
      const bExact = (b.languageCode || "").toLowerCase() === langCode.toLowerCase() ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      return (a.kind === "asr" ? 1 : 0) - (b.kind === "asr" ? 1 : 0);
    });
  }

  function cachedTimedtext(videoId, langCode, humanOnly = false, afterSequence = 0) {
    for (const [key, raw] of timedtextCache.entries()) {
      const metadata = timedtextMetadata.get(key);
      if (key.startsWith(`${videoId}:`) && matchesLang(key.slice(videoId.length + 1), langCode) &&
          (!humanOnly || metadata?.human) && (metadata?.sequence || 0) >= afterSequence) {
        return raw;
      }
    }
    return "";
  }

  async function captureCaptionTrack(track, langCode, translationLang, useCustomSubs, humanOnly = false) {
    const player = getPlayer();
    if (!player || typeof player.setOption !== "function" || typeof player.loadModule !== "function") {
      throw new Error("Player captions API unavailable.");
    }
    const videoId = getVideoId();
    const afterSequence = timedtextSequence + 1;
    let previousTrack;
    let previousTrackKnown = false;
    try {
      if (typeof player.getOption === "function") {
        previousTrack = player.getOption("captions", "track");
        previousTrackKnown = previousTrack != null;
      }
    } catch (error) {
      console.warn("[YT Lang Loop] Could not read the previous caption track:", error.message);
    }
    try {
      player.loadModule("captions");
      let tracklist = [];
      try {
        tracklist = player.getOption?.("captions", "tracklist") || [];
      } catch (error) {
        console.warn("[YT Lang Loop] Could not read the player caption tracklist:", error.message);
      }
      const selected = tracklist.find(candidate =>
        (track.vssId && candidate.vssId === track.vssId) ||
        (candidate.languageCode === track.languageCode && (candidate.kind || "") === (track.kind || ""))
      ) || track;
      player.setOption("captions", "track", translationLang
        ? { ...selected, translationLanguage: { languageCode: translationLang } }
        : selected);
      for (let i = 0; i < 15; i++) {
        const raw = cachedTimedtext(videoId, langCode, humanOnly, afterSequence);
        if (raw) return raw;
        if (getVideoId() !== videoId) throw new Error("Video changed while loading captions.");
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      const raw = cachedTimedtext(videoId, langCode, humanOnly, afterSequence);
      if (raw) return raw;
      throw new Error(`Could not capture "${langCode}" captions from YouTube.`);
    } finally {
      if (getVideoId() === videoId) {
        if (useCustomSubs || customSubsActive ||
            (previousTrackKnown && Object.keys(previousTrack).length === 0)) {
          const restored = setSubtitleLanguage("off", "");
          if (!restored.ok) console.warn("[YT Lang Loop] Could not turn off captions:", restored.reason);
        } else if (previousTrackKnown) {
          player.setOption("captions", "track", previousTrack);
        } else {
          console.warn("[YT Lang Loop] Could not restore the previous caption track.");
        }
      }
    }
  }

  async function fetchSubtitlesForLang(langCode, options = {}) {
    const videoId = getVideoId();
    if (!videoId) return { ok: false, reason: "No video ID" };

    let tracks = await getCaptionTracks();
    if (options.humanOnly) {
      for (let attempt = 0; tracks.length === 0 && attempt < 3 && getVideoId() === videoId; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 200));
        tracks = await getCaptionTracks();
      }
    }
    const eligible = options.humanOnly ? tracks.filter(track => track.kind !== "asr") : tracks;
    const codeMatches = eligible.filter(t => matchesLang(t.languageCode, langCode));
    const nameMatches = eligible.filter(t =>
      (!t.languageCode || t.languageCode.toLowerCase() === "und") &&
      matchesLang(t.name?.simpleText, langCode)
    );
    const matching = [
      ...sortCaptionTracks(codeMatches, langCode),
      ...sortCaptionTracks(nameMatches, langCode)
    ];

    if (options.humanOnly && matching.length === 0) {
      return { ok: false, reason: `No human "${langCode}" caption track found.` };
    }
    const cached = options.humanOnly ? "" : cachedTimedtext(videoId, langCode);
    if (cached) {
      return { ok: true, raw: cached, events: extractJson3Events(cached),
        metadata: getVideoMetadata(), videoId, lang: langCode };
    }

    for (const track of matching) {
      try {
        const url = new URL(track.baseUrl, window.location.origin);
        url.host = window.location.host;
        url.searchParams.set("fmt", "json3");
        const res = await origFetch(url.toString(), { credentials: "include" });
        if (res.ok) {
          const text = await res.text();
          if (text && text.trim().length > 0) {
            cacheTimedtext(`${videoId}:${langCode.toLowerCase()}`, text, { human: track.kind !== "asr" });
            return {
              ok: true,
              raw: text,
              events: extractJson3Events(text),
              metadata: getVideoMetadata(),
              videoId,
              lang: langCode
            };
          }
        }
      } catch (_) {}
    }

    for (const track of matching) {
      try {
        const raw = await captureCaptionTrack(track, langCode, null, options.useCustomSubs, options.humanOnly);
        return { ok: true, raw, events: extractJson3Events(raw),
          metadata: getVideoMetadata(), videoId, lang: langCode };
      } catch (error) {
        console.warn("[YT Lang Loop] Could not capture caption track:", error.message);
      }
    }

    return { ok: false, reason: `Could not load "${langCode}" subtitles for this video` };
  }

  async function generateBilingualSrt(sourceLang = "en", targetLang = "ar", useCustomSubs = false) {
    const tracks = await getCaptionTracks();
    if (tracks.length === 0) throw new Error("No captions available for this video.");
    const videoId = getVideoId();
    const findBestTrack = lang => sortCaptionTracks(
      tracks.filter(t => matchesLang(t.languageCode, lang)), lang
    )[0];
    let sourceTrack = findBestTrack(sourceLang);
    const humanTargets = tracks.filter(t => t.kind !== "asr" && matchesLang(t.languageCode, targetLang));
    let targetTrack = sortCaptionTracks(humanTargets, targetLang)[0] || findBestTrack(targetLang);
    let sourceTlang = null;
    let targetTlang = null;
    if (!sourceTrack && targetTrack?.isTranslatable) {
      sourceTrack = targetTrack;
      sourceTlang = sourceLang;
    }
    if (!targetTrack && sourceTrack?.isTranslatable) {
      targetTrack = sourceTrack;
      targetTlang = targetLang;
    }
    if (!sourceTrack || !targetTrack) {
      const fallback = tracks.find(t => t.isTranslatable);
      if (!fallback) throw new Error("No translatable caption track available.");
      if (!sourceTrack) { sourceTrack = fallback; sourceTlang = sourceLang; }
      if (!targetTrack) { targetTrack = fallback; targetTlang = targetLang; }
    }

    const fetchTrack = async (track, lang, tlang) => {
      const cached = cachedTimedtext(videoId, lang);
      if (cached) {
        const parsed = parseCapturedCaptionCues(cached);
        if (parsed.length) return parsed;
      }
      let reason = "Empty caption response (YouTube may require a pot token).";
      try {
        const url = new URL(track.baseUrl, window.location.origin);
        url.host = window.location.host;
        url.searchParams.set("fmt", "json3");
        if (tlang) url.searchParams.set("tlang", tlang);
        const response = await origFetch(url.toString(), { credentials: "include" });
        if (!response.ok) throw new Error(`Failed to fetch captions (${response.status})`);
        const text = await response.text();
        const parsed = parseCapturedCaptionCues(text);
        if (parsed.length) return parsed;
      } catch (error) {
        reason = error?.message || String(error);
      }
      try {
        const raw = await captureCaptionTrack(track, lang, tlang, useCustomSubs);
        const parsed = parseCapturedCaptionCues(raw);
        if (parsed.length) return parsed;
        throw new Error("Captured captions contained no readable cues.");
      } catch (error) {
        throw new Error(`${reason} ${error?.message || String(error)}`);
      }
    };

    const sourceCues = await fetchTrack(sourceTrack, sourceLang, sourceTlang);
    const targetCues = await fetchTrack(targetTrack, targetLang, targetTlang);
    return buildPairedSrt(sourceCues, targetCues);
  }

  function parseCapturedCaptionCues(raw) {
    if (typeof raw !== "string" || !raw.trim()) return [];
    if (raw.trim().startsWith("{")) {
      try {
        return parseJson3Events(JSON.parse(raw).events || []);
      } catch (_) {
        return [];
      }
    }
    const doc = new DOMParser().parseFromString(raw, "text/xml");
    return Array.from(doc.querySelectorAll("text, p")).map(node => {
      const isParagraph = node.tagName.toLowerCase() === "p";
      const startMs = Number(node.getAttribute(isParagraph ? "t" : "start")) * (isParagraph ? 1 : 1000);
      const durationMs = Number(node.getAttribute(isParagraph ? "d" : "dur")) * (isParagraph ? 1 : 1000);
      return { startMs, endMs: startMs + (durationMs || 2000), text: node.textContent.trim() };
    }).filter(cue => Number.isFinite(cue.startMs) && cue.text);
  }

function parseJson3Events(events) {
  const raw = [];
  for (const ev of events) {
    if (!ev.segs || typeof ev.tStartMs !== "number") continue;
    const text = ev.segs
      .map((s) => s.utf8 || "")
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;

    const startMs = ev.tStartMs;
    const endMs = startMs + (ev.dDurationMs || 2000);
    raw.push({ startMs, endMs, text });
  }

  // Prevent ASR cues from overlapping the next cue
  for (let i = 0; i < raw.length - 1; i++) {
    if (raw[i].endMs > raw[i + 1].startMs) {
      raw[i].endMs = raw[i + 1].startMs;
    }
  }
  return raw;
}

function buildPairedSrt(sourceCues, targetCues) {
  const lines = [];
  let index = 1;

  for (const src of sourceCues) {
    // Match by midpoint overlap (handles both exact auto-translate & separate native tracks)
    const matchingTargets = targetCues.filter((tgt) => {
      const overlap = Math.min(src.endMs, tgt.endMs) - Math.max(src.startMs, tgt.startMs);
      return overlap > Math.min(src.endMs - src.startMs, tgt.endMs - tgt.startMs) * 0.3;
    });

    const targetText = matchingTargets.map((t) => t.text).join(" ").trim();
    const start = formatSrtTime(src.startMs);
    const end = formatSrtTime(src.endMs);

    lines.push(`${index++}\n${start} --> ${end}\n${src.text}\n`);
    if (targetText) {
      lines.push(`${index++}\n${start} --> ${end}\n${targetText}\n`);
    }
  }

  return lines.join("\n");
}

function formatSrtTime(ms) {
  const totalMs = Math.max(0, Math.floor(ms));
  const hours = String(Math.floor(totalMs / 3600000)).padStart(2, "0");
  const minutes = String(Math.floor((totalMs % 3600000) / 60000)).padStart(2, "0");
  const seconds = String(Math.floor((totalMs % 60000) / 1000)).padStart(2, "0");
  const millis = String(totalMs % 1000).padStart(3, "0");
  return `${hours}:${minutes}:${seconds},${millis}`;
}

  function getCapabilities(targetLang, sourceLang) {
    const player = getPlayer();
    const audioTracks = player?.getAvailableAudioTracks?.() || [];
    const hasTargetAudio = audioTracks.some((t) =>
      inspectAudioTrack(t).some((s) => matchesLang(s, targetLang))
    );
    const hasSourceAudio = audioTracks.some((t) =>
      inspectAudioTrack(t).some((s) => matchesLang(s, sourceLang))
    );

    const video = document.querySelector("video.html5-main-video") || document.querySelector("video");
    const currentId = getVideoId();
    const liveResponse = player?.getPlayerResponse?.();
    const initialResponse = window.ytInitialPlayerResponse?.videoDetails?.videoId === currentId
      ? window.ytInitialPlayerResponse
      : null;
    const playerResponse =
      (liveResponse?.videoDetails?.videoId === currentId ? liveResponse : null) ||
      initialResponse ||
      liveResponse;
    const liveVideoId = player?.getVideoData?.()?.video_id || "";
    const responseId = playerResponse?.videoDetails?.videoId || "";
    const activeId = liveVideoId || responseId;
    const idMatches = !currentId || !activeId || activeId === currentId;
    const hasTrackApi = typeof player?.getAvailableAudioTracks === "function";
    const ready = Boolean(player && idMatches &&
      (!hasTrackApi || Boolean(playerResponse) || (video && video.readyState >= 1)));

    return {
      audioTrackCount: audioTracks.length,
      hasTargetAudio,
      hasSourceAudio,
      ready
    };
  }

  async function getReadyCapabilities(targetLang, sourceLang) {
    let caps;
    for (let attempt = 0; attempt < 5; attempt++) {
      caps = getCapabilities(targetLang, sourceLang);
      if ((caps.ready && caps.audioTrackCount > 1) || attempt === 4) return caps;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return caps;
  }

  window.addEventListener("message", async (event) => {
    if (event.source !== window || !event.data || event.data.source !== SOURCE_CONTENT) {
      return;
    }

    const { id, action, payload } = event.data;
    let result = null;

    if (action === "FETCH_SOURCE_EVENTS" || action === "FETCH_SUBTITLES") {
      result = await fetchSubtitlesForLang(payload.langCode, { useCustomSubs: payload.useCustomSubs });
    } else if (action === "FETCH_HUMAN_TARGET_EVENTS") {
      result = await fetchSubtitlesForLang(payload.langCode, { humanOnly: true, useCustomSubs: payload.useCustomSubs });
    } else if (action === "GENERATE_BILINGUAL_SRT") {
      try {
        const srt = await generateBilingualSrt(
          payload?.sourceLang || "en",
          payload?.targetLang || "ar",
          payload?.useCustomSubs === true
        );
        result = { ok: true, srt };
      } catch (err) {
        result = { ok: false, reason: err?.message || "Could not generate bilingual subtitles" };
      }
    } else if (action === "APPLY_PASS") {
      const audioRes = await setAudioLanguage(payload.audioLang);
      customSubsActive = payload.useCustomSubs === true;
      const subRes = payload.useCustomSubs
        ? setSubtitleLanguage("off", "")
        : setSubtitleLanguage(payload.subMode, payload.subLang);
      if (payload.unmutePlayer === true) {
        try {
          const player = getPlayer();
          if (player?.isMuted?.()) player.unMute?.();
        } catch (error) {
          console.warn("[YT Lang Loop] Could not unmute the player:", error);
        }
      }
      const caps = getCapabilities(payload.targetLang, payload.sourceLang);
      result = { audioRes, subRes, caps };
    } else if (action === "GET_CAPABILITIES") {
      result = await getReadyCapabilities(payload.targetLang, payload.sourceLang);
    }

    window.postMessage({ source: SOURCE_PAGE, id, result }, "*");
  });
})();