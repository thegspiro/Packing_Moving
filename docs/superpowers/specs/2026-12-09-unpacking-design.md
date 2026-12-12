# Unpacking status and room progress — design

Date: 2026-12-09. Status: approved by the user on 2026-12-12, with the bulk button added.

## Why

Unpacking is the last phase of a move. At the new place the household wants to
know which rooms are finished, which boxes are still full, and where each of
those boxes is right now (some may still be in storage or on the truck).

## Goals

- Mark a box unpacked with one tap in its box view, and undo it.
- A scan-mode setting that marks every scanned label's box unpacked straight
  away, with Undo, for when a stack of emptied boxes gets flattened.
- A **Mark selected unpacked** button next to Move selected in the box list,
  for catching up on boxes that were unpacked before this existed.
- Unpacked boxes stay in the box list with an **UNPACKED** tag; search still
  finds their contents.
- **Show → Still packed (n)** and **Show → Unpacked (n)** in the box list.
- Room-by-room unpacking progress inside the Moving day panel.
- Works without the tracker like moves do (saved on the device, sent later),
  and backups keep the status.

## Non-goals

- Partly unpacked boxes, or tracking individual items as unpacked.
- Changing a box's location when it is unpacked.
- Deleting or archiving boxes after unpacking.

## Anti-goals (would make it a failure even if it works)

- Unpacking a box flags its label for reprinting.
- Marking a box unpacked causes a "changed on another device" conflict for
  someone editing it.
- A box's last known location is lost.

## Constraints

- Server stays standard-library Python with SQLite; schema changes are
  append-only migrations (this is migration 4). Page stays vanilla JS.
- API changes are additive only; existing clients and backups keep working.
- Same auth and CSRF header rules as other writes.
- Before updating, users export a backup (database upgrade); the README gets a
  tested rollback from version 4 to 3.

## Approaches considered

1. **New `unpacked` field plus a dedicated mark/unmark request** (chosen). Leaves
   location, edit revision and label status alone; no edit conflicts; offline
   queue gets a second kind of entry.
2. **"Unpacked" as a special location.** No schema change and reuses move, scan
   and offline code, but loses where the box is, flags every label for
   reprinting (location is printed), skews moving-day counts, and "Not
   unpacked" can't restore the location. Rejected.
3. **Mark through the existing box edit (PUT).** Reuses one request, but every
   tap needs the whole box and its revision, so it conflicts with concurrent
   edits, and offline marks would carry whole boxes. Rejected.

The user handed over the how; approach 1 is Claude's pick.

## What was decided with the user

- Both ways of marking: a tap per box, and an unpack setting in scan mode.
- Unpacked boxes stay in the list with an UNPACKED tag (not hidden).
- A bulk **Mark selected unpacked** button (added at approval time, because
  every existing box starts out as still packed).
- Room progress lives in the Moving day panel as sketched:

```
▾ Moving day — 18 of 21 at New apartment · 9 of 21 unpacked
  UNPACKING — 9 of 21 boxes unpacked
  Bedroom      ▓▓▓▓▓  4 of 4 ✓
  Kitchen      ▓▓▓░░  3 of 5
               still packed: [#4 · Storage unit] [#5 · New apartment]
  No room set  ░░░░░  0 of 2
               still packed: [#20 · Old apartment] [#21 · Old apartment]
```

## Design

### Data and API

- Migration 4: `ALTER TABLE boxes ADD COLUMN unpacked TEXT NOT NULL DEFAULT ''`
  (`''` = still packed, otherwise the ISO time it was unpacked). Existing boxes
  start as still packed.
- Boxes in `GET /api/boxes` (and create/update responses) gain
  `unpacked: "" | "<ISO time>"`.
- New `POST /api/boxes/unpack` with `{"ids": [...], "unpacked": true|false}`
  → `{"changed": n}`. Same id validation as `/api/boxes/move` (1–5000 ids).
  Marking an already-unpacked box keeps its original time; `false` clears it.
  Does **not** change `rev` or `content_rev` (no edit conflicts, no reprint
  flag).
- JSON and zip imports accept `unpacked` when it is a sensible timestamp,
  otherwise `''`; exports include it.

### Page

- Box view: a **Mark unpacked** button directly under Move to. When unpacked,
  a green block shows "✓ Unpacked <date, time>" with **Not unpacked**.
- Box list: green **UNPACKED** tag next to the box number; Show filter gains
  Still packed (n) and Unpacked (n). A **Mark selected unpacked** button sits
  next to Move selected and works on the ticked boxes (same request, same
  offline saving); ticks are cleared afterwards, as after a bulk move.
- Scan mode section: a choice between "Move scanned boxes to [place]" (today's
  behaviour) and "Mark scanned boxes unpacked". One kind at a time; same banner
  (wording per kind), 12-hour switch-off, Undo. Starting unpack mode marks the
  open box unpacked, as starting move mode moves it. Scanning an
  already-unpacked box says "Already unpacked". A setting saved by the current
  version (no kind) is read as move mode.
- Moving day panel: an Unpacking section as sketched — overall count, one row
  per destination room (alphabetical, "No room set" last) with a progress bar
  and "n of m" or ✓, and the still-packed boxes under each unfinished room with
  where each is now; tap to open.
- Offline: mark/unmark goes through the same "saved on this device, sent when
  the tracker can be reached" path as moves; the last change sent wins;
  marking back to the original state cancels the saved change.
- Printed checklist: shows UNPACKED next to a box's markers.
- Labels don't show unpacked status.

### Docs and tests

- README: an Unpacking section; rollback from database version 4 to 3.
- Server tests: migration 3→4 keeps data; endpoint marks/clears, keeps the
  original time, leaves rev, content_rev and label status alone; validation,
  auth and CSRF; imports, exports and zip backups keep the status.
- Browser tests: tap to mark and Not unpacked; bulk Mark selected unpacked;
  tag and Show filters; room
  progress counts and still-packed boxes; unpack scan mode incl. "Already
  unpacked" and Undo; offline mark saved and sent; phone layout still fits.

## Left to the builder (Claude's calls, marked here for review)

- `POST /api/boxes/unpack` updates the box's `updated` time but not `rev`.
- The collapsed panel line adds "· n of m unpacked" and the Unpacking section
  appears only once at least one box is unpacked, so packing-phase screens
  stay as they are.
- Offline saving keeps unpack changes in their own saved list next to moves;
  the banner counts both as "changes".
- Exact wording, colours and spacing.
- Delivery: one pull request.
