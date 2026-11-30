const analyticsPage = location.pathname.split("/").pop();
let analyticsStations = [];
let analyticsRows = [];
let analyticsCategories = [];
let dataCountSeries = {monthly: {}, quarterly: {}, yearly: {}};

function metric(id, value) {
    document.getElementById(id).textContent = Number(value || 0).toLocaleString();
}

function cell(row, value) {
    const td = document.createElement("td");
    td.textContent = value == null || value === "" ? "-" : String(value);
    row.appendChild(td);
    return td;
}

function fillDistricts(id) {
    const select = document.getElementById(id);
    select.replaceChildren(new Option("All districts", ""));
    [...new Set(analyticsStations.map(station => station.district).filter(Boolean))]
        .sort().forEach(district => select.appendChild(new Option(district, district)));
}

function fillStations(id, district = "", allLabel = "All stations") {
    const select = document.getElementById(id);
    const previous = select.value;
    select.replaceChildren(new Option(allLabel, ""));
    analyticsStations.filter(station => matchesSelectedFilter(station.district, district))
        .forEach(station => select.appendChild(new Option(
            `${station.station_code} - ${station.station_name}`, station.station_id
        )));
    if ([...select.options].some(option => option.value === previous)) select.value = previous;
}

function requestParameters(extra = {}) {
    const values = {
        district: document.getElementById("filterDistrict").value,
        station_id: document.getElementById("filterStation").value,
        ...extra
    };
    return new URLSearchParams(Object.entries(values).filter(([, value]) => value));
}

async function jsonRequest(path, options) {
    const response = await apiFetch(path, options);
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load records"));
    return response.status === 204 ? null : response.json();
}

function showError(bodyId, columns, error) {
    const body = document.getElementById(bodyId);
    body.replaceChildren();
    const row = body.insertRow();
    cell(row, error.message).colSpan = columns;
}

function formatDataMonth(month) {
    const [year, number] = month.split("-").map(Number);
    return new Intl.DateTimeFormat(undefined, {month: "short", year: "numeric"}).format(new Date(year, number - 1, 1));
}

function formatFiscalQuarter(period) {
    const quarterMonths = {Q1: "Jul-Sep", Q2: "Oct-Dec", Q3: "Jan-Mar", Q4: "Apr-Jun"};
    const [year, quarter] = period.split(" ");
    return `FY ${year} ${quarter} (${quarterMonths[quarter]})`;
}

function renderDataCountChart(id, values, emptyMessage, labelFor = value => value) {
    const chart = document.getElementById(id);
    chart.replaceChildren();
    const entries = Object.entries(values).sort((a, b) => a[0].localeCompare(b[0]));
    if (!entries.length) {
        chart.textContent = emptyMessage;
        return;
    }
    const chartType = document.getElementById("dataChartType")?.value || "horizontal";
    chart.className = `horizontal-chart data-chart data-chart-${chartType}`;
    const max = Math.max(1, ...entries.map(([, value]) => value));
    if (chartType === "horizontal") {
        entries.forEach(([name, value]) => {
            const row = document.createElement("div"); row.className = "horizontal-bar-row";
            const label = document.createElement("span"); label.textContent = labelFor(name);
            const track = document.createElement("div"); track.className = "horizontal-bar-track";
            const bar = document.createElement("div"); bar.className = "horizontal-bar-fill";
            bar.style.width = `${value * 100 / max}%`; track.append(bar);
            const count = document.createElement("strong"); count.textContent = value.toLocaleString();
            row.append(label, track, count); chart.append(row);
        });
        return;
    }
    if (chartType === "columns") {
        const columns = document.createElement("div");
        columns.className = "data-column-chart";
        entries.forEach(([name, value]) => {
            const column = document.createElement("div"); column.className = "data-column";
            const count = document.createElement("strong"); count.textContent = value.toLocaleString();
            const track = document.createElement("div"); track.className = "data-column-track";
            const bar = document.createElement("div"); bar.className = "data-column-fill";
            bar.style.height = `${Math.max(2, value * 100 / max)}%`;
            bar.title = `${labelFor(name)}: ${value.toLocaleString()}`;
            track.append(bar);
            const label = document.createElement("span"); label.textContent = labelFor(name);
            column.append(count, track, label); columns.append(column);
        });
        chart.append(columns);
        return;
    }
    renderDataTrendChart(chart, entries, max, chartType, labelFor);
}

function renderDataTrendChart(chart, entries, max, chartType, labelFor) {
    const width = Math.max(480, entries.length * 125);
    const height = 260;
    const padding = {top: 22, right: 20, bottom: 28, left: 20};
    const plotWidth = width - padding.left - padding.right;
    const plotHeight = height - padding.top - padding.bottom;
    const pointAt = (index, value) => ({
        x: padding.left + (entries.length === 1 ? plotWidth / 2 : index * plotWidth / (entries.length - 1)),
        y: padding.top + plotHeight - (value / max) * plotHeight
    });
    const points = entries.map(([name, value], index) => ({name, value, ...pointAt(index, value)}));
    const trend = document.createElement("div"); trend.className = "data-trend-chart";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "data-trend-svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${chartType === "area" ? "Area" : "Line"} chart of data counts`);
    [0.25, 0.5, 0.75, 1].forEach((ratio) => {
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        const y = padding.top + plotHeight - ratio * plotHeight;
        line.setAttribute("x1", padding.left); line.setAttribute("x2", width - padding.right);
        line.setAttribute("y1", y); line.setAttribute("y2", y); line.setAttribute("class", "data-trend-grid");
        svg.append(line);
    });
    const pointList = points.map(point => `${point.x},${point.y}`).join(" ");
    if (chartType === "area") {
        const area = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
        area.setAttribute("points", `${padding.left},${padding.top + plotHeight} ${pointList} ${width - padding.right},${padding.top + plotHeight}`);
        area.setAttribute("class", "data-trend-area");
        svg.append(area);
    }
    const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    line.setAttribute("points", pointList); line.setAttribute("class", "data-trend-line");
    svg.append(line);
    points.forEach((point) => {
        const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        circle.setAttribute("cx", point.x); circle.setAttribute("cy", point.y); circle.setAttribute("r", "4");
        circle.setAttribute("class", "data-trend-point");
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        title.textContent = `${labelFor(point.name)}: ${point.value.toLocaleString()}`;
        circle.append(title); svg.append(circle);
    });
    const labels = document.createElement("div"); labels.className = "data-trend-labels";
    points.forEach((point) => {
        const label = document.createElement("span");
        label.textContent = `${labelFor(point.name)} · ${point.value.toLocaleString()}`;
        labels.append(label);
    });
    trend.append(svg, labels); chart.append(trend);
}

function renderDataCountCharts() {
    renderDataCountChart("dataCountMonthChart", dataCountSeries.monthly, "No monthly counts in this period.", formatDataMonth);
    renderDataCountChart("dataCountQuarterChart", dataCountSeries.quarterly, "No fiscal-quarter counts in this period.", formatFiscalQuarter);
    renderDataCountChart("dataCountYearChart", dataCountSeries.yearly, "No fiscal-year counts in this period.", year => `FY ${year}`);
}

function renderDataPeriods(id, values, labelFor = value => value) {
    const container = document.getElementById(id);
    container.replaceChildren();
    Object.entries(values).sort((a, b) => b[0].localeCompare(a[0])).forEach(([period, count]) => {
        const row = document.createElement("div"); row.className = "data-period-row";
        const label = document.createElement("span"); label.textContent = labelFor(period);
        const total = document.createElement("strong"); total.textContent = count.toLocaleString();
        row.append(label, total); container.append(row);
    });
    if (!container.childElementCount) container.textContent = "No records";
}

async function loadDataCounts() {
    const body = document.getElementById("dataCountRows");
    const message = document.getElementById("dataCountMessage");
    message.textContent = "Loading data counts..."; message.hidden = false;
    try {
        const categories = [...document.querySelectorAll("#filterCategoryOptions input:checked")].map(input => input.value);
        const query = new URLSearchParams(Object.entries({
            station_categories: categories.join("|"),
            month_from: document.getElementById("monthFrom").value,
            month_to: document.getElementById("monthTo").value
        }).filter(([, value]) => value));
        const uploaded = await jsonRequest(`/observation-analysis/data-counts?${query}`);
        analyticsRows = uploaded.items.sort((a, b) =>
            b.record_month.localeCompare(a.record_month) || a.station_category.localeCompare(b.station_category));
        const byMonth = {}, byFiscalYear = {}, byFiscalQuarter = {};
        for (const item of analyticsRows) {
            const [year, month] = item.record_month.split("-").map(Number);
            const firstYear = month >= 7 ? year : year - 1;
            const fiscalYear = `${firstYear}/${firstYear + 1}`;
            const fiscalQuarter = `${fiscalYear} Q${Math.floor((month + 5) % 12 / 3) + 1}`;
            for (const [totals, key] of [[byMonth, item.record_month], [byFiscalYear, fiscalYear], [byFiscalQuarter, fiscalQuarter]])
                totals[key] = (totals[key] || 0) + item.record_count;
        }
        metric("metricRecords", analyticsRows.reduce((sum, item) => sum + item.record_count, 0));
        metric("metricUploadedRecords", analyticsRows.filter(item => item.entry_type === "uploaded")
            .reduce((sum, item) => sum + item.record_count, 0));
        metric("metricManualRecords", analyticsRows.filter(item => item.entry_type === "manual")
            .reduce((sum, item) => sum + item.record_count, 0));
        metric("metricCategories", new Set(analyticsRows.flatMap(item => item.station_categories)).size);
        metric("metricEntries", analyticsRows.length);
        renderDataPeriods("dataMonths", byMonth, formatDataMonth);
        renderDataPeriods("dataFiscalYears", byFiscalYear, year => `FY ${year}`);
        renderDataPeriods("dataFiscalQuarters", byFiscalQuarter, formatFiscalQuarter);
        dataCountSeries = {monthly: byMonth, quarterly: byFiscalQuarter, yearly: byFiscalYear};
        renderDataCountCharts();
        message.textContent = (uploaded.warnings || []).join(" "); message.hidden = !message.textContent;
        body.replaceChildren();
        if (!analyticsRows.length) cell(body.insertRow(), "No uploaded or manual observation counts in this selection.").colSpan = 4;
        for (const item of analyticsRows) {
            const row = body.insertRow();
            cell(row, item.record_month);
            cell(row, item.station_category);
            cell(row, item.entry_type === "manual" ? "Manual historical count" : "Uploaded observations");
            cell(row, Number(item.record_count).toLocaleString());
        }
    } catch (error) { message.textContent = error.message; message.hidden = false; showError("dataCountRows", 4, error); }
}

async function loadInstrumentSummary() {
    const body = document.getElementById("instrumentSummaryRows");
    try {
        const result = await jsonRequest(`/instrument-status-summary?${requestParameters({
            instrument_id: document.getElementById("filterInstrument").value,
            search: document.getElementById("instrumentSearch").value.trim()
        })}`);
        metric("metricTotal", result.summary.total);
        metric("metricOperational", result.summary.statuses.Operational);
        metric("metricCalibration", result.summary.statuses["Needs Calibration"]);
        metric("metricReplacement", result.summary.statuses["Needs Replacement"]);
        metric("metricUnderMaintenance", result.summary.statuses["Under Maintenance"]);
        metric("metricInactive", result.summary.statuses.Inactive);
        metric("metricDueCalibration", result.summary.calibration_alerts);
        metric("metricDueReplacement", result.summary.replacement_alerts);
        body.replaceChildren();
        if (!result.items.length) cell(body.insertRow(), "No instruments match these filters.").colSpan = 9;
        result.items.forEach(item => {
            const row = body.insertRow();
            [item.district, `${item.station_code} - ${item.station_name}`, item.instrument_name,
                item.effective_status, item.installation_date, item.calibration_date]
                .forEach(value => cell(row, value));
            for (const kind of ["calibration", "replacement"]) {
                const due = item[`recommended_${kind}_date`];
                const alert = item[`${kind}_alert`];
                const td = cell(row, due ? `${due} · ${alert.label}` : "-");
                if (alert.level !== "none") td.classList.add(`due-${alert.level}`);
            }
            cell(row, item.replacement_date);
        });
    } catch (error) { showError("instrumentSummaryRows", 9, error); }
}

async function loadMaintenanceSummary() {
    const body = document.getElementById("maintenanceSummaryRows");
    try {
        const result = await jsonRequest(`/maintenance-summary?${maintenanceSummaryParameters()}`);
        metric("metricTotal", result.summary.total);
        metric("metricMaintained", result.summary.maintained);
        const maintainedRate = result.summary.total
            ? (result.summary.maintained / result.summary.total) * 100
            : 0;
        document.getElementById("metricMaintainedRate").textContent = `${maintainedRate.toFixed(1)}% of matching stations`;
        metric("metricNotMaintained", result.summary.not_maintained);
        metric("metricPending", result.summary.pending);
        metric("metricUnconfigured", result.summary.unconfigured);
        body.replaceChildren();
        if (!result.items.length) cell(body.insertRow(), "No stations match these filters.").colSpan = 13;
        result.items.forEach(item => {
            const row = body.insertRow();
            const level = {"Maintained": "good", "Pending": "pending", "Not maintained": "missed", "Not configured": "unconfigured"}[item.status];
            row.classList.add(`maintenance-row-${level}`);
            [item.district, `${item.station_code} - ${item.station_name}`, item.station_category]
                .forEach(value => cell(row, value));
            const statusCell = cell(row, ""); statusCell.textContent = "";
            statusCell.classList.add("maintenance-status-cell");
            const badge = document.createElement("span"); badge.className = `maintenance-status maintenance-status-${level}`;
            badge.textContent = item.status;
            statusCell.append(badge);
            if (item.progress_percent != null) {
                const progress = document.createElement("div");
                progress.className = "maintenance-progress";
                const value = document.createElement("strong");
                value.textContent = `${item.progress_percent}%`;
                const ratio = document.createElement("small");
                ratio.textContent = `${item.visits_toward_target} / ${item.target_for_period} target`;
                const bar = document.createElement("progress");
                bar.max = 100; bar.value = item.progress_percent;
                bar.setAttribute("aria-label", `Schedule progress: ${item.progress_percent}%`);
                progress.append(value, ratio, bar);
                statusCell.append(progress);
            } else {
                const detail = document.createElement("small"); detail.textContent = item.status_detail;
                statusCell.append(detail);
            }
            item.quarter_progress.forEach(quarter => {
                const quarterCell = cell(row, quarter.count == null ? "" : quarter.count);
                quarterCell.textContent = quarter.count == null ? "" : String(quarter.count);
                quarterCell.className = `maintenance-quarter maintenance-quarter-${quarter.state}`;
                const description = quarter.target
                    ? `${quarter.count ?? 0} of ${quarter.target} required visits`
                    : `${quarter.count ?? 0} recorded visits; annual target applies`;
                quarterCell.setAttribute("aria-label", `Q${quarter.quarter}: ${description}`);
                quarterCell.title = `Q${quarter.quarter}: ${description}`;
            });
            [item.visits_in_period, item.target_for_period, item.cadence || "-", item.last_maintenance_date]
                .forEach(value => cell(row, value));
            const datesCell = cell(row, ""); datesCell.textContent = "";
            if (!item.maintenance_dates.length) datesCell.textContent = "-";
            else if (item.maintenance_dates.length === 1) datesCell.textContent = item.maintenance_dates[0];
            else {
                const list = document.createElement("details");
                const summary = document.createElement("summary");
                summary.textContent = `${item.maintenance_dates.length} dates`;
                const dates = document.createElement("div");
                dates.className = "maintenance-date-list";
                item.maintenance_dates.forEach(value => {
                    const date = document.createElement("span"); date.textContent = value; dates.append(date);
                });
                list.append(summary, dates); datesCell.append(list);
            }
        });
    } catch (error) { showError("maintenanceSummaryRows", 13, error); }
}

function maintenanceSummaryParameters() {
    return requestParameters({
        fiscal_start_year: document.getElementById("fiscalYear").value,
        quarter: document.getElementById("quarter").value,
        station_category: document.getElementById("filterCategory").value,
        status: document.getElementById("filterScheduleStatus").value
    });
}

async function exportMaintenanceSummary(format) {
    try {
        const parameters = maintenanceSummaryParameters();
        parameters.set("format", format);
        const response = await apiFetch(`/maintenance-summary/export?${parameters}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to export maintenance summary"));
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        const fiscalYear = document.getElementById("fiscalYear").value;
        const quarter = document.getElementById("quarter").value;
        link.href = url;
        link.download = `maintenance-summary-${fiscalYear}-${Number(fiscalYear) + 1}${quarter ? `-Q${quarter}` : ""}.${format}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (document.getElementById("maintenanceSummaryIncludeHistory").checked) {
            const summaryResponse = await apiFetch(`/maintenance-summary?${maintenanceSummaryParameters()}`);
            if (!summaryResponse.ok) throw new Error(await getErrorMessage(summaryResponse, "Unable to load summary stations for history"));
            const summary = await summaryResponse.json();
            const stationIds = new Set(summary.items.map(item => Number(item.station_id)));
            const periods = {
                "1": [`${fiscalYear}-07-01`, `${fiscalYear}-09-30`],
                "2": [`${fiscalYear}-10-01`, `${fiscalYear}-12-31`],
                "3": [`${Number(fiscalYear) + 1}-01-01`, `${Number(fiscalYear) + 1}-03-31`],
                "4": [`${Number(fiscalYear) + 1}-04-01`, `${Number(fiscalYear) + 1}-06-30`]
            };
            const [dateFrom, dateTo] = periods[quarter] ||
                [`${fiscalYear}-07-01`, `${Number(fiscalYear) + 1}-06-30`];
            const ids = await filteredHistoryRecordIds("/maintenance", "maintenance",
                {search: "", sortBy: "maintenance_date", sortOrder: "desc"},
                {date_from: dateFrom, date_to: dateTo,
                    district: document.getElementById("filterDistrict").value,
                    station_id: document.getElementById("filterStation").value},
                item => stationIds.has(Number(item.station_id)));
            if (ids.length) await downloadRecordHistoryCsv("maintenance", ids);
            else window.alert("No maintenance visits match this summary, so there is no edit history to download.");
        }
    } catch (error) { window.alert(error.message); }
}

document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    try {
        if (analyticsPage !== "data-counts.html") {
            analyticsStations = await jsonRequest("/stations");
            fillDistricts("filterDistrict");
            fillStations("filterStation");
            document.getElementById("filterDistrict").onchange = () =>
                fillStations("filterStation", document.getElementById("filterDistrict").value);
        }
        if (analyticsPage === "data-counts.html") {
            analyticsCategories = (await jsonRequest("/station-categories")).map(category => category.name);
            analyticsCategories.forEach(category => {
                const label = document.createElement("label");
                const input = document.createElement("input"); input.type = "checkbox"; input.value = category;
                input.onchange = () => {
                    const selected = document.querySelectorAll("#filterCategoryOptions input:checked").length;
                    document.getElementById("filterCategorySummary").textContent = selected ?
                        selected === 1 ? document.querySelector("#filterCategoryOptions input:checked").value : `${selected} categories selected`
                        : "All categories";
                };
                label.append(input, document.createTextNode(category));
                document.getElementById("filterCategoryOptions").append(label);
            });
            document.getElementById("applyFilters").onclick = loadDataCounts;
            document.getElementById("dataChartType").addEventListener("change", renderDataCountCharts);
            await loadDataCounts();
        } else if (analyticsPage === "instrument-status-summary.html") {
            const header = document.querySelector("thead tr");
            const replacementCell = [...header.cells].find(cell => cell.textContent === "Recommended replacement");
            const actualReplacement = document.createElement("th");
            actualReplacement.textContent = "Last replacement";
            replacementCell.after(actualReplacement);
            const metricGrid = document.querySelector(".dashboard-sidebar .metric-grid");
            [["metricDueCalibration", "Calibration alerts"], ["metricDueReplacement", "Replacement alerts"]]
                .forEach(([id, label]) => {
                    const item = document.createElement("div"); item.className = "metric-item";
                    const title = document.createElement("span"); title.textContent = label;
                    const value = document.createElement("strong"); value.id = id; value.textContent = "0";
                    item.append(title, value); metricGrid.append(item);
                });
            const searchField = document.createElement("div");
            searchField.className = "field";
            const searchLabel = document.createElement("label");
            searchLabel.htmlFor = "instrumentSearch";
            searchLabel.textContent = "Search";
            const searchInput = document.createElement("input");
            searchInput.id = "instrumentSearch";
            searchInput.type = "search";
            searchInput.placeholder = "Station, district or instrument";
            searchInput.addEventListener("keydown", event => {
                if (event.key === "Enter") loadInstrumentSummary();
            });
            searchField.append(searchLabel, searchInput);
            document.querySelector(".analytics-filter").insertBefore(searchField, document.getElementById("applyFilters"));
            const instruments = await jsonRequest("/instrument-status-summary");
            const select = document.getElementById("filterInstrument");
            select.replaceChildren(new Option("All instruments", ""));
            const available = new Map(instruments.items.map(item => [item.instrument_id, item.instrument_name]));
            [...available].sort((left, right) => left[1].localeCompare(right[1]))
                .forEach(([id, name]) => select.appendChild(new Option(name, id)));
            document.getElementById("applyFilters").onclick = loadInstrumentSummary;
            await loadInstrumentSummary();
        } else {
            const now = new Date();
            const currentFiscalYear = now.getFullYear() - (now.getMonth() < 6 ? 1 : 0);
            const yearSelect = document.getElementById("fiscalYear");
            for (let year = currentFiscalYear - 2; year <= currentFiscalYear + 2; year++)
                yearSelect.append(new Option(`${year}/${year + 1}`, year));
            yearSelect.value = currentFiscalYear;
            const categorySelect = document.getElementById("filterCategory");
            categorySelect.replaceChildren(new Option("All categories", ""));
            [...new Set(analyticsStations.map(station => station.station_category).filter(Boolean))]
                .sort().forEach(category => categorySelect.append(new Option(category, category)));
            document.getElementById("applyFilters").onclick = loadMaintenanceSummary;
            document.getElementById("exportMaintenanceCsv").onclick = () => exportMaintenanceSummary("csv");
            document.getElementById("exportMaintenancePdf").onclick = () => exportMaintenanceSummary("pdf");
            await loadMaintenanceSummary();
        }
    } catch (error) {
        const body = document.querySelector("tbody");
        if (body) { body.replaceChildren(); cell(body.insertRow(), error.message).colSpan = 8; }
    }
});
