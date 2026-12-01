const WMO_READINESS_STORAGE_KEY = "weather_station_wmo_qc_readiness";


function readWmoReadiness() {
    try {
        const value = JSON.parse(localStorage.getItem(WMO_READINESS_STORAGE_KEY) || "{}");
        return value && typeof value === "object" ? value : {};
    } catch (_error) {
        return {};
    }
}


function updateWmoReadiness() {
    const items = [...document.querySelectorAll("[data-wmo-readiness]")];
    const complete = items.filter((checkbox) => checkbox.checked).length;
    document.getElementById("wmoReadinessProgress").value = complete;
    document.getElementById("wmoReadinessProgress").max = items.length;
    document.getElementById("wmoReadinessLabel").textContent = `${complete} of ${items.length} starting actions complete`;
}


function initializeWmoReadiness() {
    const saved = readWmoReadiness();
    document.querySelectorAll("[data-wmo-readiness]").forEach((checkbox) => {
        checkbox.checked = Boolean(saved[checkbox.dataset.wmoReadiness]);
        checkbox.addEventListener("change", () => {
            const progress = {};
            document.querySelectorAll("[data-wmo-readiness]").forEach((item) => {
                progress[item.dataset.wmoReadiness] = item.checked;
            });
            localStorage.setItem(WMO_READINESS_STORAGE_KEY, JSON.stringify(progress));
            updateWmoReadiness();
        });
    });
    document.getElementById("wmoReadinessReset").addEventListener("click", () => {
        document.querySelectorAll("[data-wmo-readiness]").forEach((checkbox) => { checkbox.checked = false; });
        localStorage.removeItem(WMO_READINESS_STORAGE_KEY);
        updateWmoReadiness();
    });
    updateWmoReadiness();
}


function initializeWmoGuideSearch() {
    const input = document.getElementById("wmoGuideSearch");
    const status = document.getElementById("wmoGuideSearchStatus");
    const topics = [...document.querySelectorAll("[data-wmo-searchable]")];
    input.addEventListener("input", () => {
        const query = input.value.trim().toLocaleLowerCase();
        let shown = 0;
        topics.forEach((topic) => {
            const matches = !query || topic.textContent.toLocaleLowerCase().includes(query);
            topic.hidden = !matches;
            if (matches) shown += 1;
        });
        status.textContent = query
            ? `${shown} guide topic${shown === 1 ? "" : "s"} match “${input.value.trim()}”.`
            : "Showing all guide topics.";
    });
}


document.addEventListener("DOMContentLoaded", async () => {
    initializeShell();
    if (!await requireSession()) return;
    initializeWmoReadiness();
    initializeWmoGuideSearch();
});
