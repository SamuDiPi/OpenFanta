// =====================================================================
//  LOGICA DI UNA LEGA (ogni lega è un'istanza indipendente)
// =====================================================================
const crypto = require('crypto');
const { leggiListone, leggiRose, scriviXlsx } = require('./xlsx');

const RUOLI = ['P', 'D', 'C', 'A'];
const NOMI_RUOLI = { P: 'Portieri', D: 'Difensori', C: 'Centrocampisti', A: 'Attaccanti' };
const EMOJI_REAZIONI = ['🔥', '😂', '💸', '🤡', '😱', '👏', '🤑', '💀', '🍺', '🐐', '🙈', '⚽'];
const STEMMI = ['⚽', '🦁', '🐺', '🦅', '🐉', '🦈', '🐂', '🦊', '🐗', '🦄', '👑', '⚡', '🔥', '💀', '🍕', '🍺', '🚀', '🏴‍☠️', '🎩', '🐐', '🌋', '💎', '🛡️', '🐍'];
const NOMI_BOT = ['Bot Sacchi', 'Bot Trapattoni', 'Bot Zeman', 'Bot Mazzone', 'Bot Ancelotti', 'Bot Capello', 'Bot Lippi', 'Bot Liedholm', 'Bot Bagnoli', 'Bot Spalletti'];

const CONFIG_DEFAULT = {
    nomeLega: 'FantaSchifido',
    stagione: (() => { const d = new Date(); const y = d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1; return `${y}/${String(y + 1).slice(2)}`; })(),
    crediti: 500,
    limiti: { P: 3, D: 8, C: 8, A: 6 },
    tipoAsta: 'turni',          // turni | libero | busta
    timer: 60,                  // secondi per rilanciare (a turni)
    timerOffline: 15,           // secondi se chi deve rilanciare è offline
    timerLibero: 15,            // rilancio libero: secondi dall'ultima offerta
    timerBusta: 40,             // busta chiusa: tempo per consegnare
    chiamataLibera: false,      // chiamare qualsiasi ruolo anche nell'asta estiva
    mantra: false,
    baseDaQuotazione: true,
    terzoPortiere: true,
    confermaAutomatica: false,
    secondiConfermaAuto: 5,
    maxStessaSquadra: 0,        // max giocatori della stessa squadra di Serie A (0 = nessun limite)
    tettoReparto: { P: 0, D: 0, C: 0, A: 0 }, // max crediti spendibili per reparto (0 = nessun limite)
    scambiAttivi: true,
    scambiApprovazione: false,
    reazioni: true,
    codiceAccesso: false        // true = per entrare in una squadra esistente serve il codice segreto
};

function statoVuoto(listone = []) {
    return {
        versione: 3, config: JSON.parse(JSON.stringify(CONFIG_DEFAULT)),
        modalita: 'classica', fase: 'setup', faseRuolo: 'P', listone, squadre: {}, ordine: [],
        indiceTurno: -1, passiDiFila: 0, riparazione: null, asta: null, inPausa: false,
        log: [], flash: null, contatoreFlash: 0, storico: [], scambi: [], contatoreScambi: 0,
        archivio: [], albo: {}
    };
}

const pulisciNome = n => String(n || '').replace(/[<>"`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
const intero = v => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : NaN; };
const ora = () => new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: process.env.TZ || 'Europe/Rome' });
const caso = (a, b) => a + Math.random() * (b - a);

function creaLega({ id, salvato, pin, io, archivio, push, salvaBackupFile }) {
    let S = statoVuoto();
    if (salvato && salvato.versione >= 2) {
        S = { ...statoVuoto(), ...salvato, config: { ...CONFIG_DEFAULT, ...salvato.config, tettoReparto: { ...CONFIG_DEFAULT.tettoReparto, ...(salvato.config || {}).tettoReparto } } };
        S.versione = 3; S.scambi = S.scambi || []; S.archivio = S.archivio || []; S.albo = S.albo || {};
        if (S.asta && !S.asta.conclusa) { S.inPausa = true; S.asta.residuoPausa = S.asta.residuoPausa || 30000; S.asta.scadenza = null; }
    }
    S.meta = { ...(S.meta || {}), id, pin: (S.meta && S.meta.pin) || pin || String(crypto.randomInt(1000, 10000)), creataIl: (S.meta && S.meta.creataIl) || Date.now() };
    if (pin && id === 'principale') S.meta.pin = pin;

    const stanza = () => io.to('L:' + id);
    const stanzaMaster = () => io.to('M:' + id);
    const socketsLega = () => [...io.sockets.sockets.values()].filter(s => s.legaId === id);
    const online = {}; // nome -> connessioni

    // ---------------- salvataggio ----------------
    let timerSalva = null, ultimoUso = Date.now();
    const daSalvare = () => {
        const copia = { ...S };
        if (copia.asta && !copia.asta.conclusa) copia.asta = { ...copia.asta, residuoPausa: S.inPausa ? S.asta.residuoPausa : Math.max(1000, (S.asta.scadenza || 0) - Date.now()) };
        return copia;
    };
    function salvaPresto() {
        ultimoUso = Date.now();
        if (timerSalva) return;
        timerSalva = setTimeout(() => { timerSalva = null; archivio.salva(id, daSalvare()).catch(e => console.error('Salvataggio', id, e.message)); }, archivio.ritardoSalvataggio);
    }
    function salvaOra() { clearTimeout(timerSalva); timerSalva = null; archivio.salvaSubito(id, daSalvare()); }
    const backup = motivo => salvaBackupFile && salvaBackupFile(id, motivo, S);

    let istantanee = [];
    function istantanea(etichetta) {
        const { listone, ...resto } = S;
        istantanee.push({ etichetta, dati: JSON.stringify(resto) });
        if (istantanee.length > 20) istantanee.shift();
    }

    // ---------------- utilità ----------------
    let cacheIdx = null, cacheRef = null;
    function trovaGiocatore(gid) {
        if (cacheRef !== S.listone) { cacheIdx = new Map(S.listone.map(g => [String(g.Id), g])); cacheRef = S.listone; }
        return cacheIdx.get(String(gid));
    }
    function proprietario(gid) { gid = String(gid); for (const n in S.squadre) if (S.squadre[n].acquisti.some(a => String(a.id) === gid)) return n; return null; }
    const slotUsati = (sq, r) => sq.acquisti.filter(a => a.ruolo === r).length;
    const slotLiberiRuolo = (sq, r) => Math.max(0, S.config.limiti[r] - slotUsati(sq, r));
    const slotLiberiTot = sq => RUOLI.reduce((s, r) => s + slotLiberiRuolo(sq, r), 0);
    const spesoRuolo = (sq, r) => sq.acquisti.filter(a => a.ruolo === r).reduce((s, a) => s + (a.costo || 0), 0);
    function maxPuntata(sq, ruolo) {
        const liberi = slotLiberiTot(sq);
        if (liberi <= 0) return 0;
        let m = Math.max(0, sq.crediti - (liberi - 1));
        const tetto = ruolo && S.config.tettoReparto[ruolo];
        if (tetto) m = Math.min(m, Math.max(0, tetto - spesoRuolo(sq, ruolo)));
        return m;
    }
    function quantiDellaSquadra(sq, squadraA) {
        return sq.acquisti.filter(a => { const g = trovaGiocatore(a.id); return (g ? g.Squadra : a.squadra) === squadraA; }).length;
    }
    function puoPrendere(sq, g) { // può avere questo giocatore in rosa?
        if (!sq || sq.ritirato) return false;
        if (slotLiberiRuolo(sq, g.Ruolo) < 1) return false;
        if (S.config.maxStessaSquadra && g.Squadra !== '-' && quantiDellaSquadra(sq, g.Squadra) >= S.config.maxStessaSquadra) return false;
        return maxPuntata(sq, g.Ruolo) >= 1;
    }
    // riparazione "per reparto": per ogni ruolo P→D→C→A prima gli svincoli, poi chiama solo chi ha il reparto incompleto
    const perReparto = () => S.modalita === 'riparazione' && !!(S.riparazione && S.riparazione.perReparto);
    const chiamataLibera = () => S.modalita === 'riparazione' ? !perReparto() : S.config.chiamataLibera;
    function puoChiamare(nome) {
        const sq = S.squadre[nome];
        if (!sq || sq.ritirato) return false;
        if (!chiamataLibera()) return slotLiberiRuolo(sq, S.faseRuolo) > 0 && maxPuntata(sq, S.faseRuolo) >= 1;
        return RUOLI.some(r => slotLiberiRuolo(sq, r) > 0 && maxPuntata(sq, r) >= 1);
    }
    const turnoDi = () => (S.fase === 'chiamata' && S.indiceTurno >= 0) ? S.ordine[S.indiceTurno] || null : null;
    const eOnline = nome => (S.squadre[nome] && S.squadre[nome].bot) || (online[nome] || 0) > 0;
    function log(msg, tipo = 'info') { S.log.unshift({ t: ora(), msg, tipo }); if (S.log.length > 250) S.log.length = 250; }
    function flash(dati) { S.flash = { id: ++S.contatoreFlash, ...dati }; }

    function consiglio(g) {
        const C = S.config.crediti;
        let stima = g.FVM != null ? Math.round(g.FVM * C / 1000) : Math.round((g.Quotazione || 1) * ({ P: 1.3, D: 1.4, C: 1.6, A: 1.8 }[g.Ruolo] || 1.5) * C / 500);
        stima = Math.max(stima, 1);
        const tit = g.Titolarita;
        let nota;
        if (tit != null && tit < 40) nota = 'Titolarità bassa: rischio panchina, non svenarti.';
        else if (tit != null && tit >= 85) nota = 'Titolare fisso: affidabile ogni giornata.';
        else nota = { P: 'Valuta il blocco portieri della stessa squadra.', D: 'Utile per il modificatore difesa.', C: 'Bonus da assist e gol: buon rapporto qualità/prezzo.', A: 'Reparto che decide le partite: qui si spende.' }[g.Ruolo];
        return { stima, min: Math.max(1, Math.round(stima * 0.8)), max: Math.max(1, Math.round(stima * 1.2)), nota, fonte: g.FVM != null ? 'FVM' : 'Quotazione' };
    }

    // ---------------- stato pubblico ----------------
    function squadraPubblica(sq) {
        const slot = {}; RUOLI.forEach(r => slot[r] = slotUsati(sq, r));
        const maxR = {}; RUOLI.forEach(r => maxR[r] = slotLiberiRuolo(sq, r) ? maxPuntata(sq, r) : 0);
        return {
            nomeSquadra: sq.nomeSquadra, crediti: sq.crediti, online: eOnline(sq.nomeSquadra), bot: !!sq.bot,
            colore: sq.colore || null, stemma: sq.stemma || null,
            slot, slotLiberi: slotLiberiTot(sq), maxPuntata: maxPuntata(sq), maxPerRuolo: maxR,
            spesi: sq.acquisti.reduce((s, a) => s + (a.costo || 0), 0),
            acquisti: sq.acquisti.map(a => { const g = trovaGiocatore(a.id); return { ...a, squadra: g ? g.Squadra : (a.squadra || '?'), quotazione: g ? g.Quotazione : null, fvm: g ? g.FVM : null, rm: g ? g.RuoloMantra : '', fuoriLista: !g }; }),
            ritirato: !!sq.ritirato, svincoli: sq.svincoli || [], svincoliConfermati: !!sq.svincoliConfermati, svincolatiRip: sq.svincolatiRip || 0,
            propostaTerzoP: sq.propostaTerzoP || null, notifiche: (sq.push || []).length > 0
        };
    }
    function astaPubblica() {
        const a = S.asta; if (!a) return null;
        return {
            tipo: a.tipo, giocatore: trovaGiocatore(a.giocatoreId) || null, consiglio: a.consiglio,
            chiamante: a.chiamante, offerta: a.offerta, vincente: a.vincente, turnoDi: a.turnoDi,
            scadenza: a.scadenza, residuoPausa: a.residuoPausa, durata: a.durata, conclusa: a.conclusa, autoConfermaAlle: a.autoConfermaAlle || null,
            offerte: a.offerte.slice(-12), partecipanti: a.partecipanti,
            consegnate: a.tipo === 'busta' ? Object.keys(a.buste || {}) : null,
            rivelate: a.conclusa ? a.rivelate || null : null
        };
    }
    function pubblico() {
        return {
            now: Date.now(), lega: id, config: S.config, modalita: S.modalita, fase: S.fase, faseRuolo: S.faseRuolo,
            chiamataLibera: chiamataLibera(), turnoDi: turnoDi(), ordine: S.ordine, passiDiFila: S.passiDiFila,
            squadre: S.ordine.map(n => S.squadre[n]).filter(Boolean).map(squadraPubblica),
            asta: astaPubblica(), inPausa: S.inPausa, riparazione: S.riparazione,
            log: S.log.slice(0, 80), flash: S.flash, listoneCaricato: S.listone.length,
            annulla: istantanee.length ? istantanee[istantanee.length - 1].etichetta : null,
            scambi: S.scambi.slice(-25), archivio: S.archivio, albo: S.albo, resetIl: S.meta.resetIl || 0
        };
    }
    let emissionePendente = false, timerBackupMaster = null;
    function aggiorna() {
        salvaPresto();
        if (!timerBackupMaster) timerBackupMaster = setTimeout(() => { timerBackupMaster = null; const { listone, ...resto } = S; stanzaMaster().emit('backup_auto', { ...resto, salvatoIl: Date.now() }); }, 1500);
        if (emissionePendente) return;
        emissionePendente = true;
        setImmediate(() => {
            emissionePendente = false;
            stanza().emit('stato', pubblico());
            stanzaMaster().emit('codici', Object.fromEntries(Object.values(S.squadre).map(s => [s.nomeSquadra, s.codice])));
            pianificaBot();
            notificheTurno();
        });
    }
    const inviaListone = dest => (dest || stanza()).emit('listone', S.listone);

    // ---------------- notifiche push ----------------
    const ultimaNotifica = {};
    function visibile(nome) { return socketsLega().some(s => s.nomeSquadra === nome && s.visibile !== false); }
    function notifica(nome, titolo, corpo, tag) {
        const sq = S.squadre[nome];
        if (!sq || sq.bot || !(sq.push || []).length || !push) return;
        if (visibile(nome)) return; // ha l'app aperta davanti: niente notifica
        const chiave = nome + tag;
        if (ultimaNotifica[chiave] && Date.now() - ultimaNotifica[chiave] < 4000) return;
        ultimaNotifica[chiave] = Date.now();
        const dati = { titolo, corpo, tag, url: `/smartphone.html?lega=${encodeURIComponent(id)}` };
        sq.push.forEach(sub => push(sub, dati).then(r => { if (r && r.scaduto) { sq.push = sq.push.filter(x => x.endpoint !== sub.endpoint); salvaPresto(); } }));
    }
    let ultimoTurnoNotificato = null;
    function notificheTurno() {
        if (S.inPausa) return;
        const a = S.asta; let chiave = null;
        if (S.fase === 'chiamata' && turnoDi()) chiave = 'c:' + turnoDi() + ':' + S.storico.length;
        else if (a && !a.conclusa && a.tipo === 'turni' && a.turnoDi) chiave = 'r:' + a.turnoDi + ':' + a.offerta;
        else if (a && !a.conclusa && a.tipo !== 'turni') chiave = 'n:' + a.giocatoreId;
        if (!chiave || chiave === ultimoTurnoNotificato) return;
        ultimoTurnoNotificato = chiave;
        const g = a && trovaGiocatore(a.giocatoreId);
        if (chiave[0] === 'c') notifica(turnoDi(), '🎙️ Tocca a te!', chiamataLibera() ? 'È il tuo turno di chiamata' : `Chiama un ${{ P: 'portiere', D: 'difensore', C: 'centrocampista', A: 'attaccante' }[S.faseRuolo]}`, 'turno');
        else if (chiave[0] === 'r') notifica(a.turnoDi, '💰 Tocca a te rilanciare', `${g ? g.Nome : ''}: offerta ${a.offerta} di ${a.vincente}`, 'turno');
        else Object.entries(a.partecipanti).forEach(([n, st]) => { if (st === 'attivo' && n !== a.chiamante) notifica(n, a.tipo === 'busta' ? '✉️ Busta chiusa!' : '⚡ Asta aperta!', `${g ? g.Nome : ''} — base ${a.offerta}. Fai la tua offerta!`, 'turno'); });
    }

    // ---------------- turni di chiamata ----------------
    function passaTurno() {
        if (!S.ordine.length) return;
        const n = S.ordine.length;
        for (let k = 1; k <= n; k++) {
            const i = (S.indiceTurno + k + n) % n;
            if (puoChiamare(S.ordine[i])) { S.indiceTurno = i; S.fase = 'chiamata'; return; }
        }
        if (perReparto()) return prossimoReparto();
        if (!chiamataLibera()) {
            const idx = RUOLI.indexOf(S.faseRuolo);
            if (idx < RUOLI.length - 1) {
                S.faseRuolo = RUOLI[idx + 1];
                log(`➡️ Si passa ai ${NOMI_RUOLI[S.faseRuolo]}!`, 'fase');
                flash({ tipo: 'fase', msg: `Si passa ai ${NOMI_RUOLI[S.faseRuolo]}`, ruolo: S.faseRuolo });
                S.indiceTurno = -1;
                return passaTurno();
            }
        }
        concludiAsta();
    }
    function verificaTurno() { if (S.fase === 'chiamata' && !puoChiamare(turnoDi())) { S.indiceTurno = Math.max(-1, S.indiceTurno - 1); passaTurno(); } }
    function concludiAsta() {
        S.fase = 'fine'; S.indiceTurno = -1;
        log(S.modalita === 'riparazione' ? '🏁 ASTA DI RIPARAZIONE CONCLUSA!' : '🏁 ASTA CONCLUSA! Andate in pace.', 'fase');
        flash({ tipo: 'fine', msg: 'Asta conclusa!' });
        registraStagione();
        backup('fine');
    }

    // ---------------- archivio stagioni ----------------
    function registraStagione() {
        const squadre = S.ordine.map(n => S.squadre[n]).filter(Boolean);
        const tutti = squadre.flatMap(sq => sq.acquisti.map(a => ({ squadra: sq.nomeSquadra, nome: a.nome, ruolo: a.ruolo, costo: a.costo })));
        const voce = {
            chiave: S.config.stagione + '|' + S.modalita, stagione: S.config.stagione, modalita: S.modalita, data: Date.now(),
            squadre: squadre.map(sq => ({ nome: sq.nomeSquadra, spesi: sq.acquisti.reduce((s, a) => s + (a.costo || 0), 0), crediti: sq.crediti, giocatori: sq.acquisti.length })),
            top: tutti.sort((a, b) => b.costo - a.costo).slice(0, 10)
        };
        S.archivio = S.archivio.filter(v => v.chiave !== voce.chiave);
        S.archivio.push(voce);
        S.archivio.sort((a, b) => a.data - b.data);
    }

    // ---------------- asta sul giocatore ----------------
    let timeoutTurno = null, timeoutAuto = null;
    function fermaTimer() { clearTimeout(timeoutTurno); clearTimeout(timeoutAuto); timeoutTurno = timeoutAuto = null; }
    function avviaTimer(ms) {
        clearTimeout(timeoutTurno);
        const a = S.asta; a.durata = ms;
        if (S.inPausa) { a.residuoPausa = ms; a.scadenza = null; return; }
        a.scadenza = Date.now() + ms; a.residuoPausa = null;
        timeoutTurno = setTimeout(scadenzaTimer, ms);
    }
    function scadenzaTimer() {
        const a = S.asta;
        if (!a || a.conclusa || S.inPausa) return;
        if (a.tipo === 'turni') {
            if (!a.turnoDi) return;
            a.partecipanti[a.turnoDi] = 'lasciato';
            log(`⏱️ Tempo scaduto per ${a.turnoDi}: lascia.`, 'timer');
            passaTurnoAsta();
        } else if (a.tipo === 'libero') {
            log('⏱️ Tempo scaduto: nessun altro rilancio.', 'timer');
            chiudiAsta();
        } else if (a.tipo === 'busta') {
            log('⏱️ Tempo scaduto: si aprono le buste!', 'timer');
            apriBuste();
        }
        aggiorna();
    }
    const altriAttivi = a => Object.entries(a.partecipanti).filter(([n, st]) => st === 'attivo' && n !== a.vincente);
    function aggiornaSenzaCrediti(a, g) {
        for (const [n, st] of Object.entries(a.partecipanti)) {
            if (st !== 'attivo' || n === a.vincente) continue;
            if (maxPuntata(S.squadre[n], g.Ruolo) <= a.offerta) { a.partecipanti[n] = 'senza_crediti'; }
        }
    }
    function passaTurnoAsta() {
        const a = S.asta, n = S.ordine.length, g = trovaGiocatore(a.giocatoreId);
        for (let k = 1; k <= n; k++) {
            if (!altriAttivi(a).length) break;
            const i = (a.idxTurno + k) % n; const nome = S.ordine[i];
            if (nome === a.vincente || a.partecipanti[nome] !== 'attivo') continue;
            const sq = S.squadre[nome];
            if (!sq || maxPuntata(sq, g.Ruolo) <= a.offerta) { a.partecipanti[nome] = 'senza_crediti'; log(`💸 ${nome} non ha crediti per rilanciare: fuori.`); continue; }
            a.turnoDi = nome; a.idxTurno = i;
            avviaTimer((eOnline(nome) ? S.config.timer : Math.min(S.config.timer, S.config.timerOffline)) * 1000);
            return;
        }
        chiudiAsta();
    }
    function chiudiAsta() {
        const a = S.asta;
        fermaTimer();
        a.turnoDi = null; a.conclusa = true; a.scadenza = null;
        const g = trovaGiocatore(a.giocatoreId);
        log(`🔨 ${g ? g.Nome : 'Giocatore'}: vince ${a.vincente} a ${a.offerta}.`, 'conclusa');
        programmaConfermaAuto();
    }
    function apriBuste() {
        const a = S.asta;
        const ordineDa = S.ordine.indexOf(a.chiamante);
        const prio = nome => (S.ordine.indexOf(nome) - ordineDa + S.ordine.length) % S.ordine.length; // a parità vince chi viene prima dal chiamante
        const buste = Object.entries(a.buste).filter(([, v]) => v > 0).map(([squadra, valore]) => ({ squadra, valore }));
        buste.sort((x, y) => (y.valore - x.valore) || (prio(x.squadra) - prio(y.squadra)));
        a.rivelate = buste;
        if (buste.length) { a.vincente = buste[0].squadra; a.offerta = buste[0].valore; }
        buste.forEach(b => log(`✉️ Busta di ${b.squadra}: ${b.valore}`, 'rilancio'));
        Object.keys(a.partecipanti).forEach(n => { if (a.partecipanti[n] === 'attivo' && !(n in a.buste)) a.partecipanti[n] = 'lasciato'; });
        chiudiAsta();
    }
    function programmaConfermaAuto() {
        clearTimeout(timeoutAuto);
        const a = S.asta;
        if (!a || !a.conclusa || !S.config.confermaAutomatica || S.inPausa) { if (a) a.autoConfermaAlle = null; return; }
        const ms = (S.config.secondiConfermaAuto + (a.tipo === 'busta' ? 4 : 0)) * 1000;
        a.autoConfermaAlle = Date.now() + ms;
        timeoutAuto = setTimeout(() => { if (S.asta && S.asta.conclusa && !S.inPausa) { confermaAssegnazione(); aggiorna(); } }, ms);
    }
    function assegna(nomeSq, g, costo, nota = '') {
        const sq = S.squadre[nomeSq];
        sq.crediti -= costo;
        const acq = { id: String(g.Id), nome: g.Nome, ruolo: g.Ruolo, squadra: g.Squadra, costo, quando: Date.now(), nota };
        sq.acquisti.push(acq);
        S.storico.push({ squadra: nomeSq, ...acq });
    }
    function confermaAssegnazione() {
        const a = S.asta;
        if (!a || !a.conclusa) return 'L\'asta non è ancora conclusa';
        const g = trovaGiocatore(a.giocatoreId), sq = S.squadre[a.vincente];
        if (!g || !sq) { S.asta = null; S.fase = 'chiamata'; return 'Dati asta non validi: chiamata annullata'; }
        istantanea(`${g.Nome} → ${a.vincente}`);
        assegna(a.vincente, g, a.offerta);
        log(`✅ ${g.Nome} (${g.Ruolo}) a ${a.vincente} per ${a.offerta} CR`, 'acquisto');
        flash({ tipo: 'aggiudicato', msg: `${g.Nome} a ${a.vincente} per ${a.offerta} CR!`, squadra: a.vincente, giocatore: g.Nome, ruolo: g.Ruolo, costo: a.offerta, stima: a.consiglio && a.consiglio.stima });
        notifica(a.vincente, '🎉 Preso!', `${g.Nome} è tuo per ${a.offerta} crediti`, 'vinto');
        S.passiDiFila = 0;
        fermaTimer(); S.asta = null;
        S.indiceTurno = S.ordine.indexOf(a.chiamante);
        passaTurno();
        controllaTerzoPortiere(a.vincente);
        backup('acquisto');
        return null;
    }
    function controllaTerzoPortiere(nome) {
        if (!S.config.terzoPortiere || S.modalita !== 'classica') return;
        const sq = S.squadre[nome]; if (!sq) return;
        const portieri = sq.acquisti.filter(a => a.ruolo === 'P');
        if (portieri.length !== 2 || slotLiberiRuolo(sq, 'P') < 1) return;
        const [g1, g2] = portieri.map(p => trovaGiocatore(p.id));
        if (!g1 || !g2 || g1.Squadra !== g2.Squadra || g1.Squadra === '-') return;
        const g3 = S.listone.find(x => x.Ruolo === 'P' && x.Squadra === g1.Squadra && !proprietario(x.Id));
        if (g3) { sq.propostaTerzoP = String(g3.Id); log(`🧤 ${nome} può prendere ${g3.Nome} come terzo portiere a 0 CR.`); }
    }

    // ---------------- AZIONI DI GIOCO (usate da squadre, Master per conto e bot) ----------------
    function azChiama(nome, dati) {
        const sq = S.squadre[nome];
        if (S.inPausa) return 'Asta in pausa';
        if (S.fase !== 'chiamata' || turnoDi() !== nome) return 'Non è il tuo turno di chiamata';
        const g = trovaGiocatore(dati && dati.id);
        if (!g) return 'Giocatore non trovato';
        if (proprietario(g.Id)) return `${g.Nome} è già stato preso`;
        if (!chiamataLibera() && g.Ruolo !== S.faseRuolo) return `Ora si chiamano solo i ${NOMI_RUOLI[S.faseRuolo]}`;
        if (slotLiberiRuolo(sq, g.Ruolo) < 1) return `Hai già tutti i ${NOMI_RUOLI[g.Ruolo]}`;
        if (S.config.maxStessaSquadra && quantiDellaSquadra(sq, g.Squadra) >= S.config.maxStessaSquadra) return `Hai già ${S.config.maxStessaSquadra} giocatori del ${g.Squadra}`;
        const base = S.config.baseDaQuotazione ? Math.max(1, g.Quotazione || 1) : 1;
        const offerta = dati.offerta === '' || dati.offerta == null ? base : intero(dati.offerta);
        if (!Number.isFinite(offerta) || offerta < base) return `L'offerta minima per ${g.Nome} è ${base}`;
        const max = maxPuntata(sq, g.Ruolo);
        if (offerta > max) return `Puoi offrire al massimo ${max} CR` + (S.config.tettoReparto[g.Ruolo] ? ' (tetto di reparto)' : ' (devi tenere 1 credito per ogni slot vuoto)');
        const tipo = S.config.tipoAsta;
        const partecipanti = {};
        for (const n of S.ordine) {
            const s = S.squadre[n];
            if (n === nome) partecipanti[n] = 'attivo';
            else if (!puoPrendere(s, g)) partecipanti[n] = 'escluso';
            else if (maxPuntata(s, g.Ruolo) <= offerta) partecipanti[n] = 'senza_crediti';
            else partecipanti[n] = 'attivo';
        }
        S.asta = {
            tipo, giocatoreId: String(g.Id), chiamante: nome, offerta, vincente: nome, turnoDi: null,
            idxTurno: S.ordine.indexOf(nome), scadenza: null, residuoPausa: null, durata: null, conclusa: false,
            offerte: [{ squadra: nome, valore: offerta, t: Date.now() }], partecipanti, consiglio: consiglio(g),
            buste: tipo === 'busta' ? { [nome]: offerta } : null, rivelate: null
        };
        S.fase = 'asta'; S.passiDiFila = 0;
        log(`🎙️ ${nome} chiama ${g.Nome} (${g.Ruolo}, ${g.Squadra}) a ${offerta} CR` + (tipo === 'busta' ? ' — busta chiusa!' : tipo === 'libero' ? ' — rilancio libero!' : ''), 'chiamata');
        if (tipo === 'turni') passaTurnoAsta();
        else if (!altriAttivi(S.asta).length) chiudiAsta();
        else avviaTimer((tipo === 'busta' ? S.config.timerBusta : S.config.timerLibero) * 1000);
    }
    function azRilancio(nome, valore) {
        const a = S.asta, sq = S.squadre[nome];
        if (S.inPausa) return 'Asta in pausa';
        if (!a || a.conclusa) return 'Nessuna asta aperta';
        if (a.tipo === 'busta') return 'È una busta chiusa: usa "Consegna busta"';
        const g = trovaGiocatore(a.giocatoreId);
        if (a.tipo === 'turni' && a.turnoDi !== nome) return 'Non è il tuo turno di rilancio';
        if (a.tipo === 'libero') {
            if (a.partecipanti[nome] !== 'attivo') return 'Non partecipi a questa asta';
            if (a.vincente === nome) return 'Sei già in testa';
        }
        valore = intero(valore);
        if (!Number.isFinite(valore) || valore <= a.offerta) return `Devi offrire più di ${a.offerta}`;
        const max = maxPuntata(sq, g.Ruolo);
        if (valore > max) return `Puoi offrire al massimo ${max} CR`;
        a.offerta = valore; a.vincente = nome;
        a.offerte.push({ squadra: nome, valore, t: Date.now() });
        log(`💰 ${nome} offre ${valore} per ${g ? g.Nome : '?'}`, 'rilancio');
        if (a.tipo === 'turni') passaTurnoAsta();
        else {
            aggiornaSenzaCrediti(a, g);
            if (!altriAttivi(a).length) chiudiAsta(); else avviaTimer(S.config.timerLibero * 1000);
        }
    }
    function azLascio(nome) {
        const a = S.asta;
        if (S.inPausa) return 'Asta in pausa';
        if (!a || a.conclusa) return 'Nessuna asta aperta';
        if (a.tipo === 'turni' && a.turnoDi !== nome) return 'Non è il tuo turno';
        if (a.partecipanti[nome] !== 'attivo' || a.vincente === nome) return 'Non puoi lasciare ora';
        a.partecipanti[nome] = 'lasciato';
        log(`🏳️ ${nome} lascia.`, 'lascia');
        if (a.tipo === 'turni') passaTurnoAsta();
        else if (a.tipo === 'libero' && !altriAttivi(a).length) chiudiAsta();
        else if (a.tipo === 'busta') { a.buste[nome] = 0; if (Object.entries(a.partecipanti).every(([n, s]) => s !== 'attivo' || n in a.buste)) apriBuste(); }
    }
    function azBusta(nome, valore) {
        const a = S.asta, sq = S.squadre[nome];
        if (S.inPausa) return 'Asta in pausa';
        if (!a || a.conclusa || a.tipo !== 'busta') return 'Nessuna busta da consegnare';
        if (a.partecipanti[nome] !== 'attivo') return 'Non partecipi a questa asta';
        if (nome === a.chiamante) return 'Hai chiamato tu: la tua offerta è quella della chiamata';
        const g = trovaGiocatore(a.giocatoreId);
        valore = intero(valore);
        if (!Number.isFinite(valore) || valore < 0) return 'Offerta non valida';
        if (valore > 0 && valore <= a.buste[a.chiamante]) return `Per battere la chiamata devi offrire più di ${a.buste[a.chiamante]} (o passa)`;
        const max = maxPuntata(sq, g.Ruolo);
        if (valore > max) return `Puoi offrire al massimo ${max} CR`;
        const prima = nome in a.buste;
        a.buste[nome] = valore;
        if (!prima) log(`✉️ ${nome} ha consegnato la busta.`, 'info');
        if (Object.entries(a.partecipanti).every(([n, s]) => s !== 'attivo' || n in a.buste)) apriBuste();
    }
    function azPassa(nome) {
        if (S.modalita !== 'riparazione') return 'Nell\'asta classica non si può passare';
        if (perReparto()) return 'Devi completare il reparto: non puoi passare';
        if (S.fase !== 'chiamata' || turnoDi() !== nome) return 'Non è il tuo turno';
        S.passiDiFila++;
        log(`⏭️ ${nome} passa il turno di chiamata.`);
        if (S.passiDiFila >= S.ordine.filter(puoChiamare).length) { concludiAsta(); return; }
        passaTurno();
    }
    function azTerzoPortiere(nome, accetta) {
        const sq = S.squadre[nome];
        const gid = sq.propostaTerzoP; sq.propostaTerzoP = null;
        if (!gid || !accetta) return;
        const g = trovaGiocatore(gid);
        if (!g || proprietario(gid) || slotLiberiRuolo(sq, 'P') < 1) return 'Il terzo portiere non è più disponibile';
        istantanea(`Terzo portiere ${g.Nome} → ${nome}`);
        assegna(nome, g, 0, 'terzo portiere');
        log(`🧤 ${g.Nome} va a ${nome} a 0 CR (terzo portiere)`, 'acquisto');
        flash({ tipo: 'terzo', msg: `${g.Nome} a ${nome} a 0 CR (terzo portiere)`, squadra: nome, giocatore: g.Nome, ruolo: 'P', costo: 0 });
        verificaTurno();
    }
    function azRitirati(nome, sq, val) {
        if (S.modalita !== 'riparazione') return 'Disponibile solo in riparazione';
        sq.ritirato = val !== false;
        log(sq.ritirato ? `🛑 ${nome} ha finito gli acquisti.` : `↩️ ${nome} rientra nell'asta.`);
        if (S.fase === 'chiamata') { if (!perReparto() && !S.ordine.some(puoChiamare)) concludiAsta(); else verificaTurno(); }
        if (S.fase === 'fine' && !sq.ritirato && puoChiamare(nome)) { S.fase = 'chiamata'; S.indiceTurno = S.ordine.indexOf(nome) - 1; passaTurno(); }
    }
    function personalizza(sq, d) {
        d = d || {};
        if (d.colore !== undefined) { if (d.colore && !/^#[0-9a-fA-F]{6}$/.test(d.colore)) return 'Colore non valido'; sq.colore = d.colore || null; }
        if (d.stemma !== undefined) { if (d.stemma && !STEMMI.includes(d.stemma)) return 'Stemma non valido'; sq.stemma = d.stemma || null; }
    }
    function impostaSvincoli(sq, ids) {
        if (S.fase !== 'svincoli') return 'Ora non è la fase degli svincoli';
        const pr = perReparto();
        ids = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter(x => sq.acquisti.some(a => String(a.id) === x && (!pr || a.ruolo === S.faseRuolo)));
        const max = S.riparazione && S.riparazione.maxSvincoli, fatti = sq.svincolatiRip || 0;
        if (max && ids.length + fatti > max) return fatti ? `Massimo ${max} svincoli in tutta la riparazione (ne hai già fatti ${fatti})` : `Massimo ${max} svincoli`;
        sq.svincoli = ids;
    }
    // apre gli svincoli di un reparto (riparazione per reparto)
    function apriSvincoliReparto(r) {
        S.faseRuolo = r; S.fase = 'svincoli'; S.indiceTurno = -1; S.asta = null; S.passiDiFila = 0;
        const max = S.riparazione.maxSvincoli;
        Object.values(S.squadre).forEach(sq => {
            sq.svincoli = [];
            // niente da decidere: nessun giocatore di quel ruolo, o svincoli già esauriti
            sq.svincoliConfermati = !sq.acquisti.some(a => a.ruolo === r) || !!(max && (sq.svincolatiRip || 0) >= max);
        });
        log(`✂️ SVINCOLI ${NOMI_RUOLI[r].toUpperCase()}: ogni squadra sceglie chi svincolare (anche nessuno) e conferma.`, 'fase');
        flash({ tipo: 'fase', msg: `Svincoli: ${NOMI_RUOLI[r]}`, ruolo: r });
        Object.values(S.squadre).forEach(sq => { if (!sq.svincoliConfermati) notifica(sq.nomeSquadra, `✂️ Svincoli ${NOMI_RUOLI[r].toLowerCase()}`, 'Scegli chi svincolare (anche nessuno) e conferma', 'svincoli'); });
    }
    function prossimoReparto() {
        const i = RUOLI.indexOf(S.faseRuolo);
        if (i >= RUOLI.length - 1) return concludiAsta();
        apriSvincoliReparto(RUOLI[i + 1]);
        controllaSvincoliPronti();
    }
    // per reparto: quando tutte le squadre hanno confermato, gli svincoli si chiudono da soli
    function controllaSvincoliPronti() {
        if (S.fase === 'svincoli' && perReparto() && Object.values(S.squadre).every(sq => sq.svincoliConfermati)) chiudiSvincoli();
    }
    function chiudiSvincoli() {
        let tot = 0;
        Object.values(S.squadre).forEach(sq => {
            const ids = new Set((sq.svincoli || []).map(String));
            sq.acquisti.filter(a => ids.has(String(a.id))).forEach(a => { const r = rimborso(a); sq.crediti += r; tot++; sq.svincolatiRip = (sq.svincolatiRip || 0) + 1; log(`✂️ ${sq.nomeSquadra} svincola ${a.nome} (+${r} CR)`, 'svincolo'); });
            sq.acquisti = sq.acquisti.filter(a => !ids.has(String(a.id)));
            sq.svincoli = []; sq.svincoliConfermati = false;
        });
        S.fase = 'chiamata'; S.indiceTurno = -1; S.passiDiFila = 0;
        if (perReparto()) {
            const r = S.faseRuolo, daChiamare = S.ordine.filter(puoChiamare);
            log(`🔧 Svincoli ${NOMI_RUOLI[r].toLowerCase()} chiusi (${tot} giocator${tot === 1 ? 'e liberato' : 'i liberati'}).`, 'fase');
            if (!daChiamare.length) { log(`✅ ${NOMI_RUOLI[r]}: tutti i reparti sono completi.`, 'fase'); backup('svincoli'); return prossimoReparto(); }
            log(`🎙️ CHIAMATE ${NOMI_RUOLI[r].toUpperCase()}: chiama solo chi ha il reparto incompleto (${daChiamare.join(', ')}).`, 'fase');
            flash({ tipo: 'fase', msg: `Chiamate: ${NOMI_RUOLI[r]}`, ruolo: r });
            passaTurno(); backup('svincoli'); return;
        }
        log(`🔧 Svincoli chiusi (${tot} giocatori liberati). Si parte con le chiamate!`, 'fase');
        flash({ tipo: 'fase', msg: 'Svincoli chiusi: via alle chiamate!' });
        if (!S.ordine.some(puoChiamare)) { concludiAsta(); return; }
        passaTurno(); backup('svincoli');
    }
    function rimborso(acq) {
        const rip = S.riparazione || {}; const g = trovaGiocatore(acq.id);
        const regola = !g ? (rip.rimborsoCeduti || 'costo') : (rip.rimborso || 'meta');
        return { costo: acq.costo || 0, meta: Math.ceil((acq.costo || 0) / 2), quotazione: g ? g.Quotazione : (acq.costo || 0), max: Math.max(acq.costo || 0, g ? g.Quotazione : 0), zero: 0 }[regola] || 0;
    }

    // ---------------- SCAMBI ----------------
    function verificaScambio(sc) {
        const A = S.squadre[sc.da], B = S.squadre[sc.a];
        if (!A || !B) return 'Squadra non trovata';
        if (sc.da === sc.a) return 'Non puoi scambiare con te stesso';
        const dai = A.acquisti.filter(x => sc.dai.includes(String(x.id))), ricevi = B.acquisti.filter(x => sc.ricevi.includes(String(x.id)));
        if (dai.length !== sc.dai.length) return 'Alcuni giocatori che offri non sono più tuoi';
        if (ricevi.length !== sc.ricevi.length) return `Alcuni giocatori richiesti non sono più di ${sc.a}`;
        if (!dai.length && !ricevi.length) return 'Lo scambio è vuoto';
        for (const r of RUOLI) {
            const nA = slotUsati(A, r) - dai.filter(x => x.ruolo === r).length + ricevi.filter(x => x.ruolo === r).length;
            const nB = slotUsati(B, r) - ricevi.filter(x => x.ruolo === r).length + dai.filter(x => x.ruolo === r).length;
            if (nA > S.config.limiti[r]) return `${sc.da} avrebbe troppi ${NOMI_RUOLI[r]}`;
            if (nB > S.config.limiti[r]) return `${sc.a} avrebbe troppi ${NOMI_RUOLI[r]}`;
        }
        if (A.crediti - sc.crediti < 0) return `${sc.da} non ha abbastanza crediti`;
        if (B.crediti + sc.crediti < 0) return `${sc.a} non ha abbastanza crediti`;
        return null;
    }
    function eseguiScambio(sc) {
        if (S.fase === 'asta') return 'Aspetta la fine dell\'asta in corso';
        const err = verificaScambio(sc); if (err) return err;
        istantanea(`Scambio ${sc.da} ⇄ ${sc.a}`);
        const A = S.squadre[sc.da], B = S.squadre[sc.a];
        const dai = A.acquisti.filter(x => sc.dai.includes(String(x.id))), ricevi = B.acquisti.filter(x => sc.ricevi.includes(String(x.id)));
        A.acquisti = A.acquisti.filter(x => !sc.dai.includes(String(x.id))).concat(ricevi.map(x => ({ ...x, nota: 'scambio' })));
        B.acquisti = B.acquisti.filter(x => !sc.ricevi.includes(String(x.id))).concat(dai.map(x => ({ ...x, nota: 'scambio' })));
        A.crediti -= sc.crediti; B.crediti += sc.crediti;
        sc.stato = 'fatto'; sc.chiusoIl = Date.now();
        const desc = `${sc.da} dà ${dai.map(x => x.nome).join(', ') || 'nessuno'}${sc.crediti > 0 ? ` + ${sc.crediti} CR` : ''} — ${sc.a} dà ${ricevi.map(x => x.nome).join(', ') || 'nessuno'}${sc.crediti < 0 ? ` + ${-sc.crediti} CR` : ''}`;
        log(`🔄 SCAMBIO! ${desc}`, 'acquisto');
        flash({ tipo: 'scambio', msg: desc, da: sc.da, a: sc.a });
        if (S.fase === 'chiamata') verificaTurno();
        backup('scambio');
        return null;
    }

    // ---------------- BOT (per provare l'asta da soli) ----------------
    let timerBot = null;
    function pianificaBot() {
        if (timerBot || S.inPausa) return;
        if (!Object.values(S.squadre).some(s => s.bot)) return;
        timerBot = setTimeout(() => { timerBot = null; try { if (agisciBot()) aggiorna(); } catch (e) { console.error('bot', e); } }, caso(900, 2000));
    }
    function limiteBot(nome, g, a) {
        const sq = S.squadre[nome];
        if (!sq._umore) sq._umore = {};
        if (sq._umore[a.giocatoreId] == null) sq._umore[a.giocatoreId] = caso(0.75, 1.35);
        return Math.min(maxPuntata(sq, g.Ruolo), Math.round((a.consiglio ? a.consiglio.stima : g.Quotazione) * sq._umore[a.giocatoreId]));
    }
    function agisciBot() {
        if (S.inPausa) return false;
        const bot = n => S.squadre[n] && S.squadre[n].bot;
        if (S.fase === 'svincoli') {
            const b = Object.values(S.squadre).find(s => s.bot && !s.svincoliConfermati);
            if (b) { b.svincoli = []; b.svincoliConfermati = true; log(`🤖 ${b.nomeSquadra} conferma: nessuno svincolo.`); controllaSvincoliPronti(); return true; }
        }
        const terzo = Object.values(S.squadre).find(s => s.bot && s.propostaTerzoP);
        if (terzo) { azTerzoPortiere(terzo.nomeSquadra, true); return true; }
        if (S.fase === 'chiamata' && bot(turnoDi())) {
            const nome = turnoDi(), sq = S.squadre[nome];
            let ruoli = chiamataLibera() ? RUOLI.filter(r => slotLiberiRuolo(sq, r) > 0 && maxPuntata(sq, r) >= 1) : [S.faseRuolo];
            ruoli.sort((x, y) => slotLiberiRuolo(sq, y) - slotLiberiRuolo(sq, x));
            const r = ruoli[0];
            const base = g => S.config.baseDaQuotazione ? Math.max(1, g.Quotazione) : 1;
            const liberi = S.listone.filter(g => g.Ruolo === r && !proprietario(g.Id) && puoPrendere(sq, g) && base(g) <= maxPuntata(sq, r));
            if (!liberi.length) { if (S.modalita === 'riparazione') azPassa(nome); else { log(`🤖 ${nome} non trova nessuno da chiamare: salta.`); passaTurno(); } return true; }
            liberi.sort((x, y) => y.Quotazione - x.Quotazione);
            const g = liberi[Math.floor(Math.random() * Math.min(12, liberi.length))];
            azChiama(nome, { id: g.Id, offerta: base(g) });
            return true;
        }
        const a = S.asta;
        if (S.fase === 'asta' && a && !a.conclusa) {
            const g = trovaGiocatore(a.giocatoreId);
            if (a.tipo === 'turni' && bot(a.turnoDi)) {
                const lim = limiteBot(a.turnoDi, g, a);
                if (a.offerta + 1 <= lim) azRilancio(a.turnoDi, Math.min(lim, a.offerta + [1, 1, 1, 2, 5][Math.floor(Math.random() * 5)]));
                else azLascio(a.turnoDi);
                return true;
            }
            if (a.tipo === 'libero') {
                const cand = altriAttivi(a).map(([n]) => n).filter(bot);
                if (!cand.length) return false;
                const n = cand[Math.floor(Math.random() * cand.length)];
                const lim = limiteBot(n, g, a);
                if (a.offerta + 1 <= lim && Math.random() < 0.6) azRilancio(n, Math.min(lim, a.offerta + [1, 1, 2, 3][Math.floor(Math.random() * 4)]));
                else if (a.offerta + 1 > lim) azLascio(n);
                else return false;
                return true;
            }
            if (a.tipo === 'busta') {
                const n = Object.entries(a.partecipanti).find(([x, s]) => s === 'attivo' && bot(x) && !(x in a.buste));
                if (!n) return false;
                const lim = limiteBot(n[0], g, a);
                azBusta(n[0], lim > a.buste[a.chiamante] ? lim : 0);
                return true;
            }
        }
        return false;
    }

    // =================================================================
    //  GESTIONE DI UN SOCKET COLLEGATO A QUESTA LEGA
    // =================================================================
    function collega(socket, eLocale) {
        socket.legaId = id; socket.join('L:' + id);
        socket.isMaster = false; socket.visibile = true;
        const rispondi = (ack, err, extra = {}) => {
            if (typeof ack === 'function') ack({ ok: !err, errore: err || null, ...extra });
            else if (err) socket.emit('avviso', { msg: err, tipo: 'errore' });
        };
        const master = (evento, fn) => socket.on(evento, (dati, ack) => {
            if (typeof dati === 'function') { ack = dati; dati = undefined; }
            if (!socket.isMaster) return rispondi(ack, 'Azione riservata al Master');
            try { const err = fn(dati || {}); rispondi(ack, err || null); aggiorna(); }
            catch (e) { console.error(evento, e); rispondi(ack, 'Errore: ' + e.message); }
        });
        const squadra = (evento, fn) => socket.on(evento, (dati, ack) => {
            if (typeof dati === 'function') { ack = dati; dati = undefined; }
            const nome = socket.nomeSquadra;
            if (!nome || !S.squadre[nome]) return rispondi(ack, 'Non sei collegato a nessuna squadra: rifai l\'accesso');
            try { const err = fn(nome, S.squadre[nome], dati); rispondi(ack, err || null); if (!err) aggiorna(); }
            catch (e) { console.error(evento, e); rispondi(ack, 'Errore: ' + e.message); }
        });

        socket.emit('stato', pubblico());
        if (S.listone.length) inviaListone(socket);

        // ----- accessi -----
        socket.on('auth_master', (p, ack) => {
            if (eLocale || String(p || '') === S.meta.pin) {
                socket.isMaster = true; socket.join('M:' + id);
                rispondi(ack, null, { pin: S.meta.pin, locale: eLocale });
                socket.emit('codici', Object.fromEntries(Object.values(S.squadre).map(s => [s.nomeSquadra, s.codice])));
                const { listone, ...resto } = S; socket.emit('backup_auto', { ...resto, salvatoIl: Date.now() });
            } else rispondi(ack, 'PIN errato');
        });
        master('cambia_pin', nuovo => {
            nuovo = String(nuovo || '').trim();
            if (!/^\d{4,8}$/.test(nuovo)) return 'Il PIN deve avere da 4 a 8 cifre';
            S.meta.pin = nuovo;
        });
        socket.on('login', (dati, ack) => {
            const nome = pulisciNome(dati && dati.nome), codice = String((dati && dati.codice) || '').trim();
            if (!nome) return rispondi(ack, 'Inserisci il nome della squadra');
            let sq = S.squadre[nome] || Object.values(S.squadre).find(s => s.nomeSquadra.toLowerCase() === nome.toLowerCase());
            if (sq) {
                if (sq.bot) return rispondi(ack, 'Questo nome è di un bot');
                if (S.config.codiceAccesso && codice !== sq.codice) return rispondi(ack, `La squadra "${sq.nomeSquadra}" esiste già. Inserisci il suo codice segreto (il Master lo vede cliccando sulla squadra).`, { serveCodice: true, nome: sq.nomeSquadra });
            } else {
                if (S.fase !== 'setup') return rispondi(ack, 'L\'asta è già iniziata: chiedi al Master di aggiungere la tua squadra.');
                if (Object.keys(S.squadre).length >= 20) return rispondi(ack, 'Numero massimo di squadre raggiunto');
                sq = S.squadre[nome] = { nomeSquadra: nome, codice: String(crypto.randomInt(1000, 10000)), crediti: S.config.crediti, acquisti: [] };
                S.ordine.push(nome);
                log(`🟢 ${nome} è entrata nella lega.`, 'ingresso');
            }
            if (socket.nomeSquadra && socket.nomeSquadra !== sq.nomeSquadra) online[socket.nomeSquadra]--;
            if (socket.nomeSquadra !== sq.nomeSquadra) online[sq.nomeSquadra] = (online[sq.nomeSquadra] || 0) + 1;
            socket.nomeSquadra = sq.nomeSquadra;
            rispondi(ack, null, { nome: sq.nomeSquadra, codice: sq.codice });
            aggiorna();
        });
        socket.on('logout', () => { if (socket.nomeSquadra) { online[socket.nomeSquadra]--; socket.nomeSquadra = null; aggiorna(); } });
        socket.on('disconnect', () => {
            if (socket.nomeSquadra) {
                online[socket.nomeSquadra]--;
                // se era di turno a rilanciare ed è sparito, accorcia il timer
                const a = S.asta;
                if (a && !a.conclusa && a.tipo === 'turni' && a.turnoDi === socket.nomeSquadra && !eOnline(socket.nomeSquadra) && a.scadenza && !S.inPausa) {
                    const rimasto = a.scadenza - Date.now(), max = S.config.timerOffline * 1000;
                    if (rimasto > max) avviaTimer(max);
                }
                aggiorna();
            }
        });
        socket.on('visibile', v => { socket.visibile = !!v; });

        // ----- azioni squadra -----
        squadra('chiama', (n, sq, d) => azChiama(n, d || {}));
        squadra('rilancio', (n, sq, v) => azRilancio(n, v));
        squadra('lascio', n => azLascio(n));
        squadra('busta', (n, sq, v) => azBusta(n, v));
        squadra('passa_chiamata', n => azPassa(n));
        squadra('terzo_portiere', (n, sq, acc) => azTerzoPortiere(n, acc));
        squadra('ritirati', (nome, sq, val) => perReparto() ? 'In questa riparazione ogni reparto va completato' : azRitirati(nome, sq, val));
        squadra('svincoli', (nome, sq, dati) => {
            if (dati && dati.riapri) { sq.svincoliConfermati = false; return; }
            if (sq.svincoliConfermati) return 'Hai già confermato: tocca "Modifica" per cambiare';
            const err = impostaSvincoli(sq, dati && dati.ids); if (err) return err;
            if (dati && dati.conferma) { sq.svincoliConfermati = true; log(`📝 ${nome} ha confermato ${sq.svincoli.length} svincoli.`); controllaSvincoliPronti(); }
        });
        squadra('personalizza', (nome, sq, d) => personalizza(sq, d));
        squadra('push_iscrivi', (nome, sq, sub) => {
            if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return 'Iscrizione non valida';
            sq.push = (sq.push || []).filter(x => x.endpoint !== sub.endpoint).concat([{ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }]).slice(-5);
        });
        squadra('push_disiscrivi', (nome, sq, endpoint) => { sq.push = (sq.push || []).filter(x => x.endpoint !== endpoint); });
        squadra('push_prova', (nome, sq) => {
            if (!(sq.push || []).length) return 'Notifiche non attive su questo telefono';
            sq.push.forEach(sub => push(sub, { titolo: '🔔 Prova riuscita!', corpo: 'Le notifiche dell\'asta funzionano.', tag: 'prova', url: `/smartphone.html?lega=${encodeURIComponent(id)}` }));
        });
        // scambi
        squadra('scambio_proponi', (nome, sq, d) => {
            if (!S.config.scambiAttivi) return 'Gli scambi sono disattivati';
            if (S.fase === 'setup' || S.fase === 'svincoli') return 'Gli scambi si fanno ad asta iniziata';
            d = d || {};
            const sc = { id: ++S.contatoreScambi, da: nome, a: String(d.a || ''), dai: (d.dai || []).map(String), ricevi: (d.ricevi || []).map(String), crediti: intero(d.crediti) || 0, stato: 'proposto', quando: Date.now() };
            sc.nomiDai = sq.acquisti.filter(x => sc.dai.includes(String(x.id))).map(x => x.nome);
            sc.nomiRicevi = (S.squadre[sc.a] ? S.squadre[sc.a].acquisti : []).filter(x => sc.ricevi.includes(String(x.id))).map(x => x.nome);
            const err = verificaScambio(sc); if (err) return err;
            if (S.scambi.filter(x => x.da === nome && x.stato === 'proposto').length >= 5) return 'Hai già 5 proposte in attesa';
            S.scambi.push(sc); if (S.scambi.length > 60) S.scambi.shift();
            log(`🔄 ${nome} propone uno scambio a ${sc.a}.`);
            notifica(sc.a, '🔄 Proposta di scambio', `${nome} ti propone uno scambio`, 'scambio');
        });
        squadra('scambio_rispondi', (nome, sq, d) => {
            const sc = S.scambi.find(x => x.id === intero(d && d.id));
            if (!sc || sc.stato !== 'proposto') return 'Proposta non più valida';
            if (sc.a !== nome) return 'Questa proposta non è per te';
            if (!d.accetta) { sc.stato = 'rifiutato'; log(`🙅 ${nome} rifiuta lo scambio di ${sc.da}.`); notifica(sc.da, '🙅 Scambio rifiutato', `${nome} ha rifiutato`, 'scambio'); return; }
            if (S.config.scambiApprovazione) { const err = verificaScambio(sc); if (err) return err; sc.stato = 'attesa_master'; log(`⏳ Scambio ${sc.da} ⇄ ${sc.a} accettato: attende il Master.`); return; }
            return eseguiScambio(sc);
        });
        squadra('scambio_annulla', (nome, sq, d) => {
            const sc = S.scambi.find(x => x.id === intero(d && d.id));
            if (!sc || sc.da !== nome || !['proposto', 'attesa_master'].includes(sc.stato)) return 'Non puoi annullarla';
            sc.stato = 'annullato';
        });
        // reazioni
        let ultimaReazione = 0;
        socket.on('reazione', e => {
            if (!S.config.reazioni || !EMOJI_REAZIONI.includes(e) || !socket.nomeSquadra) return;
            if (Date.now() - ultimaReazione < 1200) return;
            ultimaReazione = Date.now();
            stanza().emit('reazione', { e, squadra: socket.nomeSquadra });
        });

        // ----- MASTER -----
        master('per_conto', d => { // il Master agisce al posto di una squadra (telefono scarico, ecc.)
            const n = d.squadra; if (!S.squadre[n]) return 'Squadra non trovata';
            const r = { chiama: () => azChiama(n, d.dati || {}), rilancio: () => azRilancio(n, d.dati), lascio: () => azLascio(n), busta: () => azBusta(n, d.dati), passa: () => azPassa(n), ritirati: () => azRitirati(n, S.squadre[n], d.dati) }[d.azione];
            if (!r) return 'Azione non valida';
            const err = r(); if (!err) log(`🧑‍⚖️ (azione del Master per ${n})`);
            return err;
        });
        master('scambio_approva', d => {
            const sc = S.scambi.find(x => x.id === intero(d.id));
            if (!sc || sc.stato !== 'attesa_master') return 'Scambio non in attesa';
            if (!d.ok) { sc.stato = 'rifiutato'; log(`🧑‍⚖️ Il Master blocca lo scambio ${sc.da} ⇄ ${sc.a}.`); return; }
            return eseguiScambio(sc);
        });
        master('config', c => {
            const cf = S.config;
            if (c.nomeLega != null) cf.nomeLega = pulisciNome(c.nomeLega) || cf.nomeLega;
            if (c.stagione != null) cf.stagione = String(c.stagione).replace(/[^0-9/ a-zA-Z-]/g, '').slice(0, 12) || cf.stagione;
            for (const [k, min, max] of [['timer', 5, 600], ['timerOffline', 5, 120], ['timerLibero', 5, 120], ['timerBusta', 10, 300], ['secondiConfermaAuto', 2, 30], ['maxStessaSquadra', 0, 10]]) {
                if (c[k] != null) { const t = intero(c[k]); if (!(t >= min && t <= max)) return `Valore non valido per ${k} (${min}-${max})`; cf[k] = t; }
            }
            ['baseDaQuotazione', 'terzoPortiere', 'confermaAutomatica', 'chiamataLibera', 'mantra', 'scambiAttivi', 'scambiApprovazione', 'reazioni', 'codiceAccesso'].forEach(k => { if (c[k] != null) cf[k] = !!c[k]; });
            if (c.tipoAsta != null) {
                if (!['turni', 'libero', 'busta'].includes(c.tipoAsta)) return 'Tipo d\'asta non valido';
                if (S.fase === 'asta' && cf.tipoAsta !== c.tipoAsta) return 'Cambia il tipo d\'asta quando non c\'è un giocatore all\'asta';
                cf.tipoAsta = c.tipoAsta;
            }
            if (c.tettoReparto) { const t = {}; for (const r of RUOLI) { const v = intero(c.tettoReparto[r] || 0); if (!(v >= 0)) return 'Tetto non valido'; t[r] = v; } cf.tettoReparto = t; }
            if (c.limiti) {
                const l = {}; for (const r of RUOLI) { const v = intero(c.limiti[r]); if (!(v >= 1 && v <= 15)) return 'Limiti non validi'; l[r] = v; }
                if (JSON.stringify(l) !== JSON.stringify(cf.limiti)) {
                    if (S.fase === 'asta' && S.asta && !S.asta.conclusa) return 'Cambia i limiti della rosa quando non c\'è un giocatore all\'asta';
                    const troppi = Object.values(S.squadre).flatMap(s => RUOLI.filter(r => s.acquisti.filter(a => a.ruolo === r).length > l[r]).map(r => `${s.nomeSquadra} (${s.acquisti.filter(a => a.ruolo === r).length} ${r})`));
                    if (troppi.length) return 'Limiti troppo bassi, alcune squadre ne hanno già di più: ' + troppi.join(', ');
                    log(`📏 Rosa: ${RUOLI.map(r => l[r] + r).join(' ')}`);
                }
                cf.limiti = l;
            }
            if (c.crediti != null) {
                const v = intero(c.crediti); if (!(v >= 25 && v <= 100000)) return 'Crediti non validi';
                // prima di iniziare vale per tutte le squadre ancora vuote; dopo resta solo come riferimento
                // (i crediti di ogni squadra si correggono dal suo box)
                if (S.fase === 'setup') Object.values(S.squadre).forEach(s => { if (!s.acquisti.length) s.crediti = v; });
                cf.crediti = v;
            }
            if (S.fase === 'chiamata') verificaTurno();
            programmaConfermaAuto();
            log('⚙️ Impostazioni aggiornate.');
        });
        socket.on('carica_listone', (dati, ack) => {
            if (!socket.isMaster) return rispondi(ack, 'Azione riservata al Master');
            try {
                if (S.fase === 'asta') return rispondi(ack, 'Non puoi cambiare listone durante un\'asta');
                const nuovo = leggiListone(Buffer.from(dati.file), dati.nome || '');
                S.listone = nuovo; S.meta.listoneSvuotato = false;
                const ceduti = Object.values(S.squadre).flatMap(s => s.acquisti.filter(a => !trovaGiocatore(a.id)).map(a => `${a.nome} (${s.nomeSquadra})`));
                log(`📊 Listone caricato: ${nuovo.length} giocatori.` + (ceduti.length ? ` ✈️ Non più in lista: ${ceduti.join(', ')}` : ''));
                inviaListone(); rispondi(ack, null, { n: nuovo.length, ceduti }); aggiorna();
            } catch (e) { rispondi(ack, e.message); }
        });
        socket.on('importa_rose', (dati, ack) => {
            if (!socket.isMaster) return rispondi(ack, 'Azione riservata al Master');
            try {
                if (S.fase === 'asta') return rispondi(ack, 'C\'è un\'asta in corso');
                if (!S.listone.length) return rispondi(ack, 'Carica prima il listone: serve per riconoscere i giocatori');
                const rose = leggiRose(Buffer.from(dati.file), dati.nome || '');
                if (rose.length > 20) return rispondi(ack, 'Massimo 20 squadre');
                const ris = importaRose(rose);
                rispondi(ack, null, ris); aggiorna();
            } catch (e) { console.error('importa_rose', e); rispondi(ack, e.message); }
        });
        const nuovaSquadra = (nome, extra = {}) => {
            S.squadre[nome] = { nomeSquadra: nome, codice: String(crypto.randomInt(1000, 10000)), crediti: S.config.crediti, acquisti: [], ...extra };
            S.ordine.push(nome);
            if (S.asta && !S.asta.conclusa) S.asta.partecipanti[nome] = 'escluso';
        };
        master('aggiungi_squadra', nome => {
            nome = pulisciNome(nome);
            if (!nome) return 'Nome non valido';
            if (Object.keys(S.squadre).some(n => n.toLowerCase() === nome.toLowerCase())) return 'Esiste già una squadra con questo nome';
            if (Object.keys(S.squadre).length >= 20) return 'Massimo 20 squadre';
            nuovaSquadra(nome); log(`➕ ${nome} aggiunta dal Master.`, 'ingresso');
        });
        master('aggiungi_bot', () => {
            if (Object.keys(S.squadre).length >= 20) return 'Massimo 20 squadre';
            const nome = NOMI_BOT.find(n => !S.squadre[n]) || ('Bot ' + crypto.randomInt(100, 999));
            nuovaSquadra(nome, { bot: true, stemma: '🤖', colore: '#8693ab' });
            log(`🤖 ${nome} si siede al tavolo.`, 'ingresso');
        });
        master('rinomina_squadra', ({ vecchio, nuovo }) => {
            nuovo = pulisciNome(nuovo); const sq = S.squadre[vecchio];
            if (!sq || !nuovo) return 'Dati non validi';
            if (nuovo !== vecchio && Object.keys(S.squadre).some(n => n.toLowerCase() === nuovo.toLowerCase())) return 'Nome già usato';
            if (S.fase === 'asta') return 'Aspetta la fine dell\'asta in corso';
            delete S.squadre[vecchio]; sq.nomeSquadra = nuovo; S.squadre[nuovo] = sq;
            S.ordine = S.ordine.map(n => n === vecchio ? nuovo : n);
            S.storico.forEach(s => { if (s.squadra === vecchio) s.squadra = nuovo; });
            S.scambi.forEach(s => { if (s.da === vecchio) s.da = nuovo; if (s.a === vecchio) s.a = nuovo; });
            online[nuovo] = online[vecchio] || 0; delete online[vecchio];
            socketsLega().forEach(s => { if (s.nomeSquadra === vecchio) { s.nomeSquadra = nuovo; s.emit('rinominata', nuovo); } });
            log(`✏️ ${vecchio} ora si chiama ${nuovo}.`);
        });
        master('ordine', lista => {
            if (!Array.isArray(lista)) return 'Ordine non valido';
            if (S.fase === 'asta') return 'Non puoi cambiare l\'ordine durante un\'asta';
            const attuale = turnoDi();
            const nuovo = lista.filter(n => S.squadre[n]);
            Object.keys(S.squadre).forEach(n => { if (!nuovo.includes(n)) nuovo.push(n); });
            S.ordine = nuovo;
            if (attuale) S.indiceTurno = S.ordine.indexOf(attuale);
            log('🔀 Ordine di chiamata aggiornato.');
        });
        master('mescola_ordine', () => {
            if (S.fase === 'asta') return 'Non durante un\'asta';
            const attuale = turnoDi();
            for (let i = S.ordine.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1);[S.ordine[i], S.ordine[j]] = [S.ordine[j], S.ordine[i]]; }
            if (attuale) S.indiceTurno = S.ordine.indexOf(attuale);
            log('🎲 Ordine di chiamata sorteggiato: ' + S.ordine.join(' → '));
        });
        // prima di iniziare il Master sceglie: asta di inizio stagione (classica) o di riparazione
        master('modalita', m => {
            if (S.fase !== 'setup') return 'Il tipo di asta si sceglie prima di iniziare';
            if (!['classica', 'riparazione'].includes(m)) return 'Tipo non valido';
            if (S.modalita !== m) { S.modalita = m; log(m === 'riparazione' ? '🔧 Si prepara un\'asta di riparazione.' : '🚀 Si prepara un\'asta di inizio stagione.', 'fase'); }
        });
        master('avvia', () => {
            if (S.modalita === 'riparazione') return 'È impostata un\'asta di riparazione: avviala con "Avvia riparazione"';
            if (!S.listone.length) return 'Carica prima il listone';
            if (!S.ordine.length) return 'Nessuna squadra collegata';
            if (S.fase !== 'setup') return 'L\'asta è già partita';
            istantanea('Avvio asta');
            S.modalita = 'classica'; S.faseRuolo = 'P'; S.indiceTurno = -1; S.inPausa = false; S.passiDiFila = 0;
            const tipo = { turni: 'a turni', libero: 'a rilancio libero', busta: 'a busta chiusa' }[S.config.tipoAsta];
            log(`🚀 ASTA INIZIATA (${tipo}${S.config.chiamataLibera ? ', chiamata libera' : ''})! Ordine: ` + S.ordine.join(' → '), 'fase');
            flash({ tipo: 'fase', msg: S.config.chiamataLibera ? 'Si comincia!' : 'Si comincia! Portieri', ruolo: S.config.chiamataLibera ? null : 'P' });
            passaTurno(); backup('avvio');
        });
        master('avvia_riparazione', opz => {
            if (S.fase === 'asta') return 'C\'è un\'asta in corso';
            if (!Object.keys(S.squadre).length) return 'Nessuna squadra: importa prima il backup dell\'asta estiva';
            if (!S.listone.length) return 'Carica prima il listone aggiornato';
            if (S.fase === 'fine' && S.modalita === 'classica') registraStagione();
            istantanea('Avvio riparazione'); backup('pre_riparazione');
            const regole = ['costo', 'meta', 'quotazione', 'max', 'zero'];
            S.riparazione = {
                rimborso: regole.includes(opz.rimborso) ? opz.rimborso : 'meta',
                rimborsoCeduti: regole.includes(opz.rimborsoCeduti) ? opz.rimborsoCeduti : 'costo',
                bonusCrediti: Math.max(0, intero(opz.bonusCrediti) || 0),
                maxSvincoli: Math.max(0, intero(opz.maxSvincoli) || 0), avviataIl: Date.now(),
                perReparto: opz.perReparto !== false
            };
            S.modalita = 'riparazione'; S.fase = 'svincoli'; S.indiceTurno = -1; S.passiDiFila = 0; S.inPausa = false; S.asta = null;
            Object.values(S.squadre).forEach(sq => {
                sq.svincoli = []; sq.svincoliConfermati = false; sq.ritirato = false; sq.propostaTerzoP = null; sq.svincolatiRip = 0;
                if (S.riparazione.bonusCrediti) sq.crediti += S.riparazione.bonusCrediti;
            });
            log('🔧 ASTA DI RIPARAZIONE' + (S.riparazione.perReparto ? ' per reparto (P → D → C → A)' : '') + '.' + (S.riparazione.bonusCrediti ? ` +${S.riparazione.bonusCrediti} CR a tutti.` : ''), 'fase');
            if (S.riparazione.perReparto) { apriSvincoliReparto('P'); controllaSvincoliPronti(); return; }
            log('✂️ Fase svincoli aperta: ogni squadra sceglie chi svincolare e conferma.', 'fase');
            flash({ tipo: 'fase', msg: 'Asta di riparazione: scegli chi svincolare' });
            Object.keys(S.squadre).forEach(n => notifica(n, '✂️ Svincoli aperti', 'Scegli chi svincolare (anche nessuno) e conferma', 'svincoli'));
        });
        master('svincoli_squadra', ({ squadra: n, ids }) => { const sq = S.squadre[n]; if (!sq) return 'Squadra non trovata'; return impostaSvincoli(sq, ids); });
        master('chiudi_svincoli', () => {
            if (S.fase !== 'svincoli') return 'Non siamo nella fase svincoli';
            istantanea('Chiusura svincoli');
            chiudiSvincoli();
        });
        master('pausa', () => {
            S.inPausa = !S.inPausa; const a = S.asta;
            if (S.inPausa) {
                if (a && !a.conclusa && a.scadenza) { a.residuoPausa = Math.max(1000, a.scadenza - Date.now()); a.scadenza = null; }
                fermaTimer(); if (a) a.autoConfermaAlle = null;
                log('⏸️ Pausa birra!', 'pausa');
            } else {
                if (a && !a.conclusa && (a.turnoDi || a.tipo !== 'turni')) avviaTimer(a.residuoPausa || S.config.timer * 1000);
                if (a && a.conclusa) programmaConfermaAuto();
                log('▶️ Si riparte!', 'pausa');
            }
        });
        master('forza_ruolo', r => {
            if (!RUOLI.includes(r)) return 'Ruolo non valido';
            if (S.fase === 'asta') return 'Prima chiudi o annulla l\'asta in corso';
            if (perReparto()) { // riparazione per reparto: si riparte dagli svincoli di quel reparto
                if (S.fase === 'fine') return 'La riparazione è conclusa: usa "Riapri asta"';
                istantanea(`Reparto ${NOMI_RUOLI[r]}`);
                log(`🔄 Il Master passa ai ${NOMI_RUOLI[r]}.`, 'fase');
                apriSvincoliReparto(r); controllaSvincoliPronti(); return;
            }
            if (chiamataLibera()) return 'Con la chiamata libera non ci sono fasi per ruolo';
            if (S.fase === 'setup' || S.fase === 'svincoli') return 'L\'asta non è iniziata';
            S.faseRuolo = r; S.fase = 'chiamata';
            log(`🔄 Il Master passa ai ${NOMI_RUOLI[r]}.`, 'fase');
            if (!puoChiamare(turnoDi())) { S.indiceTurno = Math.max(-1, S.indiceTurno - 1); passaTurno(); }
        });
        master('salta_turno', () => { if (S.fase !== 'chiamata') return 'Non c\'è un turno di chiamata'; log(`⏭️ Il Master salta il turno di ${turnoDi()}.`); passaTurno(); });
        master('concludi', () => { if (S.fase === 'asta') return 'C\'è un\'asta in corso'; if (S.fase === 'setup' || S.fase === 'svincoli') return 'L\'asta non è iniziata'; concludiAsta(); });
        master('riapri', () => {
            if (S.fase !== 'fine') return 'L\'asta non è chiusa';
            S.fase = 'chiamata'; S.indiceTurno = -1; S.passiDiFila = 0;
            if (!chiamataLibera()) {
                const r = RUOLI.find(r => Object.values(S.squadre).some(sq => slotLiberiRuolo(sq, r) > 0));
                if (!r) { S.fase = 'fine'; return 'Tutte le rose sono complete'; }
                S.faseRuolo = r;
            }
            if (!S.ordine.some(puoChiamare)) { S.fase = 'fine'; return 'Nessuna squadra può più chiamare'; }
            log('🔓 Asta riaperta dal Master.', 'fase'); passaTurno();
        });
        master('conferma', () => confermaAssegnazione());
        master('aggiudica_ora', () => {
            const a = S.asta; if (!a || a.conclusa) return 'Nessuna asta aperta';
            if (a.tipo === 'busta') { apriBuste(); return confermaAssegnazione(); }
            fermaTimer(); a.turnoDi = null; a.conclusa = true; a.scadenza = null;
            log(`🔨 Il Master chiude l'asta: vince ${a.vincente} a ${a.offerta}.`, 'conclusa');
            return confermaAssegnazione();
        });
        master('annulla_chiamata', () => {
            const a = S.asta; if (!a) return 'Nessuna asta in corso';
            fermaTimer(); S.asta = null; S.fase = 'chiamata';
            S.indiceTurno = S.ordine.indexOf(a.chiamante);
            log('⚠️ Chiamata annullata dal Master: ' + a.chiamante + ' richiama.');
            verificaTurno();
        });
        master('annulla_ultima', () => {
            if (!istantanee.length) return 'Niente da annullare';
            const ist = istantanee.pop(); fermaTimer();
            const rip = JSON.parse(ist.dati);
            S = { ...rip, listone: S.listone, log: S.log, archivio: S.archivio, albo: S.albo, meta: S.meta };
            if (S.asta && !S.asta.conclusa) { S.inPausa = true; S.asta.residuoPausa = S.asta.residuoPausa || S.config.timer * 1000; S.asta.scadenza = null; }
            log(`↩️ Annullato: ${ist.etichetta}`, 'annulla'); backup('annulla');
        });
        master('modifica_crediti', ({ squadra: n, crediti }) => {
            const sq = S.squadre[n]; const v = intero(crediti);
            if (!sq || !Number.isFinite(v) || v < 0) return 'Valore non valido';
            istantanea(`Crediti di ${n}`);
            log(`✏️ Crediti di ${n}: ${sq.crediti} → ${v}`); sq.crediti = v;
        });
        // crediti di più squadre in una volta: { valori: { nomeSquadra: crediti } }
        master('crediti_squadre', ({ valori }) => {
            if (!valori || typeof valori !== 'object') return 'Dati non validi';
            const modifiche = [];
            for (const [n, x] of Object.entries(valori)) {
                const sq = S.squadre[n]; if (!sq) return `Squadra non trovata: ${n}`;
                const v = intero(x); if (!Number.isFinite(v) || v < 0 || v > 100000) return `Crediti non validi per ${n}`;
                if (v !== sq.crediti) modifiche.push([sq, v]);
            }
            if (!modifiche.length) return;
            istantanea('Crediti squadre');
            modifiche.forEach(([sq, v]) => { log(`✏️ Crediti di ${sq.nomeSquadra}: ${sq.crediti} → ${v}`); sq.crediti = v; });
            if (S.fase === 'chiamata') verificaTurno();
        });
        master('personalizza_squadra', ({ squadra: n, ...d }) => {
            const sq = S.squadre[n]; if (!sq) return 'Squadra non trovata';
            return personalizza(sq, d);
        });
        // scollega i telefoni entrati in una squadra; con nuovoCodice cambia anche il codice segreto
        master('scollega_squadra', ({ squadra: n, nuovoCodice }) => {
            const sq = S.squadre[n]; if (!sq) return 'Squadra non trovata';
            if (nuovoCodice) { let c; do { c = String(crypto.randomInt(1000, 10000)); } while (c === sq.codice); sq.codice = c; }
            let quanti = 0;
            socketsLega().forEach(s => { if (s.nomeSquadra === n) { s.nomeSquadra = null; s.emit('scollegata'); quanti++; } });
            online[n] = 0;
            log(`🔌 ${n}: ${quanti} telefon${quanti === 1 ? 'o scollegato' : 'i scollegati'} dal Master` + (nuovoCodice ? ', nuovo codice segreto.' : '.'));
        });
        master('modifica_costo', ({ squadra: n, id: gid, costo, aggiustaCrediti }) => {
            const sq = S.squadre[n]; if (!sq) return 'Squadra non trovata';
            const acq = sq.acquisti.find(a => String(a.id) === String(gid)); if (!acq) return 'Giocatore non in rosa';
            const v = intero(costo); if (!Number.isFinite(v) || v < 0) return 'Costo non valido';
            const diff = v - (acq.costo || 0);
            if (aggiustaCrediti && sq.crediti - diff < 0) return `${n} ha solo ${sq.crediti} CR`;
            istantanea(`Costo di ${acq.nome}`);
            log(`✏️ ${acq.nome} (${n}): costo ${acq.costo} → ${v}` + (aggiustaCrediti && diff ? `, crediti ${sq.crediti} → ${sq.crediti - diff}` : ''));
            acq.costo = v; if (aggiustaCrediti) sq.crediti -= diff;
            const voce = [...S.storico].reverse().find(x => x.squadra === n && String(x.id) === String(gid)); if (voce) voce.costo = v;
        });
        master('regole_riparazione', opz => {
            if (!S.riparazione) return 'Nessuna asta di riparazione in corso';
            const regole = ['costo', 'meta', 'quotazione', 'max', 'zero'];
            if (opz.rimborso != null) { if (!regole.includes(opz.rimborso)) return 'Regola non valida'; S.riparazione.rimborso = opz.rimborso; }
            if (opz.rimborsoCeduti != null) { if (!regole.includes(opz.rimborsoCeduti)) return 'Regola non valida'; S.riparazione.rimborsoCeduti = opz.rimborsoCeduti; }
            if (opz.maxSvincoli != null) {
                const m = intero(opz.maxSvincoli); if (!(m >= 0)) return 'Valore non valido';
                S.riparazione.maxSvincoli = m;
                if (m) Object.values(S.squadre).forEach(sq => { if ((sq.svincoli || []).length > m) { sq.svincoli = sq.svincoli.slice(0, m); sq.svincoliConfermati = false; } });
            }
            log('🔧 Regole della riparazione aggiornate.');
        });
        master('assegna_diretta', ({ squadra: n, id: gid, costo }) => {
            const sq = S.squadre[n]; const g = trovaGiocatore(gid); costo = intero(costo);
            if (!sq || !g) return 'Squadra o giocatore non trovati';
            if (S.fase === 'asta' && S.asta && String(S.asta.giocatoreId) === String(g.Id)) return 'Questo giocatore è all\'asta adesso';
            const prop = proprietario(g.Id); if (prop) return `${g.Nome} è già di ${prop}`;
            if (!Number.isFinite(costo) || costo < 0) return 'Costo non valido';
            if (slotLiberiRuolo(sq, g.Ruolo) < 1) return `${n} ha già tutti i ${NOMI_RUOLI[g.Ruolo]}`;
            if (costo > sq.crediti) return `${n} ha solo ${sq.crediti} CR`;
            istantanea(`${g.Nome} → ${n} (manuale)`);
            assegna(n, g, costo, 'manuale');
            log(`🧾 Il Master assegna ${g.Nome} a ${n} per ${costo} CR`, 'acquisto');
            flash({ tipo: 'aggiudicato', msg: `${g.Nome} a ${n} per ${costo} CR!`, squadra: n, giocatore: g.Nome, ruolo: g.Ruolo, costo, stima: consiglio(g).stima });
            if (S.fase !== 'asta') verificaTurno();
            controllaTerzoPortiere(n); backup('manuale');
        });
        master('rimuovi_giocatore', ({ squadra: n, id: gid, rimborso: rimb }) => {
            const sq = S.squadre[n]; if (!sq) return 'Squadra non trovata';
            const i = sq.acquisti.findIndex(a => String(a.id) === String(gid)); if (i < 0) return 'Giocatore non in rosa';
            const acq = sq.acquisti[i];
            const r = rimb == null || rimb === '' ? acq.costo : intero(rimb);
            if (!Number.isFinite(r) || r < 0) return 'Rimborso non valido';
            istantanea(`Svincolo ${acq.nome} da ${n}`);
            sq.acquisti.splice(i, 1); sq.crediti += r;
            log(`❌ ${acq.nome} tolto a ${n} (+${r} CR)`, 'svincolo');
            if (S.fase === 'fine') { S.fase = 'chiamata'; if (!chiamataLibera()) S.faseRuolo = acq.ruolo; S.indiceTurno = S.ordine.indexOf(n) - 1; passaTurno(); }
        });
        master('elimina_squadra', n => {
            if (!S.squadre[n]) return 'Squadra non trovata';
            istantanea(`Eliminazione ${n}`);
            const turnoPrima = turnoDi(), a = S.asta;
            if (a && (a.vincente === n || a.chiamante === n)) { fermaTimer(); S.asta = null; S.fase = 'chiamata'; log('⚠️ Asta annullata (squadra eliminata).'); }
            delete S.squadre[n];
            const idxEl = S.ordine.indexOf(n);
            S.ordine = S.ordine.filter(x => x !== n);
            if (S.asta) {
                delete S.asta.partecipanti[n]; if (S.asta.buste) delete S.asta.buste[n];
                const t = S.asta.turnoDi;
                S.asta.idxTurno = S.ordine.indexOf(S.asta.vincente);
                if (t === n) passaTurnoAsta(); else if (t) S.asta.idxTurno = S.ordine.indexOf(t);
            }
            if (S.fase === 'chiamata') {
                if (turnoPrima && turnoPrima !== n) S.indiceTurno = S.ordine.indexOf(turnoPrima);
                else { S.indiceTurno = idxEl - 1; passaTurno(); }
                verificaTurno();
            }
            socketsLega().forEach(s => { if (s.nomeSquadra === n) { s.nomeSquadra = null; s.emit('eliminata'); } });
            delete online[n];
            log(`🚨 ${n} eliminata dal Master.`);
            controllaSvincoliPronti();
        });
        master('campione', ({ stagione, squadra: n }) => {
            stagione = String(stagione || '').slice(0, 12); if (!stagione) return 'Stagione non valida';
            if (n) S.albo[stagione] = pulisciNome(n); else delete S.albo[stagione];
            if (n) log(`🏆 ${n} campione ${stagione}!`, 'fase');
        });
        master('archivia_ora', () => { registraStagione(); log('📚 Stagione salvata nello storico.'); });
        master('reset', opz => {
            fermaTimer(); backup('pre_reset');
            if (S.fase !== 'setup' && Object.values(S.squadre).some(s => s.acquisti.length)) registraStagione();
            const v = S; opz = opz || {};
            // svuota tutto = reset dell'app: niente squadre (i telefoni rientrano scegliendo di nuovo) e, a scelta,
            // anche listone, storico/albo e impostazioni. Il PIN resta.
            const tutto = !!opz.tutto;
            S = statoVuoto(tutto && opz.listone ? [] : v.listone);
            Object.assign(S, {
                config: tutto && opz.impostazioni ? S.config : v.config,
                meta: { ...v.meta, resetIl: Date.now(), listoneSvuotato: tutto && opz.listone ? true : v.meta.listoneSvuotato },
                archivio: tutto && opz.storico ? [] : v.archivio, albo: tutto && opz.storico ? {} : v.albo
            });
            if (tutto) opz.tieniSquadre = false;
            if (opz.tieniSquadre) {
                Object.values(v.squadre).forEach(sq => { S.squadre[sq.nomeSquadra] = { nomeSquadra: sq.nomeSquadra, codice: sq.codice, crediti: S.config.crediti, acquisti: [], colore: sq.colore, stemma: sq.stemma, bot: sq.bot, push: sq.push }; });
                S.ordine = v.ordine.filter(n => S.squadre[n]);
            } else {
                socketsLega().forEach(s => { s.nomeSquadra = null; });
                Object.keys(online).forEach(k => delete online[k]);
            }
            istantanee = [];
            log(tutto ? '🧹 App svuotata: si riparte da zero.' : '💣 Nuova asta: tutto azzerato.', 'fase');
            if (tutto) inviaListone();
            stanza().emit('server_resettato', { tieniSquadre: !!opz.tieniSquadre, tutto });
        });
        master('importa_backup', dati => {
            if (S.fase === 'asta') return 'C\'è un\'asta in corso';
            if (!dati) return 'File vuoto';
            istantanea('Import backup'); fermaTimer();
            if (dati.versione >= 2 && dati.squadre) {
                const listone = dati.listone && dati.listone.length ? dati.listone : S.listone;
                const meta = S.meta;
                S = { ...statoVuoto(listone), ...dati, listone, meta, config: { ...CONFIG_DEFAULT, ...dati.config, tettoReparto: { ...CONFIG_DEFAULT.tettoReparto, ...(dati.config || {}).tettoReparto } } };
                S.versione = 3; S.scambi = S.scambi || []; S.archivio = S.archivio || []; S.albo = S.albo || {};
                if (S.asta && !S.asta.conclusa) { S.inPausa = true; S.asta.residuoPausa = S.asta.residuoPausa || S.config.timer * 1000; S.asta.scadenza = null; }
                inviaListone();
            } else if (Array.isArray(dati)) { // vecchia versione 1
                S.squadre = {}; S.ordine = [];
                dati.forEach(v => {
                    const nome = pulisciNome(v.nomeSquadra); if (!nome) return;
                    const acquisti = (v.acquisti || []).map(a => {
                        const g = (a.id && trovaGiocatore(a.id)) || S.listone.find(x => x.Nome === a.nome && x.Ruolo === a.ruolo);
                        return { id: String(g ? g.Id : a.id), nome: a.nome, ruolo: a.ruolo, squadra: g ? g.Squadra : '?', costo: intero(a.costo) || 0, quando: Date.now(), nota: 'import' };
                    });
                    S.squadre[nome] = { nomeSquadra: nome, codice: String(crypto.randomInt(1000, 10000)), crediti: intero(v.crediti) || 0, acquisti };
                    S.ordine.push(nome);
                });
                S.fase = 'setup'; S.asta = null; S.indiceTurno = -1;
            } else return 'Formato backup non riconosciuto';
            log('📥 Backup importato.'); backup('import');
        });
        socket.on('esporta', (tipo, ack) => {
            if (!socket.isMaster) return rispondi(ack, 'Azione riservata al Master');
            try { rispondi(ack, null, esporta(tipo)); } catch (e) { console.error(e); rispondi(ack, 'Errore export: ' + e.message); }
        });
    }

    // Rose lette da Excel (leggiRose) -> squadre della lega. I giocatori sono abbinati al listone per nome;
    // il ruolo si ricava dalla posizione nella rosa (P, D, C, A secondo i limiti) quando il nome è ambiguo
    // o il giocatore non è nel listone: in quel caso viene aggiunto al listone (le rose sono quelle comprate
    // davvero, quindi non sono "fuori lista"; lo diventano solo se manca nel listone di gennaio caricato dopo). Le squadre già presenti con lo stesso
    // nome tengono codice, crediti, colore, stemma e notifiche; quelle nuove partono da 0 crediti.
    function importaRose(rose) {
        const norm = s => String(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]/g, '');
        const perNome = new Map();
        S.listone.forEach(g => { const k = norm(g.Nome); perNome.set(k, (perNome.get(k) || []).concat(g)); });
        const lim = S.config.limiti, totRosa = RUOLI.reduce((s, r) => s + lim[r], 0);
        const ruoloDaPosizione = (i, n) => { if (n !== totRosa) return null; let s = 0; for (const r of RUOLI) { s += lim[r]; if (i < s) return r; } return null; };
        const fuoriLista = [], ambigui = [], scartati = [], doppi = [], aggiunti = [];
        const presi = new Map();
        const nuove = {}, ordine = [];
        istantanea('Import rose'); fermaTimer();
        for (const r of rose) {
            let nome = pulisciNome(r.nome) || `Squadra ${ordine.length + 1}`;
            while (nuove[nome]) nome = pulisciNome(nome.slice(0, 21) + ' ' + (ordine.length + 1));
            const vecchia = Object.values(S.squadre).find(s => s.nomeSquadra.toLowerCase() === nome.toLowerCase());
            const acquisti = [];
            r.giocatori.forEach((p, i) => {
                const pos = ruoloDaPosizione(i, r.giocatori.length);
                const cand = perNome.get(norm(p.nome)) || [];
                const conRuolo = pos ? cand.filter(g => g.Ruolo === pos) : cand;
                let g = conRuolo.length === 1 ? conRuolo[0] : (!pos && cand.length === 1 ? cand[0] : null);
                if (!g && conRuolo.length > 1) { g = conRuolo[0]; ambigui.push(`${p.nome} (${nome})`); }
                if (!g && pos && cand.length === 1) g = cand[0]; // stesso nome ma ruolo diverso dalla posizione: vale il listone
                let acq;
                if (g) acq = { id: String(g.Id), nome: g.Nome, ruolo: g.Ruolo, squadra: g.Squadra, costo: p.costo, quando: Date.now(), nota: 'import' };
                else if (pos) { // non è nel listone: lo aggiungo, perché è stato comprato davvero
                    const nuovo = { Id: 'x-' + norm(p.nome) + (aggiunti.some(x => x.Id === 'x-' + norm(p.nome)) ? '-' + (ordine.length + 1) : ''), Nome: p.nome, Ruolo: pos, RuoloMantra: '', Squadra: '-', Quotazione: 1, QuotazioneIniziale: null, FVM: null, Titolarita: null };
                    aggiunti.push(nuovo);
                    acq = { id: nuovo.Id, nome: p.nome, ruolo: pos, squadra: '-', costo: p.costo, quando: Date.now(), nota: 'import' }; fuoriLista.push(`${p.nome} (${nome})`);
                }
                else { scartati.push(`${p.nome} (${nome})`); return; }
                if (presi.has(acq.id)) { doppi.push(`${acq.nome} (${presi.get(acq.id)} e ${nome})`); return; }
                presi.set(acq.id, nome);
                acquisti.push(acq);
            });
            nuove[nome] = vecchia
                ? { ...vecchia, nomeSquadra: nome, acquisti, svincoli: [], svincoliConfermati: false, ritirato: false, propostaTerzoP: null }
                : { nomeSquadra: nome, codice: String(crypto.randomInt(1000, 10000)), crediti: 0, acquisti };
            ordine.push(nome);
        }
        socketsLega().forEach(s => { if (s.nomeSquadra && !nuove[s.nomeSquadra]) s.nomeSquadra = null; });
        S.squadre = nuove; S.ordine = ordine;
        if (aggiunti.length) { S.listone = S.listone.filter(g => !aggiunti.some(x => x.Id === g.Id)).concat(aggiunti); inviaListone(); }
        S.modalita = 'riparazione'; S.fase = 'setup'; S.faseRuolo = 'P'; S.asta = null; S.inPausa = false; // rose importate = si prepara una riparazione
        S.indiceTurno = -1; S.passiDiFila = 0; S.riparazione = null; S.storico = []; S.scambi = [];
        const nGioc = ordine.reduce((s, n) => s + nuove[n].acquisti.length, 0);
        log(`📋 Rose importate: ${ordine.length} squadre, ${nGioc} giocatori.` + (fuoriLista.length ? ` ➕ Aggiunti al listone: ${fuoriLista.join(', ')}` : ''), 'fase');
        backup('import_rose');
        return { squadre: ordine.length, giocatori: nGioc, fuoriLista, ambigui, scartati, doppi };
    }

    function esporta(tipo) {
        const data = new Date().toISOString().slice(0, 10);
        const lega = S.config.nomeLega.replace(/[^a-z0-9]+/gi, '_');
        const squadre = S.ordine.map(n => S.squadre[n]).filter(Boolean);
        if (tipo === 'json') {
            const { meta, ...resto } = S;
            const pulito = { ...resto, squadre: Object.fromEntries(Object.entries(S.squadre).map(([k, v]) => { const { push: _p, _umore, ...r } = v; return [k, r]; })) };
            return { nome: `Backup_${lega}_${data}.json`, mime: 'application/json', base64: Buffer.from(JSON.stringify(pulito)).toString('base64') };
        }
        if (tipo === 'csv_leghe') {
            const righe = [];
            squadre.forEach((sq, i) => { if (i > 0) righe.push('$,$,$'); RUOLI.forEach(r => sq.acquisti.filter(a => a.ruolo === r).forEach(a => righe.push(`${sq.nomeSquadra.replace(/,/g, ' ')},${a.id},${a.costo}`))); });
            return { nome: `Rose_${lega}_LegheFantacalcio.csv`, mime: 'text/csv', base64: Buffer.from(righe.join('\r\n')).toString('base64') };
        }
        const fogli = [];
        fogli.push({ nome: 'Riepilogo', larghezze: [26, 12, 10, 8, 8, 8, 8, 10], righe: [['Squadra', 'Crediti residui', 'Spesi', 'P', 'D', 'C', 'A', 'Giocatori'], ...squadre.map(sq => { const p = squadraPubblica(sq); return [sq.nomeSquadra, sq.crediti, p.spesi, p.slot.P, p.slot.D, p.slot.C, p.slot.A, sq.acquisti.length]; })] });
        fogli.push({ nome: 'Tutte le rose', larghezze: [26, 10, 8, 24, 14, 8, 10], righe: [['Squadra', 'Id', 'Ruolo', 'Calciatore', 'Squadra Serie A', 'Costo', 'Quotazione'], ...squadre.flatMap(sq => RUOLI.flatMap(r => sq.acquisti.filter(a => a.ruolo === r).map(a => { const g = trovaGiocatore(a.id); return [sq.nomeSquadra, Number(a.id) || a.id, a.ruolo, a.nome, g ? g.Squadra : (a.squadra || ''), a.costo, g ? g.Quotazione : '']; })))] });
        squadre.forEach(sq => fogli.push({ nome: sq.nomeSquadra, larghezze: [8, 24, 14, 8, 10], righe: [['Ruolo', 'Calciatore', 'Squadra', 'Costo', 'Quotazione'], ...RUOLI.flatMap(r => sq.acquisti.filter(a => a.ruolo === r).map(a => { const g = trovaGiocatore(a.id); return [a.ruolo, a.nome, g ? g.Squadra : (a.squadra || ''), a.costo, g ? g.Quotazione : '']; })), [], ['', 'Crediti residui', '', sq.crediti]] }));
        fogli.push({ nome: 'Cronologia', larghezze: [10, 26, 24, 8, 8], righe: [['Ora', 'Squadra', 'Calciatore', 'Ruolo', 'Costo'], ...S.storico.map(s => [new Date(s.quando).toLocaleTimeString('it-IT'), s.squadra, s.nome, s.ruolo, s.costo])] });
        if (S.scambi.some(s => s.stato === 'fatto')) fogli.push({ nome: 'Scambi', larghezze: [18, 22, 30, 22, 30, 10], righe: [['Data', 'Da', 'Dà', 'A', 'Dà', 'Crediti'], ...S.scambi.filter(s => s.stato === 'fatto').map(s => [new Date(s.chiusoIl).toLocaleString('it-IT'), s.da, (s.nomiDai || []).join(', '), s.a, (s.nomiRicevi || []).join(', '), s.crediti])] });
        return { nome: `Rose_${lega}_${data}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: scriviXlsx(fogli).toString('base64') };
    }

    return {
        id, collega, salvaOra, get S() { return S; }, get ultimoUso() { return ultimoUso; },
        get pin() { return S.meta.pin; }, get nome() { return S.config.nomeLega; },
        caricaListoneDaBuffer(buf, nome) { S.listone = leggiListone(buf, nome); },
        nSquadre: () => Object.keys(S.squadre).length
    };
}

module.exports = { creaLega, EMOJI_REAZIONI, STEMMI, CONFIG_DEFAULT };
