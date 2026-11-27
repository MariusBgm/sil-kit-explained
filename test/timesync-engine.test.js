// Run from source/: node --test
// Checks the model against SIL Kit's documented rules and measured behaviour, using only the
// recorded messages and steps, not the engine's internal state.
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { simulate } = require("../js/timesync-engine.js");
const { scenarios, byId } = require("../js/timesync-scenarios.js");

const EPS = 1e-9;

function runs() {
    return scenarios.map((sc) => ({ sc, run: simulate(sc) }));
}

function names(run) {
    return run.participants.map((p) => p.name);
}

test("a step at T starts only after every peer's NextSimTask >= T was handled", () => {
    for (const { sc, run } of runs()) {
        for (const step of run.steps) {
            for (const peer of names(run).filter((n) => n !== step.who)) {
                const covering = run.messages.filter(
                    (m) => m.kind === "nst" && m.from === peer && m.to === step.who && m.value >= step.T && m.deliverW <= step.start + EPS
                );
                assert.ok(covering.length > 0, `${sc.id}: ${step.who} started ${step.T} ms without ${peer}'s NextSimTask`);
            }
        }
    }
});

test("each participant's steps run back to back, never overlapping, with increasing time", () => {
    for (const { sc, run } of runs()) {
        for (const name of names(run)) {
            const own = run.steps.filter((s) => s.who === name);
            const cfg = sc.participants.find((p) => p.name === name);
            own.forEach((s, i) => {
                assert.strictEqual(s.T, i * cfg.step, `${sc.id}: ${name} step ${i}`);
                if (i > 0) {
                    assert.ok(s.start >= own[i - 1].end - EPS, `${sc.id}: ${name} steps overlap`);
                }
            });
        }
    }
});

test("messages between two participants keep their order (FIFO per link)", () => {
    for (const { sc, run } of runs()) {
        for (const from of names(run)) {
            for (const to of names(run)) {
                const link = run.messages.filter((m) => m.from === from && m.to === to);
                const bySend = link.slice().sort((a, b) => a.sendW - b.sendW || a.id.localeCompare(b.id, "en", { numeric: true }));
                const byDeliver = link.slice().sort((a, b) => a.deliverW - b.deliverW);
                assert.deepStrictEqual(
                    byDeliver.map((m) => m.id),
                    bySend.map((m) => m.id),
                    `${sc.id}: ${from}->${to} reordered`
                );
            }
        }
    }
});

test("a blocking handler delays sends to its end and receptions until it returns", () => {
    for (const { sc, run } of runs()) {
        const blocking = run.steps.filter((s) => s.handler === "blocking");
        for (const m of run.messages.filter((x) => x.kind === "data")) {
            for (const s of blocking) {
                if (s.who === m.to) {
                    const inside = m.deliverW > s.start + EPS && m.deliverW < s.end - EPS;
                    assert.ok(!inside, `${sc.id}: ${m.label} handled inside ${s.who}'s blocking step ${s.T}`);
                }
                if (s.who === m.from && m.callW > s.start && m.callW < s.end) {
                    assert.ok(Math.abs(m.sendW - s.end) < EPS, `${sc.id}: ${m.label} left before the handler returned`);
                }
            }
        }
    }
});

test("messages sent inside a step are never late (timestamp >= receiver's Now())", () => {
    for (const { sc, run } of runs()) {
        for (const m of run.messages.filter((x) => x.kind === "data" && !x.outside && x.verdict !== "before-start")) {
            assert.ok(m.offset >= 0, `${sc.id}: ${m.label} late by ${-m.offset}`);
            assert.ok(m.offset <= m.receiverStep + EPS, `${sc.id}: ${m.label} more than one step ahead`);
        }
    }
});

test("two participants with equal step sizes: inside sends arrive with timestamp = Now()", () => {
    const equalPairs = runs().filter(({ run }) => run.participants.length === 2 && run.participants[0].step === run.participants[1].step);
    assert.ok(equalPairs.length > 0);
    for (const { sc, run } of equalPairs) {
        for (const m of run.messages.filter((x) => x.kind === "data" && !x.outside)) {
            assert.strictEqual(m.offset, 0, `${sc.id}: ${m.label} offset ${m.offset}`);
        }
    }
});

test("a reply from a reception handler arrives late by the sender's step", () => {
    const run = simulate(byId("reply"));
    const replies = run.messages.filter((m) => m.kind === "data" && m.outside);
    assert.ok(replies.length > 0);
    for (const m of replies) {
        assert.strictEqual(m.verdict, "late");
        assert.ok(-m.offset <= m.senderStep + EPS);
    }
});

test("three participants show an early message and a cross-sender inversion", () => {
    const run = simulate(byId("three"));
    assert.ok(run.messages.some((m) => m.verdict === "ahead"));
    assert.ok(run.messages.some((m) => m.inversion));
});

test("different step sizes: A runs three steps per step of B", () => {
    const run = simulate(byId("diff"));
    const a = run.steps.filter((s) => s.who === "A").map((s) => s.T);
    const b = run.steps.filter((s) => s.who === "B").map((s) => s.T);
    assert.deepStrictEqual(b, [0, 3, 6]);
    assert.deepStrictEqual(a, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test("every scenario's key moments point at a trace row", () => {
    for (const { sc, run } of runs()) {
        for (const moment of sc.moments) {
            assert.ok(run.trace.some((r) => moment.find(r, run)), `${sc.id}: "${moment.label}" not found`);
        }
    }
});

test("no zero-length waits survive", () => {
    for (const { sc, run } of runs()) {
        for (const w of run.waits) {
            assert.ok(w.end - w.start > EPS, `${sc.id}: empty wait`);
        }
    }
});
