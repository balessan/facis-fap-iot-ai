// SPDX-License-Identifier: Apache-2.0
/* eslint-disable */
//
// guard-service-token.spec.js — a service exchanges a presentation of its
// FapServiceCredential for a token (FR-IAM-008). The real function node runs against
// local HTTP servers that play the issuer (DID document, status list), the policy
// engine and the authorization server.
//
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { runNode } = require('../../../../dsp-connector/orce/tests/harness/run-node.js');
const FLOW = path.join(__dirname, '../../flows/facis-guard-login.json');

const b64u = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const sha256 = (x) => crypto.createHash('sha256').update(x).digest('base64url');
// DER keys, imported again: exporting a freshly generated key object as JWK can block on Node 20
const newKey = () => {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding: { type: 'pkcs8', format: 'der' }, publicKeyEncoding: { type: 'spki', format: 'der' } });
    const priv = crypto.createPrivateKey({ key: privateKey, format: 'der', type: 'pkcs8' });
    return { priv, jwk: crypto.createPublicKey(priv).export({ format: 'jwk' }) };
};
const sign = (head, body, key) => { const i = b64u(Object.assign({ alg: 'ES256' }, head)) + '.' + b64u(body); return i + '.' + crypto.sign('sha256', Buffer.from(i), { key: key.priv, dsaEncoding: 'ieee-p1363' }).toString('base64url'); };
const ISSUER = newKey(), SERVICE = newKey(), THIEF = newKey();
const now = () => Math.floor(Date.now() / 1000);
const TOKEN_URL = 'https://login.example.org/guard/service/token';

async function world(opts = {}) {
    const calls = { policy: [], consent: null, clients: [] };
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            const u = new URL(req.url, 'http://x');
            const json = (code, o, h) => { res.writeHead(code, Object.assign({ 'content-type': 'application/json' }, h)); res.end(JSON.stringify(o)); };
            const to = (q, cookie) => { res.writeHead(302, { location: 'https://login.example.org/x?' + q, 'set-cookie': cookie + '; Path=/; Secure' }); res.end(); };
            const cookies = req.headers.cookie || '';
            if (u.pathname === '/.well-known/did.json') return json(200, { id: w.issuer, verificationMethod: [{ id: '#k', publicKeyJwk: ISSUER.jwk }] });
            if (u.pathname === '/list') {
                if (opts.listDown) return json(500, {});
                const bytes = Buffer.alloc(16); if (opts.revoked) bytes[0] |= 1 << 5;
                res.writeHead(200); return res.end(sign({ typ: 'statuslist+jwt', kid: w.issuer + '#k' }, { sub: w.base + '/list', status_list: { bits: 1, lst: zlib.deflateSync(bytes).toString('base64url') } }, opts.forgedList ? THIEF : ISSUER));
            }
            if (u.pathname === '/policy') { calls.policy.push(JSON.parse(body).input); return json(200, { result: opts.policy || { allow: true, reason: 'ok' } }); }
            if (u.pathname === '/oauth2/auth') {
                calls.clients.push(u.searchParams.get('client_id') || '');
                if (u.searchParams.get('client_id')) return to('login_challenge=L1', 'a=1');
                if (u.searchParams.get('step') === '2') return /a=1/.test(cookies) ? to('consent_challenge=C1', 'b=2') : json(400, {});
                return /b=2/.test(cookies) ? to('code=THECODE', 'c=3') : json(400, {});
            }
            if (u.pathname.endsWith('/login/accept')) { calls.login = JSON.parse(body); return json(200, { redirect_to: 'https://login.example.org/oauth2/auth?step=2' }); }
            if (u.pathname.endsWith('/consent/accept')) { calls.consent = JSON.parse(body); return json(200, { redirect_to: 'https://login.example.org/oauth2/auth?step=3' }); }
            if (u.pathname === '/oauth2/token') { calls.token = Object.fromEntries(new URLSearchParams(body)); return json(200, { access_token: 'AT', expires_in: 300 }); }
            json(404, {});
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const host = '127.0.0.1:' + server.address().port;
    const w = { base: 'http://' + host, issuer: 'did:web:' + encodeURIComponent(host), calls, close: () => { server.closeAllConnections(); server.close(); } };
    w.org = w.issuer;
    w.env = Object.assign({
        GUARD_DEV: 'true', GUARD_HYDRA_ADMIN_URL: w.base, GUARD_POLICY_URL: w.base + '/login-policy', GUARD_VERIFIER_URL: w.base,
        GUARD_VERIFIER_TENANT: 'fap', GUARD_VERIFIER_PERMISSION_SET: 'facis-login', GUARD_FIRST_PARTY_CLIENTS: 'facis-ai-insight-ui',
        GUARD_STATUS_LIST_ORIGINS: w.base, GUARD_STATUS_LIST_BIT_ORDER: 'lsb', GUARD_SERVICE_VCTS: 'https://issuer.example.org/api/schema/FapServiceCredential',
        GUARD_SERVICE_AUDIENCES: 'facis-lakehouse', GUARD_SERVICE_CLIENT_ID: 'facis-service', GUARD_SERVICE_TOKEN_URL: TOKEN_URL,
        GUARD_SERVICE_POLICY_URL: w.base + '/policy', GUARD_HYDRA_PUBLIC_URL: w.base }, opts.env);
    w.ctx = { env: w.env, globalCtx: new Map(), flowCtx: new Map() };
    await runNode(FLOW, 'guard-config', Object.assign({ msg: {} }, w.ctx));
    return w;
}
function presentation(w, o = {}) {
    const discs = (o.disclosures || []).map((d) => b64u(d));
    const claims = Object.assign({ iss: w.issuer, sub: w.org + ':services:ai-insight', org_did: w.org, serviceName: 'ai-insight', serviceType: 'ai_insight_service',
        roles: ['data_analyst'], purposes: ['ai_insight'], vct: 'https://issuer.example.org/api/schema/FapServiceCredential', exp: now() + 3600,
        status: { status_list: { idx: 5, uri: w.base + '/list' } }, cnf: { jwk: SERVICE.jwk } }, o.claims);
    const vc = sign({ typ: 'dc+sd-jwt', kid: w.issuer + '#k' }, claims, o.issuerKey || ISSUER) + '~' + discs.map((d) => d + '~').join('');
    return vc + sign({ typ: 'kb+jwt' }, Object.assign({ aud: TOKEN_URL, iat: now(), nonce: crypto.randomUUID(), sd_hash: sha256(vc) }, o.kb), o.holderKey || SERVICE);
}
async function exchange(w, token, form) {
    const r = await runNode(FLOW, 'guard-service-token', Object.assign({ msg: { req: { headers: { 'x-correlation-id': 'corr-12345678' } }, payload: Object.assign({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:facis:token-type:sd-jwt-vc-presentation', subject_token: token, audience: 'facis-lakehouse' }, form) } }, w.ctx));
    for (let i = 0; i < 300 && !(r.sends || r.sent || []).length; i++) await new Promise((x) => setTimeout(x, 10));
    const first = (r.sends || r.sent)[0];
    const m = Array.isArray(first) ? first[0] : first;
    return { status: m.statusCode, body: JSON.parse(JSON.stringify(m.payload)), logs: JSON.stringify(r.logs || r.log || '') };
}

test('a valid presentation gives a token with the claims of the credential, and no secret is sent', async (t) => {
    const w = await world(); t.after(w.close);
    const r = await exchange(w, presentation(w));
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.body.access_token, 'AT'); assert.equal(r.body.expires_in, 300);
    assert.equal(w.calls.login.subject, w.org + ':services:ai-insight');
    assert.deepEqual(w.calls.consent.session.access_token, { org_did: w.org, roles: ['data_analyst'], purpose: ['ai_insight'] });
    assert.deepEqual(w.calls.consent.grant_access_token_audience, ['facis-lakehouse']);
    assert.equal(w.calls.token.client_secret, undefined);
    assert.equal(w.calls.policy[0].correlation_id, 'corr-12345678');
});

const refused = {
    'a stolen credential, presented with another key': [{}, { holderKey: THIEF }],
    'a presentation made for another service': [{}, { kb: { aud: 'https://connector.example.org' } }],
    'an old presentation': [{}, { kb: { iat: now() - 600 } }],
    'a presentation from the future': [{}, { kb: { iat: now() + 600 } }],
    'a credential signed by somebody else': [{}, { issuerKey: THIEF }],
    'an expired credential': [{}, { claims: { exp: now() - 1 } }],
    'a credential without expiry': [{}, { claims: { exp: undefined } }],
    'a role credential of a person': [{}, { claims: { vct: 'https://issuer.example.org/api/schema/FapIotAiRoleCredential' } }],
    'an issuer from an origin that is not allowed': [{}, { claims: { iss: 'did:web:evil.example.org' } }],
    'a status list on an origin that is not allowed': [{}, { claims: { status: { status_list: { idx: 5, uri: 'https://evil.example.org/list' } } } }],
    'a credential without status': [{}, { claims: { status: undefined } }],
    'a subject outside its organisation': [{}, { claims: { sub: 'did:web:other.example.org:services:ai-insight' } }],
    'a disclosure the issuer did not sign': [{}, { disclosures: [['salt', 'extra', ['administrator']]] }],
    'a revoked credential': [{ revoked: true }, {}],
};
for (const [name, [server, vp]] of Object.entries(refused)) {
    test('refused: ' + name, async (t) => {
        const w = await world(server); t.after(w.close);
        const r = await exchange(w, presentation(w, vp));
        assert.equal(r.status, 400, JSON.stringify(r)); assert.equal(r.body.error, 'invalid_grant');
        assert.equal(r.body.access_token, undefined); assert.equal(w.calls.consent, null);
        assert.equal(r.body.reason, undefined, 'the reason stays in the log');
    });
}

test('refused: the same presentation a second time, also when both arrive together', async (t) => {
    const w = await world(); t.after(w.close);
    const p = presentation(w);
    const both = await Promise.all([exchange(w, p), exchange(w, p)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
    assert.equal((await exchange(w, p)).status, 400);
});
test('refused by the policy: 403', async (t) => {
    const w = await world({ policy: { allow: false, reason: 'service not registered' } }); t.after(w.close);
    const r = await exchange(w, presentation(w));
    assert.equal(r.status, 403); assert.equal(w.calls.consent, null);
});
test('an outage or a forged status list is no access, and the presentation stays usable', async (t) => {
    for (const o of [{ listDown: true }, { forgedList: true }]) {
        const w = await world(o); t.after(w.close);
        const p = presentation(w);
        assert.equal((await exchange(w, p)).status, 503);
        assert.equal((await exchange(w, p)).status, 503, 'not "already used"');
        assert.equal(w.calls.consent, null);
    }
});
test('refused: another audience, another grant, garbage', async (t) => {
    const w = await world(); t.after(w.close);
    assert.equal((await exchange(w, presentation(w), { audience: 'facis-ai-insight' })).body.error, 'invalid_target');
    assert.equal((await exchange(w, presentation(w), { grant_type: 'password' })).body.error, 'unsupported_grant_type');
    for (const x of ['', 'a.b.c', '~', 'a~b', 'x'.repeat(40000)]) assert.equal((await exchange(w, x)).status, 400, x.slice(0, 5));
});
test('off when not configured; its client cannot be a client of the login page', async (t) => {
    const off = await world({ env: { GUARD_SERVICE_VCTS: '' } }); t.after(off.close);
    assert.equal((await exchange(off, presentation(off))).status, 503);
    const bad = await world({ env: { GUARD_FIRST_PARTY_CLIENTS: 'facis-service' } }); t.after(bad.close);
    assert.equal(bad.ctx.globalCtx.get('guardConfig').ok, false);
});
