import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../web/server.js';
import { InvalidProject, venueIndex } from '../venue/model.js';
import { composeFace } from '../proof/layout.js';
import { faceElementBoxes, planSignSplit, splitSheet } from '../proof/split.js';

const raw = await readFile(new URL('../venue/cloud-gallery.json', import.meta.url), 'utf8');
const project = JSON.parse(raw);

async function fileInTemp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'signsplit-split-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'project.json');
}

function seamHits(result) {
  const { points } = venueIndex(project);
  const hits = [];
  for (const face of ['A', 'B']) {
    const layout = composeFace(project.signs.find(sign => sign.id === result.signId), face, points);
    const cut = face === 'A' ? result.seam.aCutX : result.seam.bCutX;
    for (const box of faceElementBoxes(layout)) {
      if (cut >= box.x0 - 1e-6 && cut <= box.x1 + 1e-6) hits.push({ face, cut, key: box.key });
    }
  }
  return hits;
}

test('F-01 splits at one shared physical seam into four 1:1 pieces with paired assembly numbers', () => {
  const result = planSignSplit(project, { id: 'F-01', format: 'a4', orientation: 'landscape', offset: 10 });
  assert.equal(result.feasible, true);
  assert.equal(result.reason, 'shared-seam');
  assert.ok(Math.abs(result.seam.position - 165) < 0.01, 'balanced seam at 165 mm');
  assert.equal(result.seam.aCutX, result.seam.position);
  assert.ok(Math.abs(result.seam.bCutX - 165) < 0.01);
  assert.deepEqual(seamHits(result), []);

  assert.equal(result.pieces.length, 4);
  assert.deepEqual(result.segments.map(segment => segment.assembly), [1, 2]);
  assert.deepEqual(result.segments.map(segment => segment.width), [165, 165]);

  const [a1, b1, a2, b2] = result.segments.flatMap(segment => segment.pieces);
  assert.equal(a1.id, 'F-01-A-1');
  assert.equal(a1.assembly, 1); assert.equal(a1.physicalSide, 'left');
  assert.deepEqual(a1.artworkRange, [0, 165]);
  assert.equal(a1.width, 165); assert.equal(a1.height, 146);
  assert.match(a1.svg, /width="165mm" height="146mm"/);
  assert.match(a1.svg, /data-assembly="1" data-physical-side="left"/);
  assert.ok(a1.svg.includes('陶艺教室'), 'A 左片保留第一行中文');

  // B is viewed from the opposite side: assembly 1 (physical left) is B's artwork-right crop.
  assert.equal(b1.id, 'F-01-B-1');
  assert.equal(b1.assembly, 1); assert.equal(b1.physicalSide, 'left');
  assert.deepEqual(b1.artworkRange, [165, 330]);
  assert.match(b1.svg, /data-face="B"[\s\S]*data-assembly="1"/);
  assert.ok(b1.svg.includes('11 m'), 'B 右图内片保留右侧距离数字');

  assert.equal(a2.assembly, 2); assert.equal(a2.physicalSide, 'right');
  assert.deepEqual(a2.artworkRange, [165, 330]);
  assert.ok(a2.svg.includes('29 m'), 'A 右片保留距离列');

  assert.equal(b2.assembly, 2); assert.equal(b2.physicalSide, 'right');
  assert.deepEqual(b2.artworkRange, [0, 165]);
  assert.ok(b2.svg.includes('外广场') && b2.svg.includes('侧门') && b2.svg.includes('←'),
    'B 左图内片保留文字与箭头');

  for (const piece of result.pieces) {
    assert.ok(piece.fitsWidth, '片宽不超过纸张可用宽度');
    assert.match(piece.svg, /data-assembly-tag="true"/);
  }

  const sheet = splitSheet(result, 1);
  assert.equal([...sheet.matchAll(/data-piece-page=/g)].length, 4);
  assert.equal([...sheet.matchAll(/width="165mm" height="146mm"/g)].length, 4);
  assert.match(sheet, /装配 1/);
  assert.match(sheet, /左右与 A 面相反/);
  assert.match(sheet, /signsplit|拼切校样/);
});

test('portrait A4 and an explicit usable width constrain the same seam family', () => {
  const portrait = planSignSplit(project, { id: 'F-01', format: 'a4', orientation: 'portrait', offset: 10 });
  assert.equal(portrait.paper.availableWidth, 190);
  assert.ok(Math.abs(portrait.seam.position - 165) < 0.01);
  for (const piece of portrait.pieces) assert.ok(piece.width <= 190 + 1e-6);
  assert.deepEqual(seamHits(portrait), []);

  const custom = planSignSplit(project, { id: 'F-01', availableWidth: 170 });
  assert.deepEqual(custom.window, { start: 160, end: 170 });
  assert.ok(custom.seam.position >= 160 - 1e-6 && custom.seam.position <= 170 + 1e-6);
  for (const piece of custom.pieces) assert.ok(piece.width <= 170 + 1e-6);
  assert.deepEqual(seamHits(custom), []);

  // Omitting the sign targets the widest (long) plate and defaults to A4 landscape.
  const defaults = planSignSplit(project);
  assert.equal(defaults.signId, 'F-01');
  assert.equal(defaults.paper.format, 'a4');
  assert.equal(defaults.feasible, true);
});

test('every sample sign keeps the mirror mapping and the no-cut invariant on common papers', () => {
  const options = [
    { format: 'a4', orientation: 'landscape', offset: 10 },
    { format: 'a4', orientation: 'portrait', offset: 10 },
    { format: 'a3', orientation: 'landscape', offset: 15 },
    { availableWidth: 210 },
  ];
  for (const sign of project.signs) {
    for (const option of options) {
      const result = planSignSplit(project, { id: sign.id, ...option });
      if (!result.feasible) continue;
      assert.deepEqual(seamHits(result), [], sign.id + ' ' + JSON.stringify(option));
      assert.equal(result.pieces.length, 4);
      for (const segment of result.segments) {
        const [p0, p1] = segment.physicalRange;
        const a = segment.pieces.find(piece => piece.face === 'A');
        const b = segment.pieces.find(piece => piece.face === 'B');
        assert.deepEqual(a.artworkRange, [p0, p1]);
        assert.ok(Math.abs(b.artworkRange[0] - (result.width - p1)) < 0.01);
        assert.ok(Math.abs(b.artworkRange[1] - (result.width - p0)) < 0.01);
        for (const piece of segment.pieces) {
          assert.ok(piece.width <= result.paper.availableWidth + 1e-6);
          assert.equal(piece.height, sign.height);
        }
      }
    }
  }
});

test('when no common seam exists it names the blocking elements and keeps full-face proofs', () => {
  const blocked = structuredClone(project);
  blocked.signs[0].faces.A.rows[0].copyZh = '展'.repeat(40);
  const result = planSignSplit(blocked, { id: 'F-01', format: 'a4', orientation: 'landscape', offset: 10 });
  assert.equal(result.feasible, false);
  assert.equal(result.reason, 'glyph-blocked');
  assert.equal(result.seam, null);
  assert.equal(result.pieces.length, 0);
  const culprit = result.blockers.find(item => item.face === 'A' && item.rowId === 'a-studio' && item.kind === 'zh');
  assert.ok(culprit, 'the actual over-long Chinese element is reported');
  assert.match(culprit.text, /^展{40}$/);
  assert.equal(culprit.artworkRange[0], 44);
  assert.ok(culprit.artworkRange[1] > 300, 'estimated box runs past the plate');
  assert.ok(result.blockers.some(item => item.face === 'B'));
  assert.ok(result.covers.length > 0);

  assert.equal(result.fullFaces.length, 2);
  assert.ok(result.fullFaces[0].svg.includes('展'.repeat(40)), 'full A proof retained with the copy');
  const sheet = splitSheet(result, 3);
  assert.match(sheet, /挡线的实际图元/);
  assert.match(sheet, /a-studio/);
  assert.equal([...sheet.matchAll(/width="330mm" height="146mm"/g)].length, 2,
    'both full-face proofs are emitted at 1:1 on dedicated pages');
  assert.match(sheet, /整面校样（已保留/);
});

test('paper narrower than two halves is a paper-width failure without fake blockers', () => {
  const result = planSignSplit(project, { id: 'F-01', availableWidth: 100 });
  assert.equal(result.feasible, false);
  assert.equal(result.reason, 'paper-width');
  assert.deepEqual(result.window, { start: 230, end: 100 });
  assert.equal(result.widthPossible, false);
  assert.deepEqual(result.blockers, []);
  assert.match(result.message, /可用宽至少 165/);
  const sheet = splitSheet(result, 0);
  assert.match(sheet, /两片所需最小可用宽/);
});

test('invalid paper and unknown sign are rejected with the domain error', () => {
  assert.throws(() => planSignSplit(project, { id: 'F-01', format: 'a9' }), InvalidProject);
  assert.throws(() => planSignSplit(project, { id: 'F-01', availableWidth: 5 }), InvalidProject);
  assert.throws(() => planSignSplit(project, { id: 'NOPE', format: 'a4' }), InvalidProject);
  assert.throws(() => planSignSplit(project, { id: 'F-01', offset: 99 }), InvalidProject);
});

test('HTTP split API returns the plan and downloads the four-piece sheet', async t => {
  const server = await createApp({ file: await fileInTemp(t) });
  t.after(() => new Promise(resolve => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const payload = { project, split: { id: 'F-01', format: 'a4', orientation: 'landscape', offset: 10 } };

  const response = await fetch(base + '/api/split', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.feasible, true);
  assert.equal(result.pieces.length, 4);
  assert.ok(result.diagram.includes('data-diagram="seam"'));

  const fileResponse = await fetch(base + '/api/split/file', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  assert.equal(fileResponse.status, 200);
  assert.match(fileResponse.headers.get('content-disposition'), /signsplit-split-sheet\.html/);
  const sheet = await fileResponse.text();
  assert.equal([...sheet.matchAll(/data-piece-page=/g)].length, 4);

  const seamAlias = await fetch(base + '/api/seam', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  assert.equal(seamAlias.status, 200);
  assert.equal((await seamAlias.json()).feasible, true);

  const bad = await fetch(base + '/api/split', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project, split: { id: 'F-01', format: 'nope' } }),
  });
  assert.equal(bad.status, 422);
});
