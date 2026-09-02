# Sonic Cluster Tool — Spec to Document (v2)

## Project Overview

A browser-based, single-file HTML/JS application that classifies ~9,000 Spotify Liked Songs by actual sonic properties rather than Spotify's cultural-association genre tags. The goal is to surface artful cross-genre correlations organically — connections that reveal genuine structural kinship in the physics of sound rather than fan overlap or cultural proximity.

**Repository:** `C:\Users\nickk\spotify project`  
**Stack:** Pure HTML/JS, no framework. Spotify Web API. Anthropic API (Claude) for naming. No backend. IndexedDB as persistence layer.  
**Spotify Client ID:** `9dfddd1968a948289080355199b2f17b`  
**Redirect URI:** `https://claude.site/`

---

## Authentication

- **Flow:** Spotify PKCE OAuth
- **Token refresh:** Handled automatically by PKCE flow, no manual re-authentication required per session
- **Scope:** Liked Songs read access, playlist read/write access

---

## Data Fetching

### Liked Songs
- Paginated batches of 20 tracks per request
- Full library fetch on first run; delta detection on subsequent sessions (see Caching)
- Progress bar rendered during fetch — retro Windows 95 aesthetic (beveled gray border, chunky fill bar, percentage text)

### Audio Features

> **DATA SOURCE CHANGE (Sept 2026):** Spotify's `GET /audio-features` returns 403 for this app (deprecated 2024-11-27 for apps without a prior quota extension). Replacement source is **ReccoBeats** (`api.reccobeats.com`, free, no auth, accepts Spotify track IDs, ~40 IDs per request). Not yet implemented — see `SPEC_build.md` → Data Source Blocker.

- Fetched in a separate pass after song list is loaded
- Same Windows 95 progress bar used for consistency
- 7 features collected per track: `energy`, `valence`, `acousticness`, `instrumentalness`, `speechiness`, `danceability`, `loudness`

**ReccoBeats migration notes:**
- Same 7 fields are returned under the same names; no mapping layer needed
- Coverage is not universal. Tracks with no ReccoBeats entry must be stored with a `features_missing: true` flag and excluded from the fit, the scatter plot, and cluster statistics. Surface the count in the UI ("X songs have no feature data") rather than failing silently.
- Values come from ReccoBeats's own model, not Spotify's, so they are not comparable to previously cached Spotify values. Migration requires a full Recycle, not a delta.
- Batch size ~40 per request (verify against current docs before implementing); ~225 requests for 9,000 songs
- Apply the same 429 / exponential backoff handling as the Spotify fetch

### Metadata Stored Per Track (IndexedDB)
- Spotify Track ID (primary key)
- Track title
- Artist(s)
- Album
- Raw audio feature values
- Z-score normalized feature values
- Cluster assignment
- Typicality score (0–100 normalized)
- Raw Euclidean distance from centroid
- Typicality history (timestamped snapshots)
- Cluster assignment history (timestamped snapshots)

---

## Clustering

### Algorithm
```python
from sklearn.cluster import KMeans
km = KMeans(n_clusters=20, init='k-means++', n_init=10, random_state=42)
km.fit(features_scaled)
```
Implemented in JS (not Python) — scikit-learn notation above is the logical reference.

### Normalization
- Z-score normalization applied to all 7 features before clustering
- Scaler cached in IndexedDB alongside KMeans model for consistent new-song transforms

### Cluster Count
- Default: 20 clusters
- User-adjustable at initialization time via input prompt
- Changing cluster count requires full refit

### Outlier Definition
- Per-cluster outlier threshold: top 15% Euclidean distance from own cluster centroid
- Displayed as diamond markers in scatter plot
- Top 1% distance outliers excluded from cluster centroid statistics (not from fit)

### Refit / Cache Reset
- Manual "Recycle" button — Space Jam website aesthetic
- Clears IndexedDB, re-fetches, re-clusters from scratch

---

## Caching (IndexedDB)

### What Is Cached
- Full song metadata and feature vectors (see above)
- Z-score scaler parameters
- KMeans model (centroids, cluster assignments)
- User-assigned cluster names
- Centroid position snapshots (timestamped, for drift tracking)
- Typicality score history per song (timestamped)
- Seed playlist definitions

### Delta Detection
- User-triggered on session start (not automatic)
- Compares current Liked Songs against cached snapshot
- New songs assigned to nearest existing centroid without refitting:
  ```js
  new_song_features_scaled = scaler.transform(new_song_features)
  cluster_id = km.predict(new_song_features_scaled)
  ```
- Result surfaced as notification: "You liked X new songs since last session — Y landed in [Cluster Name], Z are outliers"
- Notification UX: intentionally janky CSS animation — bounces around viewport like a DVD screensaver / PowerPoint Bounce entrance, then settles. Windows 98 / early PowerPoint aesthetic. Treated as a comedic Easter egg.

### Planned Caching Features (Not in v2)
- Cluster centroid drift tracking over time
- Cross-session typicality leaderboard (song typicality score changes as cluster evolves)

---

## Views & Routing

Each view has its own hash route. Single page app with client-side routing.

### 1. Cluster Grid (`#/clusters`)
- Displays all clusters as cards
- Each card shows: cluster name, track count, centroid feature profile
- Centroid features displayed as a bar visualization
- Clicking a cluster navigates to Cluster Detail view
- Cluster names: user-editable, persisted in IndexedDB. Claude API naming is **planned, not yet built**

### 2. Cluster Detail (`#/cluster/:id`)
- Song list sorted by typicality score (most typical first)
- Each song displays: title, artist, album, typicality score (0–100 normalized), raw Euclidean distance
- Outliers flagged visually
- "Sonically adjacent clusters" annotation planned (not in v2)
- Push cluster to Spotify as playlist button (upsert — checks for existing playlist by name, updates if found)

### 3. Distance Heatmap (`#/heatmap`)
- Cluster-to-cluster Euclidean distance matrix
- Color scale normalized to range of distances in current library
- Click a cell: large tooltip appears showing feature-by-feature gap breakdown between the two clusters

### 4. Seed Playlist Generator (`#/seed`)
- User selects 1–3 seed songs by searching local liked songs list (no Spotify API call)
- Finds centroid of seed song feature vectors
- Ranks all liked songs by Euclidean distance from that centroid
- Configurable result limit
- Playlist name auto-generated via Claude API call; user can rename
- Push directly to Spotify (upsert behavior)

### 5. Scatter Plot (`#/scatter`)
- Dimensionality reduction via PCA to 2 axes
- Song titles on hover only
- Outliers displayed as diamond markers, clickable to navigate to that song's cluster detail
- Color-coded by cluster assignment

---

## Visual Design System

### Aesthetic Direction
- **Primary reference:** Hybrid Space Jam website (1996) + GeoCities maximalism
- **Background:** Dark
- **ASCII art:** Used wherever appropriate as decorative and structural elements
- **Consistency:** Retro aesthetic applied uniformly across all views, not just isolated components

### Specific UI Callouts
- **Progress bar:** Windows 95 system chrome — beveled gray border, chunky segmented fill, monospace percentage readout
- **Recycle / refit button:** Space Jam website aesthetic
- **Delta notification:** DVD screensaver bounce animation, settles after N seconds. Windows 98 / PowerPoint Bounce entrance. Comedic Easter egg treatment.
- **Typography:** Monospace and/or period-appropriate web fonts
- **Navigation:** Consistent with retro aesthetic

---

## Spotify Playlist Push

- Both Cluster push and Seed Playlist push use upsert logic
- Check for existing Spotify playlist with matching name owned by user
- If found: update tracks in place
- If not found: create new playlist
- Playlist descriptions auto-populated with cluster metadata or seed song names

---

## Planned Features (Not in v2)

### Section-Level Audio Analysis
- Uses Spotify's per-track audio analysis endpoint (one API call per track)
- Complexity scoring: detecting dynamic arc direction (resolves toward calm vs. escalates toward chaos)
- Background batching approach required given volume
- "Getting to know you" holding period UX during batch processing
- Visual representation: polygon nodes where number of sides maps to compositional complexity

### Human-in-the-Loop Training (Drag and Drop)
- Drag songs between cluster buckets to refine assignments
- Each drag informs the classifier
- Designed to accumulate signal across sessions
- Persisted in IndexedDB

### Sonically Adjacent Cluster Annotations
- In Cluster Detail view: shows which other clusters share specific feature overlaps without merging them

### Claude API Cluster Naming
- Sends centroid feature values + sample of song titles to Claude
- Prompt instructs functional description rather than genre labels
- User can override and rename; name persisted in IndexedDB

### Cluster Drift Tracking
- Periodic centroid position snapshots
- Compare snapshots over time to surface taste evolution

### Keyboard Navigation
- Hotkeys for view switching and common actions (post-v2)

---

## Known Constraints / Decisions

- Spotify audio-features and audio-analysis endpoints are unavailable to this app (deprecated Nov 2024). Audio features come from ReccoBeats; section-level analysis has no current source. Spotify remains the source for auth, Liked Songs, and playlist push only.
- No backend, no database — Spotify is the persistence layer for playlists; IndexedDB handles all app state
- Scaler must be cached to ensure new songs are transformed consistently with the original fit
- Outlier exclusion from statistics is at top 1% (not 15%) — the 15% threshold is for visual flagging only
- Cluster IDs are stable across sessions via caching, enabling persistent naming and permalinks
- Re-clustering (Recycle) resets all cluster names and history

---

*Last updated: Sept 2026 — audio-features source switched to ReccoBeats (pending implementation); section analysis parked; drag-and-drop UI next*
