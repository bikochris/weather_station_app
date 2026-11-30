const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const {chromium} = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");

async function run() {
    const root = path.resolve(__dirname, "../frontend");
    const server = http.createServer(async (request, response) => {
        const filename = path.resolve(root, decodeURIComponent(new URL(request.url, "http://localhost").pathname.replace(/^\/app\//, "")));
        if (!filename.startsWith(root + path.sep)) return response.writeHead(403).end();
        try {
            const data = await fs.readFile(filename);
            const type = ({".html": "text/html", ".js": "application/javascript", ".css": "text/css"})[path.extname(filename)] || "application/octet-stream";
            response.writeHead(200, {"Content-Type": type}).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    let browser;
    try {
        browser = await chromium.launch({channel: "chrome", headless: true});
        const page = await browser.newPage({viewport: {width: 1366, height: 900}});
        const errors = [];
        const photos = new Map();
        const photoBytes = new Map();
        const contacts = [];
        let stationCategory = "Principal Station";
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=", "base64");
        page.on("pageerror", error => errors.push(error.message));
        page.on("dialog", dialog => dialog.accept());
        await page.addInitScript(() => sessionStorage.setItem("weather_station_access_token", "test"));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.pathname.startsWith("/app/")) return route.continue();
            if (url.hostname.endsWith("openstreetmap.org")) return route.abort();
            if (url.pathname === "/auth/me") return route.fulfill({json: {user_id: 1, full_name: "Tester", department: "Admin", must_change_password: false}});
            if (url.pathname.startsWith("/notifications")) return route.fulfill({json: {items: [], unread_count: 0}});
            if (url.pathname === "/stations/7/profile") return route.fulfill({json: {
                station: {station_id: 7, station_code: "S7", station_name: "Byumba Met", latitude: -1.58, longitude: 30.06, altitude: 2200,
                    province: "Northern", district: "Gicumbi", sector: "Byumba", station_category: stationCategory, status: "Operational"},
                colocated: [{station_id: 8, station_name: "Byumba_AWS", station_category: "Automatic Weather station"}]
            }});
            if (url.pathname === "/stations/7/site-contact") {
                return route.fulfill({json: {contacts}});
            }
            if (url.pathname === "/public/stations/7/qr.svg") {
                return route.fulfill({contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>'});
            }
            if (url.pathname === "/stations/7/site-contacts" && route.request().method() === "POST") {
                const contact = {contact_id: contacts.length + 1, ...route.request().postDataJSON()};
                contacts.push(contact);
                return route.fulfill({json: {contact}});
            }
            if (url.pathname.startsWith("/stations/7/site-contacts/")) {
                const id = Number(url.pathname.split("/").at(-1));
                const index = contacts.findIndex(contact => contact.contact_id === id);
                if (route.request().method() === "PUT") {
                    contacts[index] = {contact_id: id, ...route.request().postDataJSON()};
                    return route.fulfill({json: {contact: contacts[index]}});
                }
                if (route.request().method() === "DELETE") {
                    contacts.splice(index, 1);
                    return route.fulfill({status: 204, body: ""});
                }
            }
            if (url.pathname === "/stations/7/photos" && route.request().method() === "GET") {
                return route.fulfill({json: {items: [...photos.values()]}});
            }
            if (url.pathname.startsWith("/stations/7/photos/")) {
                const view = url.pathname.split("/").at(-1);
                if (route.request().method() === "POST") {
                    const metadata = {photo_view: view, original_filename: url.searchParams.get("filename"),
                        uploaded_by_username: "tester", uploaded_at: "2026-10-18T10:00:00"};
                    photos.set(view, metadata);
                    photoBytes.set(view, route.request().postDataBuffer());
                    return route.fulfill({json: metadata});
                }
                if (route.request().method() === "DELETE") {
                    photos.delete(view);
                    photoBytes.delete(view);
                    return route.fulfill({status: 204, body: ""});
                }
                if (photos.has(view)) return route.fulfill({body: photoBytes.get(view) || png, contentType: "image/png"});
                return route.fulfill({status: 404, json: {detail: "Photo not found"}});
            }
            if (url.pathname === "/observation-analysis/station-summary/S7") return route.fulfill({json: {total_readings: 3, elements: [
                {element_id: "101", readings: 3, first_at: "2026-10-01 08:00", latest_at: "2026-10-01 10:00", latest_value: 20.4}
            ], warnings: []}});
            if (url.pathname === "/station-instruments") return route.fulfill({json: {items: [{instrument_name: "Thermometer", status: "Operational"}], total: 1}});
            if (url.pathname === "/maintenance") return route.fulfill({json: {items: [], total: 0}});
            if (url.pathname === "/station-inspections") return route.fulfill({json: {items: [], total: 0}});
            if (url.pathname === "/suspected-data") return route.fulfill({json: {items: [], total: 0}});
            if (url.pathname === "/station-performance") return route.fulfill({json: {items: [{report_month: "2026-10-01", score: 83.2}], total: 1}});
            if (url.pathname === "/performance-upload/results") return route.fulfill({json: {items: [{report_month: "2026-10", daily_available: 20, hourly_available: 50, daily_expected: 25, hourly_expected: 75, overall_percent: 70}]}});
            if (url.pathname === "/station-visitors") return route.fulfill({json: {items: []}});
            if (url.pathname === "/station-volunteers") return route.fulfill({json: {items: []}});
            return route.fulfill({status: 404, json: {detail: `Unexpected request: ${url.pathname}`}});
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/app/station-profile.html?station_id=7`);
        await page.waitForFunction(() => document.querySelector("#profileObservationsSummary")?.textContent.includes("3 numeric readings"));
        assert.equal(await page.locator("#profileTitle").innerText(), "Byumba Met");
        assert.match(await page.locator("#profileColocated").innerText(), /Byumba_AWS/);
        assert.match(await page.locator("#profilePerformanceContent").innerText(), /83.2/);
        assert.match(await page.locator("#profileUploadPerformance").innerText(), /70/);
        assert.match(await page.locator("#profileInstrumentsContent").innerText(), /Thermometer/);
        assert.match(await page.locator("#profileMaintenanceContent").innerText(), /No maintenance records/);
        assert.equal(await page.locator("#profileReadingCount").innerText(), "3");
        assert.equal(await page.locator("#profileAvailability").innerText(), "70%");
        assert.equal(await page.locator('.profile-jump a[aria-current="location"]').innerText(), "Station and site");
        assert.match(await page.locator('#profileContactEmpty').innerText(), /No site contacts recorded/);
        await page.locator('#profileContactAdd').click();
        await page.locator('#profileContactFunctionInput').fill('Site observer');
        await page.locator('#profileContactNameInput').fill('Alice');
        await page.locator('#profileContactNumberInput').fill('+250 700 000 000');
        await page.locator('#profileContactSave').click();
        await page.waitForFunction(() => document.querySelectorAll('.profile-contact-row').length === 1);
        assert.equal(await page.locator('.profile-contact-row a').first().getAttribute('href'), 'tel:+250700000000');
        await page.locator('#profileContactAdd').click();
        await page.locator('#profileContactFunctionInput').fill('Technician');
        await page.locator('#profileContactNameInput').fill('Bob');
        await page.locator('#profileContactNumberInput').fill('788498013');
        await page.locator('#profileContactSave').click();
        await page.waitForFunction(() => document.querySelectorAll('.profile-contact-row').length === 2);
        await page.getByRole('button', {name: 'Edit Alice'}).click();
        await page.locator('#profileContactNameInput').fill('Alice M.');
        await page.locator('#profileContactSave').click();
        await page.locator('.edit-reason-dialog textarea').fill('Updated contact name');
        await page.locator('.edit-reason-dialog').getByRole('button', {name: 'Continue'}).click();
        await page.waitForFunction(() => document.querySelector('#profileContactList')?.textContent.includes('Alice M.'));
        assert.equal(contacts[0].name, 'Alice M.');
        await page.getByRole('button', {name: 'Remove Bob'}).click();
        await page.locator('.edit-reason-dialog textarea').fill('Duplicate contact');
        await page.locator('.edit-reason-dialog').getByRole('button', {name: 'Continue'}).click();
        await page.waitForFunction(() => document.querySelectorAll('.profile-contact-row').length === 1);
        assert.equal(await page.locator('#profileContactImport').count(), 0);
        await page.getByRole('button', {name: 'QR code'}).click();
        await page.locator('#stationQrBaseUrl').fill('https://weather.example.org');
        assert.match(await page.locator('.station-qr-address').innerText(), /public-station.html\?station=7/);
        assert.equal(await page.locator('.station-qr-image').evaluate(image => image.complete && image.naturalWidth > 0), true);
        await page.locator('#stationQrDialog').getByRole('button', {name: 'Close'}).click();
        assert.deepEqual(await page.locator(".profile-photo-item h4").allInnerTexts(), ["Station"]);
        assert.equal(await page.locator("#profilePhotoCount").innerText(), "0 / 1 photos");
        if (process.env.PROFILE_SCREENSHOT_DIR) {
            await fs.mkdir(process.env.PROFILE_SCREENSHOT_DIR, {recursive: true});
            await page.screenshot({path: path.join(process.env.PROFILE_SCREENSHOT_DIR, "station-profile-desktop.png"), fullPage: true});
        }
        await page.setViewportSize({width: 390, height: 844});
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), true);
        assert.equal(await page.locator("#profileObservationsContent .table-wrap").evaluate(element => element.scrollWidth > element.clientWidth), true);
        assert.equal(await page.locator("#profileObservationsContent td:nth-child(3)").evaluate(element => element.getBoundingClientRect().width >= 100), true);
        if (process.env.PROFILE_SCREENSHOT_DIR) {
            await page.screenshot({path: path.join(process.env.PROFILE_SCREENSHOT_DIR, "station-profile-mobile.png"), fullPage: true});
        }
        stationCategory = "Automatic Weather station";
        await page.reload();
        await page.waitForFunction(() => document.querySelectorAll(".profile-photo-item").length === 2);
        assert.deepEqual(await page.locator(".profile-photo-item h4").allInnerTexts(), ["Station", "Inside box"]);
        const [landscape, portrait] = (await page.evaluate(() => [[800, 500], [500, 800]].map(([width, height]) => {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d");
            context.fillStyle = width > height ? "#4a7b53" : "#406f91";
            context.fillRect(0, 0, width, height);
            return canvas.toDataURL("image/png").split(",")[1];
        }))).map(value => Buffer.from(value, "base64"));
        const slots = page.locator(".profile-photo-item");
        await slots.nth(0).locator('input[type="file"]').setInputFiles({name: "station.png", mimeType: "image/png", buffer: landscape});
        await page.waitForFunction(() => document.querySelector("#profilePhotoCount").textContent === "1 / 2 photos");
        await slots.nth(0).locator(".profile-photo-frame img").waitFor({state: "visible"});
        await slots.nth(1).locator('input[type="file"]').setInputFiles({name: "inside-box.png", mimeType: "image/png", buffer: portrait});
        await page.waitForFunction(() => document.querySelector("#profilePhotoCount").textContent === "2 / 2 photos");
        await slots.nth(1).getByRole("button", {name: "View full size"}).waitFor({state: "visible"});
        const frames = await slots.locator(".profile-photo-frame").evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height));
        assert.ok(Math.abs(frames[0] - frames[1]) < 2, `Photo frames differ: ${frames}`);
        await slots.nth(1).getByRole("button", {name: "View full size"}).click();
        assert.equal(await page.locator(".profile-photo-dialog img").evaluate(image => image.naturalHeight > image.naturalWidth), true);
        await page.locator(".profile-photo-dialog").getByRole("button", {name: "Close"}).click();
        if (process.env.PROFILE_SCREENSHOT_DIR) {
            await page.setViewportSize({width: 1366, height: 900});
            await page.screenshot({path: path.join(process.env.PROFILE_SCREENSHOT_DIR, "station-profile-photos-desktop.png"), fullPage: true});
            await page.setViewportSize({width: 390, height: 844});
            await page.screenshot({path: path.join(process.env.PROFILE_SCREENSHOT_DIR, "station-profile-photos-mobile.png"), fullPage: true});
        }
        await slots.nth(0).locator('input[type="file"]').setInputFiles({name: "new-station.png", mimeType: "image/png", buffer: png});
        await page.waitForFunction(() => document.querySelector(".profile-photo-item .profile-photo-meta").textContent.includes("new-station.png"));
        await slots.nth(0).getByRole("button", {name: "Remove"}).click();
        await page.waitForFunction(() => document.querySelector("#profilePhotoCount").textContent === "1 / 2 photos");
        await slots.nth(1).locator(".profile-photo-frame img").waitFor({state: "visible"});
        assert.equal(photos.has("station"), false);
        assert.equal(photos.has("inside_box"), true);
        assert.deepEqual(errors, []);
        console.log("Station profile UI passed");
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
