// Lettura e scrittura di file Excel (.xlsx) SENZA librerie esterne.
// Un .xlsx è uno zip di file XML: qui c'è un mini-lettore/scrittore zip basato su zlib (incluso in Node).
const zlib = require('zlib');

// ---------- CRC32 (serve per scrivere lo zip) ----------
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();
function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

// ---------- ZIP: lettura ----------
function leggiZip(buf) {
    // trova "End of central directory"
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('File non valido (non è un .xlsx)');
    const n = buf.readUInt16LE(eocd + 10);
    let p = buf.readUInt32LE(eocd + 16);
    const files = {};
    for (let i = 0; i < n; i++) {
        if (buf.readUInt32LE(p) !== 0x02014b50) break;
        const metodo = buf.readUInt16LE(p + 10);
        const compSize = buf.readUInt32LE(p + 20);
        const nameLen = buf.readUInt16LE(p + 28);
        const extraLen = buf.readUInt16LE(p + 30);
        const commLen = buf.readUInt16LE(p + 32);
        const locOff = buf.readUInt32LE(p + 42);
        const nome = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
        const lNameLen = buf.readUInt16LE(locOff + 26);
        const lExtraLen = buf.readUInt16LE(locOff + 28);
        const start = locOff + 30 + lNameLen + lExtraLen;
        const dati = buf.slice(start, start + compSize);
        files[nome] = metodo === 8 ? zlib.inflateRawSync(dati) : dati;
        p += 46 + nameLen + extraLen + commLen;
    }
    return files;
}

// ---------- ZIP: scrittura (senza compressione, semplice e compatibile) ----------
function scriviZip(voci) { // voci: [{nome, dati: Buffer}]
    const locali = [], centrali = [];
    let offset = 0;
    for (const v of voci) {
        const nome = Buffer.from(v.nome, 'utf8');
        const dati = Buffer.isBuffer(v.dati) ? v.dati : Buffer.from(v.dati, 'utf8');
        const crc = crc32(dati);
        const loc = Buffer.alloc(30);
        loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(0x0800, 6);
        loc.writeUInt16LE(0, 8); loc.writeUInt16LE(0, 10); loc.writeUInt16LE(0x21, 12);
        loc.writeUInt32LE(crc, 14); loc.writeUInt32LE(dati.length, 18); loc.writeUInt32LE(dati.length, 22);
        loc.writeUInt16LE(nome.length, 26); loc.writeUInt16LE(0, 28);
        locali.push(loc, nome, dati);
        const cen = Buffer.alloc(46);
        cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
        cen.writeUInt16LE(0, 10); cen.writeUInt16LE(0, 12); cen.writeUInt16LE(0x21, 14);
        cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(dati.length, 20); cen.writeUInt32LE(dati.length, 24);
        cen.writeUInt16LE(nome.length, 28); cen.writeUInt32LE(offset, 42);
        centrali.push(cen, nome);
        offset += 30 + nome.length + dati.length;
    }
    const cenBuf = Buffer.concat(centrali);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(voci.length, 8); end.writeUInt16LE(voci.length, 10);
    end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locali, cenBuf, end]);
}

// ---------- XML helpers ----------
function decodeXml(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&amp;/g, '&');
}
function encodeXml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}
function testoDa(xml) { // concatena tutti i <t>...</t>
    let out = '';
    const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t\s*\/>/g; let m;
    while ((m = re.exec(xml))) out += m[1] ? decodeXml(m[1]) : '';
    return out;
}
function colIndex(ref) { // "AB12" -> 27
    const lettere = ref.match(/^[A-Z]+/)[0];
    let n = 0;
    for (const ch of lettere) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
}

// Legge il PRIMO foglio e restituisce un array di righe (array di valori)
function leggiXlsxRighe(buf) {
    const f = leggiZip(buf);
    const shared = [];
    if (f['xl/sharedStrings.xml']) {
        const xml = f['xl/sharedStrings.xml'].toString('utf8');
        const re = /<si>([\s\S]*?)<\/si>/g; let m;
        while ((m = re.exec(xml))) shared.push(testoDa(m[1]));
    }
    // individua il primo foglio dal workbook
    let percorso = 'xl/worksheets/sheet1.xml';
    try {
        const wb = f['xl/workbook.xml'].toString('utf8');
        const rels = f['xl/_rels/workbook.xml.rels'].toString('utf8');
        const rid = (wb.match(/<sheet\b[^>]*r:id="([^"]+)"/) || [])[1];
        if (rid) {
            const rel = rels.match(new RegExp('<Relationship\\b[^>]*Id="' + rid + '"[^>]*>')) ;
            const target = rel && (rel[0].match(/Target="([^"]+)"/) || [])[1];
            if (target) percorso = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
        }
    } catch (e) { /* usa default */ }
    if (!f[percorso]) percorso = Object.keys(f).find(k => /^xl\/worksheets\/.*\.xml$/.test(k));
    const xml = f[percorso].toString('utf8');
    const righe = [];
    const reRow = /<row\b[^>]*>([\s\S]*?)<\/row>/g; let r;
    while ((r = reRow.exec(xml))) {
        const riga = [];
        const reC = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g; let c;
        let auto = 0;
        while ((c = reC.exec(r[1]))) {
            const attr = c[1], body = c[2] || '';
            const ref = (attr.match(/\br="([A-Z]+\d+)"/) || [])[1];
            const idx = ref ? colIndex(ref) : auto;
            auto = idx + 1;
            const tipo = (attr.match(/\bt="([^"]+)"/) || [])[1];
            const v = (body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/) || [])[1]; // anche <v xml:space="preserve">

            let val = null;
            if (tipo === 's') val = shared[+v];
            else if (tipo === 'inlineStr') val = testoDa(body);
            else if (tipo === 'str' || tipo === 'e') val = v != null ? decodeXml(v) : null;
            else if (tipo === 'b') val = v === '1';
            else if (v != null) { const num = Number(v); val = isNaN(num) ? decodeXml(v) : num; }
            riga[idx] = val;
        }
        righe.push(riga);
    }
    return righe;
}

function leggiCsvRighe(testo) {
    const prima = testo.split(/\r?\n/)[0] || '';
    const sep = (prima.match(/;/g) || []).length > (prima.match(/,/g) || []).length ? ';' : ',';
    const righe = []; let riga = [], campo = '', virg = false;
    for (let i = 0; i < testo.length; i++) {
        const ch = testo[i];
        if (virg) {
            if (ch === '"' && testo[i + 1] === '"') { campo += '"'; i++; }
            else if (ch === '"') virg = false; else campo += ch;
        } else if (ch === '"') virg = true;
        else if (ch === sep) { riga.push(campo); campo = ''; }
        else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && testo[i + 1] === '\n') i++;
            riga.push(campo); righe.push(riga); riga = []; campo = '';
        } else campo += ch;
    }
    if (campo || riga.length) { riga.push(campo); righe.push(riga); }
    return righe.map(r => r.map(x => { const t = x.trim(); return t !== '' && !isNaN(Number(t.replace(',', '.'))) ? Number(t.replace(',', '.')) : t; }));
}

// Converte righe grezze in listone pulito (formato Fantacalcio.it e simili)
function righeInListone(righe) {
    const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/[àá]/g, 'a').replace(/\s+/g, ' ');
    let hIdx = righe.findIndex(r => r && r.some(c => norm(c) === 'nome'));
    if (hIdx < 0) throw new Error('Non trovo la colonna "Nome" nel file');
    const header = righe[hIdx].map(norm);
    const col = (...nomi) => { for (const n of nomi) { const i = header.indexOf(n); if (i >= 0) return i; } return -1; };
    const cId = col('id', 'cod', 'codice'), cR = col('r', 'ruolo'), cNome = col('nome', 'calciatore'),
        cSq = col('squadra', 'sq'), cQa = col('qt.a', 'quotazione', 'qa', 'qt a', 'qt.a.'), cQi = col('qt.i', 'qi'),
        cFvm = col('fvm', 'fvm m'), cTit = col('titolarita', 'tit', 'titolarità'), cRm = col('rm');
    const visti = new Set(); const out = [];
    let idFinto = 900000;
    for (const r of righe.slice(hIdx + 1)) {
        if (!r || r[cNome] == null || String(r[cNome]).trim() === '') continue;
        let ruolo = String(r[cR] == null ? '' : r[cR]).trim().toUpperCase().charAt(0);
        if (ruolo === 'G') ruolo = 'P';
        if (!['P', 'D', 'C', 'A'].includes(ruolo)) continue;
        let id = cId >= 0 && r[cId] != null && r[cId] !== '' ? String(r[cId]).trim() : null;
        if (!id || visti.has(id)) id = String(idFinto++);
        visti.add(id);
        const num = (v, d) => { const n = Number(v); return isNaN(n) || v === '' || v == null ? d : n; };
        out.push({
            Id: id,
            Nome: String(r[cNome]).trim(),
            Ruolo: ruolo,
            RuoloMantra: cRm >= 0 && r[cRm] ? String(r[cRm]) : '',
            Squadra: cSq >= 0 && r[cSq] ? String(r[cSq]).trim() : '-',
            Quotazione: Math.max(1, Math.round(num(r[cQa], 1))),
            QuotazioneIniziale: cQi >= 0 ? num(r[cQi], null) : null,
            FVM: cFvm >= 0 ? num(r[cFvm], null) : null,
            Titolarita: cTit >= 0 ? num(r[cTit], null) : null
        });
    }
    if (!out.length) throw new Error('Nessun giocatore valido trovato nel file');
    return out;
}

function leggiRighe(buf, nomeFile = '') {
    const isZip = buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
    if (isZip) return leggiXlsxRighe(buf);
    if (/\.xls$/i.test(nomeFile)) throw new Error('Il vecchio formato .xls non è supportato: salvalo come .xlsx o .csv');
    let testo = buf.toString('utf8');
    if (testo.charCodeAt(0) === 0xFEFF) testo = testo.slice(1);
    return leggiCsvRighe(testo);
}

function leggiListone(buf, nomeFile = '') {
    return righeInListone(leggiRighe(buf, nomeFile));
}

// Rose "affiancate" (export tipo Leghe Fantacalcio): nella riga d'intestazione ogni squadra ha
// la colonna col suo nome seguita da una colonna "costo"; sotto, un giocatore per riga
// (portieri, difensori, centrocampisti, attaccanti) e alla fine una riga "totale".
// Restituisce [{ nome, giocatori: [{ nome, costo }] }] nell'ordine del file.
function leggiRose(buf, nomeFile = '') {
    const righe = leggiRighe(buf, nomeFile);
    const norm = s => String(s == null ? '' : s).trim().toLowerCase();
    const eCosto = s => ['costo', 'prezzo', 'crediti', 'cr'].includes(norm(s));
    const hIdx = righe.findIndex(r => r && r.some(eCosto));
    if (hIdx < 0) throw new Error('Non trovo l\'intestazione delle rose (una colonna "costo" accanto al nome di ogni squadra)');
    const header = righe[hIdx];
    const squadre = [];
    for (let c = 0; c < header.length - 1; c++) {
        if (!eCosto(header[c + 1]) || eCosto(header[c])) continue;
        squadre.push({ col: c, nome: String(header[c] == null ? '' : header[c]).trim() || `Squadra ${squadre.length + 1}`, giocatori: [] });
    }
    if (!squadre.length) throw new Error('Nessuna squadra trovata nell\'intestazione');
    for (const sq of squadre) {
        for (const r of righe.slice(hIdx + 1)) {
            const nome = r && r[sq.col] != null ? String(r[sq.col]).trim() : '';
            if (/^tot(ale)?$/i.test(nome)) break;
            if (!nome) continue;
            const costo = Number(r[sq.col + 1]);
            sq.giocatori.push({ nome, costo: Number.isFinite(costo) ? Math.max(0, Math.round(costo)) : 0 });
        }
        delete sq.col;
    }
    return squadre.filter(s => s.giocatori.length);
}

// ---------- Scrittura xlsx ----------
function nomeColonna(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
function foglioXml(righe, larghezze) {
    let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
    if (larghezze && larghezze.length) x += '<cols>' + larghezze.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>';
    x += '<sheetData>';
    righe.forEach((r, ri) => {
        x += `<row r="${ri + 1}">`;
        r.forEach((v, ci) => {
            if (v == null || v === '') return;
            const ref = nomeColonna(ci) + (ri + 1);
            const stile = ri === 0 ? ' s="1"' : '';
            if (typeof v === 'number' && isFinite(v)) x += `<c r="${ref}"${stile}><v>${v}</v></c>`;
            else x += `<c r="${ref}" t="inlineStr"${stile}><is><t xml:space="preserve">${encodeXml(v)}</t></is></c>`;
        });
        x += '</row>';
    });
    return x + '</sheetData></worksheet>';
}
function nomeFoglioValido(n, usati) {
    let s = String(n).replace(/[\\\/\?\*\[\]:]/g, ' ').slice(0, 31).trim() || 'Foglio';
    let base = s, k = 2;
    while (usati.has(s.toLowerCase())) s = base.slice(0, 28) + ' ' + (k++);
    usati.add(s.toLowerCase());
    return s;
}
// fogli: [{nome, righe: [[...]], larghezze?}]
function scriviXlsx(fogli) {
    const usati = new Set();
    fogli = fogli.map(f => ({ ...f, nome: nomeFoglioValido(f.nome, usati) }));
    const voci = [];
    voci.push({ nome: '[Content_Types].xml', dati: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + fogli.map((f, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>' });
    voci.push({ nome: '_rels/.rels', dati: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' });
    voci.push({ nome: 'xl/workbook.xml', dati: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + fogli.map((f, i) => `<sheet name="${encodeXml(f.nome)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>' });
    voci.push({ nome: 'xl/_rels/workbook.xml.rels', dati: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + fogli.map((f, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + `<Relationship Id="rId${fogli.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` });
    voci.push({ nome: 'xl/styles.xml', dati: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>' });
    fogli.forEach((f, i) => voci.push({ nome: `xl/worksheets/sheet${i + 1}.xml`, dati: foglioXml(f.righe, f.larghezze) }));
    return scriviZip(voci);
}

module.exports = { leggiListone, leggiRose, scriviXlsx, leggiXlsxRighe };
