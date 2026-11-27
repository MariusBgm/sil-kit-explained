/*
 * <silkit-timesync scenario="equal"></silkit-timesync>
 *
 * Plays a run of the time-sync model as a sequence diagram (real time flows down) with a
 * trace next to it. Needs timesync-engine.js and timesync-scenarios.js loaded first.
 * Classic script, no modules, so the page also works when opened from disk.
 */
(function () {
    "use strict";

    var Engine = window.SilKitTimeSync;
    var Scenarios = window.SilKitTimeSyncScenarios;
    var fmtMs = Engine.fmtMs;

    var SVGNS = "http://www.w3.org/2000/svg";
    var PX = 64;
    var TOP = 34;
    var GUTTER = 46;
    var EPS = 1e-6;
    var SPEEDS = [0.25, 0.5, 1, 2, 4];

    var SRC = "https://github.com/vectorgrp/sil-kit/blob/v5.0.8/SilKit/source/services/orchestration/";
    var DOCS = "https://vectorgrp.github.io/sil-kit-docs/simulation/simulation.html";
    var CODE = {
        running: ["TimeSyncService.cpp#L681-L707", "TimeSyncService::StartTime"],
        announce: ["TimeSyncService.cpp#L95-L111", "RequestNextStep sends the NextSimTask"],
        learn: ["TimeSyncService.cpp#L113-L149", "ReceiveNextSimTask"],
        wait: ["TimeConfiguration.cpp#L194-L210", "OtherParticipantHasLowerTimepoint: the rule"],
        "step-start": ["TimeSyncService.cpp#L528-L575", "TimeSyncService::ExecuteSimStep"],
        "step-end/blocking": ["TimeSyncService.cpp#L214-L228", "AdvanceTimeSimStepSync"],
        "step-end/async": ["TimeSyncService.cpp#L590-L632", "TimeSyncService::CompleteSimulationStep"],
        "handler-return": ["TimeSyncService.cpp#L230-L249", "AdvanceTimeSimStepAsync"],
    };
    var DOC_LINKS = {
        held: ["#blocking-vs-asynchronous-step-handler", "Docs: blocking vs. asynchronous step handler"],
        "send-call": ["#blocking-vs-asynchronous-step-handler", "Docs: blocking vs. asynchronous step handler"],
        deliver: ["#properties-and-limitations", "Docs: guarantees about message timestamps"],
    };

    var ICONS = {
        restart: "M6 5h2v14H6zM20 5v14L9 12z",
        prev: "M6 5h2v14H6zM18 5v14l-9-7z",
        play: "M7 4.5v15L19.5 12z",
        pause: "M6.5 5h4v14h-4zM13.5 5h4v14h-4z",
        next: "M16 5h2v14h-2zM6 5v14l9-7z",
    };

    function el(tag, attrs, children) {
        var node = document.createElement(tag);
        setAttrs(node, attrs);
        append(node, children);
        return node;
    }

    function svg(tag, attrs, children) {
        var node = document.createElementNS(SVGNS, tag);
        setAttrs(node, attrs);
        append(node, children);
        return node;
    }

    function setAttrs(node, attrs) {
        if (!attrs) {
            return;
        }
        Object.keys(attrs).forEach(function (k) {
            var v = attrs[k];
            if (v === null || v === undefined || v === false) {
                return;
            }
            if (k === "text") {
                node.textContent = v;
            } else {
                node.setAttribute(k, v === true ? "" : v);
            }
        });
    }

    function append(node, children) {
        if (children === undefined || children === null) {
            return;
        }
        if (!Array.isArray(children)) {
            children = [children];
        }
        children.forEach(function (c) {
            if (c === null || c === undefined || c === false) {
                return;
            }
            node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
        });
    }

    function icon(name) {
        return svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", class: "ts-icon" }, svg("path", { d: ICONS[name] }));
    }

    function cloneScenario(sc) {
        return {
            id: sc.id,
            latency: sc.latency,
            until: sc.until,
            links: Object.assign({}, sc.links || {}),
            participants: sc.participants.map(function (p) {
                return Object.assign({}, p);
            }),
        };
    }

    function lastIndexAtOrBefore(sortedTimes, t) {
        var lo = 0;
        var hi = sortedTimes.length - 1;
        var found = -1;
        while (lo <= hi) {
            var mid = (lo + hi) >> 1;
            if (sortedTimes[mid] <= t + EPS) {
                found = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        return found;
    }

    class TimeSyncPlayer extends HTMLElement {}

    TimeSyncPlayer.prototype.connectedCallback = function () {
        if (this._built) {
            return;
        }
        this._built = true;
        this.t = 0;
        this.playing = false;
        this.speed = 1;
        this.buildShell();
        var fromHash = /(?:^|[#&])timesync=([\w-]+)/.exec(window.location.hash);
        this.load(fromHash ? fromHash[1] : this.getAttribute("scenario") || Scenarios.scenarios[0].id, false);
        var self = this;
        window.addEventListener("hashchange", function () {
            var m = /(?:^|[#&])timesync=([\w-]+)/.exec(window.location.hash);
            if (m && m[1] !== self.base.id) {
                self.load(m[1], false);
            }
            if (m) {
                self.scrollIntoView({ behavior: "smooth", block: "start" });
            }
        });
        if (window.ResizeObserver) {
            var lastWidth = 0;
            new ResizeObserver(function () {
                var w = self.scroll.clientWidth;
                if (Math.abs(w - lastWidth) > 2) {
                    lastWidth = w;
                    self.render();
                }
            }).observe(this.scroll);
        }
    };

    TimeSyncPlayer.prototype.buildShell = function () {
        var self = this;
        this.classList.add("ts");
        this.setAttribute("tabindex", "-1");

        this.select = el(
            "select",
            { class: "ts-select", "aria-label": "Scenario" },
            Scenarios.scenarios.map(function (sc) {
                return el("option", { value: sc.id, text: sc.title });
            })
        );
        this.select.addEventListener("change", function () {
            self.load(self.select.value, true);
        });
        this.blurb = el("p", { class: "ts-blurb" });
        this.moments = el("ol", { class: "ts-moments" });

        function button(act, label) {
            var b = el("button", { type: "button", class: "ts-btn", "data-act": act, "aria-label": label, title: label }, icon(act));
            b.addEventListener("click", function () {
                self.action(act);
            });
            return b;
        }
        this.playBtn = button("play", "Play (space)");
        this.scrub = el("input", { type: "range", class: "ts-scrub", min: "0", max: "1", step: "0.01", value: "0", "aria-label": "Real time" });
        this.scrub.addEventListener("input", function () {
            self.pause();
            self.setTime(parseFloat(self.scrub.value), "scrub");
        });
        this.clock = el("span", { class: "ts-clock", "aria-live": "off" });
        this.speedSel = el(
            "select",
            { class: "ts-speed", "aria-label": "Playback speed" },
            SPEEDS.map(function (s) {
                return el("option", { value: String(s), text: s + "×", selected: s === 1 });
            })
        );
        this.speedSel.addEventListener("change", function () {
            self.speed = parseFloat(self.speedSel.value);
        });
        var nstToggle = el("input", { type: "checkbox", checked: true });
        nstToggle.addEventListener("change", function () {
            self.classList.toggle("hide-nst", !nstToggle.checked);
            self.updateTrace(true);
        });
        var ghostToggle = el("input", { type: "checkbox", checked: true });
        ghostToggle.addEventListener("change", function () {
            self.classList.toggle("hide-ghost", !ghostToggle.checked);
        });

        this.heads = el("div", { class: "ts-heads" });
        this.svgEl = svg("svg", { class: "ts-svg", role: "img", "aria-label": "Sequence diagram of the run" });
        this.scroll = el("div", { class: "ts-scroll" }, this.svgEl);
        this.trace = el("ol", { class: "ts-trace" });
        this.params = el("div", { class: "ts-params" });

        append(this, [
            el("div", { class: "ts-scenario" }, [
                el("label", { class: "ts-select-label" }, [el("span", { text: "Scenario" }), this.select]),
                this.blurb,
                el("div", { class: "ts-moments-head", text: "Key moments, click to jump there:" }),
                this.moments,
            ]),
            el("div", { class: "ts-controls", role: "toolbar", "aria-label": "Playback" }, [
                el("div", { class: "ts-buttons" }, [button("restart", "Back to the start"), button("prev", "Previous event (←)"), this.playBtn, button("next", "Next event (→)")]),
                this.scrub,
                this.clock,
                el("label", { class: "ts-opt" }, [el("span", { text: "Speed" }), this.speedSel]),
                el("label", { class: "ts-opt" }, [nstToggle, el("span", { text: "NextSimTask" })]),
                el("label", { class: "ts-opt" }, [ghostToggle, el("span", { text: "Preview" })]),
            ]),
            el("div", { class: "ts-body" }, [
                el("div", { class: "ts-stage" }, [this.heads, this.scroll]),
                el("div", { class: "ts-trace-wrap" }, [
                    el("div", { class: "ts-trace-head" }, [el("span", { text: "Trace" }), el("span", { class: "ts-trace-hint", text: "real time · participant · event" })]),
                    this.trace,
                ]),
            ]),
            this.buildLegend(),
            el("details", { class: "ts-setup" }, [el("summary", { text: "Change the setup" }), this.params]),
        ]);

        this.addEventListener("keydown", function (ev) {
            var tag = ev.target.tagName;
            if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
                return;
            }
            if (ev.key === " " && tag !== "BUTTON") {
                ev.preventDefault();
                self.action("play");
            } else if (ev.key === "ArrowRight") {
                ev.preventDefault();
                self.action("next");
            } else if (ev.key === "ArrowLeft") {
                ev.preventDefault();
                self.action("prev");
            }
        });
    };

    TimeSyncPlayer.prototype.buildLegend = function () {
        function item(sample, label) {
            return el("li", null, [svg("svg", { viewBox: "0 0 36 16", class: "ts-legend-icon", "aria-hidden": "true" }, sample), el("span", { text: label })]);
        }
        return el("ul", { class: "ts-legend", "aria-label": "Legend" }, [
            item(svg("rect", { x: 12, y: 1, width: 12, height: 14, rx: 2, class: "step" }), "step, blocking handler"),
            item(
                [svg("rect", { x: 12, y: 1, width: 12, height: 4, rx: 1, class: "step" }), svg("rect", { x: 12, y: 5, width: 12, height: 10, class: "step-async" })],
                "step, async handler until CompleteSimulationStep()"
            ),
            item(svg("rect", { x: 15, y: 1, width: 6, height: 14, class: "wait" }), "waiting for a NextSimTask"),
            item(svg("line", { x1: 2, y1: 4, x2: 32, y2: 12, class: "msg-nst", "marker-end": "url(#ts-legend-nst)" }), "NextSimTask"),
            item(svg("line", { x1: 2, y1: 4, x2: 32, y2: 12, class: "msg-data" }), "data, on time"),
            item(svg("line", { x1: 2, y1: 4, x2: 32, y2: 12, class: "msg-data v-ahead" }), "data, stamped ahead of Now() (allowed)"),
            item(svg("line", { x1: 2, y1: 4, x2: 32, y2: 12, class: "msg-data v-late" }), "data, late"),
            item(
                [svg("circle", { cx: 18, cy: 3, r: 3, class: "arrive-held" }), svg("line", { x1: 18, y1: 6, x2: 18, y2: 11, class: "hold-line" }), svg("circle", { cx: 18, cy: 13, r: 2.6, class: "deliver" })],
                "arrived, handled after the step"
            ),
        ]);
    };

    TimeSyncPlayer.prototype.load = function (id, updateHash) {
        this.base = Scenarios.byId(id);
        this.cfg = cloneScenario(this.base);
        this.select.value = this.base.id;
        this.blurb.textContent = this.base.blurb;
        if (updateHash && window.history && window.history.replaceState) {
            window.history.replaceState(null, "", "#timesync=" + this.base.id);
        }
        this.pause();
        this.t = 0;
        this.buildParams();
        this.resimulate();
    };

    TimeSyncPlayer.prototype.resimulate = function () {
        this.run = Engine.simulate(this.cfg);
        this.eventTimes = [];
        var self = this;
        this.run.trace.forEach(function (r) {
            if (!self.eventTimes.length || r.w - self.eventTimes[self.eventTimes.length - 1] > EPS) {
                self.eventTimes.push(r.w);
            }
        });
        this.statesBy = {};
        this.run.participants.forEach(function (p) {
            self.statesBy[p.name] = { times: [], rows: [] };
        });
        this.run.states.forEach(function (s) {
            self.statesBy[s.who].times.push(s.w);
            self.statesBy[s.who].rows.push(s);
        });
        this.scrub.max = String(this.run.end);
        this.t = Math.min(this.t, this.run.end);
        this.buildMoments();
        this.buildTrace();
        this.render();
    };

    TimeSyncPlayer.prototype.buildMoments = function () {
        var self = this;
        this.moments.textContent = "";
        this.base.moments.forEach(function (m) {
            var row = null;
            for (var i = 0; i < self.run.trace.length; i++) {
                if (m.find(self.run.trace[i], self.run)) {
                    row = self.run.trace[i];
                    break;
                }
            }
            var b = el("button", { type: "button", class: "ts-moment", disabled: !row }, [
                el("span", { class: "ts-moment-t", text: row ? row.w.toFixed(2) : "–" }),
                el("span", { text: m.label }),
            ]);
            b.addEventListener("click", function () {
                self.pause();
                self.setTime(row.w, "jump");
                self.focusRow(row);
            });
            self.moments.appendChild(el("li", null, b));
        });
    };

    TimeSyncPlayer.prototype.codeLink = function (row) {
        var key = row.kind;
        if (key === "step-end") {
            var p = this.run.participants.filter(function (x) {
                return x.name === row.who;
            })[0];
            key = "step-end/" + p.handler;
        }
        if (CODE[key]) {
            return el("a", { class: "ts-code", href: SRC + CODE[key][0], target: "_blank", rel: "noopener", title: CODE[key][1] + " (SIL Kit v5.0.8)", text: "code" });
        }
        if (DOC_LINKS[key]) {
            return el("a", { class: "ts-code", href: DOCS + DOC_LINKS[key][0], target: "_blank", rel: "noopener", title: DOC_LINKS[key][1], text: "docs" });
        }
        return null;
    };

    TimeSyncPlayer.prototype.buildTrace = function () {
        var self = this;
        this.trace.textContent = "";
        this.rows = this.run.trace.map(function (r) {
            var cls = "ts-row k-" + r.kind;
            if (r.kind === "announce" || r.kind === "learn") {
                cls += " is-nst";
            }
            if (r.verdict) {
                cls += " v-" + r.verdict;
            }
            if (r.inversion) {
                cls += " inversion";
            }
            var li = el("li", { class: cls + " future", "data-i": String(r.index) }, [
                el("span", { class: "ts-row-t", text: r.w.toFixed(2) }),
                el("span", { class: "ts-who who-" + self.whoIndex(r.who), text: r.who }),
                el("span", { class: "ts-row-text", text: r.text }),
                self.codeLink(r),
            ]);
            li.addEventListener("mouseenter", function () {
                self.highlight(r.refs, true);
            });
            li.addEventListener("mouseleave", function () {
                self.highlight(r.refs, false);
            });
            li.addEventListener("click", function (ev) {
                if (ev.target.tagName === "A") {
                    return;
                }
                self.pause();
                self.setTime(r.w, "trace");
            });
            self.trace.appendChild(li);
            return li;
        });
        this.visibleCount = 0;
    };

    TimeSyncPlayer.prototype.whoIndex = function (name) {
        for (var i = 0; i < this.run.participants.length; i++) {
            if (this.run.participants[i].name === name) {
                return i;
            }
        }
        return 0;
    };

    TimeSyncPlayer.prototype.buildParams = function () {
        var self = this;
        this.params.textContent = "";
        var rows = [];

        function onChange() {
            self.resimulate();
        }

        function range(label, value, min, max, step, unit, apply) {
            var out = el("output", { text: value + unit });
            var input = el("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(value), "aria-label": label });
            input.addEventListener("input", function () {
                var v = parseFloat(input.value);
                out.textContent = v + unit;
                apply(v);
                onChange();
            });
            return el("label", { class: "ts-param" }, [el("span", { text: label }), input, out]);
        }

        this.cfg.participants.forEach(function (p) {
            var stepSel = el(
                "select",
                { "aria-label": p.name + " step size" },
                [0.5, 1, 2, 3, 5].map(function (s) {
                    return el("option", { value: String(s), text: s + " ms", selected: s === p.step });
                })
            );
            stepSel.addEventListener("change", function () {
                p.step = parseFloat(stepSel.value);
                onChange();
            });
            var handlerSel = el("select", { "aria-label": p.name + " step handler" }, [
                el("option", { value: "blocking", text: "blocking", selected: p.handler !== "async" }),
                el("option", { value: "async", text: "async", selected: p.handler === "async" }),
            ]);
            handlerSel.addEventListener("change", function () {
                p.handler = handlerSel.value;
                onChange();
            });
            rows.push(
                el("div", { class: "ts-param-row" }, [
                    el("span", { class: "ts-who who-" + self.cfg.participants.indexOf(p), text: p.name }),
                    el("label", { class: "ts-param" }, [el("span", { text: "Step size" }), stepSel]),
                    el("label", { class: "ts-param" }, [el("span", { text: "Handler" }), handlerSel]),
                    range("Real time per step", p.work, 0.2, 3, 0.1, "", function (v) {
                        p.work = v;
                    }),
                ])
            );
        });
        rows.push(
            el("div", { class: "ts-param-row" }, [
                el("span", { class: "ts-who who-net", text: "net" }),
                range("Latency", this.cfg.latency, 0.05, 1.5, 0.05, "", function (v) {
                    self.cfg.latency = v;
                }),
            ].concat(
                Object.keys(this.cfg.links).map(function (key) {
                    return range(key.replace(">", " → ") + " latency", self.cfg.links[key], 0.05, 2, 0.05, "", function (v) {
                        self.cfg.links[key] = v;
                    });
                })
            ))
        );
        var reset = el("button", { type: "button", class: "ts-reset", text: "Back to the preset" });
        reset.addEventListener("click", function () {
            self.load(self.base.id, false);
        });
        rows.push(el("p", { class: "ts-param-note" }, [
            "Real time is in illustrative units. Sends and slow steps are tied to step numbers, so they follow when you change step sizes. ",
            reset,
        ]));
        append(this.params, rows);
    };

    TimeSyncPlayer.prototype.laneX = function (name) {
        return this.lanes[name];
    };

    TimeSyncPlayer.prototype.render = function () {
        if (!this.run) {
            return;
        }
        var self = this;
        var run = this.run;
        var width = Math.max(this.scroll.clientWidth || 640, 320);
        var n = run.participants.length;
        var laneW = (width - GUTTER - 8) / n;
        this.lanes = {};
        run.participants.forEach(function (p, i) {
            self.lanes[p.name] = GUTTER + laneW * (i + 0.5);
        });
        var height = TOP + run.end * PX + 36;
        var y = function (w) {
            return TOP + w * PX;
        };
        this.y = y;
        this.width = width;

        var root = this.svgEl;
        root.textContent = "";
        root.classList.toggle("dense", n >= 3 || laneW < 170);
        root.classList.toggle("narrow", laneW < 150);
        root.setAttribute("width", String(width));
        root.setAttribute("height", String(height));
        root.setAttribute("viewBox", "0 0 " + width + " " + height);

        var uid = "ts" + Math.random().toString(36).slice(2, 8);
        function marker(id, cls) {
            return svg("marker", { id: uid + id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, svg("path", { d: "M0,1 L9,5 L0,9 z", class: cls }));
        }
        var defs = svg("defs", null, [
            marker("nst", "head-nst"),
            marker("data", "head-data"),
            marker("late", "head-late"),
            marker("ahead", "head-ahead"),
            svg("pattern", { id: uid + "hatch", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, svg("rect", { width: 2.5, height: 6, class: "hatch" })),
            svg("pattern", { id: uid + "stripes", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(-45)" }, svg("rect", { width: 2, height: 6, class: "stripe" })),
            svg("clipPath", { id: uid + "clip" }, (this.clipRect = svg("rect", { x: 0, y: 0, width: width, height: 0 }))),
        ]);
        root.appendChild(defs);
        var legendMarker = document.getElementById("ts-legend-nst");
        if (!legendMarker) {
            var legendDefs = svg("svg", { width: 0, height: 0, style: "position:absolute", "aria-hidden": "true" }, svg("defs", null, svg("marker", { id: "ts-legend-nst", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: "auto" }, svg("path", { d: "M0,1 L9,5 L0,9 z", class: "head-nst" }))));
            this.appendChild(legendDefs);
        }

        var axis = svg("g", { class: "axis" });
        axis.appendChild(svg("text", { x: 6, y: 14, class: "axis-title", text: "real time ↓" }));
        for (var tick = 0; tick <= run.end + EPS; tick += 1) {
            axis.appendChild(svg("line", { x1: GUTTER - 6, x2: width, y1: y(tick), y2: y(tick), class: "grid" }));
            axis.appendChild(svg("text", { x: GUTTER - 10, y: y(tick) + 4, class: "tick", text: String(tick) }));
        }
        root.appendChild(axis);

        var content = svg("g", { class: "content" });
        run.participants.forEach(function (p) {
            content.appendChild(svg("line", { x1: self.lanes[p.name], x2: self.lanes[p.name], y1: TOP - 10, y2: height - 6, class: "lifeline" }));
        });

        run.waits.forEach(function (wt) {
            var x = self.lanes[wt.who];
            var g = svg("g", { class: "wait-g", "data-ref": wt.id });
            g.appendChild(svg("rect", { x: x - 3.5, y: y(wt.start), width: 7, height: Math.max(1, y(wt.end) - y(wt.start)), class: "wait", fill: "url(#" + uid + "hatch)" }));
            if ((wt.end - wt.start) * PX > 14) {
                g.appendChild(svg("text", { x: x - 10, y: y(wt.start) + 12, class: "wait-label", "text-anchor": "end", text: "waits for " + wt.blockers.join(", ") }));
            }
            content.appendChild(g);
        });

        run.steps.forEach(function (s) {
            var x = self.lanes[s.who];
            var g = svg("g", { class: "step-g", "data-ref": s.id });
            if (s.handler === "async") {
                g.appendChild(svg("rect", { x: x - 8, y: y(s.start), width: 16, height: Math.max(1, y(s.handlerReturn) - y(s.start)), rx: 2, class: "step" }));
                g.appendChild(svg("rect", { x: x - 8, y: y(s.handlerReturn), width: 16, height: Math.max(1, y(s.end) - y(s.handlerReturn)), class: "step-async" }));
                g.appendChild(svg("rect", { x: x - 8, y: y(s.handlerReturn), width: 16, height: Math.max(1, y(s.end) - y(s.handlerReturn)), fill: "url(#" + uid + "stripes)", class: "step-async-fill" }));
            } else {
                g.appendChild(svg("rect", { x: x - 8, y: y(s.start), width: 16, height: Math.max(1, y(s.end) - y(s.start)), rx: 2, class: "step" }));
            }
            g.appendChild(svg("text", { x: x + 13, y: y(s.start) + 12, class: "step-label", text: fmtMs(s.T) }));
            content.appendChild(g);
        });

        var msgLayer = svg("g", { class: "messages" });
        run.messages.forEach(function (m) {
            if (m.sendW === undefined) {
                return;
            }
            var xf = self.lanes[m.from];
            var xt = self.lanes[m.to];
            var dir = xt > xf ? 1 : -1;
            var x1 = xf + dir * 8;
            var x2 = xt - dir * 8;
            var y1 = y(m.sendW);
            var y2 = y(m.arriveW);
            var isNst = m.kind === "nst";
            var verdict = m.verdict || "ok";
            var g = svg("g", { class: "msg-g" + (isNst ? " is-nst" : " v-" + verdict), "data-ref": m.id });
            if (m.queued) {
                g.appendChild(svg("line", { x1: x1, x2: x1, y1: y(m.callW), y2: y1, class: "queue-line" }));
                g.appendChild(svg("circle", { cx: x1, cy: y(m.callW), r: 3.2, class: "send-call" }));
            }
            var head = isNst ? "nst" : verdict === "late" ? "late" : verdict === "ahead" ? "ahead" : "data";
            g.appendChild(svg("line", { x1: x1, y1: y1, x2: x2, y2: y2, class: isNst ? "msg-nst" : "msg-data v-" + verdict + (m.outside ? " outside" : ""), "marker-end": "url(#" + uid + head + ")" }));
            var hit = svg("line", { x1: x1, y1: y1, x2: x2, y2: y2, class: "hit" });
            g.appendChild(hit);
            if (m.held && m.deliverW !== undefined) {
                g.appendChild(svg("circle", { cx: x2, cy: y2, r: 3, class: "arrive-held" + (isNst ? " nst" : "") }));
                g.appendChild(svg("line", { x1: x2, x2: x2, y1: y2 + 3, y2: y(m.deliverW), class: "hold-line" + (isNst ? " nst" : "") }));
            }
            if (!isNst && m.deliverW !== undefined) {
                g.appendChild(svg("circle", { cx: x2, cy: y(m.deliverW), r: 3.2, class: "deliver v-" + verdict }));
                if (verdict === "late" || verdict === "ahead") {
                    var badge = verdict === "late" ? "late " + fmtMs(-m.offset) : "+" + fmtMs(m.offset);
                    g.appendChild(svg("text", { x: x2 - dir * 7, y: y(m.deliverW) + 14, "text-anchor": dir > 0 ? "end" : "start", class: "badge v-" + verdict, text: badge }));
                }
            }
            var frac = isNst ? 0.18 : 0.5;
            var lx = x1 + (x2 - x1) * frac;
            var ly = y1 + (y2 - y1) * frac - 4;
            var label = isNst ? "next " + fmtMs(m.value) : m.label + " · " + fmtMs(m.tau);
            g.appendChild(svg("text", { x: lx, y: ly, "text-anchor": "middle", class: isNst ? "nst-label" : "data-label v-" + verdict, text: label }));
            msgLayer.appendChild(g);
        });
        content.appendChild(msgLayer);

        var ghost = content.cloneNode(true);
        ghost.setAttribute("class", "content ghost");
        ghost.setAttribute("aria-hidden", "true");
        root.appendChild(ghost);
        content.setAttribute("clip-path", "url(#" + uid + "clip)");
        content.setAttribute("class", "content live");
        root.appendChild(content);
        this.live = content;

        this.playhead = svg("g", { class: "playhead" }, [svg("line", { x1: GUTTER - 6, x2: width, y1: 0, y2: 0 }), svg("rect", { x: 2, y: -9, width: GUTTER - 10, height: 18, rx: 4 }), svg("text", { x: (GUTTER - 8) / 2 + 1, y: 4, "text-anchor": "middle" })]);
        root.appendChild(this.playhead);

        content.addEventListener("click", function (ev) {
            var g = ev.target.closest ? ev.target.closest("[data-ref]") : null;
            if (!g) {
                return;
            }
            var ref = g.getAttribute("data-ref");
            var row = self.run.trace.filter(function (r) {
                return r.refs.indexOf(ref) >= 0;
            })[0];
            if (row) {
                self.pause();
                self.setTime(row.w, "diagram");
                self.focusRow(row);
            }
        });
        content.addEventListener("mouseover", function (ev) {
            var g = ev.target.closest ? ev.target.closest("[data-ref]") : null;
            self.markRows(g ? g.getAttribute("data-ref") : null);
        });
        content.addEventListener("mouseleave", function () {
            self.markRows(null);
        });

        this.buildHeads(laneW);
        this.setTime(this.t, "render");
    };

    TimeSyncPlayer.prototype.buildHeads = function (laneW) {
        var self = this;
        this.heads.textContent = "";
        this.heads.style.paddingLeft = GUTTER + "px";
        this.cards = {};
        this.run.participants.forEach(function (p, i) {
            var state = el("span", { class: "ts-pill" });
            var nowEl = el("b");
            var nextEl = el("b");
            var known = el("div", { class: "ts-known" });
            var card = el("div", { class: "ts-card" }, [
                el("div", { class: "ts-card-top" }, [
                    el("span", { class: "ts-who who-" + i, text: p.name }),
                    el("span", { class: "ts-card-meta", text: "Δ " + fmtMs(p.step) + " · " + p.handler }),
                ]),
                state,
                el("div", { class: "ts-vals" }, [el("span", null, ["Now() ", nowEl]), el("span", null, ["next ", nextEl])]),
                known,
            ]);
            self.heads.appendChild(el("div", { class: "ts-lane-head", style: "width:" + laneW + "px" }, card));
            self.cards[p.name] = { state: state, now: nowEl, next: nextEl, known: known, last: null };
        });
    };

    TimeSyncPlayer.prototype.stateAt = function (name, t) {
        var s = this.statesBy[name];
        var i = lastIndexAtOrBefore(s.times, t);
        return i >= 0 ? s.rows[i] : null;
    };

    TimeSyncPlayer.prototype.updateHeads = function () {
        var self = this;
        this.run.participants.forEach(function (p) {
            var st = self.stateAt(p.name, self.t);
            var card = self.cards[p.name];
            if (card.last === st) {
                return;
            }
            card.last = st;
            var label;
            var cls;
            if (!st) {
                label = "not running yet";
                cls = "idle";
            } else if (st.phase === "blocking") {
                label = "in step " + fmtMs(st.now);
                cls = "running";
            } else if (st.phase === "async-handler") {
                label = "async handler, step " + fmtMs(st.now);
                cls = "running";
            } else if (st.phase === "async-work") {
                label = "async step " + fmtMs(st.now);
                cls = "running async";
            } else if (st.done) {
                label = "end of this run";
                cls = "idle";
            } else if (st.waitingFor.length) {
                label = "waiting for " + st.waitingFor.join(", ");
                cls = "waiting";
            } else {
                label = "between steps";
                cls = "idle";
            }
            if (st && st.held) {
                label += " · " + st.held + " held";
            }
            card.state.textContent = label;
            card.state.className = "ts-pill " + cls;
            card.now.textContent = st ? fmtMs(st.now) : "–";
            card.next.textContent = st ? fmtMs(st.next) : "–";
            card.known.textContent = "";
            if (st) {
                Object.keys(st.known).forEach(function (q) {
                    var v = st.known[q];
                    var blocking = v < st.next && st.phase === "idle" && !st.done;
                    card.known.appendChild(el("span", { class: "ts-known-item" + (blocking ? " blocking" : ""), title: q + "'s last NextSimTask as " + p.name + " knows it" }, [q + " → ", el("b", { text: v < 0 ? "?" : fmtMs(v) })]));
                });
            }
        });
    };

    TimeSyncPlayer.prototype.updateTrace = function (force) {
        var count = 0;
        var trace = this.run.trace;
        while (count < trace.length && trace[count].w <= this.t + EPS) {
            count++;
        }
        var i;
        if (force || count !== this.visibleCount) {
            for (i = 0; i < this.rows.length; i++) {
                this.rows[i].classList.toggle("future", i >= count);
            }
            this.visibleCount = count;
        }
        for (i = 0; i < this.rows.length; i++) {
            this.rows[i].classList.remove("cur");
        }
        var hideNst = this.classList.contains("hide-nst");
        var lastVisible = null;
        if (count > 0) {
            var curW = trace[count - 1].w;
            for (i = count - 1; i >= 0 && curW - trace[i].w < EPS; i--) {
                this.rows[i].classList.add("cur");
            }
            for (i = count - 1; i >= 0; i--) {
                if (!(hideNst && this.rows[i].classList.contains("is-nst"))) {
                    lastVisible = this.rows[i];
                    break;
                }
            }
        }
        if (lastVisible) {
            var box = this.trace;
            var top = lastVisible.offsetTop;
            if (top + lastVisible.offsetHeight > box.scrollTop + box.clientHeight || top < box.scrollTop) {
                box.scrollTop = Math.max(0, top - box.clientHeight + lastVisible.offsetHeight + 24);
            }
        } else {
            this.trace.scrollTop = 0;
        }
    };

    TimeSyncPlayer.prototype.setTime = function (t, cause) {
        if (!this.run) {
            return;
        }
        this.t = Math.max(0, Math.min(t, this.run.end));
        var yy = this.y(this.t);
        this.clipRect.setAttribute("height", String(yy + 0.5));
        this.playhead.setAttribute("transform", "translate(0," + yy + ")");
        this.playhead.querySelector("text").textContent = this.t.toFixed(2);
        this.clock.textContent = "real time " + this.t.toFixed(2) + " / " + this.run.end.toFixed(2);
        this.scrub.value = String(this.t);
        this.updateHeads();
        this.updateTrace(cause === "render");
        this.follow(yy, cause === "play");
    };

    TimeSyncPlayer.prototype.follow = function (yy, smooth) {
        var box = this.scroll;
        var view = box.clientHeight;
        if (!view) {
            return;
        }
        if (yy > box.scrollTop + view * 0.8 || yy < box.scrollTop + 20) {
            box.scrollTop = Math.max(0, yy - view * (smooth ? 0.25 : 0.5));
        }
    };

    TimeSyncPlayer.prototype.highlight = function (refs, on) {
        if (!this.live) {
            return;
        }
        var self = this;
        refs.forEach(function (ref) {
            var nodes = self.live.querySelectorAll('[data-ref="' + ref + '"]');
            for (var i = 0; i < nodes.length; i++) {
                nodes[i].classList.toggle("hl", on);
            }
        });
    };

    TimeSyncPlayer.prototype.markRows = function (ref) {
        for (var i = 0; i < this.rows.length; i++) {
            var refs = this.run.trace[i].refs;
            this.rows[i].classList.toggle("hl", !!ref && refs.indexOf(ref) >= 0);
        }
    };

    TimeSyncPlayer.prototype.focusRow = function (row) {
        var li = this.rows[row.index];
        var self = this;
        if (!li) {
            return;
        }
        li.classList.add("flash");
        this.highlight(row.refs, true);
        var box = this.trace;
        box.scrollTop = Math.max(0, li.offsetTop - box.clientHeight / 2);
        setTimeout(function () {
            li.classList.remove("flash");
            self.highlight(row.refs, false);
        }, 1600);
    };

    TimeSyncPlayer.prototype.action = function (act) {
        if (act === "play") {
            if (this.playing) {
                this.pause();
            } else {
                this.play();
            }
        } else if (act === "restart") {
            this.pause();
            this.setTime(0, "jump");
        } else if (act === "next") {
            this.pause();
            for (var i = 0; i < this.eventTimes.length; i++) {
                if (this.eventTimes[i] > this.t + EPS) {
                    this.setTime(this.eventTimes[i], "step");
                    return;
                }
            }
            this.setTime(this.run.end, "step");
        } else if (act === "prev") {
            this.pause();
            for (var j = this.eventTimes.length - 1; j >= 0; j--) {
                if (this.eventTimes[j] < this.t - EPS) {
                    this.setTime(this.eventTimes[j], "step");
                    return;
                }
            }
            this.setTime(0, "step");
        }
    };

    TimeSyncPlayer.prototype.play = function () {
        var self = this;
        if (this.t >= this.run.end - EPS) {
            this.setTime(0, "jump");
        }
        this.playing = true;
        this.playBtn.replaceChildren(icon("pause"));
        this.playBtn.setAttribute("aria-label", "Pause (space)");
        this.classList.add("is-playing");
        var last = null;
        function frame(ts) {
            if (!self.playing) {
                return;
            }
            if (last !== null) {
                var next = self.t + ((ts - last) / 1000) * self.speed * 0.5;
                if (next >= self.run.end) {
                    self.setTime(self.run.end, "play");
                    self.pause();
                    return;
                }
                self.setTime(next, "play");
            }
            last = ts;
            self.raf = window.requestAnimationFrame(frame);
        }
        this.raf = window.requestAnimationFrame(frame);
    };

    TimeSyncPlayer.prototype.pause = function () {
        this.playing = false;
        if (this.raf) {
            window.cancelAnimationFrame(this.raf);
            this.raf = null;
        }
        if (this.playBtn) {
            this.playBtn.replaceChildren(icon("play"));
            this.playBtn.setAttribute("aria-label", "Play (space)");
        }
        this.classList.remove("is-playing");
    };

    if (!window.customElements.get("silkit-timesync")) {
        window.customElements.define("silkit-timesync", TimeSyncPlayer);
    }
})();
