// Attaching a file from a phone.
//
// A phone cannot paste an image: mobile browsers do not put pictures on a
// clipboard a page can read, and there is no Ctrl+V anyway. The toolbar's
// attach button opens the system picker instead — gallery, camera, files — so
// a screenshot taken on the phone can reach the shell.
//
// Unlike a pasted image, a picked file is one the user chose deliberately, so
// its type is not second-guessed and documents are allowed through. Only the
// extension survives; the server still names the file itself.
//
// Needs PORTERMINAL_PASTE_DIR pointing somewhere readable; run.sh sets it.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { chromium } from 'playwright';

const APP_URL = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';
const DIR = process.env.PORTERMINAL_PASTE_DIR;

const results = [];
const check = (name, pass, detail = '') => {
    results.push(pass);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

if (!DIR) {
    console.log('SKIP  PORTERMINAL_PASTE_DIR is not set; cannot verify what was written');
    process.exit(0);
}

const PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
});
await context.addInitScript(() => {
    window.__sent = [];
    const Native = window.WebSocket;
    const Wrapped = function (...args) {
        const sock = new Native(...args);
        const originalSend = sock.send.bind(sock);
        const decoder = new TextDecoder();
        sock.send = (data) => {
            window.__sent.push(typeof data === 'string' ? data
                : data instanceof ArrayBuffer ? decoder.decode(new Uint8Array(data))
                : ArrayBuffer.isView(data) ? decoder.decode(data) : '');
            return originalSend(data);
        };
        return sock;
    };
    Wrapped.prototype = Native.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Wrapped[k] = Native[k];
    window.WebSocket = Wrapped;
});

const page = await context.newPage();
await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__ptn?.getActiveTerminal?.(), { timeout: 15000 });
await page.waitForTimeout(2000);

// The button has to be reachable with a thumb, not just present in the DOM.
const button = await page.evaluate(() => {
    const b = document.getElementById('btn-attach');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const topmost = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
        width: Math.round(r.width),
        height: Math.round(r.height),
        onScreen: r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
        hittable: b.contains(topmost) || b === topmost,
    };
});
check('the attach button exists in the toolbar', Boolean(button));
if (button) {
    check('it is tappable, not covered or off-screen',
        button.onScreen && button.hittable && button.height >= 40,
        `${button.width}x${button.height} onScreen=${button.onScreen} hittable=${button.hittable}`);
}

async function attach(name, base64) {
    await page.evaluate(() => { window.__sent = []; });
    // Tapping the button opens the OS picker, which Playwright cannot drive, so
    // the file is handed to the input directly — everything after that point is
    // the code under test.
    await page.setInputFiles('#attach-input', {
        name, mimeType: 'application/octet-stream', buffer: Buffer.from(base64, 'base64'),
    });
    await page.waitForTimeout(2000);
    return (await page.evaluate(() => window.__sent.slice()));
}

const before = new Set(existsSync(DIR) ? readdirSync(DIR) : []);
let frames = await attach('Screenshot_2026.png', PNG_BASE64);
const kinds = frames.filter((f) => f.trimStart().startsWith('{'))
    .map((f) => { try { return JSON.parse(f).type; } catch { return null; } }).filter(Boolean);
check('the attach protocol is used', kinds.includes('attach_begin') && kinds.includes('attach_end'),
    JSON.stringify([...new Set(kinds)]));

let added = readdirSync(DIR).filter((f) => !before.has(f));
check('the photo was written to the server', added.length === 1, JSON.stringify(added));
if (added.length === 1) {
    check('its bytes arrived intact', readFileSync(`${DIR}/${added[0]}`).equals(PNG_BYTES));
    check('it kept a .png extension', added[0].endsWith('.png'), added[0]);
    const typed = frames.filter((f) => !f.trimStart().startsWith('{')).join('');
    check('its path was typed into the terminal, quoted',
        typed.includes(added[0]) && /'.*'/.test(typed),
        JSON.stringify(typed.replace(/\x1b\[200~/, '<PS>').replace(/\x1b\[201~/, '<PE>').slice(0, 80)));
}

// A document, which is the other half of the ask: a picked file is trusted, so
// this must succeed where the same bytes pasted as an "image" would not.
const before2 = new Set(readdirSync(DIR));
const doc = Buffer.from('This is a report, not a picture.\n').toString('base64');
frames = await attach('notes.txt', doc);
const added2 = readdirSync(DIR).filter((f) => !before2.has(f));
check('a document can be attached too', added2.length === 1, JSON.stringify(added2));
if (added2.length === 1) {
    check('the document kept its .txt extension', added2[0].endsWith('.txt'), added2[0]);
    check('the document is intact',
        readFileSync(`${DIR}/${added2[0]}`).toString() === 'This is a report, not a picture.\n');
}

// A hostile filename must not decide where the file lands.
const before3 = new Set(readdirSync(DIR));
await attach('../../../../tmp/escaped.sh', doc);
const added3 = readdirSync(DIR).filter((f) => !before3.has(f));
check('a filename cannot escape the attachment directory',
    added3.length === 1 && !added3[0].includes('/') && !added3[0].includes('..'),
    JSON.stringify(added3));

console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
