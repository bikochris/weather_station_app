let stationRecords = [];
let stationCategories = [];
const stationCollection = createCollectionState("station_name");

function updateModemSimField() {
    const category = document.getElementById("stationCategory").value;
    const enabled = category === "Automatic Weather station" || category === "Automatic Rain Gauge";
    document.getElementById("modemSimField").hidden = !enabled;
    document.getElementById("modemSimNumber").disabled = !enabled;
    if (!enabled) document.getElementById("modemSimNumber").value = "";
}


async function loadStationCategories(previousName = "", updatedName = "") {
    const response = await apiFetch("/station-categories");
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load station categories"));
    stationCategories = await response.json();
    const editor = document.getElementById("stationCategory");
    const filter = document.getElementById("stationCategoryFilter");
    const selectedEditor = editor.value === previousName ? updatedName : editor.value;
    const selectedFilter = filter.value.split("|")
        .map(value => value === previousName ? updatedName : value).join("|");
    editor.replaceChildren(new Option("Select a category", ""));
    filter.replaceChildren(new Option("All categories", ""));
    stationCategories.forEach(category => {
        editor.append(new Option(category.name, category.name));
        filter.append(new Option(category.name, category.name));
    });
    editor.value = selectedEditor;
    updateModemSimField();
    filter.value = selectedFilter;
    const rows = document.getElementById("stationCategoryRows");
    rows.replaceChildren();
    stationCategories.forEach(category => {
        const row = rows.insertRow();
        row.insertCell().textContent = category.name;
        const action = row.insertCell();
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "secondary-button compact-button";
        edit.textContent = "Edit";
        edit.onclick = () => {
            document.getElementById("stationCategoryEditId").value = category.category_id;
            document.getElementById("stationCategoryName").value = category.name;
            document.getElementById("saveStationCategory").textContent = "Save changes";
            document.getElementById("cancelStationCategoryEdit").hidden = false;
            revealPagePanel(document.getElementById("stationCategoryName"));
            document.getElementById("stationCategoryName").focus();
        };
        action.append(edit);
    });
    attachRecordHistoryRows(rows, "station_categories", stationCategories, category => category.category_id);
}


function resetCategoryForm() {
    document.getElementById("stationCategoryForm").reset();
    document.getElementById("stationCategoryEditId").value = "";
    document.getElementById("saveStationCategory").textContent = "Add category";
    document.getElementById("cancelStationCategoryEdit").hidden = true;
}


function renderStationStatistics(summary) {
    const categories = Object.entries(summary.categories || {});
    setMetric("stationTotalMetric", summary.total || 0);
    setMetric("stationOperationalMetric", summary.operational || 0);
    setMetric("stationAttentionMetric", summary.attention || 0);
    setMetric("stationUnderMaintenanceMetric", summary.under_maintenance || 0);
    setMetric("stationClosedMetric", summary.closed || 0);
    setMetric("stationSuspendedMetric", summary.suspended || 0);
    setMetric("stationSuspendedAwsMetric", summary.suspended_aws || 0);
    setMetric("stationSuspendedArgMetric", summary.suspended_arg || 0);
    setMetric("stationCategoryMetric", categories.length);
    renderBreakdown(
        "stationCategoryBreakdown",
        categories.sort(([left], [right]) =>
            left.localeCompare(right)
        ),
        "No stations registered in this period"
    );
}


function resetStationForm() {
    document.getElementById("stationForm").reset();
    document.getElementById("stationEditId").value = "";
    document.getElementById("stationSubmit").textContent = "Add station";
    document.getElementById("cancelStationEdit").hidden = true;
    updateModemSimField();
}


function editStation(stationId) {
    const station = stationRecords.find((item) => item.station_id === stationId);
    if (!station) return;

    document.getElementById("stationEditId").value = station.station_id;
    document.getElementById("stationCode").value = station.station_code;
    document.getElementById("stationName").value = station.station_name;
    document.getElementById("latitude").value = station.latitude;
    document.getElementById("longitude").value = station.longitude;
    document.getElementById("altitude").value = station.altitude ?? "";
    document.getElementById("province").value = station.province || "";
    document.getElementById("district").value = station.district || "";
    document.getElementById("sector").value = station.sector || "";
    document.getElementById("stationCategory").value = station.station_category || "";
    updateModemSimField();
    document.getElementById("modemSimNumber").value = station.modem_sim_number || "";
    document.getElementById("status").value = station.status;
    document.getElementById("stationComment").value = station.comment || "";
    document.getElementById("stationAction").value = station.action || "";
    document.getElementById("stationSubmit").textContent = "Save changes";
    document.getElementById("cancelStationEdit").hidden = false;
    revealPagePanel(document.getElementById("stationForm"), {behavior: "smooth"});
}


async function deleteStation(stationId) {
    const station = stationRecords.find((item) => item.station_id === stationId);
    if (!station || !window.confirm(`Delete station "${station.station_name}"?`)) return;

    const response = await apiFetch(`/stations/${stationId}`, {method: "DELETE"});
    if (!response.ok) {
        window.alert(await getErrorMessage(response, "Unable to delete station"));
        return;
    }
    await loadStations();
}


function appendStationActions(row, station) {
    const cell = appendCell(row, "");
    const group = document.createElement("div");
    group.className = "action-group";
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "secondary-button";
    editButton.textContent = "Edit";
    editButton.addEventListener("click", () => editStation(station.station_id));
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "danger-button";
    deleteButton.textContent = "Delete";
    deleteButton.addEventListener("click", () => deleteStation(station.station_id));
    group.append(editButton, deleteButton);
    cell.appendChild(group);
}


async function loadStations() {
    const table = document.getElementById("stationTable");
    locationMap.setLoading(table);
    const columnCount = isITUser() ? 17 : 16;
    showTableMessage(table, columnCount, "Loading stations...");

    try {
        const parameters = collectionParameters(stationCollection, {
            district: document.getElementById("districtFilter")?.value || "",
            date_from: document.getElementById("stationDateFrom").value,
            date_to: document.getElementById("stationDateTo").value,
            station_category: document.getElementById("stationCategoryFilter").value,
            site_occupancy: document.getElementById("stationSiteFilter").value,
            status: document.getElementById("stationStatusFilter").value
        });
        const response = await apiFetch(`/stations?${parameters}`);
        if (!response.ok) {
            throw new Error(await getErrorMessage(response, "Unable to load stations"));
        }
        const result = await response.json();
        stationRecords = result.items;
        locationMap.bindResults(table, stationRecords, "Stations", "/stations", parameters);
        renderStationStatistics(result.summary);
        renderPagination("stationPagination", result, stationCollection, loadStations);
        table.replaceChildren();

        if (!stationRecords.length) {
            showTableMessage(
                table,
                columnCount,
                "No stations found."
            );
            return;
        }

        stationRecords.forEach((station) => {
            const row = document.createElement("tr");
            appendCell(row, station.station_code);
            const name = appendCell(row, station.station_name);
            name.replaceChildren();
            const profileLink = document.createElement("a");
            profileLink.href = `station-profile.html?station_id=${encodeURIComponent(station.station_id)}`;
            profileLink.textContent = station.station_name;
            profileLink.title = `Open ${station.station_name} profile`;
            name.append(profileLink);
            locationMap.appendButton(name, station);
            appendCell(row, station.latitude);
            appendCell(row, station.longitude);
            appendCell(row, station.altitude);
            appendCell(row, station.province);
            appendCell(row, station.district);
            appendCell(row, station.sector);
            appendCell(row, station.station_category || "Not classified");
            appendCell(row, station.modem_sim_number || "-");
            appendCell(row, station.status);
            appendCell(row, station.comment);
            appendCell(row, station.action);
            appendCell(
                row,
                station.created_at
                    ? new Date(station.created_at).toLocaleString()
                    : "-"
            );
            appendCell(row, station.recorded_by || "Legacy record");
            const qrCell = document.createElement("td");
            const qrButton = document.createElement("button");
            qrButton.type = "button";
            qrButton.className = "secondary-button compact-button";
            qrButton.textContent = "QR";
            qrButton.setAttribute("aria-label", `QR code for ${station.station_name}`);
            qrButton.addEventListener("click", () => openStationQrDialog(station));
            qrCell.append(qrButton);
            row.append(qrCell);
            if (isITUser()) appendStationActions(row, station);
            table.appendChild(row);
        });
        attachRecordHistoryRows(table, "stations", stationRecords, station => station.station_id);
    } catch (error) {
        showTableMessage(table, columnCount, error.message);
    }
}


function downloadStationTemplate() {
    const header = [
        "station_id",
        "station_name",
        "latitude",
        "longitude",
        "altitude",
        "province",
        "district",
        "sector",
        "station_category",
        "modem_sim_number",
        "station_status",
        "comment",
        "action"
    ];
    const example = [
        "ST-001",
        "Central Station",
        "-1.9441",
        "30.0619",
        "1490",
        "Kigali City",
        "Nyarugenge",
        "Nyarugenge",
        stationCategories[0]?.name || "",
        "",
        "Operational",
        "Primary station",
        "Corrective maintenance by next quarter"
    ];
    const blob = new Blob(
        [`${header.join(",")}\r\n${example.join(",")}\r\n`],
        {type: "text/csv;charset=utf-8"}
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "station_import_template.csv";
    link.click();
    URL.revokeObjectURL(url);
}


async function uploadStations() {
    const input = document.getElementById("stationCsvFile");
    const message = document.getElementById("importMessage");
    const file = input.files[0];
    if (!file) {
        setMessage(message, "Select a CSV file.", "error");
        return;
    }

    setMessage(message, "Checking CSV...");
    try {
        const csvText = await file.text();
        const preview = await apiFetch("/stations/import?mode=preview", {
            method: "POST",
            headers: {"Content-Type": "text/csv; charset=utf-8"},
            body: csvText
        });
        if (!preview.ok) {
            throw new Error(await getErrorMessage(preview, "Unable to validate stations"));
        }
        const counts = await preview.json();
        if (counts.existing && !confirm(
            `${counts.existing} station(s) already exist and will be updated; ${counts.new} new station(s) will be added. Continue?`
        )) {
            setMessage(message, "Import cancelled. No stations were changed.");
            return;
        }
        setMessage(message, "Uploading stations...");
        const response = await apiFetch("/stations/import?mode=upsert", {
            method: "POST",
            requiresEditReason: counts.existing > 0,
            headers: {"Content-Type": "text/csv; charset=utf-8"},
            body: csvText
        });
        if (!response.ok) {
            throw new Error(await getErrorMessage(response, "Unable to import stations"));
        }
        const result = await response.json();
        input.value = "";
        setMessage(message, `${result.imported} station(s) added; ${result.updated} station(s) updated.`, "success");
        await loadStations();
    } catch (error) {
        setMessage(message, error.message, "error");
    }
}


let checkedSiteContactFile = null;
let siteContactPreview = null;

function downloadSiteContactTemplate() {
    const content = "Station Name,Function,Volunteer Name,Volunteer Phone\r\n";
    const url = URL.createObjectURL(new Blob([content], {type: "text/csv;charset=utf-8"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = "site_contacts_template.csv";
    link.click();
    URL.revokeObjectURL(url);
}


async function previewSiteContacts() {
    const file = document.getElementById("siteContactCsvFile").files[0];
    const message = document.getElementById("siteContactImportMessage");
    const upload = document.getElementById("uploadSiteContacts");
    checkedSiteContactFile = null;
    siteContactPreview = null;
    upload.disabled = true;
    if (!file) {
        setMessage(message, "");
        return;
    }
    setMessage(message, "Checking contact file...");
    try {
        const response = await apiFetch("/site-contacts/import?mode=preview", {
            method: "POST", body: file
        });
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to check contact file"));
        const preview = await response.json();
        if (document.getElementById("siteContactCsvFile").files[0] !== file) return;
        if (preview.unknown_stations.length) {
            setMessage(message, `Unknown station names: ${preview.unknown_stations.join(", ")}.`, "error");
            return;
        }
        if (preview.ambiguous_stations.length) {
            setMessage(message, `Ambiguous station names: ${preview.ambiguous_stations.join(", ")}.`, "error");
            return;
        }
        checkedSiteContactFile = file;
        siteContactPreview = preview;
        upload.disabled = false;
        setMessage(message, `${preview.contacts} contact${preview.contacts === 1 ? "" : "s"} across ${preview.stations} station${preview.stations === 1 ? "" : "s"} and ${preview.sites} site${preview.sites === 1 ? "" : "s"}; ${preview.new_contacts} new.`);
    } catch (error) {
        if (document.getElementById("siteContactCsvFile").files[0] === file) {
            setMessage(message, error.message, "error");
        }
    }
}


async function uploadSiteContacts() {
    const file = document.getElementById("siteContactCsvFile").files[0];
    const message = document.getElementById("siteContactImportMessage");
    const upload = document.getElementById("uploadSiteContacts");
    if (!file || file !== checkedSiteContactFile || !siteContactPreview) return;
    if (!window.confirm(`Add ${siteContactPreview.new_contacts} new contact${siteContactPreview.new_contacts === 1 ? "" : "s"} at ${siteContactPreview.sites} site${siteContactPreview.sites === 1 ? "" : "s"}? Existing contacts will remain unchanged.`)) return;
    upload.disabled = true;
    setMessage(message, "Importing contacts...");
    try {
        const response = await apiFetch("/site-contacts/import?mode=upsert", {
            method: "POST", body: file, requiresEditReason: true
        });
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to import contacts"));
        const result = await response.json();
        document.getElementById("siteContactCsvFile").value = "";
        checkedSiteContactFile = null;
        siteContactPreview = null;
        setMessage(message, `${result.new_contacts} contact${result.new_contacts === 1 ? "" : "s"} added at ${result.sites} site${result.sites === 1 ? "" : "s"}; ${result.already_present} already present.`, "success");
    } catch (error) {
        setMessage(message, error.message, "error");
        upload.disabled = false;
    }
}


document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    document.getElementById("stationEditor").hidden = !isITUser();
    document.getElementById("stationCategoryManager").hidden = !isITUser();
    try {
        await loadStationCategories();
    } catch (error) {
        setMessage(document.getElementById("stationCategoryMessage"), error.message, "error");
    }
    document.getElementById("cancelStationCategoryEdit").onclick = resetCategoryForm;
    document.getElementById("stationCategoryForm").onsubmit = async event => {
        event.preventDefault();
        const editId = document.getElementById("stationCategoryEditId").value;
        const name = document.getElementById("stationCategoryName").value.trim();
        const message = document.getElementById("stationCategoryMessage");
        const previousName = stationCategories.find(category => String(category.category_id) === editId)?.name || "";
        try {
            const response = await apiFetch(editId ? `/station-categories/${editId}` : "/station-categories", {
                method: editId ? "PUT" : "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({name})
            });
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to save category"));
            resetCategoryForm();
            await loadStationCategories(previousName, name);
            await loadStations();
            setMessage(message, editId ? "Category renamed across station records." : "Category added.", "success");
        } catch (error) {
            setMessage(message, error.message, "error");
        }
    };
    try {
        const response = await apiFetch("/stations");
        if (response.ok) setupDistrictFilter(
            document.querySelector(".history-heading .filter-bar"), await response.json(),
            () => { stationCollection.page = 1; loadStations(); }
        );
    } catch (_error) { /* A list error is shown by loadStations. */ }

    const form = document.getElementById("stationForm");
    document.getElementById("stationCategory").addEventListener("change", updateModemSimField);
    updateModemSimField();
    const message = document.getElementById("formMessage");

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        setMessage(message, "Saving...");
        const editId = document.getElementById("stationEditId").value;
        const station = {
            station_code: document.getElementById("stationCode").value.trim(),
            station_name: document.getElementById("stationName").value.trim(),
            latitude: Number(document.getElementById("latitude").value),
            longitude: Number(document.getElementById("longitude").value),
            altitude: Number(document.getElementById("altitude").value),
            province: document.getElementById("province").value.trim(),
            district: document.getElementById("district").value.trim(),
            sector: document.getElementById("sector").value.trim(),
            station_category: document.getElementById("stationCategory").value,
            modem_sim_number: document.getElementById("modemSimNumber").disabled ? null :
                document.getElementById("modemSimNumber").value.trim() || null,
            status: document.getElementById("status").value,
            comment: document.getElementById("stationComment").value.trim() || null,
            action: document.getElementById("stationAction").value.trim() || null
        };

        try {
            const response = await apiFetch(editId ? `/stations/${editId}` : "/stations", {
                method: editId ? "PUT" : "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify(station)
            });
            if (!response.ok) {
                throw new Error(await getErrorMessage(response, "Unable to save station"));
            }
            resetStationForm();
            setMessage(message, editId ? "Station updated." : "Station added.", "success");
            await loadStations();
        } catch (error) {
            setMessage(message, error.message, "error");
        }
    });

    document.getElementById("cancelStationEdit").addEventListener("click", resetStationForm);
    document.getElementById("refreshStations").addEventListener("click", loadStations);
    document.getElementById("stationCategoryFilter").addEventListener(
        "change",
        () => {
            stationCollection.page = 1;
            loadStations();
        }
    );
    document.getElementById("stationStatusFilter").addEventListener("change", () => {
        stationCollection.page = 1;
        loadStations();
    });
    document.getElementById("stationSiteFilter").addEventListener("change", () => {
        stationCollection.page = 1;
        loadStations();
    });
    document.getElementById("stationDateFrom").addEventListener("change", () => {
        stationCollection.page = 1;
        loadStations();
    });
    document.getElementById("stationDateTo").addEventListener("change", () => {
        stationCollection.page = 1;
        loadStations();
    });
    bindCollectionControls({
        state: stationCollection,
        reload: loadStations,
        searchId: "stationSearch",
        pageSizeId: "stationPageSize",
        tableSelector: ".station-table",
        exportBasePath: "/stations",
        csvButtonId: "stationExportCsv",
        pdfButtonId: "stationExportPdf",
        getExtraParameters: () => ({
            district: document.getElementById("districtFilter")?.value || "",
            date_from: document.getElementById("stationDateFrom").value,
            date_to: document.getElementById("stationDateTo").value,
            station_category: document.getElementById("stationCategoryFilter").value,
            site_occupancy: document.getElementById("stationSiteFilter").value,
            status: document.getElementById("stationStatusFilter").value
        })
    });
    document.getElementById("downloadStationTemplate").addEventListener(
        "click",
        downloadStationTemplate
    );
    document.getElementById("uploadStations").addEventListener("click", uploadStations);
    document.getElementById("downloadSiteContactTemplate").addEventListener("click", downloadSiteContactTemplate);
    document.getElementById("siteContactCsvFile").addEventListener("change", previewSiteContacts);
    document.getElementById("uploadSiteContacts").addEventListener("click", uploadSiteContacts);
    document.getElementById("allStationQrCodes").addEventListener("click", () => openStationQrDialog());
    loadStations();
});
