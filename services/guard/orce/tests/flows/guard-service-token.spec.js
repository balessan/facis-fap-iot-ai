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
const fs = require('node:fs');
const os = require('node:os');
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
            // Keycloak mode: OpenBao and the realm
            if (u.pathname === '/v1/auth/kubernetes/login') { calls.bao = JSON.parse(body); return opts.baoDown ? json(503, {}) : json(200, { auth: { client_token: 'S' } }); }
            if (u.pathname === '/v1/transit/sign/guard/sha2-256') {
                calls.signToken = req.headers['x-vault-token'];
                return json(200, { data: { signature: 'vault:v1:' + crypto.sign('sha256', Buffer.from(JSON.parse(body).input, 'base64'), { key: SERVICE.priv, dsaEncoding: 'ieee-p1363' }).toString('base64url') } });
            }
            if (u.pathname === '/realm/protocol/openid-connect/token') {
                calls.kc = Object.fromEntries(new URLSearchParams(body));
                if (opts.noAccount) return json(401, { error: 'invalid_client' });
                const c = Object.assign({ iss: w.base + '/realm', azp: calls.kc.client_id, org_did: w.org, aud: 'facis-lakehouse', roles: ['data_analyst'], purpose: ['ai_insight'],
                    lakehouse_user: [calls.kc.client_id, w.org, 'data_analyst', 'ai_insight'].join('|') }, opts.account);
                calls.kcToken = sign({}, c, ISSUER); return json(200, { access_token: calls.kcToken, expires_in: 300 });
            }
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
    if (opts.keycloak) {
        const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-')), 'token'); fs.writeFileSync(f, 'POD\n');
        Object.assign(w.env, { GUARD_SERVICE_KEYCLOAK_ISSUER: w.base + '/realm', GUARD_SERVICE_KEY_ID: 'svc', GUARD_SERVICE_KEY: 'transit/guard',
            GUARD_SERVICE_BAO_ADDR: w.base, GUARD_SERVICE_BAO_ROLE: 'guard', GUARD_SERVICE_K8S_TOKEN_FILE: f, GUARD_HYDRA_PUBLIC_URL: '', GUARD_SERVICE_CLIENT_ID: '' }, opts.env);
    }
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
    assert.deepEqual(w.calls.consent.session.access_token, { org_did: w.org, roles: ['data_analyst'], purpose: ['ai_insight'], lakehouse_user: [w.org + ':services:ai-insight', w.org, 'data_analyst', 'ai_insight'].join('|') });
    assert.deepEqual(w.calls.consent.grant_access_token_audience, ['facis-lakehouse']);
    assert.equal(w.calls.token.client_secret, undefined);
    assert.equal(w.calls.policy[0].correlation_id, 'corr-12345678');
    assert.deepEqual(w.calls.policy[0].purposes, ['ai_insight'], 'the policy checks the purposes too');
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

test('Keycloak mode: the token comes from the service\'s account in the realm', async (t) => {
    const w = await world({ keycloak: true }); t.after(w.close);
    const r = await exchange(w, presentation(w));
    assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.body.access_token, w.calls.kcToken);
    assert.deepEqual(w.calls.bao, { role: 'guard', jwt: 'POD' }); assert.equal(w.calls.signToken, 'S');
    const did = w.org + ':services:ai-insight', [h, b, s] = w.calls.kc.client_assertion.split('.');
    const a = JSON.parse(Buffer.from(b, 'base64url'));
    assert.equal(w.calls.kc.client_id, did); assert.equal(w.calls.kc.client_secret, undefined);
    assert.equal(a.iss, did); assert.equal(a.sub, did); assert.equal(a.aud, w.base + '/realm'); assert.ok(a.jti && a.exp - a.iat <= 60);
    assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + b), { key: crypto.createPublicKey({ key: SERVICE.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
    assert.equal(w.calls.consent, null, 'the guard\'s own authorization server issues nothing');
});
for (const [name, account] of Object.entries({ 'more roles': { roles: ['data_analyst', 'administrator'] }, 'no roles': { roles: undefined }, 'another organisation': { org_did: 'did:web:x' },
    'another service': { azp: 'did:web:x:services:y' }, 'another audience': { aud: 'account' }, 'one audience more': { aud: ['facis-lakehouse', 'facis-ai-insight'] },
    'an administrator role in realm_access': { realm_access: { roles: ['data_analyst', 'administrator'] } }, 'another issuer': { iss: 'https://x' }, 'another purpose': { purpose: ['operations'] }, 'another lakehouse user': { lakehouse_user: 'did:web:x:services:y|did:web:x|administrator|operations' },
    'no lakehouse user': { lakehouse_user: undefined } })) {
    test('Keycloak mode: no token when the account holds ' + name + ' than the credential', async (t) => {
        const w = await world({ keycloak: true, account }); t.after(w.close);
        const r = await exchange(w, presentation(w)); assert.equal(r.status, 403, 'refused, not an outage'); assert.equal(r.body.access_token, undefined);
    });
}
test('Keycloak mode: refused before Keycloak is asked; no account or no OpenBao is no access', async (t) => {
    const w = await world({ keycloak: true, revoked: true }); t.after(w.close);
    assert.equal((await exchange(w, presentation(w))).status, 400); assert.equal(w.calls.kc, undefined); assert.equal(w.calls.bao, undefined);
    for (const o of [{ noAccount: true }, { baoDown: true }]) {
        const x = await world(Object.assign({ keycloak: true }, o)); t.after(x.close);
        assert.equal((await exchange(x, presentation(x))).status, 503);
    }
});
test('Keycloak mode: plain http and an incomplete key are configuration errors', async (t) => {
    for (const env of [{ GUARD_DEV: '' }, { GUARD_SERVICE_KEY: 'guard' }, { GUARD_SERVICE_BAO_ROLE: '' }]) {
        const w = await world({ keycloak: true, env }); t.after(w.close);
        assert.equal(w.ctx.globalCtx.get('guardConfig').ok, false, JSON.stringify(env));
    }
});
