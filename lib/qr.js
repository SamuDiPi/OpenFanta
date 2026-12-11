// Generatore QR code minimale (byte mode, correzione errori L, versioni 1-10). Nessuna dipendenza.
const VERSIONI = { // [totaleCodewords, ecPerBlocco, [[numBlocchi, datiPerBlocco], ...]]
    1: [26, 7, [[1, 19]]], 2: [44, 10, [[1, 34]]], 3: [70, 15, [[1, 55]]], 4: [100, 20, [[1, 80]]],
    5: [134, 26, [[1, 108]]], 6: [172, 18, [[2, 68]]], 7: [196, 20, [[2, 78]]], 8: [242, 24, [[2, 97]]],
    9: [292, 30, [[2, 116]]], 10: [346, 18, [[2, 68], [2, 69]]]
};
const ALLINEAMENTO = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const RESTO = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 };

// Galois field 256
const EXP = new Array(512), LOG = new Array(256);
(() => { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
const gmul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];
function generatore(n) {
    let g = [1];
    for (let i = 0; i < n; i++) {
        const ng = new Array(g.length + 1).fill(0);
        for (let j = 0; j < g.length; j++) { ng[j] ^= g[j]; ng[j + 1] ^= gmul(g[j], EXP[i]); }
        g = ng;
    }
    return g;
}
function reedSolomon(dati, n) {
    const g = generatore(n);
    const res = dati.concat(new Array(n).fill(0));
    for (let i = 0; i < dati.length; i++) {
        const coef = res[i];
        if (coef !== 0) for (let j = 0; j < g.length; j++) res[i + j] ^= gmul(g[j], coef);
    }
    return res.slice(dati.length);
}

function bch(dati, poly, bitPoly) {
    let v = dati << (bitPoly - 1);
    const lunghezza = n => n.toString(2).length;
    while (lunghezza(v) >= bitPoly) v ^= poly << (lunghezza(v) - bitPoly);
    return v;
}

function codifica(testo) {
    const bytes = Array.from(Buffer.from(String(testo), 'utf8'));
    let ver = 0;
    for (let v = 1; v <= 10; v++) {
        const capacita = VERSIONI[v][2].reduce((s, [n, d]) => s + n * d, 0);
        const bits = 4 + (v < 10 ? 8 : 16) + bytes.length * 8;
        if (bits <= capacita * 8) { ver = v; break; }
    }
    if (!ver) throw new Error('Testo troppo lungo per il QR');
    const [, ecN, gruppi] = VERSIONI[ver];
    const capacita = gruppi.reduce((s, [n, d]) => s + n * d, 0);
    // flusso di bit
    const bit = [];
    const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bit.push((val >>> i) & 1); };
    push(0b0100, 4); push(bytes.length, ver < 10 ? 8 : 16);
    bytes.forEach(b => push(b, 8));
    push(0, Math.min(4, capacita * 8 - bit.length));
    while (bit.length % 8) bit.push(0);
    const cw = [];
    for (let i = 0; i < bit.length; i += 8) cw.push(parseInt(bit.slice(i, i + 8).join(''), 2));
    for (let p = 0; cw.length < capacita; p++) cw.push(p % 2 ? 0x11 : 0xEC);
    // blocchi
    const blocchi = [], ecBlocchi = [];
    let k = 0;
    for (const [n, d] of gruppi) for (let i = 0; i < n; i++) { const b = cw.slice(k, k + d); k += d; blocchi.push(b); ecBlocchi.push(reedSolomon(b, ecN)); }
    const finale = [];
    const maxD = Math.max(...blocchi.map(b => b.length));
    for (let i = 0; i < maxD; i++) blocchi.forEach(b => { if (i < b.length) finale.push(b[i]); });
    for (let i = 0; i < ecN; i++) ecBlocchi.forEach(b => finale.push(b[i]));

    // matrice
    const size = ver * 4 + 17;
    const M = Array.from({ length: size }, () => new Array(size).fill(null));
    const riservato = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (r, c, v, ris = true) => { if (r >= 0 && r < size && c >= 0 && c < size) { M[r][c] = v; if (ris) riservato[r][c] = true; } };
    const finder = (r0, c0) => {
        for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
            const dentro = r >= 0 && r <= 6 && c >= 0 && c <= 6;
            const v = dentro && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
            set(r0 + r, c0 + c, v ? 1 : 0);
        }
    };
    finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
    for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0 ? 1 : 0); set(i, 6, i % 2 === 0 ? 1 : 0); }
    const pos = ALLINEAMENTO[ver];
    for (const r of pos) for (const c of pos) {
        const ultimo = pos[pos.length - 1];
        if ((r === 6 && c === 6) || (r === 6 && c === ultimo) || (r === ultimo && c === 6)) continue; // sopra i finder
        for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++)
            set(r + dr, c + dc, (Math.max(Math.abs(dr), Math.abs(dc)) !== 1) ? 1 : 0);
    }
    set(size - 8, 8, 1); // modulo scuro
    // riserva aree formato/versione
    for (let i = 0; i < 9; i++) { if (!riservato[8][i]) set(8, i, 0); if (!riservato[i][8]) set(i, 8, 0); }
    for (let i = 0; i < 8; i++) { set(8, size - 1 - i, 0); set(size - 1 - i, 8, 0); }
    set(size - 8, 8, 1);
    if (ver >= 7) for (let i = 0; i < 18; i++) { set(Math.floor(i / 3), size - 11 + (i % 3), 0); set(size - 11 + (i % 3), Math.floor(i / 3), 0); }

    // posiziona dati
    const dataBits = [];
    finale.forEach(b => { for (let i = 7; i >= 0; i--) dataBits.push((b >>> i) & 1); });
    for (let i = 0; i < RESTO[ver]; i++) dataBits.push(0);
    let idx = 0, su = true;
    for (let col = size - 1; col > 0; col -= 2) {
        if (col === 6) col = 5;
        for (let i = 0; i < size; i++) {
            const r = su ? size - 1 - i : i;
            for (let dc = 0; dc < 2; dc++) {
                const c = col - dc;
                if (!riservato[r][c]) M[r][c] = idx < dataBits.length ? dataBits[idx++] : 0;
            }
        }
        su = !su;
    }

    const maschere = [
        (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
        (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => (r * c) % 2 + (r * c) % 3 === 0,
        (r, c) => ((r * c) % 2 + (r * c) % 3) % 2 === 0, (r, c) => ((r + c) % 2 + (r * c) % 3) % 2 === 0
    ];
    const scriviFormato = (Q, mask) => {
        const dati = (0b01 << 3) | mask; // livello L = 01
        const f = ((dati << 10) | bch(dati, 0x537, 11)) ^ 0x5412;
        const b = i => (f >>> i) & 1;
        for (let i = 0; i <= 5; i++) Q[8][i] = b(14 - i);
        Q[8][7] = b(8); Q[8][8] = b(7); Q[7][8] = b(6);
        for (let i = 9; i <= 14; i++) Q[14 - i][8] = b(14 - i);
        for (let i = 0; i <= 7; i++) Q[size - 1 - i][8] = b(14 - i);
        for (let i = 8; i <= 14; i++) Q[8][size - 15 + i] = b(14 - i);
        Q[size - 8][8] = 1;
        if (ver >= 7) {
            const v = (ver << 12) | bch(ver, 0x1f25, 13);
            for (let i = 0; i < 18; i++) {
                const bit = (v >>> i) & 1;
                Q[Math.floor(i / 3)][size - 11 + (i % 3)] = bit;
                Q[size - 11 + (i % 3)][Math.floor(i / 3)] = bit;
            }
        }
    };
    const penalita = Q => {
        let p = 0;
        for (let pass = 0; pass < 2; pass++) for (let i = 0; i < size; i++) {
            let run = 1;
            for (let j = 1; j < size; j++) {
                const a = pass ? Q[j][i] : Q[i][j], b = pass ? Q[j - 1][i] : Q[i][j - 1];
                if (a === b) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1;
            }
        }
        for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) {
            const v = Q[r][c]; if (v === Q[r][c + 1] && v === Q[r + 1][c] && v === Q[r + 1][c + 1]) p += 3;
        }
        const pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
        for (let i = 0; i < size; i++) for (let j = 0; j <= size - 11; j++) {
            let h1 = true, h2 = true, v1 = true, v2 = true;
            for (let k = 0; k < 11; k++) {
                if (Q[i][j + k] !== pat1[k]) h1 = false; if (Q[i][j + k] !== pat2[k]) h2 = false;
                if (Q[j + k][i] !== pat1[k]) v1 = false; if (Q[j + k][i] !== pat2[k]) v2 = false;
            }
            p += 40 * (h1 + h2 + v1 + v2);
        }
        let scuri = 0; Q.forEach(r => r.forEach(v => scuri += v));
        p += Math.floor(Math.abs(scuri * 100 / (size * size) - 50) / 5) * 10;
        return p;
    };
    let migliore = null, best = Infinity;
    for (let m = 0; m < 8; m++) {
        const Q = M.map((riga, r) => riga.map((v, c) => (!riservato[r][c] && maschere[m](r, c)) ? v ^ 1 : v));
        scriviFormato(Q, m);
        const p = penalita(Q);
        if (p < best) { best = p; migliore = Q; }
    }
    return migliore;
}

function qrSvg(testo, { colore = '#000', sfondo = '#fff', margine = 3 } = {}) {
    const M = codifica(testo);
    const n = M.length + margine * 2;
    let path = '';
    M.forEach((riga, r) => riga.forEach((v, c) => { if (v) path += `M${c + margine} ${r + margine}h1v1h-1z`; }));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="${sfondo}"/><path d="${path}" fill="${colore}"/></svg>`;
}

module.exports = { codifica, qrSvg };
