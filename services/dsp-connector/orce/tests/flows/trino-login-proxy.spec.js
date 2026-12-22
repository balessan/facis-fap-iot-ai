// SPDX-License-Identifier: Apache-2.0
/* eslint-disable */
//
// trino-login-proxy.spec.js — the sidecar that logs NiFi and Superset in to Trino
// (services/service-identity/trino-login-proxy.js), against a local TLS stand-in for
// Trino, with stand-ins for OpenBao and the guard.
//
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');

const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const DID = 'did:web:org-a.example:services:nifi';
let dir, trino, identity, proxy, base, seen, refuse, tokens = 0;
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const raw = (p, headers = {}) => new Promise((resolve, reject) => {   // fetch would tidy the path
    http.get({ host: '127.0.0.1', port: proxy.address().port, path: p, headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
});

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trino-proxy-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=localhost',
        '-addext', 'subjectAltName=DNS:localhost', '-keyout', dir + '/key', '-out', dir + '/crt'], { stdio: 'ignore' });
    fs.writeFileSync(dir + '/credential', b64u({ a: 1 }) + '.' + b64u({ b: 1 }) + '.c2ln~');
    fs.writeFileSync(dir + '/token', 'pod');
    identity = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify(
        req.url.endsWith('/login') ? { auth: { client_token: 's' } } : req.url.includes('/sign/') ? { data: { signature: 'vault:v1:c2ln' } }
            : { access_token: 'h.' + b64u({ sub: DID, exp: Math.floor(Date.now() / 1000) + 300, n: ++tokens }) + '.s' }))); });
    const id = 'http://127.0.0.1:' + await listen(identity);
    trino = https.createServer({ key: fs.readFileSync(dir + '/key'), cert: fs.readFileSync(dir + '/crt') }, (req, res) => {
        let body = ''; req.on('data', (c) => { body += c; });
        req.on('end', () => {
            seen.push({ url: req.url, headers: req.headers, body });
            if (refuse) { refuse = false; res.statusCode = 401; return res.end('no'); }
            res.setHeader('content-type', 'application/json');
            const next = 'https://localhost:' + trino.address().port + '/v1/statement/queued/q1/2';
            res.end('{"id":"q1","nextUri":"' + next + '","data":[[12345678901234567890,"' + next + '"]]}');
        });
    });
    const port = await listen(trino);
    Object.assign(process.env, { FACIS_SERVICE_TOKEN_URL: id + '/guard/service/token', FACIS_SERVICE_CREDENTIAL_FILE: dir + '/credential', FACIS_SERVICE_BAO_ADDR: id,
        FACIS_SERVICE_BAO_ROLE: 'r', FACIS_SERVICE_KEY: 'm/k', FACIS_SERVICE_K8S_TOKEN_FILE: dir + '/token' });
    proxy = require('../../../../service-identity/trino-login-proxy.js').create({ trino: 'https://localhost:' + port, ca: fs.readFileSync(dir + '/crt') });
    base = 'http://localhost:' + await listen(proxy);
});
after(() => { for (const s of [proxy, trino, identity]) { s.close(); s.closeAllConnections(); } fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { seen = []; refuse = false; });

test('adds the service token; the client cannot choose the user or bring a login', async () => {
    const r = await fetch(base + '/v1/statement', { method: 'POST', body: 'SELECT 1', headers: { 'X-Trino-User': 'admin', 'X-Trino-Original-User': 'admin', 'X-Trino-Source': 'facis-nifi', Authorization: 'Basic YTpi' } });
    assert.equal(r.status, 200);
    assert.equal(seen[0].body, 'SELECT 1');
    assert.match(seen[0].headers.authorization, /^Bearer h\./);
    assert.equal(seen[0].headers['x-trino-user'], DID);
    assert.equal(seen[0].headers['x-trino-original-user'], undefined);
    assert.equal(seen[0].headers['x-trino-source'], 'facis-nifi');
});

test('the next page comes back through the proxy, and the data keeps its bytes', async () => {
    const text = await (await fetch(base + '/v1/statement', { method: 'POST', body: 'x' })).text();
    assert.ok(text.includes('"nextUri":"' + base + '/v1/statement/queued/q1/2"'));
    assert.ok(text.includes('[[12345678901234567890,"https://localhost:'), 'values are not rewritten');
});

test('a 401 from Trino: one new token, one more try', async () => {
    refuse = true;
    const n = tokens;
    assert.equal((await fetch(base + '/v1/statement', { method: 'POST', body: 'x' })).status, 200);
    assert.equal(seen.length, 2);
    assert.equal(tokens, n + 1);
});

test('only Trino\'s client protocol', async () => {
    for (const p of ['/', '/ui/', '/v1/node', '/v1/statement/../../ui', '/v1/statement/%2e%2e/%2e%2e/ui', '/v1/statementx']) assert.equal(await raw(p), 404, p);
    assert.equal(seen.length, 0);
});
