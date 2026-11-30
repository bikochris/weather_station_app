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
        for (const viewport of [{width: 1366, height: 900}, {width: 390, height: 844}]) {
            let previewPayload;
            let savedPayload;
            let savedBudget;
            let downloaded = false;
            const batchScopes = [];
            const combinedScopes = [];
            const reviewScopes = [];
            let reviewBlocked = true;
            let scheduleWarningVisible = false;
            const scheduleWarning = {staff_id: 1, staff_name: 'Observation Officer', mission_id: 7,
                mission_title: 'Other field visit', mission_start: '2026-09-05', mission_end: '2026-09-07',
                overlap_start: '2026-09-05', overlap_end: '2026-09-05'};
            let staffRows = [{staff_id: 1, name: 'Observation Officer', position: 'Data manager', national_id: '12345',
                bank_account: 'BK 789', level: '4-7', workplace: 'Kigali'},
                ...[2, 3, 4].map(id => ({staff_id: id, name: `Colleague ${id}`, position: 'Observer',
                    national_id: '', bank_account: '', level: '4-7', workplace: 'Kigali'}))];
            let routeRows = [{route_id: 1, origin: 'Kigali', destination: 'Ngoma', one_way_rwf: 3664},
                {route_id: 3, origin: 'Ngoma', destination: 'Rubavu', one_way_rwf: 1200}];
            let allowanceRows = [{level: '4-7', daily_rwf: 10000,
                zone1_rwf: 40000, zone2_rwf: 38000, zone3_rwf: 32000}];
            let carRows = [{car_id: 1, car_type: 'Minibus', daily_rwf: 50000}];
            let cateringRows = [{meal_type: 'breakfast', per_person_rwf: 5000},
                {meal_type: 'lunch', per_person_rwf: 8000}];
            const page = await browser.newPage({viewport, acceptDownloads: true});
            page.setDefaultTimeout(7000);
            const budget = {source: 'Ministerial Instructions No. 02 of 02/12/2025', days: 7, nights: 6,
                lines: [{staff_id: 1, team_key: 'team-1', team_name: 'Team 1', name: 'Observation Officer', position: 'Data manager', workplace: 'Kigali',
                    departure_place: 'Byimana', return_date: '2026-09-06', extra_nyarugenge_night: true,
                    level: '4-7', days: 8, nights: 7, daily_rate_rwf: 10000,
                    daily_rwf: 80000, one_way_rwf: 3664, transport_trips: 2, transport_rwf: 7328,
                    night_rwf: 272000, senior_invoice_estimate_rwf: 0, total_rwf: 359328,
                    night_breakdown: [{district: 'Rubavu', nights: 2, rate_rwf: 40000},
                        {district: 'Huye', nights: 4, rate_rwf: 38000},
                        {district: 'Nyarugenge', nights: 1, rate_rwf: 40000}], warnings: []}],
                mission_allowance_rwf: 352000, public_transport_rwf: 7328, total_rwf: 359328, complete: true};
            const budgetFor = mission => ({...budget,
                car_hire_rwf: (mission?.vehicle_count ?? 1) * (mission?.vehicle_days || 0) * (mission?.vehicle_rate_rwf || 0),
                catering_rwf: (mission?.breakfast_people || 0) * (mission?.breakfast_days || 0) * (mission?.breakfast_rate_rwf || 0) +
                    (mission?.lunch_people || 0) * (mission?.lunch_days || 0) * (mission?.lunch_rate_rwf || 0),
                total_rwf: budget.total_rwf + (mission?.vehicle_count ?? 1) * (mission?.vehicle_days || 0) * (mission?.vehicle_rate_rwf || 0) +
                    (mission?.breakfast_people || 0) * (mission?.breakfast_days || 0) * (mission?.breakfast_rate_rwf || 0) +
                    (mission?.lunch_people || 0) * (mission?.lunch_days || 0) * (mission?.lunch_rate_rwf || 0)});
            await page.route('**/auth/me', route => route.fulfill({json: {
                user_id: 1, full_name: 'Test User', username: 'tester', department: 'Admin', must_change_password: false
            }}));
            await page.route('**/missions/reference', route => route.fulfill({json: {
                source: budget.source, districts: {Ngoma: 3, Rubavu: 1, Huye: 2, Gicumbi: 3, Nyarugenge: 1},
                rates: {'4-7': [10000, [40000, 38000, 32000]]},
                staff: staffRows,
                fares: [{staff_id: 1, destination_district: 'Ngoma', one_way_rwf: 3664}], routes: routeRows,
                allowances: allowanceRows, car_rates: carRows, catering_rates: cateringRows
            }}));
            await page.route('**/missions/catering-rates', route => {
                const values = route.request().postDataJSON();
                cateringRows = [{meal_type: 'breakfast', per_person_rwf: values.breakfast_rwf},
                    {meal_type: 'lunch', per_person_rwf: values.lunch_rwf}];
                return route.fulfill({json: {catering_rates: cateringRows}});
            });
            await page.route('**/missions/car-rates/2', route => {
                if (route.request().method() === 'DELETE') {
                    carRows = carRows.filter(car => car.car_id !== 2);
                    return route.fulfill({json: {deleted: 2}});
                }
                const car = route.request().postDataJSON();
                carRows = carRows.map(item => item.car_id === 2 ? {car_id: 2, ...car} : item);
                return route.fulfill({json: {car_id: 2}});
            });
            await page.route('**/missions/car-rates', route => {
                const car = route.request().postDataJSON();
                carRows.push({car_id: 2, ...car});
                return route.fulfill({json: {car_id: 2}});
            });
            await page.route('**/missions/routes/export', route => route.fulfill({
                body: 'route_id,origin,destination,one_way_rwf\n1,Kigali,Ngoma,3664\n',
                headers: {'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="mission_transport_routes.csv"'}}));
            await page.route('**/missions/routes/import', route => {
                assert.match(route.request().postData(), /Rubavu/);
                routeRows.push({route_id: 2, origin: 'Rubavu', destination: 'Kigali', one_way_rwf: 5000});
                return route.fulfill({json: {created: 1, updated: 0}});
            });
            await page.route('**/missions/routes/2', route => {
                routeRows.find(route => route.route_id === 2).is_active = false;
                return route.fulfill({json: {deleted: 2, archived: true}});
            });
            await page.route('**/missions/allowances/export', route => route.fulfill({
                body: 'level,daily_rwf,zone1_rwf,zone2_rwf,zone3_rwf\n4-7,10000,40000,38000,32000\n',
                headers: {'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="mission_allowances.csv"'}}));
            await page.route('**/missions/allowances/import', route => {
                assert.match(route.request().postData(), /11000/);
                allowanceRows = [{...allowanceRows[0], daily_rwf: 11000}];
                return route.fulfill({json: {updated: 1}});
            });
            await page.route('**/missions/allowances', route => {
                const rate = route.request().postDataJSON();
                allowanceRows = [rate];
                return route.fulfill({json: {level: rate.level}});
            });
            await page.route('**/missions/staff/export', route => route.fulfill({body: 'staff_id,name,national_id,position,bank_account,level,workplace\n',
                headers: {'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="mission_staff.csv"'}}));
            await page.route('**/missions/staff/import', route => {
                assert.match(route.request().postData(), /New Observer/);
                staffRows.push({staff_id: 5, name: 'New Observer', position: 'Observer', national_id: '',
                    bank_account: '', level: '4-7', workplace: 'Huye'});
                return route.fulfill({json: {created: 1, updated: 0}});
            });
            await page.route('**/missions/staff/5', route => {
                staffRows = staffRows.filter(person => person.staff_id !== 5);
                return route.fulfill({json: {deleted: 5}});
            });
            await page.route('**/missions/preview*', route => {
                previewPayload = route.request().postDataJSON();
                return route.fulfill({json: {...budgetFor(previewPayload),
                    schedule_warnings: scheduleWarningVisible ? [scheduleWarning] : []}});
            });
            await page.route('**/missions', route => {
                if (route.request().method() === 'POST') {
                    savedPayload = route.request().postDataJSON();
                    savedBudget = budgetFor(savedPayload);
                    return route.fulfill({json: {mission_id: 1, budget: savedBudget,
                        schedule_warnings: scheduleWarningVisible ? [scheduleWarning] : []}});
                }
                return route.fulfill({json: {items: savedPayload ? [{mission_id: 1, subject: savedPayload.subject,
                    departure_date: savedPayload.departure_date, return_date: savedPayload.return_date,
                    destination_district: savedPayload.destination_district, budget_total_rwf: savedBudget.total_rwf,
                    destination_districts: savedPayload.destination_districts, created_by_name: 'Test User', updated_at: '2026-10-24'}] : []}});
            });
            await page.route('**/missions/1', route => route.fulfill({json: {mission_id: 1, mission: savedPayload,
                budget: savedBudget, schedule_warnings: scheduleWarningVisible ? [scheduleWarning] : []}}));
            await page.route('**/missions/1/review', route => {
                const scope = route.request().postDataJSON();
                reviewScopes.push(scope);
                return route.fulfill({json: {ready: !reviewBlocked, checked_staff: scope.staff_id ? 1 : scope.team_key ? 2 : 4,
                    total_rwf: savedBudget.total_rwf,
                    checks: [{label: reviewBlocked ? 'National ID' : 'Mission budget total', ok: !reviewBlocked,
                        detail: reviewBlocked ? 'Add the national ID in the Staff tab.' : '', staff_id: null}]}});
            });
            await page.route('**/missions/history*', route => route.fulfill({json: {items:
                new URL(route.request().url()).searchParams.get('category') === 'rates' ?
                    [{change_id: 2, entity_type: 'car', entity_id: '1', entity_label: 'Minibus', action: 'updated',
                        changed_by_name: 'Admin User', changed_at: '2026-10-25 10:00:00',
                        changes: [{field: 'daily_rwf', before: 40000, after: 50000}]}] :
                    [{change_id: 1, entity_type: 'mission', entity_id: '1', entity_label: 'Climsoft Web training', action: 'created',
                        changed_by_name: 'Test User', changed_at: '2026-10-25 09:00:00',
                        changes: [{field: 'Mission title', before: null, after: 'Climsoft Web training'}]}]}}));
            await page.route('**/missions/1/package', route => route.fulfill({body: 'package-zip', headers: {
                'Content-Type': 'application/zip',
                'Content-Disposition': 'attachment; filename="Mission_Climsoft_Web_training_2026-08-30_to_2026-09-05_1.zip"'
            }}));
            await page.route('**/missions/1/travel-clearance/1', route => {
                downloaded = true;
                return route.fulfill({body: 'test-docx', headers: {
                    'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                    'Content-Disposition': 'attachment; filename="travel_clearance_1_1.docx"'
                }});
            });
            await page.route('**/missions/1/travel-clearances/batch', route => {
                batchScopes.push(route.request().postDataJSON().team_key);
                return route.fulfill({body: 'test-zip', headers: {
                    'Content-Type': 'application/zip',
                    'Content-Disposition': 'attachment; filename="TCs_Climsoft_Web_training_2026-08-30_to_2026-09-05_1.zip"'
                }});
            });
            await page.route('**/missions/1/travel-clearances/combined', route => {
                combinedScopes.push(route.request().postDataJSON().team_key);
                return route.fulfill({body: 'combined-docx', headers: {
                    'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                    'Content-Disposition': 'attachment; filename="TCs_Climsoft_Web_training_2026-08-30_to_2026-09-05_1.docx"'
                }});
            });
            await page.goto(`http://127.0.0.1:${server.address().port}/app/login.html`);
            await page.evaluate(() => sessionStorage.setItem('weather_station_access_token', 'test-token'));
            await page.goto(`http://127.0.0.1:${server.address().port}/app/memo-tcs.html`);
            await page.getByRole('heading', {name: 'Travel clearances', exact: true}).waitFor();
            await page.locator('[name="subject"]').fill('Climsoft Web training');
            await page.locator('[name="destination_name"]').fill('Kazo Meteorological Station');
            const team1 = page.locator('[data-team-key="team-1"]');
            await team1.locator('[data-team-picker] summary').click();
            const districtOptions = team1.locator('.missions-district-options');
            await districtOptions.getByRole('checkbox', {name: /^Ngoma /}).check();
            await team1.locator('[data-team-search]').fill('ruba');
            assert.equal(await districtOptions.locator('label:visible').count(), 1);
            assert.equal(await districtOptions.getByRole('checkbox', {name: /^Ngoma /, includeHidden: true}).isChecked(), true);
            await districtOptions.getByRole('checkbox', {name: /^Rubavu /}).check();
            await team1.locator('[data-team-search]').fill('unknown district');
            await team1.getByText('No matching districts').waitFor();
            await team1.locator('[data-team-search]').fill('');
            await districtOptions.getByRole('checkbox', {name: /^Huye /}).check();
            await team1.locator('[data-team-picker] summary').click();
            assert.equal(await team1.locator('[data-team-search]').inputValue(), '');
            await page.locator('[name="departure_date"]').fill('2026-08-30');
            await page.locator('[name="return_date"]').fill('2026-09-05');
            await page.getByRole('spinbutton', {name: 'Nights in Rubavu for Team 1'}).fill('2');
            await page.getByRole('spinbutton', {name: 'Nights in Huye for Team 1'}).fill('4');
            await page.locator('#missionPickStaff').selectOption('1');
            await page.getByRole('button', {name: 'Add staff'}).click();
            assert.equal(await page.locator('#missionSelectionCount').innerText(), '1 selected',
                await page.locator('#missionMessage').innerText());
            await page.getByRole('button', {name: 'Calculate allowances'}).click();
            await page.getByText('Team 1 needs at least two staff members.').waitFor();
            await page.locator('#missionPickStaff').selectOption('2');
            await page.getByRole('button', {name: 'Add staff'}).click();
            assert.equal(await page.locator('#missionSelectionCount').innerText(), '2 selected',
                await page.locator('#missionMessage').innerText());
            await page.getByRole('button', {name: 'Add team'}).click();
            assert.equal(await page.locator('#missionSelectionCount').innerText(), '2 selected',
                await page.locator('#missionMessage').innerText());
            await page.locator('[data-team-key="team-2"] [data-team-field="destination_name"]').fill('Eastern field office');
            const team2 = page.locator('[data-team-key="team-2"]');
            await team2.locator('[data-team-picker] summary').click();
            await team2.locator('.missions-district-options').getByRole('checkbox', {name: /^Ngoma /}).check();
            await team2.locator('[data-team-picker] summary').click();
            await page.getByRole('spinbutton', {name: 'Nights in Ngoma for Team 2'}).fill('6');
            await page.locator('#missionPickTeam').selectOption('team-2');
            for (const id of ['3', '4']) {
                await page.locator('#missionPickStaff').selectOption(id);
                await page.getByRole('button', {name: 'Add staff'}).click();
                assert.equal(await page.locator('#missionSelectionCount').innerText(),
                    `${Number(id)} selected`, await page.locator('#missionMessage').innerText());
            }
            assert.equal(await page.locator('#missionSelectionCount').innerText(), '4 selected');
            assert.deepEqual(await page.getByRole('combobox', {name: 'Road 1 for Colleague 3'})
                .locator('option').allTextContents(), ['Choose road', 'Kigali – Ngoma', 'Ngoma – Rubavu']);
            for (const name of ['Observation Officer', 'Colleague 2', 'Colleague 3', 'Colleague 4']) {
                await page.getByRole('combobox', {name: `Road 1 for ${name}`}).selectOption('1');
            }
            await page.locator('#missionParticipantRows').getByText('Transport: 7,328 RWF').first().waitFor();
            const officerRow = page.locator('#missionParticipantRows tr[data-staff-id="1"]');
            await officerRow.getByRole('button', {name: 'Add road'}).click();
            await officerRow.getByRole('combobox', {name: 'Road 2 for Observation Officer'}).selectOption('3');
            await officerRow.getByRole('spinbutton', {name: 'Trips on road 2 for Observation Officer'}).fill('1');
            await officerRow.getByRole('spinbutton', {name: 'Trips on road 2 for Observation Officer'}).blur();
            await officerRow.getByText('Transport: 8,528 RWF').waitFor();
            await page.getByRole('textbox', {name: 'Departure place for Observation Officer'}).fill('Byimana');
            await page.getByRole('combobox', {name: 'Extra final night district for Observation Officer'}).selectOption('Nyarugenge');
            await page.getByRole('combobox', {name: 'Extra final night district for Observation Officer'}).selectOption('Gicumbi');
            assert.match(await officerRow.locator('td').nth(8).innerText(), /\+1 Gicumbi/);
            await page.getByRole('combobox', {name: 'Extra final night district for Observation Officer'}).selectOption('Nyarugenge');
            await page.getByRole('spinbutton', {name: 'Distance for Observation Officer'}).fill('100');
            const nightRows = page.locator('#missionTeamEditors .missions-stop');
            assert.equal(await nightRows.count(), 4);
            await team1.locator('[data-team-picker] summary').click();
            await districtOptions.getByRole('checkbox', {name: /^Gicumbi /}).check();
            assert.equal(await nightRows.count(), 5);
            assert.equal(await page.getByRole('spinbutton', {name: 'Nights in Rubavu for Team 1'}).inputValue(), '2');
            await districtOptions.getByRole('checkbox', {name: /^Gicumbi /}).uncheck();
            await team1.locator('[data-team-picker] summary').click();
            assert.equal(await nightRows.count(), 4);
            assert.equal(await page.getByRole('spinbutton', {name: 'Nights in Huye for Team 1'}).inputValue(), '4');
            await page.locator('#missionCarType').selectOption('Minibus');
            await page.locator('#missionCarDays').fill('2');
            assert.equal(await page.locator('#missionCarDaily').inputValue(), '50000');
            assert.equal(await page.locator('#missionCarTotal').innerText(), '100,000 RWF');
            await page.getByRole('button', {name: 'Calculate allowances'}).click();
            await page.getByText('359,328 RWF').first().waitFor();
            await page.locator('.missions-team-total').getByText('Team subtotal').waitFor();
            assert.equal(previewPayload.participants.length, 4);
            assert.equal(previewPayload.team_mode, true);
            assert.equal(previewPayload.teams.length, 2);
            assert.equal(previewPayload.teams[1].destination_name, 'Eastern field office');
            assert.deepEqual(previewPayload.teams[0].destination_districts, ['Ngoma', 'Rubavu', 'Huye']);
            assert.deepEqual(previewPayload.teams[1].destination_districts, ['Ngoma']);
            assert.deepEqual(previewPayload.teams[0].stops,
                [{district: 'Ngoma', nights: 0}, {district: 'Rubavu', nights: 2}, {district: 'Huye', nights: 4}]);
            assert.deepEqual(previewPayload.teams[1].stops,
                [{district: 'Ngoma', nights: 6}]);
            assert.equal(previewPayload.destination_district, 'Ngoma');
            assert.deepEqual(previewPayload.destination_districts, ['Ngoma', 'Rubavu', 'Huye']);
            assert.equal(previewPayload.participants[0].team_key, 'team-1');
            assert.equal(previewPayload.participants[0].departure_place, 'Byimana');
            assert.deepEqual(previewPayload.participants[0].transport_legs,
                [{route_id: 1, trips: 2}, {route_id: 3, trips: 1}]);
            assert.equal(previewPayload.participants[0].extra_nyarugenge_night, true);
            assert.equal(previewPayload.participants[0].extra_night_district, 'Nyarugenge');
            assert.equal(previewPayload.participants[1].extra_nyarugenge_night, false);
            assert.equal(previewPayload.participants[2].team_key, 'team-2');
            assert.deepEqual(previewPayload.participants[0].overnight_stops, []);
            assert.equal(previewPayload.participants[0].one_way_rwf, null);
            assert.equal(previewPayload.vehicle_type, 'Minibus');
            assert.equal(previewPayload.vehicle_count, 1);
            assert.equal(previewPayload.vehicle_days, 2);
            assert.equal(previewPayload.vehicle_rate_rwf, 50000);
            assert.equal(await page.locator('#missionCarBudget').innerText(), '100,000 RWF');
            assert.equal(await page.locator('#missionGrandTotal').innerText(), '459,328 RWF');
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
            if (process.env.MISSION_SCREENSHOT_DIR) {
                await fs.mkdir(process.env.MISSION_SCREENSHOT_DIR, {recursive: true});
                await page.screenshot({path: path.join(process.env.MISSION_SCREENSHOT_DIR, `tc-${viewport.width}.png`), fullPage: true});
            }
            await page.locator('#missionTcStaff').selectOption('1');
            await page.getByRole('button', {name: 'Download TC', exact: true}).click();
            await page.getByText('Correct the highlighted items, save the mission and review again.').waitFor();
            await page.locator('#missionReviewPanel').getByText('National ID').first().waitFor();
            assert.equal(downloaded, false);
            reviewBlocked = false;
            await page.getByRole('button', {name: 'Download TC', exact: true}).click();
            await page.getByText('Review passed. Check the list, then click Download again.').waitFor();
            assert.equal(downloaded, false);
            await page.getByRole('button', {name: 'Download TC', exact: true}).click();
            await page.getByText('Individual travel clearance downloaded.').waitFor();
            assert.equal(savedPayload.participants[0].transport_trips, 3);
            assert.equal(downloaded, true);
            let batchDownload = page.waitForEvent('download');
            await page.getByRole('button', {name: 'Download separate TCs (ZIP)'}).click();
            await page.getByText('Review passed. Check the list, then click Download again.').waitFor();
            await page.getByRole('button', {name: 'Download separate TCs (ZIP)'}).click();
            assert.equal((await batchDownload).suggestedFilename(), 'TCs_Climsoft_Web_training_2026-08-30_to_2026-09-05_1.zip');
            await page.getByText('4 individual travel clearances downloaded in one ZIP.').waitFor();
            await page.locator('#missionTcBatchScope').selectOption('team-2');
            batchDownload = page.waitForEvent('download');
            await page.getByRole('button', {name: 'Download separate TCs (ZIP)'}).click();
            await page.getByText('Review passed. Check the list, then click Download again.').waitFor();
            await page.getByRole('button', {name: 'Download separate TCs (ZIP)'}).click();
            await batchDownload;
            await page.getByText('2 individual travel clearances downloaded in one ZIP.').waitFor();
            assert.deepEqual(batchScopes, ['', 'team-2']);
            batchDownload = page.waitForEvent('download');
            await page.getByRole('button', {name: 'Download one Word document'}).click();
            assert.equal((await batchDownload).suggestedFilename(),
                'TCs_Climsoft_Web_training_2026-08-30_to_2026-09-05_1.docx');
            await page.getByText('2 travel clearances downloaded in one Word document.').waitFor();
            assert.deepEqual(combinedScopes, ['team-2']);
            await page.locator('#missionTcBatchScope').selectOption('');
            batchDownload = page.waitForEvent('download');
            await page.getByRole('button', {name: 'Download one Word document'}).click();
            await page.getByText('Review passed. Check the list, then click Download again.').waitFor();
            await page.getByRole('button', {name: 'Download one Word document'}).click();
            await batchDownload;
            await page.getByText('4 travel clearances downloaded in one Word document.').waitFor();
            assert.deepEqual(combinedScopes, ['team-2', '']);
            batchDownload = page.waitForEvent('download');
            await page.getByRole('button', {name: 'Download full mission package'}).click();
            assert.equal((await batchDownload).suggestedFilename(),
                'Mission_Climsoft_Web_training_2026-08-30_to_2026-09-05_1.zip');
            assert.equal(reviewScopes.some(scope => scope.staff_id === 1), true);
            assert.equal(reviewScopes.some(scope => scope.team_key === 'team-2'), true);
            scheduleWarningVisible = true;
            await page.getByRole('tab', {name: 'Saved TCs'}).click();
            await page.locator('#missionSavedRows').getByText('Climsoft Web training _ 2026-08-30 to 2026-09-05').waitFor();
            await page.locator('[data-history-mission="1"]').click();
            await page.locator('#missionHistoryRows').getByText('Climsoft Web training').first().waitFor();
            await page.locator('#missionHistoryScope').selectOption('rates');
            await page.locator('#missionHistoryRows').getByText('daily_rwf').waitFor();
            await page.getByRole('tab', {name: 'Saved TCs'}).click();
            await page.locator('[data-open-mission="1"]').click();
            await page.locator('#missionScheduleWarnings').getByText('Other field visit', {exact: false}).waitFor();
            assert.equal(await page.locator('#missionFormHeading').innerText(), 'Climsoft Web training _ 2026-08-30 to 2026-09-05');
            assert.equal(await page.locator('#missionCarType').inputValue(), 'Minibus');
            assert.equal(await page.locator('#missionCarDays').inputValue(), '2');
            assert.equal(await page.locator('#missionCarCount').inputValue(), '1');
            assert.equal(await page.locator('#missionCarDaily').inputValue(), '50000');
            await page.locator('#missionCarDays').fill('3');
            await page.locator('#missionCarRecalculate').click();
            await page.getByText('Allowances calculated. Check the scheduling warnings.').waitFor();
            assert.equal(previewPayload.vehicle_days, 3);
            assert.equal(await page.locator('#missionGrandTotal').innerText(), '509,328 RWF');
            scheduleWarningVisible = false;
            await page.locator('#missionCarDays').fill('2');
            await page.locator('#missionCarCount').fill('2');
            assert.equal(await page.locator('#missionCarTotal').innerText(), '200,000 RWF');
            await page.locator('#missionCarRecalculate').click();
            await page.locator('#missionCarBudget').getByText('200,000 RWF').waitFor();
            assert.equal(previewPayload.vehicle_count, 2);
            assert.equal(await page.locator('#missionCarBudget').innerText(), '200,000 RWF');
            assert.equal(await page.locator('#missionGrandTotal').innerText(), '559,328 RWF');
            assert.equal(await page.locator('#missionScheduleWarnings').isHidden(), true);
            await page.locator('#missionCarCount').fill('1');
            await page.getByRole('spinbutton', {name: 'Nights in Huye for Team 1'}).waitFor();
            assert.equal(await page.getByRole('spinbutton', {name: 'Nights in Huye for Team 1'}).inputValue(), '4');
            assert.equal(await page.locator('[data-team-key="team-2"] [data-team-field="destination_name"]').inputValue(),
                'Eastern field office');
            assert.equal(await page.getByRole('textbox', {name: 'Departure place for Observation Officer'}).inputValue(),
                'Byimana');
            assert.equal(await page.getByRole('combobox', {name: 'Extra final night district for Observation Officer'}).inputValue(), 'Nyarugenge');
            assert.equal(await page.locator('[data-team-key="team-2"] [data-team-district]:checked').count(), 1);
            await page.getByRole('tab', {name: 'Staff'}).click();
            await page.locator('[data-edit-staff="1"]').click();
            assert.equal(await page.locator('#missionStaffNationalId').inputValue(), '12345');
            assert.equal(await page.locator('#missionStaffBank').inputValue(), 'BK 789');
            let csvDownload = page.waitForEvent('download');
            await page.locator('#missionStaffExport').click();
            assert.equal((await csvDownload).suggestedFilename(), 'mission_staff.csv');
            csvDownload = page.waitForEvent('download');
            await page.locator('#missionStaffTemplate').click();
            assert.equal((await csvDownload).suggestedFilename(), 'mission_staff_template.csv');
            await page.locator('#missionStaffFile').setInputFiles({name: 'staff.csv', mimeType: 'text/csv',
                buffer: Buffer.from('staff_id,name,national_id,position,bank_account,level,workplace\n,New Observer,,Observer,,4-7,Huye\n')});
            await page.locator('#missionStaffImport').click();
            await page.getByText('Staff CSV uploaded: 1 added, 0 updated.').waitFor();
            await page.locator('[data-edit-staff="5"]').waitFor();
            page.once('dialog', dialog => dialog.accept());
            await page.locator('[data-delete-staff="5"]').click();
            await page.getByText('New Observer deleted.').waitFor();
            assert.equal(await page.locator('[data-edit-staff="5"]').count(), 0);
            await page.getByRole('tab', {name: 'Transport fares'}).click();
            await page.locator('#missionFareRows').getByText('3,664 RWF', {exact: true}).waitFor();
            let routeDownload = page.waitForEvent('download');
            await page.locator('#missionRouteExport').click();
            assert.equal((await routeDownload).suggestedFilename(), 'mission_transport_routes.csv');
            routeDownload = page.waitForEvent('download');
            await page.locator('#missionRouteTemplate').click();
            assert.equal((await routeDownload).suggestedFilename(), 'mission_transport_routes_template.csv');
            await page.locator('#missionRouteFile').setInputFiles({name: 'routes.csv', mimeType: 'text/csv',
                buffer: Buffer.from('route_id,origin,destination,one_way_rwf\n,Rubavu,Kigali,5000\n')});
            await page.locator('#missionRouteImport').click();
            await page.getByText('Routes CSV uploaded: 1 added, 0 updated.').waitFor();
            await page.locator('[data-edit-route="2"]').click();
            assert.equal(await page.locator('#missionRouteOrigin').inputValue(), 'Rubavu');
            page.once('dialog', dialog => dialog.accept());
            await page.locator('[data-delete-route="2"]').click();
            await page.getByText('Transport route removed from new selections.').waitFor();
            assert.equal(await page.locator('[data-edit-route="2"]').count(), 0);
            await page.getByRole('tab', {name: 'Mission allowances'}).click();
            await page.locator('[data-edit-allowance="4-7"]').click();
            assert.equal(await page.locator('#missionAllowanceDaily').inputValue(), '10000');
            await page.locator('#missionAllowanceDaily').fill('10500');
            await page.locator('#missionAllowanceForm').getByRole('button', {name: 'Update rate'}).click();
            await page.getByText('Allowance rate for 4-7 updated.').waitFor();
            let rateDownload = page.waitForEvent('download');
            await page.locator('#missionAllowanceExport').click();
            assert.equal((await rateDownload).suggestedFilename(), 'mission_allowances.csv');
            await page.locator('#missionAllowanceFile').setInputFiles({name: 'rates.csv', mimeType: 'text/csv',
                buffer: Buffer.from('level,daily_rwf,zone1_rwf,zone2_rwf,zone3_rwf\n4-7,11000,40000,38000,32000\n')});
            await page.locator('#missionAllowanceImport').click();
            await page.getByText('1 allowance rate(s) updated.').waitFor();
            await page.getByRole('tab', {name: 'Car types & rent'}).click();
            await page.locator('#missionCarRateRows').getByText('Minibus').waitFor();
            await page.locator('#missionCarRateType').fill('SUV');
            await page.locator('#missionCarRateAmount').fill('70000');
            await page.locator('#missionCarRateForm').getByRole('button', {name: 'Save car type'}).click();
            await page.getByText('SUV daily rent saved.').waitFor();
            await page.locator('[data-edit-car="2"]').click();
            assert.equal(await page.locator('#missionCarRateAmount').inputValue(), '70000');
            await page.locator('#missionCarRateAmount').fill('75000');
            await page.locator('#missionCarRateForm').getByRole('button', {name: 'Save car type'}).click();
            await page.locator('#missionCarRateRows').getByText('75,000 RWF').waitFor();
            page.once('dialog', dialog => dialog.accept());
            await page.locator('[data-delete-car="2"]').click();
            await page.getByText('SUV removed from new selections.').waitFor();
            assert.equal(await page.locator('[data-edit-car="2"]').count(), 0);
            await page.getByRole('tab', {name: 'Outside catering'}).click();
            assert.equal(await page.locator('#missionBreakfastPrice').inputValue(), '5000');
            await page.locator('#missionBreakfastPrice').fill('6000');
            await page.locator('#missionLunchPrice').fill('9000');
            await page.locator('#missionCateringRateForm').getByRole('button', {name: 'Save prices'}).click();
            await page.getByText('Outside catering prices saved.').waitFor();
            await page.getByRole('tab', {name: 'Prepare TCs'}).click();
            await page.locator('#missionCateringUseCurrent').click();
            await page.locator('#missionBreakfastPeople').fill('4');
            await page.locator('#missionBreakfastDays').fill('2');
            await page.locator('#missionLunchPeople').fill('6');
            await page.locator('#missionLunchDays').fill('3');
            assert.equal(await page.locator('#missionCateringTotal').innerText(), '210,000 RWF');
            await page.locator('#missionCateringRecalculate').click();
            await page.getByText('Allowances calculated.').waitFor();
            assert.equal(previewPayload.breakfast_rate_rwf, 6000);
            assert.equal(previewPayload.lunch_rate_rwf, 9000);
            assert.equal(await page.locator('#missionCateringBudget').innerText(), '210,000 RWF');
            await page.route('**/missions/reference', route => route.fulfill({json: {
                source: budget.source, districts: {Ngoma: 3, Rubavu: 1, Huye: 2},
                rates: {'4-7': [10000, [40000, 38000, 32000]]}, staff: staffRows, routes: routeRows
            }}));
            await page.reload();
            await page.getByRole('tab', {name: 'Mission allowances'}).click();
            await page.getByText('Showing the published Annex I rates.', {exact: false}).waitFor();
            assert.equal(await page.locator('#missionAllowanceRows tr').count(), 1);
            assert.equal(await page.locator('#missionAllowanceForm').isHidden(), true);
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(resolve => server.close(resolve));
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
