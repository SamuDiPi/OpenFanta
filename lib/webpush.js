// Notifiche push (standard Web Push: RFC 8291 cifratura aes128gcm + RFC 8292 VAPID)
// senza librerie esterne: usa solo crypto e fetch di Node (Node 18+).
const crypto = require('crypto');

const b64u = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const daB64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function generaChiaviVapid() {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    return { pubblica: b64u(ecdh.getPublicKey()), privata: b64u(ecdh.getPrivateKey()) };
}

function chiavePrivataKeyObject(vapid) {
    const pub = daB64u(vapid.pubblica);
    return crypto.createPrivateKey({
        key: { kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), d: vapid.privata },
        format: 'jwk'
    });
}

function jwtVapid(endpoint, vapid, contatto) {
    const aud = new URL(endpoint).origin;
    const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const payload = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contatto }));
    const firma = crypto.sign('sha256', Buffer.from(header + '.' + payload), { key: chiavePrivataKeyObject(vapid), dsaEncoding: 'ieee-p1363' });
    return header + '.' + payload + '.' + b64u(firma);
}

const hmac = (chiave, dati) => crypto.createHmac('sha256', chiave).update(dati).digest();

// Cifra il messaggio per un abbonamento (RFC 8291, un solo record)
function cifra(abbonamento, testo, _test = {}) {
    const uaPub = daB64u(abbonamento.keys.p256dh);
    const authSecret = daB64u(abbonamento.keys.auth);
    const ecdh = crypto.createECDH('prime256v1');
    if (_test.privata) ecdh.setPrivateKey(_test.privata); else ecdh.generateKeys();
    const asPub = ecdh.getPublicKey();
    const condiviso = ecdh.computeSecret(uaPub);
    const salt = _test.salt || crypto.randomBytes(16);

    const prkKey = hmac(authSecret, condiviso);
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub, Buffer.from([1])]);
    const ikm = hmac(prkKey, keyInfo);
    const prk = hmac(salt, ikm);
    const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).slice(0, 16);
    const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).slice(0, 12);

    const cifr = crypto.createCipheriv('aes-128-gcm', cek, nonce);
    const corpo = Buffer.concat([cifr.update(Buffer.concat([Buffer.from(testo, 'utf8'), Buffer.from([2])])), cifr.final(), cifr.getAuthTag()]);
    const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
    return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, corpo]);
}

// Invia: ritorna {ok, stato, scaduto}
async function invia(abbonamento, dati, vapid, contatto = 'mailto:asta@fantaschifido.local') {
    const corpo = cifra(abbonamento, JSON.stringify(dati));
    try {
        const r = await fetch(abbonamento.endpoint, {
            method: 'POST',
            headers: {
                'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream',
                TTL: '120',
                Urgency: 'high',
                Authorization: `vapid t=${jwtVapid(abbonamento.endpoint, vapid, contatto)}, k=${vapid.pubblica}`
            },
            body: corpo
        });
        return { ok: r.status >= 200 && r.status < 300, stato: r.status, scaduto: r.status === 404 || r.status === 410 };
    } catch (e) {
        return { ok: false, stato: 0, errore: e.message };
    }
}

module.exports = { generaChiaviVapid, invia, cifra, jwtVapid, b64u, daB64u };
