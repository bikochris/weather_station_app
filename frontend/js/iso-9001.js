const ISO_READINESS_STORAGE_KEY = "weather_station_iso_9001_readiness";


function readIsoReadiness() {
    try {
        const value = JSON.parse(localStorage.getItem(ISO_READINESS_STORAGE_KEY) || "{}");
        return value && typeof value === "object" ? value : {};
    } catch (_error) {
        return {};
    }
}


function saveIsoReadiness() {
    const progress = {};
    document.querySelectorAll("[data-iso-readiness]").forEach((checkbox) => {
        progress[checkbox.dataset.isoReadiness] = checkbox.checked;
    });
    localStorage.setItem(ISO_READINESS_STORAGE_KEY, JSON.stringify(progress));
}


function updateIsoReadiness() {
    const items = [...document.querySelectorAll("[data-iso-readiness]")];
    const complete = items.filter((checkbox) => checkbox.checked).length;
    document.getElementById("isoReadinessProgress").value = complete;
    document.getElementById("isoReadinessProgress").max = items.length;
    document.getElementById("isoReadinessLabel").textContent = `${complete} of ${items.length} starting actions complete`;
}


function initializeIsoReadiness() {
    const saved = readIsoReadiness();
    document.querySelectorAll("[data-iso-readiness]").forEach((checkbox) => {
        checkbox.checked = Boolean(saved[checkbox.dataset.isoReadiness]);
        checkbox.addEventListener("change", () => {
            saveIsoReadiness();
            updateIsoReadiness();
        });
    });
    document.getElementById("isoReadinessReset").addEventListener("click", () => {
        document.querySelectorAll("[data-iso-readiness]").forEach((checkbox) => { checkbox.checked = false; });
        localStorage.removeItem(ISO_READINESS_STORAGE_KEY);
        updateIsoReadiness();
    });
    updateIsoReadiness();
}


function initializeIsoGuideSearch() {
    const input = document.getElementById("isoGuideSearch");
    const status = document.getElementById("isoGuideSearchStatus");
    const topics = [...document.querySelectorAll("[data-iso-searchable]")];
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
    initializeIsoReadiness();
    initializeIsoGuideSearch();
});
