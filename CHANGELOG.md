# Changelog

All notable changes to Track Landscape Generator. Versions follow [Semantic Versioning](https://semver.org/); the format is based on [Keep a Changelog](https://keepachangelog.com/).

## [1.1.0] - 2026-11-26

### Added
- App version in the header. Click it to see this changelog.
- Saved versions of a project (Project tab → Versions). Save a named version, compare it with your current work, restore it (Undo brings your work back), or delete it. Saved versions go into the `.landscape` file and autosave.

### Changed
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
