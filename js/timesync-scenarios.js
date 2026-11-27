/*
 * Presets for the time-sync player.
 *
 * Participant fields:
 *   step     step size Δ in virtual milliseconds
 *   work     real time one step takes (illustrative units)
 *   slow     { stepIndex: work } overrides for single steps
 *   handler  "blocking" (SetSimulationStepHandler) or "async" (SetSimulationStepHandlerAsync)
 *   sends    [{ steps: [i, ...] | every: n, offset, to: [names], label, at }]
 *            `at` is the fraction of the step at which Send() is called
 *   replies  [{ on: label, label }] answer from the reception handler, outside the step
 *
 * `moments` point the reader at a trace row: find(row, run) picks the first match.
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === "object" && module.exports) {
        module.exports = api;
    } else {
        root.SilKitTimeSyncScenarios = api;
    }
})(typeof self !== "undefined" ? self : this, function () {
    "use strict";

    var scenarios = [
        {
            id: "equal",
            title: "Two participants, equal step sizes",
            blurb:
                "A and B both step in 1 ms. A computes faster, so after each step it has to wait for B's NextSimTask before it may go on.",
            latency: 0.25,
            until: 5,
            participants: [
                { name: "A", step: 1, work: 0.6, handler: "blocking", sends: [{ steps: [1, 3], to: ["B"], label: "Data", at: 0.4 }] },
                { name: "B", step: 1, work: 1.2, handler: "blocking" },
            ],
            moments: [
                {
                    label: "Nobody starts before every peer's first NextSimTask(0 ms) has arrived",
                    find: function (r) {
                        return r.kind === "step-start" && r.who === "A" && r.T === 0;
                    },
                },
                {
                    label: "A is done with 1 ms, but B hasn't announced 2 ms yet: A waits",
                    find: function (r) {
                        return r.kind === "wait" && r.who === "A" && r.text.indexOf("2 ms") > 0;
                    },
                },
                {
                    label: "A calls Send() mid-step, but the frame leaves only when A's handler returns",
                    find: function (r) {
                        return r.kind === "send-call" && r.who === "A";
                    },
                },
                {
                    label: "The frame reaches B during B's blocking step and has to wait",
                    find: function (r) {
                        return r.kind === "held" && r.who === "B";
                    },
                },
                {
                    label: "B's reception handler runs once B's step handler returns",
                    find: function (r) {
                        return r.kind === "deliver" && r.who === "B";
                    },
                },
            ],
        },
        {
            id: "diff",
            title: "Different step sizes",
            blurb:
                "A steps in 1 ms, B in 3 ms. Once B announces 3 ms, A may run 1, 2 and 3 ms without waiting; then it needs B's next announcement. A's frames can reach B stamped ahead of B's Now(): B's step at 0 ms covers [0, 3 ms), so a frame from 1 ms belongs to it.",
            latency: 0.25,
            until: 9,
            participants: [
                { name: "A", step: 1, work: 0.5, handler: "blocking", sends: [{ steps: [1, 4], to: ["B"], label: "From-A", at: 0.5 }] },
                { name: "B", step: 3, work: 1.1, handler: "blocking", sends: [{ every: 1, to: ["A"], label: "From-B", at: 0.5 }] },
            ],
            moments: [
                {
                    label: "B announces 3 ms, which covers A's steps 1, 2 and 3 ms",
                    find: function (r) {
                        return r.kind === "announce" && r.who === "B" && r.text.indexOf("(3 ms)") > 0;
                    },
                },
                {
                    label: "A runs into 4 ms and has to wait for B's next step",
                    find: function (r) {
                        return r.kind === "wait" && r.who === "A" && r.text.indexOf("4 ms") > 0;
                    },
                },
                {
                    label: "B waits too: its step 3 ms needs A to have announced 3 ms",
                    find: function (r) {
                        return r.kind === "wait" && r.who === "B" && r.text.indexOf("3 ms") > 0;
                    },
                },
                {
                    label: "A's frame from 1 ms reaches B at Now() = 0 ms: inside B's step [0, 3 ms)",
                    find: function (r) {
                        return r.kind === "deliver" && r.who === "B" && r.verdict === "ahead";
                    },
                },
            ],
        },
        {
            id: "slow",
            title: "One slow step holds everyone",
            blurb:
                "B's step at 2 ms takes four times as long. Nobody can overtake it: virtual time only advances as fast as the slowest participant.",
            latency: 0.25,
            until: 6,
            participants: [
                { name: "A", step: 1, work: 0.6, handler: "blocking" },
                { name: "B", step: 1, work: 0.6, slow: { 2: 2.6 }, handler: "blocking", sends: [{ steps: [2], to: ["A", "C"], label: "Data", at: 0.5 }] },
                { name: "C", step: 1, work: 0.6, handler: "blocking" },
            ],
            moments: [
                {
                    label: "B starts its slow step at 2 ms",
                    find: function (r) {
                        return r.kind === "step-start" && r.who === "B" && r.T === 2;
                    },
                },
                {
                    label: "A and C finish 2 ms and wait for B's NextSimTask(3 ms)",
                    find: function (r) {
                        return r.kind === "wait" && r.who === "A" && r.text.indexOf("3 ms") > 0;
                    },
                },
                {
                    label: "B's frame and its NextSimTask arrive in the order they were sent",
                    find: function (r) {
                        return r.kind === "deliver" && r.who === "A";
                    },
                },
            ],
        },
        {
            id: "async",
            title: "Blocking vs. asynchronous step handler",
            blurb:
                "A uses SetSimulationStepHandlerAsync: its handler returns at once, and the step ends with CompleteSimulationStep(). B blocks for its whole step. Compare when their frames leave and when each side gets to see the other's.",
            latency: 0.25,
            until: 4,
            participants: [
                { name: "A", step: 1, work: 1.5, handler: "async", sends: [{ every: 1, to: ["B"], label: "From-A", at: 0.35 }] },
                { name: "B", step: 1, work: 1.2, handler: "blocking", sends: [{ every: 1, to: ["A"], label: "From-B", at: 0.3 }] },
            ],
            moments: [
                {
                    label: "A's async handler returns: communication flows during A's step",
                    find: function (r) {
                        return r.kind === "handler-return" && r.who === "A";
                    },
                },
                {
                    label: "A's frame leaves at once, mid-step",
                    find: function (r) {
                        return r.kind === "send" && r.who === "A";
                    },
                },
                {
                    label: "It reaches B during B's blocking step and has to wait",
                    find: function (r) {
                        return r.kind === "held" && r.who === "B";
                    },
                },
                {
                    label: "B's frame reaches A while A's async step is still running",
                    find: function (r) {
                        return r.kind === "deliver" && r.who === "A" && r.text.indexOf("during its async step") > 0;
                    },
                },
            ],
        },
        {
            id: "three",
            title: "Three participants: early and out-of-order messages",
            blurb:
                "A's messages to C take longer than the others, e.g. over a slower network path. B gets A's NextSimTask first, runs its next step and sends to C, while C is still waiting for the same NextSimTask. So C sees a timestamp one step ahead of its Now(), and B's newer frame before A's older one. Both are allowed: SIL Kit keeps each sender's order but doesn't sort across senders.",
            latency: 0.25,
            links: { "A>C": 1.0 },
            until: 5,
            participants: [
                { name: "A", step: 1, work: 0.5, handler: "blocking", sends: [{ every: 1, to: ["C"], label: "From-A", at: 0.5 }] },
                { name: "B", step: 1, work: 0.4, handler: "blocking", sends: [{ every: 1, to: ["C"], label: "From-B", at: 0.5 }] },
                { name: "C", step: 1, work: 0.4, handler: "blocking" },
            ],
            moments: [
                {
                    label: "B already has A's NextSimTask(2 ms) and starts 2 ms; C is still waiting for it",
                    find: function (r) {
                        return r.kind === "step-start" && r.who === "B" && r.T === 2;
                    },
                },
                {
                    label: "C gets B's frame stamped one step ahead of its Now()",
                    find: function (r) {
                        return r.kind === "deliver" && r.verdict === "ahead";
                    },
                },
                {
                    label: "Then A's older frame arrives: newer before older, across senders",
                    find: function (r) {
                        return r.kind === "deliver" && r.inversion;
                    },
                },
            ],
        },
        {
            id: "reply",
            title: "Reply from a reception handler: late messages",
            blurb:
                "B answers A's request straight from its reception handler, outside any step. The reply carries B's Now(), the start of its last step, but B has already announced its next one, so A has moved on: the reply arrives late. SIL Kit's trivial LIN simulation answers a header the same way.",
            latency: 0.25,
            until: 6,
            participants: [
                { name: "A", step: 1, work: 0.6, handler: "blocking", sends: [{ steps: [1, 3], to: ["B"], label: "Request", at: 0.5 }] },
                { name: "B", step: 1, work: 0.6, handler: "blocking", replies: [{ on: "Request", label: "Reply" }] },
            ],
            moments: [
                {
                    label: "B's reception handler answers, outside its step",
                    find: function (r) {
                        return r.kind === "send" && r.who === "B" && r.outside;
                    },
                },
                {
                    label: "A gets a reply older than its Now(): late",
                    find: function (r) {
                        return r.kind === "deliver" && r.who === "A" && r.verdict === "late";
                    },
                },
            ],
        },
    ];

    function byId(id) {
        for (var i = 0; i < scenarios.length; i++) {
            if (scenarios[i].id === id) {
                return scenarios[i];
            }
        }
        return scenarios[0];
    }

    return { scenarios: scenarios, byId: byId };
});
