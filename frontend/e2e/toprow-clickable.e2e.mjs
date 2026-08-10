// The terminal's first row must be clickable, and stay visible.
//
// Row 0 is where Zellij draws its tab bar, so clicking it is how you switch
// tabs. Two things have broken that:
//
//   * the auto-hide toolbar's 10px hover strip sat over row 0 and swallowed the
//     click, and once revealed the bar itself covered the row;
//   * zooming a locked grid with A+ anchored on the text cursor, which sits near
//     the bottom, scrolling row 0 off the top of the screen.
//
// A click is only really delivered if the terminal emits a button press report
// (ESC[<0;col;rowM). A motion report alone (ESC[<35;...) means the pointer got
// there but the press was intercepted.
//
// Needs no Zellij: the mouse tracking escape sequence puts the terminal in the
// same state, and the ?e2e hook can enter fixed-grid mode directly.
import { chromium } from 'playwright';

const APP_URL = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';
const CR = String.fromCharCode(13);

const results = [];
const check = (name, pass, detail = '') => {
    results.push(pass);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1100, height: 640 } });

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

const send = (text) => page.evaluate((s) => window.__ptn.sendInput(s), text);
const appClasses = () => page.evaluate(() => document.getElementById('app').className);

/** Click the middle of row 0 and report which mouse events reached the PTY. */
async function clickRowZero() {
    const point = await page.evaluate(() => {
        const term = window.__ptn.getActiveTerminal();
        const rect = term.element.querySelector('.xterm-screen').getBoundingClientRect();
        return {
            x: rect.left + (12.5 / term.cols) * rect.width,
            y: rect.top + (0.5 / term.rows) * rect.height,
        };
    });
    await page.evaluate(() => { window.__sent = []; });
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(500);
    const frames = (await page.evaluate(() => window.__sent.slice()))
        .filter((f) => !f.trimStart().startsWith('{'));
    return { pressed: frames.some((f) => /\[<0;/.test(f)), frames };
}

// An application takes the mouse, as Zellij does.
// Zellij enables motion reporting *and* SGR encoding; without the latter xterm
// emits no reports at all, so both are needed to reproduce its behaviour.
await send("printf '\\033[?1003h\\033[?1006h'" + CR);
await page.waitForTimeout(900);
check('an application owns the mouse',
    (await page.evaluate(() => window.__ptn.getActiveTerminal().modes.mouseTrackingMode)) !== 'none');

check('desktop toolbar starts auto-hidden',
    (await appClasses()).includes('desktop-toolbar-autohide'), await appClasses());

const autohidden = await clickRowZero();
check('row 0 click reaches the terminal while the toolbar is auto-hidden',
    autohidden.pressed, JSON.stringify(autohidden.frames.map((f) => f.replace(/\x1b/g, '<ESC>'))));

// A quick pass over the top edge must not slide the toolbar over row 0, but a
// deliberate dwell must still reveal it.
await page.mouse.move(600, 400);
await page.waitForTimeout(300);
await page.mouse.move(600, 3);
await page.mouse.move(600, 300);
await page.waitForTimeout(150);
check('passing over the top edge does not reveal the toolbar',
    !(await appClasses()).includes('desktop-toolbar-revealed'));

await page.mouse.move(600, 3);
await page.waitForTimeout(600);
check('dwelling at the top edge still reveals the toolbar',
    (await appClasses()).includes('desktop-toolbar-revealed'), await appClasses());

await page.mouse.move(600, 400);
await page.waitForTimeout(1400);
check('the toolbar hides again once the pointer leaves',
    !(await appClasses()).includes('desktop-toolbar-revealed'));

// Zooming a locked grid must not scroll row 0 out of view.
await page.evaluate(() => window.__ptn.enterFixedGrid(200, 50));
await page.waitForTimeout(600);
for (let i = 0; i < 3; i++) {
    await page.evaluate(() => document.getElementById('btn-font-up')?.click());
    await page.waitForTimeout(280);
}
const zoomed = await page.evaluate(() => {
    const container = [...document.querySelectorAll('.terminal-instance')]
        .find((e) => e.style.display !== 'none');
    const screen = container.querySelector('.xterm-screen');
    return {
        zoom: window.__ptn.getGrid()?.zoom,
        clippedAbove: container.getBoundingClientRect().top - screen.getBoundingClientRect().top,
    };
});
check('A+ actually zooms a locked grid', zoomed.zoom > 1, `zoom=${zoomed.zoom}`);
check('row 0 stays visible after zooming', zoomed.clippedAbove <= 1,
    `clippedAbove=${zoomed.clippedAbove.toFixed(0)}px`);

await send("printf '\\033[?1003l\\033[?1006l'" + CR);
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
