// Dove salvare i dati: file locali (default) oppure database Upstash Redis (gratuito, per l'uso online).
// Per usare Upstash basta impostare le variabili UPSTASH_REDIS_REST_URL e UPSTASH_REDIS_REST_TOKEN.
const fs = require('fs');
const path = require('path');

function archivioFile(dir) {
    fs.mkdirSync(path.join(dir, 'leghe'), { recursive: true });
    const file = chiave => chiave === 'impostazioni' ? path.join(dir, 'impostazioni.json') : path.join(dir, 'leghe', chiave.replace(/[^a-zA-Z0-9_-]/g, '') + '.json');
    return {
        tipo: 'file',
        ritardoSalvataggio: 300,
        async carica(chiave) { try { return JSON.parse(fs.readFileSync(file(chiave), 'utf8')); } catch (e) { return null; } },
        async salva(chiave, dati) {
            const f = file(chiave);
            fs.writeFileSync(f + '.tmp', JSON.stringify(dati));
            fs.renameSync(f + '.tmp', f);
        },
        salvaSubito(chiave, dati) { try { const f = file(chiave); fs.writeFileSync(f + '.tmp', JSON.stringify(dati)); fs.renameSync(f + '.tmp', f); } catch (e) { } },
        async elenco() { try { return fs.readdirSync(path.join(dir, 'leghe')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)); } catch (e) { return []; } },
        async elimina(chiave) { try { fs.unlinkSync(file(chiave)); } catch (e) { } }
    };
}

function archivioUpstash(url, token) {
    url = url.replace(/\/+$/, '');
    const cmd = async (...args) => {
        const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j.error) throw new Error('Upstash: ' + (j.error || r.status));
        return j.result;
    };
    const k = chiave => 'astafanta:' + chiave;
    return {
        tipo: 'upstash',
        ritardoSalvataggio: 3000, // al massimo un salvataggio ogni 3 secondi per lega
        async carica(chiave) { const v = await cmd('GET', k(chiave)); return v ? JSON.parse(v) : null; },
        async salva(chiave, dati) {
            await cmd('SET', k(chiave), JSON.stringify(dati));
            if (chiave !== 'impostazioni') await cmd('SADD', 'astafanta:leghe', chiave);
        },
        salvaSubito(chiave, dati) { this.salva(chiave, dati).catch(() => { }); },
        async elenco() { return (await cmd('SMEMBERS', 'astafanta:leghe')) || []; },
        async elimina(chiave) { await cmd('DEL', k(chiave)); await cmd('SREM', 'astafanta:leghe', chiave); }
    };
}

function creaArchivio(dirDati) {
    const url = process.env.UPSTASH_REDIS_REST_URL, token = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (url && token) return archivioUpstash(url, token);
    return archivioFile(dirDati);
}

module.exports = { creaArchivio };
