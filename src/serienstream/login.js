import { createGate } from './gate.js';

// Eine angemeldete Session (Cookie-Jar) je Konto, damit nicht jede Folge neu einloggt.
const TTL_MS = 60 * 60 * 1000;
const FAIL_TTL_MS = 5 * 60 * 1000;
const sessions = new Map();

export function session(base, auth) {
    const key = auth.email + '\n' + auth.password;
    let s = sessions.get(key);
    if (!s || Date.now() > s.until) {
        const jar = {};
        s = { until: Date.now() + TTL_MS };
        s.jar = createGate(base, jar).login(auth.email, auth.password)
            .then(ok => { if (!ok) throw new Error('Login abgelehnt'); return jar; })
            .catch(e => {
                console.error(`[Serienstream] ${e.message}`);
                s.until = Date.now() + FAIL_TTL_MS; // nicht bei jeder Folge erneut versuchen
                return null;
            });
        if (sessions.size >= 100) sessions.clear();
        sessions.set(key, s);
    }
    return s.jar;
}
