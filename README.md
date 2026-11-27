# SIL Kit explained

An interactive page that explains how SIL Kit works. The first chapter covers
virtual time synchronization: a sequence diagram you can play, pause and step
through, a trace next to it, and links into the SIL Kit docs and source.

It is plain HTML, CSS and JavaScript, with no build step and no dependencies.

## View it

Open `index.html` in a browser. The scripts are classic `<script>` files, not
ES modules, so this works from disk too. To view it over HTTP instead:

```sh
python3 -m http.server -d . 8000    # then open http://localhost:8000
```

Links with `#timesync=<scenario>` open the player on that scenario, for
example `index.html#timesync=reply`.

## Deployment

GitHub Pages serves the root of `main` as it is (**Settings → Pages →
Deploy from a branch**). A push to `main` goes live shortly after. There's
no build step and no workflow file, and `.nojekyll` stops Pages from running
Jekyll on the files.

The site is public, so keep the content to public material. That means
links to the public docs and to `vectorgrp/sil-kit`, and behaviour that
ships in a released SIL Kit.

## Test

```sh
node --test          # from this folder, Node 18 or later
```

The tests check the model against SIL Kit's rules, using only the messages and
steps it records:
- a step at T starts only after every peer has announced T or later;
- each link keeps its message order;
- a blocking handler holds back what it sends and what it receives;
- a message sent inside a step is never late.

They also check that every scenario's key moments resolve.

## Layout

| File | What it does |
| --- | --- |
| `index.html` | the page: introduction, player, takeaways, links |
| `js/timesync-engine.js` | the model, with no DOM: `simulate(scenario)` returns steps, waits, messages, a trace and per-participant states |
| `js/timesync-scenarios.js` | the presets and their key moments |
| `js/timesync-player.js` | `<silkit-timesync>`: controls, SVG diagram, participant cards, trace, setup panel |
| `css/site.css`, `css/timesync.css` | page and player styles, with light and dark themes |
| `test/` | `node --test` checks of the model |

## Add a scenario

Add an entry to `js/timesync-scenarios.js`. The fields are described at the
top of that file. Sends and slow steps refer to step numbers, so they still
work when someone changes a step size in the setup panel. Give the scenario a
few `moments`; the tests fail if one of them doesn't match a trace row.

## What the model covers

It follows SIL Kit v5.0.8 (`TimeConfiguration.cpp`, `TimeSyncService.cpp`):
- every peer starts as "not announced", and the start rule
  `OtherParticipantHasLowerTimepoint` applies;
- a blocking handler runs on the I/O thread;
- an async handler runs until `CompleteSimulationStep()`;
- a `NextSimTask` that makes the next step possible starts it at once.

It leaves out:
- network simulators;
- coupling to the wall clock;
- participants joining a running simulation;
- message aggregation.

Real-time durations are illustrative. Messages held back by a blocking step
are handled in arrival order right after it returns, which simplifies the
real I/O thread a little.
