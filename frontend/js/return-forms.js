const returnFormCollection = createCollectionState("current_stage_date", "desc");
const RETURN_FORM_REGISTER_ROLES = new Set([
    "Admin", "Observation Officer", "Observation Supervisor", "Observation Supervisor at HQ"
]);
let returnFormStations = [];
let openReturnFormHistoryId = null;


function todayInputValue() {
    const now = new Date();
    const offset = now.getTimezoneOffset() * 60_000;
    return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}


function readableDate(value) {
    if (!value) return "—";
    const [year, month, day] = String(value).slice(0, 10).split("-");
    return year && month && day ? `${day}/${month}/${year}` : String(value);
}


function readableTimestamp(value) {
    if (!value) return "—";
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
}


function optionalValue(id) {
    return document.getElementById(id).value.trim() || null;
}


function returnFormParameters() {
    return collectionParameters(returnFormCollection, {
        station_id: document.getElementById("returnFormStationFilter").value,
        stage: document.getElementById("returnFormStageFilter").value,
        date_from: document.getElementById("returnFormDateFrom").value,
        date_to: document.getElementById("returnFormDateTo").value
    });
}


function canRegisterReturnForm() {
    return RETURN_FORM_REGISTER_ROLES.has(currentUser?.department);
}


function renderReturnFormSummary(summary) {
    setMetric("returnFormTotalMetric", summary.total || 0);
    setMetric("returnFormStationMetric", summary.station || 0);
    setMetric("returnFormSupervisorMetric", summary.supervisor || 0);
    setMetric("returnFormProcessingMetric", summary.processing || 0);
    setMetric("returnFormArchiveMetric", summary.archive || 0);
    setMetric("returnFormPendingMetric", summary.pending_seven_days || 0);
}


async function loadReturnFormStations() {
    const response = await apiFetch("/stations");
    if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load stations"));
    returnFormStations = await response.json();
    ["returnFormStation", "returnFormStationFilter"].forEach((id) => {
        const select = document.getElementById(id);
        const empty = id === "returnFormStation" ? "Select a station" : "All stations";
        select.replaceChildren(new Option(empty, ""));
        returnFormStations.forEach((station) => {
            select.appendChild(new Option(
                `${station.station_code} - ${station.station_name} (${station.district})`, station.station_id
            ));
        });
    });
}


function formDescription(record) {
    const period = [readableDate(record.period_start), readableDate(record.period_end)]
        .filter((value) => value !== "—").join(" to ");
    return [record.form_reference, period].filter(Boolean).join(" · ");
}


function appendStageCell(row, record) {
    const cell = appendCell(row, "");
    const label = document.createElement("span");
    label.className = `return-form-stage return-form-stage-${record.current_stage.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`;
    label.textContent = record.current_stage;
    cell.appendChild(label);
    if (record.next_stage) {
        const next = document.createElement("small");
        next.textContent = `Next: ${record.next_stage}`;
        cell.appendChild(next);
    }
}


function closeReturnFormHandover() {
    document.getElementById("returnFormHandover").reset();
    document.getElementById("returnFormHandoverId").value = "";
    document.getElementById("returnFormHandoverSection").hidden = true;
    setMessage(document.getElementById("returnFormHandoverMessage"), "");
}


function openReturnFormHandover(record) {
    document.getElementById("returnFormHandoverId").value = record.return_form_id;
    document.getElementById("returnFormNextStage").value = record.next_stage;
    document.getElementById("returnFormHandoverDate").value = todayInputValue();
    document.getElementById("returnFormHandoverNote").value = "";
    document.getElementById("returnFormHandoverContext").textContent =
        `${record.station_code} - ${record.station_name} · ${record.form_type} · ${record.current_stage} to ${record.next_stage}`;
    document.getElementById("returnFormHandoverSection").hidden = false;
    revealPagePanel(document.getElementById("returnFormHandoverSection"), {behavior: "smooth"});
}


async function toggleReturnFormHistory(row, record) {
    const existing = row.parentElement.querySelector(".return-form-history-row");
    if (existing) {
        existing.remove();
        if (openReturnFormHistoryId === record.return_form_id) {
            openReturnFormHistoryId = null;
            return;
        }
    }
    openReturnFormHistoryId = record.return_form_id;
    const detail = document.createElement("tr");
    detail.className = "return-form-history-row";
    const cell = detail.insertCell();
    cell.colSpan = 8;
    cell.textContent = "Loading handover history...";
    row.after(detail);
    try {
        const response = await apiFetch(`/return-forms/${record.return_form_id}/handoffs`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load handover history"));
        const result = await response.json();
        if (openReturnFormHistoryId !== record.return_form_id) return;
        const title = document.createElement("h4");
        title.textContent = "Handover history";
        const table = document.createElement("table");
        table.className = "return-form-history-table";
        const head = document.createElement("thead");
        const headRow = document.createElement("tr");
        ["From", "To", "Handover date", "Recorded by", "Note", "Recorded at"].forEach((heading) => {
            const item = document.createElement("th");
            item.textContent = heading;
            headRow.appendChild(item);
        });
        head.appendChild(headRow);
        const body = document.createElement("tbody");
        result.items.forEach((handoff) => {
            const historyRow = document.createElement("tr");
            [handoff.from_stage || "Registered", handoff.to_stage, readableDate(handoff.handover_date),
                handoff.recorded_by_username || "—", handoff.note || "—", readableTimestamp(handoff.recorded_at)]
                .forEach((value) => appendCell(historyRow, value));
            body.appendChild(historyRow);
        });
        table.append(head, body);
        cell.replaceChildren(title, table);
    } catch (error) {
        cell.textContent = error.message;
    }
}


function appendReturnFormActions(row, record) {
    const cell = appendCell(row, "");
    const group = document.createElement("div");
    group.className = "action-group";
    const history = document.createElement("button");
    history.type = "button";
    history.className = "secondary-button";
    history.textContent = "Handover history";
    history.addEventListener("click", () => toggleReturnFormHistory(row, record));
    group.appendChild(history);
    if (record.can_advance) {
        const advance = document.createElement("button");
        advance.type = "button";
        advance.className = "secondary-button";
        advance.textContent = `Move to ${record.next_stage}`;
        advance.addEventListener("click", () => openReturnFormHandover(record));
        group.appendChild(advance);
    }
    cell.appendChild(group);
}


async function loadReturnForms() {
    const table = document.getElementById("returnFormsTable");
    showTableMessage(table, 8, "Loading return forms...");
    try {
        const response = await apiFetch(`/return-forms?${returnFormParameters()}`);
        if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to load return forms"));
        const result = await response.json();
        renderReturnFormSummary(result.summary || {});
        renderPagination("returnFormPagination", result, returnFormCollection, loadReturnForms);
        table.replaceChildren();
        if (!result.items.length) {
            showTableMessage(table, 8, "No return forms match the current filters.");
            return;
        }
        result.items.forEach((record) => {
            const row = document.createElement("tr");
            appendCell(row, `${record.station_code} - ${record.station_name}`);
            const description = appendCell(row, "");
            const type = document.createElement("strong");
            type.textContent = record.form_type;
            const details = document.createElement("small");
            details.textContent = formDescription(record) || "No reference or covered period";
            description.append(type, details);
            appendCell(row, record.item_count);
            appendStageCell(row, record);
            appendCell(row, readableDate(record.current_stage_date));
            const days = appendCell(row, record.stage_age_days == null ? "—" : `${record.stage_age_days} day${record.stage_age_days === 1 ? "" : "s"}`);
            if (record.pending_seven_days) days.classList.add("return-form-pending");
            appendCell(row, record.created_by_username || "—");
            appendReturnFormActions(row, record);
            table.appendChild(row);
        });
    } catch (error) {
        showTableMessage(table, 8, error.message);
    }
}


document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    document.getElementById("returnFormRegisterSection").hidden = !canRegisterReturnForm();
    document.getElementById("returnFormDispatchDate").value = todayInputValue();
    try {
        await loadReturnFormStations();
        await loadReturnForms();
    } catch (error) {
        setMessage(document.getElementById("returnFormRegisterMessage"), error.message, "error");
    }

    document.getElementById("returnFormRegister").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("returnFormRegisterMessage");
        setMessage(message, "Registering return form...");
        try {
            const response = await apiFetch("/return-forms", {
                method: "POST", headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    station_id: Number(document.getElementById("returnFormStation").value),
                    form_type: optionalValue("returnFormType"),
                    form_reference: optionalValue("returnFormReference"),
                    period_start: document.getElementById("returnFormPeriodStart").value || null,
                    period_end: document.getElementById("returnFormPeriodEnd").value || null,
                    station_dispatch_date: document.getElementById("returnFormDispatchDate").value,
                    item_count: Number(document.getElementById("returnFormItemCount").value),
                    notes: optionalValue("returnFormNotes")
                })
            });
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to register return form"));
            document.getElementById("returnFormRegister").reset();
            document.getElementById("returnFormDispatchDate").value = todayInputValue();
            document.getElementById("returnFormItemCount").value = "1";
            setMessage(message, (await response.json()).message, "success");
            returnFormCollection.page = 1;
            await loadReturnForms();
        } catch (error) {
            setMessage(message, error.message, "error");
        }
    });

    document.getElementById("returnFormHandover").addEventListener("submit", async (event) => {
        event.preventDefault();
        const message = document.getElementById("returnFormHandoverMessage");
        const formId = document.getElementById("returnFormHandoverId").value;
        setMessage(message, "Recording handover...");
        try {
            const response = await apiFetch(`/return-forms/${formId}/advance`, {
                method: "PUT", headers: {"Content-Type": "application/json"}, requiresEditReason: false,
                body: JSON.stringify({
                    handover_date: document.getElementById("returnFormHandoverDate").value,
                    note: optionalValue("returnFormHandoverNote")
                })
            });
            if (!response.ok) throw new Error(await getErrorMessage(response, "Unable to record handover"));
            closeReturnFormHandover();
            await loadReturnForms();
        } catch (error) {
            setMessage(message, error.message, "error");
        }
    });

    document.getElementById("cancelReturnFormHandover").addEventListener("click", closeReturnFormHandover);
    document.getElementById("refreshReturnForms").addEventListener("click", loadReturnForms);
    ["returnFormStationFilter", "returnFormStageFilter", "returnFormDateFrom", "returnFormDateTo"].forEach((id) => {
        document.getElementById(id).addEventListener("change", () => {
            returnFormCollection.page = 1;
            loadReturnForms();
        });
    });
    bindCollectionControls({
        state: returnFormCollection,
        reload: loadReturnForms,
        searchId: "returnFormSearch",
        pageSizeId: "returnFormPageSize",
        tableSelector: ".return-forms-table",
        exportBasePath: "/return-forms",
        csvButtonId: "returnFormExportCsv",
        pdfButtonId: "returnFormExportPdf",
        getExtraParameters: () => ({
            station_id: document.getElementById("returnFormStationFilter").value,
            stage: document.getElementById("returnFormStageFilter").value,
            date_from: document.getElementById("returnFormDateFrom").value,
            date_to: document.getElementById("returnFormDateTo").value
        })
    });
});
