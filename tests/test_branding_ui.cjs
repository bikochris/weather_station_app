const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');

async function run() {
    const root = path.resolve(__dirname, '../frontend');
    const server = http.createServer(async (request, response) => {
        const filename = path.resolve(root, decodeURIComponent(new URL(request.url, 'http://localhost').pathname.replace(/^\/app\//, '')));
        if (!filename.startsWith(root + path.sep)) return response.writeHead(403).end();
        try {
            const data = await fs.readFile(filename);
            const type = ({'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml'})[path.extname(filename)] || 'application/octet-stream';
            response.writeHead(200, {'Content-Type': type}).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        browser = await chromium.launch({channel: 'chrome', headless: true});
        for (const viewport of [{width: 1366, height: 900}, {width: 390, height: 844}]) {
            const page = await browser.newPage({viewport});
            await page.route('**/auth/status', route => route.fulfill({json: {needs_setup: false}}));
            await page.goto(`http://127.0.0.1:${server.address().port}/app/login.html`);
            await page.getByRole('heading', {name: 'Sign in'}).waitFor();
            const logo = page.getByRole('img', {name: 'Rwanda Meteorology'});
            assert.equal(await logo.evaluate(image => image.complete && image.naturalWidth > 0), true);
            assert.equal(await page.locator('.auth-brand').innerText(), 'Weather Stations Management System');
            assert.equal(await page.locator('[data-weather-snapshot]').count(), 0);
            assert.match(await page.title(), /Weather Stations Management System/);
            const password = page.locator('#loginPassword');
            const toggle = page.getByRole('button', {name: 'Show password'});
            await toggle.click();
            assert.equal(await password.getAttribute('type'), 'text');
            await page.getByRole('button', {name: 'Hide password'}).click();
            assert.equal(await password.getAttribute('type'), 'password');
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
            const brand = await page.locator('.auth-brand').boundingBox();
            const logoBox = await logo.boundingBox();
            const help = await page.locator('.auth-help-button').boundingBox();
            if (help) {
                assert.ok(brand.x + brand.width <= help.x || help.y + help.height <= brand.y,
                    'App name and Help button should not overlap');
                assert.ok(logoBox.x + logoBox.width <= help.x || help.y + help.height <= logoBox.y,
                    'Logo and Help button should not overlap');
            }
            if (process.env.BRANDING_SCREENSHOT_DIR) {
                await fs.mkdir(process.env.BRANDING_SCREENSHOT_DIR, {recursive: true});
                await page.screenshot({path: path.join(process.env.BRANDING_SCREENSHOT_DIR, `login-${viewport.width}.png`), fullPage: true});
            }
            await page.route('**/auth/me', route => route.fulfill({json: {
                user_id: 1, username: 'tester', full_name: 'Test User', department: 'Admin', must_change_password: false
            }}));
            await page.evaluate(() => sessionStorage.setItem('weather_station_access_token', 'test-token'));
            await page.goto(`http://127.0.0.1:${server.address().port}/app/index.html`);
            assert.equal(await page.locator('[data-weather-snapshot]').count(), 0);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
            if (process.env.BRANDING_SCREENSHOT_DIR) {
                await page.screenshot({path: path.join(process.env.BRANDING_SCREENSHOT_DIR, `home-${viewport.width}.png`), fullPage: true});
                await page.screenshot({path: path.join(process.env.BRANDING_SCREENSHOT_DIR, `home-viewport-${viewport.width}.png`)});
            }
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(resolve => server.close(resolve));
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
