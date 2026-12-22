// SPDX-License-Identifier: Apache-2.0
// The service's own access token for the lakehouse (FR-IAM-008): no password, no client
// secret, no key in the service. Embedded in the flows by embed.py; edit it here only.
//   1. the pod's Kubernetes identity (a projected, short-lived token) opens a session in
//      OpenBao, whose role lets this service sign with its own key and nothing else;
//   2. OpenBao signs the key binding of a one-time presentation of the service's
//      FapServiceCredential, addressed to the guard;
//   3. the guard checks it and answers a token of a few minutes, kept until shortly
//      before it expires. Its user is the service's DID: azp in a token of Keycloak,
//      sub in one of the guard's own authorization server.
// Settings: FACIS_SERVICE_TOKEN_URL (the guard's /guard/service/token),
//   FACIS_SERVICE_CREDENTIAL_FILE (the SD-JWT VC; useless without the key),
//   FACIS_SERVICE_BAO_ADDR, FACIS_SERVICE_BAO_ROLE, FACIS_SERVICE_KEY (<mount>/<key>),
//   FACIS_SERVICE_K8S_TOKEN_FILE, FACIS_SERVICE_AUDIENCE (default facis-lakehouse).
// libs: crypto, fs, url, httpmod (http), https.
// Outputs: 1 = msg.trinoAuth = {access_token, user, expires_at, source};
//          2 = no token: msg.serviceTokenError, and a 503 answer without details.
const setting = (k, d) => {
    const v = String(env.get(k) || d || '').trim();
    if (!v) throw new Error(k + ' is not set');
    return v;
};
const call = (what, target, method, headers, body) => new Promise((resolve, reject) => {
    const u = new url.URL(target);
    const r = (u.protocol === 'https:' ? https : httpmod).request(u, { method, headers }, (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('error', reject);
        res.on('end', () => {
            clearTimeout(timer);
            let j = null;
            try { j = JSON.parse(data); } catch (e) { j = null; }
            // the status only: an answer can hold a token
            if (res.statusCode !== 200 || !j) reject(new Error(what + ' answered HTTP ' + res.statusCode + (j && j.correlation_id ? ', correlation id ' + j.correlation_id : '')));
            else resolve(j);
        });
    });
    const timer = setTimeout(() => r.destroy(new Error(what + ' did not answer in 10 s')), 10000);
    r.on('error', (e) => { clearTimeout(timer); reject(e); });
    r.end(body);
});
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

// the ID of the request that needs the token; the token is kept, so later requests don't show up
const cid = [msg._iamCorrelationId, msg._authCorrelationId].find((x) => /^[A-Za-z0-9._:-]{1,128}$/.test(String(x || ''))) || crypto.randomUUID();
async function obtain() {
    const tokenUrl = setting('FACIS_SERVICE_TOKEN_URL');
    const credential = fs.readFileSync(setting('FACIS_SERVICE_CREDENTIAL_FILE'), 'utf8').trim();
    if (!/^[\w-]+\.[\w-]+\.[\w-]+~([\w-]+~)*$/.test(credential)) throw new Error('the credential file holds no SD-JWT VC');
    const bao = setting('FACIS_SERVICE_BAO_ADDR').replace(/\/+$/, '') + '/v1/';
    const json = { 'content-type': 'application/json' };
    const session = await call('OpenBao login', bao + 'auth/' + setting('FACIS_SERVICE_BAO_AUTH', 'kubernetes') + '/login', 'POST', json, JSON.stringify({
        role: setting('FACIS_SERVICE_BAO_ROLE'), jwt: fs.readFileSync(setting('FACIS_SERVICE_K8S_TOKEN_FILE'), 'utf8').trim() }));
    const key = setting('FACIS_SERVICE_KEY');
    const at = key.lastIndexOf('/');
    const input = b64u({ alg: 'ES256', typ: 'kb+jwt' }) + '.' + b64u({ aud: tokenUrl, iat: Math.floor(Date.now() / 1000), nonce: crypto.randomUUID(),
        sd_hash: crypto.createHash('sha256').update(credential).digest('base64url') });
    const signed = await call('OpenBao signature', bao + key.slice(0, at) + '/sign/' + key.slice(at + 1) + '/sha2-256', 'POST',
        Object.assign({ 'x-vault-token': session.auth.client_token }, json), JSON.stringify({ input: Buffer.from(input).toString('base64'), marshaling_algorithm: 'jws' }));
    const t = await call('the guard', tokenUrl, 'POST', { 'content-type': 'application/x-www-form-urlencoded', 'x-correlation-id': cid }, new url.URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:facis:token-type:sd-jwt-vc-presentation',
        subject_token: credential + input + '.' + signed.data.signature.split(':').pop(), audience: setting('FACIS_SERVICE_AUDIENCE', 'facis-lakehouse') }).toString());
    const claims = JSON.parse(Buffer.from(t.access_token.split('.')[1], 'base64url').toString('utf8'));
    return { access_token: t.access_token, user: claims.lakehouse_user || claims.azp || claims.sub, expires_at: Number.isFinite(claims.exp) ? claims.exp * 1000 : Date.now() + 60000, source: 'fap_service_credential' };
}

(async () => {
    try {
        // one exchange at a time: calls that arrive meanwhile wait for the same token. A token
        // is renewed 150 s before it expires: a Trino query (100 s at most) reuses it on every page.
        let kept = global.get('facisServiceToken');
        if (msg.trinoForceRefresh || !kept || (!kept.pending && kept.value.expires_at < Date.now() + 150000)) {
            const pending = obtain();
            kept = { pending };
            global.set('facisServiceToken', kept);
            try { kept.value = await pending; delete kept.pending; } catch (e) { global.set('facisServiceToken', null); throw e; }
        }
        msg.trinoAuth = Object.assign({}, kept.pending ? await kept.pending : kept.value);
        node.send([msg, null]);
    } catch (e) {
        node.warn(JSON.stringify({ event: 'service.token', at: new Date().toISOString(), result: 'unavailable', correlationId: cid, reason: e.message }));
        msg.serviceTokenError = e.message;
        msg.statusCode = 503;
        msg.headers = { 'Content-Type': 'application/json' };
        msg.payload = { detail: 'the service has no access to the data source at the moment' };
        node.send([null, msg]);
    }
})();
return null;
