const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const guide = read('frontend', 'wmo-qc-guide.html');
const script = read('frontend', 'js', 'wmo-qc-guide.js');
const api = read('frontend', 'js', 'api.js');
const home = read('frontend', 'index.html');

assert.match(guide, /WMO-No\. 1269/);
assert.match(guide, /Elements of data life cycle quality assurance/);
assert.match(guide, /Quality assurance and quality control tests: overview/);
assert.match(guide, /Preserve the original/);
assert.match(guide, /Climate-based range \(M\)/);
assert.match(guide, /Quality assurance and quality control tests: details/);
assert.match(guide, /Data-provision tests/);
assert.match(guide, /One-minute maximum\/minimum/);
assert.match(guide, /Linear-regression multi-day/);
assert.match(guide, /Elements of data life cycle quality assurance: detailed sections/);
assert.match(guide, /Technical monitoring/);
assert.match(guide, /Manual key entry/);
assert.match(guide, /Step 5: Disaster recovery/);
assert.match(guide, /data-wmo-readiness/);
assert.match(script, /weather_station_wmo_qc_readiness/);
assert.match(script, /initializeWmoGuideSearch/);
assert.match(api, /wmo-qc-guide\.html/);
assert.match(home, /QC WMO Guide/);
