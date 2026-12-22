// SPDX-License-Identifier: Apache-2.0
// For the clients of Trino that cannot fetch a token themselves (NiFi's JDBC pool,
// Superset): a sidecar in the same pod. The client connects to http://localhost:8081
// without any login; the sidecar adds the service's own short-lived token, obtained as
// service-token.js does (same settings), and calls Trino over verified TLS.
// It listens on the pod's loopback address only, and serves Trino's client protocol only.
// Settings: those of service-token.js, plus
//   TRINO_URL (https://...), TRINO_CA_FILE, PROXY_PORT (default 8081)
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');
const httpmod = require('http');
const https = require('https');

const SOURCE = fs.readFileSync(path.join(__dirname, 'service-token.js'), 'utf8');
const store = new Map();
const kept = { get: (k) => store.get(k), set: (k, v) => store.set(k, v) };
// the node's code, unchanged: one source for the flows and for this proxy
const service = new Function('msg', 'env', 'node', 'global', 'crypto', 'fs', 'url', 'httpmod', 'https', SOURCE);
const token = (refresh) => new Promise((resolve, reject) => {
    const node = { warn: (m) => console.error(m), send: ([ok, no]) => (ok ? resolve(ok.trinoAuth) : reject(new Error(no.serviceTokenError))) };
    service({ trinoForceRefresh: refresh }, { get: (k) => process.env[k] }, node, kept, crypto, fs, url, httpmod, https);
});

const HOP = ['authorization', 'host', 'connection', 'transfer-encoding', 'content-length', 'accept-encoding', 'x-trino-user', 'x-trino-original-user',
    'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-forwarded-port', 'forwarded', 'cookie', 'proxy-authorization'];

function create({ trino, ca, maxBody = 32 * 1024 * 1024 }) {
    const agent = new https.Agent({ ca, keepAlive: true });
    const origin = new url.URL(trino).origin;
    const send = async (req, body, auth) => new Promise((resolve, reject) => {
        const headers = {};
        for (const [k, v] of Object.entries(req.headers)) if (!HOP.includes(k)) headers[k] = v;
        Object.assign(headers, { authorization: 'Bearer ' + auth.access_token, 'x-trino-user': auth.user, 'content-length': body.length });
        const r = https.request(origin + req.url, { method: req.method, headers, agent }, (res) => {
            const parts = [];
            res.on('data', (c) => parts.push(c));
            res.on('error', reject);
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
        });
        r.setTimeout(120000, () => r.destroy(new Error('Trino did not answer in 120 s')));
        r.on('error', reject);
        r.end(body);
    });
    return httpmod.createServer((req, res) => {
        const fail = (code, message) => { res.writeHead(code, { 'content-type': 'text/plain' }); res.end(message); };
        if (req.url === '/healthz') return fail(200, 'ok');
        const where = req.url.split('?')[0];
        if (!/^\/v1\/(statement|info|query)(\/|$)/.test(where) || /\/\.\.?(\/|$)|%2e|%2f|\\/i.test(where)) return fail(404, 'only Trino\'s client protocol');
        const parts = [];
        let size = 0;
        req.on('data', (c) => { size += c.length; if (size > maxBody) req.destroy(); else parts.push(c); });
        req.on('end', async () => {
            try {
                const body = Buffer.concat(parts);
                let a = await send(req, body, await token(false));
                if (a.status === 401) a = await send(req, body, await token(true));   // refused before it ran: safe to repeat
                const headers = {};
                for (const [k, v] of Object.entries(a.headers)) if (!['connection', 'transfer-encoding', 'content-length', 'www-authenticate', 'set-cookie'].includes(k)) headers[k] = v;
                // the next pages come back through here too
                const here = 'http://' + (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '') ? req.headers.host : 'localhost');
                let out = a.body;
                if (/json/.test(String(headers['content-type']))) {
                    try {
                        const j = JSON.parse(out.toString('utf8'));
                        const names = ['nextUri', 'partialCancelUri', 'infoUri'].filter((k) => typeof j[k] === 'string' && j[k].startsWith(origin + '/'));
                        // only those members change: the rest of the answer keeps its bytes (numbers beyond 2^53)
                        let text = out.toString('utf8');
                        for (const k of names) text = text.replace(JSON.stringify(k) + ':' + JSON.stringify(j[k]), () => JSON.stringify(k) + ':' + JSON.stringify(here + j[k].slice(origin.length)));
                        out = Buffer.from(text);
                    } catch (e) { out = a.body; }
                }
                headers['content-length'] = out.length;
                res.writeHead(a.status, headers);
                res.end(out);
            } catch (e) {
                console.error(JSON.stringify({ event: 'trino.proxy', at: new Date().toISOString(), result: 'unavailable', reason: e.message }));
                if (!res.headersSent) fail(503, 'the lakehouse is not reachable for this service at the moment');
            }
        });
    });
}

if (require.main === module) {
    // the container's first process ignores SIGTERM unless told: the pod would wait its whole grace period
    const port = Number(process.env.PROXY_PORT || 8081);
    const server = create({ trino: process.env.TRINO_URL, ca: process.env.TRINO_CA_FILE ? fs.readFileSync(process.env.TRINO_CA_FILE) : undefined });
    process.on('SIGTERM', () => {   // the requests in flight end first
        server.close(() => process.exit(0)); server.closeIdleConnections();
        setTimeout(() => process.exit(0), 25000).unref();
    });
    server.listen(port, '127.0.0.1', () => console.log('trino login proxy on 127.0.0.1:' + port));
}
module.exports = { create };
