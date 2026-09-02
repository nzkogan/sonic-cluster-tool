// reccobeats-features.js
// Replacement for Spotify's deprecated GET /audio-features.
// Drop-in: same 7 feature names the clustering already uses.
//
// Usage (inside the app, after Liked Songs are loaded):
//
//   const result = await fetchReccoBeatsFeatures(trackIds, (done, total) => {
//     progressBar.update(done, total);   // your existing Win95 bar
//   });
//   result.features   -> Map<spotifyTrackId, { energy, valence, ... }>
//   result.missing    -> Array<spotifyTrackId>  (no ReccoBeats entry — flag, exclude from fit)
//   result.errors     -> Array<{ batch, status, message }>  (batches that failed after retries)
//
// Before running on the full library, verify the response shape once:
//
//   await reccoBeatsSanityCheck("1lYmkw2x3n0YFHd9ynIppB");
//
// It logs the raw response and whether the Spotify ID was recovered from it.
// If it reports "could not recover Spotify ID", the API shape has changed —
// adjust extractSpotifyId() below and nothing else.

const RECCOBEATS_URL = "https://api.reccobeats.com/v1/audio-features";
const BATCH_SIZE = 40;          // ReccoBeats max per request
const MAX_RETRIES = 5;
const BASE_BACKOFF_MS = 1000;   // 1s, 2s, 4s, 8s, 16s
const POLITE_DELAY_MS = 150;    // small gap between batches; free API, be nice

// The 7 features the clustering consumes. Order matters nowhere, but
// this list is the contract with the scaler/IndexedDB schema.
const FEATURE_KEYS = [
  "energy",
  "valence",
  "acousticness",
  "instrumentalness",
  "speechiness",
  "danceability",
  "loudness",
];

/**
 * Fetch audio features for a list of Spotify track IDs.
 *
 * @param {string[]} trackIds      Plain Spotify IDs (22 chars), NOT "spotify:track:..." URIs.
 * @param {(done:number, total:number)=>void} [onProgress]
 * @returns {Promise<{features: Map<string, object>, missing: string[], errors: object[]}>}
 */
export async function fetchReccoBeatsFeatures(trackIds, onProgress) {
  const ids = normalizeIds(trackIds);
  const features = new Map();
  const missing = [];
  const errors = [];

  const batches = chunk(ids, BATCH_SIZE);
  let done = 0;

  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b];
    let items;
    try {
      items = await fetchBatchWithRetry(batch, b);
    } catch (err) {
      errors.push({ batch: b, status: err.status ?? null, message: String(err.message || err) });
      // Whole batch failed: treat every ID in it as missing so the caller
      // can retry later rather than silently dropping them.
      missing.push(...batch);
      done += batch.length;
      onProgress?.(done, ids.length);
      continue;
    }

    // Index what came back by recovered Spotify ID.
    const seen = new Set();
    for (const item of items) {
      const spotifyId = extractSpotifyId(item);
      if (!spotifyId) continue;
      const vec = pickFeatures(item);
      if (!vec) continue;
      features.set(spotifyId, vec);
      seen.add(spotifyId);
    }

    // Anything requested but not returned has no ReccoBeats entry.
    for (const id of batch) {
      if (!seen.has(id)) missing.push(id);
    }

    done += batch.length;
    onProgress?.(done, ids.length);

    if (b < batches.length - 1) await sleep(POLITE_DELAY_MS);
  }

  return { features, missing, errors };
}

/**
 * One-off shape check. Run this in the console before the full fetch.
 */
export async function reccoBeatsSanityCheck(spotifyId = "1lYmkw2x3n0YFHd9ynIppB") {
  const res = await fetch(`${RECCOBEATS_URL}?ids=${encodeURIComponent(spotifyId)}`, {
    headers: { Accept: "application/json" },
  });
  const body = await res.json().catch(() => null);
  console.log("[ReccoBeats] HTTP", res.status);
  console.log("[ReccoBeats] raw body:", body);

  const items = unwrapItems(body);
  if (!items.length) {
    console.warn("[ReccoBeats] no items returned — either this track has no entry or the wrapper key changed. Check raw body above.");
    return false;
  }
  const first = items[0];
  const recovered = extractSpotifyId(first);
  const vec = pickFeatures(first);
  console.log("[ReccoBeats] recovered Spotify ID:", recovered, recovered === spotifyId ? "(match)" : "(MISMATCH)");
  console.log("[ReccoBeats] feature vector:", vec);
  if (!recovered) console.error("[ReccoBeats] could not recover Spotify ID — adjust extractSpotifyId()");
  if (!vec) console.error("[ReccoBeats] missing one or more of the 7 features — adjust pickFeatures()");
  return Boolean(recovered && vec);
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

async function fetchBatchWithRetry(batch, batchIndex) {
  let attempt = 0;
  for (;;) {
    let res;
    try {
      res = await fetch(`${RECCOBEATS_URL}?ids=${batch.map(encodeURIComponent).join(",")}`, {
        headers: { Accept: "application/json" },
      });
    } catch (networkErr) {
      // fetch() itself threw — offline, DNS, CORS, etc.
      if (attempt >= MAX_RETRIES) throw networkErr;
      await sleep(backoff(attempt++));
      continue;
    }

    if (res.ok) {
      const body = await res.json();
      return unwrapItems(body);
    }

    // 429 (rate limit) and 5xx are retryable. Honor Retry-After if present.
    if ((res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
      const retryAfter = Number(res.headers.get("Retry-After"));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt);
      console.warn(`[ReccoBeats] batch ${batchIndex} got ${res.status}, retrying in ${wait}ms`);
      await sleep(wait);
      attempt++;
      continue;
    }

    const err = new Error(`ReccoBeats batch ${batchIndex} failed: HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
}

// ReccoBeats wraps results in { content: [...] }. Tolerate a bare array or
// a couple of other plausible wrapper names in case the shape drifts.
function unwrapItems(body) {
  if (!body) return [];
  if (Array.isArray(body)) return body;
  for (const key of ["content", "audio_features", "audioFeatures", "data", "items"]) {
    if (Array.isArray(body[key])) return body[key];
  }
  return [];
}

// ReccoBeats returns its own UUID as `id`. The Spotify ID lives in `href`
// as "https://open.spotify.com/track/<id>". Check that first, then fall
// back to any field that looks like a raw 22-char Spotify ID.
const SPOTIFY_ID_RE = /^[0-9A-Za-z]{22}$/;
function extractSpotifyId(item) {
  if (!item || typeof item !== "object") return null;

  if (typeof item.href === "string") {
    const m = item.href.match(/track\/([0-9A-Za-z]{22})/);
    if (m) return m[1];
  }
  for (const key of ["spotifyId", "spotify_id", "spotifyTrackId", "id"]) {
    const v = item[key];
    if (typeof v === "string" && SPOTIFY_ID_RE.test(v)) return v;
  }
  return null;
}

function pickFeatures(item) {
  const out = {};
  for (const k of FEATURE_KEYS) {
    const v = Number(item[k]);
    if (!Number.isFinite(v)) return null;   // any missing feature => unusable row
    out[k] = v;
  }
  return out;
}

function normalizeIds(trackIds) {
  const out = [];
  const seen = new Set();
  for (const raw of trackIds) {
    if (!raw) continue;
    // accept "spotify:track:xxx", full URLs, or bare IDs
    const id = String(raw).replace(/^spotify:track:/, "").replace(/^.*\/track\//, "").split("?")[0];
    if (SPOTIFY_ID_RE.test(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function backoff(attempt) {
  return BASE_BACKOFF_MS * 2 ** attempt;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
