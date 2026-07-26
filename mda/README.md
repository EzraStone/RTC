# SENTINEL MDA

A maritime domain awareness console for **critical undersea infrastructure** — cables,
pipelines and interconnectors in the Baltic Sea.

It ingests AIS, maintains a track picture, and runs a detection engine that raises
explainable findings against protected assets: vessels going dark over a cable,
broadcasting a position they cannot possibly be at, or behaving like something
other than a ship on passage.

```
npm start     # serve on http://localhost:8777
npm test      # 39 tests, no network required
```

No build step, no bundler, no runtime dependencies. Plain ES modules, one canvas.
The whole thing runs offline, including the basemap.

---

## What it does

Three detector families, each producing findings that carry their own evidence.

### Dark vessel — `js/analytics/darkvessel.js`

| Finding | Fires when |
|---|---|
| `ais-gap` | A contact that was under way stops transmitting for 15+ minutes |
| `reacquired` | It comes back, and is not where dead reckoning says it should be |

While a contact is dark the console cannot say where it is, so it says what it
can bound: a **reachable set** — a sector sized by the hull's maximum speed and
the elapsed silence, widening the longer we are blind — plus a dead-reckoned
most-likely position. Both are drawn on the map.

On reacquisition the number that matters is not that the vessel returned but how
far it is from its predicted position. A transponder fault reappears on its dead
reckoning; a vessel that reappears 6 nm off track having lost way went somewhere.
Severity is weighted by whether the blackout's dead-reckoned path crossed a
protected corridor — a gap in open water is a maintenance issue, a gap over a
cable is not.

### Spoofing and identity fraud — `js/analytics/spoofing.js`

| Finding | Discriminator |
|---|---|
| `duplicate-mmsi` | Fixes **interleave** between two tight clusters 20+ nm apart. A vessel that really moved from A to B produces one transition; two transmitters sharing an identity alternate indefinitely. |
| `impossible-jump` | A single position discontinuity implying a speed no hull could make. |
| `gnss-circle` | Track fits a circle with a small residual **and sweeps past a full revolution** at a near-constant angular rate. |
| `implausible-sog` | Sustained speed over ground above the declared hull type's service ceiling. |
| `status-inconsistency` | Navigational status contradicting kinematics — "at anchor" at 8 knots. |

Duplicate MMSI is tested first, because one identity in two places manufactures
position jumps by construction and would otherwise be reported twice.

The full-revolution requirement on `gnss-circle` is load-bearing. A vessel
reversing course at the end of a route traces a constant-rate arc that fits a
circle just as well as a spoof does over a short window — what it never does is
keep going round. Without that test the detector fires on routine traffic; with
it, false positives on 220 background vessels drop to zero (asserted in the test
suite).

### Behavioural — `js/analytics/behaviour.js`

| Finding | Discriminator |
|---|---|
| `anchor-drag` | Slow, yawing, **but still making ground** across an asset corridor |
| `loiter` | Slow, yawing, and **not** making ground — station-keeping or survey |
| `rendezvous` | Two contacts holding close station at matched speed for 20+ minutes |
| `repeat-transit` | Three or more corridor crossings in a six-hour window |
| `corridor-incursion` | A slow contact inside the inner corridor not yet meeting any bar above |

Drag and loiter share a speed band, so **track straightness** separates them, not
heading dispersion. A real anchor drag yaws through roughly 50°, which is a
circular dispersion near 0.12 — far below what an intuition about "wandering"
suggests, and a threshold set on that intuition misses every real drag. The test
suite pins this (`geo.test.mjs`, "bearing dispersion separates steady courses").

Behavioural detectors deliberately require asset proximity before raising most
findings. With a couple of hundred contacts in the AOR, un-anchored behavioural
alerting produces a board nobody reads.

### Risk scoring — `js/analytics/scoring.js`

Every contact carries a 0–100 score that is **always explainable**: the inspector
lists the exact contributions behind it. The dominant term is the worst active
finding; further findings add with diminishing returns, so three medium findings
never outrank one critical. Registry, transmission history and static-data
completeness contribute small amounts. An unexplainable score is not usable as
evidence and analysts learn to ignore it.

---

## Using the console

The workspace is object-centric: contacts, findings, assets and injects are all
objects, every one is selectable, and selecting anywhere selects everywhere.

- **Left rail** — layer toggles, severity and finding-type facets (click to
  filter), the protected-asset register, and the inject library.
- **Map** — drag to pan, wheel to zoom, click a contact to select it. Trails are
  drawn only for flagged and selected contacts.
- **Bottom dock** — the same objects as sortable tables; `Show closed` includes
  retired findings.
- **Inspector** — properties, risk breakdown, evidence, and clickable linked
  objects, so you can pivot finding → contact → asset without leaving the panel.
- **Timeline** — findings raised over time, stacked by severity. Click a bar to
  select the most severe finding in it.

| Key | Action |
|---|---|
| `Space` | Play / pause |
| `F` | Fit the AOR |
| `/` | Focus search |
| `G` | Toggle the simulator ground-truth overlay |
| `Esc` | Clear selection |

### Reading the map

A trail is **broken** wherever the data does not support a continuous track —
across an AIS gap, and across any leg the hull could not physically have run. A
duplicate-MMSI contact therefore renders as two disconnected clusters rather than
a line asserting a voyage that never happened.

Dark contacts are drawn hollow at their last known position: a memory of a
contact, not an observation.

---

## Scenarios

Eight scripted injects, deterministic and fixed to the simulation clock, listed
in the rail with a jump-to control. Each exercises one detector.

| ID | Inject | Exercises |
|---|---|---|
| `DARK-01` | AIS blackout over C-Lion1 | Dark vessel / AIS gap |
| `DRAG-01` | Anchor drag across Balticconnector | Anchor drag |
| `LOIT-01` | Survey-pattern loiter on EstLink 2 | Loitering |
| `SPOOF-01` | Impossible position jump | Kinematic impossibility |
| `SPOOF-02` | Duplicate MMSI | Identity fraud |
| `SPOOF-03` | GNSS synthetic circle | GNSS interference |
| `RDV-01` | Ship-to-ship rendezvous | Rendezvous |
| `REPEAT-01` | Repeat corridor transits | Pattern of life |

The simulator models **true** position and **reported** position separately.
Normal vessels report where they are; spoofing injects break the link, so the
console sees exactly what a real operator would see — a broadcast that lies — and
the detectors have to earn the finding from the broadcast alone. Press `G` to
overlay ground truth and see the divergence; that overlay is a simulator
affordance, not an operator one.

---

## Data sources

The console talks to an `AisSource`, never to a feed directly (`js/sources/source.js`).
That seam is what lets the same engine and UI run against the simulator during a
demo and a live feed in the field.

### Simulator (default)

220 background vessels on twelve Baltic traffic lanes, class-appropriate speeds
and reporting intervals following ITU-R M.1371 class A behaviour, plus the eight
injects. Seeded, so a walkthrough replays identically every run.

### Live AIS

An [aisstream.io](https://aisstream.io) adapter ships in `js/sources/aisstream.js`
with reconnect-and-backoff, AOR filtering and batched flushing:

```
http://localhost:8777/?source=aisstream&aisKey=YOUR_KEY
```

Writing another provider (Spire, MarineTraffic, a local NMEA receiver) means
implementing `start`/`stop` and calling `onReports` with normalised reports.
Nothing above that line changes.

### URL parameters

| Parameter | Effect |
|---|---|
| `source=aisstream&aisKey=…` | Use the live feed |
| `seed=12345` | Reseed the simulator |
| `rate=60` | Initial time compression |
| `contacts=220` | Background traffic volume |
| `warmup=1800` | Simulation seconds to run before first paint |

---

## Reference data and its limits

**Coastline** — Natural Earth 1:10m physical land polygons (public domain),
clipped to the AOR and Douglas-Peucker simplified to 430 rings / 20k points, then
rendered as vectors in Web Mercator. No tile server, no network, no API key.

**Infrastructure routes** — *approximate representative geometry* assembled from
public descriptions of each system: landing points and general corridor. These
are **not as-laid survey routes**. They exist to give the detection engine
realistic linear assets to protect.

**Traffic lanes** — simplified corridors roughly where merchant shipping actually
runs, so anomalous behaviour reads as anomalous against a believable baseline.
They are not routeing measures.

> None of the geometry in this repository carries navigational authority. It must
> not be used for planning, anchoring decisions, or navigation. `geodata.test.mjs`
> asserts that no route or lane crosses land — with one allow-listed exception,
> NordBalt, which genuinely makes landfall on Öland and crosses the island.

Vessel names, MMSIs, IMO numbers and call signs in the simulator are synthetic.
Any resemblance to a real vessel is coincidental. The scripted injects depict
fictional incidents.

---

## Architecture

```
js/
  core/        geo (spherical geodesy, circle fit, circular stats), track store,
               sim clock, maritime reference data (hull envelopes, MID → flag)
  sources/     AisSource contract, Baltic simulator, aisstream adapter, scenarios
  analytics/   detection engine + dark-vessel, spoofing, behavioural detectors,
               explainable risk scoring
  ui/          canvas map, rail, dock, inspector, timeline, omnibox
  data/        coastline, infrastructure, traffic lanes
tests/         39 tests over geodesy, geodata, track store, and end-to-end detection
```

The detection engine reconciles detector output into a **stable** finding set:
re-emitting the same id updates a finding and keeps its provenance, a finding
that stops firing enters a grace period before closing, and closed findings stay
in the log for review. An analyst should see one finding that persists and
updates, not a new alert every pass.

Panels never reach into each other. The map, inspector, dock and timeline read
from the same store and selection model, which is what makes cross-panel
selection work without coupling.

---

## Testing

```
npm test
```

- `geo.test.mjs` — geodesy round-trips, point-to-polyline, CPA, circle fit, and
  the circular-statistics behaviour the drag detector depends on.
- `geodata.test.mjs` — every cable route and shipping lane is sampled against the
  coastline and must be clear of land.
- `trackstore.test.mjs` — gap marking with dead-reckoning kinematics, history
  capping, spatial queries, AIS sentinel-value rejection.
- `detection.test.mjs` — runs three simulated hours and asserts every inject
  raises the finding it exists to produce, that findings are anchored to the
  asset they threaten, that routine traffic produces **zero** high-confidence
  false positives, that total alert volume stays reviewable, and that the
  simulation is deterministic for a given seed.

---

## Prototype status

This is a working prototype, not a fielded system. Known gaps if it were to go
further:

- Tracks are keyed on MMSI alone. Real fusion would correlate across radar, RF
  geolocation and satellite imagery, which is also the only way to actually
  resolve a duplicate-MMSI conflict rather than just flag it.
- Detector thresholds are hand-tuned against the simulator. Real deployment needs
  tuning against labelled historical AIS, with per-region baselines.
- No persistence: state is in memory and a reload starts a fresh picture. There is
  no case management, no audit trail, no export.
- No authentication, authorisation, or multi-user support.
- Reachable sets assume a hull's rated maximum speed and ignore weather, sea
  state, and traffic separation schemes.
