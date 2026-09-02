# Sonic Cluster Tool — Spec to Build

> **STATUS (Sept 2026): Feature 1 is BLOCKED. Feature 2 is buildable. See "Data Source Blocker" below.**

## Data Source Blocker

Spotify deprecated `GET /audio-features` and `GET /audio-analysis` on 2024-11-27 for all apps without a pre-existing quota extension. This app is in the cut-off group — both endpoints return 403. Confirmed Sept 2026: PKCE login and Liked Songs fetch still work; the audio features pass returns nothing.

**Consequences:**

- **v2 clustering** depends on `/audio-features` and cannot refresh until the data source is swapped. Fix: replace with ReccoBeats (see `SPEC_v2.md` → Audio Features). This is a prerequisite for everything below.
- **Feature 1 (Section-Level Audio Analysis)** depends entirely on `/audio-analysis`. There is no free drop-in replacement — section/bar/beat structure requires processing actual audio, and Spotify also removed preview clips for new apps in the same purge. **Feature 1 is parked** until an audio source exists. Spec is retained below as written so it can be revived without re-deriving it.
- **Feature 2 (Drag and Drop UI)** does not depend on audio analysis. Per the existing fallback rule, the view renders list mode and hides the polygon toggle when analysis is absent. **Feature 2 is buildable now.**

**Revised build order** (supersedes the list at the bottom of this document):

1. Swap audio-features source to ReccoBeats; full Recycle to repopulate (v2 fix, not a new feature)
2. Drag and drop view layout + bucket rendering (list mode)
3. Selection model (single + CTRL+Click)
4. Drag behavior + signal model + IndexedDB write
5. Undo (CTRL+Z, session-only)
6. 'Look at the Light' wipe + animation
7. *— parked —* Feature 1 items (audio analysis fetch, complexity scoring, polygons, Pong, toggles) pending an audio source

---

## Overview

This document specifies two features to be built on top of the v2 foundation:

1. **Section-Level Audio Analysis** — per-track complexity scoring using Spotify's audio analysis endpoint, visualized as polygon nodes overlaid on existing views
2. **Drag and Drop UI** — a dedicated view for human-in-the-loop cluster refinement via weighted signal accumulation

These features share architectural dependencies: both write to IndexedDB, both interact with the scatter plot's polygon overlay system, and drag training data has a dedicated wipe path separate from the main Recycle flow. Cross-references are noted explicitly throughout.

---

## Feature 1: Section-Level Audio Analysis

> **PARKED — blocked on data source. See Data Source Blocker above. Spec retained as written.**

### Goal

Enrich each track with a complexity score derived from Spotify's audio analysis endpoint. Complexity captures dynamic arc direction (does the song resolve toward calm or escalate toward chaos) and weighted variance across key metrics. This score drives a polygon node visual overlay on the scatter plot and cluster grid.

---

### Data Fetching

**Endpoint:** `GET https://api.spotify.com/v1/audio-analysis/{id}`

**Granularity fetched:** All available granularity — segments, tatums, beats, bars, sections. Store everything. Interactions (e.g. beat-level complexity) are out of scope for this build but the raw data should be available for future use without re-fetching.

**Batch size:** 100 tracks per batch (Spotify's actual maximum). This reduces API calls from ~450 to ~90 for a 9,000 song library.

**Rate limit strategy:** No special throttling required beyond the 100-track batch size. Monitor for 429 responses and implement exponential backoff if encountered.

**Trigger:**
- First run: full library fetch, initiated from holding period screen (see UX below)
- Subsequent runs: re-triggered automatically during delta detection for any new songs not yet analyzed
- Manual re-fetch: available via a dedicated button (distinct from Recycle)

---

### Complexity Scoring

**Dynamic arc direction** is computed as a regression slope across all sections for each of four metrics:

- `energy`
- `loudness`
- `tempo`
- `valence`

A positive slope = escalating (toward chaos). A negative slope = resolving (toward calm). The overall arc direction is determined by the weighted average of the four slopes, with weights TBD but roughly equal to start.

**Chaos score** is defined as the weighted average variance across the same four metrics, computed at the bar level (not section level — bars give finer granularity for variance calculation). High variance across bars = high chaos score.

**Composite complexity score** combines:
- Arc direction (signed: positive = escalating, negative = resolving)
- Chaos score (unsigned magnitude)

The composite is normalized to a 0–100 scale and stored per track in IndexedDB alongside the raw section data.

**Storage schema addition (IndexedDB):**
```json
{
  "track_id": "spotify:track:abc123",
  "analysis_raw": { ...full Spotify audio analysis response... },
  "complexity_score": 73,
  "arc_direction": "escalating",
  "arc_slope": 0.42,
  "chaos_score": 61,
  "analysis_fetched_at": "2026-05-19T00:00:00Z"
}
```

---

### Holding Period UX

A dedicated full-screen state displayed during the initial batch fetch of audio analysis data.

**Visual treatment:**
- Retro aesthetic consistent with rest of app (dark background, GeoCities / Space Jam hybrid)
- ASCII art header — something like a progress terminal readout
- Windows 95 style progress bar showing batch completion (X of 90 batches)
- Estimated time remaining displayed in monospace

**Pong minigame:**
- Fully playable Pong rendered on the holding screen
- Player controls one paddle, CPU controls the other
- Score tracked for the session
- Game is decorative but genuine — player can ignore it, but it works
- Styled retro: simple rectangles, no anti-aliasing, monospace score display
- Pong persists on screen until analysis fetch completes; user is not blocked from waiting passively

**Re-trigger on delta detection:**
- If new songs are detected during delta detection and require analysis fetches, the holding screen re-appears with a smaller progress bar (delta batch only, not full library)
- Pong re-launches
- Existing analysis data is not re-fetched

---

### Polygon Node Visual

**What it is:** An SVG polygon overlaid on top of each song's existing PCA scatter plot dot. Also overlaid on cluster grid cards as a representative polygon for the cluster centroid.

**Polygon rules:**
- Number of sides maps to bucketed complexity score (deliberately de-weighted toward moderate complexity to avoid a boring bias toward 4-5 sided polygons):
  - 3 sides (triangle): complexity 0–10
  - 4 sides (square): complexity 11–25
  - 5 sides (pentagon): complexity 26–45
  - 6 sides (hexagon): complexity 46–65
  - 7 sides (heptagon): complexity 66–82
  - 8 sides (octagon): complexity 83–100
- Polygon size maps to typicality score (more typical = larger polygon within cluster)
- Polygon sits on top of existing scatter plot dot; dot remains as base layer
- Color inherited from cluster color assignment

**Cluster grid cards:**
- Representative polygon computed from cluster centroid's complexity score
- Size fixed (not typicality-mapped) at card level — typicality mapping applies per-song only

**Toggle:**
- Polygon overlay is toggleable in both scatter plot and drag and drop views
- Default state: ON
- Toggle control: retro-styled checkbox or button consistent with app aesthetic
- Toggle state persisted in IndexedDB (user preference)

---

## Feature 2: Drag and Drop UI

### Goal

A dedicated view for human-in-the-loop cluster refinement. Users drag songs between cluster buckets to register disagreement with the algorithm's assignments. Each drag accumulates a weighted signal stored in IndexedDB. Signal persists across sessions and influences future clustering runs as a post-fit override layer.

---

### Route

`#/dragdrop`

---

### Layout

All clusters displayed simultaneously as spatial buckets on one screen. This preserves topology awareness — the user can see the whole cluster landscape while dragging, not just source and destination.

**Bucket layout:**
- Grid of cluster buckets, each labeled with cluster name
- Each bucket contains its songs, displayed as polygon nodes by default (toggleable to list view)
- Polygon toggle: same control as scatter plot, state shared and synced
- Buckets are scrollable if song count exceeds visible area

**Song representation within buckets:**
- Default: polygon node (inherits complexity/typicality visual from Feature 1)
- Toggle: simple song list rows (title, artist, typicality score)
- Toggle is per-session, not persisted

---

### Selection

- Single click: select one song
- CTRL+Click: add song to selection (multi-select)
- Click on empty bucket area: deselect all
- Selected songs highlighted visually (retro highlight treatment — think Windows 95 selected file state)

---

### Drag Behavior

- Drag selected song(s) from source bucket to destination bucket
- On drop: weighted signal recorded (see Signal Model below)
- Visual feedback on drag: ghost image of selected songs follows cursor
- Drop target bucket highlights on hover during drag
- Invalid drop (same bucket): no-op, no signal recorded

---

### Signal Model

**What a drag registers:**
- Source cluster ID
- Destination cluster ID
- Track ID(s)
- Timestamp
- Weight: starts at 1.0 per drag event, accumulates additively per track

**How signal influences clustering:**
- Signal is a post-fit override layer, not a centroid initialization influence
- After a KMeans fit runs, tracks with accumulated drag signal above a threshold are reassigned to their signal-indicated cluster rather than their algorithm-assigned cluster
- Threshold TBD — start at cumulative weight ≥ 2.0 (i.e. dragged at least twice to the same destination)
- Conflicting signals (dragged to cluster A twice, then cluster B once) resolved by highest cumulative weight
- Signal model stored in IndexedDB:
```json
{
  "track_id": "spotify:track:abc123",
  "signals": [
    { "from_cluster": 3, "to_cluster": 7, "weight": 1.0, "timestamp": "..." },
    { "from_cluster": 3, "to_cluster": 7, "weight": 1.0, "timestamp": "..." }
  ],
  "resolved_cluster": 7,
  "resolved_weight": 2.0
}
```

---

### Undo

- CTRL+Z undoes the last drag action within the current session
- Undo removes the signal entry from the in-memory undo stack and reverses the visual assignment
- Undo history is session-only — not persisted in IndexedDB
- Committed signal (written to IndexedDB on drop) is reversed on undo within session
- No undo available for drags from previous sessions

---

### 'Look at the Light' — Drag Signal Wipe

**Trigger:** A dedicated icon/button labeled "Look at the Light" in the drag and drop view. Requires a hold (press and hold for ~2 seconds) to activate — a spazzy click does nothing. Progress indicator fills during hold (retro style, consistent with app aesthetic). Release before completion cancels. Inspired by Clair Obscur's hold-to-confirm menu mechanic — deliberate intent required, thematically coherent with the neuralyzer concept.

**Blast radius:** Wipes accumulated drag signal data only. The following are explicitly preserved:
- Cluster names
- Typicality history
- Centroid position snapshots
- Audio analysis data
- Song metadata and feature vectors

This is a scalpel. Recycle is the nuclear option.

**Animation sequence on trigger:**
1. Screen flashes white — sharp, sudden, full-viewport flash mimicking the Men in Black neuralyzer
2. Flash resolves to a brief animated white-out
3. Confirmation message appears in retro terminal style: `DRAG SIGNAL WIPED. YOU REMEMBER NOTHING.`
4. View resets to clean state with algorithm-only assignments restored

**No confirmation dialog** — the animation IS the confirmation. The label "Look at the Light" is the warning.

---

## Shared Architecture Notes

### IndexedDB Serialization — Scaler and Model Persistence

To prevent bugs when new songs are transformed using a cached scaler, the following must be true:

- Z-score scaler parameters (mean and standard deviation per feature) serialized as a plain JSON object:
```json
{
  "scaler": {
    "energy":          { "mean": 0.612, "std": 0.231 },
    "valence":         { "mean": 0.453, "std": 0.258 },
    "acousticness":    { "mean": 0.289, "std": 0.301 },
    "instrumentalness":{ "mean": 0.112, "std": 0.223 },
    "speechiness":     { "mean": 0.087, "std": 0.091 },
    "danceability":    { "mean": 0.574, "std": 0.178 },
    "loudness":        { "mean": -8.43, "std": 4.21  }
  }
}
```
- On deserialization, validate that all 7 keys are present and values are finite numbers before use
- If validation fails, surface error and prompt user to Recycle rather than silently producing garbage transforms
- KMeans centroids serialized as a 2D array of floats (one row per cluster, one column per feature)
- On deserialization, validate centroid matrix dimensions match current feature count (7) and cluster count (user-set k)
- Version-stamp the cached model with the app version and feature list so future feature additions invalidate stale caches gracefully

### Polygon Toggle State

- Toggle state is shared between scatter plot (`#/scatter`) and drag and drop (`#/dragdrop`) views
- Stored in IndexedDB under a `user_preferences` key
- Default: `polygon_overlay: true`

### Complexity Score Dependency

- Drag and drop polygon display requires section-level analysis to be complete
- If analysis has not been fetched, drag and drop view falls back to list representation automatically
- Toggle is hidden (not just disabled) until analysis is available, to avoid confusing a missing polygon with a bug

---

## Build Order Recommendation

> **Superseded by "Revised build order" at the top of this document. Original order kept for reference.**

1. Audio analysis fetch + storage (holding period UX + Pong)
2. Complexity scoring algorithm (regression slope + chaos score)
3. Polygon node overlay on scatter plot
4. Polygon overlay on cluster grid cards
5. Drag and drop view layout + bucket rendering
6. Selection model (single + CTRL+Click)
7. Drag behavior + signal model + IndexedDB write
8. Undo (CTRL+Z, session-only)
9. 'Look at the Light' wipe + animation
10. Polygon toggle (shared state, both views)
11. Drag view list/polygon toggle

---

*Last updated: Sept 2026 — Feature 1 parked (Spotify audio-analysis deprecation), Feature 2 buildable, build order revised*
