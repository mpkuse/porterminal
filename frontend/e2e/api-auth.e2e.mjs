// The HTTP API must be behind the same password as the terminal.
//
// It was not. Anyone who could reach the port could read the config, plant a
// toolbar button — which runs a shell command when tapped — turn the password
// requirement off, or shut the server down, all without knowing the password.
//
// This drives a real browser against a password-protected instance and checks
// both halves: that an outsider gets nothing, and that the app itself still
// works once someone logs in.
//
// Needs a server started with a password; run-secure.sh does that.
import { chromium } from 'playwright';

const BASE = process.env.PTN_SECURE_URL || 'http://127.0.0.1:9457';
const PASSWORD = process.env.PTN_SECURE_PASSWORD || 'supersecret123';

const results = [];
const check = (name, pass, detail = '') => {
    results.push(pass);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

// ---------------------------------------------------------- without a token
const closed = [
    ['GET', '/api/config'],
    ['GET', '/api/tabs'],
    ['GET', '/api/password'],
    ['GET', '/api/settings'],
    ['POST', '/api/buttons'],
    ['POST', '/api/settings'],
    ['POST', '/api/password'],
    ['DELETE', '/api/password'],
    ['POST', '/api/password/require'],
    ['POST', '/api/config/reload'],
    ['POST', '/api/shutdown'],
];
for (const [method, path] of closed) {
    const res = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : '{}',
    });
    check(`${method} ${path} refuses an unauthenticated caller`, res.status === 401,
        `HTTP ${res.status}`);
}

// The server has to stay reachable, or the shutdown check above passed for the
// wrong reason.
check('the server survived the unauthenticated shutdown attempt',
    (await fetch(BASE + '/health')).ok);

// --------------------------------------------------------------- open paths
for (const path of ['/', '/health']) {
    const res = await fetch(BASE + path);
    check(`${path} stays reachable so the page can ask for a password`, res.ok,
        `HTTP ${res.status}`);
}

// ------------------------------------------------------------ the exchange
let res = await fetch(BASE + '/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'not the password' }),
});
check('a wrong password is refused', res.status === 401, `HTTP ${res.status}`);

res = await fetch(BASE + '/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
});
const token = res.ok ? (await res.json()).token : null;
check('the right password yields a token', Boolean(token) && token.length >= 32);

if (token) {
    const ok = await fetch(BASE + '/api/config', { headers: { 'X-Porterminal-Token': token } });
    check('the token opens the API', ok.status === 200, `HTTP ${ok.status}`);
    const forged = await fetch(BASE + '/api/config', {
        headers: { 'X-Porterminal-Token': token.slice(0, -1) + 'x' },
    });
    check('a near-miss token is refused', forged.status === 401, `HTTP ${forged.status}`);
}

// ------------------------------------------------------- the app still works
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1200, height: 760 } });
const page = await context.newPage();
// Record every API response. A 401 before logging in is the design working —
// the page has no credential yet — so what matters is what happens after.
const apiCalls = [];
page.on('response', (r) => {
    if (r.url().includes('/api/')) apiCalls.push({ url: r.url(), status: r.status() });
});
// Responses are recorded asynchronously, so a 401 from the first page can be
// appended after the moment of login. Segment by navigation instead: a
// successful login reloads, so only calls after the last navigation belong to
// the logged-in app.
page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) apiCalls.length = 0;
});

await page.goto(BASE + '/?e2e=1', { waitUntil: 'domcontentloaded' });
// No saved password yet, so the overlay should appear rather than the app
// silently running on defaults.
const overlay = await page.waitForSelector('#auth-overlay:not(.hidden), .auth-overlay:not(.hidden)',
    { timeout: 15000 }).catch(() => null);
check('a fresh browser is asked for the password', Boolean(overlay));

if (overlay) {
    // #auth-password specifically: the settings panel has its own password
    // fields, and a looser selector picks one of those hidden inputs instead.
    await page.fill('#auth-password', PASSWORD);
    await page.keyboard.press('Enter');
    // A successful login reloads the page so the config can be fetched with a
    // token; wait for the terminal to come up on the other side.
    await page.waitForFunction(() => window.__ptn?.getActiveTerminal?.(), { timeout: 25000 })
        .catch(() => {});
    await page.waitForTimeout(4000);

    const state = await page.evaluate(async () => {
        const term = window.__ptn?.getActiveTerminal?.();
        const res = await fetch('/api/config', {
            headers: { 'X-Porterminal-Token': 'definitely-not-valid' },
        });
        return { hasTerminal: Boolean(term), forgedStatus: res.status };
    });
    check('the terminal comes up after logging in', state.hasTerminal);
    check('a forged token is still refused from inside the page',
        state.forgedStatus === 401, `HTTP ${state.forgedStatus}`);

    // A guard that locks the application out is not a fix. Reload once more,
    // now that the password is saved, and require a completely clean run: an
    // in-flight request from an earlier page can otherwise be attributed to the
    // wrong one, which is exactly how this check first reported a false alarm.
    apiCalls.length = 0;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ptn?.getActiveTerminal?.(), { timeout: 20000 })
        .catch(() => {});
    await page.waitForTimeout(3000);

    check('a returning browser is not asked again',
        !(await page.evaluate(() => {
            const o = document.getElementById('auth-overlay');
            return Boolean(o) && !o.classList.contains('hidden');
        })));
    check('it loads its config straight away',
        apiCalls.some((c) => c.url.endsWith('/api/config') && c.status === 200),
        apiCalls.map((c) => `${c.status} ${c.url.split('/api/')[1]}`).join(', ') || 'no calls');
    check('nothing is rejected on a logged-in load',
        !apiCalls.some((c) => c.status === 401),
        apiCalls.filter((c) => c.status === 401).map((c) => c.url).join(', ') || 'none');
}

console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
