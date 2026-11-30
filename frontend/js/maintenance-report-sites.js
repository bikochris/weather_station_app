const maintenanceManualCategories = new Set([
    "Rainfall Station", "Climatic Station", "Principal Station"
]);

function maintenanceReportOptions(stations, scope) {
    if (scope === "all") return stations;
    const automaticSites = new Set(stations.filter((station) =>
        station.station_category === "Automatic Weather station"
        && [station.latitude, station.longitude, station.altitude].every((value) => value != null)
    ).map((station) => JSON.stringify([station.latitude, station.longitude, station.altitude])));
    return stations.filter((station) => {
        const coordinates = [station.latitude, station.longitude, station.altitude];
        if (coordinates.some((value) => value == null)) return false;
        return automaticSites.has(JSON.stringify(coordinates))
            && (station.station_category === "Automatic Weather station"
                || maintenanceManualCategories.has(station.station_category));
    });
}

if (typeof module !== "undefined") module.exports = {maintenanceReportOptions};
