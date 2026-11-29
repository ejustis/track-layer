# Decisions log

Decisions made while building the plan (v4), grouped by phase. Each one says what was chosen and why.
Anything marked **check** needs your confirmation or a test print.

## Phase 0: Foundations
| # | Decision | Why |
|---|---|---|
| 0.1 | **Plain TypeScript + DOM, no UI framework.** Vite 7, Vitest 3, Three.js 0.180, manifold-3d 3.2, fflate, geotiff.js, jsPDF. | Fewer dependencies for a static Pages app. The UI is panels plus two canvases, which doesn't need React. |
| 0.2 | **Units and frame:** mm everywhere, angles in degrees CCW from +x. x = east, y = north, z = up, z = 0 is the top of the board. Board origin is its SW corner. | One convention across track, terrain, tiles and export. |
| 0.3 | **`base: './'` in Vite** and a GitHub Actions workflow that typechecks, tests, builds and deploys `dist/` to Pages. | Works under any `/<repo>/` sub-path. |
| 0.4 | **No commits made.** The work is left uncommitted on a new `main` branch. | You didn't ask for commits. |

## Phase 1: Catalog and 2D editor
| # | Decision | Why |
|---|---|---|
| 1.1 | **Catalog JSON split into `pieces` (geometry) and `parts` (Kato part numbers → pieces × qty).** A 4-pack is one part with `qty: 4`. Scale constants live in the same file. | Matches plan §A: adding a piece means editing JSON only. |
| 1.2 | **`verified` flag on parts and pieces.** Kato's own catalog pages returned 404, so only a few entries are confirmed from retailer listings (20-000, 20-020, 20-100, 20-120, 20-220/221 part numbers; HO 2-150, 2-151, 2-210, 2-220, 2-840/841, 2-860, R490). **check** all unverified dimensions before printing. | Plan says all dimensions must be checked against Kato's specs. The flag makes the unchecked ones visible. |
| 1.3 | **N #4 turnout (20-220/221) modelled as 126 mm straight, R481-15° diverging.** One retailer lists 186 mm. **check** | 126 mm is the commonly quoted figure, and two reversed #4s then give 32.8 mm spacing, matching Kato's 33 mm. |
| 1.4 | **Scale constants are estimates.** N roadbed 25 mm wide × 7 mm, spacing 33 mm. HO roadbed 49 mm × 11 mm, spacing 60 mm. Tunnel clearance N 26 × 32 mm, HO 48 × 72 mm above the rail. **check** | Spacings agree with the catalogue radii (R315−R282 = 33, R550−R490 = 60). Clearances are loosely based on NMRA S-7. |
| 1.5 | **Piece model:** every piece has connection points (pose with an outward heading) and centreline segments (lines and arcs). Endpoint 0 is the origin. Turnouts: 0 = points, 1 = straight, 2 = diverging. | One generic representation drives snapping, drawing, roadbed outlines, the solver and the terrain fit. |
| 1.6 | **Connection tolerance 1.0 mm and 1.0°.** | Unitrack joiners tolerate about this much; it lets geometrically "nearly closed" Kato loops count as closed. |
| 1.7 | **Curves flip with a mirror flag; turnouts flip by swapping to the counterpart part** (L ↔ R). | A mirrored curve is the same part. A mirrored turnout is a different part number. |
| 1.8 | **Overlap check:** centrelines of non-joined pieces closer than 0.9 × roadbed width count as an overlap. Within 5 roadbed widths of a turnout's diverging end, only a true collision (< 0.3 × width) is flagged. | Tracks leaving a turnout converge by design. Without this, every siding reported an overlap. |
| 1.9 | **Inventory is entered as text** ("20-000 x2", one per line or comma-separated). Usage is shown per piece against pieces owned, and a shortfall lists the parts that contain the piece. | Fast to type or paste; maps cleanly onto packs. |

## Phase 2: Board and terrain
| # | Decision | Why |
|---|---|---|
| 2.1 | **Board = outer ring (CCW) plus hole rings (CW), origin at the SW corner.** Parametric corners: square, round (radius) or chamfer (size), set per corner. | Directly usable by manifold's CrossSection for clipping. |
| 2.2 | **Edge-margin shrink uses manifold's polygon offset** (round joins). | Robust on curved outlines. |
| 2.3 | **Terrain is a regular height grid** (default cell 1 mm for N, 1.5 mm for HO, adjustable). | Plan §C: keep it a grid until meshing. |
| 2.4 | **Own PNG decoder** (8/16-bit, grey/RGB/palette, no interlace) instead of canvas. | Canvas reduces 16-bit PNGs to 8 bits, which loses the point of a 16-bit heightmap. |
| 2.5 | **GeoTIFF: first band, nodata treated as the minimum, large DEMs downsampled to 2048 px on read.** | Keeps memory reasonable for SRTM and 3DEP tiles. |
| 2.6 | **Generated terrain:** seeded Perlin fBm with roughness (persistence), a ridged-noise blend, and a low-frequency mountain mask. | Covers rolling hills through to ridges with one set of sliders. |
| 2.7 | **Brush edits are stored as a delta grid** on top of the base terrain. | Re-generating or re-importing keeps your touch-ups where the sizes match. |

## Phase 3: Fit and first prints
| # | Decision | Why |
|---|---|---|
| 3.1 | **Heights:** formation (ground at the track) defaults to 12 mm for N and 18 mm for HO. The roadbed sits `seatDepth` (2 / 2.5 mm) into it; rail top = roadbed bottom + roadbed height. | 8 mm left no room for 6 mm magnets or screw bosses. 12 mm gives a sturdy floor under the seat. |
| 3.2 | **Tunnel vs cut from the original ground across the bore width:** tunnel where ground ≥ bore apex + minimum roof. Short cuts are merged first (closing), then short tunnels are removed (opening), using geodesic distance along the track graph. Per-piece overrides win. | Morphological operations along the track handle turnouts and branches without special cases. |
| 3.3 | **Banks:** flat strip = roadbed/2 + shoulder; beyond it, ground is clamped to ±(distance × tan(bank angle)) around the formation. That one rule makes both cuts and embankments. Tunnel footprints are left alone; the bore is cut later. | Simple and continuous at the cut/tunnel transition. |
| 3.4 | **Tiles are built per tile as watertight solids:** height-field solid (own mesher, fan/strip-triangulated bottom) ∩ footprint prism, then booleans in manifold. | Fully 2.5D for a flat layout, so it's fast and always manifold. |
| 3.5 | **Seat = roadbed corridor + tolerance, cut from roadbed bottom to rail top.** The train-clearance envelope is always subtracted above the rail. Turnout motor housings get an 8 mm disc. | "The track always wins", even over additive models. |
| 3.6 | **Cut lines:** straight full-length lines. Each internal line is placed greedily at the minimum-cost spot within its allowed range, using cost from turnouts, portals, models, rail joiners and wire holes. | Plan §H. Simple, predictable and testable. |
| 3.7 | **Slivers:** a clipped cell under 20 % of a full cell, or under 30 mm thick, is merged into the neighbour it shares the longest edge with, if the result still fits the bed. Otherwise it gets a warning. | Avoids tiny unprintable corner bits on rounded boards. |
| 3.8 | **Tile IDs:** column letter from the west, row number from the south (A1 = SW corner). | Matches plan §I. |
| 3.9 | **Parts are moved to the print origin** (bbox min at 0,0,0) when exported; world offsets are kept for the assembly map. | Slicers expect parts near the origin. |

## Phase 4: Print prep
| # | Decision | Why |
|---|---|---|
| 4.1 | **Hollow tiles = shell + rib grid, open underneath, with a solid bottom rim** (wall/roof 1.6 mm, ribs 1.2 mm every 25 mm, world-aligned so ribs line up across tiles). The cavity height is the terrain eroded by the wall, minus the roof. | Plan §I. A world-aligned grid makes ribs predictable. |
| 4.2 | **Cavity ceilings are bridges between ribs**, not 45° roofs. Keep rib spacing at or below what your printer bridges well. **check** with a test print | A 45° ceiling would remove little material on tall tiles. Ribs every 25 mm keep bridges short. |
| 4.3 | **The cavity is built on a coarser grid** (about 2.5 mm), min-pooled so the roof never gets thinner than set. | It's hidden, and this halved the build time per tile. |
| 4.4 | **The cavity is capped** under the track (floor ≥ min floor under the seat), around the bore (wall ≥ 1 wall thickness), under lids (below the split, minus pin depth), and under every pocket. Joints, fixings, wire holes, labels and layer pins get solid "keep" zones. | "Ribs are reinforced around joints, fixings, wire holes and pockets" (§I). |
| 4.5 | **Wire holes are slots across the whole roadbed width** (6 mm wide) under feeders; motor holes are short slots on the motor side. | Kato feeders plug in at the side of the roadbed; a slot lets the wire drop on either side. |
| 4.6 | **Labels:** 5×7 pixel font debossed 0.6 mm into a solid pad on the underside, mirrored so it reads when the tile is turned over east-west, plus a north arrow. | No font files needed, and it prints cleanly at 0.4 mm. |
| 4.7 | **Joint pins are horizontal with a teardrop profile** (45° point upward). | Horizontal holes print without supports. |
| 4.8 | **Magnets:** a slot open from the underside, with a 0.6 mm skin at the seam face. Polarity rule: the west/south tile of every seam has N facing out, the east/north tile has S. The assembly map shows N/S at each joint. | One fixed rule means every pair attracts, and it's easy to follow when gluing. |
| 4.9 | **Puzzle tabs** (neck + round head) alternate which tile owns the tab. Tabs add their size to the bed allowance, as the plan says. | Alternating ownership stops a tile from having only sockets. |
| 4.10 | **Joints keep clear** of track (bore width), wire holes and pockets, and need enough ground height. A blocked joint is moved by up to ±0.6 × spacing, else skipped, with one warning per seam. | Plan §I1. |
| 4.11 | **Screws:** bosses (solid columns) with pilot holes, or heat-set insert pockets. **Locating pins:** blind holes. Positions come from a grid plus corners (≥ 2 per tile), or from the board's own holes/pins. Default boss depth is 8 mm. | Plan §I2. |
| 4.12 | **Drilling template:** a 1:1 PDF tiled over A4 or Letter with overlap guides and a 100 mm check bar, plus optional 1.2 mm printed plates per tile. | Home printers can't print a whole board at 1:1. |
| 4.13 | **Overhang check** only counts faces that come from the terrain and additive models (traced through manifold's original IDs). | Cavity ceilings and bores are designed overhangs and would drown the report. |
| 4.14 | **Defaults are guesses:** minFloor 2, wall 1.6, tolerance 0.3, pins 3 × 16 mm, magnets 6 × 3 mm, M3 screws. **check** with test prints | The plan says defaults get set from test prints. |

## Phase 5: Custom models
| # | Decision | Why |
|---|---|---|
| 5.1 | **Imported meshes are stored once in the library** (binary positions + indices). Placed copies reference them. | Plan §G. |
| 5.2 | **Repair:** merge, then weld vertices at 1e-4, 1e-3 and 1e-2 mm. Failing that, a clear error, or (opt-in per model) the convex hull. | Plan §5.3: "needs a repair step, or a clear error". |
| 5.3 | **The fit clearance on pockets grows the model by scaling about its bbox centre** (not a true offset). | manifold has no 3D offset. Exact for boxes and cylinders, close enough for most building bases. |
| 5.4 | **"Extend base to ground"** unions the model's top-down silhouette, extruded down to the board (or to the ground under it for separate parts). | Simple and always fills the gap on slopes. |
| 5.5 | **Order:** terrain → protected additive → subtractive and pockets → seat, clearance envelope, bore → unprotected additive → clip to tile → hollow → hardware. | Plan §G, with "protect the track" as a per-model switch. |
| 5.6 | **Snaps:** drop to ground, tilt to slope (from the terrain gradient), beside track at a set offset (aligned to the track heading), to the board edge (aligned to the edge), stack on the nearest model. | Plan §G. |
| 5.7 | **Models that cross a seam produce a warning.** Seams already avoid models through the cut-line cost. A manual "move this seam" control is not built yet. | Partly done; see open items. |

## Phase 6: Tunnels
| # | Decision | Why |
|---|---|---|
| 6.1 | **Bore = clearance + margin, vertical walls up to the top of the clearance box, then a 45° stepped roof** (0.8 mm steps) meeting at the centre. | Prints without supports. Starting the roof any lower clipped the clearance box's top corners; the clearance check caught this during testing. |
| 6.2 | **Removable lid split at the top of the bore's vertical walls**, not above the apex. The lid footprint is the bore plus a 10 mm margin. | Splitting above the apex would leave a thin roof on the base and no access. This way lifting the lid opens the whole tunnel. |
| 6.3 | **Lid register = vertical pins** (3 mm, 4 mm into each part), spread along the tunnel (≥ 2 per lid, about 70 mm apart), plus an optional finger notch. The lip option is not built. | Pins are simpler and stronger at this size. |
| 6.4 | **Tall tiles and lids are split into stacked layers** with up to three registration pin holes per joint. | Plan §G/H. |
| 6.5 | **The portal face is one generic part** (arched opening + 0.3 mm), exported once with a quantity. | All portals share the same bore profile. |
| 6.6 | **Solid lids warn about tunnels longer than 300 mm (N) / 500 mm (HO).** | Plan §F. |
| 6.7 | **Clearance check:** the clearance envelope is swept along all track and intersected with the built tiles (or the fitted terrain and models before a build). Intrusions are shown in red. | Plan §J. |
| 6.8 | **Tunnel objects:** an ellipse you drop on the track (default 250 × 100 mm N, 450 mm long HO), aligned to the track. Track inside it is always tunnel, and the terrain is raised to bore apex + roof + 2 mm over the bore and lid, with a rounded crown inside the outline and a slope (default 45°) outside it. | Generated terrain rarely reached the ~72 mm (N) needed right over the track, so tunnels almost never appeared on their own. |
| 6.9 | **"Force tunnel" on a piece now builds a mountain too**, as a ridge along the forced track using the same slope. Before, it only relabelled the section and could bore through thin air. | Same cause as 6.8. |
| 6.10 | **Raised mountains blend in:** an S-curve flank (steepest part = mountain slope) instead of a straight cone, a gentle crown along the ridge, noise roughening the raised ground (about ±22 % of its height, never below the needed roof over the bore), and a soft maximum (12 mm blend) where it meets the existing ground. | Tunnels looked like blocks dropped on the terrain. |
| 6.11 | **Portals:** one continuous rule shapes the ground near the track. The upper limit is the larger of the formation and a "portal protection" height (the tunnel's needed height near the bore, falling away sideways at the bank angle), plus the bank rise measured from the open track. The portal face is then only as tall as the tunnel needs, with sloping wings, and the mountain climbs away behind it. | It used to be a full-height cliff, and then a flat shelf behind the portal. This applies to natural tunnels too. |

## Performance pass (editing speed)
Measured on the default 1000 × 650 mm N board (oval, tunnel object, terrain max height 110). Node numbers come from `npm run bench`; browser numbers from the app at `?perf`.

| Step | Before | After |
|---|---|---|
| Terrain fit, 1 mm cells | 7.4 s | 0.66–0.98 s |
| Terrain fit, 2 mm (editing resolution) | 1.3 s | 0.08–0.16 s (Node), 0.16–0.28 s (worker) |
| Terrain generation, 2 mm | 0.2–0.5 s | 0.05–0.09 s |
| Terrain slider → new terrain on screen | ~0.6 s + full-resolution redraw | 0.1–0.16 s |
| Fit setting / terrain change → fitted preview | manual button, ~4 s | automatic, ~0.45–0.6 s |
| One brush step (stroke + redraw) | full regeneration (~0.6 s+) | < 1 ms + ~3 ms redraw |
| Autosave | whole zip each time | project JSON + changed assets only, 3–8 ms |
| Full build, 4 mountain tiles, 1 mm, one thread | 47–49 s | 34–37 s |

| # | Decision | Why |
|---|---|---|
| P.1 | **Stay a browser app.** The time went into brute-force algorithms and redoing work, not into JavaScript itself. Native code would give maybe 2–3× on the same algorithms and lose GitHub Pages. The geometry engine is already native code (WebAssembly). | The fixes below gave 10–100× on the editing paths. |
| P.2 | **Exact Euclidean distance transform** (Felzenszwalb–Huttenlocher, `src/terrain/distance.ts`) replaces per-sample square stamping in the fit, the tunnel mountain and the build's distance grids. Track polylines are rasterised every half cell. | O(cells) instead of O(samples × radius²). The tunnel and fit results are unchanged. |
| P.3 | **Editing runs at a preview resolution** (longest side ≈ 500 cells, 2 mm on the default board). Full resolution is generated only when building tiles. | 4× fewer cells everywhere while editing. |
| P.4 | **Brush edits live on their own lattice** (`terrain.editsLattice`) and are resampled bilinearly onto whatever grid needs them. Changing the mesh cell size no longer clears them. | Brushes paint at preview resolution; builds still get the edits. |
| P.5 | **Brush strokes touch only the brush's cells:** the cached terrain is edited in place, the 2D image is repainted for that rectangle only, and the 3D mesh heights are rewritten in place. One undo step per stroke; the edits asset is stored when the stroke ends. | Nothing regenerates during a stroke. |
| P.6 | **Faster noise:** lookup-table gradients instead of branches. Verified identical to the old noise on 60,000 points, so a seed still gives the same terrain. | Generation was a large part of each slider change. |
| P.7 | **Persistent workers:** one for live previews (the newest request wins, and queued older ones are dropped) and a pool for full builds. The engine loads once per worker. Full builds split tiles by index across the pool. | Previously every preview created a worker and reloaded WebAssembly. |
| P.8 | **The live preview runs automatically** 150 ms after a change (switchable on the Fit tab), and the old tile seams stay visible until the new preview arrives. | No button press, and no flicker. |
| P.9 | **Cached redraw work:** layout checks are cached by a layout version, the terrain image by a terrain version, and the 3D view's inside-the-board mask is computed by scanline once per board. | These ran on every redraw before. |
| P.10 | **Autosave writes the project JSON and each changed asset as separate IndexedDB records** at idle time. The old single-zip autosave is still read once for migration. | Saving no longer re-zips heightmaps and models after every change. |


## Faster tile builds and test-fit strips
| Step | Before | After |
|---|---|---|
| 4 mountain tiles, 1 mm, one thread (`npm run bench`) | 34–37 s | 9.8 s |
| Full board, 40 parts, in the browser (4 workers) | 44.6 s | 24.1 s |
| Test-fit strips for two tiles | (no such feature) | ~4 s |

| # | Decision | Why |
|---|---|---|
| B.1 | **Adaptive terrain mesh:** a right-triangulated irregular network (RTIN, Martini-style) keeps only the vertices needed to stay within the **terrain mesh tolerance** (Print tab, default 0.1 mm, below a 0.2 mm layer). Flat track beds and planar banks collapse to a few triangles. The tile block is padded to a 2^k + 1 square and clipped by the tile prism as before. The walls follow the border edges and the bottom is fanned from a centre vertex, so it is always watertight. | Every boolean on a tile was working against ~100k-triangle terrain. 0 turns it off. |
| B.2 | **The cavity is simplified too**, at twice the tolerance, after lowering it by the same amount. | Simplifying can then only thicken the roof, never thin it. |
| B.3 | **Each pipeline stage is evaluated immediately** instead of leaving manifold's lazy CSG tree to evaluate at the end. | Measured ~40 % faster on its own, and `?perf` can then time each stage. |
| B.4 | **The tunnel bore is built per tile from convex hulls** of the bore profile along ~8 mm pieces of centreline (stretched 1 mm past each end to close bends), instead of one board-wide union of 20 stacked layers. The roof is now a smooth 45° slope rather than 0.8 mm steps. | The board-wide bore took ~2.5 s to evaluate on the first tunnel tile. The clearance check still comes back clear. |
| B.5 | **Test-fit build:** pick two neighbouring tiles (Print → Test fit); it builds a strip of each along their shared edge (default 30 mm each side, widened if puzzle tabs need it). The strips are solid (no hollowing, lids or labels), cut off at a height (default rail top + 5 mm, optional), and carry the real track seat, wire holes, fixings and that seam's joints, at full resolution. The default pair is the first seam the track crosses. Exported as its own zip with a checklist; the two tiles are highlighted in the 2D view and the strips shown in two colours in 3D. | Lets you check the seat fit, seam gap and joint clearances with a short print before committing to the full set. |

## Bank smoothing
| # | Decision | Why |
|---|---|---|
| S.1 | **Bank smoothing** (Fit tab, default 30 mm for N, 45 mm for HO; 0 = the old hard edges). The foot of each cut bank or embankment eases out of the shoulder with a parabolic fillet over that distance, so the slope grows from flat to the bank angle. Its top rounds into the natural ground with a smooth min/max (blend height = smoothing × tan(bank angle)) instead of a hard clamp. | Track running beside a hill sat in a sharp V-notch. This gives a soft valley, like the tunnel mountains' smoothstep flanks. |
| S.2 | **Smoothing can only lower a cut bank, never raise it.** The fillet sits below the straight bank, and the smooth min never goes above it. Near the foot the blend width shrinks to half the gap between the cut and fill limits. | The train's clearance never shrinks, and the shoulder edge stays exactly at the formation with no dimple. |
| S.3 | The bank's distance field reaches 1.5 × smoothing further. | Otherwise the rounded top was cut off where the field stopped, leaving a step. |

## UI layout and themes

| # | Decision | Why |
|---|---|---|
| U.1 | **Three themes (Train workbench, Light, Dark) as CSS custom properties switched by `data-theme` on `<html>`.** Train is the default. An inline script in `index.html` applies the saved theme and sidebar layout before first paint. Canvas colours (seams, track, tunnels, models, measurements) are tokens too; the 2D editor reads them on each draw, and the 3D view on a `themechange` event. | No flash on load, and no UI framework. One set of tokens drives the panels and both views. |
| U.2 | **Sidebar can be resized (drag, arrow keys, double-click to reset; 280–720 px) and collapsed to an icon rail (`[` or the chevron).** Width and state are kept in `localStorage`. | Users choose how much room goes to settings vs. the plan. The views' existing ResizeObservers re-fit the canvases. |
| U.3 | **Panels are grouped into cards automatically**: each `h3` in a tab starts a card. | Easier to scan, without changing every tab function. |
| U.4 | **Guided setup kept in the project (`guide: { tab, seen, auto }`).** A new project starts on Project; tabs show step numbers (a tick once visited), and a footer's Back / Next moves through Project → Export. Each tab's 3-step guide opens on its first visit, and the Tour button replays it. Guide progress is left out of undo. Older projects without `guide` keep working, with automatic guides off. | Each new project walks through the stages again, a reopened one resumes where it left off, and people already using the app aren't interrupted. |
| U.5 | **The tour's spotlight is a fixed element at body level** whose large box-shadow dims the page, repositioned every frame while open. | The sidebar has `overflow: hidden`, which would clip a shadow on the target itself, and the target moves while the sidebar animates or resizes. |

## Versions and changelog

| # | Decision | Why |
|---|---|---|
| V.1 | **App version comes from `package.json`**, injected by Vite as `__APP_VERSION__` (`src/version.ts`). It is shown in the header; clicking it opens `CHANGELOG.md` (Keep a Changelog style), bundled with `?raw` and rendered by a small heading/bullet renderer. | One source of truth for the version, and no markdown dependency. |
| V.2 | **Project files carry a schema version (now 2).** `migrate()` runs ordered steps for older versions, then fills new settings from the defaults. A file from a newer app still opens, with a console warning. | Lets later changes rename or reshape settings safely, not only add them. |
| V.3 | **Saved versions (snapshots) live outside `Project`**, in `App.snapshots`. They are written as `snapshots/index.json` + `snapshots/<id>.json` in the `.landscape` zip and under a `snapshots` key in autosave. Assets used by any snapshot are kept. | Undo stores the whole project as JSON up to 100 times; snapshots inside it would be copied into every undo step. |
| V.4 | **Restoring a version is one undoable edit**, and the current work is first saved as an automatic "Before restoring …" version. Guide progress is never part of a version. | Restoring can't lose work two different ways. |

## Scenery areas

| # | Decision | Why |
|---|---|---|
| A.1 | **Areas are polygons (buildings, foliage, water, fields, other) or centre-line paths (roads)**, stored in `Project.areas` with mm coordinates. Road width comes from the lane count (N: 1 lane 25 mm, 2 lanes 45 mm, shoulders included; HO scaled by 160/87) and can be overridden. Sidewalks (default 10 mm) sit left, right or both sides relative to the drawing direction; "Reverse direction" swaps them. | Two shapes cover everything people plan on a layout, and roads are far easier to draw as a line than as an outline. |
| A.2 | **Flattening runs on the source terrain before the track fit** (`applyAreas` in `fitTerrain`). Plots take a fixed level or the median ground inside them (water 2 mm lower), roads a moving-average profile clamped to 6% grade. Edges ease out over the bank-smoothing distance with a smoothstep. | The track bed always wins where a road or plot meets it, and areas reuse the same blend users already tuned. |
| A.2b | **Banks beside areas follow the fit's bank angle** (parabolic fillet over the bank-smoothing distance, smooth min into the natural ground), replacing a fixed-width smoothstep that made 60°+ walls on steep ground. **Road profiles take the middle of the two grade-limited envelopes of the ground**, then a light (≈1 road width) smoothing, so cut and fill balance; grade is per road (default 8 %). | Measured on a 60 mm ridge: banks went from 65° to ≤ 38°, the deepest cut from 43 mm to 26 mm (23 mm fill), and a road ending in a hill no longer leaves a 63° wall. |
| A.2c | **Areas are levelled twice: before the track fit and again over its result**, with levels taken from the natural ground both times. The second pass leaves the track bed and shoulders alone and never lowers ground over a tunnel below what its roof needs. Roads are pinned to the formation where they cross open track (level crossings), with the grade leading to the pin. | A deep track cut's bank reached ~135 mm and sliced through a road beside it; pinning stops a crossing road from ending in a step at the shoulder. |
| A.7 | **Curves are cubic Béziers through the control points**, with per-point handles stored as offsets (`null` = automatic: Catmull-Rom-style tangent, each handle a third of the distance to its neighbour so uneven spacing doesn't overshoot; zero handles = a corner). Roads, water and foliage are curved by default. Drawing: click adds a point, click-drag pulls its handles (pen tool); curved polygon kinds also take a freehand drag, simplified with RDP (split at the farthest point, since a closed loop has no baseline). All geometry goes through `areaPath()`. | One representation covers smooth auto curves and hand-tuned ones, and it stays editable. |
| A.8 | **Road edges use the direction over ±|d|/2 rather than a mitre, and the centre line is eased (local Laplacian smoothing) wherever it bends tighter than 1.25 × the wider half-corridor + 1 mm**; the result is cached per road. | A handle dragged back on itself made a 7.7 mm bend under a 22.5 mm half-width: mitres threw 42 mm spikes and the inner edge twisted. No real road bends tighter than its width. |
| A.10 | **Road junctions are found from geometry** (`roadJunctions`): ends within 1.5 mm join, an end on another road's centre line away from its ends is a T, crossing centre lines are a crossroads. Snapping (ends first, then anywhere on a centre line) puts points exactly there. | Junctions follow edits automatically; nothing to keep in sync. |
| A.11 | **One road leads at each junction**: the through road of a T, or the road drawn first where roads cross or join. Profiles are computed leaders first; a following road is pinned to the leader's level at the nearest point of the leader's centre line for every station within the junction, and conflicting pins fall back to a straight ramp. Beds are laid leaders first and the first bed laid in a cell stays; banks never touch a bed. | Averaging levels made a joined road drag the other's end down and broke its grade; any junction patch on a road already at its grade shifts the whole road. Following the leader's surface matches exactly and never reshapes an existing road. |
| A.12 | **`projectOnPolyline` gives an exact `beyond` (0 alongside the line)** instead of √(d² − lateral²). | Rounding left ~6e-6 mm, enough to class centre-line cells as bank so another road's bank overwrote them. |
| A.13 | **Pins are exact, and each stretch between neighbouring pins is handled on its own**: within the grade of its two end pins if it can be, else a straight ramp; the ends use the nearest pin. The fit records each road whose steepest unpinned stretch exceeds its grade by 5 % (+0.2 %) in `FitResult.roadGrades`, which the warnings and the Scenery tab show. | Clamping against every pin at once let two clashing pins override the pinned stations themselves (a 20 mm step). Stretches where a road lies over the road it meets follow that road's surface and aren't counted. |
| A.14 | **Scenery markers on built tiles** are draped 1.2 mm (N) ribbons on the build's full-resolution fitted grid plus DOM labels, hidden while exploded. | The tiles are what gets printed; showing where the scenery goes on them helps placing buildings and painting. Exploded tiles move away from where the outlines are. |
| A.9 | **Models are scenery items**: `PlacedModel.kind` (default Other) and `flatten`. They're listed and coloured with their kind; flattening turns the footprint into an area levelled to the model's base. The Models section, the library list and the box/cylinder/wedge buttons are gone; unused meshes are dropped when their last model is deleted. "Place a model here" still makes a box sized to an area. | Planning and placing scenery is one job; a model's kind matters more than whether it was drawn or imported. |
| A.6 | **Roads are built from a rounded centre line** (`roadLine`): each corner becomes an arc of radius 1.25 × the wider half-corridor + 1 mm, corners sharing a short segment split it in proportion to what they need, and an offset edge is never allowed to run backwards (it holds still where a bend is tighter than the road is wide). Flattening, checks, outlines, the 2D and 3D drawings and the assembly map all use it; the user's points are control points. | Offsetting a sharp polyline folded the inner edge back over itself, which showed as a crease in 3D and made the road outline self-intersect. |
| A.5 | **Models moved into the Scenery tab**, under the areas; placed models say which area they stand on. Projects that were left on the Models tab reopen on Scenery. | Planning a building plot and placing the building were split across two tabs for one job. |
| A.3 | **A road crossing the track is a level crossing (info), not an error.** Buildings or water on the track are errors; foliage over it is a warning. | Level crossings are normal; scenery on the rails isn't. |
| A.4 | **The 3D view drapes areas on the fitted terrain** (triangles subdivided to ≤3 cells), with translucent 20 mm blocks on building plots and seeded instanced trees (≤4000) in foliage. | Shows the plan in context without changing the printed tiles beyond the flattening. |

## Preview tab and train

| # | Decision | Why |
|---|---|---|
| P.1 | **Track network = one edge per piece path**, tied to the piece ends it joins by position, with neighbours from the existing `connectivity()` links (`src/track/network.ts`). A turnout entered at its points follows its route (0 straight, 1 diverging); entered from a branch that isn't set, it reports "set against". | Works for straights, curves, turnouts and the crossing with no per-kind special cases beyond the route choice. |
| P.2 | **The train is a trail of edges the head has run over plus the head's distance into the last one.** Each vehicle sits on two bogie points found by walking back along the trail; the body is the line between them, so overhang on curves is real. Reverse rebuilds the trail from the tail. | Throwing a turnout under a train must not move the cars already past it. |
| P.3 | **Turnout routes and train settings live in `Project.preview`**, saved with the project but kept out of undo (like guide progress) under a new `sim` change kind that invalidates nothing. | Throwing a turnout while watching isn't an edit to the layout. |
| P.4 | **Defaults are N-scale typical** (120 mm loco, 4 × 105 mm cars, bogies at 70 %, 18.5 mm wide, 25 mm tall, 60 scale km/h), scaled by 160/ratio for HO. | A sensible starting point that users can match to their own stock. |
| P.5 | **Tunnel clearance uses the swept outline of each vehicle on the tightest curve under each tunnel sample:** Rc = √(R² − (b/2)²); inner = R − Rc + w/2 (middle of the body), outer = √((Rc + w/2)² + (L/2)²) − R (corners); need = max. It is compared with the bore half-width (clearance width / 2 + clearance margin). The suggested fix is the smallest clearance margin that fits, + 0.5 mm, rounded up to 0.1 mm. | Exact for a rigid body on two bogies on a constant radius, cheap enough to run on every preview, and it maps onto a setting users already have. |
| P.6 | **Roof thickness is checked away from the mouths** (beyond 2 × the bore height from each portal). | The hill naturally slopes down to the portal face, which would otherwise always be reported as a thin roof. |
