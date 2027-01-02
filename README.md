# Packing Tracker

Track what's in each moving box, where each box is, and print labels on a Rollo
(or any) label printer at 4" x 6", 3" x 2" or 2" x 1". Add up to 5 photos of
each box's contents, and open a box by scanning its label's QR code or tapping
an NFC tag on it.

The data, photos included, is stored on the server in a single SQLite file, so
every browser and device sees the same boxes. Sign-in uses one shared password.

## What's in this folder

| Path | Purpose |
|---|---|
| `app/server.py` | Web server and JSON API (Python 3 standard library only) |
| `app/static/index.html` | The web page |
| `app/static/sw.js` | Keeps a copy of the page on phones so labels open offline (HTTPS only) |
| `Dockerfile`, `docker-compose.yml` | Container setup |
| `.env.example` | Settings template — copy to `.env` (never commit `.env`) |
| `app/static/qrcode.js` | QR code library ([qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator), MIT — see `app/static/THIRD_PARTY_LICENSES.md`) |
| `app/static/jsqr.js` | Reads QR codes from the camera ([jsQR](https://github.com/cozmo/jsQR), Apache-2.0) |
| `unraid/packing-tracker.xml`, `unraid/icon.png` | Unraid Docker template and icon |
| `.github/workflows/docker.yml` | Runs the tests and publishes the image to `ghcr.io/thegspiro/packing_moving` |
| `tests/test_server.py` | Server tests |
| `tests/e2e_smoke.js` | Browser test (optional, needs Playwright) |
| `tests/e2e_scanner.js` | Browser test of **Scan boxes** with a simulated camera (optional, needs Playwright) |

## Settings

| Variable | Default | Notes |
|---|---|---|
| `TRACKER_PASSWORD` | *(none)* | **Required**, at least 8 characters. The container will not start without it. Changing it signs everyone out. |
| `PORT` | `5639` | Port inside the container. |
| `DATA_DIR` | `/data` | Where `tracker.db` lives inside the container. |
| `BIND_ADDRESS` | `0.0.0.0` | Address to listen on. |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING` or `ERROR`. |
| `PUBLIC_URL` | *(empty)* | Address phones use to reach the tracker, e.g. `http://192.168.1.50:5639`. QR codes on labels point here. If empty, they use the address you print from. An invalid value stops the container from starting. |
| `PUID` / `PGID` | `99` / `100` | User and group the app runs as when the container is started as root (the Unraid template does this). The data folder is given to this user first. Ignored when started with `--user` or compose `user:`. |
| `DATA_PATH` | `/mnt/user/appdata/packing-tracker` | Compose only: host folder mounted at `/data`. |

## Install on Unraid (template)

The image is built and published by GitHub automatically, so there's nothing
to build on the server.

1. Download the template (in the Unraid terminal):

   ```bash
   curl -fsSL -o /boot/config/plugins/dockerMan/templates-user/my-packing-tracker.xml https://raw.githubusercontent.com/thegspiro/Packing_Moving/main/unraid/packing-tracker.xml
   ```

2. On the **Docker** tab, click **Add Container**, then pick **packing-tracker**
   from the **Template** list (under *User templates*).
3. Fill in **Password** (at least 8 characters) and **Public URL**
   (`http://<unraid-ip>:5639`, used by the QR codes). The port and data folder
   defaults are fine. Click **Apply**.
4. Click the tracker's icon on the Docker tab and choose **WebUI**, or open
   `http://<unraid-ip>:5639`, and sign in.

The container starts as root only long enough to give its data folder to
`nobody:users` (99:100), then runs as that user.

**Do not forward port 5639 on your router.** The tracker uses plain HTTP and is
meant for your home network only. For access away from home, use a VPN such as
WireGuard or Tailscale.

### One-time GitHub setup

The first time GitHub publishes the image, it may be private, and Unraid would
then fail to download it with "denied". To fix that once: on GitHub, open your
profile → **Packages** → **packing_moving** → **Package settings** → **Change
visibility** → **Public**.

## Install with Docker Compose (alternative)

Builds the image on the server from this repository instead of downloading it.

1. Download the code to the server (in the Unraid terminal):

   ```bash
   git clone https://github.com/thegspiro/Packing_Moving.git /mnt/user/appdata/packing-tracker-app
   ```

   If the Unraid terminal says `git: command not found`, run the same thing
   through Docker instead:

   ```bash
   docker run --rm -v /mnt/user/appdata:/git alpine/git clone https://github.com/thegspiro/Packing_Moving.git packing-tracker-app
   ```

2. Create the data folder (in the Unraid terminal):

   ```bash
   mkdir -p /mnt/user/appdata/packing-tracker && chown 99:100 /mnt/user/appdata/packing-tracker
   ```

3. Create your settings file and set a password:

   ```bash
   cd /mnt/user/appdata/packing-tracker-app && cp .env.example .env && nano .env
   ```

   Easiest is a password of letters, numbers, `-` and `_`. Otherwise: with
   Docker Compose, wrap it in single quotes; with plain `docker run`, never use
   quotes (they become part of the password).

4. Build and start it, using **one** of these:

   **With the Docker Compose Manager plugin** (from Community Applications):

   ```bash
   cd /mnt/user/appdata/packing-tracker-app && docker compose up -d --build
   ```

   **With plain Docker** (no plugin needed):

   ```bash
   cd /mnt/user/appdata/packing-tracker-app && docker build -t packing-tracker:latest .
   ```

   ```bash
   docker run -d --name packing-tracker --restart unless-stopped --user 99:100 -p 5639:5639 --env-file /mnt/user/appdata/packing-tracker-app/.env -v /mnt/user/appdata/packing-tracker:/data packing-tracker:latest
   ```

5. Open `http://<unraid-ip>:5639` and sign in.

The container runs as `nobody:users` (99:100), not root. Don't run both the
template and the compose version at once: they use the same port and data folder.

## Moving boxes from the old single-file version

The old version saved boxes inside the browser. To bring them over:

1. Open the old HTML file, click **Export backup**, and save the `.json` file.
2. Open the new tracker, sign in, click **Import backup**, and pick that file.

If the new tracker is opened in the same browser *at the same address* where the
old data was saved, it offers to copy the boxes automatically. An HTML file
opened from your desktop counts as a different address, so most people will
need the export/import steps above.

Importing **replaces** all boxes on the server.

## Backups

- Easiest: click **Export backup** in the tracker now and then. It offers two
  kinds of file:
  - **Boxes and photos (.zip)** — a complete backup. Restore it with
    **Import backup**: it replaces every box *and every photo* on the server.
  - **Boxes only (.json)** — a small file without photos, in the same format as
    before photos existed. Importing it replaces every box; photos are kept for
    boxes that are in the file and deleted for boxes that aren't.
- Or back up `/mnt/user/appdata/packing-tracker` while the container is stopped
  (the Appdata Backup plugin does this for you). This includes photos. Copying
  `tracker.db` while the container is running can miss recent changes.

Restoring a `.zip` backup up to 2 GB is supported. While it restores, the
upload is held in a temporary file in the data folder, so that folder needs
free space at least the size of the backup. If anything in the file is damaged,
nothing on the server is changed.

## Updating

**Template install:** every change merged into `main` is tested and published
by GitHub (see the **Actions** tab). On Unraid's **Docker** tab, click **Check
for Updates**, then **apply update** on the tracker. Your settings and box data
are kept.

**Compose install:** download the latest code and rebuild. Your `.env` and your
box data are not part of the repository, so updating never touches them.

```bash
cd /mnt/user/appdata/packing-tracker-app && git pull && docker compose up -d --build
```

Without `git` on the server, pull through Docker instead, then rebuild:

```bash
docker run --rm -v /mnt/user/appdata/packing-tracker-app:/git alpine/git pull
```

```bash
cd /mnt/user/appdata/packing-tracker-app && docker compose up -d --build
```

If you started the container with plain `docker run`, rebuild with
`docker build -t packing-tracker:latest .`, then `docker rm -f packing-tracker`
and run the same `docker run` command as before.

Database changes are applied automatically on start. If you go back to an older
version after the database was upgraded, the container refuses to start rather
than risk your data; restore a backup or reinstall the newer version.

### Going back to an older version

Three updates have changed the database: photos (database version 2), label
reprint flags (version 3) and unpacking status (version 4). To go back to a
version from before them anyway, **export a backup first** and stop the
tracker. Then undo the changes, newest first, until you reach the version you
want.

**Before unpacking status** (version 4 to 3): this forgets which boxes were
marked unpacked; boxes, photos and label flags are kept.

```bash
docker run --rm --user 99:100 -v /mnt/user/appdata/packing-tracker:/data ghcr.io/thegspiro/packing_moving:latest python3 -c "import sqlite3; c = sqlite3.connect('/data/tracker.db'); c.executescript('ALTER TABLE boxes DROP COLUMN unpacked; PRAGMA user_version = 3;'); c.close()"
```

**Before reprint flags** (version 3 to 2, after the step above): this removes
the record of which labels need printing; boxes and photos are kept.

```bash
docker run --rm --user 99:100 -v /mnt/user/appdata/packing-tracker:/data ghcr.io/thegspiro/packing_moving:latest python3 -c "import sqlite3; c = sqlite3.connect('/data/tracker.db'); c.executescript('ALTER TABLE boxes DROP COLUMN content_rev; ALTER TABLE boxes DROP COLUMN label_rev; ALTER TABLE boxes DROP COLUMN label_url; ALTER TABLE boxes DROP COLUMN label_printed; PRAGMA user_version = 2;'); c.close()"
```

**Before photos** (version 2 to 1, after the step above): this **deletes all
photos**; boxes are kept.

```bash
docker run --rm --user 99:100 -v /mnt/user/appdata/packing-tracker:/data ghcr.io/thegspiro/packing_moving:latest python3 -c "import sqlite3; c = sqlite3.connect('/data/tracker.db'); c.executescript('DROP INDEX IF EXISTS photos_box_id; DROP TABLE IF EXISTS photos; PRAGMA user_version = 1; VACUUM;'); c.close()"
```

For a compose install, use `packing-tracker:latest` as the image name. Then
start the older version.

## Using it on a phone

On a phone-sized screen the page is rearranged so the boxes come first:

- **Scan boxes** stays at the top of the screen. **Refresh**, **Export
  backup**, **Import backup** and **Sign out** are behind **Menu**.
- **Filters**, next to the search box, opens the room, location and **Show**
  filters. It shows a number while any are in use, such as **Filters (1)**.
- Tick boxes in the list to get a bar at the bottom of the screen for moving
  them, printing their labels or marking them unpacked. **Clear** unticks them.

## Printing labels

Each Print button asks for the label size and number of copies (1–4). In the
browser's print window, choose the paper size that matches your roll, set
Margins to **None** and Scale to **Default/100%**. The printer must offer that
paper size — for a wireless Rollo, add custom sizes in the Rollo app.

On 4" x 6" labels, long room names, locations and notes wrap onto more lines and
move everything below them down. If space runs short, the text gets smaller and
the contents list ends with "+ N more".

### Reprinting labels

When the print window closes, the tracker asks whether the labels printed OK.
Answer **OK** to record them as printed, or **Cancel** if printing failed.

A box is tagged **NOT PRINTED** until its label has been printed, and
**REPRINT LABEL** once anything printed on the label changes: its number,
room, location (so every move), contents, notes or Fragile / Open first. A
change to `PUBLIC_URL` also flags every label, because their QR codes point to
the old address. Boxes that existed before this was added start out as up to
date. To catch up, choose **Show → Label needs printing** in the box list, tick
**Select all shown** and click **Print selected labels**.

## QR codes

4" x 6" and 3" x 2" labels include a QR code (2" x 1" labels are too small).
Scanning it with a phone opens that box in the tracker, showing its contents
with one-tap buttons to move it (for example to **Truck** or **New apartment**),
plus Edit and Print. Phones must be on your home network (or VPN) and signed in;
a phone stays signed in for 30 days.

Set **Public URL** in the template (or `PUBLIC_URL` in `.env` for compose) to
the address phones should use — normally `http://<unraid-ip>:5639` — then
restart the container. If it's empty, the codes
use whatever address you printed from, and the tracker warns you before
printing codes that point to `localhost`, which phones can't open.

Codes link to the box itself, not its number, so renumbering a box doesn't
break its label. If you change `PUBLIC_URL` (for example a new server IP),
reprint the labels. Labels printed before QR codes were added still work; they
just have no code.

## NFC tags

An NFC sticker on a box works like its QR code: tap a phone on it and that box
opens in the tracker, with its contents, photos and one-tap Move buttons.
Nothing extra is installed on the server, and tags work alongside printed
labels.

### What you need

- **NFC stickers.** NTAG213, NTAG215 or NTAG216 stickers all work; a box's
  link (about 70 characters) fits easily on the smallest, NTAG213. For a metal
  box or one full of foil, buy "on-metal" (anti-metal) stickers.
- **A phone that can write tags**: most Android phones, or an iPhone 7 or newer
  on iOS 13 or later.
- **An NFC writing app**, such as the free *NFC Tools* (Android and iPhone).
  This is only needed to write tags; tapping them needs no app.

### Before you write any tags

Set **Public URL** (see [QR codes](#qr-codes)) to the address phones use to
reach the tracker, for example `http://192.168.1.50:5639`. Each tag stores that
address, so write tags only after it's set. If the box view says the link
points to an address phones can't open (such as `localhost`), fix Public URL
first.

### Writing a tag

1. On the phone, open the box in the tracker: click **View** in the box list,
   or scan its QR code.
2. Under **Link for NFC tags**, tap **Copy link**. If the browser blocks
   copying (some do on plain `http://` addresses), the link is selected
   instead: press and hold it and choose **Copy**.
3. In the NFC app, add a **URL** record, paste the whole link (it starts with
   `http://` or `https://` and ends with `/#box=` and a long ID), and write it
   to the sticker by holding the phone against it.
4. Test it: lock and unlock the phone, then tap the sticker. The box should
   open.

Don't use the app's option to **lock** or make the tag read-only. A locked tag
can never be rewritten, which you'd need if Public URL ever changes.

### More than one tag on a box

Write the **same link** to each tag, for example one on each side and one on
top. There's nothing to register or assign in the tracker, and a lost or
replaced tag needs no clean-up: write the link to a new sticker and stick it on.

### Where to put tags

Stick them where a phone can reach when boxes are stacked: near the label, on
the sides, or on the top. Covering a sticker with packing tape is fine. Metal,
foil and some phone cases block NFC, so keep plain stickers off metal and away
from foil-wrapped contents.

### Tapping a tag

- **Android:** with NFC turned on (Settings → Connected devices, or the quick
  settings panel) and the screen unlocked, tapping opens the box in the
  browser.
- **iPhone XS or newer:** with the screen unlocked, a banner appears at the
  top; tap it to open the box. Older iPhones need an NFC reading app.
- The phone must be on your home network (or VPN) and signed in. A phone that
  isn't signed in shows the sign-in page first, then opens the box.
- **Scan mode** (see [Moving day](#moving-day)) works with tags too: each tag
  tapped on that phone moves its box straight away.

### When to rewrite tags

- **Editing, moving or renumbering a box:** no. A tag holds a link to the box
  itself, not its details, so it always shows the latest. (The **REPRINT
  LABEL** flag is for printed labels only.)
- **Changing Public URL** (for example a new server address): yes, every tag.
  The tracker can't see tags, so they aren't flagged the way labels are.
- **Deleting a box:** its tags then open a message saying the box isn't in the
  tracker anymore. To reuse a sticker, write another box's link over it.
- **Restoring a backup:** tags keep working, because a backup keeps each box's
  link.

### If a tag doesn't work

- **Nothing happens:** check NFC is on (Android) and the screen is unlocked.
  Hold the phone's NFC spot (usually near the top on iPhone, middle of the back
  on Android) flat against the sticker for a second. Try without the phone
  case, and away from metal.
- **The page doesn't load:** the phone must be on your home Wi-Fi or VPN. Open
  the link in the box view on that phone: if that doesn't load either, Public
  URL is wrong; fix it and rewrite the tags.
- **The app can't write the tag:** it may be locked or too small. Use a new
  sticker.

### Privacy

A tag holds only the box's link, which is a random ID, not what's in the box.
Anyone who taps it still has to sign in to see the contents or photos.

## Moving day

**Moving day panel** (top of the page): enter where the boxes are going, for
example **New apartment** or **Truck**. It shows how many boxes are there, a
progress bar, and every box that isn't there yet, grouped by where it is now —
so boxes you're keeping in a storage unit are easy to see and skip. Tap a box
to open it.

**Scan boxes** (top of the page) is the quickest way to load or unload. Choose
where the boxes are going, such as **Truck**, or **Mark it unpacked**, then tap
**Start scanning** and point the phone at one label after another. Each box
beeps, moves straight away and is listed with the room it goes to and an
**Undo** button. Nothing else needs tapping between boxes. If a label won't
scan, or has no code, type the box number instead. **Done** turns off the camera
and scan mode.

- **The camera needs HTTPS.** Phones only let a web page use the camera when it
  is opened over `https://` (see [When the tracker can't be
  reached](#when-the-tracker-cant-be-reached) for one way to set that up). Over
  plain `http://`, **Scan boxes** turns on scan mode instead: scan with the
  phone's own camera app, or type box numbers.
- Labels printed for an older address still work here, because only the box's ID
  is used.
- The first time, the browser asks to use the camera: choose **Allow**.

**Scan mode** does the same with the phone's own camera app or NFC tags. Turn it
on with **Scan boxes**, or open any box (scan its label), and under **Scan mode** enter a place such as **Truck**, then **Start**. That
box moves there, and from then on every label scanned — or NFC tag tapped —
*on that phone* moves its box there straight away. The box opens with
**✓ Moved to Truck**, a running count, and an **Undo** button. A yellow banner
shows scan mode is on; tap **Stop scan mode** when you're done. It also turns
itself off after 12 hours, so a forgotten setting can't move boxes the next day.

Scan mode is saved on each phone separately, so two helpers can load the truck
and unload at the new place at the same time. Only scanning a label or tapping
a tag moves a box; opening one with **View** in the list never does.

### Unpacking

In the box list, **Show → Open first** lists the boxes to open first, and
**Show → Fragile** the ones to handle with care. Searching for "open first" or
"fragile" finds them too.

Once a box is emptied, mark it unpacked:

- **One box:** open it (scan its label or tap **View**) and tap **Mark
  unpacked**, right under Move to. The box view then shows when it was
  unpacked; **Not unpacked** undoes a mistake.
- **Several at once:** tick them in the box list and click **Mark selected
  unpacked**. Handy after updating, since every existing box starts out as
  still packed.
- **A stack of emptied boxes:** in any box's view, under **Scan mode**, choose
  **Mark scanned boxes unpacked** and **Start**. Every label you scan (or NFC
  tag you tap) on that phone is marked unpacked straight away, with **Undo**;
  a box that already is says "Already unpacked". **Scan boxes** at the top of the
  page can do this too. The same yellow banner,
  **Stop scan mode** and 12-hour switch-off apply.

Unpacked boxes stay in the list with a green **UNPACKED** tag, so searching
still tells you where things went. **Show → Still packed** and **Show →
Unpacked** split the list.

Once the first box is unpacked, the Moving day panel adds an **Unpacking**
part: how many boxes are unpacked overall (also on the panel's summary line),
and for each destination room a progress bar, "3 of 5" (✓ when done) and the
boxes still packed, with where each is now — "#4 · Storage unit" means it
isn't even in the house yet. Tap one to open it. The printed checklist marks
unpacked boxes too.

Marking a box unpacked doesn't change its location or flag its label for
reprinting, and without a connection to the tracker it is saved on the phone
and sent later, like moves.

### When the tracker can't be reached

On moving day the server may be unplugged, or the new place may have no
network yet. The tracker keeps working as far as it can:

- **Print checklist** (in the Moving day panel) prints every box on ordinary
  paper, grouped by room, with a tick box, contents, where it is now and notes.
  Works no matter what.
- **Moves and unpack marks are saved on the phone.** Each signed-in phone or
  computer keeps a copy of the box list. A move or unpack mark it can't send (a
  Move button, Mark unpacked, scan mode, Undo, **Move selected** or **Mark
  selected unpacked**) is saved there and sent by itself once the tracker can be
  reached again; a blue banner shows how many changes are waiting, with **Send
  now**. As with any change, the last one sent wins. Moving a box back to where
  it was, or un-marking it, cancels its saved change.
- **Scanning labels with no connection needs HTTPS.** Scanning opens a new
  browser tab, and phones can only open the tracker without a connection if it
  is served over `https://`. Then the page and the saved box list open as
  usual, with a banner saying when the list was saved, and moves (scan mode
  included) are saved as above. Over plain `http://` a scanned label can't open
  until the tracker is back, but moves made in a tab that's already open are
  still saved. If the tracker doesn't answer, each scan is saved on the phone
  after a few seconds instead of waiting. One way to get HTTPS on a home network is Tailscale's
  [serve](https://tailscale.com/kb/1312/serve) feature. Set **Public URL** to
  the `https://` address before printing labels or writing NFC tags.

Before the server goes offline, open the tracker on every helper's phone so
each has a fresh copy. Adding, editing or deleting boxes, photos and backups
still need the tracker, and photos don't show without it.

The copy of the box list stays on each device for up to 30 days, so anyone who
can open that phone's browser can see box contents during that time. **Sign
out** removes it; signing out needs a connection to the tracker.

### Running the tracker somewhere else for the move

If the server itself has to move, you can run the tracker temporarily on another
machine, such as a small cloud server, and move it back afterwards:

1. **Before printing labels**, choose an address that can follow the tracker,
   such as a name on your VPN or a DNS name you control, and set it as
   **Public URL**. Labels and NFC tags contain this address, so if it changes,
   every label needs reprinting (the tracker flags them all).
2. Start the same image on the other machine (see the Docker Compose or
   `docker run` steps above). As at home, **don't open port 5639 to the
   internet**: reach it only through a VPN such as WireGuard or Tailscale.
3. At home, **Export backup → Boxes and photos (.zip)**. On the other machine,
   sign in and **Import backup** with that file.
4. Point the address at the other machine and stop the tracker at home.
5. After the move, do the same in reverse: export from the other machine,
   import at home, and point the address back.

## Photos

Each box can have up to 5 photos of its contents — handy for finding things
months later in storage. Add them from:

- the box's view (scan its label, or click **View** in the list) with
  **Add photo**, or
- the **Add box** / **Edit** form with **Add photos**. Photos picked there are
  uploaded when you save the box; **Cancel edit** discards photo changes too.

On a phone, **Add photo** lets you take a picture or pick one from your library.
Tap a photo to see it full size or delete it. Boxes with photos show the count
in the box list.

Photos are made smaller on the phone or computer before they're uploaded (at
most 1600 pixels on the long side, usually 200–500 KB), which also removes
hidden details cameras save in photos, such as GPS location. Photos aren't
printed on labels. Deleting a box deletes its photos.

Photos are stored inside `tracker.db`, so the database grows by roughly
300 KB per photo (about 150 MB for 100 boxes with 5 photos each). Deleting
photos frees that space for new photos but doesn't make the file smaller.

iPhone photos in HEIC format can be added from the iPhone itself, but a
desktop browser that can't open HEIC files (such as Chrome on Windows) will
say so; pick a JPEG or PNG there instead.

## Running the tests

```bash
python3 -m unittest discover -s tests -v
```

The browser test needs Node.js and Playwright, and a running server with an empty database:

```bash
BASE_URL=http://127.0.0.1:5639 TRACKER_PASSWORD=your-password node tests/e2e_smoke.js
```

The **Scan boxes** test also needs an empty database, so start the server with a fresh data folder first:

```bash
BASE_URL=http://127.0.0.1:5639 TRACKER_PASSWORD=your-password node tests/e2e_scanner.js
```
