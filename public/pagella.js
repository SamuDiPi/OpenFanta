// ===== Pagella di fine asta: voti, affari, pacchi e immagine da condividere =====
function stimaAcquisto(a, crediti) {
    const mult = { P: 1.3, D: 1.4, C: 1.6, A: 1.8 }[a.ruolo] || 1.5;
    return Math.max(1, a.fvm != null ? Math.round(a.fvm * crediti / 1000) : Math.round((a.quotazione || 1) * mult * crediti / 500));
}
function calcolaPagella(st, mappaListone) {
    const C = st.config.crediti;
    const squadre = st.squadre.map(s => {
        const acq = s.acquisti.map(a => {
            const g = mappaListone && mappaListone.get(String(a.id));
            return { ...a, stima: stimaAcquisto(a, C), tit: g ? g.Titolarita : null };
        });
        const valore = acq.reduce((t, a) => t + a.stima, 0);
        const spesi = acq.reduce((t, a) => t + (a.costo || 0), 0);
        const conTit = acq.filter(a => a.tit != null);
        const titMedia = conTit.length ? conTit.reduce((t, a) => t + a.tit, 0) / conTit.length : 60;
        const rapporto = valore / Math.max(1, spesi);
        const affare = [...acq].filter(a => a.costo > 0).sort((x, y) => (y.stima - y.costo) - (x.stima - x.costo))[0] || null;
        const pacco = [...acq].sort((x, y) => (y.costo - y.stima) - (x.costo - x.stima))[0] || null;
        let voto = 6 + (Math.min(1.8, rapporto) - 1) * 4 + (titMedia - 60) / 18;
        if (s.slotLiberi > 0) voto -= Math.min(2, s.slotLiberi * 0.25);
        if (!acq.length) voto = 4;
        voto = Math.max(3, Math.min(10, Math.round(voto * 2) / 2));
        const giudizio = voto >= 9 ? 'Mercato da genio: gli altri stanno ancora piangendo.' : voto >= 8 ? 'Asta di livello, sapevi cosa stavi facendo.' : voto >= 7 ? 'Bene così: qualità e qualche colpo azzeccato.' : voto >= 6 ? 'Sufficiente. Niente follie, niente miracoli.' : voto >= 5 ? 'Qualche pacco di troppo… a gennaio si ripara.' : 'Asta da dimenticare. Il modificatore non ti salverà.';
        return { nome: s.nomeSquadra, voto, giudizio, valore, spesi, crediti: s.crediti, rapporto, titMedia: Math.round(titMedia), affare, pacco: pacco && pacco.costo > pacco.stima ? pacco : null, top: [...acq].sort((x, y) => y.costo - x.costo).slice(0, 3), giocatori: acq.length };
    }).sort((a, b) => b.voto - a.voto || b.rapporto - a.rapporto);
    const tutti = squadre.flatMap(s => s.top.concat(s.affare ? [s.affare] : [], s.pacco ? [s.pacco] : []).map(a => ({ ...a, sq: s.nome })));
    const unici = [...new Map(tutti.map(a => [a.id + a.sq, a])).values()];
    return {
        squadre,
        affareLega: unici.filter(a => a.costo > 0).sort((x, y) => (y.stima - y.costo) - (x.stima - x.costo))[0] || null,
        paccoLega: unici.sort((x, y) => (y.costo - y.stima) - (x.costo - x.stima))[0] || null,
        rosaPiuCara: [...squadre].sort((a, b) => b.spesi - a.spesi)[0] || null
    };
}

// ---------- disegno su canvas ----------
const FONT_T = '"Bahnschrift","DIN Alternate","Arial Narrow",system-ui,sans-serif';
function sfondoPagella(ctx, W, H) {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#0d1630'); g.addColorStop(1, '#04070d');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const r = ctx.createRadialGradient(W * .15, 0, 10, W * .15, 0, W * .9);
    r.addColorStop(0, 'rgba(215,255,60,.18)'); r.addColorStop(1, 'rgba(215,255,60,0)');
    ctx.fillStyle = r; ctx.fillRect(0, 0, W, H);
}
function testo(ctx, t, x, y, { size = 32, peso = 700, colore = '#eaf0fa', font = FONT_T, allinea = 'left', max } = {}) {
    ctx.font = `${peso} ${size}px ${font}`; ctx.fillStyle = colore; ctx.textAlign = allinea; ctx.textBaseline = 'alphabetic';
    let s = String(t);
    if (max) while (ctx.measureText(s).width > max && s.length > 2) s = s.slice(0, -2) + '…';
    ctx.fillText(s, x, y);
}
function coloreVoto(v) { return v >= 8 ? '#d7ff3c' : v >= 6.5 ? '#35e08a' : v >= 5.5 ? '#ffc93c' : '#ff4d5e'; }
function bolloVoto(ctx, x, y, r, v) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = coloreVoto(v); ctx.fill();
    testo(ctx, String(v).replace('.', ','), x, y + r * .36, { size: r * 1.0, peso: 900, colore: '#0a0f1a', allinea: 'center' });
}
function disegnaPagellaLega(st, p) {
    const W = 1080, n = p.squadre.length, H = Math.max(1350, 420 + n * 112 + 260);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d'); sfondoPagella(ctx, W, H);
    testo(ctx, 'PAGELLA DELL\'ASTA', 70, 120, { size: 30, colore: '#d7ff3c', peso: 800 });
    testo(ctx, st.config.nomeLega.toUpperCase(), 70, 200, { size: 76, peso: 900, max: W - 140 });
    testo(ctx, `Stagione ${st.config.stagione}${st.modalita === 'riparazione' ? ' · riparazione' : ''}`, 70, 250, { size: 30, colore: '#8693ab', peso: 600, font: 'system-ui,sans-serif' });
    let y = 320;
    p.squadre.forEach((s, i) => {
        ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.03)' : 'rgba(255,255,255,.06)';
        ctx.beginPath(); ctx.roundRect(50, y, W - 100, 96, 22); ctx.fill();
        testo(ctx, `${i + 1}`, 92, y + 62, { size: 38, colore: '#8693ab', peso: 800, allinea: 'center' });
        testo(ctx, nomeConStemma(s.nome), 140, y + 48, { size: 38, peso: 800, max: 600 });
        testo(ctx, `${s.spesi} CR spesi · valore stimato ${s.valore}${s.affare ? ` · affare: ${s.affare.nome}` : ''}`, 140, y + 82, { size: 22, colore: '#8693ab', peso: 500, font: 'system-ui,sans-serif', max: 760 });
        bolloVoto(ctx, W - 110, y + 48, 38, s.voto);
        y += 112;
    });
    y += 20;
    const box = (titolo, riga1, riga2, x, colore) => {
        ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.beginPath(); ctx.roundRect(x, y, 300, 170, 22); ctx.fill();
        testo(ctx, titolo, x + 24, y + 44, { size: 22, colore, peso: 800 });
        testo(ctx, riga1, x + 24, y + 96, { size: 32, peso: 800, max: 260 });
        testo(ctx, riga2, x + 24, y + 136, { size: 22, colore: '#8693ab', peso: 500, font: 'system-ui,sans-serif', max: 260 });
    };
    if (p.affareLega) box('💎 AFFARE', p.affareLega.nome, `${p.affareLega.sq} · ${p.affareLega.costo} CR`, 60, '#35e08a');
    if (p.paccoLega) box('📦 PACCO', p.paccoLega.nome, `${p.paccoLega.sq} · ${p.paccoLega.costo} CR`, 390, '#ff4d5e');
    if (p.rosaPiuCara) box('💸 SPENDACCIONE', p.rosaPiuCara.nome, `${p.rosaPiuCara.spesi} CR spesi`, 720, '#ffc93c');
    testo(ctx, 'Voti calcolati su valore stimato (FVM), prezzi pagati e titolarità.', W / 2, H - 40, { size: 20, colore: '#56607a', peso: 500, allinea: 'center', font: 'system-ui,sans-serif' });
    return c;
}
function disegnaPagellaSquadra(st, s) {
    const W = 1080, H = 1350;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d'); sfondoPagella(ctx, W, H);
    testo(ctx, `PAGELLA · ${st.config.nomeLega.toUpperCase()} ${st.config.stagione}`, 70, 110, { size: 28, colore: '#d7ff3c', peso: 800, max: W - 140 });
    ctx.fillStyle = coloreSquadra(s.nome); ctx.beginPath(); ctx.roundRect(70, 150, 150, 150, 38); ctx.fill();
    testo(ctx, avatarTesto(s.nome), 145, 252, { size: stemmaSquadra(s.nome) ? 84 : 64, peso: 900, colore: '#0a0f1a', allinea: 'center', font: stemmaSquadra(s.nome) ? 'system-ui' : FONT_T });
    let dim = 64; ctx.font = `900 ${dim}px ${FONT_T}`;
    while (dim > 34 && ctx.measureText(s.nome.toUpperCase()).width > 760) { dim -= 2; ctx.font = `900 ${dim}px ${FONT_T}`; }
    testo(ctx, s.nome.toUpperCase(), 250, 230, { size: dim, peso: 900, max: 760 });
    testo(ctx, `${s.giocatori} giocatori · ${s.spesi} CR spesi · ${s.crediti} rimasti`, 250, 280, { size: 26, colore: '#8693ab', peso: 500, font: 'system-ui,sans-serif' });
    bolloVoto(ctx, W / 2, 520, 160, s.voto);
    testo(ctx, s.giudizio, W / 2, 750, { size: 34, peso: 700, allinea: 'center', max: W - 120, font: 'system-ui,sans-serif' });
    let y = 820;
    const riga = (etich, val, col) => {
        ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.beginPath(); ctx.roundRect(70, y, W - 140, 92, 20); ctx.fill();
        testo(ctx, etich, 100, y + 58, { size: 28, colore: col, peso: 800 });
        testo(ctx, val, W - 100, y + 58, { size: 28, peso: 700, allinea: 'right', max: 600, font: 'system-ui,sans-serif' });
        y += 108;
    };
    riga('💰 Valore stimato rosa', `${s.valore} CR (${Math.round(s.rapporto * 100)}% della spesa)`, '#d7ff3c');
    if (s.affare) riga('💎 Affare', `${s.affare.nome} a ${s.affare.costo} (vale ~${s.affare.stima})`, '#35e08a');
    if (s.pacco) riga('📦 Pacco', `${s.pacco.nome} a ${s.pacco.costo} (vale ~${s.pacco.stima})`, '#ff4d5e');
    riga('🎯 Titolarità media', `${s.titMedia}%`, '#3d9bff');
    return c;
}
function condividiCanvas(canvas, nomeFile, titolo) {
    canvas.toBlob(async blob => {
        const file = new File([blob], nomeFile, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
            try { await navigator.share({ files: [file], title: titolo }); return; } catch (e) { if (e.name === 'AbortError') return; }
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = nomeFile; document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
    }, 'image/png');
}
