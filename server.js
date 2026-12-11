// =====================================================================
//  ASTA FANTASCHIFIDO 3.0 — server
//  Avvio: node server.js   (oppure doppio clic su AVVIA_ASTA.bat)
//  Variabili utili online: PIN_MASTER, UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN,
//  MAX_LEGHE (default 50), VAPID_PUBBLICA / VAPID_PRIVATA (facoltative)
// =====================================================================
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Server } = require('socket.io');
const { leggiListone } = require('./lib/xlsx');
const { qrSvg } = require('./lib/qr');
const { creaArchivio } = require('./lib/archivio');
const { creaLega } = require('./lib/lega');
const webpush = require('./lib/webpush');

const PORTA = parseInt(process.env.PORT, 10) || 3000;
const DIR_DATI = process.env.DIR_DATI || path.join(__dirname, 'dati');
const MAX_LEGHE = parseInt(process.env.MAX_LEGHE, 10) || 50;
const LEGA_PRINCIPALE = 'principale';
fs.mkdirSync(DIR_DATI, { recursive: true });

const archivio = creaArchivio(DIR_DATI);
const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 15e6, pingTimeout: 30000 });
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

let impostazioni = {};
const leghe = new Map();

// backup su file (solo in locale) ad ogni acquisto
function salvaBackupFile(id, motivo, S) {
    if (archivio.tipo !== 'file') return;
    try {
        const dir = path.join(DIR_DATI, 'backup', id); fs.mkdirSync(dir, { recursive: true });
        const t = new Date(), p = n => String(n).padStart(2, '0');
        fs.writeFileSync(path.join(dir, `stato_${t.getFullYear()}${p(t.getMonth() + 1)}${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}${p(t.getSeconds())}_${motivo}.json`), JSON.stringify(S));
        const tutti = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
        tutti.slice(0, Math.max(0, tutti.length - 40)).forEach(f => fs.unlinkSync(path.join(dir, f)));
    } catch (e) { console.error('Backup:', e.message); }
}
const push = (sub, dati) => impostazioni.vapid ? webpush.invia(sub, dati, impostazioni.vapid) : Promise.resolve({ ok: false });

function nuovaLega(id, salvato, pin) {
    const l = creaLega({ id, salvato, pin, io, archivio, push, salvaBackupFile });
    leghe.set(id, l);
    return l;
}
const codiceLega = () => { const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s; do { s = Array.from({ length: 5 }, () => c[crypto.randomInt(0, c.length)]).join(''); } while (leghe.has(s)); return s; };
const normId = v => { v = String(v || '').trim(); return !v || v.toLowerCase() === LEGA_PRINCIPALE ? LEGA_PRINCIPALE : v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); };

// ---------------------------------------------------------------------
//  HTTP
// ---------------------------------------------------------------------
app.get('/', (req, res) => res.redirect('/index.html'));
app.get('/master', (req, res) => res.redirect('/tabellone.html'));
app.get('/api/vapid', (req, res) => res.json({ chiave: impostazioni.vapid ? impostazioni.vapid.pubblica : null }));
app.get('/api/qr.svg', (req, res) => {
    try { res.type('image/svg+xml').send(qrSvg(String(req.query.u || '').slice(0, 250))); } catch (e) { res.status(400).send(e.message); }
});
function indirizziLan() {
    const out = [];
    for (const [nome, lista] of Object.entries(os.networkInterfaces())) for (const i of lista || []) {
        if ((i.family !== 'IPv4' && i.family !== 4) || i.internal) continue;
        out.push({ ip: i.address, nome, virtuale: /vmware|virtualbox|vbox|hyper-v|vethernet|docker|wsl|loopback|tailscale|zerotier/i.test(nome) });
    }
    const pr = ip => ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2;
    return out.sort((a, b) => (a.virtuale - b.virtuale) || (pr(a.ip) - pr(b.ip)));
}
app.get('/api/info', (req, res) => {
    const id = normId(req.query.lega);
    res.json({ porta: PORTA, online: archivio.tipo !== 'file' || !!process.env.RENDER, archivio: archivio.tipo, indirizzi: indirizziLan().map(i => ({ ...i, url: `http://${i.ip}:${PORTA}/smartphone.html?lega=${encodeURIComponent(id)}` })) });
});
app.get('/api/lega/:id', (req, res) => {
    const l = leghe.get(normId(req.params.id));
    if (!l) return res.status(404).json({ errore: 'Lega non trovata' });
    res.json({ id: l.id, nome: l.nome, squadre: l.nSquadre(), fase: l.S.fase });
});
let ultimeCreazioni = [];
app.post('/api/leghe', async (req, res) => {
    const nome = String((req.body && req.body.nome) || '').replace(/[<>"`\\]/g, '').trim().slice(0, 24);
    if (!nome) return res.status(400).json({ errore: 'Scrivi il nome della lega' });
    ultimeCreazioni = ultimeCreazioni.filter(t => Date.now() - t < 3600e3);
    if (ultimeCreazioni.length >= 20) return res.status(429).json({ errore: 'Troppe leghe create nell\'ultima ora, riprova più tardi' });
    if (leghe.size >= MAX_LEGHE) return res.status(403).json({ errore: 'Raggiunto il numero massimo di leghe su questo server' });
    const id = codiceLega();
    const l = nuovaLega(id, null, null);
    l.S.config.nomeLega = nome;
    // se il server ha un listone di default nella cartella, lo carica anche nella nuova lega
    try { const f = fs.readdirSync(__dirname).find(n => /^listone.*\.(xlsx|csv)$/i.test(n)); if (f) l.caricaListoneDaBuffer(fs.readFileSync(path.join(__dirname, f)), f); } catch (e) { }
    await archivio.salva(id, l.S).catch(() => { });
    ultimeCreazioni.push(Date.now());
    console.log(`🆕 Nuova lega ${id} "${nome}"`);
    res.json({ id, pin: l.pin, nome });
});

// ---------------------------------------------------------------------
//  SOCKET: ogni connessione appartiene a una lega (?lega=CODICE)
// ---------------------------------------------------------------------
function eLocale(socket) {
    const ind = (socket.handshake.address || '').replace('::ffff:', '');
    const h = socket.handshake.headers || {};
    const inoltrato = h['x-forwarded-for'] || h['x-real-ip'] || h['forwarded'] || h['cf-connecting-ip'];
    return (ind === '127.0.0.1' || ind === '::1') && !inoltrato;
}
io.on('connection', socket => {
    const id = normId(socket.handshake.query && socket.handshake.query.lega);
    const l = leghe.get(id);
    if (!l) { socket.emit('lega_inesistente', id); socket.disconnect(true); return; }
    l.collega(socket, eLocale(socket));
});

// ---------------------------------------------------------------------
//  AVVIO
// ---------------------------------------------------------------------
async function avvio() {
    impostazioni = (await archivio.carica('impostazioni').catch(() => null)) || {};
    // migrazione dalla versione 2 (dati/impostazioni.json con il PIN è già letto sopra in locale)
    if (!impostazioni.pin) impostazioni.pin = String(crypto.randomInt(1000, 10000));
    if (process.env.PIN_MASTER) impostazioni.pin = String(process.env.PIN_MASTER);
    if (process.env.VAPID_PUBBLICA && process.env.VAPID_PRIVATA) impostazioni.vapid = { pubblica: process.env.VAPID_PUBBLICA, privata: process.env.VAPID_PRIVATA };
    if (!impostazioni.vapid) impostazioni.vapid = webpush.generaChiaviVapid();
    await archivio.salva('impostazioni', impostazioni).catch(e => console.error('Impostazioni:', e.message));

    const ids = await archivio.elenco().catch(() => []);
    for (const id of ids) {
        const dati = await archivio.carica(id).catch(() => null);
        if (dati) nuovaLega(id, dati, id === LEGA_PRINCIPALE ? impostazioni.pin : null);
    }
    // migrazione: stato della versione 2 (dati/stato.json)
    if (!leghe.has(LEGA_PRINCIPALE)) {
        let vecchio = null;
        try { vecchio = JSON.parse(fs.readFileSync(path.join(DIR_DATI, 'stato.json'), 'utf8')); console.log('📦 Importato lo stato della versione precedente.'); } catch (e) { }
        nuovaLega(LEGA_PRINCIPALE, vecchio, impostazioni.pin);
    }
    const principale = leghe.get(LEGA_PRINCIPALE);
    if (!principale.S.listone.length && !principale.S.meta.listoneSvuotato) { // dopo "Svuota tutto" il listone non torna da solo
        try {
            const f = fs.readdirSync(__dirname).find(n => /^listone.*\.(xlsx|csv)$/i.test(n));
            if (f) { principale.caricaListoneDaBuffer(fs.readFileSync(path.join(__dirname, f)), f); console.log(`📊 Listone caricato da ${f} (${principale.S.listone.length} giocatori)`); }
        } catch (e) { console.log('⚠️  Listone automatico non caricato: ' + e.message); }
    }

    server.on('error', e => {
        if (e.code === 'EADDRINUSE') console.error(`\n❌ La porta ${PORTA} è già occupata: forse il server è già aperto in un'altra finestra.\n`);
        else console.error(e);
        process.exit(1);
    });
    server.listen(PORTA, () => {
        const lan = indirizziLan().filter(i => !i.virtuale);
        console.log('\n==============================================');
        console.log('   ⚽  ASTA ' + principale.nome.toUpperCase() + '  —  versione 3.0');
        console.log('==============================================');
        console.log(`  🖥️  Tabellone (su questo PC):  http://localhost:${PORTA}/tabellone.html`);
        lan.forEach(i => console.log(`  📱 Smartphone (stessa Wi-Fi):  http://${i.ip}:${PORTA}/smartphone.html`));
        console.log(`  🔑 PIN Master: ${principale.pin}`);
        console.log(`  💾 Salvataggi: ${archivio.tipo === 'upstash' ? 'database Upstash' : 'cartella dati'} · leghe: ${leghe.size}`);
        console.log('  (per chiudere: CTRL+C — lo stato viene salvato in automatico)');
        console.log('==============================================\n');
    });
}
['SIGINT', 'SIGTERM'].forEach(sig => process.on(sig, () => { leghe.forEach(l => l.salvaOra()); setTimeout(() => { console.log('\n💾 Stato salvato. Ciao!'); process.exit(0); }, archivio.tipo === 'file' ? 50 : 1500); }));
avvio().catch(e => { console.error('Avvio fallito:', e); process.exit(1); });
