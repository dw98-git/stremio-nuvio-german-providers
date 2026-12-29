'use strict';
// Serienstream-Zugangsdaten werden AES-256-GCM-verschlüsselt in die Konfigurations-URL gelegt: stateless wie
// der Rest der Konfiguration, aber ohne dass Passwort oder E-Mail aus der URL lesbar wären. Schlüssel: PROXY_SECRET.
const crypto = require('crypto');

const PREFIX = 'v1.';

function key() {
    const secret = process.env.PROXY_SECRET || '';
    return secret ? crypto.createHmac('sha256', secret).update('serienstream-login').digest() : null;
}

const loginAvailable = () => !!key();

function sealLogin(email, password) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const data = Buffer.concat([c.update(JSON.stringify([email, password]), 'utf8'), c.final()]);
    return PREFIX + Buffer.concat([iv, c.getAuthTag(), data]).toString('base64url');
}

// -> { email, password } oder null (leer, manipuliert oder mit anderem PROXY_SECRET erzeugt)
function openLogin(token) {
    const k = key();
    if (!k || typeof token !== 'string' || !token.startsWith(PREFIX)) return null;
    try {
        const buf = Buffer.from(token.slice(PREFIX.length), 'base64url');
        const d = crypto.createDecipheriv('aes-256-gcm', k, buf.subarray(0, 12), { authTagLength: 16 });
        d.setAuthTag(buf.subarray(12, 28));
        const [email, password] = JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
        return { email, password };
    } catch {
        return null;
    }
}

module.exports = { loginAvailable, sealLogin, openLogin };
