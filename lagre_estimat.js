// Lagrer estimert vanntemperatur og istykkelse for alle vannene de neste 7 dagene
// (samme uke som siden viser) i to CSV-filer.
// Kjøres av GitHub Actions hver søndag (.github/workflows/lagre-estimat.yml), etter at
// værmeldingsfilene er hentet. Bruker modellen og vannlista direkte fra index.html, slik at
// tallene blir de samme som siden viser.
//
//   node lagre_estimat.js [index.html]
//
// estimert_vanntemp.csv : vanntemperatur (°C), 0 = islagt (som i vanntemp_nordmarka.csv)
// estimert_is.csv       : istykkelse (cm) når vannet er islagt, ellers tomt
// Kolonnen Beregnet er datoen estimatet ble laget, Dato er dagen det gjelder.
// En tom celle betyr at værmeldingen for vannet manglet eller var utdatert.

const fs = require('fs');
const vm = require('vm');

const HTML_FILE = process.argv[2] || 'index.html';
const MALINGER = 'vanntemp_nordmarka.csv';
const UT_VANN = 'estimert_vanntemp.csv';
const UT_IS = 'estimert_is.csv';
const DAGER = 7;

// ── Hent modellen fra siden ────────────────────────────────────────────────
const html = fs.readFileSync(HTML_FILE, 'utf8');
const start = html.lastIndexOf('<script>');
const slutt = html.lastIndexOf('init();');
if (start < 0 || slutt < start) throw new Error(`Fant ikke skriptet i ${HTML_FILE}`);
const kode = html.slice(start + '<script>'.length, slutt) + `
;({ LAKES, todayStr, getStartPoint, runIceModel, dailyFromTimeseries, parseMeasurementsCSV,
    isIced, validForecast, coversToday });`;
const stilleConsole = { log() {}, warn: (...a) => console.warn(...a), error: (...a) => console.error(...a) };
const M = vm.runInNewContext(kode, { console: stilleConsole, Intl, Date, Math, JSON, setTimeout, clearTimeout }, { filename: HTML_FILE });

// ── Målinger og værmelding ────────────────────────────────────────────────
const malinger = fs.existsSync(MALINGER) ? M.parseMeasurementsCSV(fs.readFileSync(MALINGER, 'utf8')) : {};
M.LAKES.forEach(l => { l.measurements = malinger[l.id] || []; });

const vann = {}, is = {};          // vann[dato][navn], is[dato][navn]
const datoer = [];
for (let n = 0; n < DAGER; n++) {
    const d = new Date(M.todayStr + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    const iso = d.toISOString().slice(0, 10);
    datoer.push(iso); vann[iso] = {}; is[iso] = {};
}
for (const lake of M.LAKES) {
    let data;
    try {
        data = JSON.parse(fs.readFileSync(lake.forecastFile, 'utf8'));
    } catch (e) {
        console.warn(`${lake.navn}: fant ikke ${lake.forecastFile}`);
        continue;
    }
    if (!M.validForecast(data) || !M.coversToday(data)) {
        console.warn(`${lake.navn}: ${lake.forecastFile} er tom eller utdatert`);
        continue;
    }
    const rows = M.dailyFromTimeseries(data.properties.timeseries);
    if (!rows.length || rows[0].date !== M.todayStr) {
        console.warn(`${lake.navn}: værmeldingen begynner ikke i dag`);
        continue;
    }
    const sim = M.runIceModel(rows, M.getStartPoint(lake).state, { param: lake.P, dT: 0 });
    const tekst = [];
    rows.forEach((r, i) => {
        if (!(r.date in vann)) return;
        const x = sim[i];
        vann[r.date][lake.navn] = M.isIced(x) ? '0' : x.water.toFixed(1);
        if (M.isIced(x)) is[r.date][lake.navn] = x.ice_cm.toFixed(1);
        tekst.push(M.isIced(x) ? `is ${x.ice_cm.toFixed(0)} cm` : `${x.water.toFixed(1)}°`);
    });
    console.log(`${lake.navn.padEnd(18)} ${tekst.join(' | ')}`);
}

// ── Skriv CSV (legger til ukens rader; rader fra samme beregningsdag erstattes) ──
const tilNo = iso => iso.split('-').reverse().join('.');     // DD.MM.ÅÅÅÅ som i målefilen
const tilIso = no => no.split('.').reverse().join('-');
const beregnet = tilNo(M.todayStr);

function lagre(fil, perDato) {
    const navn = M.LAKES.map(l => l.navn);
    let kolonner = ['Beregnet', 'Dato', ...navn];
    let rader = [];
    if (fs.existsSync(fil)) {
        const linjer = fs.readFileSync(fil, 'utf8').split(/\r?\n/).filter(l => l.trim());
        const gammel = linjer[0].split(',');
        kolonner = ['Beregnet', 'Dato', ...navn, ...gammel.filter(k => k !== 'Beregnet' && k !== 'Dato' && !navn.includes(k))];
        rader = linjer.slice(1).map(l => { const c = l.split(','); return Object.fromEntries(gammel.map((k, i) => [k, c[i] ?? ''])); })
                      .filter(r => r.Beregnet !== beregnet);
    }
    for (const iso of datoer) rader.push({ Beregnet: beregnet, Dato: tilNo(iso), ...perDato[iso] });
    const nokkel = r => tilIso(r.Beregnet) + tilIso(r.Dato);
    rader.sort((a, b) => nokkel(a).localeCompare(nokkel(b)));
    fs.writeFileSync(fil, [kolonner.join(','), ...rader.map(r => kolonner.map(k => r[k] ?? '').join(','))].join('\n') + '\n');
    console.log(`Skrev ${fil} (${rader.length} rader)`);
}

lagre(UT_VANN, vann);
lagre(UT_IS, is);
