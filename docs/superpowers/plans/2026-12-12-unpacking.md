# Unpacking Status and Room Progress Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let households mark boxes unpacked (tap, bulk, or scan mode), see an UNPACKED tag and filters, and follow room-by-room unpacking progress, online or offline.

**Architecture:** A new `unpacked` column (migration 4) and a dedicated `POST /api/boxes/unpack` request that never touches `rev`, `content_rev`, location or label status. The page gets one `sendUnpack()` path that mirrors `sendMove()`, including the offline saved-changes queue, and everything else (tag, filters, scan kind, panel) reads `box.unpacked`.

**Tech Stack:** Python 3 standard library + SQLite (`app/server.py`), vanilla ES5-style JS in `app/static/index.html`, `unittest` server tests, Playwright browser test (`tests/e2e_smoke.js`).

**Spec:** `docs/superpowers/specs/2026-12-09-unpacking-design.md`

## Global Constraints

- No new dependencies; server stays standard-library Python, page stays vanilla JS (`var`, `function`, no frameworks), matching existing style.
- Schema changes are append-only migrations: this is entry 4 of `MIGRATIONS`; never edit entries 1–3.
- API changes are additive; writes require sign-in and the `X-Requested-With: packing-tracker` header, like `/api/boxes/move`.
- `unpacked` is `""` (still packed) or an ISO 8601 time; marking an already-unpacked box keeps its original time; `false` clears it.
- Unpacking never changes `rev`, `content_rev`, `location`, or `labelStatus`; it does update `updated`.
- Existing boxes and older backups start as still packed.
- The Unpacking panel section and the "· n of m unpacked" summary appear only once at least one box is unpacked.
- The offline banner counts moves and unpack marks together as "changes".
- Server tests: `python3 -m unittest discover -s tests -v`. Browser test: fresh database each run via `/tmp/claude-0/-home-user-Packing-Moving/69c1e36e-1f9b-5336-bbd9-0f6cffd8a3d0/scratchpad/run_e2e.sh <port> <label>` (starts a throwaway server, runs `tests/e2e_smoke.js`, prints "exit 0, N checks passed").
- One pull request: thegspiro/Packing_Moving#10, one commit per task.

## Review Focus

1. A scan-mode setting saved before this update (`{target, until}`, no `kind`) must keep moving boxes, not marking them unpacked. → Task 3 test.
2. A box deleted while its unpack mark waits on a phone: sending must report it once and drop it, not retry forever. → Task 4 test.
3. Backups with odd `unpacked` values (number, garbage text, 100-character string) import as still packed, not as an error or a bogus time. → Task 1 test.
4. An unpack request listing known and unknown ids counts only the known ones (`changed`), and the page treats `changed: 0` like a deleted box. → Task 1 test (server), Task 2 test (page).
5. Someone editing a box whose edit form was opened before the box was marked unpacked can still save (no "changed on another device"). → Task 1 test.

---

### Task 1: Server — `unpacked` field, migration 4, unpack request, backups, rollback docs

**Files:**
- Modify: `app/server.py`
- Modify: `tests/test_server.py`
- Modify: `README.md` (section "Going back to an older version")

**Interfaces:**
- Produces: box JSON field `"unpacked": "" | "<ISO time>"` in every box the API returns.
- Produces: `POST /api/boxes/unpack` body `{"ids": [str, ...], "unpacked": bool}` → `200 {"changed": int}` (number of listed boxes that exist); `400` for bad body; `401`/`403` like other writes.
- Produces: `Store.mark_unpacked(box_ids: list[str], unpacked: bool) -> int`.
- Produces: `clean_unpacked(value) -> str` (module function): returns `value` if it is a `str` of at most `MAX_TIMESTAMP` chars, without control characters, that `datetime.fromisoformat` accepts; otherwise `""`.

- [ ] **Step 1: Write the failing tests** in `tests/test_server.py`, new class `UnpackTests(ServerTestCase)` (logs in in `setUp`; helpers `unpack(*ids, unpacked=True)` posting to `/api/boxes/unpack`, `box(number)` reading from `GET /api/boxes`):
  - `test_mark_and_clear`: new box has `unpacked == ""`; `unpack(id)` → `(200, {"changed": 1})`, `datetime.fromisoformat(box["unpacked"])` succeeds; `unpack(id, unpacked=False)` → `unpacked == ""`.
  - `test_marking_again_keeps_the_original_time`: mark, record time, mark again → same string.
  - `test_unpacking_is_not_an_edit`: print the label (`POST /api/boxes/labels`), mark unpacked → `rev`, `location`, `labelStatus` (`"current"`) unchanged; then `PUT /api/boxes/<id>` with the **pre-unpack** `rev` → 200 (Review Focus 5).
  - `test_unpack_request_checks`: these bodies → 400: `{"ids": [], "unpacked": True}`, `{"ids": [id]}`, `{"ids": [id], "unpacked": "yes"}`, `{"ids": ["bad id!"], "unpacked": True}`, `[]`; missing CSRF header → 403; `{"ids": ["no-such-box", id], "unpacked": True}` → `{"changed": 1}` (Review Focus 4); signed out → 401.
  - `test_backups_keep_unpacked`: import boxes with `unpacked` = `"2026-11-01T10:00:00+00:00"`, `""`, `"garbage"`, `5`, `"x" * 100` → stored as that time, `""`, `""`, `""`, `""` (Review Focus 3); JSON export contains the same values; re-import keeps them; full zip export → restore keeps them.
  - In `PersistenceTests`: `test_upgrades_version_3_database_boxes_start_packed`: build a v3 file from `MIGRATIONS[0] + MIGRATIONS[1] + MIGRATIONS[2]` + `PRAGMA user_version = 3`, insert one box, open `Store` → box `unpacked == ""`, `labelStatus == "current"`, `PRAGMA user_version == 4`.
  - Update existing tests: `test_upgrades_version_1_database_keeping_boxes` expected dict gains `"unpacked": ""`; `test_upgrades_version_2_database_labels_start_current` asserts `user_version == len(server.MIGRATIONS)` instead of `3`.

- [ ] **Step 2: Run to verify they fail**
  Run: `python3 -m unittest discover -s tests 2>&1 | tail -3` — Expected: FAILED (errors on the new tests and the two updated ones).

- [ ] **Step 3: Implement in `app/server.py`**
  - Append `MIGRATIONS` entry 4: `ALTER TABLE boxes ADD COLUMN unpacked TEXT NOT NULL DEFAULT '';` with a comment like entries 2–3.
  - `clean_unpacked(value)`; `sanitize_import` sets `box["unpacked"] = clean_unpacked(raw.get("unpacked"))`.
  - `_insert_boxes` inserts `b.get("unpacked", "")`; `_row_to_box` returns `"unpacked": row["unpacked"]`.
  - `mark_unpacked`: under the write lock, one transaction; marking uses `SET unpacked = CASE WHEN unpacked = '' THEN ? ELSE unpacked END, updated = ?`, clearing uses `SET unpacked = '', updated = ?`; return the summed `rowcount` (existing boxes).
  - Route `POST /api/boxes/unpack` next to `/api/boxes/labels`, same id validation and error text style; `unpacked` must be a `bool` ("Say whether the boxes are unpacked (true or false)."); log `"Marked %d box(es) %s from %s"`.

- [ ] **Step 4: Run to verify they pass**
  Run: `python3 -m unittest discover -s tests 2>&1 | tail -3` — Expected: `OK`.

- [ ] **Step 5: Verify the rollback and document it**
  On a copy of a v3 database: open with the new `Store` (→ v4), confirm `origin/main`'s `server.py` refuses it, run `ALTER TABLE boxes DROP COLUMN unpacked; PRAGMA user_version = 3;`, confirm `origin/main`'s `Store` opens it with all boxes. Add a "**Before unpacking status** (version 4 to 3)" step to README "Going back to an older version" (newest first, above reprint flags), using the same `docker run … python3 -c` form; update the intro to name three updates.

- [ ] **Step 6: Commit** — `git add app/server.py tests/test_server.py README.md && git commit` ("Track whether each box is unpacked (database version 4)").

---

### Task 2: Page — mark by tap and in bulk, UNPACKED tag, Show filters

**Files:**
- Modify: `app/static/index.html`
- Modify: `tests/e2e_smoke.js`

**Interfaces:**
- Consumes: `box.unpacked`, `POST /api/boxes/unpack` (Task 1).
- Produces: `sendUnpack(ids: string[], unpacked: boolean) -> Promise<{changed: number, saved: boolean}>` (online path here; throws `ApiError(404, "That box isn't in the tracker anymore.")` when `changed` is 0; calls `loadBoxes()` on success). Task 4 adds the offline path behind the same signature.
- Produces: `renderUnpackedState(box)` (called from `renderBoxView`), `appendUnpackedTag(parent, box)`.
- Produces element ids: `#bvUnpackBtn` ("Mark unpacked"), `#bvUnpackedInfo` (green block, "✓ Unpacked <savedTime>"), `#bvRepackBtn` ("Not unpacked"), `#bvUnpackStatus` (role=status, for the saved-on-device note), `#bulkUnpackBtn` ("Mark selected unpacked"); CSS class `.tag.unpacked`; Show filter values `"packed"` ("Still packed") and `"unpacked"` ("Unpacked").

- [ ] **Step 1: Write the failing browser checks** — new section `// ---------- Unpacking ----------` in `tests/e2e_smoke.js` just before `// ---------- Moving day without the server ----------` (boxes there: 1, 2, 3, 50, 60, 1024; rows sorted by number):
  - View row 3 (box 3) → click `#bvUnpackBtn` → `#bvUnpackedInfo` text starts with `"✓ Unpacked"`; row 3 text includes `"UNPACKED"`; `boxById(ids[3]).unpacked` is non-empty; its `labelStatus` equals the value read before marking.
  - Click `#bvRepackBtn` → `#bvUnpackBtn` visible; `boxById(ids[3]).unpacked === ""`; close.
  - Click `#bulkUnpackBtn` with nothing ticked → an alert containing `"Select at least one box to mark unpacked."`.
  - Tick rows 1 and 2 → `#bulkUnpackBtn` → both rows include `"UNPACKED"`, no row is ticked afterwards.
  - Show `"Unpacked (2)"` → 2 rows; Show `"Still packed (4)"` → 4 rows; reset Show.
  - Review Focus 4 (page): create box 70 through the API, click `#refreshBtn`, delete box 70 through the API without refreshing, click View on its (stale) row, click `#bvUnpackBtn` → an alert containing `"isn't in the tracker anymore"`; refresh. (Box 70 is throwaway; later sections still see boxes 1, 2, 3, 50, 60, 1024.)

- [ ] **Step 2: Run to verify they fail** — `run_e2e.sh <port> u2a` — Expected: exit 1 at the first new check.

- [ ] **Step 3: Implement in `app/static/index.html`**
  - Box view: a section directly under the Move to section with the four ids above; `renderUnpackedState` shows `#bvUnpackBtn` when packed, otherwise `#bvUnpackedInfo` + `#bvRepackBtn`; buttons call `sendUnpack([id], true|false)` and append `SAVED_NOTE` to `#bvUnpackStatus` when `saved`; reset `#bvUnpackStatus` in `showBoxView`.
  - Tags: `appendUnpackedTag` next to `appendLabelTag` in the list row and box view badges; `.tag.unpacked { background: #dcfce7; color: #166534; }`.
  - `SHOW_FILTERS`: insert Still packed / Unpacked after Fragile.
  - Bulk: `#bulkUnpackBtn` after `#bulkMoveBtn`; no ticks → alert above; else `sendUnpack(ids, true)` then `clearTicks()` and `render()`.

- [ ] **Step 4: Run to verify they pass** — `run_e2e.sh <port> u2b` — Expected: `exit 0`, all checks passed.

- [ ] **Step 5: Commit** — `git add app/static/index.html tests/e2e_smoke.js && git commit` ("Mark boxes unpacked from the box view or in bulk").

---

### Task 3: Page — "Mark scanned boxes unpacked" in scan mode

**Files:**
- Modify: `app/static/index.html`
- Modify: `tests/e2e_smoke.js`

**Interfaces:**
- Consumes: `sendUnpack` (Task 2).
- Changes: saved setting under `SCAN_KEY` becomes `{kind: "move"|"unpack", target: string, until: number}`; `getScanMode()` returns `{kind, target, until}`, treating a missing `kind` as `"move"`; an `"unpack"` setting needs no `target`.
- Changes: `startScanMode(kind, target)` (was `startScanMode(target)`); only `"move"` calls `setMovingDayDestination`.
- Produces: `scanUnpack(id)`; `showScanResult(text, target, undo, kind)` with `kind` defaulting to `"move"`; for `"unpack"` the progress line reads `"<n> of <m> boxes unpacked"`; `scanUndo` for unpack is `{id, kind: "unpack"}` and Undo calls `sendUnpack([id], false)`.
- Produces element ids: radios `name="scanKind"` with values `"move"` (checked by default) and `"unpack"` inside `#bvScanOff`.

- [ ] **Step 1: Write the failing browser checks** (end of the Unpacking section):
  - View box 50, choose `scanKind=unpack`, `#bvScanStart` → `#bvScanText` starts with `"✓ Marked unpacked"`, `#bvScanProgress` matches `/^\d+ of 6 boxes unpacked$/`; banner text includes `"marks that box unpacked"`.
  - `scanTo(box50.id)` → `#bvScanText` is `"Already unpacked"`.
  - `scanTo(ids[3])` → marked; `#bvScanUndo` → text starts with `"Undone: still packed"`, `boxById(ids[3]).unpacked === ""`.
  - Review Focus 1: set `packingTracker.scanMode` to `{target: 'Garage', until: Date.now() + 60000}` (no kind), `scanTo(ids[2])` → `#bvScanText` includes `"Moved to Garage"` and box 2 stays unpacked; then move box 2 back to New apartment via the API and `#scanBannerStop`.

- [ ] **Step 2: Run to verify they fail** — `run_e2e.sh <port> u3a` — Expected: exit 1 at the first new check.

- [ ] **Step 3: Implement** the radios (the target box stays next to the "move" radio), `getScanMode`/`startScanMode`/`renderScanState` (banner: "Scan mode is on: every label this device scans marks that box unpacked. Turns off at …"; status: "On: scanned boxes are marked unpacked until …"), `openBoxFromHash` dispatching on `mode.kind`, `scanUnpack`, and the Start handler (move kind still requires a place).

- [ ] **Step 4: Run to verify they pass** — `run_e2e.sh <port> u3b` — Expected: `exit 0`; the existing scan-mode checks still pass.

- [ ] **Step 5: Commit** — ("Scan mode can mark scanned boxes unpacked").

---

### Task 4: Page — unpack marks saved on the device when the tracker can't be reached

**Files:**
- Modify: `app/static/index.html`
- Modify: `tests/e2e_smoke.js`

**Interfaces:**
- Consumes: `sendUnpack` (Task 2), the offline module (`readPending`, `pendingCount`, `applyPending`, `flushPending`, `renderOfflineState`).
- Produces: `PENDING_UNPACK_KEY = "packingTracker.pendingUnpacks"` holding `{boxId: {unpacked: bool, from: bool, at: number}}`; `readPendingUnpacks()`, `writePendingUnpacks(p)`, `queueUnpacks(ids, unpacked) -> number`, `dropPendingUnpack(id, sentAt)`.
- Changes: `sendUnpack` saves instead of failing when `offlineMode`, `navigator.onLine === false`, or the request fails with status 0 (same rule as `sendMove`); `pendingCount()` counts both lists; `applyPending` also applies unpack marks; `flushPending` sends moves first, then unpack marks; Sign out clears both lists.
- Copy: banner "N change(s) saved on this device haven't/hasn't been sent to the tracker yet."; sent notice "✓ Sent N saved change(s) to the tracker."; deleted box: "Box N was deleted before it could be marked unpacked."

- [ ] **Step 1: Update and add browser checks** in `// ---------- Moving day without the server ----------`:
  - Change the two existing wording assertions to `"1 change saved on this device hasn't been sent"` and `"Sent 3 saved changes"`.
  - While offline in the first tab: view box 3, `#bvUnpackBtn` → `#bvUnpackStatus` includes `"saved on this device"`, row shows UNPACKED, `boxById(ids[3]).unpacked === ""` on the server.
  - Review Focus 2: offline, mark box 60 unpacked; delete box 60 through the online `page`; after reconnecting, an alert containing `"was deleted before it could be marked unpacked"` appears once and `packingTracker.pendingUnpacks` is gone.
  - After reconnecting: `boxById(ids[3]).unpacked` is non-empty.

- [ ] **Step 2: Run to verify they fail** — `run_e2e.sh <port> u4a` — Expected: exit 1.

- [ ] **Step 3: Implement** the list and functions above; `queueUnpacks` sets the local `box.unpacked` to the current ISO time (or `""`) and removes the entry when the value returns to `from`.

- [ ] **Step 4: Run to verify they pass** — `run_e2e.sh <port> u4b` — Expected: `exit 0`.

- [ ] **Step 5: Commit** — ("Save unpack marks on the device when the tracker can't be reached").

---

### Task 5: Page — Unpacking section in the Moving day panel, checklist marker, README

**Files:**
- Modify: `app/static/index.html`
- Modify: `tests/e2e_smoke.js`
- Modify: `README.md`

**Interfaces:**
- Consumes: `box.unpacked`, `box.room`, `box.location`, `showBoxView`.
- Produces: `renderUnpacking()` (called at the end of `renderMovingDay`), `unpackedSummary() -> string` (`""` when nothing is unpacked, else `"<n> of <m> unpacked"`), element ids `#mdUnpacking` (hidden until a box is unpacked), `#mdUnpackTitle`, `#mdRooms`; one `.md-room` per destination room.

- [ ] **Step 1: Write the failing browser checks**
  - At the start of the Unpacking section (nothing unpacked yet): `#mdUnpacking` is hidden and `#mdSummary` does not include `"unpacked"`.
  - At the end of the Unpacking section (boxes 1, 2 and 50 unpacked by then): mark box 1024 unpacked through the API and click `#refreshBtn`, then open the panel. `#mdUnpackTitle` is `"Unpacking — 4 of 6 boxes unpacked"`; `#mdSummary` includes `"4 of 6 unpacked"`; the `.md-room` rows in order are Kitchen, Master bedroom walk-in closet, No room set; Kitchen reads `"0 of 1"` and lists `"#3 · Garage"`; Master bedroom walk-in closet reads `"1 of 1 ✓"` with no still-packed list; "No room set" reads `"3 of 4"` and lists `"#60 · Truck"`; clicking `"#3 · Garage"` opens box 3's view.
  - In the offline section's checklist check: the row for box 1 includes `"UNPACKED"`.

- [ ] **Step 2: Run to verify they fail** — `run_e2e.sh <port> u5a` — Expected: exit 1.

- [ ] **Step 3: Implement** the section under `#mdMissing` (rooms alphabetical, "No room set" last; each row: name, `<progress>`, "n of m" or "m of m ✓", and for unfinished rooms "still packed:" plus a `small` button per box `"#<number> · <location>"`); append `" · " + unpackedSummary()` to `#mdSummary` when non-empty; add `" UNPACKED"` to the checklist's box cell; style consistent with `.md-group`.
  README: add `### Unpacking` under "## Moving day" covering Mark unpacked / Not unpacked, Mark selected unpacked, the scan-mode choice, the UNPACKED tag and Show filters, the panel section, and that marks are saved on the device when offline.

- [ ] **Step 4: Run all tests**
  Run: `python3 -m unittest discover -s tests 2>&1 | tail -3` → `OK`; `run_e2e.sh <port> u5b` → `exit 0`. Look at the panel on an iPhone 13-sized screen with the seeded tracker (page width equals screen width).

- [ ] **Step 5: Commit and push** — ("Show room-by-room unpacking progress"); `git push -u origin claude/upbeat-goodall-7lpxkn`; update the description of thegspiro/Packing_Moving#10 (no longer "design only").
