# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Forgotten Tracks: a browser-only static web app. It reads a user's ListenBrainz history (or opens a list made from a Last.fm export, see below), picks the tracks they played most in a chosen period and rarely or never since, and creates a private YouTube Music playlist with them. Plain HTML/CSS/JS: no build step, dependencies, `package.json`, linter or backend. `forgotten_tracks.py` is a local companion script (Python 3.8+, standard library only) that does the selection from a Last.fm export and writes a small list the app can open instead of using ListenBrainz. `README.md` (pt-BR) describes the behaviour in detail; update it when behaviour changes. UI text is pt-BR.

## Commands

```bash
# All tests (Node 18+; tests/script.test.cjs also needs python3 and is skipped without it). TZ matters: months are computed in the local time zone.
TZ=America/Sao_Paulo node --test tests/*.test.cjs

# One file / one test by name
TZ=America/Sao_Paulo node --test tests/selection.test.cjs
TZ=America/Sao_Paulo node --test --test-name-pattern="grafias" tests/selection.test.cjs

# Local script: Last.fm export(s) -> list to open in the app
python3 forgotten_tracks.py history.json [incremental.json] --inicio 2012-01 --fim 2015-12 --quantidade 50 --recentes 0

# Run locally (file:// breaks the logins; port 8000 is the one the README sets up for OAuth)
python3 -m http.server 8000
```

To check the page without calling ListenBrainz, open `http://localhost:8000/?demo`. Add `&falha` to make the first read fail halfway (tests "Continuar a leitura") or `&importa` to simulate extra old listens from the second analysis on (tests the notice and "Reler tudo"). Only ListenBrainz is faked: signing in to Google in demo mode uses the real YouTube API and quota. Demo also saves a `demo` user in `localStorage` when none is set, so click "Sair" before testing with a real account on the same origin.

## Deploy

GitHub Pages serves the root of `main`, so **every push to `main` publishes to production**.

Scripts and the stylesheet are loaded with `?v=N` in `index.html`. When changing any JS or CSS file, bump N on all of them, or returning visitors may run a stale or mixed set of files.

## Architecture

Classic scripts, not ES modules. Every file except `config.js` and `app.js` is an IIFE that attaches its API to `window`; all but `rangeslider.js`, which has no tests, also export through `module.exports`. Load order in `index.html` matters, and a new file needs a `<script>` tag there.

- `history.js`, `matcher.js`, `videos.js` and `playlist.js` read `root.ForgottenSelection` as a global, and `videos.js` also reads `root.ForgottenMatcher`, so their tests must `require` those files first.
- `app.js` is the only file that wires things together: DOM, `state`, OAuth, `localStorage`, the YouTube calls (`ytOps`) and the demo client. It has no tests; the other modules take their dependencies as arguments (`fetchImpl`, `sleep`, `store`, `client`, `yt`) so they can be tested with fakes. Keep new logic in those modules.

Flow of an analysis: `app.js` `analyze()` → `ensureHistory` (`history.js`) fetches only the missing stretches through the `listenbrainz.js` client → `selectForgotten` (`selection.js`) → `buildPlaylist` (`playlist.js`), which gets each video from the finder (`videos.js`, rules in `matcher.js`) → `checkPlaylist`. Changing the track count or allowed recent plays only reruns the selection on `state.listens`.

Flow of an opened list: `forgotten_tracks.py` writes `forgotten-tracks-list` version 1 → `app.js` `openList()` → `parse` (`tracklist.js`) validates it → the same `state.tracks`/`state.range`, estimate and `buildPlaylist`. While `state.list` is set, the period section is hidden; `resetAnalysis()` closes the list.

Invariants that span files:

- **The Python selection must match the JS one.** `forgotten_tracks.py` ports `selection.js` (normalization, grouping, tie-breaks) and `period.js`; `tests/script.test.cjs` compares both on invented histories and on 70,000 awkward strings. Change a rule in both places. JS regex semantics are spelled out there on purpose (`\s`, `.`, ASCII `\b`/`\d`, and the `OTHER_LETTERS` ranges and live-version patterns, which must be equivalent in both files), and only listens from the start of the period are passed to the selection, as in the app.
- **The list file format is shared** by `forgotten_tracks.py` (writer) and `tracklist.js` (reader). An incompatible change needs a new version number in both.
- **The cache is one contiguous, fully read range** `[fromTs, toTs)` per user. `listensBetween` pages from newest to oldest and passes `onPage(listens, coveredFromTs)`, guaranteeing that everything in `[coveredFromTs, toTs)` was delivered; `ensureHistory` relies on this to save interrupted reads safely. Newer listens are merged only once their read completes. The demo client in `app.js` must honour the same contract.
- **Cached listens are in the compact format** produced by `fromListenBrainz` in `selection.js`, and IndexedDB has no migration. Adding a field there leaves already cached listens without it until the user rereads everything.
- **A count mismatch never triggers an automatic reread.** `countDiff` only shows a notice, because during a ListenBrainz import the whole history would be reread on every analysis.
- **A video is only added after `matcher.js` accepts it or the person picks it.** `judge` classifies one video (`sure`, `doubt`, `no`), `choose` picks among search results, and the finder in `videos.js` applies that to every source (listen's `origin_url`, old cache, search) and remembers picks and refusals in `lb-ytmusic-checked`. When in doubt it must be `doubt`: a wrong video in a playlist is worse than a question. Do not add a path to `addItem` that skips the finder.
- **`lb-ytmusic-videos` was written until v20 with no check at all** and is now read-only: its ids are verified with `videos.list` before use, and also tell `checkPlaylist` which items the app itself put in (`rememberedIds`), which is how a wrong video is traced to its track.
- **Removing items from a playlist only happens in `replaceWrong`**, on the person's click, and only after the right video is in.
- **Per-track status** (`lb-ytmusic-progress`, `startRecord`/`trackStatuses`) is keyed by playlist and by list name (the period), because the person may send a list to a playlist with another name. `before`/`had` cover playlists started by a version without records.
- **`textKey` is also the key of both video stores** (`lb-ytmusic-videos`, `lb-ytmusic-checked`), so changing the normalization orphans the videos already found and spends search quota again. Keys of Latin-script names must stay as they are (there is a test with fixed keys). Live versions share the key, and so the saved video, of the studio version (`LIVE_MARK`: only in brackets or after a dash, never in the artist); acoustic versions and remixes do not. Until January 2027 letters outside a-z were dropped, so names in other scripts shared keys such as `|` or `artist|`; those old cache entries may hold the video of another track, and are never hit now because a key never has an empty side.
- **YouTube quota drives the playlist code.** Searches are limited to 100 a day, so the video comes from the listen's `origin_url`, then the saved ones, then `search.list`, which asks for 50 results because the cost is the same as for one. The remaining tracks are saved (`lb-ytmusic-pending`) after every track, not only on failure, so a stop of any kind (quota, expired token, network, refusal, closed tab) resumes in the same playlist without duplicates. API errors never leave `buildPlaylist` as exceptions: they come back in `stopped`, and `explainStop` has the text for each kind.
- **YouTube writes are not atomic from here.** Quick successive changes to a playlist can return 409 `SERVICE_UNAVAILABLE`, and a call without an answer may still have been applied. `withRetry` in `playlist.js` spaces and repeats them, and always checks (`applied`) whether the change went through before repeating it. Keep any new write behind it.
- **`SIGNATURE` in the playlist description plus the title identify the app's own playlists** (`findStarted`), to offer resuming one whose id was lost. Changing either makes the older ones unrecognisable.
- **Timestamps are in seconds**, and the period's `endTs` is inclusive, while `max_ts` and the cache's `toTs` are exclusive.

## Constraints

- The CSP in `index.html` allows only same-origin scripts and styles plus Google login, with no inline scripts or styles. A new external host must be added to it.
- Text from ListenBrainz and from an opened list file is untrusted: insert it with `textContent`, never as HTML.
- Everything in `config.js` is public by design, including `musicbrainzClientSecret` (MusicBrainz does not treat it as secret for public apps). Both MusicBrainz values are empty today, so the login button is hidden and the page asks for the ListenBrainz user name.
- **No Google Client ID in the repository.** Each user creates their own and pastes it in the page (step 2, `#googleIdBox`); `clientid.js` validates it and it lives only in `localStorage` (`lb-ytmusic-config`). Do not add a built-in fallback, and never commit or log a real ID. The page guide and the README list the same steps: keep them in sync.
- **Public repository: no real listening history.** `.gitignore` excludes every `*.json` so an export or a list is not committed by accident. Tests use invented data only.
- New browser storage must also be cleared in `clearAll()` ("Apagar dados deste navegador").
