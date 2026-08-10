// Regression checks for fixed-grid presentation: a locked follower must render
// its whole grid INSIDE the tab container.
//
// A client smaller than the Zellij size authority gets a `zellij_size_lock` and
// switches to the fixed-grid path in TerminalLayout.ts: it re-rasterises at a
// font that bakes in the fill scale, then applies a residual CSS scale. xterm
// rounds cell metrics to whole pixels, so that render can come out larger than
// the container — and `#terminal-container { overflow: hidden }` clips the
// excess with no scrollbar and no other symptom. Fullscreen never shows this
// because a fullscreen client is usually the authority and skips the path.
//
// No Zellij needed: the ?e2e hook enters fixed-grid mode directly.
//
// Run via: node fixed-grid-fit.e2e.mjs   (needs a running server, see run.sh)
import { chromium } from 'playwright';

const APP_URL = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';

// Sub-pixel slack: device pixel ratios and cell rounding leave fractional
// remainders that are not visible clipping.
const FIT_TOLERANCE_PX = 1;

const results = [];
const check = (name, pass, detail = '') => {
    results.push({ name, pass });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function connect(viewport, deviceScaleFactor = 1) {
    const context = await browser.newContext({ viewport, deviceScaleFactor });
    const page = await context.newPage();
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ptn?.getActiveTerminal?.(), { timeout: 15000 });
    await page.waitForTimeout(500);
    return { context, page };
}

/** Rendered grid size minus the container it must fit inside, in CSS pixels. */
const overflowOf = (page) => page.evaluate(() => {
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

async function enterFixedGrid(page, cols, rows) {
    await page.evaluate(([c, r]) => window.__ptn.enterFixedGrid(c, r), [cols, rows]);
    // fitTerminalToContainer runs behind a requestAnimationFrame.
    await page.waitForTimeout(400);
}

// A locked follower renders an authority grid larger than its own viewport can
// natively hold. These are the shapes that produce awkward cell rounding: wide
// and short, tall and narrow, and a plain oversized 16:9 grid.
const GRIDS = [
    { cols: 213, rows: 51, label: '213x51 (1600x900 laptop authority)' },
    { cols: 240, rows: 30, label: '240x30 (wide, short)' },
    { cols: 100, rows: 90, label: '100x90 (narrow, tall)' },
    { cols: 187, rows: 44, label: '187x44' },
];

// Windowed desktop Chrome at DPR 1 is the reported case; the others cover the
// device pixel ratios where cell rounding behaves differently.
const VIEWPORTS = [
    { viewport: { width: 1180, height: 680 }, dpr: 1, label: 'windowed desktop' },
    { viewport: { width: 1440, height: 810 }, dpr: 1, label: 'large window' },
    { viewport: { width: 900, height: 600 }, dpr: 2, label: 'small window @2x' },
    { viewport: { width: 390, height: 844 }, dpr: 3, label: 'phone @3x' },
];

for (const { viewport, dpr, label } of VIEWPORTS) {
    const client = await connect(viewport, dpr);
    for (const grid of GRIDS) {
        await enterFixedGrid(client.page, grid.cols, grid.rows);
        const overflow = await overflowOf(client.page);
        check(
            `${label} fits ${grid.label}`,
            Boolean(overflow) && overflow.x <= FIT_TOLERANCE_PX && overflow.y <= FIT_TOLERANCE_PX,
            overflow
                ? `rendered=${overflow.rendered.join('x')} container=${overflow.container.join('x')}`
                  + ` overflow=${overflow.x.toFixed(1)}x${overflow.y.toFixed(1)}`
                : 'no visible terminal',
        );
    }
    await client.context.close();
}

console.log('\n================ SUMMARY ================');
const failed = results.filter((r) => !r.pass);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
