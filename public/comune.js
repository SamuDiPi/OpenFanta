// ===== ASTA FANTASCHIFIDO 2.0 — funzioni comuni =====
const RUOLI = ['P', 'D', 'C', 'A'];
const NOMI_RUOLI = { P: 'Portieri', D: 'Difensori', C: 'Centrocampisti', A: 'Attaccanti' };
const NOME_RUOLO = { P: 'Portiere', D: 'Difensore', C: 'Centrocampista', A: 'Attaccante' };
const COLORI_RUOLI = { P: '#ffc93c', D: '#35e08a', C: '#3d9bff', A: '#ff4d5e' };

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// orologio sincronizzato col server (per i timer)
let _scarto = 0;
const sincronizzaOra = now => { if (now) _scarto = now - Date.now(); };
const adesso = () => Date.now() + _scarto;

function toast(msg, tipo = '') {
    let box = $('#toasts');
    if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
    const t = document.createElement('div');
    t.className = 'toast ' + tipo; t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => { t.classList.add('esce'); setTimeout(() => t.remove(), 300); }, tipo === 'errore' ? 4200 : 2800);
}

// emit con risposta e messaggio d'errore automatico
function invia(socket, evento, dati) {
    return new Promise(res => {
        socket.emit(evento, dati, r => { if (r && !r.ok && r.errore) toast(r.errore, 'errore'); res(r || {}); });
    });
}

// ---------- suoni (sintetizzati, niente file) ----------
let _audio = null, audioAttivo = true;
function sbloccaAudio() { try { if (!_audio) _audio = new (window.AudioContext || window.webkitAudioContext)(); if (_audio.state === 'suspended') _audio.resume(); } catch (e) { } }
document.addEventListener('pointerdown', sbloccaAudio, { once: false, passive: true });
function nota(freq, durata = .15, tipo = 'sine', ritardo = 0, volume = .12) {
    if (!audioAttivo) return;
    try {
        sbloccaAudio(); if (!_audio) return;
        const t0 = _audio.currentTime + ritardo;
        const o = _audio.createOscillator(), g = _audio.createGain();
        o.type = tipo; o.frequency.setValueAtTime(freq, t0);
        g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(volume, t0 + .01);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + durata);
        o.connect(g); g.connect(_audio.destination); o.start(t0); o.stop(t0 + durata + .02);
    } catch (e) { }
}
const suoni = {
    turno: () => { nota(660, .12, 'triangle'); nota(990, .2, 'triangle', .12); },
    rilancio: () => nota(880, .09, 'square', 0, .05),
    tick: () => nota(1400, .04, 'square', 0, .04),
    aggiudicato: () => [523, 659, 784, 1047].forEach((f, i) => nota(f, .25, 'triangle', i * .09, .1)),
    fase: () => [392, 523, 659].forEach((f, i) => nota(f, .3, 'sawtooth', i * .12, .05)),
    errore: () => nota(180, .25, 'sawtooth', 0, .08)
};

// ---------- coriandoli ----------
function coriandoli(durata = 2600, quanti = 160) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const c = document.createElement('canvas');
    c.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:8500';
    document.body.appendChild(c);
    const ctx = c.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = innerWidth * dpr; c.height = innerHeight * dpr; ctx.scale(dpr, dpr);
    const colori = ['#d7ff3c', '#ff3d6e', '#3d9bff', '#ffc93c', '#35e08a', '#ffffff'];
    const p = Array.from({ length: quanti }, () => ({
        x: innerWidth / 2 + (Math.random() - .5) * innerWidth * .3, y: innerHeight * .35,
        vx: (Math.random() - .5) * 16, vy: -Math.random() * 16 - 4, r: Math.random() * 6 + 4,
        a: Math.random() * 6, va: (Math.random() - .5) * .4, col: colori[Math.random() * colori.length | 0]
    }));
    const t0 = performance.now();
    (function frame(t) {
        const k = (t - t0) / durata;
        ctx.clearRect(0, 0, innerWidth, innerHeight);
        p.forEach(q => {
            q.vy += .45; q.vx *= .99; q.x += q.vx; q.y += q.vy; q.a += q.va;
            ctx.save(); ctx.globalAlpha = Math.max(0, 1 - k * k); ctx.translate(q.x, q.y); ctx.rotate(q.a);
            ctx.fillStyle = q.col; ctx.fillRect(-q.r / 2, -q.r / 4, q.r, q.r / 2); ctx.restore();
        });
        if (k < 1) requestAnimationFrame(frame); else c.remove();
    })(t0);
}

// ---------- intermezzo (fascia che attraversa lo schermo) ----------
function intermezzo(testo, colore, grande = 64) {
    const d = document.createElement('div');
    d.className = 'intermezzo';
    d.innerHTML = `<div class="fascia" style="--c:${colore || 'var(--accento)'}"><div style="font-size:${grande}px">${esc(testo)}</div></div>`;
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 2700);
}

// ---------- anello del timer ----------
function anelloHTML(dim = 120, spessore = 10) {
    const r = (dim - spessore) / 2, circ = 2 * Math.PI * r;
    return `<div class="anello" style="width:${dim}px;height:${dim}px" data-circ="${circ}">
        <svg width="${dim}" height="${dim}"><circle class="traccia" cx="${dim / 2}" cy="${dim / 2}" r="${r}" fill="none" stroke-width="${spessore}"/>
        <circle class="barra" cx="${dim / 2}" cy="${dim / 2}" r="${r}" fill="none" stroke-width="${spessore}" stroke-dasharray="${circ}" stroke-dashoffset="0"/></svg>
        <div class="dentro"><div><div class="num secondi" style="font-size:${dim * .34}px;font-weight:800;line-height:1">--</div></div></div></div>`;
}
// stato dell'asta: c'è un conto alla rovescia attivo?
const timerAttivo = asta => !!(asta && !asta.conclusa && (asta.turnoDi || asta.tipo !== 'turni'));
// aggiorna un anello in base a scadenza/residuo. Ritorna i secondi rimasti.
function aggiornaAnello(el, asta, totaleSec, inPausa) {
    if (!el) return null;
    let ms;
    if (!timerAttivo(asta)) ms = 0;
    else if (inPausa || !asta.scadenza) ms = asta.residuoPausa || 0;
    else ms = Math.max(0, asta.scadenza - adesso());
    const totale = (asta && asta.durata) || totaleSec * 1000;
    const frazione = Math.max(0, Math.min(1, ms / totale));
    const circ = +el.dataset.circ;
    $('.barra', el).style.strokeDashoffset = String(circ * (1 - frazione));
    const sec = Math.ceil(ms / 1000);
    $('.secondi', el).textContent = timerAttivo(asta) ? sec : '✓';
    el.classList.toggle('urgente', sec <= 5 && timerAttivo(asta));
    return sec;
}

function scaricaBase64(nome, mime, base64) {
    const bin = atob(base64); const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([arr], { type: mime }));
    const a = document.createElement('a'); a.href = url; a.download = nome; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}

const iniziali = n => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
// colori e stemmi scelti dalle squadre (aggiornati a ogni stato)
let _pers = {};
function impostaPersonalizzazioni(squadre) { _pers = {}; (squadre || []).forEach(s => _pers[s.nomeSquadra] = { colore: s.colore, stemma: s.stemma, bot: s.bot }); }
function coloreSquadra(nome) {
    if (_pers[nome] && _pers[nome].colore) return _pers[nome].colore;
    let h = 0; for (const ch of String(nome)) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return `hsl(${h} 70% 55%)`;
}
const stemmaSquadra = nome => (_pers[nome] && _pers[nome].stemma) || null;
const avatarTesto = nome => stemmaSquadra(nome) || iniziali(nome);
const nomeConStemma = nome => (stemmaSquadra(nome) ? stemmaSquadra(nome) + ' ' : '') + nome;

// voce del banditore (sintesi vocale del browser)
let voceAttiva = false;
function annuncia(testo) {
    if (!voceAttiva || !('speechSynthesis' in window)) return;
    try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(testo);
        u.lang = 'it-IT'; u.rate = 1.02; u.pitch = 0.95;
        const voce = speechSynthesis.getVoices().find(v => /^it/i.test(v.lang));
        if (voce) u.voice = voce;
        speechSynthesis.speak(u);
    } catch (e) { }
}

// emoji che volano (reazioni)
function emojiVolante(e, etichetta, contenitore = document.body, grande = 64) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const d = document.createElement('div');
    const x = 8 + Math.random() * 84;
    d.style.cssText = `position:fixed;left:${x}%;bottom:-10px;z-index:7000;pointer-events:none;text-align:center;transition:none;font-size:${grande}px;line-height:1;filter:drop-shadow(0 6px 12px rgba(0,0,0,.5))`;
    d.innerHTML = `${esc(e)}${etichetta ? `<div style="font-size:${Math.max(11, grande / 4.5)}px;font-weight:800;color:#fff;background:rgba(0,0,0,.55);border-radius:99px;padding:2px 8px;margin-top:4px;white-space:nowrap">${esc(etichetta)}</div>` : ''}`;
    contenitore.appendChild(d);
    const dx = (Math.random() - .5) * 120, rot = (Math.random() - .5) * 40;
    d.animate([{ transform: 'translateY(0) scale(.6)', opacity: 0 }, { transform: `translate(${dx / 3}px,-25vh) scale(1.1) rotate(${rot / 2}deg)`, opacity: 1, offset: .2 }, { transform: `translate(${dx}px,-85vh) scale(1) rotate(${rot}deg)`, opacity: 0 }], { duration: 3200, easing: 'cubic-bezier(.2,.7,.4,1)' }).onfinish = () => d.remove();
}
const EMOJI_REAZIONI = ['🔥', '😂', '💸', '🤡', '😱', '👏', '🤑', '💀', '🍺', '🐐', '🙈', '⚽'];
const STEMMI = ['⚽', '🦁', '🐺', '🦅', '🐉', '🦈', '🐂', '🦊', '🐗', '🦄', '👑', '⚡', '🔥', '💀', '🍕', '🍺', '🚀', '🏴‍☠️', '🎩', '🐐', '🌋', '💎', '🛡️', '🐍'];
const PALETTE = ['#ff4d5e', '#ff8a3d', '#ffc93c', '#d7ff3c', '#35e08a', '#2dd4bf', '#3d9bff', '#6366f1', '#a855f7', '#ec4899', '#f5f5f5', '#8693ab'];
const LEGA = (new URLSearchParams(location.search).get('lega') || '').trim() || null;

const normalizza = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
