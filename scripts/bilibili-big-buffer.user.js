// ==UserScript==
// @name         Bilibili 超大缓冲预加载增强 (MSE + 并发预取)
// @namespace    https://local.userscript/bilibili-big-buffer
// @version      1.0.0
// @description  拉大 Bilibili DASH/MSE 前向缓冲水位、拦截前向缓冲驱逐并开启 .m4s 并发 Range 预取缓存，配合 MDR Browser 时间膨胀与高倍速关键帧解码畅享超高倍速播放
// @match        *://www.bilibili.com/video/*
// @match        *://www.bilibili.com/list/*
// @match        *://www.bilibili.com/bangumi/play/*
// @match        *://www.bilibili.com/cheese/play/*
// @match        *://www.bilibili.com/festival/*
// @match        *://www.bilibili.com/medialist/play/*
// @match        *://player.bilibili.com/*
// @match        *://m.bilibili.com/video/*
// @match        *://m.bilibili.com/bangumi/play/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  const GUARD_KEY = '__mdrBiliBigBufferInstalled__';
  if (window[GUARD_KEY]) return;
  window[GUARD_KEY] = true;

  const CFG_KEY = 'mdr_bili_bigbuf_cfg_v1';
  const PRESET_SECONDS = [300, 600, 1800, 120, 0]; // 0 = disabled
  const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB speculative Range block
  const MAX_CONCURRENCY = 3;
  const MAX_CACHE_BYTES = 192 * 1024 * 1024; // 192 MiB rolling raw-byte cache
  const PREFETCH_HORIZON_VIDEO = 96 * 1024 * 1024; // 96 MiB ahead
  const PREFETCH_HORIZON_AUDIO = 16 * 1024 * 1024; // 16 MiB ahead
  const SPOOF_AHEAD_SEC = 4.5;

  const DEFAULT_CFG = {
    targetSec: 300,
    prefetch: true,
    keepBehindSec: 30,
  };

  function loadCfg() {
    try {
      const raw = window.localStorage.getItem(CFG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          targetSec:
            typeof parsed.targetSec === 'number' && parsed.targetSec >= 0
              ? parsed.targetSec
              : DEFAULT_CFG.targetSec,
          prefetch: parsed.prefetch !== false,
          keepBehindSec:
            typeof parsed.keepBehindSec === 'number'
              ? parsed.keepBehindSec
              : DEFAULT_CFG.keepBehindSec,
        };
      }
    } catch (_) {}
    return { ...DEFAULT_CFG };
  }

  function saveCfg() {
    try {
      window.localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    } catch (_) {}
  }

  const cfg = loadCfg();

  // Save native APIs before site code loads
  const origFetch = window.fetch.bind(window);
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origXhrSend = XMLHttpRequest.prototype.send;
  const origAddSourceBuffer =
    typeof MediaSource !== 'undefined' && MediaSource.prototype.addSourceBuffer;
  const origSbRemove =
    typeof SourceBuffer !== 'undefined' && SourceBuffer.prototype.remove;
  const origSbAppend =
    typeof SourceBuffer !== 'undefined' && SourceBuffer.prototype.appendBuffer;
  const origSbBufferedDesc =
    typeof SourceBuffer !== 'undefined'
      ? Object.getOwnPropertyDescriptor(SourceBuffer.prototype, 'buffered')
      : null;
  const origVideoBufferedDesc =
    typeof HTMLMediaElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'buffered')
      : null;

  // Runtime state
  const trackedSourceBuffers = new WeakMap(); // sb -> { mime, isAudio, mediaSource, quotaReliefUntil }
  const recentRanges = new Map(); // streamKey -> [{ range, ts }]
  let loopGuardTripped = false;
  let activeVideo = null;
  let totalCacheBytes = 0;
  let cacheHits = 0;
  let lastUrl = location.href;

  // Stream prefetch cache: streamKey -> { url, totalSize, isAudio, blocks: Map<blockStart, { data: Uint8Array, lastTouch: number }>, inFlight: Set<blockStart>, lastCursor: number, failed: boolean }
  const streamCaches = new Map();

  function getActiveVideo() {
    if (activeVideo && activeVideo.isConnected && activeVideo.readyState >= 1) {
      return activeVideo;
    }
    const videos = document.querySelectorAll('video');
    let best = null;
    for (const v of videos) {
      if (!best) best = v;
      if (v.src || v.currentSrc || (v.duration && Number.isFinite(v.duration))) {
        best = v;
        if (!v.paused) break;
      }
    }
    if (best) activeVideo = best;
    return best;
  }

  function getRealBuffered(sb) {
    return origSbBufferedDesc && origSbBufferedDesc.get
      ? origSbBufferedDesc.get.call(sb)
      : null;
  }

  function getRealVideoBuffered(video) {
    return origVideoBufferedDesc && origVideoBufferedDesc.get
      ? origVideoBufferedDesc.get.call(video)
      : video.buffered;
  }

  function getEffectiveTargetSec(video) {
    if (!cfg.targetSec || cfg.targetSec <= 0) return 0;
    const rate = video && video.playbackRate > 1 ? video.playbackRate : 1;
    // Automatically boost target buffer when high speed is active
    const scaled = rate >= 8 ? Math.max(cfg.targetSec, 600) : cfg.targetSec;
    const dur =
      video && Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : 3600;
    return Math.min(scaled, Math.max(30, dur));
  }

  function extractStreamKey(rawUrl) {
    try {
      const u = new URL(rawUrl, location.href);
      // Same pathname uniquely identifies the .m4s track even if query auth params stay constant
      return u.origin + u.pathname;
    } catch (_) {
      return String(rawUrl || '').split('?')[0];
    }
  }

  function isBiliM4sUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    return /\.m4s(?:$|\?)/i.test(rawUrl);
  }

  function parseRangeHeader(val) {
    if (!val || typeof val !== 'string') return null;
    const m = /^bytes=(\d+)-(\d+)$/i.exec(val.trim());
    if (!m) return null;
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      return null;
    }
    return { start, end, length: end - start + 1 };
  }

  function parseContentRangeTotal(headerVal) {
    if (!headerVal) return 0;
    const m = /\/(\d+)$/.exec(headerVal.trim());
    return m ? Number(m[1]) : 0;
  }

  function recordRangeForLoopGuard(streamKey, start, end) {
    if (loopGuardTripped || cfg.targetSec <= 0) return;
    if (end - start < 16384) return; // ignore tiny init/sidx headers
    const now = Date.now();
    let list = recentRanges.get(streamKey);
    if (!list) {
      list = [];
      recentRanges.set(streamKey, list);
    }
    const key = `${start}-${end}`;
    let dupCount = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      if (now - list[i].ts > 4500) {
        list.splice(0, i + 1);
        break;
      }
      if (list[i].key === key) dupCount++;
    }
    list.push({ key, ts: now });
    if (list.length > 24) list.shift();
    if (dupCount >= 2) {
      loopGuardTripped = true;
      console.warn(
        '[MDR BiliBigBuffer] Detected repeated .m4s Range request; disabling buffered watermark spoof (keeping remove-guard + concurrent prefetcher active).',
      );
    }
  }

  // ── Cache Eviction & Slicing ───────────────────────────────────────────────

  function evictCacheIfNeeded(activeStreamKey, keepFromOffset) {
    // First prune already-consumed blocks behind current playback cursor
    for (const [key, sc] of streamCaches.entries()) {
      const floor =
        key === activeStreamKey
          ? Math.max(0, keepFromOffset - 2 * 1024 * 1024)
          : Infinity;
      for (const [bStart, entry] of sc.blocks.entries()) {
        if (bStart + entry.data.byteLength <= floor) {
          totalCacheBytes -= entry.data.byteLength;
          sc.blocks.delete(bStart);
        }
      }
    }

    // If still above MAX_CACHE_BYTES, drop oldest blocks across all streams
    if (totalCacheBytes <= MAX_CACHE_BYTES) return;
    const allEntries = [];
    for (const [key, sc] of streamCaches.entries()) {
      for (const [bStart, entry] of sc.blocks.entries()) {
        allEntries.push({ key, sc, bStart, entry });
      }
    }
    allEntries.sort((a, b) => a.entry.lastTouch - b.entry.lastTouch);
    for (const item of allEntries) {
      if (totalCacheBytes <= MAX_CACHE_BYTES * 0.78) break;
      totalCacheBytes -= item.entry.data.byteLength;
      item.sc.blocks.delete(item.bStart);
    }
  }

  function tryReadFromCache(sc, start, end) {
    if (!sc || sc.blocks.size === 0) return null;
    const needed = end - start + 1;
    // Gather overlapping blocks sorted by start
    const hits = [];
    for (const [bStart, entry] of sc.blocks.entries()) {
      const bEnd = bStart + entry.data.byteLength - 1;
      if (bEnd >= start && bStart <= end) {
        hits.push({ bStart, bEnd, entry });
      }
    }
    if (hits.length === 0) return null;
    hits.sort((a, b) => a.bStart - b.bStart);

    // Check full contiguous coverage of [start, end]
    let cursor = start;
    for (const h of hits) {
      if (h.bStart > cursor) return null;
      if (h.bEnd >= cursor) {
        cursor = h.bEnd + 1;
        if (cursor > end) break;
      }
    }
    if (cursor <= end) return null;

    // Fast path: single block covers entire request
    if (hits.length === 1 && hits[0].bStart <= start && hits[0].bEnd >= end) {
      const h = hits[0];
      h.entry.lastTouch = Date.now();
      const off = start - h.bStart;
      return h.entry.data.slice(off, off + needed);
    }

    // Assemble across multiple blocks
    const out = new Uint8Array(needed);
    let writePos = 0;
    let cur = start;
    const now = Date.now();
    for (const h of hits) {
      if (h.bEnd < cur) continue;
      if (h.bStart > end) break;
      const takeStart = Math.max(cur, h.bStart);
      const takeEnd = Math.min(end, h.bEnd);
      const srcOff = takeStart - h.bStart;
      const len = takeEnd - takeStart + 1;
      out.set(h.entry.data.subarray(srcOff, srcOff + len), writePos);
      h.entry.lastTouch = now;
      writePos += len;
      cur = takeEnd + 1;
      if (cur > end) break;
    }
    return writePos === needed ? out : null;
  }

  function schedulePrefetch(sc, fromByte) {
    if (!cfg.prefetch || cfg.targetSec <= 0 || !sc || sc.failed) return;
    if (sc.totalSize > 0 && fromByte >= sc.totalSize) return;

    const horizon = sc.isAudio ? PREFETCH_HORIZON_AUDIO : PREFETCH_HORIZON_VIDEO;
    const alignStart = Math.floor(fromByte / CHUNK_SIZE) * CHUNK_SIZE;
    const maxOffset =
      sc.totalSize > 0
        ? Math.min(sc.totalSize - 1, fromByte + horizon)
        : fromByte + horizon;

    for (
      let bStart = alignStart;
      bStart <= maxOffset && sc.inFlight.size < MAX_CONCURRENCY;
      bStart += CHUNK_SIZE
    ) {
      if (sc.blocks.has(bStart) || sc.inFlight.has(bStart)) continue;
      if (totalCacheBytes >= MAX_CACHE_BYTES) {
        evictCacheIfNeeded(sc.key, sc.lastCursor);
        if (totalCacheBytes >= MAX_CACHE_BYTES) break;
      }
      const bEnd =
        sc.totalSize > 0
          ? Math.min(sc.totalSize - 1, bStart + CHUNK_SIZE - 1)
          : bStart + CHUNK_SIZE - 1;
      if (bEnd < bStart) break;

      sc.inFlight.add(bStart);
      const targetUrl = sc.url;
      origFetch(targetUrl, {
        method: 'GET',
        headers: { Range: `bytes=${bStart}-${bEnd}` },
        credentials: 'omit',
        mode: 'cors',
      })
        .then(async (resp) => {
          if (resp.status === 416) {
            const total = parseContentRangeTotal(
              resp.headers.get('content-range'),
            );
            if (total > 0) sc.totalSize = total;
            return;
          }
          if (resp.status !== 206 && resp.status !== 200) {
            if (resp.status === 403 || resp.status === 404) {
              sc.failed = true;
            }
            return;
          }
          const total = parseContentRangeTotal(
            resp.headers.get('content-range'),
          );
          if (total > 0) sc.totalSize = total;
          const buf = await resp.arrayBuffer();
          const data = new Uint8Array(buf);
          if (data.byteLength === 0) return;

          // Only store if this stream is still current
          if (streamCaches.get(sc.key) === sc) {
            evictCacheIfNeeded(sc.key, sc.lastCursor);
            sc.blocks.set(bStart, { data, lastTouch: Date.now() });
            totalCacheBytes += data.byteLength;
          }
        })
        .catch(() => {})
        .finally(() => {
          sc.inFlight.delete(bStart);
        });
    }
  }

  function getOrCreateStreamCache(url, range) {
    const key = extractStreamKey(url);
    let sc = streamCaches.get(key);
    if (!sc) {
      // Heuristic: smaller range chunks or known audio track identifiers
      const isAudio =
        /-1-302\d\d\.m4s/i.test(url) ||
        /audio/i.test(key) ||
        (range && range.length < 250 * 1024 && range.start > 0);
      sc = {
        key,
        url,
        totalSize: 0,
        isAudio,
        blocks: new Map(),
        inFlight: new Set(),
        lastCursor: range ? range.start : 0,
        failed: false,
      };
      streamCaches.set(key, sc);
      // Cap total tracked streams
      if (streamCaches.size > 6) {
        const oldestKey = streamCaches.keys().next().value;
        if (oldestKey && oldestKey !== key) {
          const old = streamCaches.get(oldestKey);
          if (old) {
            for (const e of old.blocks.values()) {
              totalCacheBytes -= e.data.byteLength;
            }
          }
          streamCaches.delete(oldestKey);
        }
      }
    } else {
      sc.url = url;
      if (range) sc.lastCursor = range.start;
    }
    return sc;
  }

  // ── Hook 1: MediaSource & SourceBuffer.buffered / remove / appendBuffer ────

  if (origAddSourceBuffer) {
    MediaSource.prototype.addSourceBuffer = function (mimeType) {
      const sb = origAddSourceBuffer.call(this, mimeType);
      const mime = String(mimeType || '').toLowerCase();
      trackedSourceBuffers.set(sb, {
        mime,
        isAudio: mime.startsWith('audio/'),
        mediaSource: this,
        quotaReliefUntil: 0,
      });
      return sb;
    };
  }

  if (origSbBufferedDesc && origSbBufferedDesc.get) {
    Object.defineProperty(SourceBuffer.prototype, 'buffered', {
      configurable: true,
      enumerable: true,
      get() {
        const real = origSbBufferedDesc.get.call(this);
        if (!cfg.targetSec || cfg.targetSec <= 0 || loopGuardTripped) {
          return real;
        }
        const meta = trackedSourceBuffers.get(this);
        if (meta && Date.now() < meta.quotaReliefUntil) {
          return real;
        }
        const video = getActiveVideo();
        if (!video || video.seeking) return real;
        const duration = video.duration;
        if (!Number.isFinite(duration) || duration <= 0) return real;

        let len = 0;
        try {
          len = real.length;
        } catch (_) {
          return real;
        }
        if (len === 0) return real;

        const ct = video.currentTime || 0;
        const targetSec = getEffectiveTargetSec(video);

        // Locate the buffered range containing currentTime
        let activeIdx = -1;
        let realStart = 0;
        let realEnd = 0;
        for (let i = 0; i < len; i++) {
          const s = real.start(i);
          const e = real.end(i);
          if (ct >= s - 0.5 && ct <= e + 0.5) {
            activeIdx = i;
            realStart = s;
            realEnd = e;
            break;
          }
        }
        if (activeIdx === -1) return real;

        const ahead = realEnd - ct;
        const remainingToEos = duration - realEnd;
        // Stop spoofing once we hit targetSec or nearly buffered to video end
        if (ahead <= SPOOF_AHEAD_SEC + 1.5 || ahead >= targetSec || remainingToEos <= 2.5) {
          return real;
        }

        const spoofedEnd = Math.min(realEnd, ct + SPOOF_AHEAD_SEC);
        if (spoofedEnd <= realStart + 0.5) return real;

        const starts = new Array(len);
        const ends = new Array(len);
        for (let i = 0; i < len; i++) {
          starts[i] = real.start(i);
          ends[i] = i === activeIdx ? spoofedEnd : real.end(i);
        }

        return {
          get length() {
            return len;
          },
          start(i) {
            if (i < 0 || i >= len) {
              throw new DOMException(
                'The index provided is greater than or equal to the maximum bound.',
                'IndexSizeError',
              );
            }
            return starts[i];
          },
          end(i) {
            if (i < 0 || i >= len) {
              throw new DOMException(
                'The index provided is greater than or equal to the maximum bound.',
                'IndexSizeError',
              );
            }
            return ends[i];
          },
        };
      },
    });
  }

  if (origSbRemove) {
    SourceBuffer.prototype.remove = function (start, end) {
      if (!cfg.targetSec || cfg.targetSec <= 0) {
        return origSbRemove.call(this, start, end);
      }
      const meta = trackedSourceBuffers.get(this);
      const video = getActiveVideo();
      if (!video || video.seeking || (meta && Date.now() < meta.quotaReliefUntil)) {
        return origSbRemove.call(this, start, end);
      }
      const ct = video.currentTime || 0;
      const dur = Number.isFinite(video.duration) ? video.duration : Infinity;
      const isFullClear = start <= 0.1 && end >= dur - 1;
      if (isFullClear) {
        return origSbRemove.call(this, start, end);
      }
      // Allow trimming old history far behind playhead
      const safeKeepBehind = Math.max(15, cfg.keepBehindSec);
      if (end <= ct - safeKeepBehind) {
        return origSbRemove.call(this, start, end);
      }
      // Block aggressive forward buffer pruning; trim only the old behind-playhead portion if overlapping
      if (start < ct - safeKeepBehind && end > ct - safeKeepBehind && end <= ct) {
        return origSbRemove.call(this, start, ct - safeKeepBehind);
      }
      // Silently skip forward pruning and emit a synthetic updateend so DASH state machine doesn't hang
      queueMicrotask(() => {
        try {
          this.dispatchEvent(new Event('update'));
          this.dispatchEvent(new Event('updateend'));
        } catch (_) {}
      });
    };
  }

  if (origSbAppend) {
    SourceBuffer.prototype.appendBuffer = function (data) {
      try {
        return origSbAppend.call(this, data);
      } catch (err) {
        if (err && err.name === 'QuotaExceededError') {
          const meta = trackedSourceBuffers.get(this);
          if (meta) {
            // Pause spoofing & remove-shield for 8s so player can evict cleanly
            meta.quotaReliefUntil = Date.now() + 8000;
          }
        }
        throw err;
      }
    };
  }

  // ── Hook 2: fetch() Interceptor + Speculative Range Prefetch ───────────────

  window.fetch = function (input, init) {
    try {
      const url =
        typeof input === 'string'
          ? input
          : input && typeof input.url === 'string'
            ? input.url
            : '';

      if (isBiliM4sUrl(url)) {
        let rangeVal = null;
        if (init && init.headers) {
          if (init.headers instanceof Headers) {
            rangeVal = init.headers.get('Range') || init.headers.get('range');
          } else if (Array.isArray(init.headers)) {
            for (const [k, v] of init.headers) {
              if (String(k).toLowerCase() === 'range') {
                rangeVal = v;
                break;
              }
            }
          } else if (typeof init.headers === 'object') {
            for (const k of Object.keys(init.headers)) {
              if (k.toLowerCase() === 'range') {
                rangeVal = init.headers[k];
                break;
              }
            }
          }
        } else if (input instanceof Request) {
          rangeVal = input.headers.get('Range') || input.headers.get('range');
        }

        const range = parseRangeHeader(rangeVal);
        if (range) {
          const sc = getOrCreateStreamCache(url, range);
          recordRangeForLoopGuard(sc.key, range.start, range.end);

          if (cfg.prefetch && cfg.targetSec > 0 && range.length >= 8192) {
            const cached = tryReadFromCache(sc, range.start, range.end);
            // Trigger background lookahead right away
            schedulePrefetch(sc, range.end + 1);
            if (cached) {
              cacheHits++;
              const totalStr = sc.totalSize > 0 ? String(sc.totalSize) : '*';
              const headers = new Headers({
                'Content-Type': sc.isAudio ? 'audio/mp4' : 'video/mp4',
                'Content-Length': String(cached.byteLength),
                'Content-Range': `bytes ${range.start}-${range.end}/${totalStr}`,
                'Accept-Ranges': 'bytes',
              });
              return Promise.resolve(
                new Response(cached, {
                  status: 206,
                  statusText: 'Partial Content',
                  headers,
                }),
              );
            }
          }

          // Cache miss: run native fetch and capture totalSize from Content-Range
          return origFetch(input, init).then((resp) => {
            try {
              const total = parseContentRangeTotal(
                resp.headers.get('content-range'),
              );
              if (total > 0) sc.totalSize = total;
              if (cfg.prefetch && cfg.targetSec > 0 && range.length >= 8192) {
                schedulePrefetch(sc, range.end + 1);
              }
            } catch (_) {}
            return resp;
          });
        }
      }
    } catch (_) {}
    return origFetch(input, init);
  };

  // ── Hook 3: XMLHttpRequest Interceptor (fallback for XHR-based chunks) ─────

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__mdrUrl = typeof url === 'string' ? url : String(url || '');
    this.__mdrMethod = String(method || 'GET').toUpperCase();
    this.__mdrRange = null;
    return origXhrOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (String(name || '').toLowerCase() === 'range') {
      this.__mdrRange = String(value || '');
    }
    return origXhrSetHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.send = function (body) {
    try {
      if (
        this.__mdrMethod === 'GET' &&
        isBiliM4sUrl(this.__mdrUrl) &&
        this.__mdrRange
      ) {
        const range = parseRangeHeader(this.__mdrRange);
        if (range) {
          const sc = getOrCreateStreamCache(this.__mdrUrl, range);
          recordRangeForLoopGuard(sc.key, range.start, range.end);

          if (
            cfg.prefetch &&
            cfg.targetSec > 0 &&
            range.length >= 8192 &&
            this.responseType === 'arraybuffer'
          ) {
            const cached = tryReadFromCache(sc, range.start, range.end);
            schedulePrefetch(sc, range.end + 1);
            if (cached) {
              cacheHits++;
              const xhr = this;
              const ab = cached.buffer.slice(
                cached.byteOffset,
                cached.byteOffset + cached.byteLength,
              );
              const totalStr = sc.totalSize > 0 ? String(sc.totalSize) : '*';
              const contentRange = `bytes ${range.start}-${range.end}/${totalStr}`;
              const headersMap = {
                'content-type': sc.isAudio ? 'audio/mp4' : 'video/mp4',
                'content-length': String(ab.byteLength),
                'content-range': contentRange,
                'accept-ranges': 'bytes',
              };
              queueMicrotask(() => {
                try {
                  Object.defineProperty(xhr, 'readyState', {
                    configurable: true,
                    value: 4,
                  });
                  Object.defineProperty(xhr, 'status', {
                    configurable: true,
                    value: 206,
                  });
                  Object.defineProperty(xhr, 'statusText', {
                    configurable: true,
                    value: 'Partial Content',
                  });
                  Object.defineProperty(xhr, 'response', {
                    configurable: true,
                    value: ab,
                  });
                  Object.defineProperty(xhr, 'responseURL', {
                    configurable: true,
                    value: sc.url,
                  });
                  xhr.getResponseHeader = (k) =>
                    headersMap[String(k || '').toLowerCase()] || null;
                  xhr.getAllResponseHeaders = () =>
                    Object.entries(headersMap)
                      .map(([k, v]) => `${k}: ${v}`)
                      .join('\r\n');
                  xhr.dispatchEvent(new Event('readystatechange'));
                  xhr.dispatchEvent(
                    new ProgressEvent('progress', {
                      lengthComputable: true,
                      loaded: ab.byteLength,
                      total: ab.byteLength,
                    }),
                  );
                  xhr.dispatchEvent(
                    new ProgressEvent('load', {
                      lengthComputable: true,
                      loaded: ab.byteLength,
                      total: ab.byteLength,
                    }),
                  );
                  xhr.dispatchEvent(
                    new ProgressEvent('loadend', {
                      lengthComputable: true,
                      loaded: ab.byteLength,
                      total: ab.byteLength,
                    }),
                  );
                } catch (_) {}
              });
              return;
            }
          }

          this.addEventListener(
            'load',
            () => {
              try {
                const total = parseContentRangeTotal(
                  this.getResponseHeader('content-range'),
                );
                if (total > 0) sc.totalSize = total;
                if (cfg.prefetch && cfg.targetSec > 0 && range.length >= 8192) {
                  schedulePrefetch(sc, range.end + 1);
                }
              } catch (_) {}
            },
            { once: true },
          );
        }
      }
    } catch (_) {}
    return origXhrSend.call(this, body);
  };

  // ── Subtle Player HUD Badge ────────────────────────────────────────────────

  const BADGE_ID = 'mdr-bili-bigbuf-badge';

  function resetForNavigation() {
    loopGuardTripped = false;
    activeVideo = null;
    recentRanges.clear();
    for (const sc of streamCaches.values()) {
      for (const e of sc.blocks.values()) {
        totalCacheBytes -= e.data.byteLength;
      }
    }
    streamCaches.clear();
    totalCacheBytes = 0;
  }

  function ensureBadge() {
    if (!document.body) return null;
    const host =
      document.querySelector('.bpx-player-video-area') ||
      document.querySelector('.bilibili-player-video-wrap') ||
      document.querySelector('#bilibili-player');
    if (!host) return null;

    let badge = document.getElementById(BADGE_ID);
    if (!badge) {
      badge = document.createElement('button');
      badge.id = BADGE_ID;
      badge.type = 'button';
      badge.style.cssText = [
        'position:absolute',
        'top:10px',
        'right:12px',
        'z-index:99999',
        'padding:4px 9px',
        'border:1px solid rgba(255,255,255,0.18)',
        'border-radius:999px',
        'background:rgba(16,18,24,0.58)',
        'backdrop-filter:blur(8px)',
        'color:#eef2ff',
        'font:500 11.5px/1.2 system-ui,-apple-system,Segoe UI,sans-serif',
        'font-variant-numeric:tabular-nums',
        'cursor:pointer',
        'opacity:0.35',
        'transition:opacity 0.2s,background 0.2s',
        'user-select:none',
        'pointer-events:auto',
      ].join(';');
      badge.addEventListener('mouseenter', () => {
        badge.style.opacity = '0.96';
        badge.style.background = 'rgba(16,18,24,0.84)';
      });
      badge.addEventListener('mouseleave', () => {
        badge.style.opacity = '0.35';
        badge.style.background = 'rgba(16,18,24,0.58)';
      });
      badge.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (e.shiftKey) {
          cfg.prefetch = !cfg.prefetch;
        } else {
          const idx = PRESET_SECONDS.indexOf(cfg.targetSec);
          cfg.targetSec =
            PRESET_SECONDS[(idx + 1 + PRESET_SECONDS.length) % PRESET_SECONDS.length];
          if (cfg.targetSec > 0) loopGuardTripped = false;
        }
        saveCfg();
        updateBadge();
      });
      badge.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        cfg.prefetch = !cfg.prefetch;
        saveCfg();
        updateBadge();
      });
      host.appendChild(badge);
    } else if (badge.parentElement !== host) {
      host.appendChild(badge);
    }
    return badge;
  }

  function updateBadge() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      resetForNavigation();
    }
    const badge = ensureBadge();
    if (!badge) return;
    const video = getActiveVideo();
    let aheadSec = 0;
    let fullyBuffered = false;
    if (video) {
      const buf = getRealVideoBuffered(video);
      const ct = video.currentTime || 0;
      const dur = video.duration;
      if (buf && buf.length) {
        for (let i = 0; i < buf.length; i++) {
          if (ct >= buf.start(i) - 0.5 && ct <= buf.end(i) + 0.5) {
            aheadSec = Math.max(0, buf.end(i) - ct);
            if (Number.isFinite(dur) && dur > 0 && dur - buf.end(i) <= 2.5) {
              fullyBuffered = true;
            }
            break;
          }
        }
      }
    }

    const mb = (totalCacheBytes / (1024 * 1024)).toFixed(0);
    if (!cfg.targetSec) {
      badge.textContent = '大缓冲: 关';
      badge.title = '点击开启 B站大缓冲预设（120s / 300s / 600s / 整集）';
      return;
    }
    const tgtLabel = cfg.targetSec >= 1800 ? '整集' : `${cfg.targetSec}s`;
    const bufPart = fullyBuffered
      ? `已全缓冲 (+${Math.round(aheadSec)}s)`
      : `缓冲 +${Math.round(aheadSec)}s / ${tgtLabel}`;
    const prefPart = cfg.prefetch ? ` · 预取 ${mb}MB` : ' · 预取关';
    badge.textContent = bufPart + prefPart;
    badge.title =
      `左键切换目标缓冲（当前 ${tgtLabel}）| 右键或 Shift+左键开关 .m4s 并发预取` +
      ` | 缓存命中 ${cacheHits} 次` +
      (loopGuardTripped ? ' | 水位保护已自动触发' : '');
  }

  window.setInterval(updateBadge, 1000);
})();
