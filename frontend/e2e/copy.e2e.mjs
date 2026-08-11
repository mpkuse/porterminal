// Copying selected text must work, by every route a terminal user expects.
//
// Ctrl+Shift+C is the copy shortcut in essentially every Linux terminal. This
// app had no binding for it and listed it as a key to hand to the browser, so
// it opened the DevTools element picker and silently failed to copy. Ctrl+C
// must keep sending SIGINT — a terminal does not copy with it.
//
// Needs no Zellij: the mouse-tracking escape sequences put the terminal in the
// same state, where a plain drag is forwarded to the application and only
// Shift+drag selects.
import { chromium } from 'playwright';

const APP_URL = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';
const CR = String.fromCharCode(13);
const MARK = 'COPYME_AAAA_BBBB_CCCC';
const SENTINEL = 'SENTINEL_NOT_COPIED';

const results = [];
const check = (name, pass, detail = '') => {
    results.push(pass);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
    viewport: { width: 1200, height: 700 },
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
await page.waitForTimeout(1500);

const send = (t) => page.evaluate((s) => window.__ptn.sendInput(s), t);
const setClip = (t) => page.evaluate((s) => navigator.clipboard.writeText(s), t);
const getClip = () => page.evaluate(
    () => navigator.clipboard.readText().then((t) => t.trim()).catch((e) => 'ERR:' + e.message));
const selectionText = () => page.evaluate(
    () => (window.__ptn.getActiveTerminal().getSelection() || '').trim());

async function selectMarker(useShift) {
    await page.evaluate(() => window.__ptn.getActiveTerminal().clearSelection());
    const g = await page.evaluate((mark) => {
        const t = window.__ptn.getActiveTerminal();
        const b = t.buffer.active;
        let row = -1;
        let col = 0;
        for (let i = b.length - 1; i >= 0; i--) {
            const line = b.getLine(i)?.translateToString(true) ?? '';
            const at = line.indexOf(mark);
            if (at >= 0 && !line.includes('echo')) { row = i - b.viewportY; col = at; break; }
        }
        const r = t.element.querySelector('.xterm-screen').getBoundingClientRect();
        return row < 0 ? null : {
            y: r.top + (row + 0.5) * (r.height / t.rows),
            x1: r.left + (col + 0.5) * (r.width / t.cols),
            x2: r.left + (col + mark.length - 0.5) * (r.width / t.cols),
        };
    }, MARK);
    if (!g) return false;
    if (useShift) await page.keyboard.down('Shift');
    await page.mouse.move(g.x1, g.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
        await page.mouse.move(g.x1 + ((g.x2 - g.x1) * i) / 6, g.y);
        await page.waitForTimeout(20);
    }
    await page.mouse.up();
    if (useShift) await page.keyboard.up('Shift');
    await page.waitForTimeout(300);
    return page.evaluate(() => window.__ptn.getActiveTerminal().hasSelection());
}

/** Copy via `action` and report whether the clipboard matches the selection.
 * The selection is the ground truth — a drag can end half a cell short without
 * that being a copy failure. */
async function copyAttempt(useShift, action) {
    await setClip(SENTINEL);
    if (!(await selectMarker(useShift))) return { ok: false, why: 'could not select' };
    const selected = await selectionText();
    await page.evaluate(() => { window.__sent = []; });
    await action();
    await page.waitForTimeout(600);
    const clip = await getClip();
    const sent = (await page.evaluate(() => window.__sent.slice()))
        .filter((f) => !f.trimStart().startsWith('{')).join('');
    return { ok: selected.length > 0 && clip === selected, clip, sent, selected };
}

async function suite(title, useShift) {
    console.log(`\n--- ${title} ---`);
    await send(`echo ${MARK}` + CR);
    await page.waitForTimeout(900);

    let r = await copyAttempt(useShift, () => page.keyboard.press('Control+Shift+KeyC'));
    check('Ctrl+Shift+C copies the selection', r.ok, `clip=${JSON.stringify(r.clip)}`);

    r = await copyAttempt(useShift, () => page.keyboard.press('Control+c'));
    check('Ctrl+C sends SIGINT instead of copying',
        !r.ok && r.sent.includes('\x03'), `sent=${JSON.stringify(r.sent.replace(/\x03/g, '<C-c>'))}`);

    r = await copyAttempt(useShift, () => page.keyboard.press('Control+Insert'));
    check('Ctrl+Insert copies', r.ok);

    r = await copyAttempt(useShift, () => page.evaluate(() => {
        const bar = document.getElementById('selection-bar');
        [...(bar?.querySelectorAll('button') ?? [])]
            .find((b) => /^copy$/i.test(b.textContent.trim()))?.click();
    }));
    check('selection-bar Copy button copies', r.ok);
}

await suite('mouse tracking off (plain drag selects)', false);

// Now let an application own the mouse, as Zellij does.
await send("printf '\\033[?1003h\\033[?1006h'" + CR);
await page.waitForTimeout(900);
check('an application owns the mouse',
    (await page.evaluate(() => window.__ptn.getActiveTerminal().modes.mouseTrackingMode)) !== 'none');
await suite('mouse tracking on (Shift+drag selects)', true);
await send("printf '\\033[?1003l\\033[?1006l'" + CR);
await page.waitForTimeout(500);

// With nothing selected, Ctrl+Shift+C must leave the clipboard alone so the
// browser's own shortcut still works.
console.log('\n--- edge cases ---');
await setClip(SENTINEL);
await page.evaluate(() => window.__ptn.getActiveTerminal().clearSelection());
await page.keyboard.press('Control+Shift+KeyC');
await page.waitForTimeout(400);
check('Ctrl+Shift+C with no selection leaves the clipboard alone',
    (await getClip()) === SENTINEL);

// Ctrl+Shift+V is the terminal paste shortcut and must paste as a paste.
await setClip('LINE_ONE\nLINE_TWO');
await page.evaluate(() => { window.__sent = []; });
await page.keyboard.press('Control+Shift+KeyV');
await page.waitForTimeout(700);
const pasted = (await page.evaluate(() => window.__sent.slice()))
    .filter((f) => !f.trimStart().startsWith('{')).join('');
check('Ctrl+Shift+V pastes, bracketed and CR-normalised',
    pasted.startsWith('\x1b[200~') && pasted.endsWith('\x1b[201~') && !pasted.includes('\n'),
    JSON.stringify(pasted.replace(/\x1b\[200~/, '<PASTE-START>')
        .replace(/\x1b\[201~/, '<PASTE-END>').replace(/\r/g, '<CR>').slice(0, 70)));

console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
