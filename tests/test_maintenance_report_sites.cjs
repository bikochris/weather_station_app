const assert = require('node:assert/strict');
const {test} = require('node:test');
const {maintenanceReportOptions} =
    require('../frontend/js/maintenance-report-sites.js');

const station = (station_id, station_category, latitude, longitude, altitude) => ({
    station_id, station_category, latitude, longitude, altitude
});

test('automatic and manual stations are distinct choices, with all-stations mode', () => {
    const stations = [
        station(1, 'Automatic Weather station', -1, 30, 1600),
        station(2, 'Rainfall Station', -1, 30, 1600),
        station(3, 'Climatic Station', -1, 30, 1600),
        station(4, 'Automatic Rain Gauge', -1, 30, 1600),
        station(5, 'Principal Station', -2, 31, 1700),
        station(6, 'Automatic Weather station', -3, 32, 1800),
        station(7, 'Rainfall Station', null, 32, 1800)
    ];
    assert.deepEqual(maintenanceReportOptions(stations, 'aws_site').map(({station_id}) => station_id), [1, 2, 3, 6]);
    assert.deepEqual(maintenanceReportOptions(stations, 'all').map(({station_id}) => station_id), [1, 2, 3, 4, 5, 6, 7]);
});
