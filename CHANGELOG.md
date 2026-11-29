# Changelog

All notable changes to Track Landscape Generator. Versions follow [Semantic Versioning](https://semver.org/); the format is based on [Keep a Changelog](https://keepachangelog.com/).

## [1.1.0] - 2026-11-26

### Added
- App version in the header. Click it to see this changelog.
- Saved versions of a project (Project tab → Versions). Save a named version, compare it with your current work, restore it (Undo brings your work back), or delete it. Saved versions go into the `.landscape` file and autosave.
- **Scenery** tab for planning the whole map. It replaces the Models tab: import STL / 3MF / OBJ models straight into the scenery, listed as Other until you pick a kind (Building, Water, …); a model can also level the ground under its footprint. Mark out buildings, roads, foliage, water, fields and other areas on the 2D plan: drag a rectangle, click corners, or click along a road.
  - Roads come in 1-lane (25 mm) and 2-lane (45 mm) N-scale widths, with optional sidewalks on either or both sides.
  - Buildings, roads and water level the printed terrain under them. Banks beside them follow the Fit tab's bank angle, so big height differences become slopes rather than cliffs.
  - Roads balance cutting through rises against building up over dips, with a steepest grade you can set per road (8% by default); the Scenery tab warns when a road needs deep cuts or fills.
  - Roads are Bézier curves: click along the road, dragging as you click to bend it, then reshape it with the handles (Alt-drag moves one side; double-click a point to make it a sharp corner or smooth again). A road can never bend tighter than its own width allows.
  - Roads connect: while drawing or dragging, road points snap to other roads' ends (to join them) and onto their centre lines (for a T-junction); a road drawn across another makes a crossroads. Junctions are paved and level, lane markings stop at them, sidewalks stop where they meet another road, and the Scenery list shows what each road meets. The road that carries on (or was drawn first) keeps its levels; the road meeting it follows its surface.
  - A road that has to be steeper than its grade to meet the roads or track it joins (two junctions too far apart in height) gets a warning, with how steep it has to be; it ramps straight between them rather than breaking.
  - Water and woods are organic shapes: sketch the outline freehand, or click points for a smooth curve through them. Any area can be switched between curved and straight-sided.
  - Road bends are rounded to a radius wider than the road and its sidewalks, so the road surface no longer creases or folds at sharp corners; the points you click become control points the road curves inside.
  - Roads that cross the track become level crossings, ramping down to the rails at their grade; the track bed and shoulders always stay as fitted, and the track's own cut banks no longer slice through nearby roads or plots.
  - Areas appear in 3D (roads with sidewalks, building blocks, trees), on the assembly map with a colour key, and in a scenery plan in the PDF.
  - Checks warn about buildings or water on the track, overlapping buildings and areas past the board edge; a coverage bar shows how much of the board is planned.
  - "Place a model here" turns a plot into a box model sized to fit.
- **Preview** tab: a train (locomotive plus any number of cars, with adjustable lengths, width, height and speed) runs round the layout in 3D.
  - Throw turnouts from the panel or by clicking their markers in 3D. The route the train will take is highlighted, and the panel says whether it loops back, ends at an open end, or runs into a turnout set against it.
  - The train stops at open ends and at turnouts set against it; Reverse sends it back. Cars follow the track they have actually run over, so throwing a turnout under the train never makes it jump.
  - Play/Pause, Reverse and the view options ("See through terrain", "Follow train") sit at the top of the 3D view, with the route-ahead status beside them; Space starts and stops the train.
- **Tunnel clearance check** (Preview tab): works out how far each locomotive and car swings in and out on the curves inside every tunnel and compares it with the bore. Tight sections show red on the 2D plan and in 3D, cars turn red while they're in one, and a button widens the bores just enough. Thin tunnel roofs and trains too tall for the bore are reported as well.

- **Warnings** in the top bar: a count of everything the app flags (track overlaps and open ends, pieces you don't own, scenery problems, deep road cuts, tunnels too tight for the train, failed previews, tiles that don't fit the printer). Click it for the list; each entry takes you to where to fix it.
- **Scenery markers** on the built tiles in 3D: each area's outline and each model's footprint traced on the tile surface in its kind's colour (roads wider, in bright amber, so they show on pale tiles), with its name (toggle in the 3D toolbar; hidden while exploded).
- **Build tiles** in the top bar, from any tab, with a dot showing whether the tiles are up to date. **Auto** rebuilds after changes, at most once every 10 s to 5 min (remembered in this browser).

### Changed
- The Print tab is now called **Finalize**.
- The Track tab's piece palette lists the parts in your inventory first. Other parts are grouped below and dimmed.
- Placing a piece you don't own (or own too few of) shows a warning straight away.
- Project files are now schema version 2. Older files open and are upgraded automatically.

## [1.0.0] - 2026-11-26

First release.

### Added
- Kato Unitrack catalog for N and HO, a 2D track editor with snapping, inventory checks and automatic loop layouts.
- Mounting boards from dimensions or uploaded STL / 3MF / SVG / DXF outlines.
- Generated, imported (heightmap) and hand-sculpted terrain.
- Terrain fit around the track: seated roadbed, cut banks and embankments with smoothing, automatic tunnels and cuts, and placeable tunnel objects.
- Tiling for your printer, with hollow tiles, joints, fixings, removable tunnel lids and test-fit strips.
- Placed models (imported meshes and simple shapes), added to or cut from the terrain.
- Export of tiles (3MF/STL), assembly map, drilling template and parts list.
- Light, dark and "train workbench" themes; a resizable sidebar; a guided setup and per-tab tour.
