"use strict";
(() => {
    const el = id => document.getElementById(id);
    let config = null, stations = [], filterElements = [], items = [], previewedFile = null, dirty = false, loadingConfig = false, saving = false, uploading = false, filtersReady = false, sequence = 0;
    const node = (tag, text, className) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (className) n.className = className; return n; };
    const percent = value => value == null || !Number.isFinite(Number(value)) ? "-" : `${Number(value).toLocaleString(undefined, {maximumFractionDigits: 2})}%`;
    const selectedMeasures = () => {
        const selected = new Set(el("percentageMeasure").value.split("|").filter(value => value && value !== "all"));
        return selected.size ? selected : new Set(["available", "passed", "none", "failed"]);
    };
    const markDirty = () => { dirty = true; el("configDraft").textContent = "Unsaved changes"; };
    const noticeText = value => typeof value === "string" ? value : value?.message || value?.detail || value?.reason || "Review source observations.";
    function requireCatalogBackend(value) {
        if (value.catalog_schema_version !== 6) {
            el("configurationForm").hidden = true;
            el("parameterEditors").replaceChildren();
            throw new Error("The backend is outdated and does not support registry-wide station coverage and report filters. Restart the app backend, then refresh this page with Ctrl+F5. Station proposals have not been loaded.");
        }
    }
    async function checked(response, fallback) {
        if (!response.ok) {
            const message = await getErrorMessage(response, fallback);
            throw new Error(response.status === 409 ? `${message} Reload configuration to get the latest version before saving again. Your draft is still shown.` : message);
        }
        return response;
    }
    function options(select, entries, empty) {
        select.replaceChildren();
        if (empty != null) select.add(new Option(empty, ""));
        entries.forEach(([value, label]) => select.add(new Option(label, String(value))));
    }
    const filterOrder = ["uploadDistrictFilter", "uploadCategoryFilter", "uploadStatusFilter", "uploadStationFilter", "uploadElementFilter"];
    const selectedFilter = id => new Set(el(id).value.split("|").filter(Boolean));
    function keepAvailableOptions(id, entries, empty) {
        const select = el(id), previous = selectedFilter(id);
        options(select, entries, empty);
        const available = new Set(entries.map(([value]) => String(value)));
        select.value = [...previous].filter(value => available.has(value)).join("|");
    }
    function cascadeFilters(changedId) {
        const start = changedId ? filterOrder.indexOf(changedId) + 1 : 0;
        if (start <= 0) keepAvailableOptions("uploadDistrictFilter",
            [...new Set(stations.map(station => station.district).filter(Boolean))].sort().map(value => [value, value]), "All districts");
        const districts = selectedFilter("uploadDistrictFilter");
        const inDistricts = stations.filter(station => !districts.size || districts.has(station.district));
        if (start <= 1) keepAvailableOptions("uploadCategoryFilter",
            [...new Set(inDistricts.map(station => station.station_category).filter(Boolean))].sort().map(value => [value, value]), "All categories");
        const categories = selectedFilter("uploadCategoryFilter");
        const inCategories = inDistricts.filter(station => !categories.size || categories.has(station.station_category));
        if (start <= 2) keepAvailableOptions("uploadStatusFilter",
            [...new Set(inCategories.map(station => station.status).filter(Boolean))].sort().map(value => [value, value]), "All statuses");
        const statuses = selectedFilter("uploadStatusFilter");
        const inStatuses = inCategories.filter(station => !statuses.size || statuses.has(station.status));
        if (start <= 3) keepAvailableOptions("uploadStationFilter",
            inStatuses.map(station => [station.station_code, `${station.station_code} - ${station.station_name}`])
                .sort((left, right) => left[1].localeCompare(right[1])), "All stations");
        const chosenStations = selectedFilter("uploadStationFilter");
        const eligibleCodes = new Set(inStatuses.filter(station => !chosenStations.size || chosenStations.has(String(station.station_code)))
            .map(station => String(station.station_code)));
        if (start <= 4) keepAvailableOptions("uploadElementFilter", filterElements
            .filter(element => element.station_codes?.some(code => eligibleCodes.has(String(code))))
            .map(element => [element.element_id, `${element.element_id} - ${element.element_name}`]), "All elements");
    }
    const workspace = window.observationWorkspace;
    function captureFilters() {
        return {districts: el("uploadDistrictFilter").value, categories: el("uploadCategoryFilter").value,
            statuses: el("uploadStatusFilter").value, stations: el("uploadStationFilter").value,
            elements: el("uploadElementFilter").value, pairs: "", comparisons: "",
            start: el("uploadFrom").value ? `${el("uploadFrom").value}-01` : "",
            end: el("uploadTo").value ? new Date(Date.UTC(...el("uploadTo").value.split("-").map(Number), 0)).toISOString().slice(0, 10) : ""};
    }
    function restoreFilters(saved) {
        for (const [id, key] of [["uploadDistrictFilter", "districts"], ["uploadCategoryFilter", "categories"],
            ["uploadStatusFilter", "statuses"], ["uploadStationFilter", "stations"], ["uploadElementFilter", "elements"]]) {
            workspace.validSelection(el(id), saved[key]); cascadeFilters(id);
        }
        el("uploadFrom").value = saved.start?.slice(0, 7) || "";
        el("uploadTo").value = saved.end?.slice(0, 7) || "";
    }
    function field(parent, caption, control) {
        const wrapper = node("div", null, "field"), label = node("label", caption);
        if (!control.id) control.id = `uploadControl${++sequence}`;
        label.htmlFor = control.id; wrapper.append(label, control); parent.append(wrapper); return control;
    }
    function textField(parent, caption, value, update, required = false) {
        const input = node("input"); input.value = value ?? ""; input.required = required; input.maxLength = 200;
        input.addEventListener("input", () => { update(input.value.trim()); markDirty(); });
        return field(parent, caption, input);
    }
    function toggle(parent, caption, value, update) {
        const label = node("label", null, "checkbox-row"), input = node("input"); input.type = "checkbox"; input.checked = value;
        input.addEventListener("change", () => { update(input.checked); markDirty(); }); label.append(input, document.createTextNode(caption)); parent.append(label);
        return input;
    }
    function multi(parent, caption, entries, values, update, empty = "None", disabled = []) {
        // Shared multiselects expose pipe-delimited values through the original select.
        const known = new Set(entries.map(([id]) => String(id)));
        entries = [...entries, ...values.filter(id => !known.has(String(id))).map(id => [id, `${id} (retained rule)`])];
        const select = field(parent, caption, node("select")); options(select, entries, empty);
        [...select.options].forEach(option => option.disabled = disabled.includes(option.value));
        enhanceMultiFilter(select); select.value = values.map(String).join("|");
        select.addEventListener("change", () => { update(select.value.split("|").filter(Boolean)); markDirty(); }); return select;
    }
    function hours(parent, caption, values, update) {
        const details = node("details", null, "upload-hours"), summary = node("summary"), grid = node("div", null, "upload-hour-grid");
        const refresh = () => { summary.textContent = `${caption} (${values.length}/24)`; };
        for (let hour = 0; hour < 24; hour++) {
            const label = node("label"), input = node("input"); input.type = "checkbox"; input.checked = values.includes(hour); input.setAttribute("aria-label", `${caption}: ${String(hour).padStart(2, "0")}:00`);
            input.addEventListener("change", () => { values = [...grid.querySelectorAll("input")].flatMap((box, index) => box.checked ? [index] : []); update(values); refresh(); markDirty(); });
            label.append(input, document.createTextNode(String(hour).padStart(2, "0"))); grid.append(label);
        }
        refresh(); details.append(summary, grid); parent.append(details);
    }
    function button(parent, caption, action) { const b = node("button", caption, "secondary-button"); b.type = "button"; b.onclick = action; parent.append(b); return b; }
    function parameterOptions(cadence) { return config.parameters.filter(p => !cadence || p.cadence === cadence).map(p => [p.element_id, `${p.element_id} - ${p.name}`]); }
    function countingGroup(p, cadence) {
        p.cadence = cadence;
        if (cadence === "daily") {
            p.zero_parent = null;
            config.parameters.forEach(other => { if (other.zero_parent === p.element_id) other.zero_parent = null; });
            config.stations.forEach(station => { delete station.hourly_overrides[p.element_id]; });
        }
    }
    function renderParameters() {
        const container = el("parameterEditors"); container.replaceChildren();
        config.parameters.forEach((p, index) => {
            if (el("configCategory").value && !(p.station_categories || []).includes(el("configCategory").value)) return;
            const group = node("fieldset", null, "upload-parameter"), legend = node("legend", `Parameter ${index + 1}`), grid = node("div", null, "upload-editor-grid");
            const code = textField(grid, "Element code", p.element_id, () => {}, true);
            code.addEventListener("change", () => {
                const next = code.value.trim(), previous = p.element_id;
                if (!next || config.parameters.some(other => other !== p && String(other.element_id) === next)) { code.setCustomValidity("Enter a unique element code."); code.reportValidity(); return; }
                code.setCustomValidity(""); p.element_id = next;
                config.parameters.forEach(other => { if (String(other.zero_parent) === String(previous)) other.zero_parent = next; });
                config.stations.forEach(s => {
                    s.daily_excluded = s.daily_excluded.map(id => String(id) === String(previous) ? next : id);
                    if (Object.hasOwn(s.hourly_overrides, previous)) { s.hourly_overrides[next] = s.hourly_overrides[previous]; delete s.hourly_overrides[previous]; }
                }); renderParameters(); renderStation();
            });
            code.addEventListener("input", () => code.setCustomValidity(""));
            code.readOnly = Boolean(config.catalog_managed);
            const nameInput = textField(grid, "Parameter name", p.name, value => p.name = value, true);
            nameInput.readOnly = Boolean(config.catalog_managed && !p.reserved);
            const cadence = field(grid, "Cadence", node("select")); options(cadence, [["daily", "Daily"], ["hourly", "Hourly"]]); cadence.value = p.cadence;
            cadence.onchange = () => {
                countingGroup(p, cadence.value);
                p.schedule_mode = p.cadence === "daily" ? "times" : "interval";
                p.times = p.cadence === "daily" ? ["08:00"] : [];
                if (p.cadence === "daily") {
                    p.hours = []; p.zero_parent = null;
                    config.parameters.forEach(other => { if (other.zero_parent === p.element_id) other.zero_parent = null; });
                    config.stations.forEach(station => { delete station.hourly_overrides[p.element_id]; });
                } else if (!p.hours.length) p.hours = Array.from({length: 24}, (_, index) => index);
                markDirty(); renderParameters(); renderStation();
            };
            const schedule = field(grid, "Observation schedule", node("select"));
            options(schedule, [["none", "Not scheduled"], ["interval", "Regular interval"], ["times", "Fixed daily times"]]);
            schedule.value = p.schedule_mode || "legacy";
            schedule.onchange = () => {
                p.schedule_mode = schedule.value;
                p.interval_minutes ||= 60;
                if (p.schedule_mode === "none") { p.enabled = false; p.hours = []; p.times = []; }
                if (p.schedule_mode === "interval") { p.cadence = "hourly"; if (!p.hours.length) p.hours = Array.from({length: 24}, (_, i) => i); }
                if (p.schedule_mode === "times" && !p.times?.length) { p.times = ["08:00"]; countingGroup(p, "daily"); }
                markDirty(); renderParameters(); renderStation();
            };
            if (p.schedule_mode === "interval") {
                const interval = field(grid, "Interval (minutes)", node("input"));
                interval.type = "number"; interval.min = "1"; interval.max = "1440"; interval.step = "1"; interval.required = true;
                interval.value = p.interval_minutes || 60;
                interval.oninput = () => { p.interval_minutes = Number(interval.value); markDirty(); };
            } else if (p.schedule_mode === "times") {
                const times = field(grid, "Daily observation times", node("div"));
                (p.times || []).forEach((value, timeIndex) => {
                    const row = node("div", null, "upload-time-row"), input = node("input");
                    input.type = "time"; input.step = "60"; input.required = true; input.value = value;
                    input.setAttribute("aria-label", `${p.element_id} observation time ${timeIndex + 1}`);
                    input.oninput = () => { p.times[timeIndex] = input.value; markDirty(); };
                    row.append(input); const removeTime = button(row, "Remove time", () => { p.times.splice(timeIndex, 1); countingGroup(p, p.times.length === 1 ? "daily" : "hourly"); markDirty(); renderParameters(); renderStation(); }); removeTime.disabled = p.times.length === 1; times.append(row);
                });
                button(times, "Add time", () => { const next = Array.from({length: 24}, (_, i) => `${String(i).padStart(2, "0")}:00`).find(t => !p.times.includes(t)); if (next) p.times.push(next); p.cadence = p.times.length === 1 ? "daily" : "hourly"; p.hours = Array.from({length: 24}, (_, i) => i); markDirty(); renderParameters(); });
            }
            const enabled = toggle(grid, "Parameter enabled", p.enabled, value => p.enabled = value);
            enabled.disabled = p.schedule_mode === "none";
            const eligible = config.catalog_managed ? stations.filter(s => (p.eligible_station_codes || []).includes(s.station_code)) : stations;
            const inactive = p.inactive_station_codes || [];
            multi(grid, "Proposed stations", eligible.map(s => [s.station_code, `${s.station_code} - ${s.station_name}${inactive.includes(s.station_code) ? ` (${p.station_statuses?.[s.station_code] || "Not operational"})` : ""}`]), p.station_codes, value => {
                p.station_codes = value;
                if (config.catalog_managed) {
                    const selectable = eligible.map(s => s.station_code).filter(code => !inactive.includes(code));
                    const previouslyExcluded = (p.excluded_station_codes || []).filter(code => !selectable.includes(code));
                    p.excluded_station_codes = [...previouslyExcluded, ...selectable.filter(code => !value.includes(code))];
                }
            }, eligible.length ? "No operational stations selected" : "No matching station categories", inactive);
            if (config.catalog_managed) grid.append(node("p", (p.station_categories || []).join(" | "), "muted"));
            if (p.is_cloud_parameter ?? (Boolean(p.zero_parent) || /cloud/i.test(p.name))) {
            const parent = field(grid, "Zero / cloud parent", node("select")); options(parent, config.parameters.filter(other => other.cadence === "hourly" && (other.is_cloud_parameter ?? /cloud/i.test(other.name)) && other.element_id !== p.element_id).map(other => [other.element_id, `${other.element_id} - ${other.name}`]), "No parent");
            if (p.zero_parent != null && ![...parent.options].some(option => option.value === String(p.zero_parent))) parent.add(new Option(`${p.zero_parent} (retained rule)`, String(p.zero_parent)));
            parent.value = p.zero_parent ?? "";
            parent.onchange = () => { p.zero_parent = parent.value || null; markDirty(); };
            }
            if (p.schedule_mode === "interval" || p.schedule_mode === "legacy" && p.cadence === "hourly") hours(grid, "Default hours", p.hours, value => p.hours = value);
            const remove = button(grid, "Remove parameter", () => {
                config.parameters.splice(index, 1);
                config.parameters.forEach(other => { if (String(other.zero_parent) === String(p.element_id)) other.zero_parent = null; });
                config.stations.forEach(s => { s.daily_excluded = s.daily_excluded.filter(id => String(id) !== String(p.element_id)); delete s.hourly_overrides[p.element_id]; });
                markDirty(); renderParameters(); renderStation();
            }); group.append(legend, grid); container.append(group);
            remove.hidden = Boolean(config.catalog_managed);
        });
    }
    function renderStation() {
        const container = el("stationEditor"); container.replaceChildren();
        const code = el("configStation").value; if (!code) return;
        let station = config.stations.find(s => s.station_code === code);
        if (!station) {
            const source = stations.find(s => s.station_code === code);
            station = {station_code: code, station_name: source?.station_name || code, enabled: true, daily_excluded: [], hourly_overrides: {}};
        }
        const commit = () => { if (!config.stations.includes(station)) config.stations.push(station); markDirty(); };
        if (!config.stations.includes(station)) button(container, "Add station to configuration", () => { commit(); renderStation(); });
        textField(container, "Station report name", station.station_name, value => { station.station_name = value; commit(); }, true);
        toggle(container, "Station enabled", station.enabled, value => { station.enabled = value; commit(); });
        multi(container, "Daily exclusions", parameterOptions("daily"), station.daily_excluded, value => { station.daily_excluded = value; commit(); });
        container.append(node("h3", "Hourly overrides"));
        Object.entries(station.hourly_overrides).forEach(([id, override]) => {
            const row = node("div", null, "upload-override"), grid = node("div", null, "upload-editor-grid");
            const select = field(grid, "Hourly parameter", node("select"));
            const choices = parameterOptions("hourly"); if (!choices.some(([key]) => String(key) === id)) choices.push([id, `${id} (retained rule)`]);
            options(select, choices); select.value = id;
            select.onchange = () => {
                if (Object.hasOwn(station.hourly_overrides, select.value)) { select.value = id; setMessage(el("configMessage"), "This parameter already has an override.", "error"); return; }
                delete station.hourly_overrides[id]; station.hourly_overrides[select.value] = override; commit(); renderStation();
            };
            toggle(grid, "Count in summary", override.count_in_summary, value => { override.count_in_summary = value; commit(); });
            hours(grid, "Expected hours", override.hours, value => { override.hours = value; commit(); });
            hours(grid, "Reported excluded hours", override.reported_excluded_hours, value => { override.reported_excluded_hours = value; commit(); });
            button(grid, "Remove override", () => { delete station.hourly_overrides[id]; commit(); renderStation(); }); row.append(grid); container.append(row);
        });
        const available = parameterOptions("hourly").filter(([id]) => !Object.hasOwn(station.hourly_overrides, id));
        const add = button(container, "Add hourly override", () => {
            const id = available[0][0], parameter = config.parameters.find(p => p.element_id === id);
            station.hourly_overrides[id] = {hours: [...parameter.hours], reported_excluded_hours: [], count_in_summary: true}; commit(); renderStation();
        }); add.disabled = !available.length;
    }
    async function loadConfig() {
        if (loadingConfig || saving) return;
        if (dirty && !window.confirm("Discard unsaved configuration changes and reload?")) return;
        loadingConfig = true; el("reloadConfig").disabled = true;
        try {
            const response = await checked(await apiFetch("/performance-upload/config"), "Unable to load calculation configuration.");
            const loaded = await response.json(); requireCatalogBackend(loaded);
            config = loaded; dirty = false; el("configDraft").textContent = ""; el("configVersion").textContent = `Version ${config.version}`;
            const scope = el("reportScopeEditor"); scope.replaceChildren();
            multi(scope, "Included station statuses", ["Operational", "Under maintenance", "Suspended", "Closed"].map(status => [status, status]),
                config.station_statuses || ["Operational", "Under maintenance", "Suspended"], value => config.station_statuses = value, "Select statuses");
            const known = new Map(stations.map(s => [s.station_code, s.station_name])); config.stations.forEach(s => known.set(s.station_code, s.station_name));
            options(el("configStation"), [...known].map(([id, name]) => [id, `${id} - ${name}`]), "Select station");
            const category = el("configCategory"), previousCategory = category.value;
            options(category, [...new Set(stations.map(s => s.station_category).filter(Boolean))].sort().map(value => [value, value]), "All categories");
            category.value = previousCategory;
            const linkedStation = new URLSearchParams(window.location.search).get("station");
            if (linkedStation && known.has(linkedStation)) {
                el("configStation").value = linkedStation;
                category.value = stations.find(s => s.station_code === linkedStation)?.station_category || "";
            }
            el("configurationForm").hidden = false; el("addParameter").hidden = Boolean(config.catalog_managed); renderParameters(); renderStation();
            const messages = [...(config.catalog_errors || [])];
            if (config.catalog_pending?.length) messages.push(`Schedules required: ${config.catalog_pending.join(", ")}`);
            setMessage(el("configMessage"), messages.join(" "), messages.length ? "error" : "");
        } catch (error) { setMessage(el("configMessage"), error.message, "error"); }
        finally { loadingConfig = false; el("reloadConfig").disabled = false; }
    }
    function qcBar(expected, available, counts, includeTotal = true) {
        const wrapper = node("div", null, "upload-qc-bar"), labels = node("div", null, "upload-qc-labels"), track = node("div", null, "upload-qc-track");
        const failed = Number(counts.qc_failed || 0), passed = Number(counts.qc_passed || 0);
        const none = Number(counts.qc_none ?? Math.max(0, available - failed - passed));
        if (includeTotal) labels.append(node("strong", `Available ${percent(expected ? available * 100 / expected : null)}`, "upload-qc-total"));
        for (const [status, value] of [["passed", passed], ["none", none], ["failed", failed]]) {
            const score = available ? value * 100 / available : null;
            const label = node("span", `${status[0].toUpperCase() + status.slice(1)} ${percent(score)}`, `qc-label-${status}`);
            labels.append(label);
            const segment = node("span", null, `upload-qc-segment qc-${status}`);
            segment.style.width = `${Math.max(0, Math.min(100, score || 0))}%`;
            segment.dataset.status = status; segment.dataset.count = String(value);
            segment.title = `${status}: ${value} / ${available} available (${percent(score)})`;
            track.append(segment);
        }
        track.setAttribute("role", "img"); track.setAttribute("aria-label", `QC shares of available readings: ${labels.textContent}; Available ${available} / ${expected} expected; Missing ${Math.max(0, expected - available)}`);
        wrapper.append(labels, track); return wrapper;
    }
    function chart(id, groups, sortBy, labels = new Map(), totalLabel = "") {
        const container = el(id); container.replaceChildren();
        const score = (values, measure) => {
            const expected = values.reduce((sum, item) => sum + Number(item.daily_expected) + Number(item.hourly_expected), 0);
            const available = values.reduce((sum, item) => sum + Number(item.daily_available) + Number(item.hourly_available), 0);
            if (measure === "available") return expected ? available / expected : null;
            if (!available) return null;
            const count = values.reduce((sum, item) => sum + (measure === "none"
                ? Number(item.qc_none ?? (Number(item.daily_available) + Number(item.hourly_available) - Number(item.qc_failed || 0) - Number(item.qc_passed || 0)))
                : Number(item[`qc_${measure}`] || 0)), 0);
            return count / available;
        };
        const [metric, direction] = sortBy.split("_");
        const measures = selectedMeasures();
        const singleMeasure = measures.size === 1 ? [...measures][0] : null;
        const baseColors = {available: "#f2c744", passed: "#659b38", none: "#9ca3af", failed: "#dc2626"};
        const lowerColors = {available: "#bd7042", passed: "#b5a344", none: "#5e7891", failed: "#8d425c"};
        const blend = (start, end, share) => `#${[1, 3, 5].map(index => {
            const first = parseInt(start.slice(index, index + 2), 16);
            const last = parseInt(end.slice(index, index + 2), 16);
            return Math.round(first + (last - first) * share).toString(16).padStart(2, "0");
        }).join("")}`;
        const rankedScores = singleMeasure ? [...new Set([...groups].map(([, values]) => score(values, singleMeasure))
            .filter(Number.isFinite))].sort((a, b) => b - a) : [];
        const rankedColors = new Map(rankedScores.map((value, index) => [value,
            blend(baseColors[singleMeasure], lowerColors[singleMeasure], rankedScores.length > 1 ? index / (rankedScores.length - 1) : 0)]));
        const ordered = [...groups].sort((a, b) => {
            if (metric === "time") return (direction === "asc" ? 1 : -1) * a[0].localeCompare(b[0]);
            if (metric === "name") {
                const name = key => (labels.get(key) || key).replace(/^[^-]+ - /, "");
                return (direction === "asc" ? 1 : -1) * name(a[0]).localeCompare(name(b[0]));
            }
            const left = score(a[1], metric), right = score(b[1], metric);
            if (left == null) return right == null ? a[0].localeCompare(b[0]) : 1;
            if (right == null) return -1;
            return (direction === "asc" ? 1 : -1) * (left - right) || a[0].localeCompare(b[0]);
        });
        const totalKey = "__total__";
        if (totalLabel && ordered.length) ordered.push([totalKey, ordered.flatMap(([, values]) => values)]);
        ordered.forEach(([key, values]) => {
            const label = key === totalKey ? totalLabel : labels.get(key) || key;
            const expected = values.reduce((sum, item) => sum + Number(item.daily_expected) + Number(item.hourly_expected), 0);
            const available = values.reduce((sum, item) => sum + Number(item.daily_available) + Number(item.hourly_available), 0);
            const counts = {qc_none: 0, qc_failed: 0, qc_passed: 0};
            for (const item of values) {
                counts.qc_failed += Number(item.qc_failed || 0); counts.qc_passed += Number(item.qc_passed || 0);
                counts.qc_none += Number(item.qc_none ?? (Number(item.daily_available) + Number(item.hourly_available) - Number(item.qc_failed || 0) - Number(item.qc_passed || 0)));
            }
            const row = node("div", null, "horizontal-bar-row");
            if (key === totalKey) row.classList.add("upload-period-total");
            const view = el("percentageView").value;
            if (view !== "stacked" || measures.size !== 4) {
                row.classList.add("upload-grouped-row");
                const bars = node("div", null, `upload-percentage-bars percentage-${view === "stacked" ? "grouped" : view}`);
                if (measures.size === 1) bars.classList.add("percentage-single");
                for (const [status, value, denominator] of [["available", available, expected], ["passed", counts.qc_passed, available], ["none", counts.qc_none, available], ["failed", counts.qc_failed, available]]) {
                    if (!measures.has(status)) continue;
                    const percentage = denominator ? 100 * value / denominator : null;
                    const name = status[0].toUpperCase() + status.slice(1);
                    const metric = node("div", null, "upload-percentage-row");
                    metric.dataset.status = status;
                    metric.style.setProperty("--percentage", String(Math.max(0, Math.min(100, percentage || 0))));
                    const color = singleMeasure && key !== totalKey
                        ? rankedColors.get(score(values, status)) || baseColors[status]
                        : baseColors[status];
                    metric.style.setProperty("--metric-color", color);
                    metric.classList.toggle("percentage-empty", percentage == null);
                    const caption = node("span", name, "upload-percentage-name");
                    const track = node("div", null, "upload-percentage-track");
                    const fill = node("span", null, `upload-percentage-fill qc-${status}`);
                    fill.style.width = `${Math.max(0, Math.min(100, percentage || 0))}%`;
                    fill.style.backgroundColor = color;
                    fill.dataset.status = status;
                    fill.dataset.count = String(value);
                    const detail = `${name}: ${percent(percentage)}; ${value.toLocaleString()} / ${denominator.toLocaleString()} ${status === "available" ? "expected" : "available"} readings`;
                    metric.title = detail; metric.tabIndex = 0;
                    metric.setAttribute("aria-label", detail);
                    track.append(fill);
                    metric.append(caption, track, node("strong", percent(percentage), "upload-percentage-value"));
                    bars.append(metric);
                }
                row.append(node("span", label, "upload-station-caption"), bars);
            } else {
                row.classList.add("upload-grouped-row");
                row.append(node("span", label, "upload-station-caption"), qcBar(expected, available, counts));
            }
            container.append(row);
        }); if (!container.childElementCount) container.append(node("p", "No scores match this period."));
    }
    function renderCharts() {
        const stationGroups = new Map(), stationLabels = new Map(), periodGroups = new Map(), mode = el("chartPeriod").value;
        const measures = selectedMeasures();
        el("availablePercentageBasis").hidden = !measures.has("available");
        el("qcPercentageBasis").hidden = !["passed", "none", "failed"].some(status => measures.has(status));
        items.forEach(item => {
            if (item.overall_percent == null || !Number.isFinite(Number(item.overall_percent))) return;
            const station = String(item.station_code);
            const name = stations.find(record => String(record.station_code) === station)?.station_name || item.station_name;
            stationLabels.set(station, `${station} - ${name}`);
            if (!stationGroups.has(station)) stationGroups.set(station, []); stationGroups.get(station).push(item);
            const [year, month] = item.report_month.split("-").map(Number), fiscal = month >= 7 ? year : year - 1;
            const period = mode === "month" ? item.report_month : `FY ${fiscal}/${fiscal + 1}${mode === "quarter" ? ` Q${Math.floor(((month + 5) % 12) / 3) + 1}` : ""}`;
            if (!periodGroups.has(period)) periodGroups.set(period, []); periodGroups.get(period).push(item);
        }); chart("uploadStationChart", stationGroups, el("stationSort").value, stationLabels);
        const months = [...new Set([...periodGroups.values()].flatMap(values => values.map(item => item.report_month)))].sort();
        const from = appliedFilters.get("month_from") || months[0];
        const to = appliedFilters.get("month_to") || months.at(-1);
        const totalLabel = from && to ? `Total: ${from}${from === to ? "" : ` to ${to}`}` : "";
        chart("uploadPeriodChart", periodGroups, el("periodSort").value, new Map(), totalLabel);
    }
    function saveBlob(blob, filename) {
        const url = URL.createObjectURL(blob), link = node("a"); link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    async function report(run, format, control) {
        control.disabled = true; setMessage(el("reportMessage"), "Preparing report...");
        try {
            const query = new URLSearchParams(appliedFilters); query.set("format", format);
            const response = await checked(await apiFetch(`/performance-upload/runs/${encodeURIComponent(run.run_id)}/report?${query}`), "Unable to download report.");
            const disposition = response.headers.get("Content-Disposition") || "";
            let filename = disposition.match(/filename="([^"]+)"|filename=([^;]+)/i)?.slice(1).find(Boolean);
            const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]; if (encoded) { try { filename = decodeURIComponent(encoded); } catch { /* Use the plain filename if encoding is malformed. */ } }
            saveBlob(await response.blob(), filename || `performance-${run.run_id}.${format === "details" ? "zip" : format}`); setMessage(el("reportMessage"), "Report downloaded.", "success");
        } catch (error) { setMessage(el("reportMessage"), error.message, "error"); } finally { control.disabled = false; }
    }
    function renderResults(data) {
        const selected = (appliedFilters.get("element_id") || "").split("|").filter(Boolean);
        const names = selected.map(id => [...el("uploadElementFilter").options].find(option => option.value === id)?.textContent || id);
        const scope = names.length ? names.join("; ") : "All elements";
        el("resultScoreScope").textContent = scope;
        el("uploadAverageLabel").textContent = names.length ? "Selected element availability (% of expected)" : "Availability (% of expected)";
        el("uploadOverallHeading").textContent = names.length ? "Selected elements / QC (%)" : "Available / QC (%)";
        const knownElements = new Set([...el("uploadElementFilter").options].map(option => option.value));
        (data.element_summary || []).forEach(element => {
            if (!knownElements.has(element.element_id)) { el("uploadElementFilter").add(new Option(`${element.element_id} - ${element.element_name}`,element.element_id)); knownElements.add(element.element_id); }
        });
        items = (data.items || []).map(item => ({...item,
            station_name: stations.find(station => String(station.station_code) === String(item.station_code))?.station_name || item.station_name}));
        const summary = data.summary || {};
        el("uploadAverage").textContent = percent(summary.average); ["Stations", "Months", "Records"].forEach(key => el(`upload${key}`).textContent = summary[key.toLowerCase()] ?? 0);
        const body = el("uploadResultRows"); body.replaceChildren();
        items.forEach(item => {
            const row = node("tr"); ["station_code", "station_name", "district", "report_month", "daily_expected", "daily_available", "daily_missing", "daily_percent", "hourly_expected", "hourly_available", "hourly_missing", "hourly_percent", "overall_percent", "created_at"].forEach(key => {
                const cell = node("td");
                if (key === "overall_percent") { cell.dataset.sortValue = String(item[key] ?? "-"); cell.append(qcBar(Number(item.daily_expected) + Number(item.hourly_expected), Number(item.daily_available) + Number(item.hourly_available), item)); }
                else cell.textContent = key.endsWith("percent") ? percent(item[key]) : item[key] ?? "-";
                row.append(cell);
            }); body.append(row);
        });
        if (!items.length) { const row = body.insertRow(), cell = row.insertCell(); cell.colSpan = 14; cell.textContent = names.length ? `No saved results for ${scope} in the selected period.` : "No results match these filters."; }
        [["elementScoreRows", data.element_summary || [], ["element_id", "element_name", "expected", "available", "missing", "score"]],
         ["elementDetailRows", data.element_items || [], ["station_name", "report_month", "element_id", "element_name", "expected", "available", "missing", "score"]]].forEach(([id, entries, keys]) => {
            const target = el(id); target.replaceChildren();
            entries.forEach(entry => {
                const row = node("tr"); keys.forEach(key => {
                    const cell = node("td");
                    if (key === "score") { cell.dataset.sortValue = String(entry.score ?? "-"); cell.append(qcBar(Number(entry.expected), Number(entry.available), entry)); }
                    else cell.textContent = entry[key];
                    row.append(cell);
                }); target.append(row);
            });
            if (!entries.length) { const cell = target.insertRow().insertCell(); cell.colSpan = keys.length; cell.textContent = "No element scores. Upload data using the instrument catalog configuration."; }
        });
        const runs = el("uploadRunRows"); runs.replaceChildren();
        [...(data.runs || [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).forEach(run => {
            const row = node("tr"); [run.filename, run.created_by_username, run.created_at, run.row_count, run.invalid_rows, run.duplicate_rows, (run.periods || []).join(", ")].forEach(value => row.append(node("td", value ?? "-")));
            const review = node("td"), notices = [...(run.warnings || []), ...(run.conflicts || []).map(value => `Conflict: ${noticeText(value)}`)];
            review.textContent = notices.map(noticeText).join("; ") || "No warnings";
            if (run.config_version) review.prepend(node("div", `Rule version ${run.config_version}`));
            if (run.published) review.append(node("div", `${run.published} published`)); row.append(review);
            const cell = node("td"), actions = node("div", null, "upload-report-actions");
            ["pdf", "csv", "docx", "details"].forEach(format => { const b = button(actions, format === "details" ? "Details ZIP" : format.toUpperCase(), () => report(run, format, b)); b.title = `Download ${format === "details" ? "detailed CSV archive" : format.toUpperCase()} for ${run.filename}`; }); cell.append(actions); row.append(cell); runs.append(row);
        });
        if (!runs.childElementCount) { const cell = runs.insertRow().insertCell(); cell.colSpan = 9; cell.textContent = "No uploads recorded."; }
        renderCharts();
    }
    let resultRequest = 0;
    let appliedFilters = new URLSearchParams();
    let filterTimer;
    async function loadResults() {
        clearTimeout(filterTimer);
        if (!filtersReady && ["uploadCategoryFilter", "uploadStatusFilter", "uploadElementFilter"].some(id => el(id).value)) {
            setMessage(el("resultsMessage"), "Restart the backend and refresh this page to enable category, status and element filters.", "error"); return false;
        }
        const from = el("uploadFrom").value, to = el("uploadTo").value;
        if (from && to && from > to) { setMessage(el("resultsMessage"), "From month must be on or before to month.", "error"); return false; }
        const request = ++resultRequest, query = new URLSearchParams();
        Object.entries({station_code: el("uploadStationFilter").value, district: el("uploadDistrictFilter").value,
            station_category: el("uploadCategoryFilter").value, station_status: el("uploadStatusFilter").value,
            element_id: el("uploadElementFilter").value, month_from: from, month_to: to}).forEach(([key, value]) => { if (value) query.set(key, value); });
        setMessage(el("resultsMessage"), "Loading results...");
        try {
            const response = await checked(await apiFetch(`/performance-upload/results?${query}`), "Unable to load performance results."); const data = await response.json();
            if (request !== resultRequest) return false; appliedFilters = query; renderResults(data); setMessage(el("resultsMessage"), ""); return true;
        } catch (error) { if (request === resultRequest) setMessage(el("resultsMessage"), error.message, "error"); return false; }
    }
    document.addEventListener("DOMContentLoaded", async () => {
        initializeShell(); const user = await requireSession(); if (!user) return;
        el("resultFilters").onsubmit = event => { event.preventDefault(); loadResults(); };
        ["uploadStationFilter", "uploadDistrictFilter", "uploadCategoryFilter", "uploadStatusFilter", "uploadElementFilter", "uploadFrom", "uploadTo"].forEach(id => {
            el(id).addEventListener("change", () => {
                if (filtersReady && filterOrder.includes(id)) cascadeFilters(id);
                if (filtersReady) workspace.saveState(captureFilters());
                clearTimeout(filterTimer);
                ++resultRequest;
                filterTimer = setTimeout(loadResults, 250);
            });
        });
        el("resetFilters").onclick = () => { ["uploadStationFilter", "uploadDistrictFilter", "uploadCategoryFilter", "uploadStatusFilter", "uploadElementFilter", "uploadFrom", "uploadTo"].forEach(id => el(id).value = ""); if (filtersReady) cascadeFilters(); workspace.clearState(); loadResults(); };
        workspace.mountViews(el("resultFilters"), captureFilters, saved => { restoreFilters(saved); workspace.saveState(captureFilters()); loadResults(); });
        el("chartPeriod").onchange = renderCharts;
        el("stationSort").onchange = renderCharts;
        el("periodSort").onchange = renderCharts;
        el("percentageView").onchange = renderCharts;
        el("percentageMeasure").onchange = renderCharts;
        el("csvTemplate").onclick = () => saveBlob(new Blob(["station_id,element_id,element_name,date_time,value,qc_status\r\n"], {type: "text/csv;charset=utf-8"}), "observation-template.csv");
        const clearPreview = () => { previewedFile = null; el("uploadPreview").hidden = true; el("confirmUpload").disabled = true; };
        el("observationFile").addEventListener("change", clearPreview);
        el("cancelUpload").onclick = () => { clearPreview(); el("observationFile").value = ""; el("observationFile").focus(); };
        el("observationUpload").onsubmit = async event => {
            event.preventDefault(); if (uploading) return;
            const file = el("observationFile").files[0]; el("uploadWarnings").replaceChildren();
            const csvFile = file && /\.csv$/i.test(file.name);
            const limit = csvFile ? 2 * 1024 ** 3 : 20 * 1024 ** 2;
            if (!file || !/\.(csv|xlsx|xlsm)$/i.test(file.name) || !file.size || file.size > limit) { setMessage(el("uploadMessage"), "Choose a non-empty CSV, XLSX, or XLSM file. Maximum: 2 GB for CSV; 20 MB for Excel.", "error"); return; }
            clearPreview(); uploading = true; el("analyzeFile").disabled = true; el("observationFile").disabled = true; setMessage(el("uploadMessage"), "Checking the file before upload...");
            try {
                const backend = await checked(await apiFetch("/performance-upload/config"), "Unable to verify catalog configuration.");
                const capabilities = await backend.json(); requireCatalogBackend(capabilities);
                if (capabilities.observation_qc_schema_version !== 1) throw new Error("Restart the backend and refresh with Ctrl+F5 to enable qc_status processing. This older backend would ignore QC labels.");
                if (csvFile && file.size > 20 * 1024 ** 2 && !(capabilities.observation_upload_max_bytes >= file.size)) throw new Error("Restart the backend and refresh with Ctrl+F5 to enable CSV uploads up to 2 GB.");
                const response = await checked(await apiFetch(`/performance-upload/preview?${new URLSearchParams({filename: file.name})}`, {method: "POST", headers: {"Content-Type": "application/octet-stream"}, body: file}), "Unable to preview observations. Check dates use DD/MM/YYYY HH:MM or real Excel dates.");
                const preview = await response.json();
                el("uploadPreviewSummary").textContent = `${preview.row_count} dated rows across ${(preview.periods || []).join(", ")}; ${preview.invalid_rows} invalid rows; ${preview.duplicate_rows} hourly duplicates.`;
                for (const [id, rows, name, code] of [["uploadPreviewStations", preview.stations, "station_name", "station_code"], ["uploadPreviewElements", preview.elements, "element_name", "element_id"]]) {
                    const list = el(id); list.replaceChildren();
                    (rows || []).forEach(row => { const item = node("li", `${row[code]} - ${row[name] || "Not recognized"}`); item.classList.toggle("unrecognized", !row.recognized); list.append(item); });
                }
                el("uploadPreviewWarnings").replaceChildren(...(preview.warnings || []).map(warning => node("li", noticeText(warning))));
                el("uploadPreview").hidden = false; previewedFile = file; el("confirmUpload").disabled = false;
                setMessage(el("uploadMessage"), "Review the warnings, then confirm the upload. Valid recognized observations will be assessed; duplicate and unrecognized records are documented and handled by the upload rules.");
            } catch (error) {
                const interrupted = error.name === "AbortError" || (error instanceof TypeError && /fetch|network|load failed/i.test(error.message));
                setMessage(el("uploadMessage"), interrupted ? "The preview connection was interrupted. Keep this page open and retry." : error.message, "error");
            }
            finally { uploading = false; el("analyzeFile").disabled = false; el("observationFile").disabled = false; }
        };
        el("confirmUpload").onclick = async () => {
            const file = el("observationFile").files[0]; if (uploading || !previewedFile || file !== previewedFile) return;
            uploading = true; el("confirmUpload").disabled = true; el("analyzeFile").disabled = true; el("observationFile").disabled = true;
            setMessage(el("uploadMessage"), "Uploading and calculating observation completeness...");
            try {
                const response = await checked(await apiFetch(`/performance-upload/analyze?${new URLSearchParams({filename: file.name})}`, {method: "POST", headers: {"Content-Type": "application/octet-stream"}, body: file}), "Unable to process observations. Check dates use DD/MM/YYYY HH:MM or real Excel dates.");
                const result = await response.json();
                setMessage(el("uploadMessage"), `Run ${result.run_id}: ${result.results_count} station-month results. ${result.invalid_rows} invalid rows; ${result.duplicate_rows} duplicates. Months: ${(result.periods || []).join(", ") || "none"}.`, "success");
                (result.warnings || []).forEach(warning => el("uploadWarnings").append(node("li", noticeText(warning))));
                el("observationFile").value = ""; clearPreview();
                await loadResults();
            } catch (error) {
                const interrupted = error.name === "AbortError" || (error instanceof TypeError && /fetch|network|load failed/i.test(error.message));
                setMessage(el("uploadMessage"), interrupted ? "The upload connection was interrupted. Check Upload history before retrying. Keep this page open and use a stable connection." : error.message, "error");
            }
            finally { uploading = false; el("analyzeFile").disabled = false; el("observationFile").disabled = false; if (previewedFile) el("confirmUpload").disabled = false; }
        };
        el("reloadConfig").onclick = loadConfig; el("configStation").onchange = renderStation;
        el("configCategory").onchange = renderParameters;
        el("addParameter").onclick = () => {
            let id = "new_element", suffix = 1; while (config.parameters.some(p => p.element_id === id)) id = `new_element_${suffix++}`;
            config.parameters.push({element_id: id, name: "New parameter", cadence: "daily", hours: [], enabled: true, station_codes: [], zero_parent: null}); markDirty(); renderParameters(); renderStation();
        };
        el("configurationForm").onsubmit = async event => {
            event.preventDefault(); if (user.department !== "Admin" || !config || saving) return;
            const reason = el("configReason").value.trim(); if (!reason) { el("configReason").setCustomValidity("Enter a reason for this change."); el("configReason").reportValidity(); return; }
            saving = true; el("saveConfig").disabled = true; el("reloadConfig").disabled = true;
            // Lock all draft controls while the versioned snapshot is being saved.
            const controls = [...el("configurationForm").querySelectorAll("input, select, button")], prior = controls.map(control => control.disabled); controls.forEach(control => control.disabled = true);
            try {
                const response = await checked(await apiFetch("/performance-upload/config", {method: "PUT", headers: {"Content-Type": "application/json"}, editReason: reason, body: JSON.stringify(config)}), "Unable to save configuration.");
                const saved = response.status === 204 ? null : await response.json(); config.version = saved?.version ?? config.version + 1;
                dirty = false; el("configDraft").textContent = ""; el("configVersion").textContent = `Version ${config.version}`; el("configReason").value = ""; setMessage(el("configMessage"), "Configuration saved. New uploads will use these rules.", "success");
            } catch (error) { setMessage(el("configMessage"), error.message, "error"); }
            finally { controls.forEach((control, index) => control.disabled = prior[index]); saving = false; el("saveConfig").disabled = false; el("reloadConfig").disabled = false; }
        };
        el("configReason").oninput = () => el("configReason").setCustomValidity("");
        window.addEventListener("beforeunload", event => { if (dirty || uploading) { event.preventDefault(); event.returnValue = ""; } });
        window.addEventListener("focus", () => { if (user.department === "Admin" && config && !dirty && !saving) loadConfig(); });
        try {
            const response = await checked(await apiFetch("/stations"), "Unable to load station filters."); stations = await response.json();
            const filtersResponse = await checked(await apiFetch("/performance-upload/filter-options"), "Unable to load category and element filters. Restart the backend, then refresh this page.");
            const filters = await filtersResponse.json();
            if (filters.report_filter_schema_version !== 1) throw new Error("Restart the backend and refresh this page to enable category, status and element filters.");
            if (!(filters.elements || []).every(element => Array.isArray(element.station_codes)))
                throw new Error("Restart the backend and refresh this page to enable category-aware element filters.");
            filterElements = filters.elements;
            filtersReady = true;
            cascadeFilters();
            restoreFilters(workspace.state());
        } catch (error) { setMessage(el("uploadMessage"), error.message, "error"); }
        await loadResults(); if (user.department === "Admin") await loadConfig();
    });
})();
