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
            const type = ({'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml'})[path.extname(filename)] || 'application/octet-stream';
            response.writeHead(200, {'Content-Type': type}).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    let browser;
    try {
        browser = await chromium.launch({channel: 'chrome', headless: true});
        const page = await browser.newPage({acceptDownloads: true});
        const errors = [];
        const calls = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('dialog', dialog => dialog.accept());
        await page.addInitScript(() => sessionStorage.setItem('weather_station_access_token', 'test'));
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.pathname.startsWith('/app/')) return route.continue();
            if (url.pathname === '/auth/me') return route.fulfill({json: {user_id: 1, full_name: 'Tester', department: 'Admin', must_change_password: false}});
            if (url.pathname.startsWith('/notifications')) return route.fulfill({json: {items: [], unread_count: 0}});
            if (url.pathname === '/station-categories') return route.fulfill({json: []});
            if (url.pathname === '/site-contacts/import') {
                calls.push(url.searchParams.get('mode'));
                return route.fulfill({json: {stations: 1, sites: 1, contacts: 2, new_contacts: 2,
                    already_present: 0, duplicate_rows: 0, unknown_stations: [], ambiguous_stations: []}});
            }
            if (url.pathname === '/stations') return route.fulfill({json: {items: [], summary: {total: 0}, page: 1, pages: 1, page_size: 25, total: 0}});
            return route.fulfill({status: 404, json: {detail: url.pathname}});
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/app/stations.html`);
        await page.locator('#downloadSiteContactTemplate').waitFor({state: 'attached'});
        await page.locator('#downloadSiteContactTemplate').evaluate(el => {
            for (let parent = el.parentElement; parent; parent = parent.parentElement) {
                if (parent.tagName === 'DETAILS') parent.open = true;
            }
        });
        await page.locator('#downloadSiteContactTemplate').waitFor({state: 'visible'});
        const downloadPromise = page.waitForEvent('download');
        await page.locator('#downloadSiteContactTemplate').click();
        const download = await downloadPromise;
        assert.equal(download.suggestedFilename(), 'site_contacts_template.csv');
        const template = await fs.readFile(await download.path(), 'utf8');
        assert.equal(template, 'Station Name,Function,Volunteer Name,Volunteer Phone\r\n');
        await page.locator('#siteContactCsvFile').setInputFiles({name: 'contacts.csv', mimeType: 'text/csv',
            buffer: Buffer.from('Station Name,Function,Volunteer Name,Volunteer Phone\nStation 7,Observer,Alice,788498013\nStation 7,Technician,Bob,788498014\n')});
        await page.waitForFunction(() => document.querySelector('#uploadSiteContacts')?.disabled === false);
        assert.match(await page.locator('#siteContactImportMessage').innerText(), /2 contacts across 1 station and 1 site/);
        await page.locator('#uploadSiteContacts').click();
        await page.locator('.edit-reason-dialog textarea').fill('Updated contact list');
        await page.locator('.edit-reason-dialog').getByRole('button', {name: 'Continue'}).click();
        await page.waitForFunction(() => document.querySelector('#siteContactImportMessage')?.textContent.includes('2 contacts added'));
        assert.deepEqual(calls, ['preview', 'upsert']);
        assert.deepEqual(errors, []);
    } finally {
        await browser?.close();
        await new Promise(resolve => server.close(resolve));
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
