const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createHarness(player, fetch = async () => ({ ok: true, text: async () => "{}" })) {
  let retries = 0;
  let messageListener;
  const messages = [];
  const window = {
    location: {
      href: "https://www.youtube.com/watch?v=video1",
      origin: "https://www.youtube.com",
      host: "www.youtube.com"
    },
    fetch,
    addEventListener(type, listener) { if (type === "message") messageListener = listener; },
    postMessage(message) { messages.push(message); }
  };
  class XMLHttpRequest {}
  XMLHttpRequest.prototype.open = function () {};
  XMLHttpRequest.prototype.send = function () {};
  const context = {
    window, XMLHttpRequest, URL, console,
    location: window.location,
    fetch(...args) { return window.fetch(...args); },
    document: { getElementById() { return player; }, querySelector() { return player; } },
    setTimeout(callback) { retries++; callback(); }
  };
  const source = fs.readFileSync(path.join(__dirname, "..", "injected.js"), "utf8")
    .replace(/\}\)\(\);\s*$/, `
      globalThis.testHooks = {
        setAudioLanguage, getReadyCapabilities, handleCapturedTimedtext, timedtextCache,
        fetchSubtitlesForLang, generateBilingualSrt
      };
    })();`);
  vm.runInNewContext(source, context);
  return {
    ...context.testHooks, window, messages, retries: () => retries,
    applyPass(payload) {
      return messageListener({ source: window, data: {
        source: "yt-lang-loop-content", id: 1, action: "APPLY_PASS", payload
      } });
    }
  };
}

test("APPLY_PASS unmutes the player only when requested and muted", async () => {
  let muted = true;
  let unmutes = 0;
  const h = createHarness({
    getAvailableAudioTracks: () => [{ id: "ar" }, { id: "en" }],
    getAudioTrack: () => ({ id: "ar" }),
    setOption() {},
    isMuted: () => muted,
    unMute() { unmutes++; muted = false; }
  });
  const payload = { audioLang: "ar", subMode: "off", sourceLang: "ar", targetLang: "en" };
  await h.applyPass({ ...payload, unmutePlayer: false });
  assert.equal(unmutes, 0);
  await h.applyPass({ ...payload, unmutePlayer: true });
  assert.equal(unmutes, 1);
  await h.applyPass({ ...payload, unmutePlayer: true });
  assert.equal(unmutes, 1);
});

test("does not retry when available tracks do not include the requested language", async () => {
  let calls = 0;
  const h = createHarness({
    getAvailableAudioTracks() {
      calls++;
      return [{ id: "en" }, { id: "fr" }];
    }
  });
  const result = await h.setAudioLanguage("ar");
  assert.equal(result.reason, 'No audio track found for "ar"');
  assert.equal(calls, 1);
  assert.equal(h.retries(), 0);
});

test("retries when audio tracks are not available yet", async () => {
  let calls = 0;
  const track = { id: "ar" };
  const h = createHarness({
    getAvailableAudioTracks() {
      calls++;
      return calls < 3 ? [] : [{ id: "en" }, track];
    },
    getAudioTrack() { return track; }
  });
  const result = await h.setAudioLanguage("ar");
  assert.equal(result.ok, true);
  assert.equal(calls, 3);
  assert.equal(h.retries(), 2);
});

test("rechecks a single initializing track and detects language codes despite localized names", async () => {
  let calls = 0;
  const target = { languageCode: "ar-SA", getLanguageInfo: () => ({ name: "العربية" }) };
  const player = {
    getAvailableAudioTracks() {
      return ++calls < 3 ? [{ id: "en" }] : [{ id: "en" }, target];
    },
    getAudioTrack: () => target
  };
  const h = createHarness(player);
  const caps = await h.getReadyCapabilities("ar", "en");
  assert.equal(caps.audioTrackCount, 2);
  assert.equal(caps.hasTargetAudio, true);
  calls = 0;
  assert.equal((await h.setAudioLanguage("ar")).ok, true);
  assert.equal(calls, 3);
});

test("zero audio tracks are ready only once the player response is available", async () => {
  const ready = await createHarness({
    getAvailableAudioTracks: () => [],
    getPlayerResponse: () => ({ videoDetails: { videoId: "video1" } })
  }).getReadyCapabilities("ar", "en");
  assert.equal(ready.audioTrackCount, 0);
  assert.equal(ready.ready, true);
  const notReady = await createHarness({ getAvailableAudioTracks: () => [] })
    .getReadyCapabilities("ar", "en");
  assert.equal(notReady.ready, false);
});

test("stale initial or live player responses only block readiness when the live video id cannot confirm", async () => {
  const stale = { videoDetails: { videoId: "oldVideo" } };
  const h1 = createHarness({
    getAvailableAudioTracks: () => [],
    getVideoData: () => ({ video_id: "video1" }),
    readyState: 1
  });
  h1.window.ytInitialPlayerResponse = stale;
  assert.equal((await h1.getReadyCapabilities("ar", "en")).ready, true);

  const h2 = createHarness({
    getAvailableAudioTracks: () => [],
    getPlayerResponse: () => stale,
    readyState: 1
  });
  assert.equal((await h2.getReadyCapabilities("ar", "en")).ready, false);

  const h3 = createHarness({ getAvailableAudioTracks: () => [], readyState: 1 });
  h3.window.ytInitialPlayerResponse = stale;
  assert.equal((await h3.getReadyCapabilities("ar", "en")).ready, true);
});

test("caps captured and directly fetched timedtext without evicting on replacement", async () => {
  const player = {
    getPlayerResponse() {
      return { captions: { playerCaptionsTracklistRenderer: { captionTracks: [
        { languageCode: "ar", baseUrl: "https://www.youtube.com/api/timedtext?lang=ar" }
      ] } } };
    }
  };
  const h = createHarness(player);
  for (let i = 0; i < 12; i++) {
    h.handleCapturedTimedtext(`https://www.youtube.com/api/timedtext?v=old${i}&lang=en`, "captions");
  }
  h.handleCapturedTimedtext("https://www.youtube.com/api/timedtext?v=old0&lang=en", "updated");
  assert.equal(h.timedtextCache.size, 12);
  assert.equal(h.timedtextCache.has("old1:en"), true);
  h.window.location.href = "https://www.youtube.com/watch?v=video13";
  assert.equal((await h.fetchSubtitlesForLang("ar")).ok, true);
  assert.equal(h.timedtextCache.size, 12);
  assert.equal(h.timedtextCache.has("old0:en"), false);
  assert.equal(h.timedtextCache.has("video13:ar"), true);
});

test("bilingual generation uses the original fetch without recapturing timedtext", async () => {
  const player = {
    getPlayerResponse() {
      return { captions: { playerCaptionsTracklistRenderer: { captionTracks: [
        { languageCode: "en", baseUrl: "https://www.youtube.com/api/timedtext?lang=en" },
        { languageCode: "ar", baseUrl: "https://www.youtube.com/api/timedtext?lang=ar" }
      ] } } };
    }
  };
  let fetchCount = 0;
  const text = JSON.stringify({ events: [
    { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "test" }] }
  ] });
  const fetch = async () => {
    fetchCount++;
    return { ok: true, text: async () => text, clone() { return this; } };
  };
  const h = createHarness(player, fetch);
  const srt = await h.generateBilingualSrt("en", "ar");
  assert.match(srt, /test/);
  assert.equal(fetchCount, 2);
  assert.equal(h.messages.length, 0);
  assert.equal(h.timedtextCache.size, 0);
});

test("bilingual generation reuses source cache and captures a pot-protected translation", async () => {
  const sourceTrack = {
    languageCode: "en", isTranslatable: true, baseUrl: "https://www.youtube.com/api/timedtext?lang=en"
  };
  const selected = [];
  const unloaded = [];
  let h;
  const player = {
    getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [sourceTrack] } } }),
    getOption(_module, name) { return name === "tracklist" ? [sourceTrack] : {}; },
    loadModule() {},
    unloadModule(name) { unloaded.push(name); },
    setOption(_module, _name, track) {
      selected.push(track);
      if (track.translationLanguage) {
        h.handleCapturedTimedtext("https://www.youtube.com/api/timedtext?v=video1&lang=en&tlang=ar", target);
      }
    }
  };
  const source = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "hello" }] }] });
  const target = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "مرحبا" }] }] });
  const urls = [];
  h = createHarness(player, async url => {
    urls.push(new URL(url));
    return { ok: true, text: async () => "" };
  });
  h.handleCapturedTimedtext("https://www.youtube.com/api/timedtext?v=video1&lang=en", source);
  const srt = await h.generateBilingualSrt("en", "ar", true);
  assert.match(srt, /hello/);
  assert.match(srt, /مرحبا/);
  assert.equal(urls.length, 1);
  assert.equal(urls[0].searchParams.get("tlang"), "ar");
  assert.equal(selected[0].translationLanguage.languageCode, "ar");
  assert.deepEqual(unloaded, ["captions", "cc"]);
  assert.deepEqual(Object.keys(selected.at(-1)), []);
});

test("human-only caption fetch ignores an ASR cache and prefers a human track", async () => {
  const tracks = [
    { languageCode: "ar", kind: "asr", baseUrl: "https://www.youtube.com/api/timedtext?track=asr" },
    { languageCode: "ar-SA", baseUrl: "https://www.youtube.com/api/timedtext?track=human" }
  ];
  const urls = [];
  const h = createHarness({
    getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } })
  }, async url => {
    urls.push(new URL(url));
    return { ok: true, text: async () => '{"events":[]}' };
  });
  h.handleCapturedTimedtext("https://www.youtube.com/api/timedtext?v=video1&lang=ar&kind=asr", "asr");
  const result = await h.fetchSubtitlesForLang("ar", { humanOnly: true });
  assert.equal(result.ok, true);
  assert.equal(urls[0].searchParams.get("track"), "human");
  tracks.pop();
  assert.equal((await h.fetchSubtitlesForLang("ar", { humanOnly: true })).ok, false);
});

test("caption capture restores a previously selected native track", async () => {
  const sourceTrack = { languageCode: "en", baseUrl: "https://www.youtube.com/api/timedtext?lang=en" };
  const targetTrack = { languageCode: "ar", baseUrl: "https://www.youtube.com/api/timedtext?lang=ar" };
  const previous = { languageCode: "fr" };
  const selected = [];
  let h;
  const raw = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "test" }] }] });
  const player = {
    getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: {
      captionTracks: [sourceTrack, targetTrack]
    } } }),
    getOption(_module, name) { return name === "tracklist" ? [sourceTrack, targetTrack] : previous; },
    loadModule() {},
    setOption(_module, _name, track) {
      selected.push(track);
      if (track.languageCode === "ar") {
        h.handleCapturedTimedtext("https://www.youtube.com/api/timedtext?v=video1&lang=ar", raw);
      }
    }
  };
  h = createHarness(player, async () => ({ ok: true, text: async () => "" }));
  h.handleCapturedTimedtext("https://www.youtube.com/api/timedtext?v=video1&lang=en", raw);
  await h.generateBilingualSrt("en", "ar");
  assert.equal(selected.at(-1), previous);
});

test("caption fetch prefers language codes over misleading names and uses the mobile host", async () => {
  const tracks = [
    { languageCode: "en-US", name: { simpleText: "English (translated from Arabic)" }, baseUrl: "https://www.youtube.com/api/timedtext?track=english" },
    { languageCode: "ar-SA", kind: "asr", baseUrl: "https://www.youtube.com/api/timedtext?track=arabic-auto" },
    { languageCode: "ar-SA", baseUrl: "https://www.youtube.com/api/timedtext?track=arabic-manual" },
    { languageCode: "ar", kind: "asr", baseUrl: "https://www.youtube.com/api/timedtext?track=arabic-exact" }
  ];
  const player = { getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } }) };
  const urls = [];
  const h = createHarness(player, async url => {
    urls.push(new URL(url));
    return { ok: true, text: async () => '{"events":[]}' };
  });
  h.window.location.host = "m.youtube.com";
  h.window.location.origin = "https://m.youtube.com";
  h.window.location.href = "https://m.youtube.com/watch?v=video1";
  assert.equal((await h.fetchSubtitlesForLang("ar")).ok, true);
  assert.equal(urls[0].host, "m.youtube.com");
  assert.equal(urls[0].searchParams.get("track"), "arabic-exact");

  h.window.location.href = "https://m.youtube.com/watch?v=video2";
  tracks.pop();
  assert.equal((await h.fetchSubtitlesForLang("ar")).ok, true);
  assert.equal(urls[1].searchParams.get("track"), "arabic-manual");
  h.window.location.href = "https://m.youtube.com/watch?v=video3";
  tracks.splice(1);
  assert.equal((await h.fetchSubtitlesForLang("ar")).ok, false);
  assert.equal(urls.length, 2);
});

test("caption fetch tries other matching tracks when the preferred track fails", async () => {
  const tracks = [
    { languageCode: "ar", baseUrl: "https://www.youtube.com/api/timedtext?track=exact" },
    { languageCode: "ar-SA", baseUrl: "https://www.youtube.com/api/timedtext?track=regional" },
    { name: { simpleText: "Arabic" }, baseUrl: "https://www.youtube.com/api/timedtext?track=name" }
  ];
  const player = { getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } }) };
  const requested = [];
  const h = createHarness(player, async url => {
    const track = new URL(url).searchParams.get("track");
    requested.push(track);
    return { ok: track === "name", text: async () => '{"events":[]}' };
  });
  assert.equal((await h.fetchSubtitlesForLang("ar")).ok, true);
  assert.deepEqual(requested, ["exact", "regional", "name"]);
});

test("bilingual generation selects regional language tracks and prefers exact and manual tracks", async () => {
  const tracks = [
    { languageCode: "en-US", kind: "asr", baseUrl: "https://www.youtube.com/api/timedtext?track=en-auto" },
    { languageCode: "en-US", baseUrl: "https://www.youtube.com/api/timedtext?track=en-manual" },
    { languageCode: "ar-SA", baseUrl: "https://www.youtube.com/api/timedtext?track=ar-regional" },
    { languageCode: "ar", kind: "asr", baseUrl: "https://www.youtube.com/api/timedtext?track=ar-exact" }
  ];
  const player = { getPlayerResponse: () => ({ captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } }) };
  const urls = [];
  const h = createHarness(player, async url => {
    urls.push(new URL(url));
    return { ok: true, text: async () => JSON.stringify({ events: [
      { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "test" }] }
    ] }) };
  });
  h.window.location.host = "m.youtube.com";
  await h.generateBilingualSrt("en", "ar");
  assert.deepEqual(urls.map(url => url.searchParams.get("track")), ["en-manual", "ar-regional"]);
  assert.ok(urls.every(url => url.host === "m.youtube.com" && !url.searchParams.has("tlang")));
  urls.length = 0;
  tracks.pop();
  await h.generateBilingualSrt("en", "ar");
  assert.deepEqual(urls.map(url => url.searchParams.get("track")), ["en-manual", "ar-regional"]);
  assert.ok(urls.every(url => !url.searchParams.has("tlang")));
});
