# Track Landscape Generator

A browser app that generates a landscape around a Kato Unitrack layout (N or HO) and cuts it into FDM-printable tiles that sit on your mounting board. Everything runs in the browser; there is no server. It is built for GitHub Pages.

See [DECISIONS.md](DECISIONS.md) for the design decisions made while implementing the plan, and what still needs checking.

## Workflow
Not sure where to start? Open one of the demo layouts on the Project tab.

1. **Board**: enter the board's size and corner styles, or upload an STL/3MF/SVG/DXF of it.
2. **Terrain**: generate it (rolling hills, or desert with basin floors, rock terraces and dry washes), load a PNG heightmap or a GeoTIFF, or start flat. Touch it up with brushes.
3. **Track**: enter your inventory (Kato part numbers), then place pieces by hand, let the solver find a loop, or both.
4. **Fit**: preview the track bed, cuts, embankments, tunnels and bridges (track, roads and paths over a river or lake become bridges; add bridges over dry ground too, on the track, a road or a hiking path). The track climbs gently with the ground (0–3 % grade), and bridges can be girder, truss, trestle or viaduct.
5. **Models**: add your own STL/3MF/OBJ models or built-in shapes, as additive or subtractive.
6. **Print**: set up the printer, hollowing, joints and board fixings. Print a quick **test fit** (a strip of two neighbouring tiles along their shared edge) to check the track seat and joints, then build all the tiles.
7. **Export**: download a zip with every tile, lid and part, the assembly map, the drilling template, the parts and hardware list, and the project file.

Measuring tools are available in both views: distance with snapping, height and slope readout, angle, size with a printer-fit check, cross-section, gap, and a train-clearance check.

## Development
```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit + geometry tests (Vitest)
npm run typecheck
npm run build      # static site in dist/
npm run bench      # timing benchmarks (terrain, fit, build); not part of npm test
```

Add `?perf` to the page URL to log how long terrain generation, fitting, tiling, redraws and autosave take.

Pushing to `main` deploys to GitHub Pages via `.github/workflows/pages.yml`. In the repository settings, set Pages → Source to "GitHub Actions".

## Adding a track piece
Edit `data/catalog-n.json` or `data/catalog-ho.json`:
- add the piece's geometry under `pieces`;
- add the Kato part number under `parts` with its contents (`piece` × `qty`).

Set `"verified": true` only once the dimensions have been checked against Kato's published specs.

## Layout of the code
| Folder | What it does |
|---|---|
| `src/catalog` | Catalog loading, inventory parsing |
| `src/track` | Piece geometry, layout checks, auto-loop solver, gap filler |
| `src/board` | Parametric boards, SVG/DXF/STL/3MF outline import |
| `src/terrain` | Height grid, noise, PNG/GeoTIFF import, fitting terrain to the track |
| `src/geometry` | Manifold (WASM) loader, height-field solids, STL/3MF/OBJ I/O |
| `src/pipeline` | Tiling, the tile build pipeline, web-worker client |
| `src/hardware` | Joints, fixings, labels; each style shares the same positions → cutters → hardware steps |
| `src/export` | Zip, assembly map, drilling template PDF, parts list |
| `src/project` | Project model, defaults, `.landscape` files, autosave |
| `src/ui` | 2D editor, 3D view, panels |
