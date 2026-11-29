import { describe, it, expect } from 'vitest';
import { saveLandscape, loadLandscape, migrate, referencedAssets, SCHEMA_VERSION } from '../src/project/store';
import { defaultProject } from '../src/project/defaults';
import { makeSnapshot, compareProjects } from '../src/project/snapshots';
import { APP_VERSION } from '../src/version';

describe('project schema', () => {
  it('upgrades a v1 project and fills in new settings', () => {
    const v1 = { version: 1, name: 'Old', scale: 'N', layout: { pieces: [{ id: 'a', piece: 'S248', x: 1, y: 2, rot: 0, mirror: false }] }, fit: { roofMin: 9 } };
    const p = migrate(v1);
    expect(p.version).toBe(SCHEMA_VERSION);
    expect(p.name).toBe('Old');
    expect(p.layout.pieces).toHaveLength(1);
    expect(p.fit.roofMin).toBe(9);
    expect(p.fit.formationHeight).toBe(defaultProject('N').fit.formationHeight);
  });
  it('injects the app version', () => {
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('saved versions', () => {
  it('survive a save/load round trip with the assets they use', () => {
    const old = defaultProject('N');
    old.terrain.heightmap = { asset: 'hm-old', name: 'old.png', width: 2, height: 2, fit: 'stretch', vertical: 50, base: 5 };
    const snap = makeSnapshot(old, 'Before');
    const cur = defaultProject('N');
    cur.name = 'Current';
    const assets = new Map([['hm-old', new Uint8Array([1, 2, 3])], ['unused', new Uint8Array([9])]]);
    expect(referencedAssets(cur, [snap])).toEqual(['hm-old']);
    const r = loadLandscape(saveLandscape(cur, assets, [snap]));
    expect(r.project.name).toBe('Current');
    expect(r.snapshots).toHaveLength(1);
    expect(r.snapshots[0]).toMatchObject({ id: snap.id, name: 'Before', appVersion: APP_VERSION });
    expect(JSON.parse(r.snapshots[0].project).terrain.heightmap.asset).toBe('hm-old');
    expect([...r.assets.keys()]).toEqual(['hm-old']);
  });
  it('leaves guide progress out of a snapshot', () => {
    const p = defaultProject('N');
    expect(JSON.parse(makeSnapshot(p, 'x').project).guide).toBeUndefined();
  });
  it('describes differences', () => {
    const a = defaultProject('N'), b = defaultProject('N');
    b.layout.pieces.push({ id: 'p', piece: 'S248', x: 0, y: 0, rot: 0, mirror: false });
    b.board.spec.width = 814;
    const d = compareProjects(a, b);
    expect(d).toContain('+1 × S248');
    expect(d.some((l) => l.startsWith('Board: 1000 × 650 mm → 814 × 650 mm'))).toBe(true);
    expect(compareProjects(a, defaultProject('N'))).toEqual([]);
  });
});
