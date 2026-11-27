/*
 * SIL Kit virtual time synchronization as a discrete-event model.
 *
 * Follows SIL Kit v5.0.8 (TimeConfiguration.cpp, TimeSyncService.cpp):
 *  - every peer starts as "not announced" (-1), so step 0 waits for every peer's NextSimTask(0);
 *  - a participant may start step T once every peer has announced a next step >= T
 *    (TimeConfiguration::OtherParticipantHasLowerTimepoint);
 *  - a blocking step handler runs on the I/O thread: what it sends goes on the wire when it
 *    returns, and incoming messages wait until then;
 *  - a NextSimTask that makes a step possible starts it right away (ReceiveNextSimTask);
 *  - an async handler unblocks communication when it returns; the step ends with
 *    CompleteSimulationStep().
 *
 * Real-time durations are illustrative units, virtual times are milliseconds.
 * The exact interleaving on the I/O thread is simplified: messages held back by a blocking
 * step are handled, in arrival order, right after it returns.
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === "object" && module.exports) {
        module.exports = api;
    } else {
        root.SilKitTimeSync = api;
    }
})(typeof self !== "undefined" ? self : this, function () {
    "use strict";

    var DEFAULT_LATENCY = 0.3;
    var DEFAULT_UNTIL = 6;
    var ASYNC_HANDLER_CALL = 0.15;

    function fmtMs(t) {
        if (t === null || t === undefined || t < 0) {
            return "–";
        }
        var rounded = Math.round(t * 1000) / 1000;
        return rounded + " ms";
    }

    function ruleMatchesStep(rule, stepIndex) {
        if (rule.steps) {
            return rule.steps.indexOf(stepIndex) >= 0;
        }
        if (rule.every) {
            var offset = rule.offset || 0;
            return stepIndex >= offset && (stepIndex - offset) % rule.every === 0;
        }
        return false;
    }

    function stepDuration(cfg, stepIndex) {
        if (cfg.slow && cfg.slow[stepIndex] !== undefined) {
            return cfg.slow[stepIndex];
        }
        return cfg.work;
    }

    function createQueue() {
        var items = [];
        var seq = 0;
        return {
            push: function (w, fn) {
                var item = { w: w, seq: seq++, fn: fn };
                var i = items.length;
                while (i > 0 && (items[i - 1].w > w || (items[i - 1].w === w && items[i - 1].seq > item.seq))) {
                    i--;
                }
                items.splice(i, 0, item);
            },
            shift: function () {
                return items.shift();
            },
            size: function () {
                return items.length;
            },
        };
    }

    function simulate(scenario) {
        var latency = scenario.latency !== undefined ? scenario.latency : DEFAULT_LATENCY;
        var until = scenario.until !== undefined ? scenario.until : DEFAULT_UNTIL;
        var names = scenario.participants.map(function (p) {
            return p.name;
        });

        var steps = [];
        var waits = [];
        var messages = [];
        var trace = [];
        var states = [];
        var queue = createQueue();
        var counters = { step: 0, wait: 0, msg: 0, label: {} };

        var parts = {};
        scenario.participants.forEach(function (cfg) {
            var known = {};
            names.forEach(function (n) {
                if (n !== cfg.name) {
                    known[n] = -1;
                }
            });
            parts[cfg.name] = {
                cfg: cfg,
                name: cfg.name,
                handler: cfg.handler === "async" ? "async" : "blocking",
                now: -1,
                next: 0,
                stepIndex: -1,
                known: known,
                phase: "idle",
                ioBlocked: false,
                held: [],
                outQueue: [],
                newestFrom: {},
                wait: null,
                lastAnnounced: null,
                done: false,
            };
        });

        function peersOf(p) {
            return names.filter(function (n) {
                return n !== p.name;
            });
        }

        function log(w, who, kind, text, refs, extra) {
            var row = { w: w, who: who, kind: kind, text: text, refs: refs || [] };
            if (extra) {
                Object.keys(extra).forEach(function (k) {
                    row[k] = extra[k];
                });
            }
            row.index = trace.length;
            trace.push(row);
            return row;
        }

        function snapshot(p, w) {
            var known = {};
            Object.keys(p.known).forEach(function (k) {
                known[k] = p.known[k];
            });
            states.push({
                w: w,
                who: p.name,
                now: p.now,
                next: p.next,
                known: known,
                phase: p.phase,
                waitingFor: p.wait ? p.wait.blockers.slice() : [],
                held: p.held.length,
                done: p.done,
            });
        }

        function linkLatency(from, to) {
            var key = from + ">" + to;
            if (scenario.links && scenario.links[key] !== undefined) {
                return scenario.links[key];
            }
            return latency;
        }

        function wire(m, w) {
            m.sendW = w;
            m.arriveW = w + linkLatency(m.from, m.to);
            queue.push(m.arriveW, function () {
                arrive(m);
            });
        }

        function announce(p, w) {
            if (p.next === p.lastAnnounced) {
                return;
            }
            p.lastAnnounced = p.next;
            var refs = [];
            peersOf(p).forEach(function (to) {
                var m = { id: "m" + counters.msg++, kind: "nst", from: p.name, to: to, value: p.next };
                messages.push(m);
                refs.push(m.id);
                wire(m, w);
            });
            log(w, p.name, "announce", "sends NextSimTask(" + fmtMs(p.next) + ") to " + peersOf(p).join(", "), refs);
        }

        function nextLabel(base) {
            counters.label[base] = (counters.label[base] || 0) + 1;
            return base + " " + counters.label[base];
        }

        function send(p, w, targets, label, origin) {
            var outside = p.phase === "idle";
            var created = [];
            targets.forEach(function (to) {
                var m = {
                    id: "m" + counters.msg++,
                    kind: "data",
                    from: p.name,
                    to: to,
                    label: label,
                    tau: p.now,
                    senderStep: p.cfg.step,
                    callW: w,
                    outside: outside,
                    origin: origin || null,
                };
                messages.push(m);
                created.push(m);
            });
            var refs = created.map(function (m) {
                return m.id;
            });
            var what = label + " (timestamp " + fmtMs(p.now) + ") to " + targets.join(", ");
            if (p.ioBlocked) {
                created.forEach(function (m) {
                    m.queued = true;
                    p.outQueue.push(m);
                });
                log(w, p.name, "send-call", "calls Send(" + what + "); it goes on the wire when the handler returns", refs);
            } else {
                created.forEach(function (m) {
                    wire(m, w);
                });
                var where = outside ? " from a reception handler, outside its step" : "";
                log(w, p.name, "send", "sends " + what + where, refs, { outside: outside });
            }
        }

        function flush(p, w) {
            if (!p.outQueue.length) {
                return;
            }
            var refs = [];
            p.outQueue.forEach(function (m) {
                wire(m, w);
                refs.push(m.id);
            });
            var labels = p.outQueue
                .map(function (m) {
                    return m.label + " to " + m.to;
                })
                .join(", ");
            p.outQueue = [];
            log(w, p.name, "send", "puts " + labels + " on the wire", refs);
        }

        function arrive(m) {
            var r = parts[m.to];
            var w = m.arriveW;
            if (r.ioBlocked) {
                m.held = true;
                r.held.push(m);
                if (m.kind === "data") {
                    log(w, r.name, "held", m.label + " from " + m.from + " arrives; its reception handler waits for the step handler to return", [m.id]);
                }
                snapshot(r, w);
                return;
            }
            handle(r, m, w);
        }

        function handle(r, m, w) {
            m.deliverW = w;
            if (m.kind === "nst") {
                r.known[m.from] = Math.max(r.known[m.from], m.value);
                log(w, r.name, "learn", "receives NextSimTask(" + fmtMs(m.value) + ") from " + m.from, [m.id]);
                snapshot(r, w);
                tryAdvance(r, w);
                return;
            }
            m.receiverNow = r.now;
            m.receiverStep = r.cfg.step;
            m.offset = m.tau - r.now;
            m.receiverPhase = r.phase;
            var verdict;
            if (r.now < 0) {
                m.verdict = "before-start";
                m.offset = null;
                verdict = "arrives before its first step";
            } else if (m.offset < 0) {
                m.verdict = "late";
                verdict = "late: " + fmtMs(-m.offset) + " older than Now() = " + fmtMs(r.now);
            } else if (m.offset > 0) {
                m.verdict = "ahead";
                verdict = fmtMs(m.offset) + " ahead of Now() = " + fmtMs(r.now);
            } else {
                m.verdict = "ok";
                verdict = "timestamp = Now()";
            }
            var newer = null;
            Object.keys(r.newestFrom).forEach(function (sender) {
                var seen = r.newestFrom[sender];
                if (sender !== m.from && seen.tau > m.tau && (!newer || seen.tau > newer.tau)) {
                    newer = seen;
                }
            });
            if (newer) {
                m.inversion = newer.id;
                verdict += "; older than " + newer.label + " from " + newer.from + ", which came first";
            }
            if (!r.newestFrom[m.from] || r.newestFrom[m.from].tau <= m.tau) {
                r.newestFrom[m.from] = m;
            }
            var where = r.phase === "async-work" ? ", during its async step" : "";
            log(w, r.name, "deliver", "reception handler gets " + m.label + " from " + m.from + where + ": " + verdict, [m.id], {
                verdict: m.verdict,
                inversion: !!newer,
            });
            (r.cfg.replies || []).forEach(function (rule) {
                if (m.label.indexOf(rule.on + " ") === 0) {
                    var num = m.label.slice(rule.on.length + 1);
                    send(r, w, [m.from], rule.label + " " + num, m.id);
                }
            });
        }

        function drain(p, w) {
            while (p.held.length && !p.ioBlocked) {
                var m = p.held.shift();
                handle(p, m, w);
            }
        }

        function tryAdvance(p, w) {
            if (p.phase !== "idle" || p.done) {
                return;
            }
            if (p.next >= until) {
                p.done = true;
                if (p.wait) {
                    p.wait.end = w;
                    p.wait = null;
                }
                snapshot(p, w);
                return;
            }
            var blockers = peersOf(p).filter(function (q) {
                return p.known[q] < p.next;
            });
            if (blockers.length) {
                if (!p.wait) {
                    p.wait = { id: "w" + counters.wait++, who: p.name, start: w, end: null, blockers: blockers };
                    waits.push(p.wait);
                    var why = blockers
                        .map(function (q) {
                            return p.known[q] < 0 ? q + " hasn't announced yet" : q + " announced " + fmtMs(p.known[q]);
                        })
                        .join(", ");
                    log(w, p.name, "wait", "waits: next step is " + fmtMs(p.next) + ", but " + why, [p.wait.id]);
                } else {
                    p.wait.blockers = blockers;
                }
                snapshot(p, w);
                return;
            }
            if (p.wait) {
                p.wait.end = w;
                p.wait = null;
            }
            startStep(p, w);
        }

        function startStep(p, w) {
            var cfg = p.cfg;
            var T = p.next;
            p.stepIndex += 1;
            p.now = T;
            p.next = T + cfg.step;
            var dur = stepDuration(cfg, p.stepIndex);
            var step = {
                id: "s" + counters.step++,
                who: p.name,
                index: p.stepIndex,
                T: T,
                duration: cfg.step,
                start: w,
                end: w + dur,
                handler: p.handler,
                handlerReturn: null,
            };
            steps.push(step);
            p.ioBlocked = true;
            p.phase = p.handler === "async" ? "async-handler" : "blocking";
            log(w, p.name, "step-start", "step handler called: now = " + fmtMs(T) + ", duration = " + fmtMs(cfg.step), [step.id], { T: T });
            snapshot(p, w);

            (cfg.sends || []).forEach(function (rule) {
                if (!ruleMatchesStep(rule, p.stepIndex)) {
                    return;
                }
                var at = Math.min(Math.max(rule.at !== undefined ? rule.at : 0.5, 0.05), 0.95);
                var label = nextLabel(rule.label);
                queue.push(w + at * dur, function () {
                    send(p, w + at * dur, rule.to, label);
                });
            });

            if (p.handler === "async") {
                var ret = w + Math.min(ASYNC_HANDLER_CALL, dur * 0.4);
                step.handlerReturn = ret;
                queue.push(ret, function () {
                    asyncReturn(p, ret);
                });
                queue.push(step.end, function () {
                    asyncComplete(p, step);
                });
            } else {
                queue.push(step.end, function () {
                    blockingEnd(p, step);
                });
            }
        }

        function blockingEnd(p, step) {
            var w = step.end;
            p.phase = "idle";
            p.ioBlocked = false;
            log(w, p.name, "step-end", "step handler returns: step " + fmtMs(step.T) + " is done", [step.id]);
            flush(p, w);
            announce(p, w);
            snapshot(p, w);
            drain(p, w);
            tryAdvance(p, w);
        }

        function asyncReturn(p, w) {
            p.ioBlocked = false;
            p.phase = "async-work";
            log(w, p.name, "handler-return", "async step handler returns; communication flows until CompleteSimulationStep()", []);
            flush(p, w);
            snapshot(p, w);
            drain(p, w);
        }

        function asyncComplete(p, step) {
            var w = step.end;
            p.phase = "idle";
            log(w, p.name, "step-end", "calls CompleteSimulationStep(): step " + fmtMs(step.T) + " is done", [step.id]);
            announce(p, w);
            snapshot(p, w);
            tryAdvance(p, w);
        }

        names.forEach(function (n) {
            var p = parts[n];
            var startAt = p.cfg.startAt || 0;
            queue.push(startAt, function () {
                log(startAt, p.name, "running", "enters Running and starts the time synchronization", []);
                announce(p, startAt);
                snapshot(p, startAt);
                tryAdvance(p, startAt);
            });
        });

        var guard = 0;
        while (queue.size() && guard < 100000) {
            guard++;
            queue.shift().fn();
        }

        var end = 0;
        steps.forEach(function (s) {
            end = Math.max(end, s.end);
        });
        messages.forEach(function (m) {
            end = Math.max(end, m.deliverW !== undefined ? m.deliverW : m.arriveW || 0);
        });
        waits.forEach(function (wt) {
            if (wt.end === null) {
                wt.end = end;
            }
        });
        var instantWaits = {};
        waits = waits.filter(function (wt) {
            if (wt.end - wt.start < 1e-9) {
                instantWaits[wt.id] = true;
                return false;
            }
            return true;
        });
        trace = trace.filter(function (row) {
            return !(row.kind === "wait" && instantWaits[row.refs[0]]);
        });
        trace.forEach(function (row, i) {
            row.index = i;
        });

        return {
            participants: scenario.participants.map(function (cfg) {
                return { name: cfg.name, step: cfg.step, handler: parts[cfg.name].handler, work: cfg.work };
            }),
            latency: latency,
            links: scenario.links || {},
            until: until,
            steps: steps,
            waits: waits,
            messages: messages,
            trace: trace,
            states: states,
            end: end,
        };
    }

    return { simulate: simulate, fmtMs: fmtMs };
});
