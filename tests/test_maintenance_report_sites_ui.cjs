const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');

const stations = [
    {station_id: 1, station_code: 'AWS1', station_name: 'Butaro AWS', station_category: 'Automatic Weather station', district: 'Burera', latitude: -1, longitude: 30, altitude: 1600},
    {station_id: 2, station_code: 'MAN1', station_name: 'Butaro Met', station_category: 'Climatic Station', district: 'Burera', latitude: -1, longitude: 30, altitude: 1600},
    {station_id: 3, station_code: 'ARG1', station_name: 'Other gauge', station_category: 'Automatic Rain Gauge', district: 'Burera', latitude: -1, longitude: 30, altitude: 1600},
    {station_id: 4, station_code: 'MAN2', station_name: 'Remote rain', station_category: 'Rainfall Station', district: 'Burera', latitude: -1.2, longitude: 30.2, altitude: 1700}
];

async function run() {
    const root = path.resolve(__dirname, '../frontend');
    const server = http.createServer(async (request, response) => {
        const filename = path.resolve(root, decodeURIComponent(new URL(request.url, 'http://localhost').pathname.replace(/^\/app\//, '')));
        if (!filename.startsWith(root + path.sep)) return response.writeHead(403).end();
        try {
            const data = await fs.readFile(filename);
            const type = ({'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css'})[path.extname(filename)] || 'application/octet-stream';
            response.writeHead(200, {'Content-Type': type}).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        browser = await chromium.launch({channel: 'chrome', headless: true});
        for (const pageName of ['maintenance.html', 'pre-maintenance-reports.html']) {
            const page = await browser.newPage({viewport: {width: 1200, height: 900}});
            const errors = [];
            const uploads = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.addInitScript(() => sessionStorage.setItem('weather_station_access_token', 'test'));
            await page.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.pathname.startsWith('/app/')) return route.continue();
                if (url.pathname === '/auth/me') return route.fulfill({json: {user_id: 1, full_name: 'Tester', department: 'Admin', must_change_password: false}});
                if (url.pathname.startsWith('/notifications')) return route.fulfill({json: {items: [], unread_count: 0}});
                if (url.pathname === '/stations') return route.fulfill({json: stations});
                if (url.pathname.startsWith('/instruments')) return route.fulfill({json: []});
                if (url.pathname === '/maintenance') return route.fulfill({json: {items: [], summary: {total: 0, stations: 0, instruments: 0}, total: 0, page: 1, page_size: 25}});
                if (url.pathname.endsWith('-reports') && route.request().method() === 'POST') {
                    uploads.push({ids: url.searchParams.get('station_ids'), scope: url.searchParams.get('station_scope')});
                    return route.fulfill({json: {report_id: 1}});
                }
                if (url.pathname.endsWith('-reports')) return route.fulfill({json: {items: [], can_manage: true}});
                return route.fulfill({status: 404, json: {detail: url.pathname}});
            });
            await page.goto(`http://127.0.0.1:${server.address().port}/app/${pageName}`);
            await page.waitForFunction(() => document.querySelectorAll('#maintenanceReportStations input[type=checkbox]').length === 2);
            await page.locator('#maintenanceReportForm').evaluate(el => {
                for (let parent = el.parentElement; parent; parent = parent.parentElement) {
                    if (parent.tagName === 'DETAILS') parent.open = true;
                }
            });
            assert.equal(await page.locator('#maintenanceReportForm').isVisible(), true);
            assert.match(await page.locator('#maintenanceReportStations').textContent(), /Butaro AWS/);
            assert.match(await page.locator('#maintenanceReportStations').textContent(), /Butaro Met/);
            assert.doesNotMatch(await page.locator('#maintenanceReportStations').textContent(), /Other gauge|Remote rain/);
            if (process.env.MAINTENANCE_SCREENSHOT_DIR) {
                await fs.mkdir(process.env.MAINTENANCE_SCREENSHOT_DIR, {recursive: true});
                await page.locator('#maintenanceReportForm').screenshot({path: path.join(process.env.MAINTENANCE_SCREENSHOT_DIR, `${pageName}-desktop.png`)});
                await page.setViewportSize({width: 390, height: 844});
                await page.locator('#maintenanceReportForm').screenshot({path: path.join(process.env.MAINTENANCE_SCREENSHOT_DIR, `${pageName}-mobile.png`)});
                await page.setViewportSize({width: 1200, height: 900});
            }
            await page.locator('#maintenanceReportStations input[value="1"]').check();
            assert.equal(await page.locator('#selectedReportStationCount').innerText(), '1');
            await page.locator('#maintenanceReportStations input[value="2"]').check();
            assert.equal(await page.locator('#selectedReportStationCount').innerText(), '2');
            await page.locator('#maintenanceReportStations input[value="1"]').uncheck();
            assert.equal(await page.locator('#selectedReportStationCount').innerText(), '1');
            await page.locator('#maintenanceReportFile').setInputFiles({name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('report')});
            await page.locator('#maintenanceReportForm button[type=submit]').click();
            await page.waitForFunction(() => document.querySelector('#maintenanceReportMessage')?.textContent.includes('saved'));
            assert.deepEqual(uploads[0], {ids: '2', scope: 'aws_site'});
            await page.locator('#reportStationScope').selectOption('all');
            await page.waitForFunction(() => document.querySelectorAll('#maintenanceReportStations input[type=checkbox]').length === 4);
            await page.locator('#maintenanceReportStations input[value="3"]').check();
            await page.locator('#maintenanceReportFile').setInputFiles({name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('report')});
            await page.locator('#maintenanceReportForm button[type=submit]').click();
            await page.waitForFunction(() => document.querySelector('#maintenanceReportMessage')?.textContent.includes('saved'));
            assert.deepEqual(uploads[1], {ids: '3', scope: 'all'});
            assert.deepEqual(errors, []);
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(resolve => server.close(resolve));
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
