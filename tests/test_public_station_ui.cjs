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
            const type = ({'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png'})[path.extname(filename)] || 'application/octet-stream';
            response.writeHead(200, {'Content-Type': type}).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        browser = await chromium.launch({channel: 'chrome', headless: true});
        for (const viewport of [{width: 1366, height: 900}, {width: 390, height: 844}]) {
            const page = await browser.newPage({viewport});
            const requests = [];
            await page.route('**/*', route => {
                const url = new URL(route.request().url());
                if (url.hostname.endsWith('openstreetmap.org')) return route.abort();
                if (url.pathname === '/public/stations/7/profile') {
                    requests.push(route.request());
                    const correct = route.request().postDataJSON().station_code === 'S7';
                    return route.fulfill(correct ? {json: {
                        station: {station_id: 7, station_code: 'S7', station_name: 'Byumba Met',
                            station_category: 'Principal Station', status: 'Operational',
                            province: 'North', district: 'Gicumbi', sector: 'Byumba', latitude: -1.58,
                            longitude: 30.06, altitude: 2200},
                        colocated: [{station_name: 'Byumba_AWS'}], photos: [],
                        observations: [{element_id: '101', readings: 25, first_at: '2026-10-01 08:00',
                            latest_at: '2026-10-20 08:00', latest_value: 22.1}],
                        availability: [{report_month: '2026-10-01', daily_available: 12, daily_expected: 15,
                            hourly_available: 0, hourly_expected: 0, overall_percent: 80}],
                        performance: [{report_month: '2026-10-01', score: 85}],
                        instruments: [{instrument_name: 'Thermometer', model: 'T1', status: 'Working'}],
                        maintenance: [], inspections: [], quality: [],
                        people: {site_contacts: 2, volunteers: 1, visits: 3, visitors: 6}
                    }} : {status: 404, json: {detail: 'Station ID does not match this QR code'}});
                }
                return route.continue();
            });
            await page.goto(`http://127.0.0.1:${server.address().port}/app/public-station.html?station=7`);
            assert.equal(await page.locator('.public-header strong').innerText(), 'Weather Stations Management System');
            assert.equal(await page.locator('#stationReport').isVisible(), false);
            assert.ok((await page.locator('#stationCode').boundingBox()).height >= 44);
            if (process.env.PUBLIC_STATION_SCREENSHOT_DIR) {
                await fs.mkdir(process.env.PUBLIC_STATION_SCREENSHOT_DIR, {recursive: true});
                await page.screenshot({path: path.join(process.env.PUBLIC_STATION_SCREENSHOT_DIR, `gate-${viewport.width}.png`)});
            }
            await page.locator('#stationCode').fill('WRONG');
            await page.getByRole('button', {name: 'Open station'}).click();
            await page.getByRole('alert').getByText('Station ID does not match this QR code').waitFor();
            await page.locator('#stationCode').fill('S7');
            await page.getByRole('button', {name: 'Open station'}).click();
            await page.locator('#stationName').getByText('Byumba Met').waitFor();
            assert.match(await page.locator('#stationObservations').innerText(), /25/);
            assert.match(await page.locator('#stationInstruments').innerText(), /Thermometer/);
            assert.match(await page.locator('#stationPeopleSummary').innerText(), /Site contacts/i);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
            assert.equal(requests.length, 2);
            assert.ok(requests.every(request => !request.headers().authorization));
            if (process.env.PUBLIC_STATION_SCREENSHOT_DIR) {
                await fs.mkdir(process.env.PUBLIC_STATION_SCREENSHOT_DIR, {recursive: true});
                await page.screenshot({path: path.join(process.env.PUBLIC_STATION_SCREENSHOT_DIR, `station-${viewport.width}.png`), fullPage: true});
            }
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(resolve => server.close(resolve));
    }
}

run().catch(error => {console.error(error); process.exitCode = 1;});
