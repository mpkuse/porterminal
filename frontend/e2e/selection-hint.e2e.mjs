// A drag that selects nothing should say why, once.
//
// Zellij and other full-screen apps turn on mouse tracking, so xterm forwards
// drags to them instead of selecting. Holding Shift forces a selection through,
// but nothing on screen says so. No Zellij needed here: writing the mouse
// tracking escape sequence (ESC[?1003h) puts the terminal in the same state.
//
// Run: node selection-hint.e2e.mjs   (needs a running server, see run.sh)
import { chromium } from 'playwright';

const APP_URL = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';
const CR = String.fromCharCode(13);

const results = [];
const check = (name, pass, detail = '') => {
    results.push(pass);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await (await browser.newContext({ viewport: { width: 1200, height: 760 } })).newPage();
await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__ptn?.getActiveTerminal?.(), { timeout: 15000 });
await page.waitForTimeout(1500);

const hintVisible = () => page.evaluate(
    () => Boolean(document.querySelector('.selection-hint-toast')));
const clearHint = () => page.evaluate(
    () => document.querySelector('.selection-hint-toast')?.remove());
const mouseMode = () => page.evaluate(
    () => window.__ptn.getActiveTerminal().modes.mouseTrackingMode);

async function dragAcross({ shift = false } = {}) {
    const g = await page.evaluate(() => {
        const t = window.__ptn.getActiveTerminal();
        const r = t.element.querySelector('.xterm-screen').getBoundingClientRect();
        // Aim at a row with text on it. Selecting blank space "succeeds" but
        // yields an empty string, which is indistinguishable from failure.
        const row = Math.max(0, t.buffer.active.cursorY - 1);
        return {
            y: r.top + (row + 0.5) * (r.height / t.rows),
            x1: r.left + 4 * (r.width / t.cols),
            x2: r.left + 30 * (r.width / t.cols),
        };
    });
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(g.x1, g.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) {
        await page.mouse.move(g.x1 + ((g.x2 - g.x1) * i) / 6, g.y);
        await page.waitForTimeout(20);
    }
    await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
    await page.waitForTimeout(350);
}

// --- mouse tracking off: a drag selects, so there is nothing to explain ------
await page.evaluate((t) => window.__ptn.sendInput(t), 'echo HINT_TEST_AAAA_BBBB_CCCC' + CR);
await page.waitForTimeout(800);
check('baseline has no mouse tracking', (await mouseMode()) === 'none', await mouseMode());
await dragAcross();
check('no hint when a drag selects normally', !(await hintVisible()));

// --- mouse tracking on: the app takes the drag ------------------------------
await page.evaluate((t) => window.__ptn.sendInput(t), "printf '\\033[?1003h'" + CR);
await page.waitForTimeout(900);
check('app has taken the mouse', (await mouseMode()) !== 'none', await mouseMode());

await dragAcross();
check('hint appears when the drag is swallowed', await hintVisible());

// --- shown once only --------------------------------------------------------
await clearHint();
await dragAcross();
check('hint does not appear a second time', !(await hintVisible()));

// --- and Shift really is the workaround it advertises -----------------------
await page.evaluate(() => window.__ptn.getActiveTerminal().clearSelection());
await dragAcross({ shift: true });
const selected = await page.evaluate(
    () => (window.__ptn.getActiveTerminal().getSelection() || '').trim());
check('Shift+drag does select while the app owns the mouse',
    selected.length > 0, JSON.stringify(selected.slice(0, 40)));

await page.evaluate((t) => window.__ptn.sendInput(t), "printf '\\033[?1003l'" + CR);
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
