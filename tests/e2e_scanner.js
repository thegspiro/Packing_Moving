// Browser test for the Scan boxes screen (optional; needs Playwright), using a simulated camera
// that shows one box's QR code after another.
//
// Start the server first, with an empty database, then run:
//   BASE_URL=http://127.0.0.1:5639 TRACKER_PASSWORD=... OUT_DIR=/tmp/pt node tests/e2e_scanner.js
//
// Use localhost or https:// for BASE_URL: browsers allow the camera nowhere else.
// Exits non-zero on the first failed check.

const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const qrcode = require('../app/static/qrcode.js');

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:5639';
const PASSWORD = process.env.TRACKER_PASSWORD;
const OUT_DIR = process.env.OUT_DIR || '.';

function check(cond, msg) {
  if (!cond) throw new Error('FAILED: ' + msg);
  console.log('ok -', msg);
}

// A black-and-white 640x480 video, 10 pictures a second. Each scene is [text or '' for none, seconds].
function writeCameraVideo(file, scenes) {
  const W = 640, H = 480, chroma = Buffer.alloc(W * H / 2, 128);
  const out = [Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`)];
  for (const [text, seconds] of scenes) {
    const luma = Buffer.alloc(W * H, 150);
    if (text) {
      const qr = qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      const n = qr.getModuleCount(), px = 6, size = (n + 8) * px;
      const left = (W - size) >> 1, top = (H - size) >> 1;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const r = Math.floor(y / px) - 4, c = Math.floor(x / px) - 4;
          const dark = r >= 0 && c >= 0 && r < n && c < n && qr.isDark(r, c);
          luma[(top + y) * W + left + x] = dark ? 20 : 235;
        }
      }
    }
    for (let i = 0; i < seconds * 10; i++) out.push(Buffer.from('FRAME\n'), luma, chroma);
  }
  fs.writeFileSync(file, Buffer.concat(out));
}

(async () => {
  if (!PASSWORD) throw new Error('Set TRACKER_PASSWORD');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-scan-'));
  const video = path.join(tmp, 'camera.y4m');
  // Box 2's label was printed for an older address; the last code isn't a box label.
  writeCameraVideo(video, [[BASE_URL + '/#box=scan-1', 2], ['', 0.5], ['http://192.168.1.50:5639/#box=scan-2', 2],
    ['', 0.5], ['https://example.com/', 2], ['', 0.5]]);
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    '--use-file-for-fake-video-capture=' + video] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true,
                                               permissions: ['camera'] });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    page.on('dialog', d => d.accept());
    const api = (method, url, body) => page.evaluate(([method, url, body]) => fetch(url, { method,
      headers: { 'X-Requested-With': 'packing-tracker', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }).then(r => r.json()), [method, url, body]);
    const box = async id => (await api('GET', '/api/boxes')).boxes.find(b => b.id === id);
    const rowWith = text => page.waitForFunction(t => [...document.querySelectorAll('#scResults li')]
      .some(li => li.textContent.includes(t)), text);
    const rows = () => page.$$eval('#scResults li', list => list.map(li => li.textContent));

    await page.goto(BASE_URL);
    await page.fill('#loginPassword', PASSWORD);
    await page.click('#loginBtn');
    await page.waitForSelector('#appMain:not([hidden])');
    check((await api('GET', '/api/boxes')).boxes.length === 0, 'starts with an empty database');
    await api('POST', '/api/import', { boxes: [1, 2, 3, 4].map(n => ({ id: 'scan-' + n, number: n,
      location: 'Old apartment', room: n === 1 ? 'Kitchen' : '', contents: ['Things'], fragile: n === 1 })) });
    await page.click('#menuBtn'); // on a phone, Refresh is in the menu
    await page.click('#refreshBtn');
    check(await page.isHidden('#refreshBtn'), 'choosing something from the menu closes it');
    await page.waitForFunction(() => document.querySelectorAll('#boxTable tr').length === 4);

    // Three taps from the front page to scanning.
    await page.click('#scanOpenBtn');
    await page.screenshot({ path: path.join(OUT_DIR, 'scan-setup.png') });
    await page.click('#scPlaces button:has-text("Truck")');
    check(await page.inputValue('#scTarget') === 'Truck', 'tapping a place fills it in');
    await page.click('#scStart');
    await rowWith('Box 1 → Kitchen');
    await rowWith('Box 2');
    await page.waitForFunction(() => document.getElementById('scCount').textContent === '2 of 4 boxes at Truck');
    check((await box('scan-1')).location === 'Truck' && (await box('scan-2')).location === 'Truck',
          'boxes held up to the camera one after another are moved without another tap');
    check((await rows()).some(r => r.includes('FRAGILE') && r.includes('✓ Moved to Truck')), 'room and FRAGILE are shown');
    await page.screenshot({ path: path.join(OUT_DIR, 'scan-running.png') });
    await page.waitForFunction(() => document.getElementById('scMessage').textContent.includes("isn't a box label"));
    check(true, "another kind of QR code is reported, and changes nothing");
    await rowWith('Already at Truck');
    check((await rows()).filter(r => r.includes('Box 1')).length === 2, 'a label in view counts once until it is shown again');

    // Undo and box numbers.
    await page.click('#scResults li:has-text("Moved to Truck"):has-text("Box 2") button');
    await rowWith('Undone: back at Old apartment');
    check((await box('scan-2')).location === 'Old apartment', 'Undo puts a box back');
    await page.fill('#scNumber', '3');
    await page.press('#scNumber', 'Enter');
    await rowWith('Box 3');
    await page.waitForFunction(() => [...document.querySelectorAll('#scResults li')]
      .some(li => li.textContent.includes('Box 3') && li.textContent.includes('✓ Moved to Truck')));
    check((await box('scan-3')).location === 'Truck', 'a typed box number works when a label will not scan');
    await page.fill('#scNumber', '99');
    await page.press('#scNumber', 'Enter');
    await rowWith("Not saved: that box isn't in the tracker.");
    check(true, 'an unknown box number is reported');
    const fits = await page.evaluate(() => document.getElementById('scanDialog').scrollWidth <= window.innerWidth);
    check(fits, 'the scanner fits a phone screen');

    await page.click('#scDone');
    check(await page.isHidden('#scanBanner') && await page.evaluate(() => !document.getElementById('scVideo').srcObject),
          'Done turns off the camera and scan mode');

    // No answer from the tracker at all: scans are kept on the phone after a short wait, not a long one.
    await page.evaluate(() => { HTMLMediaElement.prototype.play = () => new Promise(() => {}); }); // typed numbers only
    await page.click('#scanOpenBtn');
    await page.click('#scPlaces button:has-text("Storage unit")');
    await page.click('#scStart');
    await page.route('**/api/boxes**', () => {}); // never answered
    const began = Date.now();
    for (const n of ['3', '4']) {
      await page.fill('#scNumber', n);
      await page.press('#scNumber', 'Enter');
    }
    await page.waitForFunction(() => [...document.querySelectorAll('#scResults li')]
      .filter(li => li.textContent.includes('saved on this device')).length === 2);
    check(Date.now() - began < 12000, 'with no answer, two scans are saved on the phone within 12 seconds');
    await page.unroute('**/api/boxes**');
    await page.click('#scDone');
    await page.click('#offlineRetry');
    await page.waitForFunction(() => document.getElementById('offlineBannerText').textContent.includes('Sent 2 saved changes'));
    check((await box('scan-4')).location === 'Storage unit', 'they are sent once the tracker answers again');

    // Without a live camera (as over plain http://) scan mode stays on for the phone's own camera app.
    await page.evaluate(() => Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true }));
    await page.click('#scanOpenBtn');
    await page.check('input[name="scKind"][value="unpack"]');
    await page.click('#scStart');
    check((await page.textContent('#scMessage')).includes('Scan mode is on'), 'without a camera, other ways to scan are offered');
    await page.screenshot({ path: path.join(OUT_DIR, 'scan-no-camera.png') });
    await page.fill('#scNumber', '4');
    await page.press('#scNumber', 'Enter');
    await rowWith('✓ Marked unpacked');
    await page.click('#scDone');
    check(await page.isVisible('#scanBanner') && !!(await box('scan-4')).unpacked, 'scan mode stays on after closing');
    await page.click('#scanBannerStop');

    // A label's link arriving just as another box is being closed must not be lost.
    await page.evaluate(() => { window.location.hash = 'box=scan-1'; });
    await page.waitForSelector('#boxDialog[open]');
    await page.evaluate(() => {
      document.getElementById('bvClose').click();
      history.replaceState(null, '', '#box=scan-2'); // the address has changed; its event is still to come
      setTimeout(() => window.dispatchEvent(new HashChangeEvent('hashchange')), 100);
    });
    await page.waitForFunction(() => document.getElementById('boxDialog').open &&
      document.getElementById('bvTitle').textContent === 'Box 2', null, { timeout: 5000 });
    check(true, 'a scan that arrives while the last box is closing still opens');

    check(pageErrors.length === 0, 'no JavaScript errors (' + pageErrors.join('; ') + ')');
    console.log('All scanner checks passed.');
  } finally {
    await browser.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
