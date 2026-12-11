import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = process.env.PTN_URL || 'http://127.0.0.1:9455/?e2e=1';
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function load(page) {
    await page.goto(url);
    await page.waitForFunction(() => window.__ptn?.getActiveTerminal());
}

async function expectRows(page, visible) {
    for (const id of ['toolbar-row1', 'toolbar-row2']) {
        await page.locator('#' + id).waitFor({ state: visible ? 'visible' : 'hidden' });
    }
    assert.equal(await page.locator('#settings-shortcut-rows').isChecked(), visible);
}

try {
    const desktop = await browser.newPage({ viewport: { width: 1100, height: 700 } });
    await load(desktop);
    await expectRows(desktop, false);
    // Before an explicit choice, moving between layouts follows their defaults.
    await desktop.setViewportSize({ width: 640, height: 700 });
    await expectRows(desktop, true);
    await desktop.setViewportSize({ width: 1100, height: 700 });
    await expectRows(desktop, false);

    await desktop.mouse.move(400, 3);
    await desktop.locator('#btn-settings').click();
    const autohide = desktop.getByRole('switch', { name: 'Auto-hide tab bar' });
    assert.ok(await autohide.isChecked());
    await desktop.getByText('Auto-hide tab bar', { exact: true }).click();
    assert.equal(await desktop.locator('#btn-toolbar-autohide').getAttribute('aria-pressed'), 'false');
    await desktop.getByText('Show shortcut rows', { exact: true }).click();
    await load(desktop);
    await expectRows(desktop, true);
    assert.equal(await desktop.locator('#btn-toolbar-autohide').getAttribute('aria-pressed'), 'false');
    await desktop.locator('#btn-toolbar-autohide').click();
    await desktop.locator('#btn-settings').click();
    assert.ok(await autohide.isChecked());
    console.log('PASS desktop defaults, explicit shortcut rows, saved pin and Settings synchronization');
    await desktop.close();

    const phone = await browser.newPage({
        viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    });
    await load(phone);
    await expectRows(phone, true);
    const terminalRows = await phone.evaluate(() => window.__ptn.getActiveTerminal().rows);
    await phone.locator('#btn-ctrl').tap();
    assert.ok(await phone.locator('#btn-ctrl').evaluate(el => el.classList.contains('sticky')));
    await phone.locator('#btn-settings').tap();
    const phoneAutohide = phone.getByRole('switch', { name: 'Auto-hide tab bar' });
    assert.ok(await phoneAutohide.isChecked());
    await phone.getByText('Auto-hide tab bar', { exact: true }).tap();
    assert.equal(await phoneAutohide.isChecked(), false);
    await phone.getByText('Show shortcut rows', { exact: true }).tap();
    await expectRows(phone, false);
    assert.equal(await phone.locator('#btn-ctrl').evaluate(el => el.classList.contains('sticky')), false);
    await phone.waitForFunction(rows => window.__ptn.getActiveTerminal().rows > rows, terminalRows);
    await load(phone);
    await expectRows(phone, false);
    await phone.locator('#btn-settings').tap();
    assert.equal(await phoneAutohide.isChecked(), false);
    await phone.getByText('Auto-hide tab bar', { exact: true }).tap();
    await phone.getByText('Show shortcut rows', { exact: true }).tap();
    await expectRows(phone, true);
    await phone.locator('#settings-close').tap();
    const barBottom = () => phone.locator('#top-bar').evaluate(el => el.getBoundingClientRect().bottom);
    assert.ok(await barBottom() > 0);
    // Actual mouse input on a touch-primary, narrow viewport, as on windowed DeX.
    await phone.mouse.move(190, 500);
    await phone.waitForFunction(() => document.getElementById('top-bar').getBoundingClientRect().bottom <= 0);
    await phone.mouse.move(190, 3);
    await phone.waitForFunction(() => document.getElementById('top-bar').getBoundingClientRect().top >= 0);
    await phone.touchscreen.tap(190, 500);
    await phone.waitForFunction(() => !document.getElementById('app').classList.contains('desktop-toolbar-autohide'));
    assert.ok(await barBottom() > 0);
    console.log('PASS touch settings, terminal refit, DeX mouse hover and switching back to touch');
} finally {
    await browser.close();
}
