// Copy and paste on a phone.
//
// None of the desktop routes exist here: there is no Ctrl+Shift+C, no
// Ctrl+Insert, and no Shift to force a selection past an application that owns
// the mouse. Everything goes through touch — long-press to select, the
// Copy/Paste buttons on the selection bar, and the paste key in the toolbar —
// so those paths need their own coverage.
//
// The mouse-tracking case matters more here than on desktop: with no Shift key,
// long-press is the *only* way to select while Zellij is attached. It works
// because the gesture layer selects programmatically rather than by dragging.
import { chromium } from 'playwright';

const APP_URL = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';
const CR = String.fromCharCode(13);
const SENTINEL = 'SENTINEL_NOT_COPIED';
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
    .replace(/\n/g, '<LF>');

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 3,
    permissions: ['clipboard-read', 'clipboard-write'],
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

const send = (t) => page.evaluate((s) => window.__ptn.sendInput(s), t);
const setClip = (t) => page.evaluate((s) => navigator.clipboard.writeText(s), t);
const getClip = () => page.evaluate(
    () => navigator.clipboard.readText().then((t) => t.trim()).catch((e) => 'ERR:' + e.message));
const selectionText = () => page.evaluate(
    () => (window.__ptn.getActiveTerminal().getSelection() || '').trim());

// Same synthetic-touch approach the gesture suite uses: dispatch in-page so the
// timing is not at the mercy of round-trips.
await page.addScriptTag({ content: `
window.__cell = (col, row) => {
    const term = window.__ptn.getActiveTerminal();
    const el = term.element;
    const rect = el.getBoundingClientRect();
    return { x: rect.left + (col + 0.5) * (rect.width / term.cols),
             y: rect.top + (row + 0.5) * (rect.height / term.rows), el };
};
window.__ptr = (type, x, y) => window.__cell(0,0).el.dispatchEvent(
    new PointerEvent(type, { pointerId: 1, pointerType: 'touch', clientX: x, clientY: y,
                             bubbles: true, cancelable: true }));
` });

/** Put a known word on screen and long-press it. Returns the selected text. */
async function longPressSelect() {
    await page.evaluate(async () => {
        const term = window.__ptn.getActiveTerminal();
        term.clearSelection();
        await new Promise((r) => term.write('\x1b[2J\x1b[H', r));
        await new Promise((r) => term.write('MOBILECOPY_ONE MOBILECOPY_TWO', r));
    });
    await page.waitForTimeout(200);
    const cell = await page.evaluate(() => window.__cell(4, 0));
    await page.evaluate(({ x, y }) => window.__ptr('pointerdown', x, y), cell);
    await page.waitForTimeout(340);          // > LONG_PRESS_MS
    await page.evaluate(({ x, y }) => window.__ptr('pointerup', x, y), cell);
    await page.waitForTimeout(150);
    return selectionText();
}

const barButton = (label) => page.evaluate((name) => {
    const bar = document.getElementById('selection-bar');
    const btn = [...(bar?.querySelectorAll('button') ?? [])]
        .find((b) => new RegExp('^' + name + '$', 'i').test(b.textContent.trim()));
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}, label);

async function sentDuring(action) {
    await page.evaluate(() => { window.__sent = []; });
    await action();
    await page.waitForTimeout(700);
    return (await page.evaluate(() => window.__sent.slice()))
        .filter((f) => !f.trimStart().startsWith('{')).join('');
}

// ---------------------------------------------------------------- selection
const selected = await longPressSelect();
check('long-press selects a word', selected.includes('MOBILECOPY'), JSON.stringify(selected));
check('the selection bar is showing', await page.evaluate(() => window.__ptn.selectionBarVisible()));

// -------------------------------------------------------------------- copy
await setClip(SENTINEL);
const copyPoint = await barButton('copy');
check('the bar offers a Copy button', Boolean(copyPoint));
if (copyPoint) {
    await page.touchscreen.tap(copyPoint.x, copyPoint.y);
    await page.waitForTimeout(700);
    const clip = await getClip();
    check('tapping Copy puts the selection on the clipboard', clip === selected,
        `clip=${JSON.stringify(clip)} selection=${JSON.stringify(selected)}`);
}

// ------------------------------------------------------------------- paste
// Toolbar paste key — the only paste route on a phone, and the one that used to
// strip bracketed-paste markers and turn every newline into Enter.
await setClip(MULTILINE);
const viaToolbar = await sentDuring(() => page.tap('#btn-paste'));
check('toolbar paste key pastes, bracketed and CR-normalised',
    viaToolbar.startsWith('\x1b[200~') && viaToolbar.endsWith('\x1b[201~')
        && !viaToolbar.includes('\n'),
    JSON.stringify(readable(viaToolbar).slice(0, 76)));

// Selection-bar Paste, reached by touch.
await longPressSelect();
await setClip(MULTILINE);
const pastePoint = await barButton('paste');
check('the bar offers a Paste button', Boolean(pastePoint));
if (pastePoint) {
    const viaBar = await sentDuring(() => page.touchscreen.tap(pastePoint.x, pastePoint.y));
    check('tapping bar Paste pastes, bracketed and CR-normalised',
        viaBar.startsWith('\x1b[200~') && viaBar.endsWith('\x1b[201~') && !viaBar.includes('\n'),
        JSON.stringify(readable(viaBar).slice(0, 76)));
    check('both mobile paste routes send identical bytes', viaBar === viaToolbar);
}

// ------------------------------------------- with an application on the mouse
// No Shift key exists here, so long-press must keep working when Zellij has
// taken the mouse — otherwise a phone cannot select anything at all.
// Clear the prompt first: the paste checks above left a half-typed multi-line
// command sitting on the input line, and without this the printf below is
// appended to it instead of being run — which quietly turned the rest of this
// suite into a no-op that still reported success.
await send('\x03');
await page.waitForTimeout(400);
await send("printf '\\033[?1003h\\033[?1006h'" + CR);
await page.waitForTimeout(900);
check('an application owns the mouse',
    (await page.evaluate(() => window.__ptn.getActiveTerminal().modes.mouseTrackingMode)) !== 'none');

const selectedTracked = await longPressSelect();
check('long-press still selects while the app owns the mouse',
    selectedTracked.includes('MOBILECOPY'), JSON.stringify(selectedTracked));

await setClip(SENTINEL);
const copyPoint2 = await barButton('copy');
if (copyPoint2) {
    await page.touchscreen.tap(copyPoint2.x, copyPoint2.y);
    await page.waitForTimeout(700);
    const clip = await getClip();
    check('Copy still works while the app owns the mouse', clip === selectedTracked,
        `clip=${JSON.stringify(clip)}`);
} else {
    check('Copy still works while the app owns the mouse', false, 'no Copy button');
}
await send("printf '\\033[?1003l\\033[?1006l'" + CR);

console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
