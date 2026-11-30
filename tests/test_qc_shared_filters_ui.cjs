const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');

async function run() {
    const root = path.resolve(__dirname, '../frontend');
    const server = http.createServer(async (request, response) => {
        const file = path.resolve(root, decodeURIComponent(new URL(request.url, 'http://localhost').pathname.replace(/^\/app\//, '')));
        if (!file.startsWith(root + path.sep)) return response.writeHead(403).end();
        try {
            const data = await fs.readFile(file);
            response.writeHead(200, {'Content-Type': ({'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css'})[path.extname(file)] || 'application/octet-stream'}).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        browser = await chromium.launch({channel: 'chrome', headless: true});
        const page = await browser.newPage();
        const errors = [], queries = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            sessionStorage.setItem('weather_station_access_token', 'test');
            localStorage.setItem('station-operations.observation-filters.v1.1', JSON.stringify({districts: 'North', categories: 'Principal Station', stations: 'A', start: '2026-10-01', end: '2026-10-15'}));
        });
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.pathname.startsWith('/app/')) return route.continue();
            if (url.pathname === '/auth/me') return route.fulfill({json: {user_id: 1, full_name: 'Admin', department: 'Admin', must_change_password: false}});
            if (url.pathname.startsWith('/notifications')) return route.fulfill({json: {items: [], unread_count: 0, page: 1, total_pages: 1}});
            if (url.pathname === '/stations') return route.fulfill({json: [
                {station_id: 1, station_code: 'A', station_name: 'Alpha', district: 'North', station_category: 'Principal Station'},
                {station_id: 2, station_code: 'B', station_name: 'Beta', district: 'South', station_category: 'Automatic Weather station'}]});
            if (url.pathname === '/suspected-data') {
                if (url.searchParams.get('status') === 'Resolved') return route.fulfill({json: []});
                queries.push(Object.fromEntries(url.searchParams));
                return route.fulfill({json: {items: [], summary: {reported: 0, open: 0, resolved: 0, reviewed: 0, statuses: {}, measurements: {}}, page: 1, total_pages: 1, total: 0}});
            }
            return route.fulfill({json: []});
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/app/suspected-data.html`);
        await page.waitForFunction(() => document.querySelector('#districtFilter') && document.querySelector('.observation-saved-views'));
        assert.equal(await page.locator('#districtFilter').evaluate(select => select.value), 'North');
        assert.equal(await page.locator('#categoryFilter').evaluate(select => select.value), 'Principal Station');
        assert.equal(await page.locator('#stationFilter').evaluate(select => select.value), '1');
        assert.equal(await page.locator('#suspectedDateFrom').inputValue(), '');
        assert.equal(await page.locator('#suspectedDateTo').inputValue(), '');
        await page.evaluate(() => revealPagePanel(document.getElementById('refreshSuspectedData')));
        await page.locator('#refreshSuspectedData').click();
        assert.equal(queries.at(-1).station_category, 'Principal Station');
        await page.evaluate(() => { const district = document.getElementById('districtFilter'); district.value = 'South'; district.dispatchEvent(new Event('change', {bubbles: true})); });
        assert.deepEqual(await page.locator('#categoryFilter option').evaluateAll(options => options.map(option => option.value)), ['', 'Automatic Weather station']);
        assert.equal(await page.locator('#stationFilter').evaluate(select => select.value), '');
        assert.deepEqual(errors, []);
        console.log('PASS: QC restores shared location filters without treating observation days as reported dates.');
    } finally {
        await browser?.close();
        await new Promise(resolve => server.close(resolve));
    }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
