// Pasting an image end to end.
//
// The clipboard lives on the browser's device and the shell runs on the server,
// so an image has to be carried across and written to a file before anything
// here can see it. This drives a real paste event carrying a real PNG and
// checks three things: the bytes arrive intact on disk, the path is typed into
// the terminal, and data that is not an image is refused.
//
// The server must be started with PORTERMINAL_PASTE_DIR pointing somewhere this
// test can read; run.sh does that.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { chromium } from 'playwright';

const APP_URL = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';
const PASTE_DIR = process.env.PORTERMINAL_PASTE_DIR;

const results = [];
const check = (name, pass, detail = '') => {
    results.push(pass);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

if (!PASTE_DIR) {
    console.log('SKIP  PORTERMINAL_PASTE_DIR is not set; cannot verify what was written');
    process.exit(0);
}

// A real 1x1 red PNG.
const PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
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
await page.waitForTimeout(1500);

const before = new Set(existsSync(PASTE_DIR) ? readdirSync(PASTE_DIR) : []);

/** Dispatch a genuine paste event carrying a file, as a browser would. */
async function pasteFile(base64, mime, name) {
    await page.evaluate(() => { window.__sent = []; });
    await page.evaluate(({ b64, type, filename }) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const file = new File([bytes], filename, { type });
        const dt = new DataTransfer();
        dt.items.add(file);
        document.dispatchEvent(new ClipboardEvent('paste', {
            clipboardData: dt, bubbles: true, cancelable: true,
        }));
    }, { b64: base64, type: mime, filename: name });
    await page.waitForTimeout(1800);
    return (await page.evaluate(() => window.__sent.slice()));
}

// ------------------------------------------------------------- a real image
const frames = await pasteFile(PNG_BASE64, 'image/png', 'shot.png');
const kinds = frames
    .filter((f) => f.trimStart().startsWith('{'))
    .map((f) => { try { return JSON.parse(f).type; } catch { return null; } })
    .filter(Boolean);
check('the upload protocol is used', kinds.includes('paste_image_begin')
    && kinds.includes('paste_image_chunk') && kinds.includes('paste_image_end'),
    JSON.stringify([...new Set(kinds)]));

const added = readdirSync(PASTE_DIR).filter((f) => !before.has(f));
check('exactly one file was written', added.length === 1, JSON.stringify(added));

if (added.length === 1) {
    const written = readFileSync(`${PASTE_DIR}/${added[0]}`);
    check('the bytes arrived intact', written.equals(PNG_BYTES),
        `${written.length} bytes vs ${PNG_BYTES.length}`);
    check('it was saved with a .png extension', added[0].endsWith('.png'), added[0]);

    // The path should have been typed into the terminal, quoted and bracketed.
    const typed = frames.filter((f) => !f.trimStart().startsWith('{')).join('');
    check('the path was typed into the terminal',
        typed.includes(added[0]) && typed.includes(PASTE_DIR),
        JSON.stringify(typed.replace(/\x1b\[200~/, '<PASTE-START>')
            .replace(/\x1b\[201~/, '<PASTE-END>').slice(0, 90)));
    check('the typed path is quoted for the shell', /'.*'/.test(typed));
}

// --------------------------------------------------------- something that is not
const beforeBad = new Set(readdirSync(PASTE_DIR));
const script = Buffer.from('#!/bin/sh\nrm -rf /\n').toString('base64');
await pasteFile(script, 'image/png', 'evil.png');
const addedBad = readdirSync(PASTE_DIR).filter((f) => !beforeBad.has(f));
check('a non-image claiming to be a PNG is refused', addedBad.length === 0,
    JSON.stringify(addedBad));

console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
