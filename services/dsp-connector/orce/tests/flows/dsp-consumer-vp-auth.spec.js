// SPDX-License-Identifier: Apache-2.0
/* eslint-disable */
//
// dsp-consumer-vp-auth.spec.js — NF-2 authenticated-hop coverage.
//
// Drives the REAL committed `func` strings via ../harness/run-node.js (no
// hand-mirrored logic to drift): the consumer's two internal provider hops
// (POST /dsp/transfers, GET /dsp/transfers/:id) attach the VP from iam.issue
// as an Authorization: Bearer header alongside Content-Type — the regression
// guard for the enforce-mode ingest path. The VP itself comes from the W-Stack
// (iam-issue-wstack.spec.js).
//
const test = require('node:test');
const assert = require('node:assert/strict');
const { runNode } = require('../harness/run-node.js');

const CONSUMER_FLOW = '../flows/facis-dsp-consumer.json';

const FAKE_VP = 'eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJ4In0.sig';

// ---- 1. hop headers carry the Bearer VP ----

test('prep-transfer: msg.vpToken becomes Authorization: Bearer on the POST hop, stashed for the GET hop', async () => {
    const r = await runNode(CONSUMER_FLOW, 'dsp-consumer-prep-transfer-fn', {
        msg: { vpToken: FAKE_VP, payload: { providerBaseUrl: 'https://p.example', assetId: 'a', agreementId: 'agr-1' } }
    });
    const out = r.result[1];
    assert.equal(out.headers['Content-Type'], 'application/json');
    assert.equal(out.headers['Authorization'], 'Bearer ' + FAKE_VP);
    assert.equal(out._dspConsumer.vp, FAKE_VP);
});

test('prep-transfer: no VP (mint failed / warn mode) → Content-Type only, no Authorization, still proceeds', async () => {
    const r = await runNode(CONSUMER_FLOW, 'dsp-consumer-prep-transfer-fn', {
        msg: { payload: { providerBaseUrl: 'https://p.example', assetId: 'a', agreementId: 'agr-1' } }
    });
    const out = r.result[1];
    assert.equal(out.headers['Content-Type'], 'application/json');
    assert.ok(!('Authorization' in out.headers));
    assert.equal(out._dspConsumer.vp, '');
});

test('the GET hop gets a presentation of its own: the provider refuses one it has seen', async () => {
    const { result: [refused, present, direct] } = await runNode(CONSUMER_FLOW, 'dsp-consumer-prep-get-transfer-fn', {
        msg: { statusCode: 202, payload: { transferId: 'tp-1' }, vpToken: FAKE_VP, _dspConsumer: { providerBaseUrl: 'https://p.example', vp: FAKE_VP } }
    });
    assert.deepEqual([refused, direct], [null, null]);
    assert.equal(JSON.stringify(present.payload), '{"providerBaseUrl":"https://p.example"}', 'made for the provider that is called');
    assert.ok(!('vpToken' in present), 'the first presentation is not kept');
    const flow = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'flows', 'facis-dsp-consumer.json'), 'utf8')), node = (id) => flow.find((n) => n.id === id);
    const issue = node(node('dsp-consumer-prep-get-transfer-fn').wires[1][0]);
    assert.deepEqual([issue.type, issue.links], ['link call', ['dsp-iam-issue-in']]);
    assert.deepEqual(issue.wires, [['dsp-consumer-get-transfer-fn']]);

    present.vpToken = FAKE_VP + '-2';
    const get = (await runNode(CONSUMER_FLOW, 'dsp-consumer-get-transfer-fn', { msg: present })).result[1];
    assert.equal(get.url, 'https://p.example/dsp/transfers/tp-1');
    assert.equal(get.headers['Authorization'], 'Bearer ' + FAKE_VP + '-2');
    assert.equal(get.headers['Content-Type'], 'application/json');
});

test('the GET hop: iam.issue refused is answered as such, nothing is called', async () => {
    const r = await runNode(CONSUMER_FLOW, 'dsp-consumer-get-transfer-fn', {
        msg: { iamIssueRejected: true, statusCode: 502, payload: { 'dspace:code': 'proof_failed' }, _dspConsumer: { providerBaseUrl: 'https://p.example', transferId: 'tp-1' } }
    });
    assert.equal(r.result[0].payload['dspace:code'], 'proof_failed');
    assert.equal(r.result[1], null);
});

test('the GET hop without a presentation (IAM off): no Authorization', async () => {
    const { result: [, present, direct] } = await runNode(CONSUMER_FLOW, 'dsp-consumer-prep-get-transfer-fn', {
        msg: { statusCode: 202, payload: { transferId: 'tp-1' }, _dspConsumer: { providerBaseUrl: 'https://p.example', vp: '' } }
    });
    assert.equal(present, null);
    const get = (await runNode(CONSUMER_FLOW, 'dsp-consumer-get-transfer-fn', { msg: direct })).result[1];
    assert.ok(!('Authorization' in get.headers));
});

test('prep-transfer: fields that are not strings are refused, not thrown on', async () => {
    const flow = require('path').join(__dirname, '..', '..', 'flows', 'facis-dsp-consumer.json');
    for (const bad of [['https://p.example'], 5, {}]) {
        const r = await require('../harness/run-node.js').runNode(flow, 'dsp-consumer-prep-transfer-fn', { msg: { payload: { providerBaseUrl: bad, assetId: 'a', agreementId: 'b' } }, env: {}, globalCtx: new Map() });
        assert.deepEqual([r.errors.length, r.result[0] && r.result[0].statusCode, r.result[1]], [0, 422, null]);
    }
});
