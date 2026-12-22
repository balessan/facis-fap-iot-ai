// SPDX-License-Identifier: Apache-2.0
// One correlation id per request (TC-AUD-001): the caller's when it is a plain id,
// else a new one; answered, logged, given to the policy engine, and sent with the
// calls made for the request.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { runNode } = require('../harness/run-node.js');

const flowOf = (name) => path.join(__dirname, '..', '..', 'flows', 'facis-dsp-' + name + '.json');
const PLAIN = /^[A-Za-z0-9._-]{1,64}$/;
const MALFORMED = [undefined, '', 'has space', 'abc\r\nSet-Cookie: a=1', '<b>x</b>', 'x'.repeat(65), ['a', 'b']];

for (const [name, node] of [
    ['iam-verify', 'dsp-iam-prep'],
    ['iam-issue', 'dsp-iam-issue-prep'],
    ['consumer', 'dsp-consumer-admin'],
    ['data', 'dsp-data-verify-fn']
]) {
    const enter = async (id) => {
        const answered = {};
        const msg = { req: { headers: id === undefined ? {} : { 'x-correlation-id': id }, params: { assetId: 'a' }, query: {} }, res: { set: (k, v) => { answered[k] = v; } }, payload: {} };
        await runNode(flowOf(name), node, { msg, env: { DSP_HMAC_SECRET: 's' }, globalCtx: new Map() });
        return { id: msg._iamCorrelationId, answered: answered['X-Correlation-Id'] };
    };
    test(node + ": the caller's plain id is kept and answered", async () => {
        assert.deepEqual(await enter('corr-caller.1_A'), { id: 'corr-caller.1_A', answered: 'corr-caller.1_A' });
        assert.equal((await enter('x'.repeat(64))).id, 'x'.repeat(64));
    });
    test(node + ': an absent or malformed id is replaced by a new one, never answered back', async () => {
        const made = new Set();
        for (const bad of MALFORMED) {
            const r = await enter(bad);
            assert.match(r.id, PLAIN);
            assert.notEqual(r.id, bad);
            assert.equal(r.answered, r.id);
            made.add(r.id);
        }
        assert.equal(made.size, MALFORMED.length, 'one id per request');
    });
}

test('ingest: the id made at the entry is the one iam.issue logs', async () => {
    const msg = { req: { headers: {} }, payload: { providerBaseUrl: 'https://p.example' }, _iamCorrelationId: 'corr-ingest' };
    await runNode(flowOf('iam-issue'), 'dsp-iam-issue-prep', { msg, globalCtx: new Map() });
    assert.equal(msg._iamCorrelationId, 'corr-ingest');
});

test('ingest: the id goes to the provider on the three calls, without the headers of its last answer', async () => {
    const call = async (node, msg) => (await runNode(flowOf('consumer'), node, { msg: Object.assign({ _iamCorrelationId: 'corr-hop' }, msg), globalCtx: new Map() })).result[1];
    const create = await call('dsp-consumer-prep-transfer-fn', { payload: { providerBaseUrl: 'https://p.example', assetId: 'a', agreementId: 'g' } });
    const get = await call('dsp-consumer-get-transfer-fn', { _dspConsumer: { providerBaseUrl: 'https://p.example', transferId: 't' } });
    const pull = await call('dsp-consumer-extract-access-fn', { headers: { 'content-length': '12', 'x-node-red-request-node': 'h' }, payload: { state: 'COMPLETED', format: 'http-pull', access: { url: 'https://p.example/api/data/a' } } });
    for (const out of [create, get, pull]) assert.equal(out.headers['X-Correlation-Id'], 'corr-hop');
    assert.equal(Object.keys(pull.headers).join(), 'X-Correlation-Id');
});

test('the crypto provider gets the id with the presentation to verify and to make', async () => {
    const env = { OCM_CRYPTO_URL: 'http://signer', OCM_KEY_NAMESPACE: 'n', OCM_KEY: 'k' };
    const verify = await runNode(flowOf('iam-verify'), 'dsp-iam-prep-vp-ocm', { env, globalCtx: new Map(), msg: { _iamCorrelationId: 'corr-vp', _iamVp: { token: 'a~b' } } });
    assert.equal(verify.result[0].headers['X-Correlation-Id'], 'corr-vp');
    assert.equal(verify.result[0].headers['x-format'], 'dc+sd-jwt');
    const proof = await runNode(flowOf('iam-issue'), 'dsp-iam-issue-prep-proof', { env, globalCtx: new Map(), msg: { _iamCorrelationId: 'corr-vp', _iamIssue: { vcToken: 'a~', audience: 'x', nonce: 'n' } } });
    assert.equal(proof.result[0].headers['X-Correlation-Id'], 'corr-vp');
});

// the policy engine's two decisions on data: per role (no agreement) and per contract
const CONTRACT = 'urn:facis:contract:net-grid-hourly:analytics-h1-2026';
const DATASET = 'dataset:facis:net-grid-hourly';
async function pullData({ id, agreementId, opa }) {
    const seen = { opa: [], trino: [] };
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            res.setHeader('content-type', 'application/json');
            if (req.url.startsWith('/v1/data/')) {
                seen.opa.push({ path: req.url, input: JSON.parse(body).input });
                res.end(opa === undefined ? 'not json' : JSON.stringify({ result: opa }));
                return;
            }
            seen.trino.push(req.headers['x-correlation-id']);
            const more = req.method === 'POST' ? { nextUri: 'http://' + req.headers.host + '/page' } : {};
            res.end(JSON.stringify(Object.assign({ columns: [{ name: 'hour' }], data: [['h']] }, more)));
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const base = 'http://127.0.0.1:' + server.address().port;
        const r = await runNode(flowOf('data'), 'dsp-data-trino-fn', {
            env: { OCM_POLICY_URL: base, DSP_TRINO_URL: base, DSP_CONTRACTS_PATH: path.join(__dirname, '../../config/contracts.json') },
            globalCtx: new Map([
                ['negotiations', { n: { state: 'FINALIZED', agreementId: 'agr-1', offerId: 'o', counterparty: 'did:web:c.example' } }],
                ['dspCatalogue', [{ id: DATASET, offers: [{ id: 'o', contractType: CONTRACT }] }]]
            ]),
            msg: Object.assign({ req: { headers: {} }, trinoAuth: { access_token: 't', user: 'svc' },
                _dspDataWindow: { assetId: DATASET, from: '', to: '', agreementId: agreementId || '', roles: 'data_scientist', schema: 'gold', table: 'net_grid_hourly', timeColumn: 'hour' } },
            id ? { _iamCorrelationId: id } : {})
        });
        return { seen, out: r.sent[0], events: r.warnings.map((w) => { try { return JSON.parse(w); } catch (e) { return {}; } }).filter((e) => e.event === 'dsp.data.decision') };
    } finally {
        server.close();
    }
}

for (const [query, agreementId, input] of [
    ['facis/lakehouse/enforce', '', { roles: ['data_scientist'], org_did: '', layer: 'gold', table: 'net_grid_hourly', columns: [] }],
    ['facis/contract/enforce_org', 'agr-1', { contract_type: CONTRACT, org_did: 'did:web:c.example', dataset: DATASET, columns: [] }]
]) {
    test(query + ': the id is in the policy input, the log line and every lakehouse call; the answer does not depend on it', async () => {
        const allow = { allow: true, reason: 'ok', predicate: '', columns: ['hour'] };
        const w = await pullData({ id: 'corr-data-1', agreementId, opa: allow });
        assert.deepEqual(w.seen.opa, [{ path: '/v1/data/' + query, input: Object.assign({}, input, { correlation_id: 'corr-data-1' }) }]);
        assert.deepEqual(w.seen.trino, ['corr-data-1', 'corr-data-1']);
        assert.deepEqual(w.events.map((e) => [e.correlationId, e.result, e.query]), [['corr-data-1', 'allowed', query]]);
        assert.equal(w.out.statusCode, 200);

        const without = await pullData({ agreementId, opa: allow });
        assert.deepEqual(without.seen.trino, [undefined, undefined]);
        assert.equal(JSON.stringify(without.out.payload), JSON.stringify(w.out.payload));
    });
    test(query + ': a refusal and an engine failure are logged with the id', async () => {
        const no = await pullData({ id: 'corr-data-2', agreementId, opa: { allow: false, reason: 'no' } });
        assert.equal(no.out.statusCode, 403);
        assert.deepEqual(no.events.map((e) => [e.correlationId, e.result, e.reason]), [['corr-data-2', 'denied', 'no']]);
        const down = await pullData({ id: 'corr-data-3', agreementId });
        assert.equal(down.out.statusCode, 503);
        assert.deepEqual(down.events.map((e) => [e.correlationId, e.result]), [['corr-data-3', 'error']]);
        assert.equal(no.seen.trino.length + down.seen.trino.length, 0);
    });
}
