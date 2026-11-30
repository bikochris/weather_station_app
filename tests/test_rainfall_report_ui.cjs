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
            const type = ({".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".svg": "image/svg+xml"})[path.extname(filename)] || "application/octet-stream";
            response.writeHead(200, {"Content-Type": type}).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    let browser;
    try {
        browser = await chromium.launch({channel: "chrome", headless: true});
        const page = await browser.newPage({viewport: {width: 1366, height: 900}});
        const errors = [];
        const reports = [];
        const downloads = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.addInitScript(() => sessionStorage.setItem("weather_station_access_token", "test"));
        await page.route("**/*", route => {
            const url = new URL(route.request().url());
            if (url.pathname.startsWith("/app/")) return route.continue();
            if (url.pathname === "/auth/me") return route.fulfill({json: {user_id: 1, full_name: "Tester", department: "Admin", must_change_password: false}});
            if (url.pathname.startsWith("/notifications")) return route.fulfill({json: {items: [], unread_count: 0}});
            if (url.pathname === "/rainfall-reports" && route.request().method() === "POST") {
                reports.push({report_date: url.searchParams.get("report_date"), filename: url.searchParams.get("filename"),
                    station_count: 31, uploaded_by_username: "tester", uploaded_at: "2026-10-19 10:00"});
                return route.fulfill({json: {report_date: url.searchParams.get("report_date"), stations: 31, filename: url.searchParams.get("filename")}});
            }
            if (url.pathname === "/rainfall-reports") return route.fulfill({json: {items: reports}});
            if (url.pathname === "/rainfall-reports/filter-options") return route.fulfill({json: {items: [
                {station_key: "butaro|burera", station_name: "Butaro", district: "Burera", station_category: "Automatic Weather station"},
                {station_key: "ruli|gakenke", station_name: "Ruli", district: "Gakenke", station_category: "Rainfall Station"}
            ]}});
            if (url.pathname === "/rainfall-reports/accumulation") {
                const filtered = url.searchParams.get("comparison") === "gt";
                const items = [
                    {station_name: "Butaro", district: "Burera", latitude: -1.41, longitude: 29.83, rainfall_mm: 22.4, days_reported: 2, days_in_range: 3},
                    {station_name: "Ruli", district: "Gakenke", latitude: -1.81, longitude: 29.81, rainfall_mm: 4.2, days_reported: 1, days_in_range: 3}
                ].filter(item => !filtered || item.rainfall_mm > 20);
                return route.fulfill({json: {items, report_days: 2,
                    from_date: "2026-10-01", to_date: "2026-10-03"}});
            }
            if (url.pathname === "/rainfall-reports/export") {
                downloads.push(url.searchParams.toString());
                return route.fulfill({body: "Station,District\nButaro,Burera\n", contentType: "text/csv"});
            }
            return route.fulfill({status: 404, json: {detail: `Unexpected request ${url.pathname}`}});
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/app/rainfall-report.html`);
        await page.locator("#rainfallReportDate").fill("2026-10-01");
        await page.locator("#rainfallReportFile").setInputFiles({name: "daily.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("file")});
        await page.getByRole("button", {name: "Upload report"}).click();
        await page.waitForFunction(() => document.querySelector("#rainfallUploadMessage")?.textContent.includes("31 station readings"));
        assert.match(await page.locator("#rainfallUploadRows").innerText(), /2026-10-01.*daily.xlsx/s);
        await page.locator("#rainfallTo").fill("2026-10-03");
        assert.equal(await page.locator("#rainfallStationFilter option").count(), 3);
        assert.equal(await page.locator("#rainfallDistrictFilter option").count(), 3);
        assert.equal(await page.locator("#rainfallStationCategoryFilter option").count(), 3);
        await page.locator("#rainfallStationFilter").evaluate(select => { select.value = "butaro|burera"; select.dispatchEvent(new Event("change", {bubbles: true})); });
        await page.locator("#rainfallDistrictFilter").evaluate(select => { select.value = "Burera"; select.dispatchEvent(new Event("change", {bubbles: true})); });
        await page.locator("#rainfallComparison").selectOption("gt");
        await page.locator("#rainfallThreshold").fill("20");
        await page.getByRole("button", {name: "Apply filters"}).click();
        await page.waitForFunction(() => document.querySelector("#rainfallStationCount")?.textContent === "1 station");
        assert.match(await page.locator("#rainfallResultRows").innerText(), /Butaro.*22.4.*2.*3/s);
        assert.doesNotMatch(await page.locator("#rainfallResultRows").innerText(), /Ruli/);
        await page.waitForSelector("#rainfallHeatmap .leaflet-container");
        assert.match(await page.locator("#rainfallHeatmapMeta").innerText(), /1 filtered station.*22.4 mm/s);
        assert.equal(await page.locator("#rainfallHeatmap .weather-geographic-map").count(), 1);
        const markerToggle = page.getByRole("checkbox", {name: "Show station markers"});
        assert.equal(await markerToggle.isChecked(), true);
        await markerToggle.uncheck();
        await page.waitForFunction(() => document.querySelectorAll("#rainfallHeatmap .weather-station-marker").length === 0);
        await markerToggle.check();
        await page.waitForFunction(() => document.querySelectorAll("#rainfallHeatmap .weather-station-marker").length === 1);
        await page.getByRole("button", {name: "Download CSV"}).click();
        await page.waitForFunction(() => document.querySelector("#rainfallResultMessage")?.textContent === "");
        assert.match(downloads[0], /comparison=gt/);
        assert.match(downloads[0], /threshold_mm=20/);
        assert.match(downloads[0], /station_keys=butaro%7Cburera/);
        assert.match(downloads[0], /districts=Burera/);
        if (process.env.RAINFALL_SCREENSHOT_DIR) {
            await fs.mkdir(process.env.RAINFALL_SCREENSHOT_DIR, {recursive: true});
            await page.screenshot({path: path.join(process.env.RAINFALL_SCREENSHOT_DIR, "rainfall-desktop.png"), fullPage: true});
        }
        await page.setViewportSize({width: 390, height: 844});
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), true);
        if (process.env.RAINFALL_SCREENSHOT_DIR) {
            await page.screenshot({path: path.join(process.env.RAINFALL_SCREENSHOT_DIR, "rainfall-mobile.png"), fullPage: true});
        }
        assert.deepEqual(errors, []);
        console.log("Rainfall report UI passed");
    } finally {
        if (browser) await browser.close();
        await new Promise(resolve => server.close(resolve));
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
