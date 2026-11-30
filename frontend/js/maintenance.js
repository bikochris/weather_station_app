let maintenanceRecords = [];
let maintenanceStations = [];
let maintenanceStationInstruments = [];
let maintenanceQcCandidates = [];
let maintenanceInstrumentRequest = 0;
let maintenanceReports = [];
let selectedMaintenanceReportStationIds = new Set();
let maintenanceReportStations = [];
let activeMaintenanceReportDistrict = "";
let editingMaintenanceArgDownload = null;
let maintenanceTeams = [];
let maintenanceTeamUsers = [];
let maintenanceTeamDistricts = [];
let selectedMaintenanceTeamDistricts = new Set();
let maintenanceTeamRequest = 0;
const maintenanceCollection = createCollectionState("maintenance_date", "desc");


function renderMaintenanceStatistics(summary) {
    setMetric("maintenanceTotalMetric", summary.total || 0);
    setMetric("maintenanceStationMetric", summary.stations || 0);
    setMetric("maintenanceInstrumentMetric", summary.instruments || 0);
    setMetric("maintenanceLatestMetric", summary.latest || "-");
    renderBreakdown(
        "maintenanceCategoryBreakdown",
        Object.entries(summary.categories || {}).sort(([left], [right]) =>
            left.localeCompare(right)
        ),
        "No maintenance activity in this period"
    );
}


async function loadStationOptions() {
    const formSelect = document.getElementById("stationId");
    const filterSelect = document.getElementById("stationFilter");
    const response = await apiFetch("/stations");
    if (!response.ok) {
        throw new Error(await getErrorMessage(response, "Unable to load stations"));
    }

    maintenanceStations = await response.json();
    updateMaintenanceReportScope();
    filterSelect.replaceChildren();
    filterSelect.appendChild(new Option("All stations", ""));
    maintenanceStations.forEach((station) => {
        const category = station.station_category || "Not classified";
        const label = `${station.station_code} - ${station.station_name} (${category})`;
        filterSelect.appendChild(new Option(label, station.station_id));
    });
    renderMaintenanceStationOptions();
    renderMaintenanceInstrumentOptions();
    updateArgDownloadedDataSection();
    renderMaintenanceReportDistricts();
    renderMaintenanceReportStationOptions();
}


function maintenanceStationLabel(station) {
    const category = station.station_category || "Not classified";
    return `${station.station_code} - ${station.station_name} (${category})`;
}


function renderMaintenanceStationOptions() {
    const formSelect = document.getElementById("stationId");
    const search = document.getElementById("maintenanceStationSearch").value.trim().toLowerCase();
    const selectedStationId = Number(formSelect.value);
    const matching = maintenanceStations.filter((station) => {
        const searchable = [station.station_code, station.station_name, station.district,
            station.station_category].filter(Boolean).join(" ").toLowerCase();
        return !search || searchable.includes(search);
    });
    formSelect.replaceChildren();
    formSelect.appendChild(new Option(
        matching.length ? "Select a station" : "No stations match your search",
        ""
    ));
    matching.forEach((station) => formSelect.appendChild(
        new Option(maintenanceStationLabel(station), station.station_id)
    ));
    if (matching.some((station) => station.station_id === selectedStationId)) {
        formSelect.value = String(selectedStationId);
    }
}


function renderMaintenanceReportDistricts() {
    const container = document.getElementById("maintenanceReportDistricts");
    const districts = Array.from(new Set(
        maintenanceReportStations.map((station) => station.district).filter(Boolean)
    )).sort((left, right) => left.localeCompare(right));
    if (!districts.includes(activeMaintenanceReportDistrict)) {
        activeMaintenanceReportDistrict = districts[0] || "";
    }
    container.replaceChildren();
    districts.forEach((district) => {
        const districtStations = maintenanceReportStations.filter((station) => station.district === district);
        const selected = districtStations.filter((station) =>
            selectedMaintenanceReportStationIds.has(station.station_id)).length;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "report-district-tab";
        button.classList.toggle("active", district === activeMaintenanceReportDistrict);
        const name = document.createElement("span");
        name.textContent = district;
        const count = document.createElement("small");
        count.textContent = selected ? `${selected}/${districtStations.length}` : districtStations.length;
        button.append(name, count);
        button.addEventListener("click", () => {
            activeMaintenanceReportDistrict = district;
            document.getElementById("reportStationSearch").value = "";
            renderMaintenanceReportDistricts();
            renderMaintenanceReportStationOptions();
        });
        container.appendChild(button);
    });
}


function renderMaintenanceReportStationOptions() {
    const container = document.getElementById("maintenanceReportStations");
    const search = document.getElementById("reportStationSearch").value.trim().toLowerCase();
    container.replaceChildren();
    const matching = maintenanceReportStations.filter((station) =>
        station.district === activeMaintenanceReportDistrict
        && (!search || `${station.station_code} ${station.station_name}`.toLowerCase().includes(search))
    );
    matching.forEach((station) => {
        const label = document.createElement("label");
        label.className = "report-station-option";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.value = station.station_id;
        checkbox.checked = selectedMaintenanceReportStationIds.has(station.station_id);
        checkbox.addEventListener("change", () => {
            if (checkbox.checked) selectedMaintenanceReportStationIds.add(station.station_id);
            else selectedMaintenanceReportStationIds.delete(station.station_id);
            updateMaintenanceReportStationCount();
            renderMaintenanceReportDistricts();
        });
        const text = document.createElement("span");
        text.textContent = station.station_name;
        text.title = station.station_name;
        const category = document.createElement("small");
        category.className = "report-station-category";
        category.textContent = station.station_category || "Not classified";
        text.appendChild(category);
        label.append(checkbox, text);
        container.appendChild(label);
    });
    if (!matching.length) {
        const message = document.createElement("p");
        message.className = "muted";
        message.textContent = activeMaintenanceReportDistrict
            ? "No stations match this search in the selected district."
            : "No district stations are available.";
        container.appendChild(message);
    }
    updateMaintenanceReportStationCount();
}

function selectedMaintenanceReportIds() {
    return Array.from(selectedMaintenanceReportStationIds);
}

function updateMaintenanceReportStationCount() {
    setMetric("selectedReportStationCount", selectedMaintenanceReportIds().length);
}

function updateMaintenanceReportScope() {
    maintenanceReportStations = maintenanceReportOptions(maintenanceStations,
        document.getElementById("reportStationScope").value);
    const allowed = new Set(maintenanceReportStations.map((station) => station.station_id));
    selectedMaintenanceReportStationIds = new Set([...selectedMaintenanceReportStationIds].filter((id) => allowed.has(id)));
    renderMaintenanceReportDistricts();
    renderMaintenanceReportStationOptions();
}


function resetMaintenanceReportForm() {
    document.getElementById("maintenanceReportForm").reset();
    const today = new Date().toISOString().slice(0, 10);
    document.getElementById("reportPeriodStart").value = today;
    document.getElementById("reportPeriodEnd").value = today;
    selectedMaintenanceReportStationIds.clear();
    document.getElementById("reportStationSearch").value = "";
    updateMaintenanceReportScope();
}


async function downloadMaintenanceReport(report) {
    const response = await apiFetch(`/maintenance-reports/${report.report_id}/file`);
    if (!response.ok) {
        window.alert(await getErrorMessage(response, "Unable to download maintenance report"));
        return;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = report.original_filename;
    link.click();
    URL.revokeObjectURL(link.href);
}


async function deleteMaintenanceReport(reportId) {
    if (!window.confirm("Delete this maintenance report?")) return;
    const response = await apiFetch(`/maintenance-reports/${reportId}`, {method: "DELETE"});
    if (!response.ok) {
        window.alert(await getErrorMessage(response, "Unable to delete maintenance report"));
        return;
    }
    await loadMaintenanceReports();
}


function maintenanceTeamMembersText(team) {
    return (team.members || []).map(member => member.full_name || member.username).join(", ");
}


function renderMaintenanceTeamMemberOptions(selectedMemberIds = null) {
    const container = document.getElementById("maintenanceTeamMembers");
    const selected = new Set(selectedMemberIds === null
        ? [...container.querySelectorAll("input:checked")].map(input => Number(input.value))
        : selectedMemberIds.map(Number));
    container.replaceChildren();
    if (!maintenanceTeamUsers.length) {
        const message = document.createElement("p");
        message.className = "muted";
        message.textContent = "No active platform users are available for a maintenance team.";
        container.append(message);
        return;
    }
    maintenanceTeamUsers.forEach((user) => {
        const label = document.createElement("label");
        label.className = "team-member-option";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = user.user_id;
        input.checked = selected.has(Number(user.user_id));
        const copy = document.createElement("span");
        const name = document.createElement("strong");
        name.textContent = user.full_name || user.username;
        const detail = document.createElement("small");
        detail.textContent = `${user.department} · ${user.username}`;
        copy.append(name, detail);
        label.append(input, copy);
        container.append(label);
    });
}


function maintenanceTeamDistrictValues(team) {
    return (team.districts || [team.district]).filter(Boolean);
}


function renderMaintenanceTeamDistricts(selectedDistricts = null) {
    if (selectedDistricts !== null) {
        selectedMaintenanceTeamDistricts = new Set(selectedDistricts.filter(Boolean));
    }
    const container = document.getElementById("maintenanceTeamDistricts");
    const search = document.getElementById("maintenanceTeamDistrictSearch").value.trim().toLowerCase();
    const selected = [...selectedMaintenanceTeamDistricts];
    // Keep chosen districts in view even while the list is being searched.
    const matching = maintenanceTeamDistricts.filter((district) =>
        selectedMaintenanceTeamDistricts.has(district)
        || !search || district.toLowerCase().includes(search)
    );
    const districts = [...new Set([...selected, ...matching])];
    container.replaceChildren();
    if (!districts.length) {
        const message = document.createElement("p");
        message.className = "muted";
        message.textContent = search ? "No districts match this search." : "No station districts are available.";
        container.append(message);
        return;
    }
    districts.forEach((district) => {
        const label = document.createElement("label");
        label.className = "team-district-option";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = district;
        input.checked = selectedMaintenanceTeamDistricts.has(district);
        input.addEventListener("change", () => {
            if (input.checked) selectedMaintenanceTeamDistricts.add(district);
            else selectedMaintenanceTeamDistricts.delete(district);
            renderMaintenanceTeamDistricts();
        });
        const name = document.createElement("span");
        name.textContent = district;
        label.append(input, name);
        container.append(label);
    });
}


function resetMaintenanceTeamForm() {
    const form = document.getElementById("maintenanceTeamForm");
    form.reset();
    document.getElementById("maintenanceTeamEditId").value = "";
    document.getElementById("maintenanceTeamSubmit").textContent = "Save team";
    document.getElementById("cancelMaintenanceTeamEdit").hidden = true;
    document.getElementById("maintenanceTeamDistrictSearch").value = "";
    selectedMaintenanceTeamDistricts.clear();
    renderMaintenanceTeamDistricts();
    renderMaintenanceTeamMemberOptions([]);
}


function editMaintenanceTeam(maintenanceTeamId) {
    const team = maintenanceTeams.find((item) => item.maintenance_team_id === maintenanceTeamId);
    if (!team) return;
    document.getElementById("maintenanceTeamEditId").value = team.maintenance_team_id;
    document.getElementById("maintenanceTeamName").value = team.team_name;
    document.getElementById("maintenanceTeamDistrictSearch").value = "";
    renderMaintenanceTeamDistricts(maintenanceTeamDistrictValues(team));
    document.getElementById("maintenanceTeamPeriodStart").value = team.period_start;
    document.getElementById("maintenanceTeamPeriodEnd").value = team.period_end;
    document.getElementById("maintenanceTeamSubmit").textContent = "Save team changes";
    document.getElementById("cancelMaintenanceTeamEdit").hidden = false;
    renderMaintenanceTeamMemberOptions((team.members || []).map(member => member.user_id));
    revealPagePanel(document.getElementById("maintenanceTeamForm"), {behavior: "smooth"});
}


function renderMaintenanceTeams() {
    const table = document.getElementById("maintenanceTeamTable");
    table.replaceChildren();
    if (!maintenanceTeams.length) {
        showTableMessage(table, 6, "No maintenance teams have been scheduled.");
        return;
    }
    maintenanceTeams.forEach((team) => {
        const row = document.createElement("tr");
        appendCell(row, team.team_name);
        appendCell(row, maintenanceTeamDistrictValues(team).join(", "));
        appendCell(row, `${team.period_start} to ${team.period_end}`);
        appendCell(row, maintenanceTeamMembersText(team) || "No active members");
        appendCell(row, team.updated_at ? new Date(team.updated_at).toLocaleString() : "-");
        const actions = appendCell(row, "");
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "secondary-button compact-button";
        edit.textContent = "Edit";
        edit.addEventListener("click", () => editMaintenanceTeam(team.maintenance_team_id));
        actions.append(edit);
        table.append(row);
    });
}


async function loadMaintenanceTeamSetup() {
    const [referenceResponse, teamResponse] = await Promise.all([
        apiFetch("/maintenance-teams/reference"), apiFetch("/maintenance-teams")
    ]);
    if (!referenceResponse.ok) throw new Error(await getErrorMessage(referenceResponse, "Unable to load maintenance team members"));
    if (!teamResponse.ok) throw new Error(await getErrorMessage(teamResponse, "Unable to load maintenance teams"));
    const reference = await referenceResponse.json();
    maintenanceTeamUsers = reference.users || [];
    maintenanceTeamDistricts = reference.districts || [];
    renderMaintenanceTeamDistricts();
    maintenanceTeams = (await teamResponse.json()).items || [];
    renderMaintenanceTeamMemberOptions();
    renderMaintenanceTeams();
}


function updateMaintenanceTechnicians() {
    const select = document.getElementById("maintenanceTeamId");
    const selectedId = Number(select.value);
    const team = select._availableTeams?.find((item) => item.maintenance_team_id === selectedId);
    document.getElementById("technicians").value = team ? maintenanceTeamMembersText(team) : "";
}


async function loadAvailableMaintenanceTeams(selectedTeamId = null) {
    const select = document.getElementById("maintenanceTeamId");
    const availability = document.getElementById("maintenanceTeamAvailability");
    const station = selectedMaintenanceStation();
    const maintenanceDate = document.getElementById("maintenanceDate").value;
    const request = ++maintenanceTeamRequest;
    select.replaceChildren();
    select._availableTeams = [];
    document.getElementById("technicians").value = "";
    if (!station || !maintenanceDate) {
        select.append(new Option("Select a station and maintenance date first", ""));
        select.disabled = true;
        availability.textContent = "The available teams are filtered by the station district and maintenance date.";
        return;
    }
    select.append(new Option("Loading available teams...", ""));
    select.disabled = true;
    availability.textContent = `Looking for teams scheduled in ${station.district}.`;
    try {
        const response = await apiFetch(`/maintenance-teams/available?${new URLSearchParams({
            station_id: station.station_id, maintenance_date: maintenanceDate
        })}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load available maintenance teams"));
        const result = await response.json();
        if (request !== maintenanceTeamRequest) return;
        const teams = result.items || [];
        select.replaceChildren();
        select._availableTeams = teams;
        select.append(new Option(teams.length ? "Select scheduled maintenance team" : "No maintenance team is scheduled", ""));
        teams.forEach((team) => {
            const label = `${team.team_name} · ${maintenanceTeamMembersText(team)}`;
            select.append(new Option(label, team.maintenance_team_id));
        });
        select.disabled = !teams.length;
        if (selectedTeamId && teams.some((team) => team.maintenance_team_id === Number(selectedTeamId))) {
            select.value = String(selectedTeamId);
        }
        availability.textContent = teams.length
            ? `${teams.length} scheduled team${teams.length === 1 ? "" : "s"} available in ${station.district}.`
            : `No maintenance team is scheduled in ${station.district} on this date.`;
        updateMaintenanceTechnicians();
    } catch (error) {
        if (request !== maintenanceTeamRequest) return;
        select.replaceChildren();
        select.append(new Option("Unable to load maintenance teams", ""));
        select.disabled = true;
        availability.textContent = error.message;
    }
}


function selectedMaintenanceStation() {
    return maintenanceStations.find((item) =>
        item.station_id === Number(document.getElementById("stationId").value));
}


function argFileSizeLabel(fileSize) {
    const size = Number(fileSize || 0);
    if (size < 1024 * 1024) return `${Math.max(1, Math.ceil(size / 1024))} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}


async function downloadArgDownloadedData(maintenanceId, filename) {
    const response = await apiFetch(`/maintenance/${maintenanceId}/arg-download`);
    if (!response.ok) {
        window.alert(await getErrorMessage(response, "Unable to download ARG data"));
        return;
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}


async function removeArgDownloadedData() {
    const maintenanceId = Number(document.getElementById("maintenanceEditId").value);
    if (!maintenanceId || !editingMaintenanceArgDownload) return;
    if (!window.confirm("Remove the downloaded ARG data from this maintenance visit?")) return;
    const response = await apiFetch(`/maintenance/${maintenanceId}/arg-download`, {method: "DELETE"});
    if (!response.ok) {
        setMessage(document.getElementById("formMessage"),
            await getErrorMessage(response, "Unable to remove downloaded ARG data"), "error");
        return;
    }
    editingMaintenanceArgDownload = null;
    document.getElementById("argDownloadedDataFile").value = "";
    updateArgDownloadedDataSection();
    setMessage(document.getElementById("formMessage"), "Downloaded ARG data removed.", "success");
    await loadMaintenanceRecords();
}


function updateArgDownloadedDataSection(argDownload = undefined) {
    if (argDownload !== undefined) editingMaintenanceArgDownload = argDownload;
    const section = document.getElementById("argDownloadedDataSection");
    const input = document.getElementById("argDownloadedDataFile");
    const existing = document.getElementById("argDownloadedDataExisting");
    const station = selectedMaintenanceStation();
    const isAutomaticRainGauge = station?.station_category === "Automatic Rain Gauge";
    section.hidden = !isAutomaticRainGauge;
    input.required = false;
    existing.replaceChildren();
    if (!isAutomaticRainGauge) {
        input.value = "";
        return;
    }

    const maintenanceId = Number(document.getElementById("maintenanceEditId").value);
    if (!editingMaintenanceArgDownload) {
        input.required = true;
        const note = document.createElement("span");
        note.textContent = "A downloaded data file is required for this ARG maintenance visit.";
        existing.append(note);
        return;
    }

    const label = document.createElement("strong");
    label.textContent = editingMaintenanceArgDownload.original_filename;
    const details = document.createElement("span");
    details.textContent = `${argFileSizeLabel(editingMaintenanceArgDownload.file_size)} · uploaded ${new Date(editingMaintenanceArgDownload.uploaded_at).toLocaleString()}`;
    existing.append(label, details);
    if (!maintenanceId) return;
    const actions = document.createElement("span");
    actions.className = "file-actions";
    const download = document.createElement("button");
    download.type = "button";
    download.className = "secondary-button compact-button";
    download.textContent = "Download data";
    download.addEventListener("click", () => downloadArgDownloadedData(
        maintenanceId, editingMaintenanceArgDownload.original_filename));
    actions.append(download);
    if (canManageMaintenance()) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "danger-button compact-button";
        remove.textContent = "Remove data";
        remove.addEventListener("click", removeArgDownloadedData);
        actions.append(remove);
    }
    existing.append(actions);
}


async function uploadArgDownloadedData(maintenanceId, file) {
    const parameters = new URLSearchParams({filename: file.name});
    const response = await apiFetch(`/maintenance/${maintenanceId}/arg-download?${parameters}`, {
        method: "POST",
        headers: {"Content-Type": file.type || "application/octet-stream"},
        body: file,
    });
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to upload downloaded ARG data"));
    const result = await response.json();
    editingMaintenanceArgDownload = {
        original_filename: result.original_filename,
        file_size: result.file_size,
        uploaded_by_username: currentUser?.username,
        uploaded_at: new Date().toISOString(),
    };
    updateArgDownloadedDataSection();
}


async function loadMaintenanceReports() {
    const table = document.getElementById("maintenanceReportTable");
    const district = document.getElementById("districtFilter")?.value || "";
    const response = await apiFetch(`/maintenance-reports?${new URLSearchParams({district})}`);
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load maintenance reports"));
    const result = await response.json();
    maintenanceReports = result.items;
    document.getElementById("maintenanceReportActionsHeading").hidden = !result.can_manage;
    table.replaceChildren();
    if (!maintenanceReports.length) {
        showTableMessage(table, result.can_manage ? 7 : 6, "No maintenance reports uploaded.");
        return;
    }
    maintenanceReports.forEach((report) => {
        const row = document.createElement("tr");
        appendCell(row, report.period_start === report.period_end
            ? report.period_start
            : `${report.period_start} to ${report.period_end}`);
        appendCell(row, report.stations.map((station) =>
            `${station.station_code} - ${station.station_name}`).join(", ") || "-");
        const fileCell = appendCell(row, "");
        const download = document.createElement("button");
        download.type = "button";
        download.className = "text-button";
        download.textContent = report.original_filename;
        download.addEventListener("click", () => downloadMaintenanceReport(report));
        fileCell.appendChild(download);
        appendCell(row, report.notes || "-");
        appendCell(row, report.uploaded_by_username || "Legacy record");
        appendCell(row, new Date(report.uploaded_at).toLocaleString());
        if (result.can_manage) {
            const actions = appendCell(row, "");
            const remove = document.createElement("button");
            remove.type = "button";
            remove.className = "danger-button compact-button";
            remove.textContent = "Delete";
            remove.addEventListener("click", () => deleteMaintenanceReport(report.report_id));
            actions.appendChild(remove);
        }
        table.appendChild(row);
    });
}


function maintenanceQcLinkSelection(initialQcLinks) {
    const selected = new Set();
    const locked = new Set();
    if (initialQcLinks) {
        initialQcLinks.forEach((link) => {
            const key = `${Number(link.suspected_data_id)}:${Number(link.instrument_id)}`;
            selected.add(key);
            locked.add(key);
        });
    } else {
        document.querySelectorAll("input[data-qc-resolution-link]:checked")
            .forEach((input) => {
                selected.add(`${Number(input.value)}:${Number(input.dataset.instrumentId)}`);
            });
    }
    return {selected, locked, initialLinks: initialQcLinks || []};
}


function appendMaintenanceInstrumentQcIssues(container, instrumentId, selection) {
    const candidates = maintenanceQcCandidates.filter((candidate) =>
        (candidate.matching_instrument_ids || []).map(Number).includes(instrumentId)
    );
    selection.initialLinks.forEach((link) => {
        const alreadyListed = candidates.some((candidate) =>
            Number(candidate.suspected_data_id) === Number(link.suspected_data_id)
        );
        if (Number(link.instrument_id) === instrumentId && !alreadyListed) {
            candidates.push({
                suspected_data_id: Number(link.suspected_data_id),
                issue: link.issue || "Previously transferred QC issue",
                description: "Already transferred from this maintenance record",
                status: link.status || "Under Review",
                reported_by: "Maintenance record",
                maintenance_outcome: link.maintenance_outcome,
                maintenance_findings: link.maintenance_findings,
                how_solved: link.how_solved,
                way_forward: link.way_forward,
            });
        }
    });

    if (!candidates.length) return;
    const panel = document.createElement("div");
    panel.className = "instrument-qc-panel";
    const title = document.createElement("h5");
    title.textContent = "Related QC issues";
    panel.append(title);
    const note = document.createElement("p");
    note.className = "instrument-qc-note";
    note.textContent = "Select every issue addressed by this instrument.";
    panel.append(note);
    candidates.forEach((candidate) => {
        const label = document.createElement("label");
        label.className = "instrument-qc-entry";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = String(candidate.suspected_data_id);
        input.dataset.qcResolutionLink = "true";
        input.dataset.instrumentId = String(instrumentId);
        const key = `${candidate.suspected_data_id}:${instrumentId}`;
        input.checked = selection.selected.has(key);
        input.disabled = selection.locked.has(key);
        const measurement = document.createElement("strong");
        measurement.textContent = candidate.issue;
        const description = document.createElement("span");
        description.className = "instrument-qc-description";
        description.textContent = candidate.description || "No description recorded.";
        const meta = document.createElement("small");
        const reportedAt = candidate.reported_at
            ? new Date(candidate.reported_at).toLocaleString()
            : "date not recorded";
        const retained = input.disabled ? " · retained for audit history" : "";
        meta.textContent = `Status: ${candidate.status} · Reported by: ${candidate.reported_by || "Not recorded"} · ${reportedAt}${retained}`;
        label.append(input, measurement, description, meta);
        const existing = selection.initialLinks.find((link) =>
            Number(link.suspected_data_id) === Number(candidate.suspected_data_id)
            && Number(link.instrument_id) === instrumentId
        ) || candidate;
        const resolution = document.createElement("div");
        resolution.className = "instrument-qc-resolution";
        resolution.id = `qc-resolution-${instrumentId}-${candidate.suspected_data_id}`;
        resolution.hidden = !input.checked;
        const heading = document.createElement("strong");
        heading.textContent = "QC maintenance update";
        const hint = document.createElement("p");
        hint.textContent = "This copy is sent with the maintenance record and remains Under Review until QC confirms it.";
        const fields = document.createElement("div");
        fields.className = "instrument-qc-resolution-grid";
        const addField = (labelText, control, className = "") => {
            const field = document.createElement("div");
            field.className = `field ${className}`.trim();
            const caption = document.createElement("label");
            caption.textContent = labelText;
            field.append(caption, control);
            fields.append(field);
            return field;
        };
        const date = document.createElement("input");
        date.type = "date";
        date.readOnly = true;
        date.dataset.qcResolutionDate = "true";
        date.value = document.getElementById("maintenanceDate").value;
        addField("Maintenance date", date);
        const outcome = document.createElement("select");
        outcome.dataset.qcField = "maintenance_outcome";
        [
            ["Under Maintenance", "Under Maintenance"],
            ["Maintenance Completed", "Maintenance Completed"],
            ["Solved", "Solved — QC confirmation still required"],
            ["Not Solved", "Not Solved"],
            ["Not Maintained", "Not Maintained"],
        ].forEach(([value, text]) => outcome.append(new Option(text, value)));
        outcome.value = existing.maintenance_outcome || "Maintenance Completed";
        addField("Maintenance outcome", outcome);
        const findings = document.createElement("textarea");
        findings.dataset.qcField = "maintenance_findings";
        findings.rows = 3;
        findings.maxLength = 2000;
        findings.value = existing.maintenance_findings
            || container.querySelector('[data-field="issue"]')?.value || "";
        addField("Maintenance findings", findings, "span-2");
        const solved = document.createElement("textarea");
        solved.dataset.qcField = "how_solved";
        solved.rows = 3;
        solved.maxLength = 2000;
        solved.value = existing.how_solved
            || container.querySelector('[data-field="action_done"]')?.value || "";
        addField("How solved", solved, "span-2");
        const forward = document.createElement("textarea");
        forward.dataset.qcField = "way_forward";
        forward.rows = 3;
        forward.maxLength = 2000;
        forward.value = existing.way_forward
            || container.querySelector('[data-field="recommendation"]')?.value || "";
        addField("Way forward", forward, "span-2");
        const sourceRecommendationType = container.querySelector('[data-field="recommendation_type"]');
        const sourceOtherRecommendation = container.querySelector('[data-field="recommendation"]');
        const recommendationType = document.createElement("select");
        recommendationType.dataset.qcField = "recommendation_type";
        [
            ["none", "No status change"],
            ["calibration", "Calibration required — status: Needs Calibration"],
            ["replacement", "Replacement required — status: Needs Replacement"],
            ["repair", "Repair or service required — status: Under Maintenance"],
            ["unavailable", "Mark unavailable — status: Unavailable"],
            ["inactive", "Mark inactive — status: Inactive"],
            ["other", "Other recommendation — type it below"],
        ].forEach(([value, text]) => recommendationType.append(new Option(text, value)));
        recommendationType.value = sourceRecommendationType?.value || "none";
        addField("Recommendation / status", recommendationType);
        const otherRecommendation = document.createElement("textarea");
        otherRecommendation.dataset.qcField = "recommendation";
        otherRecommendation.rows = 3;
        otherRecommendation.maxLength = 2000;
        otherRecommendation.value = sourceOtherRecommendation?.value || "";
        const otherRecommendationField = addField(
            "Other recommendation", otherRecommendation, "span-2"
        );
        const syncRecommendation = () => {
            const isOther = recommendationType.value === "other";
            otherRecommendationField.hidden = !isOther;
            otherRecommendation.required = isOther;
            if (sourceRecommendationType) {
                sourceRecommendationType.value = recommendationType.value;
                sourceRecommendationType.dispatchEvent(new Event("change"));
            }
            if (isOther && sourceOtherRecommendation) {
                sourceOtherRecommendation.value = otherRecommendation.value;
            }
        };
        recommendationType.addEventListener("change", syncRecommendation);
        otherRecommendation.addEventListener("input", () => {
            if (recommendationType.value === "other" && sourceOtherRecommendation) {
                sourceOtherRecommendation.value = otherRecommendation.value;
            }
        });
        syncRecommendation();
        resolution.append(heading, hint, fields);
        input.addEventListener("change", () => {
            resolution.hidden = !input.checked;
            if (input.checked) {
                date.value = document.getElementById("maintenanceDate").value;
                if (!findings.value) findings.value = container.querySelector('[data-field="issue"]')?.value || "";
                if (!solved.value) solved.value = container.querySelector('[data-field="action_done"]')?.value || "";
                if (!forward.value) forward.value = container.querySelector('[data-field="recommendation"]')?.value || "";
            }
        });
        panel.append(label, resolution);
    });
    container.append(panel);
}


function renderMaintenanceInstrumentOptions(initialDetails = null, initialChecklistDetails = null,
    initialQcLinks = null) {
    const container = document.getElementById("instrumentOptions");
    const stationId = Number(document.getElementById("stationId").value);
    const station = maintenanceStations.find((item) => item.station_id === stationId);
    container.replaceChildren();
    if (!station) {
        document.getElementById("maintenanceInstrumentDetails").replaceChildren();
        const message = document.createElement("p");
        message.className = "muted";
        message.textContent = "Select a station to see its installed instruments.";
        container.appendChild(message);
        return;
    }
    if (!maintenanceStationInstruments.length) {
        const message = document.createElement("p");
        message.className = "muted";
        message.textContent = "No instruments are recorded as installed at this station. Add the station instruments first.";
        container.appendChild(message);
        renderMaintenanceInstrumentDetails(initialDetails, initialChecklistDetails, initialQcLinks);
        return;
    }

    maintenanceStationInstruments.forEach((instrument) => {
        const item = document.createElement("div");
        item.className = "installed-instrument";
        const details = document.createElement("span");
        const name = document.createElement("strong");
        name.textContent = `${instrument.instrument_registry_number == null ? "" : `[${instrument.instrument_registry_number}] `}${instrument.instrument_name}`;
        const context = document.createElement("small");
        const identity = [instrument.model, instrument.serial_number].filter(Boolean).join(" · ");
        context.textContent = [instrument.status || "Status not recorded", identity].filter(Boolean).join(" · ");
        details.append(name, context);
        item.append(details);
        container.appendChild(item);
    });
    renderMaintenanceInstrumentDetails(initialDetails, initialChecklistDetails, initialQcLinks);
}


function maintenanceChecklistItems() {
    const station = maintenanceStations.find((item) => item.station_id === Number(document.getElementById("stationId").value));
    if (!station) return [];
    const items = [
        {check_code: "station_environment", check_label: "Station environment"},
    ];
    if (station.station_category === "Automatic Weather station") {
        items.push({check_code: "water_collector", check_label: "Water collector"});
    }
    items.push({check_code: "other", check_label: "Other"});
    return items;
}


function maintenanceRecommendationType(values) {
    if (values.recommendation_type) return values.recommendation_type;
    const recommendation = (values.recommendation || "").trim().toLowerCase();
    if (recommendation === "calibration required") return "calibration";
    if (recommendation === "replacement required") return "replacement";
    if (recommendation === "repair or service required") return "repair";
    if (recommendation === "instrument unavailable") return "unavailable";
    if (recommendation === "instrument inactive") return "inactive";
    return recommendation ? "other" : "none";
}


function renderMaintenanceInstrumentDetails(initialDetails = null, initialChecklistDetails = null,
    initialQcLinks = null) {
    const container = document.getElementById("maintenanceInstrumentDetails");
    const previous = new Map();
    const previousChecklist = new Map();
    const qcSelection = maintenanceQcLinkSelection(initialQcLinks);
    if (initialDetails) {
        initialDetails.forEach(item => previous.set(Number(item.instrument_id), item));
    } else {
        container.querySelectorAll(".maintenance-instrument-detail:not(.maintenance-checklist-detail)").forEach(section => {
            previous.set(Number(section.dataset.instrumentId), {
                issue: section.querySelector('[data-field="issue"]').value,
                action_done: section.querySelector('[data-field="action_done"]').value,
                recommendation: section.querySelector('[data-field="recommendation"]').value,
                recommendation_type: section.querySelector('[data-field="recommendation_type"]').value
            });
        });
    }
    if (initialChecklistDetails) {
        initialChecklistDetails.forEach(item => previousChecklist.set(item.check_code, item));
    } else {
        container.querySelectorAll(".maintenance-checklist-detail").forEach(section => {
            previousChecklist.set(section.dataset.checkCode, {
                issue: section.querySelector('[data-field="issue"]').value,
                action_done: section.querySelector('[data-field="action_done"]').value,
                recommendation: section.querySelector('[data-field="recommendation"]').value,
            });
        });
    }
    container.replaceChildren();
    const appendTextArea = (fields, section, key, label, required, value) => {
        const field = document.createElement("div");
        field.className = "field";
        const id = `maintenance-${key}-${section.id}`;
        const caption = document.createElement("label");
        caption.htmlFor = id;
        caption.textContent = label;
        const input = document.createElement("textarea");
        input.id = id;
        input.dataset.field = key;
        input.maxLength = 2000;
        input.required = required;
        input.rows = 3;
        input.value = value || "";
        field.append(caption, input);
        fields.append(field);
        return field;
    };
    const appendDetails = (section, values, required, isInstalledInstrument = false) => {
        const fields = document.createElement("div");
        fields.className = "maintenance-instrument-fields";
        appendTextArea(fields, section, "issue", "Findings", required, values.issue);
        appendTextArea(fields, section, "action_done", "Performed activities", required, values.action_done);
        if (!isInstalledInstrument) {
            appendTextArea(fields, section, "recommendation", "Recommendations", false,
                values.recommendation);
            section.append(fields);
            return;
        }
        const typeField = document.createElement("div");
        typeField.className = "field";
        const typeId = `maintenance-recommendation-type-${section.id}`;
        const typeLabel = document.createElement("label");
        typeLabel.htmlFor = typeId;
        typeLabel.textContent = "Recommendation / status";
        const type = document.createElement("select");
        type.id = typeId;
        type.dataset.field = "recommendation_type";
        [
            ["none", "No status change"],
            ["calibration", "Calibration required — status: Needs Calibration"],
            ["replacement", "Replacement required — status: Needs Replacement"],
            ["repair", "Repair or service required — status: Under Maintenance"],
            ["unavailable", "Mark unavailable — status: Unavailable"],
            ["inactive", "Mark inactive — status: Inactive"],
            ["other", "Other recommendation — type it below"],
        ].forEach(([value, label]) => type.append(new Option(label, value)));
        type.value = maintenanceRecommendationType(values);
        typeField.append(typeLabel, type);
        fields.append(typeField);
        const otherField = appendTextArea(fields, section, "recommendation", "Other recommendation",
            false, values.recommendation);
        otherField.classList.add("maintenance-other-recommendation");
        const updateOtherRecommendation = () => {
            const isOther = type.value === "other";
            otherField.hidden = !isOther;
            otherField.querySelector("textarea").required = isOther;
        };
        type.addEventListener("change", updateOtherRecommendation);
        updateOtherRecommendation();
        section.append(fields);
    };
    if (maintenanceStationInstruments.length) {
        const heading = document.createElement("h3");
        heading.className = "maintenance-details-heading";
        heading.textContent = "Maintenance details by installed instrument";
        container.append(heading);
        maintenanceStationInstruments.forEach((instrument) => {
            const instrumentId = Number(instrument.instrument_id);
            const section = document.createElement("section");
            section.className = "maintenance-instrument-detail";
            section.id = `instrument-${instrumentId}`;
            section.dataset.instrumentId = String(instrumentId);
            const title = document.createElement("h4");
            title.textContent = `${instrument.instrument_registry_number == null ? "" : `[${instrument.instrument_registry_number}] `}${instrument.instrument_name}`;
            section.append(title);
            appendDetails(section, previous.get(instrumentId) || {}, true, true);
            appendMaintenanceInstrumentQcIssues(section, instrumentId, qcSelection);
            container.append(section);
        });
    }
    const checklist = maintenanceChecklistItems();
    if (checklist.length) {
        const heading = document.createElement("h3");
        heading.className = "maintenance-details-heading";
        heading.textContent = "Station and additional checks";
        container.append(heading);
        checklist.forEach((item) => {
            const section = document.createElement("section");
            section.className = "maintenance-instrument-detail maintenance-checklist-detail";
            section.id = `check-${item.check_code}`;
            section.dataset.checkCode = item.check_code;
            const title = document.createElement("h4");
            title.textContent = item.check_label;
            const note = document.createElement("p");
            note.className = "field-help";
            note.textContent = "Optional: complete this section when work or a finding applies.";
            section.append(title, note);
            appendDetails(section, previousChecklist.get(item.check_code) || {}, false);
            container.append(section);
        });
    }
}


async function loadInstalledMaintenanceInstruments(initialDetails = null, initialChecklistDetails = null,
    initialQcLinks = null) {
    const stationId = Number(document.getElementById("stationId").value);
    const request = ++maintenanceInstrumentRequest;
    maintenanceStationInstruments = [];
    maintenanceQcCandidates = [];
    if (!stationId) {
        renderMaintenanceInstrumentOptions();
        return;
    }
    const container = document.getElementById("instrumentOptions");
    container.replaceChildren();
    const loading = document.createElement("p");
    loading.className = "muted";
    loading.textContent = "Loading installed instruments and related QC issues...";
    container.append(loading);
    document.getElementById("maintenanceInstrumentDetails").replaceChildren();
    try {
        const [response, qcResponse] = await Promise.all([
            apiFetch(`/station-instruments?${new URLSearchParams({station_id: stationId, page_size: "100"})}`),
            apiFetch(`/maintenance/qc-candidates?${new URLSearchParams({station_id: stationId})}`)
        ]);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load installed instruments"));
        if (!qcResponse.ok) throw new Error(await getErrorMessage(qcResponse, "Unable to load related QC issues"));
        const [result, qcResult] = await Promise.all([response.json(), qcResponse.json()]);
        if (request !== maintenanceInstrumentRequest || Number(document.getElementById("stationId").value) !== stationId) return;
        const records = Array.isArray(result) ? result : (result.items || []);
        const seen = new Set();
        maintenanceStationInstruments = records.filter((instrument) => {
            if (seen.has(instrument.instrument_id)) return false;
            seen.add(instrument.instrument_id);
            return true;
        });
        maintenanceQcCandidates = qcResult.items || [];
        renderMaintenanceInstrumentOptions(initialDetails, initialChecklistDetails, initialQcLinks);
    } catch (error) {
        if (request !== maintenanceInstrumentRequest) return;
        maintenanceStationInstruments = [];
        maintenanceQcCandidates = [];
        renderMaintenanceInstrumentOptions();
        setMessage(document.getElementById("formMessage"), error.message, "error");
    }
}


function resetMaintenanceForm() {
    document.getElementById("maintenanceForm").reset();
    document.getElementById("maintenanceStationSearch").value = "";
    renderMaintenanceStationOptions();
    editingMaintenanceArgDownload = null;
    document.getElementById("maintenanceEditId").value = "";
    document.getElementById("maintenanceDate").value = new Date().toISOString().slice(0, 10);
    document.getElementById("maintenanceSubmit").textContent = "Save maintenance record";
    document.getElementById("cancelMaintenanceEdit").hidden = true;
    maintenanceStationInstruments = [];
    maintenanceQcCandidates = [];
    renderMaintenanceInstrumentOptions();
    updateArgDownloadedDataSection();
    loadAvailableMaintenanceTeams();
}


function editMaintenance(maintenanceId) {
    const record = maintenanceRecords.find((item) => item.maintenance_id === maintenanceId);
    if (!record) return;
    document.getElementById("maintenanceEditId").value = record.maintenance_id;
    document.getElementById("maintenanceStationSearch").value = "";
    renderMaintenanceStationOptions();
    document.getElementById("stationId").value = record.station_id;
    document.getElementById("maintenanceDate").value = record.maintenance_date;
    document.getElementById("technicians").value = record.technicians;
    document.getElementById("maintenanceSubmit").textContent = "Save changes";
    document.getElementById("cancelMaintenanceEdit").hidden = false;
    updateArgDownloadedDataSection(record.arg_download || null);
    loadAvailableMaintenanceTeams(record.maintenance_team_id);
    loadInstalledMaintenanceInstruments(
        record.instruments, record.checklist_items || [], record.qc_links || []
    );
    revealPagePanel(document.getElementById("maintenanceForm"), {behavior: "smooth"});
}


async function deleteMaintenance(maintenanceId) {
    if (!window.confirm("Delete this entire maintenance visit and all its instrument entries?")) return;
    const response = await apiFetch(`/maintenance/${maintenanceId}`, {method: "DELETE"});
    if (!response.ok) {
        window.alert(await getErrorMessage(response, "Unable to delete maintenance record"));
        return;
    }
    await loadMaintenanceRecords();
}


function appendMaintenanceActions(row, record) {
    const cell = appendCell(row, "");
    const group = document.createElement("div");
    group.className = "action-group";
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "secondary-button";
    editButton.textContent = "Edit visit";
    editButton.addEventListener("click", () => editMaintenance(record.maintenance_id));
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "danger-button";
    deleteButton.textContent = "Delete visit";
    deleteButton.addEventListener("click", () => deleteMaintenance(record.maintenance_id));
    group.append(editButton, deleteButton);
    cell.appendChild(group);
}


function appendArgDownloadCell(row, record, index) {
    const cell = appendCell(row, "");
    if (index !== 0) return;
    if (!record.arg_download) {
        cell.textContent = "-";
        return;
    }
    const download = document.createElement("button");
    download.type = "button";
    download.className = "text-button";
    download.textContent = record.arg_download.original_filename;
    download.title = `Download (${argFileSizeLabel(record.arg_download.file_size)})`;
    download.addEventListener("click", () => downloadArgDownloadedData(
        record.maintenance_id, record.arg_download.original_filename));
    cell.append(download);
}


function appendInstrumentHistory(row, record, instrument, columnCount) {
    const historyColumns = historyColumnsForRow(row, "maintenance");
    const instrumentCell = row.cells[3];
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "record-history-toggle";
    toggle.textContent = "History";
    toggle.setAttribute("aria-expanded", "false");
    const detailRow = document.createElement("tr");
    detailRow.className = "record-history-detail";
    detailRow.hidden = true;
    detailRow.id = `instrument-history-${record.maintenance_id}-${instrument.instrument_id}`;
    toggle.setAttribute("aria-controls", detailRow.id);
    const detailCell = detailRow.insertCell();
    detailCell.colSpan = columnCount;
    const content = document.createElement("div");
    content.className = "instrument-maintenance-history";
    detailCell.append(content);
    instrumentCell.append(document.createElement("br"), toggle);
    row.after(detailRow);
    let loaded = false;
    const open = async () => {
        detailRow.hidden = !detailRow.hidden;
        toggle.setAttribute("aria-expanded", String(!detailRow.hidden));
        if (detailRow.hidden || loaded) return;
        content.textContent = "Loading instrument history...";
        try {
            const response = await apiFetch(`/maintenance/instrument-history/${record.station_id}/${instrument.instrument_id}`);
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load instrument history"));
            const history = await response.json();
            if (!detailRow.isConnected) return;
            content.replaceChildren();
            const heading = document.createElement("h4");
            heading.textContent = `${instrument.instrument_name} at ${record.station_name} · ${history.total} visit${history.total === 1 ? "" : "s"}`;
            content.append(heading);
            if (history.items.length) content.append(recordHistoryDownloadButton(
                "maintenance", history.items.map(item => item.maintenance_id), historyColumns));
            history.items.forEach(item => {
                const entry = document.createElement("div");
                entry.className = "instrument-history-entry";
                const title = document.createElement("strong");
                title.textContent = `${item.maintenance_date} · Visit #${item.maintenance_id}`;
                entry.append(title);
                [["Findings", item.issue], ["Performed activities", item.action_done],
                    ["Recommendations", item.recommendation], ["Technicians", item.technicians],
                    ["Recorded by", item.recorded_by]].forEach(([label, value]) => {
                    const line = document.createElement("div");
                    line.textContent = `${label}: ${value || "-"}`;
                    entry.append(line);
                });
                if (item.changes.length) {
                    const changes = document.createElement("details");
                    const summary = document.createElement("summary");
                    summary.textContent = `${item.changes.length} tracked edit${item.changes.length === 1 ? "" : "s"}`;
                    changes.append(summary);
                    const instrumentSnapshot = (shared, detail) => {
                        const {instrument_details, ...record} = shared || {};
                        return {maintenance_id: item.maintenance_id,
                            instrument_id: instrument.instrument_id,
                            instrument_name: instrument.instrument_name,
                            ...record,
                            issue: detail?.issue || null,
                            action_done: detail?.action_done || null,
                            recommendation: detail?.recommendation || null};
                    };
                    renderRecordHistoryTable(changes, item.changes.map(change => ({
                            changed_at: change.changed_at,
                            changed_by_username: change.changed_by_username,
                            edit_reason: change.edit_reason,
                            before_data: instrumentSnapshot(change.before_full, change.before),
                            after_data: instrumentSnapshot(change.after_full, change.after)
                        })), "maintenance", historyColumns);
                    entry.append(changes);
                }
                content.append(entry);
            });
            loaded = true;
        } catch (error) { content.textContent = error.message; }
    };
    toggle.addEventListener("click", event => { event.stopPropagation(); open(); });
    row.addEventListener("click", event => {
        if (!event.target.closest("button, a, input, select, textarea, summary")) open();
    });
}


async function loadMaintenanceRecords() {
    const table = document.getElementById("maintenanceTable");
    const stationId = document.getElementById("stationFilter").value;
    const parameters = collectionParameters(maintenanceCollection, {
        station_id: stationId,
        district: document.getElementById("districtFilter")?.value || "",
        date_from: document.getElementById("maintenanceDateFrom").value,
        date_to: document.getElementById("maintenanceDateTo").value
    });
    const endpoint = `/maintenance?${parameters}`;
    const canManage = canManageMaintenance();
    const columnCount = canManage ? 12 : 11;
    showTableMessage(table, columnCount, "Loading maintenance records...");

    try {
        const response = await apiFetch(endpoint);
        if (!response.ok) {
            throw new Error(await getErrorMessage(response, "Unable to load maintenance records"));
        }
        const result = await response.json();
        maintenanceRecords = result.items;
        renderMaintenanceStatistics(result.summary);
        renderPagination(
            "maintenancePagination",
            result,
            maintenanceCollection,
            loadMaintenanceRecords
        );
        table.replaceChildren();
        if (!maintenanceRecords.length) {
            showTableMessage(table, columnCount, "No maintenance records found.");
            return;
        }
        maintenanceRecords.forEach((record) => {
            const instruments = [
                ...(record.instruments || []),
                ...(record.checklist_items || []).map((item) => ({
                    instrument_name: item.check_label,
                    issue: item.issue,
                    action_done: item.action_done,
                    recommendation: item.recommendation,
                    is_checklist_item: true,
                })),
            ];
            if (!instruments.length) instruments.push(null);
            instruments.forEach((instrument, index) => {
                const row = document.createElement("tr");
                appendCell(row, record.maintenance_id);
                appendCell(row, `${record.station_code} - ${record.station_name}`);
                appendCell(row, record.maintenance_date);
                appendCell(row, instrument?.instrument_name || "Not specified");
                appendCell(row, instrument?.issue || record.issue);
                appendCell(row, instrument?.action_done || record.activity_done);
                appendCell(row, instrument?.recommendation || record.recommendations);
                appendArgDownloadCell(row, record, index);
                appendCell(row, record.maintenance_team_name || "Legacy / not set");
                appendCell(row, record.technicians);
                appendCell(row, record.recorded_by || "Legacy record");
                if (canManage) {
                    if (index === 0) appendMaintenanceActions(row, record);
                    else appendCell(row, "");
                }
                table.appendChild(row);
                if (instrument && !instrument.is_checklist_item) appendInstrumentHistory(row, record, instrument, columnCount);
            });
        });
    } catch (error) {
        showTableMessage(table, columnCount, error.message);
    }
}


document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    const canManage = canManageMaintenance();
    document.getElementById("maintenanceTeamManager").hidden = !canManage;
    document.getElementById("maintenanceEditor").hidden = !canManage;
    document.getElementById("maintenanceReportForm").hidden = !canManage;
    document.getElementById("maintenanceActionsHeading").hidden = !canManage;
    const form = document.getElementById("maintenanceForm");
    const message = document.getElementById("formMessage");
    resetMaintenanceForm();
    resetMaintenanceReportForm();
    resetMaintenanceTeamForm();

    try {
        await loadStationOptions();
        if (canManage) {
            try {
                await loadMaintenanceTeamSetup();
            } catch (error) {
                setMessage(document.getElementById("maintenanceTeamMessage"), error.message, "error");
            }
        }
        setupDistrictFilter(document.querySelector(".history-heading .filter-bar"), maintenanceStations,
            () => { maintenanceCollection.page = 1; loadMaintenanceRecords(); loadMaintenanceReports(); });
        await Promise.all([loadMaintenanceRecords(), loadMaintenanceReports()]);
    } catch (error) {
        setMessage(message, error.message, "error");
    }

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const instrumentDetails = [...document.querySelectorAll(".maintenance-instrument-detail:not(.maintenance-checklist-detail)")].map(section => ({
            instrument_id: Number(section.dataset.instrumentId),
            issue: section.querySelector('[data-field="issue"]').value.trim(),
            action_done: section.querySelector('[data-field="action_done"]').value.trim(),
            recommendation_type: section.querySelector('[data-field="recommendation_type"]').value,
            recommendation: section.querySelector('[data-field="recommendation_type"]').value === "other"
                ? section.querySelector('[data-field="recommendation"]').value.trim() || null
                : null
        }));
        const checklistDetails = [...document.querySelectorAll(".maintenance-checklist-detail")].map(section => ({
            check_code: section.dataset.checkCode,
            issue: section.querySelector('[data-field="issue"]').value.trim(),
            action_done: section.querySelector('[data-field="action_done"]').value.trim(),
            recommendation: section.querySelector('[data-field="recommendation"]').value.trim() || null
        })).filter((detail) => detail.issue || detail.action_done || detail.recommendation);
        const qcResolutionLinks = [...document.querySelectorAll("input[data-qc-resolution-link]:checked")]
            .map((input) => {
                const resolution = document.getElementById(
                    `qc-resolution-${input.dataset.instrumentId}-${input.value}`
                );
                return {
                    suspected_data_id: Number(input.value),
                    instrument_id: Number(input.dataset.instrumentId),
                    maintenance_outcome: resolution.querySelector('[data-qc-field="maintenance_outcome"]').value,
                    maintenance_findings: resolution.querySelector('[data-qc-field="maintenance_findings"]').value.trim() || null,
                    how_solved: resolution.querySelector('[data-qc-field="how_solved"]').value.trim() || null,
                    way_forward: resolution.querySelector('[data-qc-field="way_forward"]').value.trim() || null,
                };
            });
        if (!instrumentDetails.length && !checklistDetails.length) {
            setMessage(message, "Enter maintenance details for an installed instrument or station check.", "error");
            return;
        }
        const incompleteChecklist = checklistDetails.find((detail) => !detail.issue || !detail.action_done);
        if (incompleteChecklist) {
            setMessage(message, "Each completed station or additional check needs both findings and performed activities.", "error");
            return;
        }

        const editId = document.getElementById("maintenanceEditId").value;
        const station = selectedMaintenanceStation();
        const maintenanceTeamId = Number(document.getElementById("maintenanceTeamId").value);
        if (!maintenanceTeamId) {
            setMessage(message, "Select a maintenance team scheduled for this station district and date.", "error");
            return;
        }
        const isAutomaticRainGauge = station?.station_category === "Automatic Rain Gauge";
        const argDataFile = document.getElementById("argDownloadedDataFile").files[0];
        if (isAutomaticRainGauge && !argDataFile && !editingMaintenanceArgDownload) {
            setMessage(message, "Attach the downloaded data from this Automatic Rain Gauge before saving.", "error");
            return;
        }
        setMessage(message, "Saving...");
        const record = {
            station_id: Number(document.getElementById("stationId").value),
            maintenance_date: document.getElementById("maintenanceDate").value,
            maintenance_team_id: maintenanceTeamId,
            instrument_ids: instrumentDetails.map((detail) => detail.instrument_id),
            instrument_details: instrumentDetails,
            checklist_details: checklistDetails,
            qc_resolution_links: qcResolutionLinks,
            technicians: document.getElementById("technicians").value.trim()
        };
        try {
            const response = await apiFetch(
                editId ? `/maintenance/${editId}` : "/maintenance",
                {
                    method: editId ? "PUT" : "POST",
                    headers: {"Content-Type": "application/json"},
                    body: JSON.stringify(record)
                }
            );
            if (!response.ok) {
                throw new Error(await getErrorMessage(response, "Unable to save maintenance record"));
            }
            const result = await response.json();
            const maintenanceId = editId ? Number(editId) : Number(result.maintenance_id);
            if (!editId) {
                document.getElementById("maintenanceEditId").value = String(maintenanceId);
                document.getElementById("maintenanceSubmit").textContent = "Save changes";
                document.getElementById("cancelMaintenanceEdit").hidden = false;
            }
            if (isAutomaticRainGauge && argDataFile) {
                setMessage(message, "Maintenance record saved. Uploading downloaded ARG data...");
                try {
                    await uploadArgDownloadedData(maintenanceId, argDataFile);
                } catch (error) {
                    await loadMaintenanceRecords();
                    setMessage(message,
                        `Maintenance record saved, but the downloaded ARG data was not uploaded: ${error.message}`,
                        "error");
                    return;
                }
            }
            resetMaintenanceForm();
            const qcTransferNote = result.qc_issues_transferred
                ? ` ${result.qc_issues_transferred} QC issue${result.qc_issues_transferred === 1 ? " was" : "s were"} moved to Under Review.`
                : "";
            setMessage(message, (isAutomaticRainGauge
                ? "Maintenance record and downloaded ARG data saved."
                : (editId ? "Maintenance record updated." : "Maintenance record saved.")) + qcTransferNote, "success");
            await loadMaintenanceRecords();
        } catch (error) {
            setMessage(message, error.message, "error");
        }
    });

    document.getElementById("maintenanceTeamForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const teamMessage = document.getElementById("maintenanceTeamMessage");
        const memberUserIds = [...document.querySelectorAll("#maintenanceTeamMembers input:checked")]
            .map((input) => Number(input.value));
        if (!memberUserIds.length) {
            setMessage(teamMessage, "Choose at least one maintenance team member.", "error");
            return;
        }
        const districts = [...selectedMaintenanceTeamDistricts];
        if (!districts.length) {
            setMessage(teamMessage, "Choose at least one district covered by this team.", "error");
            return;
        }
        const periodStart = document.getElementById("maintenanceTeamPeriodStart").value;
        const periodEnd = document.getElementById("maintenanceTeamPeriodEnd").value;
        if (periodEnd < periodStart) {
            setMessage(teamMessage, "The maintenance period end cannot be before the start date.", "error");
            return;
        }
        const editId = document.getElementById("maintenanceTeamEditId").value;
        const payload = {
            team_name: document.getElementById("maintenanceTeamName").value.trim(),
            districts,
            period_start: periodStart,
            period_end: periodEnd,
            member_user_ids: memberUserIds,
        };
        setMessage(teamMessage, "Saving maintenance team...");
        const response = await apiFetch(editId ? `/maintenance-teams/${editId}` : "/maintenance-teams", {
            method: editId ? "PUT" : "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(payload),
        });
        if (!response.ok) {
            setMessage(teamMessage, await getErrorMessage(response, "Unable to save maintenance team"), "error");
            return;
        }
        resetMaintenanceTeamForm();
        await loadMaintenanceTeamSetup();
        await loadAvailableMaintenanceTeams();
        setMessage(teamMessage, editId ? "Maintenance team updated." : "Maintenance team scheduled.", "success");
    });

    document.getElementById("maintenanceReportForm").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("maintenanceReportMessage");
        const start = document.getElementById("reportPeriodStart").value;
        const end = document.getElementById("reportPeriodEnd").value;
        const file = document.getElementById("maintenanceReportFile").files[0];
        if (!selectedMaintenanceReportStationIds.size) {
            setMessage(message, "Select at least one station covered by this report.", "error");
            return;
        }
        if (end < start) {
            setMessage(message, "Maintenance end date cannot be before the start date.", "error");
            return;
        }
        const parameters = new URLSearchParams({
            period_start: start,
            period_end: end,
            station_ids: selectedMaintenanceReportIds().join(","),
            station_scope: document.getElementById("reportStationScope").value,
            filename: file.name
        });
        const notes = document.getElementById("maintenanceReportNotes").value.trim();
        if (notes) parameters.set("notes", notes);
        setMessage(message, "Uploading report...");
        const response = await apiFetch(`/maintenance-reports?${parameters}`, {
            method: "POST",
            headers: {"Content-Type": file.type || "application/octet-stream"},
            body: file
        });
        if (!response.ok) {
            setMessage(message, await getErrorMessage(response, "Unable to upload maintenance report"), "error");
            return;
        }
        resetMaintenanceReportForm();
        setMessage(message, "Maintenance report saved for the selected stations.", "success");
        await loadMaintenanceReports();
    });

    document.getElementById("cancelMaintenanceEdit").addEventListener("click", resetMaintenanceForm);
    document.getElementById("cancelMaintenanceTeamEdit").addEventListener("click", resetMaintenanceTeamForm);
    document.getElementById("maintenanceTeamDistrictSearch").addEventListener(
        "input",
        () => renderMaintenanceTeamDistricts()
    );
    document.getElementById("maintenanceStationSearch").addEventListener("input", () => {
        const selectedStationId = Number(document.getElementById("stationId").value);
        renderMaintenanceStationOptions();
        if (Number(document.getElementById("stationId").value) !== selectedStationId) {
            document.getElementById("stationId").dispatchEvent(new Event("change"));
        }
    });
    document.getElementById("refreshMaintenance").addEventListener("click", loadMaintenanceRecords);
    document.getElementById("stationFilter").addEventListener("change", () => {
        maintenanceCollection.page = 1;
        loadMaintenanceRecords();
    });
    document.getElementById("maintenanceDateFrom").addEventListener(
        "change",
        () => {
            maintenanceCollection.page = 1;
            loadMaintenanceRecords();
        }
    );
    document.getElementById("maintenanceDateTo").addEventListener(
        "change",
        () => {
            maintenanceCollection.page = 1;
            loadMaintenanceRecords();
        }
    );
    bindCollectionControls({
        state: maintenanceCollection,
        reload: loadMaintenanceRecords,
        searchId: "maintenanceSearch",
        pageSizeId: "maintenancePageSize",
        tableSelector: ".maintenance-table",
        exportBasePath: "/maintenance",
        csvButtonId: "maintenanceExportCsv",
        pdfButtonId: "maintenanceExportPdf",
        getExtraParameters: () => ({
            station_id: document.getElementById("stationFilter").value,
            district: document.getElementById("districtFilter")?.value || "",
            date_from: document.getElementById("maintenanceDateFrom").value,
            date_to: document.getElementById("maintenanceDateTo").value
        })
    });
    document.getElementById("stationId").addEventListener(
        "change",
        () => {
            updateArgDownloadedDataSection();
            loadInstalledMaintenanceInstruments();
            loadAvailableMaintenanceTeams();
        }
    );
    document.getElementById("maintenanceDate").addEventListener("change", () => {
        document.querySelectorAll("input[data-qc-resolution-date]").forEach((input) => {
            input.value = document.getElementById("maintenanceDate").value;
        });
        loadAvailableMaintenanceTeams();
    });
    document.getElementById("maintenanceTeamId").addEventListener("change", updateMaintenanceTechnicians);
    document.getElementById("reportStationSearch").addEventListener(
        "input",
        renderMaintenanceReportStationOptions
    );
    document.getElementById("reportStationScope").addEventListener(
        "change", updateMaintenanceReportScope
    );
});
