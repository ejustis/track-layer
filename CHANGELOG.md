# Changelog

All notable changes to Track Landscape Generator. Versions follow [Semantic Versioning](https://semver.org/); the format is based on [Keep a Changelog](https://keepachangelog.com/).

## [1.3.0] - 2026-11-30

### Added
- **Track on a gentle grade** (Fit tab → Steepest track grade, 0–3 %, 1 % for new projects): the track now rises and falls with the ground instead of sitting at one height, so cuts and embankments are shallower. "Ground level at the track" is now the lowest the track goes. Each piece of rigid track is a straight ramp in its seat, and the grade changes by at most 1 % at a rail joint (what the joiners take); turnouts and crossings sit level. Ground high enough for a tunnel keeps its tunnel, and water and bridges don't pull the track down. The seat, tunnel bore, lids, bridge decks and pockets, clearance check, 3D track and the train all follow the grade. The 2D plan and the assembly map show the track's height (+mm) at each joint, with the grade.
- **Bridge styles**: Girder (plate girders hanging under the deck edges), Truss (Warren truss sides over the track, with struts across the top clear of the train), Trestle (timber bents with raked posts and bracing) and Viaduct (a masonry wall with round arches, flattening to segmental arches where it's low). Pick the default on the Fit tab; a placed bridge can choose its own, and also styles any bridge over water it covers. Roads choose theirs on the Scenery tab (or follow the default). Decks print in their style; piers, bents and arch walls print with the tiles. The 2D plan, 3D view and assembly map show each bridge's style.
- The demos show the new styles and the grade: a trestle and a girder bridge in River valley, a stone viaduct in Mountain viaduct and truss bridges in Riverside town.

### Changed
- Girder bridges hold the water and ground under them lower by the girders' depth (N 5 mm, HO 8 mm), so the clearance is measured below the girders.
- Projects saved before 1.3.0 open with a 0 % grade (their track stays flat, as it was) and girder bridges. Project files are now schema version 3.
- Long trestle and viaduct decks split over the bent or arch pier nearest where a plain pier would go.

## [1.2.0] - 2026-11-29

### Added
- **Rivers** (Scenery tab → River): draw a river's course like a road. Its water only runs downhill, from whichever end has the higher ground, and it carves its bed through any rise on the way instead of climbing it. Set its width and how far the water sits below the banks; arrows on the 2D plan show which way it flows. Rivers show as water in 3D, on the assembly map and in the PDF scenery plan.
- **Bridges where the track crosses water**: track over a river or a lake becomes a bridge by itself, with a run-up at each end long enough for the abutment's bank to reach the water. The water under a bridge is kept at least the bridge clearance below the deck, and everything downstream follows.
- **Add bridge** (2D toolbar and Fit tab): drop a bridge on the track to carry it over dry ground. The ground under it is cut away below the deck, making a gully or a valley. Drag to move, R to turn, Delete to remove; any piece can also be set to "Force bridge" on the Track tab.
- **Printed bridge decks**: each bridge is a separate deck part (a slab the roadbed sits on, with low parapets) that rests in a pocket cut into the formation at each end. Bridges longer than the "Longest span" setting stand on piers printed with the tiles, and the deck splits over each pier so every piece fits the printer. Deck thickness, clearance under the deck and the longest span are on the Fit tab. Decks show in 2D and 3D and on the assembly map, and go in a `bridges` folder in the export.
- **Waterfalls**: where a river runs down a steep slope it now drops in one step instead of sliding down it. The water holds the level of the foot of the slope right up to the lip, so the fall carves a short gorge below it while the hillside either side stays unbroken. Each river can turn waterfalls off or set how steep a stretch must be (25% by default; drops under 4 mm in N stay rapids). Falls show as a white lip with their height on the 2D plan, as a white curtain in 3D and on the assembly map, and the Scenery tab lists them.
- **Rivers meet lakes at the lake's level**: a river running into a lake or pond eases down to its level over a short run-in (at most 8%, kept well under its waterfall grade) instead of dropping into it at the shore. A river too high above the lake to ease down that quickly cuts a short gorge for the run-in and takes the rest of the drop as a waterfall just above it. A river reaching a lake lower than the lake's own level lowers the lake to match, and a river leaving a lake starts at its level.
- **Streams join rivers**: a river that ends in another river meets that river's surface where they join (it can't arrive lower than it). Between two waters, a stream flows from the higher to the lower whichever way it was drawn. Each river has a "Where it flows in" choice: **Eases down to the water** (the default; a stream between a lake and a river grades evenly from one to the other) or **Waterfall at the shore** (it keeps its level to the shore and falls in; coming from a lake or river it holds that water's level all the way, like a mill race).
- The 2D and 3D waterfall markers and the Scenery tab's river levels now allow for bridges, as the printed terrain always did.
- **Inset** for roads, rivers and lakes / ponds (Scenery tab), in place of "Level (mm above board)": how far the feature is sunk into the ground, so a printed road plate, resin water, rocks or models can go in. A road's whole surface (sidewalks included) drops by the inset with straight sides. A river's or lake's bed is dished like a real one, deepest in the middle and rising to the water's edge; the water surface stays where it was, and the Scenery tab shows it as the line to fill resin to. In 3D the water is drawn flat at that surface. Buildings, fields and other plots keep their level setting; a road, river or lake that already has a fixed level shows it with a button to clear it.
- **Water is inset by default** by about a third of its width (35%; a 34 mm river 12 mm, up to 20 mm in N), with the dished bed. Set an inset to change it, or 0 for a flat bed at the water surface; "Back to the default" returns to the automatic value.
- **River and lake beds have a shelf and a drop-off**: with an inset, the bed now slopes gently out from the bank as a shallow shelf, then drops off into a deeper, rounded middle, like real rivers and ponds. "Bed shape" in the Scenery tab switches back to an even bowl.
- **Erosion texture** (on by default; Scenery tab, rivers and lakes): scour streaks along a river's flow and small pits, or ripples and hollows on a lake bed, deepest in the middle and fading out at the edges, always below the water surface. It shows through clear resin.
- **Waterfalls take the inset too**: a waterfall's face is set back into the cliff by the river's inset, leaving a slot the width of the river behind the line of the falling water, so a printed or resin waterfall of that thickness drops in with its face at the lip. The pool below is dished like the rest of the bed. With no inset the face stays at the lip.
- **Road bridges**: a road crossing a river or lake is carried over it on a bridge, like the track. The road stops at an abutment either side, the water under it is held the bridge clearance below the deck, and the ground under the deck is cut away. The deck is printed as a separate part (the road's full width, sidewalks included, with low parapets) following the road's grade, and rests in a pocket at each end. Road bridges show on the 2D plan (parapets and deck ends), in 3D (the deck, with the road running over it) and in the Scenery checks. The River valley demo has one (Mill lane).
- **Piers for long road bridges**: a road bridge longer than the Fit tab's "Longest span" stands on evenly spaced piers, printed with the tiles across the road's width, and its deck is printed in pieces that meet over each pier. Piers show on the 2D plan and in 3D, and tile seams keep clear of them and of the abutments.
- **What's new after an update**: the first time you open the app after it has been updated, this changelog opens by itself, saying which version you last used (when this browser knows). It opens once per update; the version chip in the header still opens it any time.
- The guided tour now opens by itself only on someone's first visit to the app (in that browser), not again for each new project; the Tour button still replays it any time.
- **Demo layouts** (Project tab): three finished projects to open and explore. River valley (N, a river crossed twice on bridges), Mountain viaduct (N, a tunnel, a long viaduct on a pier over a gorge stream, and a beck with a waterfall) and Riverside town (HO, a river beside a small town).

### Changed
- Water on the track is no longer reported as an error; the Scenery checks say the track becomes a bridge there.
- Road snapping, junctions and grade warnings ignore rivers.
- A build with no track (scenery only) no longer fails.
- Confirmations, questions and error messages (New project, changing scale, restoring, renaming or deleting a version, Clear layout, Build one tile, opening a demo, failed imports) now appear in the page instead of as browser pop-ups, which some browsers and embedded views block (the action then silently did nothing). Enter accepts, Esc cancels. Build one tile says so when the tile id doesn't exist.
- Tunnel mountains blend into the terrain: instead of a smooth dome merged with the ground (which left a crease where the dome met the hills), the existing ground is lifted by a smooth amount, so its ridges and texture carry on up the mountain. The bore always keeps its roof.
- Banks keep the ground's texture: cut banks, embankments, portal cuttings and the banks around roads, rivers and plots now carry the hills' fine relief instead of being smooth cones with radial streaks. It fades out near the track, so the shoulders, the train's clearance and the ground under bridge decks are exactly as before.
- No more trenches along the tops of banks: where a hillside already runs nearly parallel to a bank, the bank meets it without the rounding dip that used to show as a groove (and as small hook-shaped marks around plots and ponds).
- Where the track approaches a tunnel along a curve, the mountain no longer stands as a tall wall beside the approach; the height held for the portal applies only in front of the portal's face.
- Bridges no longer leave straight cliff lines running out from their abutments: the ground under a bridge blends into the track's banks either side.
- Fixed a one-cell spike on the edge of a levelled plot.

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
