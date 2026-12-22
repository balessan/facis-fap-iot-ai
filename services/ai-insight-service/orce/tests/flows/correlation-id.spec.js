// SPDX-License-Identifier: Apache-2.0
"use strict";

// One correlation id per request: the caller's when it is a plain id, else a new
// one; answered, logged, given to the policy engine and sent to the data source.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { runNode } = require("../../../../dsp-connector/orce/tests/harness/run-node.js");

const flow = (name) => path.join(__dirname, "../../flows", `ai-insight-${name}.json`);

test("entry: a plain id is kept, an absent or malformed one replaced; the answer and the log carry the same", async () => {
    for (const [given, kept] of [["corr-caller.1_A", "corr-caller.1_A"], [undefined, "m1"], ["", "m1"], ["has space", "m1"], ["a\r\nb: c", "m1"], ["x".repeat(129), "m1"], [["a", "b"], "m1"]]) {
        const answered = [];
        const msg = { _msgid: "m1", req: { headers: given === undefined ? {} : { "x-correlation-id": given } }, res: { set: (k, v) => answered.push([k, v]) }, payload: {} };
        const r = await runNode(flow("auth"), "fn_auth_prep", { msg, globalCtx: new Map() });
        assert.deepEqual(answered, [["X-Correlation-Id", kept]]);
        assert.equal(msg._authCorrelationId, kept);
        assert.equal(JSON.parse(r.warnings.at(-1)).correlationId, kept);
    }
});

test("policy gate: every decision asked carries the id, and the answer does not depend on it", async () => {
    const ask = async (id, allow) => {
        const inputs = [];
        const r = await runNode(flow("policy"), "fn_policy_gate", {
            env: { AI_INSIGHT_RATE_LIMIT__ENABLED: "false" }, globalCtx: new Map(),
            msg: { req: { headers: { "x-agreement-id": "a", "x-asset-id": "b" } }, payload: {}, authRejected: false, _authCorrelationId: id,
                identity: { sub: "s", roles: ["data_scientist"], purpose: ["ai_insight"] }, _lakehouseReads: [{ layer: "gold", table: "net_grid_hourly", columns: ["hour"] }],
                _opaClient: async (p, b) => { inputs.push(b.input); return { status: 200, body: { result: { allow, reason: "r", columns: ["hour"] } } }; } },
        });
        return { ids: inputs.map((i) => i.correlation_id), answer: JSON.stringify(r.sent[0].map((m) => m && [m.statusCode, m.payload])) };
    };
    const yes = await ask("corr-1", true);
    assert.deepEqual(yes.ids, ["corr-1", "corr-1"]);
    assert.equal((await ask(undefined, true)).answer, yes.answer);
    const no = await ask("corr-2", false);
    assert.deepEqual(no.ids, ["corr-2"]);
    assert.equal((await ask(undefined, false)).answer, no.answer);
});

for (const [file, node, next] of [
    ["anomaly", "fn_run_trino_query_prepare", (m) => m._trinoNextHeaders],
    ["city-status", "fn_run_trino_city_prepare", (m) => m._trinoCityNextHeaders],
    ["energy-summary", "fn_run_trino_energy_prepare", (m) => m._energyTrino.nextHeaders],
]) {
    test(`data source: ${node} sends the id with the statement and the pages that follow`, async () => {
        const window = { start_ts: "2026-03-01T00:00:00Z", end_ts: "2026-03-02T00:00:00Z" };
        // what each role may read is not the subject here: every column is granted
        const policy = ["net_grid_hourly", "weather_hourly", "energy_cost_daily", "pv_self_consumption_daily", "event_impact_daily", "streetlight_zone_hourly"]
            .map((table) => ({ layer: "gold", table, predicate: "", columns: { includes: () => true, forEach: () => {} } }));
        const prepare = async (id) => (await runNode(flow(file), node, {
            globalCtx: new Map(),
            msg: { anomalyRequest: window, cityRequest: window, energyRequest: window, trinoAuth: { access_token: "t", user: "svc" }, _lakehousePolicy: policy, _authCorrelationId: id },
        })).result[0];
        const m = await prepare("corr-3");
        assert.equal(m.headers["X-Correlation-Id"], "corr-3");
        assert.equal(next(m)["X-Correlation-Id"], "corr-3");
        const without = await prepare(undefined);
        assert.ok(!("X-Correlation-Id" in without.headers));
        assert.equal(without.payload, m.payload);
    });
}
