// Browser smoke test for the Packing Tracker page (optional; needs Playwright).
//
// Start the server first, then run:
//   BASE_URL=http://127.0.0.1:5639 TRACKER_PASSWORD=... OUT_DIR=/tmp/pt node tests/e2e_smoke.js
//
// The server's database should be empty when the test starts.
// Exits non-zero on the first failed check.

const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:5639';
const PASSWORD = process.env.TRACKER_PASSWORD;
const OUT_DIR = process.env.OUT_DIR || '.';

function check(cond, msg) {
  if (!cond) throw new Error('FAILED: ' + msg);
  console.log('ok -', msg);
}

(async () => {
  if (!PASSWORD) throw new Error('Set TRACKER_PASSWORD');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const alerts = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  let dismissNextConfirm = false; // set to answer the next confirm() with Cancel
  page.on('dialog', d => {
    alerts.push(d.type() + ': ' + d.message());
    if (dismissNextConfirm && d.type() === 'confirm') { dismissNextConfirm = false; d.dismiss(); } else d.accept();
  });

  // Seed boxes as the old browser-only version would have saved them, before the page script runs.
  await page.addInitScript(() => {
    if (!localStorage.getItem('packingTracker.seeded')) {
      localStorage.setItem('packingTracker.seeded', '1');
      localStorage.setItem('packingTracker.v1', JSON.stringify({ version: 1, boxes: [
        { id: 'legacy-1', number: 1, location: 'Old apartment', contents: ['Plates', 'Mugs'], notes: '', fragile: true },
        { id: 'legacy-2', number: 2, location: 'Old apartment', contents: ['Books'], notes: '', fragile: false }
      ] }));
    }
  });

  await page.goto(BASE_URL);
  await page.waitForSelector('#loginView:not([hidden])', { timeout: 5000 });
  check(await page.isHidden('#appMain'), 'login form shown when signed out');

  await page.fill('#loginPassword', 'definitely-wrong');
  await page.click('#loginBtn');
  await page.waitForFunction(() => document.getElementById('loginError').textContent.length > 0);
  check((await page.textContent('#loginError')).includes('Wrong password'), 'wrong password rejected');

  await page.fill('#loginPassword', PASSWORD);
  await page.click('#loginBtn');
  await page.waitForSelector('#appMain:not([hidden])');
  await page.waitForFunction(() => document.querySelectorAll('#boxTable tr').length === 2);
  check(alerts.some(a => a.includes('Copy them to the server')), 'offered to copy old browser boxes');
  check(alerts.some(a => a.includes('Copied 2 box(es)')), 'old browser boxes copied to server');
  check(await page.inputValue('#boxNumber') === '3', 'next box number auto-filled');
  check(await page.isVisible('#boxForm') && await page.isHidden('#formOpenBtn') && await page.isHidden('#formToggle'),
        'desktop: Add box form always shown');
  check(await page.isHidden('#menuBtn') && await page.isHidden('#filtersBtn') && await page.isHidden('#bulkClearBtn') &&
        await page.isVisible('#refreshBtn') && await page.isVisible('#roomFilter') && await page.isVisible('#bulkMoveBtn'),
        'desktop: every button and filter is shown, with no Menu or Filters button');

  // Add a box with the new fields.
  await page.fill('#boxRoom', 'Kitchen');
  await page.fill('#boxLocation', 'Old apartment');
  await page.fill('#boxContents', ['Pots', 'Pans', '<img src=x onerror=alert(1)>'].join('\n'));
  await page.check('#boxOpenFirst');
  await page.check('#boxFragile');
  await page.click('#saveBtn');
  await page.waitForFunction(() => document.querySelectorAll('#boxTable tr').length === 3);
  const row3 = await page.textContent('#boxTable tr:nth-child(3)');
  check(row3.includes('Kitchen') && row3.includes('OPEN FIRST') && row3.includes('FRAGILE'), 'room and flags shown in list');
  check(row3.includes('<img src=x onerror=alert(1)>'), 'HTML in contents shown as text, not executed');

  // A long box for label-fit checks.
  await page.fill('#boxNumber', '1024');
  await page.fill('#boxRoom', 'Master bedroom walk-in closet');
  await page.fill('#boxLocation', 'Storage unit across town');
  await page.fill('#boxContents', Array.from({ length: 40 }, (_, i) => 'Book volume ' + (i + 1)).join('\n'));
  await page.fill('#boxNotes', 'Heavy - lift with two people');
  await page.check('#boxOpenFirst');
  await page.check('#boxFragile');
  await page.click('#saveBtn');
  await page.waitForFunction(() => document.querySelectorAll('#boxTable tr').length === 4);
  check(await page.inputValue('#boxNumber') === '1025', 'number continues after highest box');

  // Room filter including "No room set".
  await page.selectOption('#roomFilter', { label: 'No room set (2)' });
  check((await page.$$('#boxTable tr')).length === 2, 'filter shows boxes without a room');
  await page.selectOption('#roomFilter', '');

  // Show filter and search by markers: boxes 3 and 1024 are Open first; 1, 3 and 1024 are Fragile.
  await page.selectOption('#showFilter', { label: 'Open first (2)' });
  check((await page.$$('#boxTable tr')).length === 2, 'Show filter finds Open first boxes');
  await page.selectOption('#showFilter', { label: 'Fragile (3)' });
  check((await page.$$('#boxTable tr')).length === 3, 'Show filter finds Fragile boxes');
  await page.selectOption('#showFilter', '');
  await page.fill('#searchInput', 'open first');
  check((await page.$$('#boxTable tr')).length === 2, 'searching "open first" finds those boxes');
  await page.fill('#searchInput', '');

  // Duplicate number is rejected by the server.
  await page.fill('#boxNumber', '1');
  await page.fill('#boxLocation', 'X');
  await page.click('#saveBtn');
  await page.waitForFunction(() => true);
  await page.waitForTimeout(300);
  check(alerts.some(a => a.includes('Box 1 already exists')), 'duplicate box number rejected');

  // Edit conflict: change box 2 behind the page's back, then save the stale edit.
  await page.click('#boxTable tr:nth-child(2) button:has-text("Edit")');
  await page.evaluate(async () => {
    const list = await (await fetch('/api/boxes')).json();
    const b = list.boxes.find(x => x.number === 2);
    await fetch('/api/boxes/' + b.id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'packing-tracker' },
      body: JSON.stringify({ number: 2, location: 'Truck', contents: ['Books'], rev: b.rev })
    });
  });
  await page.fill('#boxRoom', 'Office');
  await page.click('#saveBtn');
  await page.waitForTimeout(300);
  check(alerts.some(a => a.includes('changed on another device')), 'stale edit rejected instead of overwriting');
  await page.click('#cancelEditBtn');

  // Ticked boxes stay ticked when the list refreshes.
  await page.check('#boxTable tr:nth-child(2) .row-select');
  await page.click('#refreshBtn');
  await page.waitForTimeout(300);
  check(await page.isChecked('#boxTable tr:nth-child(2) .row-select') &&
        !(await page.isChecked('#boxTable tr:nth-child(1) .row-select')), 'ticked boxes stay ticked after a refresh');
  await page.uncheck('#boxTable tr:nth-child(2) .row-select');

  // Bulk move.
  await page.check('#selectAll');
  await page.fill('#bulkLocation', 'New apartment');
  await page.click('#bulkMoveBtn');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('#boxTable tr td:nth-child(4)')].every(td => td.textContent === 'New apartment'));
  check(true, 'bulk move updated every box');
  check((await page.$$('#boxTable .row-select:checked')).length === 0, 'ticks are cleared after a bulk move');

  // Data is on the server: a fresh browser context (no localStorage) sees it after signing in.
  const page2 = await (await browser.newContext()).newPage();
  await page2.goto(BASE_URL);
  await page2.waitForSelector('#loginView:not([hidden])', { timeout: 5000 });
  await page2.fill('#loginPassword', PASSWORD);
  await page2.click('#loginBtn');
  await page2.waitForFunction(() => document.querySelectorAll('#boxTable tr').length === 4);
  check(true, 'second device sees the same 4 boxes');
  await page2.screenshot({ path: path.join(OUT_DIR, 'app.png') });

  // Box view: opening a label's link shows the box and allows a one-tap move.
  const ids = await page.evaluate(async () => (await (await fetch('/api/boxes')).json()).boxes
    .reduce((m, b) => { m[b.number] = b.id; return m; }, {}));
  await page.evaluate(id => { window.location.hash = 'box=' + id; }, ids[3]);
  await page.waitForSelector('#boxDialog[open]');
  check((await page.textContent('#bvTitle')) === 'Box 3', 'scan link opens the right box');
  check((await page.textContent('#bvRoom')).includes('Kitchen'), 'box view shows the room');
  await page.click('#bvMoveButtons button:has-text("Truck")');
  await page.waitForFunction(() => document.getElementById('bvMoved').textContent.includes('Truck'));
  check((await page.textContent('#bvLocation')) === 'Now at: Truck', 'one-tap move updates the box');
  await page.fill('#bvMoveOther', 'Garage');
  await page.click('#bvMoveOtherBtn');
  await page.waitForFunction(() => document.getElementById('bvLocation').textContent === 'Now at: Garage');
  check(true, 'move to a typed location works');

  // Link for NFC tags: shows the box's link and copies it.
  check(await page.inputValue('#bvLink') === BASE_URL + '/#box=' + ids[3], 'box view shows the link for NFC tags');
  // The test server runs on 127.0.0.1, which phones can't reach, so the box view must say so.
  check((await page.textContent('#bvLinkStatus')).includes("phones can't open") &&
        await page.evaluate(() => document.getElementById('bvLinkStatus').classList.contains('warn')),
        'box view warns that a localhost link will not work on phones');
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL });
  await page.click('#bvCopyLink');
  await page.waitForFunction(() => document.getElementById('bvLinkStatus').textContent.includes('Link copied'));
  check(await page.evaluate(() => navigator.clipboard.readText()) === BASE_URL + '/#box=' + ids[3],
        'Copy link puts the link on the clipboard');
  // Plain-HTTP home network: no async clipboard API, so the old copy command is used.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    window.__copyResult = true;
    document.execCommand = cmd => cmd === 'copy' && window.__copyResult;
  });
  await page.evaluate(() => { document.getElementById('bvLinkStatus').textContent = ''; });
  await page.click('#bvCopyLink');
  await page.waitForFunction(() => document.getElementById('bvLinkStatus').textContent.includes('Link copied'));
  check(true, 'Copy link falls back to the copy command without the clipboard API');
  await page.evaluate(() => { window.__copyResult = false; });
  await page.click('#bvCopyLink');
  await page.waitForFunction(() => document.getElementById('bvLinkStatus').textContent.includes("Couldn't copy"));
  const selected = await page.evaluate(() => {
    const f = document.getElementById('bvLink');
    return document.activeElement === f && f.selectionStart === 0 && f.selectionEnd === f.value.length;
  });
  check(selected, 'when copying fails the link is selected for a manual copy');

  await page.click('#bvClose');
  await page.waitForFunction(() => window.location.hash === '' && !document.getElementById('boxDialog').open,
                             null, { timeout: 2000 });
  check(true, 'closing the box view clears the link');

  // A signed-out phone opening a scan link sees the box right after signing in.
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await phone.goto(BASE_URL + '/#box=' + ids[1024]);
  await phone.waitForSelector('#loginView:not([hidden])', { timeout: 5000 });
  await phone.fill('#loginPassword', PASSWORD);
  await phone.click('#loginBtn');
  await phone.waitForSelector('#boxDialog[open]');
  check((await phone.textContent('#bvTitle')) === 'Box 1024', 'scan link survives signing in on a phone');
  const phoneLink = await phone.evaluate(() => {
    const r = document.getElementById('bvCopyLink').getBoundingClientRect();
    return { right: r.right, vw: document.documentElement.clientWidth };
  });
  check(phoneLink.right <= phoneLink.vw, 'Copy link button fits a phone screen');
  // Scan mode's place field keeps a usable width, down to small phones.
  for (const width of [390, 320]) {
    await phone.setViewportSize({ width, height: 700 });
    const field = await phone.evaluate(() => {
      const r = document.getElementById('bvScanTarget').getBoundingClientRect();
      return { width: Math.round(r.width), right: Math.round(r.right), vw: document.documentElement.clientWidth };
    });
    check(field.width >= 160 && field.right <= field.vw,
          'scan mode place field is usable on a ' + width + 'px phone (' + JSON.stringify(field) + ')');
  }
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.screenshot({ path: path.join(OUT_DIR, 'phone-box-view.png') });

  // The box list must fit a phone screen: no sideways scrolling, every button and field reachable.
  const phoneLayout = await phone.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const offScreen = [...document.querySelectorAll('#appMain button, #appMain input, #appMain select')]
      .filter(e => e.offsetParent && e.getBoundingClientRect().right > vw + 0.5)
      .map(e => e.id || e.textContent.trim());
    return { pageWidth: document.documentElement.scrollWidth, vw, offScreen };
  });
  check(phoneLayout.pageWidth <= phoneLayout.vw && phoneLayout.offScreen.length === 0,
        'box list fits a phone screen (' + JSON.stringify(phoneLayout) + ')');

  // Phones: the Add box form folds away so the box list is on the first screen.
  await phone.click('#bvClose');
  const folded = await phone.evaluate(() => ({
    listTop: Math.round(document.getElementById('listTitle').getBoundingClientRect().top + window.scrollY),
    screen: window.innerHeight, formShown: !!document.getElementById('boxForm').offsetParent }));
  check(!folded.formShown && folded.listTop < folded.screen,
        'phone: form folded away, box list on the first screen (' + JSON.stringify(folded) + ')');
  await phone.click('#formOpenBtn');
  check(await phone.isVisible('#boxForm') && await phone.isVisible('#formToggle') && await phone.isHidden('#formOpenBtn'),
        'phone: + Add box opens the form');
  await phone.click('#formToggle');
  check(await phone.isHidden('#boxForm') && await phone.isVisible('#formOpenBtn'), 'phone: Close folds the form away');
  await phone.click('#boxTable tr:first-child button:has-text("Edit")');
  check(await phone.isVisible('#boxForm') && (await phone.textContent('#formTitle')).startsWith('Edit box'),
        'phone: Edit opens the form');
  await phone.click('#cancelEditBtn');
  check(await phone.isHidden('#boxForm'), 'phone: after Cancel edit the form folds away again');

  // Phones: the header menu, filters and actions for ticked boxes stay out of the way until needed.
  const firstBoxTop = await phone.evaluate(() =>
    Math.round(document.querySelector('#boxTable tr').getBoundingClientRect().top + window.scrollY));
  check(firstBoxTop < 844 / 2, 'phone: the first box is in the top half of the screen (' + firstBoxTop + 'px)');
  check(await phone.isVisible('#scanOpenBtn') && await phone.isHidden('#exportBtn'), 'phone: Scan boxes is outside the menu');
  await phone.click('#menuBtn');
  check(await phone.isVisible('#exportBtn') && await phone.isVisible('#logoutBtn') &&
        (await phone.getAttribute('#menuBtn', 'aria-expanded')) === 'true', 'phone: Menu shows the other buttons');
  await phone.click('#menuBtn');
  check(await phone.isHidden('#exportBtn'), 'phone: Menu closes again');

  check(await phone.isHidden('#showFilter'), 'phone: filters folded away');
  await phone.click('#filtersBtn');
  await phone.selectOption('#showFilter', 'openFirst');
  await phone.click('#filtersBtn');
  check(await phone.isHidden('#showFilter') && (await phone.textContent('#filtersBtn')) === 'Filters (1)',
        'phone: the Filters button says a filter is on while they are folded away');
  await phone.click('#filtersBtn');
  await phone.selectOption('#showFilter', '');
  await phone.click('#filtersBtn');
  check((await phone.textContent('#filtersBtn')) === 'Filters', 'phone: the count goes when the filter does');

  check(await phone.isHidden('#bulkMoveBtn'), 'phone: no actions for ticked boxes until one is ticked');
  await phone.click('#boxTable tr:nth-child(1) .row-tick', { position: { x: 30, y: 60 } });
  await phone.check('#boxTable tr:nth-child(2) .row-select');
  const bar = await phone.evaluate(() => {
    const r = document.getElementById('bulkActions').getBoundingClientRect();
    return { top: r.top, bottom: Math.round(r.bottom), screen: window.innerHeight };
  });
  check((await phone.textContent('#bulkCount')) === '2 selected' && bar.top > 0 && bar.bottom === bar.screen,
        'phone: ticking boxes (anywhere on the left edge) shows their actions at the bottom (' + JSON.stringify(bar) + ')');
  await phone.click('#bulkClearBtn');
  check(await phone.isHidden('#bulkMoveBtn') && (await phone.$$('.row-select:checked')).length === 0,
        'phone: Clear unticks the boxes and hides the actions');

  // Everything that can be tapped is big enough, and no field makes an iPhone zoom in (text under 16px).
  for (const width of [390, 320]) {
    await phone.setViewportSize({ width, height: 700 });
    const bad = await phone.evaluate(() => {
      const shown = [...document.querySelectorAll('#appHeader button, #appMain button, #appMain input, #appMain select')]
        .filter(e => e.offsetParent && e.type !== 'checkbox');
      return shown.filter(e => e.getBoundingClientRect().height < 44 ||
        (e.tagName !== 'BUTTON' && parseFloat(getComputedStyle(e).fontSize) < 16) ||
        (e.tagName === 'BUTTON' && e.scrollWidth > e.clientWidth + 1)).map(e => e.id || e.textContent.trim());
    });
    check(bad.length === 0, 'phone: buttons and fields are easy to tap at ' + width + 'px (' + bad.join(', ') + ')');
  }
  await phone.setViewportSize({ width: 390, height: 844 });

  // Edit must bring the form into view even when a tall Moving day panel is open above it.
  await phone.evaluate(() => {
    document.getElementById('movingDay').open = true;
    document.getElementById('mdMissing').style.minHeight = '1500px';
  });
  await phone.click('#boxTable tr:first-child button:has-text("Edit")');
  await phone.waitForFunction(() => {
    const top = document.getElementById('formTitle').getBoundingClientRect().top;
    return top >= document.getElementById('appHeader').getBoundingClientRect().bottom && top < 300;
  }, null, { timeout: 4000 });
  check(true, 'phone: Edit scrolls to the form below an open Moving day panel');
  await phone.click('#cancelEditBtn');
  await phone.evaluate(() => {
    document.getElementById('movingDay').open = false;
    document.getElementById('mdMissing').style.minHeight = '';
  });

  const sectionOrder = await phone.$$eval('#boxDialog .bv-section h4', hs => hs.map(h => h.textContent.replace(/ \(\d+\)$/, '')));
  check(sectionOrder.slice(0, 3).join('|') === 'Move to|Unpacking|Scan mode' &&
        sectionOrder[sectionOrder.length - 1] === 'Link for NFC tags',
        'box view: Unpacking and Scan mode under Move to, NFC link last (' + sectionOrder.join(', ') + ')');

  // Unknown box link.
  await page.evaluate(() => { window.location.hash = 'box=no-such-box'; });
  await page.waitForTimeout(200);
  check(alerts.some(a => a.includes("isn't in the tracker anymore")), 'unknown box link explained');

  // Printing: size dialog, copies, page size and fit for each label size.
  await page.evaluate(() => { window.__prints = 0; window.print = () => { window.__prints++; }; });
  await page.check('#selectAll');
  await page.click('#printSelectedBtn');
  check(await page.inputValue('#labelCopies') === '2', 'copies default to 2');
  await page.click('#sizeDialog button[value="cancel"]');
  await page.waitForTimeout(150);
  check(await page.evaluate(() => window.__prints) === 0, 'cancel does not print');

  for (const [size, copies] of [['4x6', 2], ['3x2', 1], ['2x1', 3]]) {
    await page.check('#selectAll');
    await page.click('#printSelectedBtn');
    await page.check(`input[name="labelSize"][value="${size}"]`);
    await page.fill('#labelCopies', String(copies));
    await page.click('#sizeDialog button[value="print"]');
    await page.waitForTimeout(150);
    const info = await page.evaluate(() => ({
      css: document.getElementById('pageSizeStyle').textContent,
      labels: document.querySelectorAll('#printArea .label').length
    }));
    const [w, h] = size.split('x');
    check(info.css.includes(`size: ${w}in ${h}in`), `${size}: print page size set`);
    check(info.labels === 4 * copies, `${size}: ${copies} cop(ies) of 4 labels = ${info.labels}`);
    const qr = await page.$$eval('#printArea .label', ls => ls.map(l => {
      const q = l.querySelector('.lbl-qr');
      return q ? { url: q.getAttribute('data-url'), svg: !!q.querySelector('svg path') } : null;
    }));
    if (size === '2x1') {
      check(qr.every(q => q === null), `${size}: no QR code`);
    } else {
      check(qr.every(q => q && q.svg && /\/#box=[A-Za-z0-9-]+$/.test(q.url)), `${size}: every label has a QR code linking to its box`);
      check(alerts.some(a => a.includes("which phones can't open")), `${size}: warned that localhost QR codes won't work on phones`);
    }
    await page.emulateMedia({ media: 'print' });
    const overflow = await page.$$eval('#printArea .label', labels => labels.map(l => {
      const lr = l.getBoundingClientRect();
      return [...l.querySelectorAll('*')].some(c => {
        const r = c.getBoundingClientRect();
        return r.height > 0 && (r.bottom > lr.bottom + 0.5 || r.right > lr.right + 0.5);
      });
    }));
    check(overflow.every(o => !o), `${size}: nothing runs off any label`);
    await page.pdf({ path: path.join(OUT_DIR, `labels-${size}.pdf`), preferCSSPageSize: true, printBackground: true });
    await page.emulateMedia({ media: 'screen' });
  }

  // 4x6 labels: long text wraps and pushes what is below it down, instead of being cut off.
  const longText = 'Upstairs guest bedroom closet and hallway linen storage area'; // 60 characters, the most allowed
  const longNotes = ('Heavy on one side, lift with two people. ' + 'Keep upright and do not stack on top. '.repeat(5)).slice(0, 200).trim();
  const longItem = 'Winter coats, scarves and gloves from the hall closet, plus the two spare blankets';
  const labelCases = {
    'short text': { room: 'Kitchen', location: 'Truck', contents: ['Plates'], notes: '' },
    'two-line room': { room: 'Upstairs guest bedroom', location: 'Truck', contents: [longItem, 'Lamp'], notes: longNotes },
    'long location, no room': { room: '', location: longText, contents: [longItem], notes: 'Heavy' },
    'everything long': { room: longText, location: longText, contents: Array(40).fill(longItem), notes: longNotes, fragile: true, openFirst: true },
    'no spaces': { room: 'W'.repeat(60), location: 'W'.repeat(60), contents: ['W'.repeat(200)], notes: 'W'.repeat(200), fragile: true, openFirst: true }
  };
  for (const [name, fields] of Object.entries(labelCases)) {
    // Swap this box's data in the server's reply, so the test's own boxes stay as they are.
    await page.route('**/api/boxes', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      body.boxes = [Object.assign({}, body.boxes[0], { fragile: false, openFirst: false }, fields)];
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#boxTable tr').length === 1);
    await page.evaluate(() => { window.print = () => {}; });
    await page.click('#boxTable button:has-text("Print")');
    await page.check('input[name="labelSize"][value="4x6"]');
    await page.fill('#labelCopies', '2');
    await page.click('#sizeDialog button[value="print"]');
    await page.waitForSelector('#printArea .label', { state: 'attached' });
    await page.emulateMedia({ media: 'print' });
    const problems = await page.$$eval('#printArea .label', labels => labels.flatMap(l => {
      const found = [];
      const clipNotesAllowed = l.classList.contains('clip-notes');
      const box = l.getBoundingClientRect();
      let bottom = box.top;
      for (const part of l.children) {
        const r = part.getBoundingClientRect();
        if (r.top < bottom - 0.5) found.push(part.className + ' overlaps the line above');
        if (r.bottom > box.bottom + 0.5) found.push(part.className + ' runs off the label');
        bottom = r.bottom;
      }
      for (const part of l.querySelectorAll('.lbl-room, .lbl-location, .lbl-notes, .lbl-contents')) {
        if (part.classList.contains('lbl-notes') && clipNotesAllowed) continue;
        if (part.scrollWidth > part.clientWidth + 1 || part.scrollHeight > part.clientHeight + 1) found.push(part.className + ' is cut off');
      }
      return found;
    }));
    check(problems.length === 0, `4x6 ${name}: text wraps with nothing cut off or overlapping ${problems.join('; ')}`);
    const shape = await page.$eval('#printArea .label', l => {
      const room = l.querySelector('.lbl-room');
      const range = document.createRange();
      if (room) range.selectNodeContents(room);
      return { lines: room ? range.getClientRects().length : 0, size: room ? room.style.fontSize : '',
        clipped: l.classList.contains('clip-notes'), items: l.querySelectorAll('.lbl-contents li').length };
    });
    if (name === 'short text') check(shape.lines === 1 && shape.size === '', '4x6: a short room name stays on one line at full size');
    if (name === 'two-line room') check(shape.lines === 2 && shape.size === '' && !shape.clipped, '4x6: a longer room name uses a second line at full size');
    if (name === 'everything long') check(shape.items > 1, '4x6: contents still listed when everything is long (' + shape.items + ' lines)');
    await page.emulateMedia({ media: 'screen' });
    await page.unroute('**/api/boxes');
  }
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#boxTable tr').length === 4);

  // ---------- Photos ----------
  // A camera-sized JPEG drawn in the browser, with fake location metadata tucked in so we can
  // check that the page's re-encoding strips it.
  async function makePhoto(w, h, hue) {
    const b64 = await page.evaluate(([w, h, hue]) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = `hsl(${hue}, 70%, 60%)`;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#000';
      ctx.font = Math.round(h / 5) + 'px sans-serif';
      ctx.fillText('BOX', w / 10, h / 2);
      return c.toDataURL('image/jpeg', 0.9).split(',')[1];
    }, [w, h, hue]);
    const jpeg = Buffer.from(b64, 'base64');
    const exif = Buffer.from('Exif\0\0GPS-SECRET-LOCATION');
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 0xff]), exif]);
    return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
  }
  const file = (name, buffer) => ({ name, mimeType: 'image/jpeg', buffer });
  const boxById = id => page.evaluate(async id =>
    (await (await fetch('/api/boxes')).json()).boxes.find(b => b.id === id), id);

  // Add photos from the box view (what a phone opens after scanning a label).
  const camera = await makePhoto(4000, 3000, 30);
  check(camera.includes('GPS-SECRET-LOCATION'), 'test photo carries location metadata');
  await page.evaluate(id => { window.location.hash = 'box=' + id; }, ids[3]);
  await page.waitForSelector('#boxDialog[open]');
  check((await page.textContent('#bvPhotosTitle')) === 'Photos', 'box starts without photos');
  await page.setInputFiles('#bvPhotoInput', [file('camera.jpg', camera), file('portrait.jpg', await makePhoto(1200, 1600, 200))]);
  await page.waitForFunction(() => document.getElementById('bvPhotoStatus').textContent.includes('Added 2 photos'));
  check((await page.$$('#bvPhotos img')).length === 2, 'box view shows the 2 new photos');
  const stored = await page.evaluate(async id => {
    const box = (await (await fetch('/api/boxes')).json()).boxes.find(b => b.id === id);
    return Promise.all(box.photos.map(async p => {
      const bytes = new Uint8Array(await (await fetch('/api/photos/' + p.id)).arrayBuffer());
      const img = new Image();
      img.src = '/api/photos/' + p.id;
      await img.decode();
      return { w: img.naturalWidth, h: img.naturalHeight, size: bytes.length,
               jpeg: bytes[0] === 0xff && bytes[1] === 0xd8,
               gps: new TextDecoder('windows-1252').decode(bytes).includes('GPS-SECRET') };
    }));
  }, ids[3]);
  check(stored[0].w === 1600 && stored[0].h === 1200, 'large photo shrunk to 1600px (' + JSON.stringify(stored[0]) + ')');
  check(stored[1].w === 1200 && stored[1].h === 1600, 'photo already small enough keeps its size');
  check(stored.every(s => s.jpeg && s.size <= 2 * 1024 * 1024), 'photos stored as JPEG within the size limit');
  check(stored.every(s => !s.gps), 'location metadata removed before upload');

  // Viewer and delete.
  await page.click('#bvPhotos button:nth-child(1)');
  await page.waitForSelector('#photoDialog[open]');
  check((await page.textContent('#pvTitle')).includes('photo 1 of 2'), 'tapping a photo opens the viewer');
  await page.waitForFunction(() => document.getElementById('pvImage').naturalWidth > 0);
  await page.click('#pvDelete');
  await page.waitForFunction(() => !document.getElementById('photoDialog').open &&
    document.querySelectorAll('#bvPhotos img').length === 1);
  check(alerts.some(a => a.includes('Delete this photo?')), 'deleting a photo asks first');
  await page.click('#bvClose');
  check((await page.textContent('#boxTable')).includes('1 photo'), 'box list shows the photo count');

  // Add photos from the Add box form, picking more than fit.
  const six = [];
  for (let i = 0; i < 6; i++) six.push(file('p' + i + '.jpg', await makePhoto(800, 600, i * 50)));
  await page.fill('#boxNumber', '50');
  await page.fill('#boxLocation', 'Old apartment');
  await page.fill('#boxContents', 'Camera gear');
  await page.setInputFiles('#formPhotoInput', six);
  await page.waitForFunction(() => document.querySelectorAll('#formPhotos .photo-tile').length === 5 &&
    !document.getElementById('saveBtn').disabled);
  check(alerts.some(a => a.includes('Only 5 more photos fit')), 'photos beyond 5 are left out with a message');
  check(await page.isDisabled('#formAddPhotoBtn'), 'Add photos is disabled at 5');
  await page.click('#formPhotos .photo-tile:nth-child(5) .photo-remove');
  check((await page.$$('#formPhotos .photo-tile')).length === 4 && !(await page.isDisabled('#formAddPhotoBtn')),
        'removing a pending photo frees a slot');
  await page.click('#saveBtn');
  await page.waitForFunction(() => [...document.querySelectorAll('#boxTable tr')]
    .some(tr => tr.textContent.includes('#50') && tr.textContent.includes('4 photos')));
  check((await page.$$('#formPhotos .photo-tile')).length === 0, 'box saved with 4 photos and the form cleared');

  // Edit: remove one existing photo and add one new one; both apply on save.
  const box50 = await page.evaluate(async () =>
    (await (await fetch('/api/boxes')).json()).boxes.find(b => b.number === 50));
  await page.click('#boxTable tr:has-text("#50") button:has-text("Edit")');
  await page.waitForFunction(() => document.querySelectorAll('#formPhotos .photo-tile').length === 4);
  await page.click('#formPhotos .photo-tile:nth-child(1) .photo-remove');
  await page.setInputFiles('#formPhotoInput', [six[5]]);
  await page.waitForFunction(() => document.querySelectorAll('#formPhotos .photo-tile').length === 4 &&
    !document.getElementById('saveBtn').disabled);
  await page.click('#saveBtn');
  await page.waitForFunction(() => document.getElementById('formTitle').textContent === 'Add box');
  const edited = await boxById(box50.id);
  check(edited.photos.length === 4 && !edited.photos.some(p => p.id === box50.photos[0].id) &&
        edited.photos[3].id !== box50.photos[3].id, 'editing removes and adds photos on save');

  // Full backup: download the zip, change things, restore it.
  await page.click('#exportBtn');
  await page.waitForSelector('#exportDialog[open]');
  const [zipDownload] = await Promise.all([page.waitForEvent('download'),
    page.click('#exportDialog button[value="export"]')]);
  const zipPath = path.join(OUT_DIR, 'backup-with-photos.zip');
  await zipDownload.saveAs(zipPath);
  check(zipDownload.suggestedFilename().endsWith('-with-photos.zip'), 'full backup downloads as a zip');
  await page.click('#exportBtn');
  await page.check('input[name="exportKind"][value="json"]');
  const [jsonDownload] = await Promise.all([page.waitForEvent('download'),
    page.click('#exportDialog button[value="export"]')]);
  check(jsonDownload.suggestedFilename().endsWith('.json'), 'boxes-only backup still downloads as JSON');

  await page.click('#boxTable tr:has-text("#50") button:has-text("Delete")');
  await page.waitForFunction(() => !document.getElementById('boxTable').textContent.includes('#50'));
  await page.setInputFiles('#importFile', zipPath);
  await page.waitForFunction(() => document.getElementById('boxTable').textContent.includes('#50'));
  check(alerts.some(a => a.includes('Restored 5 box(es) and 5 photos.')), 'restoring the zip brings back boxes and photos');
  const restored = await boxById(box50.id);
  check(JSON.stringify(restored.photos) === JSON.stringify(edited.photos), 'restored box has the same photos');

  // ---------- Moving day panel ----------
  // Boxes now: 1, 2 and 1024 at New apartment, 3 at Garage, 50 at Old apartment.
  const scanTo = id => page.evaluate(id => { window.location.hash = 'box=' + id; }, id);
  const scanText = () => page.textContent('#bvScanText');
  await page.click('#movingDay summary');
  check(await page.inputValue('#mdDestination') === 'New apartment', 'moving-day panel defaults to New apartment');
  check((await page.textContent('#mdSummary')).includes('3 of 5 boxes at New apartment'), 'moving-day summary counts boxes there');
  const groups = await page.$$eval('#mdMissing .md-group h3', hs => hs.map(h => h.textContent));
  check(JSON.stringify(groups) === '["Garage (1)","Old apartment (1)"]', 'missing boxes grouped by where they are (' + groups + ')');
  check(await page.$eval('#mdProgress', p => p.value === 3 && p.max === 5), 'progress bar shows 3 of 5');
  await page.click('#mdMissing button:has-text("#50")');
  await page.waitForSelector('#boxDialog[open]');
  check((await page.textContent('#bvTitle')) === 'Box 50' && await page.isHidden('#bvScanResult'),
        'tapping a missing box opens it without moving it');

  // ---------- Scan mode ----------
  await page.fill('#bvScanTarget', 'Truck');
  await page.click('#bvScanStart');
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent.includes('Moved to Truck (was at Old apartment)'));
  check((await page.textContent('#bvScanProgress')) === '1 of 5 boxes at Truck', 'starting scan mode moves the open box');
  check(await page.isVisible('#bvScanOn') && await page.isHidden('#bvScanOff'), 'box view shows scan mode is on');
  check(await page.inputValue('#mdDestination') === 'Truck', 'moving-day panel follows the scan destination');
  await page.click('#bvClose');
  check((await page.textContent('#scanBannerText')).includes('moves that box to Truck'), 'banner shows scan mode is on');

  await scanTo(ids[1]);
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent.includes('Moved to Truck (was at New apartment)'));
  check((await page.textContent('#bvScanProgress')) === '2 of 5 boxes at Truck', 'a scan moves the box straight away');
  check(await page.evaluate(() => window.location.hash === ''), 'scan link cleared so a reload cannot move the box again');
  await page.click('#bvScanUndo');
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent === 'Undone: back at New apartment');
  check((await boxById(ids[1])).location === 'New apartment' &&
        (await page.textContent('#bvScanProgress')) === '1 of 5 boxes at Truck', 'Undo puts the box back');
  await page.click('#bvClose');

  await scanTo(box50.id);
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent === 'Already at Truck');
  check((await scanText()) === 'Already at Truck', 'scanning a box that is already there changes nothing');
  await page.click('#bvClose');

  await page.click('#boxTable tr:nth-child(2) button:has-text("View")');
  await page.waitForSelector('#boxDialog[open]');
  await page.waitForTimeout(200);
  check(await page.isHidden('#bvScanResult') && (await boxById(ids[2])).location === 'New apartment',
        'View from the list never moves a box');
  await page.click('#bvClose');

  await page.reload();
  await page.waitForSelector('#appMain:not([hidden])');
  await page.waitForFunction(() => !document.getElementById('scanBanner').hidden);
  check(true, 'scan mode stays on after a reload');

  // Expired scan mode is ignored and cleared.
  await page.evaluate(() => localStorage.setItem('packingTracker.scanMode',
    JSON.stringify({ target: 'Truck', until: Date.now() - 1000 })));
  await scanTo(ids[2]);
  await page.waitForSelector('#boxDialog[open]');
  await page.waitForTimeout(200);
  check(await page.isHidden('#bvScanResult') && (await boxById(ids[2])).location === 'New apartment' &&
        await page.evaluate(() => localStorage.getItem('packingTracker.scanMode') === null),
        'expired scan mode no longer moves boxes');
  await page.click('#bvClose');
  await page.click('#refreshBtn');
  await page.waitForFunction(() => document.getElementById('scanBanner').hidden);
  check(true, 'banner goes away once scan mode has expired');

  await page.evaluate(() => localStorage.setItem('packingTracker.scanMode',
    JSON.stringify({ target: 'Truck', until: Date.now() + 60000 })));
  await page.click('#refreshBtn');
  await page.waitForFunction(() => !document.getElementById('scanBanner').hidden);
  await page.click('#scanBannerStop');
  check(await page.isHidden('#scanBanner') &&
        await page.evaluate(() => localStorage.getItem('packingTracker.scanMode') === null), 'Stop turns scan mode off');
  await scanTo(ids[2]);
  await page.waitForSelector('#boxDialog[open]');
  await page.waitForTimeout(200);
  check(await page.isHidden('#bvScanResult') && (await boxById(ids[2])).location === 'New apartment',
        'after Stop, scans no longer move boxes');
  await page.click('#bvClose');

  // On a phone, the banner and the open panel fit the screen.
  await phone.evaluate(() => {
    localStorage.setItem('packingTracker.scanMode', JSON.stringify({ target: 'Truck', until: Date.now() + 60000 }));
    localStorage.setItem('packingTracker.movingDayOpen', '1');
  });
  await phone.goto(BASE_URL);
  await phone.waitForSelector('#appMain:not([hidden])');
  await phone.waitForFunction(() => !document.getElementById('scanBanner').hidden && document.getElementById('movingDay').open);
  check(await phone.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
        'scan banner and moving-day panel fit a phone screen');
  await phone.screenshot({ path: path.join(OUT_DIR, 'phone-moving-day.png') });
  await phone.evaluate(() => localStorage.removeItem('packingTracker.scanMode'));

  // ---------- Label reprint flags ----------
  await page.evaluate(() => { window.print = () => {}; }); // the page was reloaded during the scan-mode checks
  const printWindowClosed = () => page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  const row60 = '#boxTable tr:has-text("#60")';
  await page.fill('#boxNumber', '60');
  await page.fill('#boxLocation', 'Old apartment');
  await page.fill('#boxContents', 'Lamp');
  await page.click('#saveBtn');
  await page.waitForSelector(row60);
  check((await page.textContent(row60)).includes('NOT PRINTED'), 'a new box shows NOT PRINTED');
  const printTagDisplay = await page.$eval(row60 + ' span.tag >> text=NOT PRINTED', el => getComputedStyle(el).display);
  check(printTagDisplay === 'inline-block', 'the NOT PRINTED tag is a small tag like the others (display: ' + printTagDisplay + ')');
  await page.click(row60 + ' button:has-text("Print")');
  await page.check('input[name="labelSize"][value="2x1"]');
  await page.click('#sizeDialog button[value="print"]');
  await page.waitForTimeout(150);
  await printWindowClosed();
  await page.waitForFunction(() => !document.querySelector('#boxTable').textContent.includes('NOT PRINTED') ||
    ![...document.querySelectorAll('#boxTable tr')].find(tr => tr.textContent.includes('#60')).textContent.includes('NOT PRINTED'));
  check(alerts.some(a => a.includes('Did the label for box 60 print OK?')), 'after printing, asks whether the label printed');
  check(!(await page.textContent(row60)).includes('NOT PRINTED'), 'answering OK records the label as printed');
  const id60 = await page.evaluate(async () => (await (await fetch('/api/boxes')).json()).boxes.find(b => b.number === 60).id);
  await page.evaluate(id => fetch('/api/boxes/move', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'packing-tracker' },
    body: JSON.stringify({ ids: [id], location: 'Truck' }) }), id60);
  await page.click('#refreshBtn');
  await page.waitForFunction(() => [...document.querySelectorAll('#boxTable tr')]
    .some(tr => tr.textContent.includes('#60') && tr.textContent.includes('REPRINT LABEL')));
  check(true, 'moving the box flags its label for reprinting');
  await page.selectOption('#showFilter', 'labels');
  check((await page.textContent('#boxTable')).includes('#60'), 'Show: Label needs printing lists it');
  dismissNextConfirm = true;
  await page.click(row60 + ' button:has-text("Print")');
  await page.click('#sizeDialog button[value="print"]');
  await page.waitForTimeout(150);
  await printWindowClosed();
  await page.waitForTimeout(300);
  check((await page.textContent(row60)).includes('REPRINT LABEL'), 'answering Cancel leaves the label flagged');
  await page.selectOption('#showFilter', '');

  // ---------- Unpacking ----------
  // Boxes now: 1, 2, 3, 50, 60, 1024 (rows in that order), all still packed.
  const apiCall = (method, url, body) => page.evaluate(async ([method, url, body]) => {
    const res = await fetch(url, { method, body: body ? JSON.stringify(body) : undefined,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'packing-tracker' } });
    return res.json();
  }, [method, url, body]);
  const rowText = n => page.textContent('#boxTable tr:nth-child(' + n + ')');
  check(await page.evaluate(() => document.getElementById('mdUnpacking').hidden &&
                                  !document.getElementById('mdSummary').textContent.includes('unpacked')),
        'the Unpacking part of the Moving day panel stays hidden until a box is unpacked');
  await page.click('#boxTable tr:nth-child(3) button:has-text("View")');
  await page.waitForSelector('#boxDialog[open]');
  const labelBefore = (await boxById(ids[3])).labelStatus;
  await page.click('#bvUnpackBtn');
  await page.waitForFunction(() => {
    const info = document.getElementById('bvUnpackedInfo');
    return info && !info.hidden && info.textContent.trim().startsWith('✓ Unpacked');
  });
  check((await rowText(3)).includes('UNPACKED'), 'Mark unpacked tags the box in the list');
  const unpacked3 = await boxById(ids[3]);
  check(unpacked3.unpacked !== '' && unpacked3.labelStatus === labelBefore,
        'the server records it, and the label status is unchanged');
  await page.click('#bvRepackBtn');
  await page.waitForSelector('#bvUnpackBtn', { state: 'visible' });
  check((await boxById(ids[3])).unpacked === '', 'Not unpacked puts the box back to still packed');
  // The tracker can't be reached for one request, so that change is saved on the device. A change
  // sent once the tracker is back must not be undone by the saved one.
  const lostOnce = url => page.route(url, route => route.abort(), { times: 1 });
  await lostOnce('**/api/boxes/unpack');
  await page.click('#bvUnpackBtn');
  await page.waitForFunction(() => document.getElementById('bvUnpackStatus').textContent.includes('saved on this device'));
  await page.click('#bvRepackBtn');
  await page.waitForFunction(() => !document.getElementById('bvRepackBtn').disabled);
  check(await page.isVisible('#bvUnpackBtn') && (await boxById(ids[3])).unpacked === '' &&
        await page.evaluate(() => localStorage.getItem('packingTracker.pendingUnpacks') === null),
        'a tap made once the tracker is back is not undone by an unpack mark saved before it');
  await lostOnce('**/api/boxes/move');
  await page.fill('#bvMoveOther', 'Truck');
  await page.click('#bvMoveOtherBtn');
  await page.waitForFunction(() => document.getElementById('bvMoved').textContent.includes('saved on this device'));
  await page.fill('#bvMoveOther', 'Garage');
  await page.click('#bvMoveOtherBtn');
  await page.waitForFunction(() => document.getElementById('bvMoved').textContent === '✓ Moved to Garage');
  check((await page.textContent('#bvLocation')) === 'Now at: Garage' && (await boxById(ids[3])).location === 'Garage' &&
        await page.evaluate(() => localStorage.getItem('packingTracker.pendingMoves') === null),
        'a move made once the tracker is back is not undone by a move saved before it');
  await page.click('#bvClose');

  await page.click('#bulkUnpackBtn');
  await page.waitForTimeout(100);
  check(alerts.some(a => a.includes('Select at least one box to mark unpacked.')), 'Mark selected unpacked needs ticked boxes');
  await page.check('#boxTable tr:nth-child(1) .row-select');
  await page.check('#boxTable tr:nth-child(2) .row-select');
  await page.click('#bulkUnpackBtn');
  await page.waitForFunction(() => [1, 2].every(n =>
    document.querySelector('#boxTable tr:nth-child(' + n + ')').textContent.includes('UNPACKED')));
  check((await page.$$('#boxTable .row-select:checked')).length === 0,
        'Mark selected unpacked marks the ticked boxes and clears the ticks');
  await page.selectOption('#showFilter', { label: 'Unpacked (2)' });
  check((await page.$$('#boxTable tr')).length === 2, 'Show: Unpacked lists the unpacked boxes');
  await page.selectOption('#showFilter', { label: 'Still packed (4)' });
  check((await page.$$('#boxTable tr')).length === 4, 'Show: Still packed lists the rest');
  await page.selectOption('#showFilter', '');

  // A box deleted on another device: marking it says it is gone.
  const box70 = (await apiCall('POST', '/api/boxes', { number: 70, location: 'Old apartment' })).box;
  await page.click('#refreshBtn');
  await page.waitForSelector('#boxTable tr:has-text("#70")');
  await apiCall('DELETE', '/api/boxes/' + box70.id);
  const goneBefore = alerts.filter(a => a.includes("isn't in the tracker anymore")).length;
  await page.click('#boxTable tr:has-text("#70") button:has-text("View")');
  await page.click('#bvUnpackBtn');
  await page.waitForTimeout(300);
  check(alerts.filter(a => a.includes("isn't in the tracker anymore")).length === goneBefore + 1,
        'marking a box deleted elsewhere says it is gone');
  await page.click('#bvClose');
  await page.click('#refreshBtn');
  await page.waitForFunction(() => !document.getElementById('boxTable').textContent.includes('#70'));

  // Scan mode can mark scanned boxes unpacked instead of moving them. Box 50 is row 4.
  await page.click('#boxTable tr:nth-child(4) button:has-text("View")');
  await page.waitForSelector('#boxDialog[open]');
  await page.check('input[name="scanKind"][value="unpack"]');
  await page.click('#bvScanStart');
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent.startsWith('✓ Marked unpacked'));
  check(/^\d+ of 6 boxes unpacked$/.test(await page.textContent('#bvScanProgress')),
        'starting the unpack setting marks the open box unpacked and counts unpacked boxes');
  await page.click('#bvClose');
  check((await page.textContent('#scanBannerText')).includes('marks that box unpacked'),
        'the banner says scanned boxes are marked unpacked');
  await scanTo(box50.id);
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent === 'Already unpacked');
  check(true, 'scanning a box that is already unpacked changes nothing');
  await page.click('#bvClose');
  await scanTo(ids[3]);
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent.startsWith('✓ Marked unpacked'));
  await page.click('#bvScanUndo');
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent.startsWith('Undone: still packed'));
  check((await boxById(ids[3])).unpacked === '', 'Undo marks the scanned box still packed again');
  await page.click('#bvClose');

  // A scan setting saved before unpacking existed (no kind) still moves boxes.
  await page.evaluate(() => localStorage.setItem('packingTracker.scanMode',
    JSON.stringify({ target: 'Garage', until: Date.now() + 60000 })));
  await scanTo(ids[2]);
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent.includes('Moved to Garage'));
  check(!!(await boxById(ids[2])).unpacked, 'an older saved scan setting still moves boxes (and leaves them unpacked)');
  await page.click('#bvClose');
  await apiCall('POST', '/api/boxes/move', { ids: [ids[2]], location: 'New apartment' });
  await page.click('#refreshBtn');
  await page.waitForFunction(() => !document.getElementById('scanBanner').hidden);
  await page.click('#scanBannerStop');

  // Another device changes a box after this page loaded the list. Scan mode checks the tracker's
  // copy first: it doesn't claim a mark it didn't make (with an Undo that would clear it), and it
  // doesn't say a moved box is still where it was. Box 60 is row 5, at Truck and still packed.
  await page.click('#boxTable tr:nth-child(5) button:has-text("View")');
  await page.waitForSelector('#boxDialog[open]');
  await apiCall('POST', '/api/boxes/unpack', { ids: [id60], unpacked: true });
  await page.check('input[name="scanKind"][value="unpack"]');
  await page.click('#bvScanStart');
  await page.waitForFunction(() =>
    /^(Already unpacked|✓ Marked unpacked)/.test(document.getElementById('bvScanText').textContent));
  check((await page.textContent('#bvScanText')) === 'Already unpacked' && await page.isHidden('#bvScanUndo'),
        'the unpack setting sees a box unpacked on another device meanwhile, and offers no Undo');
  await page.click('#bvScanStop');
  await page.click('#bvClose');
  await apiCall('POST', '/api/boxes/unpack', { ids: [id60], unpacked: false });
  await page.click('#refreshBtn');
  await page.evaluate(() => localStorage.setItem('packingTracker.scanMode',
    JSON.stringify({ kind: 'move', target: 'Truck', until: Date.now() + 60000 })));
  await apiCall('POST', '/api/boxes/move', { ids: [id60], location: 'Garage' });
  await scanTo(id60);
  await page.waitForFunction(() => /^(Already at|✓ Moved to)/.test(document.getElementById('bvScanText').textContent));
  const staleMove = await page.textContent('#bvScanText');
  check(staleMove.startsWith('✓ Moved to Truck (was at Garage)'),
        'the move setting sees a box moved on another device meanwhile (' + staleMove + ')');
  await page.click('#bvClose');
  await page.evaluate(() => localStorage.removeItem('packingTracker.scanMode'));
  await apiCall('POST', '/api/boxes/move', { ids: [id60], location: 'Truck' });
  await page.click('#refreshBtn');

  // A change made by hand in the box view while the scan is still checking the tracker wins: the
  // scan doesn't send its older change after it. The scan's check is held until then.
  const holdScanCheck = async () => {
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/api/boxes', async route => { await held; await route.continue(); }, { times: 1 });
    return release;
  };
  const scanWith = setting => page.evaluate(s => localStorage.setItem('packingTracker.scanMode',
    JSON.stringify(Object.assign({ until: Date.now() + 60000 }, s))), setting);
  await scanWith({ kind: 'move', target: 'Garage' });
  let releaseCheck = await holdScanCheck();
  await scanTo(id60);
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent.startsWith('Moving to Garage'));
  await page.fill('#bvMoveOther', 'Old apartment');
  await page.click('#bvMoveOtherBtn');
  await page.waitForFunction(() => document.getElementById('bvMoved').textContent === '✓ Moved to Old apartment');
  releaseCheck();
  await page.waitForTimeout(500);
  check((await boxById(id60)).location === 'Old apartment',
        'a move made by hand while a scan is still checking the tracker is kept');
  await page.click('#bvClose');
  await scanWith({ kind: 'unpack' });
  releaseCheck = await holdScanCheck();
  await scanTo(id60);
  await page.waitForFunction(() => document.getElementById('bvScanText').textContent.startsWith('Marking unpacked'));
  await page.click('#bvUnpackBtn');
  await page.waitForSelector('#bvRepackBtn', { state: 'visible' });
  await page.waitForFunction(() => !document.getElementById('bvRepackBtn').disabled);
  await page.click('#bvRepackBtn');
  await page.waitForSelector('#bvUnpackBtn', { state: 'visible' });
  await page.waitForFunction(() => !document.getElementById('bvUnpackBtn').disabled);
  releaseCheck();
  await page.waitForTimeout(500);
  check((await boxById(id60)).unpacked === '',
        'Not unpacked tapped by hand while a scan is still checking the tracker is kept');
  await page.click('#bvClose');
  await page.evaluate(() => localStorage.removeItem('packingTracker.scanMode'));
  await apiCall('POST', '/api/boxes/unpack', { ids: [id60], unpacked: false });
  await apiCall('POST', '/api/boxes/move', { ids: [id60], location: 'Truck' });
  await page.click('#refreshBtn');

  // Room-by-room progress in the Moving day panel (boxes 1, 2 and 50 are unpacked by now).
  await apiCall('POST', '/api/boxes/unpack', { ids: [ids[1024]], unpacked: true });
  await page.click('#refreshBtn');
  await page.evaluate(() => { document.getElementById('movingDay').open = true; });
  await page.waitForFunction(() => !document.getElementById('mdUnpacking').hidden &&
    document.getElementById('mdUnpackTitle').textContent.includes('4 of 6'));
  const unpackTitle = await page.textContent('#mdUnpackTitle');
  const mdSummary = await page.textContent('#mdSummary');
  check(unpackTitle === 'Unpacking \u2014 4 of 6 boxes unpacked' && mdSummary.includes('4 of 6 unpacked'),
        'the panel counts unpacked boxes (' + unpackTitle + ' | ' + mdSummary + ')');
  const roomRows = await page.$$eval('#mdRooms .md-room', rows => rows.map(r => ({
    name: r.querySelector('.md-room-name').textContent,
    count: r.querySelector('.md-room-count').textContent,
    packed: [...r.querySelectorAll('.md-room-packed button')].map(b => b.textContent) })));
  check(JSON.stringify(roomRows) === JSON.stringify([
    { name: 'Kitchen', count: '0 of 1', packed: ['#3 \u00b7 Garage'] },
    { name: 'Master bedroom walk-in closet', count: '1 of 1 \u2713', packed: [] },
    { name: 'No room set', count: '3 of 4', packed: ['#60 \u00b7 Truck'] }]),
        'progress for each destination room, with the boxes still packed (' + JSON.stringify(roomRows) + ')');
  const barOffsets = await page.$$eval('#mdRooms .md-room-head', heads => heads.map(h => {
    const mid = node => { const r = node.getBoundingClientRect(); return r.top + r.height / 2; };
    return Math.round(Math.abs(mid(h.querySelector('progress')) - mid(h.querySelector('.md-room-count'))));
  }));
  check(barOffsets.every(d => d <= 2), 'room progress bars line up with their row (' + barOffsets.join(', ') + 'px off)');
  await page.click('#mdRooms button:has-text("#3")');
  await page.waitForSelector('#boxDialog[open]');
  check((await page.textContent('#bvTitle')) === 'Box 3', 'tapping a still-packed box opens it');
  await page.click('#bvClose');

  // Room and place names that JavaScript objects also use as names still work, and the printed
  // checklist keeps a box's markers inside its column.
  const oddBox = (await apiCall('POST', '/api/boxes', { number: 90, room: 'constructor', location: '__proto__',
                                                         openFirst: true, fragile: true })).box;
  await apiCall('POST', '/api/boxes/unpack', { ids: [oddBox.id], unpacked: true });
  const errorsBefore = pageErrors.length;
  const oddAlerts = alerts.length;
  await page.click('#refreshBtn');
  await page.waitForTimeout(300);
  const oddRooms = await page.$$eval('#mdRooms .md-room-name', names => names.map(n => n.textContent));
  const oddPlaces = await page.$$eval('#locationFilter option', options => options.map(o => o.value));
  check(oddRooms.includes('constructor') && (await page.textContent('#mdMissing')).includes('__proto__ (1)') &&
        oddPlaces.includes('__proto__') && alerts.length === oddAlerts,
        'rooms and places named like JavaScript object properties still show (' + oddRooms.join(', ') + ' | ' +
        alerts.slice(oddAlerts).join('; ') + ')');
  await page.evaluate(() => { window.print = () => {}; });
  await page.click('#mdPrintChecklist');
  await page.emulateMedia({ media: 'print' });
  const spill = await page.$$eval('#printArea td.cl-box', cells =>
    cells.filter(c => c.scrollWidth > c.clientWidth).map(c => c.textContent));
  const groupsPrinted = await page.$$eval('#printArea .checklist h2', hs => hs.map(h => h.textContent));
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  check(groupsPrinted.includes('constructor (1)') && pageErrors.length === errorsBefore,
        'the checklist prints a room named like a JavaScript object property (' + groupsPrinted.join(', ') + ')');
  check(spill.length === 0, 'checklist box markers stay inside their column (' + spill.join(' | ') + ')');
  await apiCall('DELETE', '/api/boxes/' + oddBox.id);
  await page.click('#refreshBtn');
  await page.waitForFunction(() => !document.getElementById('boxTable').textContent.includes('#90'));

  // A saved unpack mark with a damaged time (e.g. hand-edited) still loads.
  const alertsBefore = alerts.length;
  await page.evaluate(id => localStorage.setItem('packingTracker.pendingUnpacks',
    JSON.stringify({ [id]: { unpacked: true, from: false, at: 'soon' } })), ids[3]);
  await page.click('#refreshBtn');
  await page.waitForTimeout(300);
  check(alerts.length === alertsBefore && (await rowText(3)).includes('UNPACKED'),
        'a saved unpack mark with a damaged time still loads (' + alerts.slice(alertsBefore).join('; ') + ')');
  await page.evaluate(() => localStorage.removeItem('packingTracker.pendingUnpacks'));
  await apiCall('POST', '/api/boxes/unpack', { ids: [ids[3]], unpacked: false });
  await page.click('#refreshBtn');
  await page.waitForFunction(() => !document.querySelector('#boxTable tr:nth-child(3)').textContent.includes('UNPACKED'));

  // Saved changes are sent one at a time. A box corrected straight away while they are being sent
  // keeps the correction: its older saved change is not sent after it. Box 60 is row 5.
  await page.evaluate(([a, b]) => {
    localStorage.setItem('packingTracker.pendingMoves',
      JSON.stringify({ [a]: { location: 'Garage', from: 'Truck', at: 1 } }));
    localStorage.setItem('packingTracker.pendingUnpacks',
      JSON.stringify({ [b]: { unpacked: true, from: false, at: 2 } }));
  }, [ids[3], id60]);
  let releaseMove;
  const moveHeld = new Promise(resolve => { releaseMove = resolve; });
  await page.route('**/api/boxes/move', async route => { await moveHeld; await route.continue(); }, { times: 1 });
  await page.click('#refreshBtn');
  await page.waitForFunction(() => !document.getElementById('offlineRetry').hidden);
  await page.click('#offlineRetry'); // sending starts; the saved move waits on the tracker
  await page.click('#boxTable tr:nth-child(5) button:has-text("View")');
  await page.waitForSelector('#boxDialog[open]');
  await page.click('#bvRepackBtn');
  await page.waitForSelector('#bvUnpackBtn', { state: 'visible' });
  releaseMove();
  await page.waitForFunction(() => localStorage.getItem('packingTracker.pendingMoves') === null);
  await page.waitForTimeout(300);
  check((await boxById(id60)).unpacked === '' &&
        await page.evaluate(() => localStorage.getItem('packingTracker.pendingUnpacks') === null),
        'a box corrected while saved changes are being sent keeps the correction');
  await page.click('#bvClose');
  await apiCall('POST', '/api/boxes/unpack', { ids: [id60], unpacked: false });
  await page.click('#refreshBtn');

  // ---------- Moving day without the server ----------
  // A separate browser profile. 127.0.0.1 counts as secure, so the service worker runs here as it
  // would over HTTPS. Boxes now: 1, 2, 1024 at New apartment; 3 at Garage; 50, 60 at Truck.
  const offCtx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  const watch = p => {
    p.on('pageerror', e => pageErrors.push(e.message));
    p.on('dialog', d => { alerts.push(d.type() + ': ' + d.message()); d.accept(); });
    return p;
  };
  const off = watch(await offCtx.newPage());
  await off.goto(BASE_URL);
  await off.fill('#loginPassword', PASSWORD);
  await off.click('#loginBtn');
  await off.waitForFunction(() => document.querySelectorAll('#boxTable tr').length === 6);
  await off.evaluate(() => navigator.serviceWorker.ready);
  await off.reload();
  await off.waitForFunction(() => document.querySelectorAll('#boxTable tr').length === 6);
  check(await off.evaluate(() => !!navigator.serviceWorker.controller), 'service worker keeps a copy of the page');

  // Printable checklist.
  await off.evaluate(() => { window.print = () => { window.__printed = true; }; });
  await off.click('#movingDay summary');
  await off.click('#mdPrintChecklist');
  const sheet = await off.evaluate(() => ({
    rows: document.querySelectorAll('#printArea .checklist tr').length - document.querySelectorAll('#printArea .checklist table').length,
    groups: [...document.querySelectorAll('#printArea .checklist h2')].map(h => h.textContent),
    boxCells: [...document.querySelectorAll('#printArea .checklist td.cl-box')].map(td => td.textContent),
    pageSize: document.getElementById('pageSizeStyle').textContent, printed: window.__printed }));
  check(sheet.printed && sheet.rows === 6 && sheet.pageSize.includes('size: auto'),
        'Print checklist lists every box on regular paper (' + sheet.rows + ' rows)');
  check(sheet.groups.includes('Kitchen (1)') && sheet.groups.includes('No room set (4)'),
        'checklist is grouped by room (' + sheet.groups.join(', ') + ')');
  check(sheet.boxCells.some(t => /^#1\b/.test(t) && t.includes('UNPACKED')),
        'the checklist marks unpacked boxes (' + sheet.boxCells.join(', ') + ')');
  const labelQuestions = alerts.filter(a => a.includes('print OK?')).length;
  await off.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await off.waitForTimeout(200);
  check(alerts.filter(a => a.includes('print OK?')).length === labelQuestions, 'printing the checklist does not ask about labels');

  // A move in an open page with no connection is saved on the device.
  await offCtx.setOffline(true);
  await off.click('#boxTable tr:nth-child(2) button:has-text("View")');
  await off.waitForSelector('#boxDialog[open]');
  await off.fill('#bvMoveOther', 'Garage');
  await off.click('#bvMoveOtherBtn');
  await off.waitForFunction(() => document.getElementById('bvMoved').textContent.includes('saved on this device'));
  check((await off.textContent('#bvLocation')) === 'Now at: Garage', 'offline: a move shows straight away');
  check((await off.textContent('#offlineBannerText')).includes("1 change saved on this device hasn't been sent"),
        'offline: the banner counts the saved move');
  check((await boxById(ids[2])).location === 'New apartment', 'offline: the server is unchanged until it can be reached');
  await off.click('#bvMoveButtons button:has-text("New apartment")');
  await off.waitForFunction(() => document.getElementById('offlineBanner').hidden);
  check(true, 'offline: moving a box back where it was cancels its saved move');
  await off.fill('#bvMoveOther', 'Garage');
  await off.click('#bvMoveOtherBtn');
  await off.waitForFunction(() => !document.getElementById('offlineBanner').hidden);
  await off.click('#bvClose');

  // Unpack marks are saved on the device too. Box 3 is row 3, box 60 is row 5.
  const markOffline = async row => {
    await off.click('#boxTable tr:nth-child(' + row + ') button:has-text("View")');
    await off.waitForSelector('#boxDialog[open]');
    await off.click('#bvUnpackBtn');
    await off.waitForFunction(() => document.getElementById('bvUnpackStatus').textContent.includes('saved on this device'));
    await off.click('#bvClose');
  };
  await markOffline(3);
  check((await off.textContent('#boxTable tr:nth-child(3)')).includes('UNPACKED') && (await boxById(ids[3])).unpacked === '',
        'offline: marking a box unpacked is saved on the device');
  check((await off.textContent('#offlineBannerText')).includes("2 changes saved on this device haven't been sent"),
        'offline: the banner counts moves and unpack marks together');
  await markOffline(5);
  await apiCall('DELETE', '/api/boxes/' + id60); // deleted on another device meanwhile

  // A scanned label opens a new tab: with no connection the saved page and boxes are used.
  await off.evaluate(() => localStorage.setItem('packingTracker.scanMode',
    JSON.stringify({ target: 'Truck', until: Date.now() + 60000 })));
  const scanTab = watch(await offCtx.newPage());
  await scanTab.goto(BASE_URL + '/#box=' + ids[1024]);
  await scanTab.waitForSelector('#boxDialog[open]');
  check((await scanTab.textContent('#bvTitle')) === 'Box 1024', 'offline: a scanned label opens from the saved copy');
  check((await scanTab.textContent('#offlineBannerText')).includes("Can't reach the tracker"),
        'offline: the page says it is showing saved boxes');
  check((await scanTab.textContent('#offlineBannerText')).includes('Changes you make are saved here'),
        'offline: the page says changes (moves and unpack marks) are saved on the device');
  await scanTab.waitForFunction(() => document.getElementById('bvScanText').textContent.includes('saved on this device'));
  check((await scanTab.textContent('#bvScanText')).startsWith('✓ Moved to Truck'), 'offline: scan mode saves the move');
  await scanTab.click('#bvClose');
  await scanTab.click('#logoutBtn');
  check(alerts.some(a => a.includes('Signing out needs a connection')), 'offline: Sign out explains it needs a connection');

  // Back online: the saved moves are sent (the last move sent wins). Every tab shares them, so
  // close the first tab to have this one send them.
  await off.close();
  await offCtx.setOffline(false);
  await scanTab.evaluate(() => window.dispatchEvent(new Event('online')));
  await scanTab.waitForFunction(() => document.getElementById('offlineBannerText').textContent.includes('Sent 3 saved changes'));
  check((await boxById(ids[2])).location === 'Garage' && (await boxById(ids[1024])).location === 'Truck',
        'back online: both saved moves reach the server');
  check(await scanTab.evaluate(() => localStorage.getItem('packingTracker.pendingMoves') === null &&
                                   localStorage.getItem('packingTracker.pendingUnpacks') === null),
        'back online: nothing is left waiting to send');
  check(!!(await boxById(ids[3])).unpacked, 'back online: the saved unpack mark reaches the server');
  check(alerts.filter(a => a.includes('was deleted before it could be marked unpacked')).length === 1,
        'back online: an unpack mark for a box deleted meanwhile is reported once and dropped');
  await scanTab.evaluate(() => localStorage.removeItem('packingTracker.scanMode'));
  if (await scanTab.evaluate(() => document.getElementById('boxDialog').open)) await scanTab.click('#bvClose');
  await scanTab.click('#logoutBtn');
  await scanTab.waitForSelector('#loginView:not([hidden])');
  check(await scanTab.evaluate(() => localStorage.getItem('packingTracker.offlineCopy') === null),
        'Sign out removes the saved copy of the boxes');
  await offCtx.setOffline(true);
  const afterSignOut = watch(await offCtx.newPage());
  await afterSignOut.goto(BASE_URL + '/#box=' + ids[1]);
  await afterSignOut.waitForSelector('#loginView:not([hidden])');
  check(await afterSignOut.isHidden('#appMain'), 'after Sign out, nothing is shown without a connection');
  await offCtx.close();

  // Sign out.
  await page.click('#logoutBtn');
  await page.waitForSelector('#loginView:not([hidden])');
  check(true, 'sign out returns to login');

  check(pageErrors.length === 0, 'no JavaScript errors (' + pageErrors.join('; ') + ')');
  check(!alerts.some(a => a.includes('alert: 1')), 'no injected script ran');
  await browser.close();
  console.log('All browser checks passed.');
})().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
