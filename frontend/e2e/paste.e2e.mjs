// Paste must reach the shell as a *paste*, not as typing.
//
// Terminal apps distinguish the two with bracketed-paste markers: text wrapped
// in ESC[200~ ... ESC[201~ is inserted verbatim, while bare newlines are read as
// Enter. A CLI like Claude Code or codex therefore submits on the first line of
// an unbracketed multi-line paste instead of taking the whole block.
//
// Porterminal has two paste buttons — the toolbar one and the one on the
// selection bar — and they must behave identically. The toolbar button is the
// only way to paste on a phone, where there is no Ctrl+V.
//
// Run: node paste.e2e.mjs   (needs a running server, see run.sh)
import { chromium } from 'playwright';

const APP_URL = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';
const MULTILINE = 'def hello():\n    print("one")\n    print("two")';

const results = [];
const check = (name, pass, detail = '') => {
    results.push(pass);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const readable = (s) => s
    .replace(/\x1b\[200~/g, '<PASTE-START>')
    .replace(/\x1b\[201~/g, '<PASTE-END>')
    .replace(/\r/g, '<CR>')
    .replace(/\n/g, '<LF>')
    .replace(/\x1b/g, '<ESC>');

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
    viewport: { width: 1400, height: 850 },
    permissions: ['clipboard-read', 'clipboard-write'],
});

// Record what the page sends on the data plane. Terminal input is binary, so it
// has to be decoded — reading only string frames shows nothing at all.
await context.addInitScript(() => {
    window.__sent = [];
    const Native = window.WebSocket;
    const Wrapped = function (...args) {
        const sock = new Native(...args);
        const originalSend = sock.send.bind(sock);
        const decoder = new TextDecoder();
        sock.send = (data) => {
            let text;
            if (typeof data === 'string') text = data;
            else if (data instanceof ArrayBuffer) text = decoder.decode(new Uint8Array(data));
            else if (ArrayBuffer.isView(data)) text = decoder.decode(data);
            else text = '';
            window.__sent.push(text);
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

async function sentDuring(action) {
    await page.evaluate(() => { window.__sent = []; });
    await action();
    await page.waitForTimeout(700);
    const frames = await page.evaluate(() => window.__sent.slice());
    // Drop control-plane JSON (resize, ack, ping); keep terminal input.
    return frames.filter((f) => !f.trimStart().startsWith('{')).join('');
}

await page.evaluate((t) => navigator.clipboard.writeText(t), MULTILINE);
const bracketed = await page.evaluate(
    () => window.__ptn.getActiveTerminal().modes.bracketedPasteMode,
);
check('shell has bracketed paste enabled', bracketed === true, `mode=${bracketed}`);

const fromToolbar = await sentDuring(() =>
    page.evaluate(() => document.getElementById('btn-paste')?.click()));

// The selection bar only exists once something is selected.
await page.evaluate(() => {
    const term = window.__ptn.getActiveTerminal();
    term.selectLines(term.buffer.active.viewportY, term.buffer.active.viewportY);
});
await page.waitForTimeout(400);
const fromSelectionBar = await sentDuring(() => page.evaluate(() => {
    const bar = document.getElementById('selection-bar');
    [...(bar?.querySelectorAll('button') ?? [])]
        .find((b) => /^paste$/i.test(b.textContent.trim()))?.click();
}));

for (const [label, sent] of [
    ['toolbar Paste button', fromToolbar],
    ['selection-bar Paste', fromSelectionBar],
]) {
    check(`${label} wraps the paste in bracketed markers`,
        sent.startsWith('\x1b[200~') && sent.endsWith('\x1b[201~'),
        readable(sent).slice(0, 90));
    check(`${label} sends no bare newline`, !sent.includes('\n'),
        sent.includes('\n') ? 'contains LF — a CLI reads it as Enter' : 'CR only');
}

check('both paste buttons send identical bytes', fromToolbar === fromSelectionBar,
    fromToolbar === fromSelectionBar
        ? 'identical'
        : `toolbar=${readable(fromToolbar).slice(0, 45)} bar=${readable(fromSelectionBar).slice(0, 45)}`);

console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
