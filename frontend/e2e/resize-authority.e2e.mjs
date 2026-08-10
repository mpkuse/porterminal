// Regression checks for the "largest client wins" shared-size authority.
//
// Three Porterminal clients (laptop > tablet > phone) attach the SAME zellij
// session, each on its own tab/PTY. The largest must drive the grid unchanged
// while the smaller ones lock to it and scale locally — the laptop is never
// shrunk by a phone. Also exercises the zellij tab-nav buttons on the phone.
//
// Run via: SESSION=<a live zellij session> node resize-authority.e2e.mjs
// (defaults to resize-lab). Requires the ?e2e build hook and a running server.
import { execSync } from 'node:child_process';
import { chromium } from 'playwright';

const APP_URL = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';
const SESSION = process.env.SESSION || 'resize-lab';
const HERE = new URL('.', import.meta.url).pathname;

const results = [];
const check = (name, pass, detail = '') => {
    results.push({ name, pass });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

function e2eClients() {
    // [{cols,rows}] of zellij clients under the e2e server (winsize "CxR").
    try {
        const out = execSync(`python3 ${HERE}/probe_clients.py 9455`, { encoding: 'utf8' });
        return out.split('\n')
            .filter((l) => l.includes('[E2E]'))
            .map((l) => (l.match(/winsize=(\d+)x(\d+)/) || []).slice(1, 3).map(Number))
            .filter((p) => p.length === 2)
            .map(([cols, rows]) => ({ cols, rows }));
    } catch {
        return [];
    }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function connect(viewport, label, mobile) {
    const context = await browser.newContext({
        viewport, hasTouch: !!mobile, isMobile: !!mobile, deviceScaleFactor: mobile ? 3 : 1,
    });
    const page = await context.newPage();
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ptn?.getActiveTerminal?.(), { timeout: 15000 }).catch(() => {});
    await page.waitForFunction(() => {
        const t = window.__ptn?.getActiveTerminal?.(); if (!t) return false;
        const b = t.buffer.active;
        for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (l && l.translateToString(true).trim()) return true; }
        return false;
    }, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(400);
    return { context, page, label };
}

const grid = (c) => c.page.evaluate(() => window.__ptn.getGrid());

// How far the rendered grid spills out of the tab container it must fit inside.
// A locked follower re-rasterises at a larger font and then CSS-scales; xterm
// rounds cell pixels, so the result can end up wider/taller than the container,
// which `#terminal-container { overflow: hidden }` then clips away silently.
const renderedOverflow = (c) => c.page.evaluate(() => {
    const container = [...document.querySelectorAll('.terminal-instance')]
        .find((element) => element.style.display !== 'none');
    const screen = container?.querySelector('.xterm-screen');
    if (!container || !screen) return null;
    const box = container.getBoundingClientRect();
    const rendered = screen.getBoundingClientRect();
    return {
        x: rendered.width - box.width,
        y: rendered.height - box.height,
        rendered: [Math.round(rendered.width), Math.round(rendered.height)],
        container: [Math.round(box.width), Math.round(box.height)],
    };
});

// Sub-pixel slack: device pixel ratios and cell rounding leave fractional
// remainders that are not visible clipping.
const FIT_TOLERANCE_PX = 1;
function checkFits(label, overflow) {
    check(`${label} renders inside its container at zoom 1`,
        Boolean(overflow) && overflow.x <= FIT_TOLERANCE_PX && overflow.y <= FIT_TOLERANCE_PX,
        overflow
            ? `rendered=${overflow.rendered.join('x')} container=${overflow.container.join('x')}`
              + ` overflow=${overflow.x.toFixed(1)}x${overflow.y.toFixed(1)}`
            : 'no visible terminal');
}

async function ownTab(c) { await c.page.evaluate(() => document.querySelector('#tab-bar .tab-add')?.click()); await c.page.waitForTimeout(1200); }
async function attach(c) {
    await c.page.evaluate((s) => window.__ptn.sendInput(`zellij attach ${s}\r`), SESSION);
    await c.page.waitForTimeout(2800);
}

// ---- attach laptop (largest) -----------------------------------------------
const laptop = await connect({ width: 1600, height: 900 }, 'laptop', false);
await attach(laptop);
const laptopGrid = await grid(laptop);
check('laptop is the unlocked driver after attach', laptopGrid.fixedGrid === null,
    `grid=${laptopGrid.cols}x${laptopGrid.rows} lock=${JSON.stringify(laptopGrid.fixedGrid)}`);

// ---- attach tablet (own tab) -----------------------------------------------
const tablet = await connect({ width: 1024, height: 768 }, 'tablet', true);
await ownTab(tablet);
await attach(tablet);
const laptopAfterTablet = await grid(laptop);
const tabletGrid = await grid(tablet);
check('laptop grid unchanged after tablet joins',
    laptopAfterTablet.cols === laptopGrid.cols && laptopAfterTablet.rows === laptopGrid.rows,
    `${laptopGrid.cols}x${laptopGrid.rows} -> ${laptopAfterTablet.cols}x${laptopAfterTablet.rows}`);
check('tablet locks to the laptop grid (scales locally)',
    tabletGrid.fixedGrid && tabletGrid.fixedGrid.cols === laptopGrid.cols && tabletGrid.fixedGrid.rows === laptopGrid.rows,
    `lock=${JSON.stringify(tabletGrid.fixedGrid)}`);
checkFits('tablet', await renderedOverflow(tablet));

// ---- attach phone (own tab) ------------------------------------------------
const phone = await connect({ width: 390, height: 844 }, 'phone', true);
await ownTab(phone);
await attach(phone);
const laptopAfterPhone = await grid(laptop);
const phoneGrid = await grid(phone);
check('laptop grid STILL unchanged after phone joins (not shrunk)',
    laptopAfterPhone.cols === laptopGrid.cols && laptopAfterPhone.rows === laptopGrid.rows,
    `${laptopGrid.cols}x${laptopGrid.rows} -> ${laptopAfterPhone.cols}x${laptopAfterPhone.rows}`);
check('phone locks to the laptop grid (scales locally)',
    phoneGrid.fixedGrid && phoneGrid.fixedGrid.cols === laptopGrid.cols && phoneGrid.fixedGrid.rows === laptopGrid.rows,
    `lock=${JSON.stringify(phoneGrid.fixedGrid)}`);
checkFits('phone', await renderedOverflow(phone));

// ---- backend ground truth: every zellij client sits at the laptop grid -----
const clients = e2eClients();
check('all zellij clients pinned to the laptop grid (no shrink)',
    clients.length >= 3 && clients.every((c) => c.cols === laptopGrid.cols && c.rows === laptopGrid.rows),
    JSON.stringify(clients));

// ---- windowed desktop Chrome: the reported clipping case -------------------
// Same machine, same browser as the driver — just not maximised. It is smaller
// than the authority, so it locks and takes the fixed-grid rasterise path that
// fullscreen bypasses entirely. Non-mobile at DPR 1, unlike tablet/phone.
const windowed = await connect({ width: 1180, height: 680 }, 'windowed', false);
await ownTab(windowed);
await attach(windowed);
const windowedGrid = await grid(windowed);
check('windowed desktop locks to the laptop grid',
    windowedGrid.fixedGrid && windowedGrid.fixedGrid.cols === laptopGrid.cols && windowedGrid.fixedGrid.rows === laptopGrid.rows,
    `lock=${JSON.stringify(windowedGrid.fixedGrid)}`);
checkFits('windowed desktop', await renderedOverflow(windowed));

// ---- zellij tab-nav buttons on the phone (zoom-independent switching) -------
const navVisible = await phone.page.evaluate(() => {
    const p = document.getElementById('btn-tab-prev');
    const n = document.getElementById('btn-tab-next');
    return !!p && !p.hidden && !!n && !n.hidden;
});
check('zellij tab-nav buttons are visible while locked', navVisible);
await phone.page.evaluate(() => document.getElementById('btn-tab-next')?.click());
await phone.page.waitForTimeout(300);
const stillFixed = (await grid(phone)).fixedGrid !== null;
check('tab-nav keeps the phone in fixed grid', stillFixed, `fixed=${stillFixed}`);

console.log('\n================ SUMMARY ================');
const failed = results.filter((r) => !r.pass);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
