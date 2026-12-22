// SPDX-License-Identifier: Apache-2.0
/* eslint-disable */
//
// service-token.spec.js — how a service gets its token for the lakehouse
// (services/service-identity/service-token.js, embedded in the flows): against
// a local stand-in for OpenBao that signs with a real key, and for the guard.
//
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { runNode } = require('../harness/run-node.js');

const FLOW = '../flows/facis-dsp-data.json';
const NODE = 'dsp-data-service-token';
const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const CREDENTIAL = b64u({ alg: 'ES256' }) + '.' + b64u({ vct: 'FapServiceCredential' }) + '.c2ln~ZGlzY2xvc3VyZQ~';
const DID = 'did:web:org-a.example:services:dsp-connector';

let server, base, dir, calls, ttl, fail;
before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-token-'));
    fs.writeFileSync(path.join(dir, 'credential'), CREDENTIAL + '\n');
    fs.writeFileSync(path.join(dir, 'token'), 'pod-identity\n');
    server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            calls.push({ url: req.url, headers: req.headers, body });
            const say = (code, o) => { res.statusCode = code; res.end(JSON.stringify(o)); };
            if (fail && req.url.includes(fail)) return say(403, { error: 'SECRET-DETAIL', correlation_id: 'corr-1' });
            if (req.url.endsWith('/login')) return say(200, { auth: { client_token: 'bao-session' } });
            if (req.url.includes('/sign/')) {
                const sig = crypto.sign('sha256', Buffer.from(JSON.parse(body).input, 'base64'), { key: privateKey, dsaEncoding: 'ieee-p1363' });
                return say(200, { data: { signature: 'vault:v1:' + sig.toString('base64url') } });
            }
            say(200, { access_token: 'h.' + b64u({ sub: DID, exp: Math.floor(Date.now() / 1000) + ttl, n: calls.length }) + '.s' });
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = 'http://127.0.0.1:' + server.address().port;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { calls = []; ttl = 300; fail = null; });

const ask = async (globalCtx = new Map(), env = {}, msg = {}) => {
    const r = await runNode(FLOW, NODE, { globalCtx, msg, env: Object.assign({
        FACIS_SERVICE_TOKEN_URL: base + '/guard/service/token', FACIS_SERVICE_CREDENTIAL_FILE: path.join(dir, 'credential'),
        FACIS_SERVICE_BAO_ADDR: base, FACIS_SERVICE_BAO_ROLE: 'svc-dsp-connector', FACIS_SERVICE_KEY: 'ocm-wstack/org-a/svc-dsp-connector',
        FACIS_SERVICE_K8S_TOKEN_FILE: path.join(dir, 'token') }, env) });
    for (let i = 0; i < 200 && !r.sent.length; i++) await new Promise((x) => setTimeout(x, 10));
    return { ok: r.sent[0][0], refused: r.sent[0][1], warnings: r.warnings };
};

test('pod identity -> OpenBao signature -> guard: a token, and no secret on the way', async () => {
    const { ok } = await ask();
    assert.equal(ok.trinoAuth.user, DID);
    assert.equal(ok.trinoAuth.source, 'fap_service_credential');
    const [login, sign, guard] = calls;
    assert.equal(login.url, '/v1/auth/kubernetes/login');
    assert.deepEqual(JSON.parse(login.body), { role: 'svc-dsp-connector', jwt: 'pod-identity' });
    assert.equal(sign.url, '/v1/ocm-wstack/org-a/sign/svc-dsp-connector/sha2-256');
    assert.equal(sign.headers['x-vault-token'], 'bao-session');
    const form = new URLSearchParams(guard.body);
    assert.deepEqual([...form.keys()].sort(), ['audience', 'grant_type', 'subject_token', 'subject_token_type']);
    const presentation = form.get('subject_token');
    assert.ok(presentation.startsWith(CREDENTIAL));
    const [h, p, s] = presentation.slice(CREDENTIAL.length).split('.');
    assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + p), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
    const kb = JSON.parse(Buffer.from(p, 'base64url'));
    assert.equal(kb.aud, base + '/guard/service/token');
    assert.equal(kb.sd_hash, crypto.createHash('sha256').update(CREDENTIAL).digest('base64url'));
});

test('a token is kept until shortly before it expires, and shared by calls made together', async () => {
    const g = new Map();
    await Promise.all([ask(g), ask(g), ask(g)]);
    await ask(g);
    assert.equal(calls.length, 3, 'one exchange');
    const again = new Map();
    ttl = 30;
    await ask(again);
    await ask(again);
    assert.equal(calls.length, 9, 'a token about to expire is replaced');
});

test('a refusal, from OpenBao or the guard, gives a 503 without details, and is retried next time', async () => {
    for (const where of ['/login', '/sign/', '/guard/']) {
        const g = new Map();
        fail = where;
        const { ok, refused, warnings } = await ask(g);
        assert.equal(ok, null);
        assert.equal(refused.statusCode, 503);
        assert.equal(refused.trinoAuth, undefined);
        assert.doesNotMatch(JSON.stringify([refused, warnings]), /SECRET-DETAIL|pod-identity|bao-session|c2ln/);
        fail = null;
        assert.ok((await ask(g)).ok, 'the next call tries again');
    }
});

test('a missing setting, or a file that is no credential, is refused before any call', async () => {
    assert.ok((await ask(new Map(), { FACIS_SERVICE_TOKEN_URL: '' })).refused);
    assert.ok((await ask(new Map(), { FACIS_SERVICE_CREDENTIAL_FILE: path.join(dir, 'token') })).refused);
    assert.equal(calls.length, 0);
});
