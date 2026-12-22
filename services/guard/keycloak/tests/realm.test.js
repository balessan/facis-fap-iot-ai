// SPDX-License-Identifier: Apache-2.0
// realm.test.js — setup-broker.sh and setup-services.sh against a real, empty Keycloak,
// with a stand-in for the guard's authorization server that logs in whoever the test
// says. Real browser redirects and token calls; creates the realm facis-realm-test.
//
//   docker run -d --name kc-test -p 127.0.0.1:18181:8080 -e KC_BOOTSTRAP_ADMIN_USERNAME=admin \
//     -e KC_BOOTSTRAP_ADMIN_PASSWORD=<throwaway> --add-host host.docker.internal:host-gateway \
//     quay.io/keycloak/keycloak:26.3.3 start-dev
//   KC_URL=http://localhost:18181 KC_ADMIN_PASSWORD_FILE=<file> node --test services/guard/keycloak/tests/realm.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const KC = process.env.KC_URL, REALM = 'facis-realm-test', ISSUER = `${KC}/realms/${REALM}`;
const BACK = process.env.GUARD_BACK_HOST || 'host.docker.internal';
const A = 'did:web:org-a.example.org', B = 'did:web:org-b.example.org';
const APPS = { ui: 'https://ui.example.org/', nifi: 'https://nifi.example.org/cb' };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'realm-test-'));
const file = (n, v) => { fs.writeFileSync(path.join(dir, n), v, { mode: 0o600 }); return path.join(dir, n); };
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const claimsOf = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url'));
const key = (alg) => alg === 'ES256' ? crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }) : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwt = (alg, kid, body, k) => { const i = b64u({ alg, kid, typ: 'JWT' }) + '.' + b64u(body); return i + '.' + crypto.sign('sha256', Buffer.from(i), alg === 'ES256' ? { key: k, dsaEncoding: 'ieee-p1363' } : k).toString('base64url'); };
const now = () => Math.floor(Date.now() / 1000);
const guardKey = key('RS256'), serviceKey = key('ES256');

let who = null;              // the claims of the next login
const codes = new Map();
const guard = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/oauth2/auth') {
        const code = crypto.randomUUID(); codes.set(code, u.searchParams.get('nonce'));
        const back = new URL(u.searchParams.get('redirect_uri')); back.searchParams.set('code', code); back.searchParams.set('state', u.searchParams.get('state'));
        res.writeHead(302, { location: back.href }); return res.end();
    }
    if (u.pathname === '/.well-known/jwks.json') return json({ keys: [Object.assign(guardKey.publicKey.export({ format: 'jwk' }), { kid: 'g', use: 'sig', alg: 'RS256' })] });
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
        const nonce = codes.get(new URLSearchParams(body).get('code'));
        const t = jwt('RS256', 'g', Object.assign({ iss: guardUrl, aud: 'facis-keycloak-broker', azp: 'facis-keycloak-broker', iat: now(), exp: now() + 300, nonce }, who), guardKey.privateKey);
        json({ access_token: t, id_token: t, token_type: 'bearer', expires_in: 300 });
    });
});
let guardUrl, backUrl;

const run = (script, env) => new Promise((resolve) => {
    const p = spawn('bash', [path.join(__dirname, '..', script)], { env: Object.assign({}, process.env, { KC_REALM: REALM, KC_ADMIN_USER: 'admin' }, env) });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => resolve({ code, out }));
});
const app = (id, env) => run('setup-broker.sh', Object.assign({ CREATE_REALM: '1', GUARD_ISSUER: guardUrl, GUARD_BACKCHANNEL_URL: backUrl,
    GUARD_CLIENT_SECRET_FILE: file('gs', 'guard-secret'), APP_CLIENT_ID: id, APP_REDIRECT_URIS: APPS[id] }, env));
const NIFI = () => ({ APP_AUDIENCE: '', APP_CLIENT_SECRET_FILE: file('ns', 'nifi-secret'), APP_ALLOWED_ROLES: 'administrator', APP_ALLOWED_ORGS: A });

// login: a browser (jar: its cookies); answers {token} or {refused}
async function login(id, claims, extra = '', jar = new Map()) {
    who = Object.assign({ org_did: A, purpose: ['ai_insight'] }, claims);
    who.lakehouse_user = [who.sub, who.org_did, who.roles.join(), who.purpose.join()].join('|');   // as guard-consent-accept.js
    const verifier = crypto.randomBytes(32).toString('base64url');
    let url = `${ISSUER}/protocol/openid-connect/auth?response_type=code&client_id=${id}&redirect_uri=${encodeURIComponent(APPS[id])}${extra.includes('&scope=') ? '' : '&scope=openid'}&state=s&nonce=n` +
        `&code_challenge=${crypto.createHash('sha256').update(verifier).digest('base64url')}&code_challenge_method=S256${extra}`;
    for (let i = 0; i < 15; i++) {
        const r = await fetch(url, { redirect: 'manual', headers: { cookie: [...jar].map(([k, v]) => k + '=' + v).join('; ') } });
        for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0].split('='); jar.set(k, v.join('=')); }
        const to = r.headers.get('location');
        if (!to) return { refused: (await r.text()).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ') };
        url = new URL(to, url).href;
        if (!url.startsWith(APPS[id])) continue;
        const code = new URL(url).searchParams.get('code');
        if (!code) return { refused: url };
        const form = { grant_type: 'authorization_code', client_id: id, code, redirect_uri: APPS[id], code_verifier: verifier };
        if (id === 'nifi') form.client_secret = 'nifi-secret';
        const t = await (await fetch(`${ISSUER}/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams(form) })).json();
        return { token: t, claims: claimsOf(t.access_token) };
    }
    throw new Error('too many redirects');
}
const S = A + ':services:nifi';
const REGISTER = { [S]: { type: 'nifi', allowed_roles: ['data_engineer'], audiences: ['facis-lakehouse'], purposes: ['operations'] },
    [B + ':services:nifi']: { type: 'nifi', allowed_roles: ['data_analyst'], audiences: ['facis-lakehouse'], purposes: ['analytics'] } };
const services = (register) => run('setup-services.sh', { SERVICES_FILE: file('services.json', JSON.stringify(register)),
    GUARD_SERVICE_JWK_FILE: file('jwk.json', JSON.stringify(Object.assign(serviceKey.publicKey.export({ format: 'jwk' }), { kid: 'svc' }))) });
async function serviceToken(did, { k = serviceKey.privateKey, over = {}, form = {} } = {}) {
    const a = jwt('ES256', 'svc', Object.assign({ iss: did, sub: did, aud: ISSUER, jti: crypto.randomUUID(), iat: now(), exp: now() + 60 }, over), k);
    const r = await fetch(`${ISSUER}/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams(Object.assign({ grant_type: 'client_credentials', client_id: did,
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: a }, form)) });
    return { status: r.status, body: await r.json() };
}

// the admin API of the test realm; and a curl that fails on one address, to stop a script there
async function adminApi() {
    const t = await (await fetch(`${KC}/realms/master/protocol/openid-connect/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'admin',
        password: fs.readFileSync(process.env.KC_ADMIN_PASSWORD_FILE, 'utf8').trim() }) })).json();
    return async (method, p, body) => {
        const r = await fetch(`${KC}/admin/realms/${REALM}${p}`, { method, headers: { authorization: 'Bearer ' + t.access_token, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
        assert.ok(r.ok, `${method} ${p}: ${r.status}`); const text = await r.text(); return text ? JSON.parse(text) : null;
    };
}
function failingCurl(address) {
    const real = require('node:child_process').execFileSync('sh', ['-c', 'command -v curl'], { encoding: 'utf8' }).trim(), bin = fs.mkdtempSync(path.join(dir, 'bin-'));
    fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\ncase "$*" in *${address}*) exit 28;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    return bin;
}

test.before(async () => {
    await new Promise((r) => guard.listen(0, '0.0.0.0', r));
    guardUrl = `http://localhost:${guard.address().port}/`; backUrl = `http://${BACK}:${guard.address().port}/`;
    for (const [id, env] of [['ui', { APP_AUDIENCE: 'facis-ai-insight,facis-lakehouse-api', APP_ALLOWED_ROLES: 'administrator,data_scientist,data_analyst' }], ['nifi', NIFI()]]) {
        const r = await app(id, env); assert.equal(r.code, 0, id + ':\n' + r.out);
    }
    const r = await services(REGISTER); assert.equal(r.code, 0, r.out);
});
test.after(() => { guard.closeAllConnections(); guard.close(); });

test('a person: roles, organisation, purpose and both audiences in the token', async () => {
    const { claims: c, token, refused } = await login('ui', { sub: 'did:key:ana', roles: ['data_analyst'] });
    assert.ok(c, refused);
    assert.equal(c.iss, ISSUER); assert.deepEqual(c.roles, ['data_analyst']); assert.equal(c.org_did, A); assert.equal(c.holder_did, 'did:key:ana');
    assert.deepEqual([].concat(c.purpose), ['ai_insight']); assert.deepEqual([].concat(c.aud).sort(), ['facis-ai-insight', 'facis-lakehouse-api']);
    assert.equal(c.exp - c.iat, 300); assert.equal(token.refresh_token, undefined);
    assert.equal(c.lakehouse_user, `did:key:ana|${A}|data_analyst|ai_insight`);
    // a did:jwk holds the whole key: with it the claim is longer than 255 characters
    const long = 'did:jwk:' + 'eyJrdHkiOiJFQyIs'.repeat(14), l = await login('ui', { sub: long, roles: ['data_scientist'] });
    assert.equal(l.claims && l.claims.lakehouse_user, `${long}|${A}|data_scientist|ai_insight`, l.refused);
});
test('a participant\'s person gets their own organisation in the token', async () => assert.equal((await login('ui', { sub: 'did:key:bob', roles: ['data_analyst'], org_did: B })).claims.org_did, B));
test('NiFi: an administrator of org-a, and nobody else', async () => {
    assert.ok((await login('nifi', { sub: 'did:key:root', roles: ['administrator'] })).claims);
    assert.match((await login('nifi', { sub: 'did:key:ana', roles: ['data_analyst'] })).refused, /role does not give access/);
    assert.match((await login('nifi', { sub: 'did:key:op', roles: ['operator'] })).refused, /role does not give access/);
    assert.match((await login('nifi', { sub: 'did:key:broot', roles: ['administrator'], org_did: B })).refused, /organisation does not have access/);
});
test('the rule follows the credential: a role that is gone is refused', async () => {
    assert.ok((await login('nifi', { sub: 'did:key:changing', roles: ['administrator'] })).claims);
    assert.match((await login('nifi', { sub: 'did:key:changing', roles: ['data_analyst'] })).refused, /role does not give access/);
});
test('a session of another application does not open NiFi', async () => {
    const jar = new Map(), ana = { sub: 'did:key:ana', roles: ['data_analyst'] };
    assert.ok((await login('ui', ana, '', jar)).claims);
    assert.match((await login('nifi', ana, '', jar)).refused, /role does not give access/);
    assert.equal((await login('nifi', ana, '&prompt=none', jar)).token, undefined);
    assert.ok((await login('ui', ana, '', jar)).claims, 'the first application still works');
});
test('request parameters do not go round the rule', async () => {
    for (const x of ['&kc_idp_hint=facis-guard', '&prompt=login', '&acr_values=1']) {
        assert.match((await login('nifi', { sub: 'did:key:ana', roles: ['data_analyst'] }, x)).refused, /role does not give access/, x);
    }
    // the mark of another application's rule is not a scope a client can ask for
    assert.match((await login('nifi', { sub: 'did:key:ana', roles: ['data_analyst'] }, '&scope=openid%20facis-app-ui')).refused, /invalid_scope|role does not give access/);
});
test('running it again changes nothing; "any" opens the application to both organisations', async () => {
    const again = await app('nifi', NIFI()); assert.equal(again.code, 0, again.out); assert.doesNotMatch(again.out, / {3}set: /);
    const open = await app('nifi', Object.assign(NIFI(), { APP_ALLOWED_ORGS: 'any' })); assert.equal(open.code, 0, open.out);
    assert.ok((await login('nifi', { sub: 'did:key:broot', roles: ['administrator'], org_did: B })).claims);
    assert.ok((await login('nifi', { sub: 'did:key:ana', roles: ['data_analyst'] })).refused);
    const back = await app('nifi', NIFI()); assert.equal(back.code, 0, back.out);
});
test('a run that leaves a setting out changes nothing: no rule and no secret goes by omission', async () => {
    for (const [left, says] of [['APP_ALLOWED_ROLES', /APP_ALLOWED_ROLES is not given/], ['APP_ALLOWED_ORGS', /APP_ALLOWED_ORGS is not given/], ['APP_CLIENT_SECRET_FILE', /has a secret/]]) {
        const env = NIFI(); delete env[left];
        const r = await app('nifi', env); assert.equal(r.code, 1, left); assert.match(r.out, says);
    }
    const empty = await app('nifi', Object.assign(NIFI(), { APP_CLIENT_SECRET_FILE: file('empty', '\n') })); assert.equal(empty.code, 2, empty.out);
    assert.ok((await login('nifi', { sub: 'did:key:root', roles: ['administrator'] })).claims, 'still open to its administrators');
    assert.match((await login('nifi', { sub: 'did:key:ana', roles: ['data_analyst'] })).refused, /role does not give access/);
});
test('interrupted before its rule applies, the application stays closed', async () => {
    const admin = await adminApi(), id = (await admin('GET', '/clients?clientId=nifi'))[0].id;
    const mark = (await admin('GET', '/client-scopes')).find((x) => x.name === 'facis-app-nifi').id;
    await admin('DELETE', `/clients/${id}/default-client-scopes/${mark}`);          // as after a run that stopped there
    const p = await app('nifi', Object.assign(NIFI(), { PATH: failingCurl('default-client-scopes/' + mark) + ':' + process.env.PATH }));
    assert.equal(p.code, 1, p.out);
    assert.equal((await admin('GET', '/clients/' + id)).enabled, false);
    const again = await app('nifi', NIFI()); assert.equal(again.code, 0, again.out);
    assert.match((await login('nifi', { sub: 'did:key:ana', roles: ['data_analyst'] })).refused, /role does not give access/);
});
test('audiences that are no longer asked for go away', async () => {
    const wide = await app('ui', { APP_AUDIENCE: 'facis-ai-insight,facis-lakehouse-api,other', APP_ALLOWED_ROLES: 'administrator,data_scientist,data_analyst' }); assert.equal(wide.code, 0, wide.out);
    const back = await app('ui', { APP_AUDIENCE: 'facis-ai-insight,facis-lakehouse-api', APP_ALLOWED_ROLES: 'administrator,data_scientist,data_analyst' }); assert.equal(back.code, 0, back.out);
    const { claims: c } = await login('ui', { sub: 'did:key:ana', roles: ['data_analyst'] });
    assert.deepEqual([].concat(c.aud).sort(), ['facis-ai-insight', 'facis-lakehouse-api']);
});
test('a client of somebody else is refused and left as it is; so is a realm with another identity provider', async () => {
    const admin = await adminApi(), theirs = 'theirs-' + Date.now();
    await admin('POST', '/clients', { clientId: theirs, enabled: true, publicClient: true, redirectUris: ['https://theirs.example.org/'] });
    const r = await run('setup-broker.sh', { GUARD_ISSUER: guardUrl, GUARD_BACKCHANNEL_URL: backUrl, GUARD_CLIENT_SECRET_FILE: file('gs', 'guard-secret'),
        APP_CLIENT_ID: theirs, APP_REDIRECT_URIS: 'https://x.example.org/', APP_ALLOWED_ROLES: 'administrator' });
    assert.equal(r.code, 1); assert.match(r.out, /was not set up by this script/);
    assert.equal((await admin('GET', '/clients?clientId=' + theirs))[0].enabled, true);
    await admin('POST', '/identity-provider/instances', { alias: 'other', providerId: 'oidc', enabled: true, config: { authorizationUrl: 'https://o/a', tokenUrl: 'https://o/t', clientId: 'x', clientSecret: 'x' } });
    const o = await app('nifi', NIFI()); assert.equal(o.code, 1); assert.match(o.out, /other identity providers enabled \(other\)/);
    await admin('DELETE', '/identity-provider/instances/other');
});
test('a service: its DID, organisation, roles, purpose and audience; no refresh token', async () => {
    const r = await serviceToken(S); assert.equal(r.status, 200, JSON.stringify(r.body));
    const c = claimsOf(r.body.access_token);
    assert.equal(c.azp, S); assert.equal(c.org_did, A); assert.deepEqual(c.roles, ['data_engineer']); assert.deepEqual(c.purpose, ['operations']);
    assert.equal(c.lakehouse_user, `${S}|${A}|data_engineer|operations`);
    assert.deepEqual([].concat(c.aud), ['facis-lakehouse']); assert.equal(c.exp - c.iat, 300); assert.equal(r.body.refresh_token, undefined);
    const b = claimsOf((await serviceToken(B + ':services:nifi')).body.access_token); assert.equal(b.org_did, B); assert.deepEqual(b.roles, ['data_analyst']);
});
test('a service account opens only with the guard\'s key', async () => {
    const no = async (o, name) => { const r = await serviceToken(S, o); assert.notEqual(r.status, 200, name); assert.equal(r.body.access_token, undefined); };
    await no({ k: key('ES256').privateKey }, 'another key');
    await no({ over: { iss: B + ':services:nifi', sub: B + ':services:nifi' } }, 'an assertion for another service');
    await no({ over: { exp: now() - 120, iat: now() - 180 } }, 'an expired assertion');
    await no({ over: { aud: 'https://elsewhere.example.org' } }, 'an assertion for another server');
    await no({ form: { client_assertion_type: '', client_assertion: '', client_secret: 'x' } }, 'a secret');
    await no({ form: { grant_type: 'password', username: 'x', password: 'x' } }, 'a password');
});
test('a changed register: roles follow, a removed service is disabled', async () => {
    const r = await services({ [S]: Object.assign({}, REGISTER[S], { allowed_roles: ['data_analyst'] }) }); assert.equal(r.code, 0, r.out);
    assert.deepEqual(claimsOf((await serviceToken(S)).body.access_token).roles, ['data_analyst']);
    assert.notEqual((await serviceToken(B + ':services:nifi')).status, 200);
});
