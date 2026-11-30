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
            response.writeHead(200, {'Content-Type': ({'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css'})[path.extname(filename)] || 'application/octet-stream'}).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        browser = await chromium.launch({channel: 'chrome', headless: true});
        const page = await browser.newPage();
        const errors = [], queries = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => sessionStorage.setItem('weather_station_access_token', 'test'));
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.pathname.startsWith('/app/')) return route.continue();
            if (url.pathname === '/auth/me') return route.fulfill({json: {user_id: 1, full_name: 'Admin', department: 'Admin', must_change_password: false}});
            if (url.pathname.startsWith('/notifications')) return route.fulfill({json: {items: [], unread_count: 0, page: 1, total_pages: 1}});
            if (url.pathname === '/station-categories') return route.fulfill({json: [{name: 'Principal Station'}, {name: 'Automatic Weather station'}, {name: 'Rainfall Station'}]});
            if (url.pathname === '/observation-analysis/data-counts') {
                queries.push(Object.fromEntries(url.searchParams));
                const chosen = new Set((url.searchParams.get('station_categories') || '').split('|').filter(Boolean));
                const items = [['Principal Station', 4], ['Automatic Weather station', 3], ['Rainfall Station', 2]]
                    .filter(([category]) => !chosen.size || chosen.has(category))
                    .map(([station_category, record_count]) => ({record_month: '2026-10', station_category, station_categories: [station_category], record_count, entry_type: 'uploaded'}));
                return route.fulfill({json: {items, warnings: []}});
            }
            return route.fulfill({status: 404, json: {detail: `Unexpected request: ${url.pathname}`}});
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/app/data-counts.html`);
        await page.waitForFunction(() => document.querySelector('#metricRecords').textContent === '9');
        await page.evaluate(() => revealPagePanel(document.querySelector('#filterCategorySummary')));
        assert.equal(await page.locator('#dataCountForm, #countSource').count(), 0);
        await page.locator('#filterCategorySummary').click();
        await page.locator('#filterCategoryOptions input[value="Principal Station"]').check();
        assert.equal(await page.locator('.data-category-filter').evaluate(element => element.open), true);
        await page.locator('#monthFrom').click();
        assert.equal(await page.locator('.data-category-filter').evaluate(element => element.open), false);
        await page.click('#applyFilters');
        await page.waitForFunction(() => document.querySelector('#metricRecords').textContent === '4');
        assert.equal(queries.at(-1).station_categories, 'Principal Station');
        await page.locator('.data-category-filter').evaluate(element => { element.open = true; });
        await page.locator('#filterCategoryOptions input[value="Rainfall Station"]').check();
        await page.click('#applyFilters');
        await page.waitForFunction(() => document.querySelector('#metricRecords').textContent === '6');
        assert.equal(queries.at(-1).station_categories, 'Principal Station|Rainfall Station');
        assert.equal(await page.locator('#dataCountRows tr').count(), 2);
        for (const width of [1440, 390]) {
            await page.setViewportSize({width, height: 900});
            await page.locator('.data-category-filter').evaluate(element => { element.open = true; });
            const options = await page.locator('#filterCategoryOptions label').evaluateAll(labels => labels.map(label => {
                const checkbox = label.querySelector('input').getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(label.lastChild);
                const text = range.getBoundingClientRect();
                return {gap: text.left - checkbox.right, aligned: Math.abs((text.top + text.bottom) / 2 - (checkbox.top + checkbox.bottom) / 2) < 3};
            }));
            assert.ok(options.every(option => option.gap >= 0 && option.gap <= 12 && option.aligned),
                `category checkboxes and labels should align at ${width}px`);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false,
                `horizontal page overflow at ${width}px`);
        }
        assert.deepEqual(errors, []);
        console.log('PASS: uploaded data counts only, with one- and multi-category filters.');
    } finally {
        await browser?.close();
        await new Promise(resolve => server.close(resolve));
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
