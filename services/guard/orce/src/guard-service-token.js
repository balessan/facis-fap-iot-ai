// SPDX-License-Identifier: Apache-2.0
// POST /guard/service/token: a service of a participant exchanges a presentation of
// its FapServiceCredential for a short-lived access token (FR-IAM-008). OAuth 2.0
// token exchange (RFC 8693), form fields:
//   grant_type          urn:ietf:params:oauth:grant-type:token-exchange
//   subject_token_type  urn:facis:token-type:sd-jwt-vc-presentation
//   subject_token       SD-JWT VC + key-binding JWT (aud = this endpoint, iat, nonce)
//   audience            the data service the token is for
// No password and no client secret: the presentation proves possession of the key the
// credential binds, is addressed to this endpoint, and works once.
// Checked, fail closed: key binding, issuer signature (its did:web, allowed origins
// only), type, validity, status list, then the policy engine (facis.service: which
// service, which roles, which audience). The token itself is never made here:
//   - Keycloak mode (GUARD_SERVICE_KEYCLOAK_ISSUER): from the service's own account in the
//     realm (setup-services.sh), opened with a client assertion that OpenBao signs for the
//     guard's pod. What the account holds must match the credential;
//   - otherwise from the guard's authorization server, as for people: this node plays the
//     browser and the login and consent steps for the client GUARD_SERVICE_CLIENT_ID.
// libs: crypto, zlib, url, fs. Output: the HTTP answer.
const cfg = global.get('guardConfig');
const s = cfg && cfg.service;
const started = Date.now();
const headersIn = (msg.req && msg.req.headers) || {};
const given = headersIn['x-correlation-id'];
const cid = typeof given === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(given) ? given : crypto.randomUUID();
let who = null;

const answer = (statusCode, payload) => {
    msg.statusCode = statusCode;
    msg.headers = { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-correlation-id': cid };
    msg.payload = payload;
    return msg;
};
const log = (event, extra) => node.log(JSON.stringify(Object.assign({ event, at: new Date().toISOString(), correlationId: cid,
    service: who && who.sub, org_did: who && who.org_did, issuer: who && who.iss, ms: Date.now() - started }, extra)));
// a refusal: the caller learns that it is refused, the reason goes to the log
class Refusal extends Error { constructor(reason, status, error) { super(reason); this.status = status || 400; this.error = error || 'invalid_grant'; } }
const refuse = (reason, status, error) => { throw new Refusal(reason, status, error); };
const unavailable = (what) => refuse(what, 503, 'temporarily_unavailable');

const b64json = (x) => { try { return JSON.parse(Buffer.from(String(x), 'base64url').toString('utf8')); } catch (e) { return null; } };
const sha256 = (x) => crypto.createHash('sha256').update(x).digest('base64url');
const ALGS = { ES256: 'sha256', ES384: 'sha384', ES512: 'sha512', EdDSA: null };
const signedBy = (jwt, jwk) => {
    try {
        const [h, p, sig] = jwt.split('.');
        const alg = b64json(h).alg;
        if (!Object.prototype.hasOwnProperty.call(ALGS, alg)) return false;
        const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
        return crypto.verify(ALGS[alg], Buffer.from(h + '.' + p), alg === 'EdDSA' ? key : { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
    } catch (e) {
        return false;
    }
};
// one HTTP exchange, no redirects followed, bounded in time and size
const http = (target, opt = {}) => new Promise((resolve, reject) => {
    const u = new url.URL(target);
    const r = (u.protocol === 'https:' ? https : httpmod).request(u, { method: opt.method || 'GET', headers: opt.headers || {} }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => { size += c.length; if (size > 4194304) r.destroy(new Error('answer too large')); else chunks.push(c); });
        res.on('error', reject);
        res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }); });
    });
    const timer = setTimeout(() => r.destroy(new Error('timeout')), s.requestTimeoutMs);
    r.on('error', (e) => { clearTimeout(timer); reject(e); });
    r.end(opt.body);
});
const parse = (t) => { try { return JSON.parse(t); } catch (e) { return null; } };
const fetchText = async (what, target, headers) => {
    let r;
    try { r = await http(target, { headers }); } catch (e) { unavailable(what + ': ' + e.message); }
    if (r.status !== 200) unavailable(what + ': HTTP ' + r.status);
    return r.text;
};

// --- the presentation, from the token alone ---------------------------------------
function readPresentation(token) {
    const parts = token.split('~');
    const kb = parts.pop();
    const [jwt, ...discs] = parts;
    if (!jwt || !kb || discs.length > 64) refuse('not an SD-JWT VC presentation with key binding');
    const [jh, jp] = jwt.split('.').map(b64json);
    const [kh, kp] = kb.split('.').map(b64json);
    if (!jh || !jp || !kh || !kp || jwt.split('.').length !== 3 || kb.split('.').length !== 3) refuse('presentation not readable');
    if (kh.typ !== 'kb+jwt') refuse('key binding JWT has the wrong type');
    if ((jp._sd_alg || 'sha-256') !== 'sha-256') refuse('SD-JWT digest algorithm not supported');
    if (kp.sd_hash !== sha256(parts.map((p) => p + '~').join(''))) refuse('key binding does not cover the presentation');
    // top-level claims only: this credential type nests nothing
    const claims = {};
    for (const [k, v] of Object.entries(jp)) if (k !== '_sd' && k !== '_sd_alg' && k !== '__proto__') claims[k] = v;
    const committed = new Set(Array.isArray(jp._sd) ? jp._sd : []);
    for (const d of discs) {
        const a = b64json(d);
        if (!Array.isArray(a) || a.length !== 3 || typeof a[1] !== 'string' || !committed.delete(sha256(d))) refuse('disclosure not committed by the issuer');
        if (a[1] === '__proto__' || Object.prototype.hasOwnProperty.call(claims, a[1])) refuse('disclosure replaces a signed claim');
        claims[a[1]] = a[2];
    }
    const jwk = jp.cnf && jp.cnf.jwk;
    if (!jwk || typeof jwk !== 'object' || jwk.d !== undefined) refuse('credential binds no holder key');
    if (!signedBy(kb, jwk)) refuse('key binding not signed by the bound key');
    const now = Math.floor(Date.now() / 1000);
    if (kp.aud !== s.tokenUrl) refuse('presentation not addressed to this endpoint');
    if (typeof kp.iat !== 'number' || kp.iat > now + 30 || kp.iat < now - s.presentationTtl) refuse('presentation too old, or from the future');
    if (typeof kp.nonce !== 'string' || kp.nonce.length < 16 || kp.nonce.length > 256) refuse('presentation nonce missing or too short');
    if (!s.vcts.includes(claims.vct)) refuse('not a service credential of a known issuer (vct)');
    if (typeof claims.exp !== 'number' || claims.exp <= now) refuse('credential expired, or without expiry');
    if (claims.nbf !== undefined && !(claims.nbf <= now + 30)) refuse('credential not yet valid');
    if (typeof claims.iss !== 'string' || !claims.iss.startsWith('did:web:')) refuse('credential issuer is not a did:web');
    if (typeof claims.org_did !== 'string' || typeof claims.serviceName !== 'string' || typeof claims.serviceType !== 'string' ||
        claims.sub !== claims.org_did + ':services:' + claims.serviceName) refuse('credential subject is not a service of its organisation');
    if (!Array.isArray(claims.roles) || !claims.roles.length || !claims.roles.every((r) => typeof r === 'string')) refuse('credential without roles');
    return { jwt, kid: jh.kid, claims, nonceKey: sha256(kp.nonce + '|' + jwk.x + '|' + jwk.n) };
}

// --- the issuer: its DID document, its signature, its status list -------------------
const didUrl = (did) => {
    const segs = did.slice('did:web:'.length).split(':').map(decodeURIComponent);
    if (segs.some((x) => !x || /[\/?#@\\]/.test(x) || x === '.' || x === '..')) refuse('credential issuer DID not acceptable');
    const base = cfg.issuerDidOrigins.find((o) => new url.URL(o).host === segs[0].toLowerCase());
    if (!base) refuse('credential issuer origin not allowed');
    return base + (segs.length > 1 ? '/' + segs.slice(1).map(encodeURIComponent).join('/') : '/.well-known') + '/did.json';
};
const keyOf = (doc, kid) => {
    const m = (Array.isArray(doc.verificationMethod) ? doc.verificationMethod : []).find((x) => x && x.publicKeyJwk && (x.id === kid || doc.id + x.id === kid));
    return m && m.publicKeyJwk;
};
function notRevoked(list, vp, doc) {
    const ref = vp.claims.status.status_list;
    const [h, p] = list.split('.').map(b64json);
    if (!h || !p || h.typ !== 'statuslist+jwt' || !p.status_list) unavailable('status list not readable');
    const jwk = keyOf(doc, h.kid);
    if (!jwk || !signedBy(list, jwk)) unavailable('status list not signed by the credential issuer');
    if (p.sub !== ref.uri) unavailable('status list is not the one the credential points to');
    if (typeof p.exp === 'number' && p.exp < Date.now() / 1000) unavailable('status list expired');
    const bits = Number(p.status_list.bits);
    if (![1, 2, 4, 8].includes(bits)) unavailable('status list not readable');
    let bytes;
    try { bytes = zlib.unzipSync(Buffer.from(p.status_list.lst, 'base64url'), { maxOutputLength: 16777216 }); } catch (e) { unavailable('status list not readable'); }
    const at = Number(ref.idx) * bits;
    if (Math.floor(at / 8) >= bytes.length) unavailable('status index outside the list');
    const shift = cfg.statusListBitOrder === 'lsb' ? at % 8 : 8 - bits - (at % 8);
    if ((bytes[Math.floor(at / 8)] >> shift) & ((1 << bits) - 1)) refuse('credential revoked or suspended');
}

// --- the token, from the authorization server -----------------------------------------
// Trino's user name (principal-field lakehouse_user): <DID>|<organisation>|<roles>|<purposes>.
// Its policy reads who asks from it alone. None when a value holds a separator: a role
// "x,administrator" would become two.
const lakehouseUser = (claims) => {
    const parts = [[claims.sub], [claims.org_did], claims.roles, claims.purposes];
    return parts.every((p) => Array.isArray(p) && p.length && p.every((x) => typeof x === 'string' && /^[A-Za-z0-9._:%-]+$/.test(x))) ? parts.map((p) => p.join(',')).join('|') : undefined;
};
async function mint(claims, audience) {
    const jar = {};
    const redirect = 'https://service.invalid/none';   // never called: the code is read from the answer
    const step = async (target) => {
        // the authorization server names its public address; it is called on its in-cluster one
        const u = new url.URL(target);
        const r = await http(s.hydraPublic + u.pathname + u.search, { headers: { cookie: Object.entries(jar).map(([k, v]) => k + '=' + v).join('; '), 'x-forwarded-proto': 'https' } });
        for (const c of r.headers['set-cookie'] || []) { const p = c.split(';')[0]; const i = p.indexOf('='); jar[p.slice(0, i)] = p.slice(i + 1); }
        if (!r.headers.location) throw new Error('authorization step answered HTTP ' + r.status);
        return new url.URL(r.headers.location).searchParams;
    };
    const accept = async (kind, challenge, body) => {
        const r = await http(cfg.hydraAdmin + '/admin/oauth2/auth/requests/' + kind + '/accept?' + kind + '_challenge=' + encodeURIComponent(challenge),
            { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const j = parse(r.text);
        if (r.status !== 200 || !j || !j.redirect_to) throw new Error(kind + ' step answered HTTP ' + r.status);
        return j.redirect_to;
    };
    const verifier = crypto.randomBytes(32).toString('base64url');
    const q = new url.URLSearchParams({ client_id: s.clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid', audience,
        state: crypto.randomUUID(), code_challenge: sha256(verifier), code_challenge_method: 'S256' });
    const login = (await step(s.hydraPublic + '/oauth2/auth?' + q)).get('login_challenge');
    if (!login) throw new Error('no login challenge (client ' + s.clientId + ' registered, with this audience?)');
    const consent = (await step(await accept('login', login, { subject: claims.sub, remember: false, amr: ['vp'] }))).get('consent_challenge');
    if (!consent) throw new Error('no consent challenge');
    const code = (await step(await accept('consent', consent, { grant_scope: ['openid'], grant_access_token_audience: [audience], remember: false,
        session: { access_token: { org_did: claims.org_did, roles: claims.roles, purpose: Array.isArray(claims.purposes) ? claims.purposes : [], lakehouse_user: lakehouseUser(claims) } } }))).get('code');
    if (!code) throw new Error('no authorization code');
    const r = await http(s.hydraPublic + '/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-proto': 'https' },
        body: new url.URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: s.clientId, code_verifier: verifier }).toString() });
    const t = parse(r.text);
    if (r.status !== 200 || !t || !t.access_token) throw new Error('token step answered HTTP ' + r.status);
    return t;
}

// --- the token, from the service's account in Keycloak ----------------------------------
async function mintKeycloak(claims, audience) {
    const k = s.keycloak;
    const post = async (what, target, headers, body) => {
        const r = await http(target, { method: 'POST', headers, body });
        const j = parse(r.text);
        if (r.status !== 200 || !j) throw new Error(what + ' answered HTTP ' + r.status + (j && typeof j.error === 'string' ? ' ' + j.error : ''));
        return j;
    };
    const json = { 'content-type': 'application/json' };
    // the pod's Kubernetes identity opens a session that allows one signature with this key
    const session = await post('OpenBao login', k.baoAddr + '/v1/auth/' + k.baoAuth + '/login', json,
        JSON.stringify({ role: k.baoRole, jwt: fs.readFileSync(k.k8sTokenFile, 'utf8').trim() }));
    const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const input = b64u({ alg: 'ES256', typ: 'JWT', kid: k.kid }) + '.' + b64u({ iss: claims.sub, sub: claims.sub, aud: k.issuer, jti: crypto.randomUUID(), iat: now, exp: now + 60 });
    const at = k.key.lastIndexOf('/');
    const signed = await post('OpenBao signature', k.baoAddr + '/v1/' + k.key.slice(0, at) + '/sign/' + k.key.slice(at + 1) + '/sha2-256',
        Object.assign({ 'x-vault-token': session.auth && session.auth.client_token }, json), JSON.stringify({ input: Buffer.from(input).toString('base64'), marshaling_algorithm: 'jws' }));
    const t = await post('Keycloak', k.tokenUrl, { 'content-type': 'application/x-www-form-urlencoded' }, new url.URLSearchParams({
        grant_type: 'client_credentials', client_id: claims.sub, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: input + '.' + String(signed.data && signed.data.signature).split(':').pop() }).toString());
    // the account must hold what the credential says, and nothing more. Anything else is a
    // register that does not follow the credential: refused, not "try again later"
    const c = b64json(String(t.access_token).split('.')[1]) || {};
    // roles and purposes in any order, but those of the credential and of this account only
    const sameUser = (u, k) => {
        const p = String(u).split('|');
        return p.length === 4 && p[0] === k.sub && p[1] === k.org_did && p[2].split(',').sort().join() === [...c.roles].sort().join() && within(p[3].split(','), k.purposes);
    };
    const within = (a, b) => Array.isArray(a) && a.every((x) => Array.isArray(b) && b.includes(x));
    if (c.iss !== k.issuer || c.azp !== claims.sub || c.org_did !== claims.org_did || [].concat(c.aud).join() !== audience ||
        !Array.isArray(c.roles) || !c.roles.length || !within(c.roles, claims.roles) || !within((c.realm_access || {}).roles || [], claims.roles) || !within(c.purpose || [], claims.purposes) || !sameUser(c.lakehouse_user, claims)) {
        refuse('the account of this service in Keycloak does not match its credential', 403, 'access_denied');
    }
    return t;
}

(async () => {
    let nonces = null;
    let vp = null;
    let spent = false;
    try {
        if (!cfg || !cfg.ok || !s) refuse('service login not configured', 503, 'temporarily_unavailable');
        const b = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
        if (b.grant_type !== 'urn:ietf:params:oauth:grant-type:token-exchange') refuse('grant type not supported', 400, 'unsupported_grant_type');
        if (b.subject_token_type !== 'urn:facis:token-type:sd-jwt-vc-presentation' || typeof b.subject_token !== 'string' || b.subject_token.length > 32768) refuse('subject token missing, too large or of another type', 400, 'invalid_request');
        if (typeof b.audience !== 'string' || !s.audiences.includes(b.audience)) refuse('unknown audience', 400, 'invalid_target');

        vp = readPresentation(b.subject_token);
        const c = vp.claims;
        who = { sub: c.sub, org_did: c.org_did, iss: c.iss };
        // once: reserved while it is checked, kept once it is accepted
        nonces = flow.get('guardServiceNonces') || new Map();
        flow.set('guardServiceNonces', nonces);
        for (const [k, until] of nonces) if (until <= Date.now()) nonces.delete(k);
        if (nonces.has(vp.nonceKey)) { vp = null; refuse('presentation already used'); }
        nonces.set(vp.nonceKey, Date.now() + (s.presentationTtl + 60) * 1000);

        const ref = c.status && c.status.status_list;
        let listUrl = null;
        try { listUrl = new url.URL(String(ref.uri)); } catch (e) { listUrl = null; }
        if (!listUrl || !Number.isSafeInteger(ref.idx) || ref.idx < 0) refuse('credential without a readable status entry');
        if (!cfg.statusListOrigins.includes(listUrl.origin)) refuse('credential status list origin not allowed');
        const doc = parse(await fetchText('issuer DID document', didUrl(c.iss), { accept: 'application/did+json, application/json' }));
        if (!doc || doc.id !== c.iss) unavailable('issuer DID document not readable');
        const jwk = keyOf(doc, vp.kid);
        if (!jwk || !signedBy(vp.jwt, jwk)) refuse('credential not signed by its issuer');
        notRevoked((await fetchText('status list', listUrl.href, { accept: cfg.statusListAccept })).trim(), vp, doc);

        let d = null;
        try {
            const r = await http(s.policyUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: {
                service: c.sub, service_type: c.serviceType, org_did: c.org_did, roles: c.roles, purposes: c.purposes, issuer: c.iss, audience: b.audience, correlation_id: cid } }) });
            d = r.status === 200 ? parse(r.text) : null;
        } catch (e) { d = null; }
        if (!d || !d.result) unavailable('policy engine unavailable');
        if (d.result.allow !== true) refuse('policy: ' + (d.result.reason || 'denied'), 403, 'access_denied');

        let t;
        try { t = await (s.keycloak ? mintKeycloak : mint)(c, b.audience); } catch (e) { if (e instanceof Refusal) throw e; unavailable('authorization server: ' + e.message); }
        spent = true;
        log('guard.service.accepted', { audience: b.audience, roles: c.roles });
        node.send(answer(200, { access_token: t.access_token, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', expires_in: t.expires_in }));
    } catch (e) {
        // an outage on our side does not use up the presentation; a refusal does
        if (vp && nonces && !spent && e.status === 503) nonces.delete(vp.nonceKey);
        const known = e instanceof Refusal;
        log(known && e.status !== 503 ? 'guard.service.refused' : 'guard.service.error', { reason: known ? e.message : 'internal error: ' + e.message });
        node.send(answer(known ? e.status : 500, { error: known ? e.error : 'server_error', correlation_id: cid }));
    }
})();
return null;
