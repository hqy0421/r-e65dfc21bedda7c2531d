import { ARROWS, InvalidProject, venueIndex } from '../venue/model.js';
import { formats } from './batch.js';
import {
  ARROW_COLUMN, TEXT_PAD, composeFace, escapeMarkup, facePlate, faceSvg, measuredWidth,
} from './layout.js';

const EPS = 1e-6;
const HEADER_RESERVE = 12; // 拼切页页眉/裁切说明占用的纵向余量（mm），仅用于高度核对

export const SPLIT_KIND_LABELS = Object.freeze({
  arrow: '箭头', zh: '中文文字', en: '英文文字', distance: '距离数字',
});

const SIDE_ZH = { left: '实物左段（A 面视角左侧）', right: '实物右段（A 面视角右侧）' };

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function round1(value) {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

/**
 * Resolve the paper / usable-width constraint for a split plan.
 * Either an explicit `availableWidth` (mm) or a standard format + orientation +
 * safety offset (same rules as the workshop batch sheet) is accepted.
 */
export function resolveSplitPaper(input = {}) {
  const explicit = Number(input.availableWidth ?? input.paperWidth ?? input.usableWidth);
  if (Number.isFinite(explicit)) {
    if (explicit < 20 || explicit > 2000) {
      throw new InvalidProject('纸张可用宽度需在 20–2000 mm 之间。');
    }
    const availableHeight = Number.isFinite(input.availableHeight) ? input.availableHeight : null;
    return {
      label: typeof input.paperName === 'string' && input.paperName.trim()
        ? input.paperName.trim() : '自定义纸张',
      format: null, orientation: null, offset: null,
      paperWidth: null, paperHeight: availableHeight,
      availableWidth: round2(explicit), availableHeight,
    };
  }
  const formatKey = input.format ?? input.paper ?? 'a4';
  if (!Object.hasOwn(formats, formatKey)) throw new InvalidProject('选择支持的用纸尺寸。');
  const orientation = input.orientation ?? 'landscape';
  if (orientation !== 'portrait' && orientation !== 'landscape') {
    throw new InvalidProject('纸张方向需为竖向或横向。');
  }
  const offset = Number(input.offset ?? input.margin ?? 10);
  if (!Number.isFinite(offset) || offset < 4 || offset > 45) {
    throw new InvalidProject('每边安全留白需为 4–45 mm。');
  }
  const sheet = formats[formatKey];
  const paperWidth = orientation === 'portrait' ? sheet.width : sheet.height;
  const paperHeight = orientation === 'portrait' ? sheet.height : sheet.width;
  return {
    label: sheet.name + ' ' + (orientation === 'portrait' ? '竖向' : '横向'),
    format: formatKey, orientation, offset,
    paperWidth, paperHeight,
    availableWidth: round2(paperWidth - 2 * offset),
    availableHeight: round2(paperHeight - 2 * offset),
  };
}

/**
 * Horizontal ink boxes (mm in the face's own SVG coordinate system) for every
 * protected graphic: arrows, Chinese/English copy and distance labels.
 * The vertical row rules are intentionally excluded — a seam crosses them and
 * cutting a rule is allowed; only text and arrows must stay whole.
 */
export function faceElementBoxes(layout) {
  const { width, margin, rows } = layout;
  const textX = margin + ARROW_COLUMN + TEXT_PAD;
  const boxes = [];
  rows.forEach((row, rowIndex) => {
    const arrowX = margin + 3;
    const arrowWidth = measuredWidth(ARROWS[row.arrow] ?? '↑', 17);
    boxes.push({
      key: row.id + '/arrow', face: layout.side, rowId: row.id, rowIndex, kind: 'arrow',
      kindLabel: SPLIT_KIND_LABELS.arrow, text: ARROWS[row.arrow] ?? '↑',
      x0: round2(arrowX), x1: round2(arrowX + arrowWidth),
      y0: round2(row.y + 3), y1: round2(row.y + 24),
    });
    boxes.push({
      key: row.id + '/zh', face: layout.side, rowId: row.id, rowIndex, kind: 'zh',
      kindLabel: SPLIT_KIND_LABELS.zh, text: row.copy.zh,
      x0: round2(textX), x1: round2(textX + row.zhWidth),
      y0: round2(row.y + 1.5), y1: round2(row.y + 13),
    });
    boxes.push({
      key: row.id + '/en', face: layout.side, rowId: row.id, rowIndex, kind: 'en',
      kindLabel: SPLIT_KIND_LABELS.en, text: row.copy.en,
      x0: round2(textX), x1: round2(textX + row.enWidth),
      y0: round2(row.y + 16), y1: round2(row.y + 24),
    });
    const distanceText = row.distance + ' m';
    const distanceWidth = measuredWidth(distanceText, 8);
    const distanceX1 = width - margin - 2;
    boxes.push({
      key: row.id + '/distance', face: layout.side, rowId: row.id, rowIndex, kind: 'distance',
      kindLabel: SPLIT_KIND_LABELS.distance, text: distanceText,
      x0: round2(distanceX1 - distanceWidth), x1: round2(distanceX1),
      y0: round2(row.y + 8), y1: round2(row.y + 18),
    });
  });
  return boxes;
}

export function mergeIntervals(intervals) {
  const sorted = intervals
    .map(([a, b]) => [Math.min(a, b), Math.max(a, b)])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b - a > EPS)
    .sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const merged = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval[0] <= last[1] + EPS) last[1] = Math.max(last[1], interval[1]);
    else merged.push([interval[0], interval[1]]);
  }
  return merged;
}

/** Remove the blocked intervals (merged, sorted) from a base interval. */
export function subtractIntervals(base, blocked) {
  const runs = [];
  let cursor = base[0];
  for (const [a, b] of blocked) {
    if (b <= cursor + EPS) continue;
    if (a > cursor + EPS) runs.push([cursor, Math.min(a, base[1])]);
    cursor = Math.max(cursor, b);
    if (cursor >= base[1] - EPS) break;
  }
  if (cursor < base[1] - EPS) runs.push([cursor, base[1]]);
  return runs
    .map(([a, b]) => [round2(a), round2(b)])
    .filter(([a, b]) => b - a > 0.05);
}

function isBlocked(position, intervals) {
  return intervals.some(([a, b]) => position >= a - EPS && position <= b + EPS);
}

function assemblyChip(margin, assembly, face) {
  const font = Math.min(3.6, Math.max(2.7, margin * 0.34));
  const label = '装配 ' + assembly + ' · ' + face + ' 面';
  const width = round2(measuredWidth(label, font) + 5.5);
  const height = round2(font * 1.85);
  const x = 1.8;
  const y = 1.6;
  return '<g data-assembly-tag="true">' +
    '<rect x="' + x + '" y="' + y + '" width="' + width + '" height="' + height +
      '" rx="' + round2(height / 2) + '" fill="#f4ead2"/>' +
    '<text x="' + round2(x + 2.6) + '" y="' + round2(y + height * 0.72) +
      '" font-size="' + round1(font) + '" font-weight="700" fill="#183e3e" ' +
      'font-family="system-ui, Noto Sans CJK SC, sans-serif">' + escapeMarkup(label) + '</text></g>';
}

/** Build one 1:1 piece SVG as a translated crop of a full face plate. */
export function pieceSvg({ sign, layout, face, x0, x1, assembly, physicalSide }) {
  const width = round2(x1 - x0);
  const height = sign.height;
  const id = sign.id + '-' + face + '-' + assembly;
  const aria = sign.id + ' ' + face + ' 面拼切片 · 装配号 ' + assembly + ' · ' + SIDE_ZH[physicalSide];
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + 'mm" height="' + height +
      'mm" viewBox="0 0 ' + width + ' ' + height + '" data-split-piece="' + escapeMarkup(id) +
      '" data-sign="' + escapeMarkup(sign.id) + '" data-face="' + face +
      '" data-assembly="' + assembly + '" data-physical-side="' + physicalSide +
      '" data-artwork-x0="' + round2(x0) + '" data-artwork-x1="' + round2(x1) +
      '" role="img" aria-label="' + escapeMarkup(aria) + '">' +
    '<rect width="' + width + '" height="' + height + '" fill="#183e3e"/>' +
    '<g transform="translate(' + round2(-x0) + ' 0)">' + facePlate(layout) + '</g>' +
    assemblyChip(sign.margin, assembly, face) + '</svg>';
}

function resolveTarget(project, options) {
  const wanted = options.id ?? options.signId ?? options.sign ?? options.plateId;
  if (wanted !== undefined && wanted !== null && wanted !== '') {
    const sign = project.signs.find(item => item.id === wanted);
    if (!sign) throw new InvalidProject('找不到牌号 ' + wanted + '。');
    return sign;
  }
  // Default to the longest plate — the 长牌 that actually overflows a sheet.
  return project.signs.reduce((longest, sign) => sign.width > longest.width ? sign : longest, project.signs[0]);
}

function normalizeOptions(options = {}) {
  const paper = resolveSplitPaper(options);
  const clearance = Number(options.clearance ?? options.kerf ?? 0);
  if (!Number.isFinite(clearance) || clearance < 0 || clearance > 30) {
    throw new InvalidProject('避让余量需为 0–30 mm。');
  }
  return { paper, clearance: round2(clearance) };
}

function makePiece(sign, layouts, { face, assembly, physicalSide, physicalRange, artworkRange }) {
  const [x0, x1] = artworkRange;
  const layout = layouts[face];
  const width = round2(x1 - x0);
  const [p0, p1] = physicalRange;
  const cutX = x0 === 0 ? round2(x1) : round2(x0);
  return {
    id: sign.id + '-' + face + '-' + assembly,
    fileName: sign.id + '-' + face + '-装配' + assembly + '-' + (physicalSide === 'left' ? '左段' : '右段') + '.svg',
    signId: sign.id, face, assembly, physicalSide,
    sideLabel: SIDE_ZH[physicalSide],
    physicalRange: [round2(p0), round2(p1)],
    artworkRange: [round2(x0), round2(x1)],
    cutX, width, height: sign.height,
    svg: pieceSvg({ sign, layout, face, x0, x1, assembly, physicalSide }),
  };
}

/**
 * Plan the shared two-face split for one sign.
 *
 * Coordinate contract: the physical seam position `s` is measured from the
 * A-face (front) left edge in the installed object's frame. The A artwork uses
 * x_A = s directly; the B artwork is viewed from the opposite side, so its cut
 * coordinate is x_B = width - s. Pieces covering the same physical segment are
 * issued the same 装配号 (assembly number) regardless of face.
 */
export function planSignSplit(project, options = {}) {
  if (!project || !Array.isArray(project.signs) || !project.signs.length) {
    throw new InvalidProject('项目中没有可拼切的标牌。');
  }
  const { paper, clearance } = normalizeOptions(options);
  const sign = resolveTarget(project, options);
  const { points } = venueIndex(project);
  const station = points.get(sign.point)?.zh ?? sign.point;
  const layouts = { A: composeFace(sign, 'A', points), B: composeFace(sign, 'B', points) };
  const boxes = { A: faceElementBoxes(layouts.A), B: faceElementBoxes(layouts.B) };

  const W = sign.width;
  const availableWidth = paper.availableWidth;
  // A left piece spans physical [0, s] -> width s; right piece [s, W] -> W - s.
  const windowStart = round2(Math.max(0, W - availableWidth));
  const windowEnd = round2(Math.min(W, availableWidth));
  const widthPossible = windowStart <= windowEnd + EPS;

  // Map every protected element into the shared physical frame.
  const physical = [];
  for (const box of boxes.A) {
    physical.push({ ...box, p0: box.x0, p1: box.x1 });
  }
  for (const box of boxes.B) {
    physical.push({ ...box, p0: round2(W - box.x1), p1: round2(W - box.x0) });
  }
  const expanded = physical.map(element => [
    round2(Math.max(0, element.p0 - clearance)),
    round2(Math.min(W, element.p1 + clearance)),
  ]);
  const blockedAll = mergeIntervals(expanded);
  const blockedInWindow = mergeIntervals(
    expanded.filter(([a, b]) => b >= windowStart - EPS && a <= windowEnd + EPS),
  );
  const runs = widthPossible ? subtractIntervals([windowStart, windowEnd], blockedInWindow) : [];

  const base = {
    ok: false, feasible: false, project: project.name, signId: sign.id, station,
    width: W, height: sign.height, margin: sign.margin, gap: sign.gap,
    paper, clearance,
    window: { start: windowStart, end: windowEnd },
    widthPossible,
    boxes,
    fullFaces: [
      { side: 'A', svg: faceSvg(layouts.A) },
      { side: 'B', svg: faceSvg(layouts.B) },
    ],
  };

  if (!runs.length) {
    const blockers = physical
      .filter(element => widthPossible &&
        element.p1 >= windowStart - EPS && element.p0 <= windowEnd + EPS)
      .map(element => ({
        key: element.key, face: element.face, rowId: element.rowId, rowIndex: element.rowIndex,
        kind: element.kind, kindLabel: element.kindLabel, text: element.text,
        artworkRange: [element.x0, element.x1],
        physicalRange: [element.p0, element.p1],
        blocksWindow: [
          round2(Math.max(element.p0, windowStart)),
          round2(Math.min(element.p1, windowEnd)),
        ],
      }))
      .sort((a, b) => a.face.localeCompare(b.face) || a.rowIndex - b.rowIndex || a.kind.localeCompare(b.kind));
    const covers = blockedInWindow.map(([start, end]) => ({
      start, end,
      keys: physical
        .filter(element => element.p1 >= start - EPS && element.p0 <= end + EPS)
        .map(element => element.key),
    }));
    const result = {
      ...base,
      reason: widthPossible ? 'glyph-blocked' : 'paper-width',
      seam: null, runs: [], segments: [], pieces: [], facePieces: { A: [], B: [] },
      blockers, covers,
      message: widthPossible
        ? '纸张宽度内没有同时避开两面文字与箭头的共同切位。'
        : '纸张可用宽度不足：两块各须不超过可用宽度，牌宽 ' + W + ' mm 需要可用宽至少 ' + round2(W / 2) + ' mm。',
    };
    result.diagram = seamDiagramSvg(result);
    return result;
  }

  // Choose the run containing the plate midpoint (most balanced pieces);
  // otherwise use the widest safe run and the point inside it nearest midpoint.
  const mid = W / 2;
  let run = runs.find(([a, b]) => mid > a + 0.05 && mid < b - 0.05);
  if (!run) {
    run = runs.slice().sort((u, v) => (v[1] - v[0]) - (u[1] - u[0]))[0];
  }
  let candidate = Math.min(Math.max(mid, run[0] + 0.05), run[1] - 0.05);
  const snapped = round1(candidate);
  const position = snapped > run[0] && snapped < run[1] ? snapped : round2(candidate);
  if (isBlocked(position, blockedAll)) {
    // Defensive fallback: exact centre of the chosen run.
    candidate = (run[0] + run[1]) / 2;
  }
  const seamPosition = round2(isBlocked(position, blockedAll) ? candidate : position);
  const aCutX = seamPosition;
  const bCutX = round2(W - seamPosition);

  const nearest = physical.reduce((best, element) => {
    const distance = seamPosition < element.p0 ? element.p0 - seamPosition
      : seamPosition > element.p1 ? seamPosition - element.p1 : 0;
    return Math.min(best, distance);
  }, Infinity);

  const seam = {
    position: seamPosition,
    aCutX: round2(aCutX),
    bCutX: round2(bCutX),
    runStart: run[0], runEnd: run[1],
    minClearance: round2(Number.isFinite(nearest) ? nearest : 0),
  };

  const heightFits = paper.availableHeight === null ||
    sign.height <= paper.availableHeight - HEADER_RESERVE;
  const segmentDefs = [
    {
      assembly: 1, physicalSide: 'left',
      physicalRange: [0, seamPosition],
      pieces: [
        { face: 'A', artworkRange: [0, seamPosition] },
        { face: 'B', artworkRange: [bCutX, W] },
      ],
    },
    {
      assembly: 2, physicalSide: 'right',
      physicalRange: [seamPosition, W],
      pieces: [
        { face: 'A', artworkRange: [seamPosition, W] },
        { face: 'B', artworkRange: [0, bCutX] },
      ],
    },
  ];

  const segments = segmentDefs.map(def => {
    const width = round2(def.physicalRange[1] - def.physicalRange[0]);
    const pieces = def.pieces.map(pieceDef => {
      const piece = makePiece(sign, layouts, { ...def, ...pieceDef });
      piece.fitsWidth = piece.width <= availableWidth + EPS;
      piece.fitsHeight = heightFits;
      return piece;
    });
    return {
      assembly: def.assembly, physicalSide: def.physicalSide,
      label: '装配号 ' + def.assembly + ' · ' + SIDE_ZH[def.physicalSide],
      physicalRange: def.physicalRange.map(round2), width, pieces,
    };
  });

  const pieces = segments.flatMap(segment => segment.pieces);
  const facePieces = { A: pieces.filter(piece => piece.face === 'A'), B: pieces.filter(piece => piece.face === 'B') };
  const allFit = pieces.every(piece => piece.fitsWidth);

  const result = {
    ...base,
    ok: true, feasible: true, reason: 'shared-seam',
    seam, runs: runs.map(([start, end]) => ({ start, end, width: round2(end - start) })),
    segments, pieces, facePieces,
    heightFits, allWidthFit: allFit,
    message: '找到两面共同切位：实物坐标 ' + seamPosition + ' mm；A 面图内切在 ' + aCutX +
      ' mm，B 面因正反相对切在图内 ' + bCutX + ' mm。',
  };
  result.diagram = seamDiagramSvg(result);
  return result;
}

// Idiomatic aliases used by the workshop layer and external callers.
export const arrangeSignSplit = planSignSplit;
export const findSharedSeam = planSignSplit;
export const splitSign = planSignSplit;
export const splitPieces = (project, options) => planSignSplit(project, options).pieces;

/* ------------------------------------------------------------------ */
/* Alignment schematic                                                 */
/* ------------------------------------------------------------------ */

const DIAGRAM = { width: 760, height: 232, padL: 78, padR: 18, scaleW: 664 };

export function seamDiagramSvg(result) {
  const W = result.width;
  const k = DIAGRAM.scaleW / W;
  const X = p => round2(DIAGRAM.padL + p * k);
  const barH = 24;
  const rows = { physical: 30, A: 92, B: 154 };
  const parts = [];
  parts.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + DIAGRAM.width + ' ' + DIAGRAM.height +
    '" role="img" aria-label="双面共同切位与装配号对齐示意" data-diagram="seam">');
  parts.push('<rect width="' + DIAGRAM.width + '" height="' + DIAGRAM.height + '" fill="#fffef7"/>');
  const text = (x, y, content, size = 11, fill = '#233a37', extra = '') =>
    '<text x="' + x + '" y="' + y + '" font-size="' + size + '" fill="' + fill +
    '" font-family="system-ui, Noto Sans CJK SC, sans-serif" ' + extra + '>' +
    escapeMarkup(content) + '</text>';

  parts.push(text(6, rows.physical + 16, '实物轴（A 面左缘为 0）', 11.5, '#183e3e', 'font-weight="700"'));
  parts.push(text(6, rows.A + 16, 'A 面图（正面视角）', 11.5, '#183e3e', 'font-weight="700"'));
  parts.push(text(6, rows.B + 16, 'B 面图（背面视角，左右反向）', 11.5, '#183e3e', 'font-weight="700"'));

  const drawBar = (y, fill) =>
    '<rect x="' + X(0) + '" y="' + y + '" width="' + round2(W * k) + '" height="' + barH +
      '" rx="3" fill="' + fill + '" stroke="#385e55" stroke-width=".7"/>';

  // Physical axis with assembly segments.
  parts.push(drawBar(rows.physical, '#e7efe8'));
  if (result.feasible) {
    const s = result.seam.position;
    parts.push('<rect x="' + X(0) + '" y="' + rows.physical + '" width="' + round2(X(s) - X(0)) +
      '" height="' + barH + '" rx="3" fill="#2b6155"/>');
    parts.push('<rect x="' + X(s) + '" y="' + rows.physical + '" width="' + round2(X(W) - X(s)) +
      '" height="' + barH + '" rx="3" fill="#c08a3e"/>');
    if (X(s) - X(0) > 96) parts.push(text(X(0) + 8, rows.physical + 16, '装配 1 · 左段', 11, '#f4f1e4', 'font-weight="700"'));
    if (X(W) - X(s) > 96) parts.push(text(X(s) + 8, rows.physical + 16, '装配 2 · 右段', 11, '#fff7e6', 'font-weight="700"'));
  } else if (result.widthPossible) {
    const win = result.window;
    parts.push('<rect x="' + X(win.start) + '" y="' + rows.physical + '" width="' +
      round2(X(win.end) - X(win.start)) + '" height="' + barH + '" fill="#f3d9c8" stroke="#b0532f" ' +
      'stroke-dasharray="4 2"/>');
    parts.push(text(X(win.start) + 4, rows.physical + 16, '纸宽允许区间', 10, '#8a3b22'));
  } else {
    parts.push('<rect x="' + X(0) + '" y="' + rows.physical + '" width="' + round2(W * k) +
      '" height="' + barH + '" fill="#f6ddd2" stroke="#b0532f"/>');
    parts.push(text(X(0) + 8, rows.physical + 16,
      '纸宽 ' + result.paper.availableWidth + ' mm 不足：两片各需 ≤ 可用宽，至少需要 ' +
      round2(W / 2) + ' mm', 10.5, '#8a3b22', 'font-weight="700"'));
  }

  const drawFaceRow = (face, y) => {
    parts.push(drawBar(y, '#183e3e'));
    if (result.feasible) {
      const s = result.seam.position;
      if (face === 'A') {
        parts.push('<rect x="' + X(0) + '" y="' + y + '" width="' + round2(X(s) - X(0)) +
          '" height="' + barH + '" fill="#7fd1b9" opacity=".30"/>');
        parts.push('<rect x="' + X(s) + '" y="' + y + '" width="' + round2(X(W) - X(s)) +
          '" height="' + barH + '" fill="#e8c37a" opacity=".30"/>');
      } else {
        const b = result.seam.bCutX;
        // B artwork is mirrored: assembly 2 sits on B's left, assembly 1 on B's right.
        parts.push('<rect x="' + X(0) + '" y="' + y + '" width="' + round2(X(b) - X(0)) +
          '" height="' + barH + '" fill="#e8c37a" opacity=".30"/>');
        parts.push('<rect x="' + X(b) + '" y="' + y + '" width="' + round2(X(W) - X(b)) +
          '" height="' + barH + '" fill="#7fd1b9" opacity=".30"/>');
      }
    }
    // Protected element boxes (actual glyph spans).
    for (const box of result.boxes[face]) {
      parts.push('<rect x="' + X(box.x0) + '" y="' + (y + 4) + '" width="' + Math.max(1.2, round2(X(box.x1) - X(box.x0))) +
        '" height="' + (barH - 8) + '" rx="1" fill="#e06a4f" opacity=".55" data-blocker-element="' +
        escapeMarkup(box.key) + '"/>');
    }
    const cutX = face === 'A' ? result.seam?.aCutX : result.seam?.bCutX;
    if (result.feasible) {
      const cx = X(cutX);
      parts.push('<line x1="' + cx + '" y1="' + (y - 7) + '" x2="' + cx + '" y2="' + (y + barH + 7) +
        '" stroke="#c0392b" stroke-width="1.6" stroke-dasharray="5 3" data-seam-line="' + face + '"/>');
      parts.push(text(cx + 4, y - 9, face + ' 切在 x=' + cutX + ' mm', 10.5, '#a5281b', 'font-weight="700"'));
    }
  };
  drawFaceRow('A', rows.A);
  drawFaceRow('B', rows.B);

  if (result.feasible) {
    const sx = X(result.seam.position);
    parts.push('<line x1="' + sx + '" y1="' + (rows.physical - 7) + '" x2="' + sx +
      '" y2="' + (rows.B + barH + 7) + '" stroke="#1d7a4d" stroke-width="1.1" opacity=".55" ' +
      'stroke-dasharray="2 3" data-physical-seam="true"/>');
    parts.push(text(sx + 4, rows.physical - 9, '同一实体切位 s=' + result.seam.position + ' mm', 10.5,
      '#14532d', 'font-weight="700"'));
    parts.push('<rect x="' + DIAGRAM.padL + '" y="206" width="12" height="10" fill="#2b6155"/>');
    parts.push(text(DIAGRAM.padL + 18, 215, '装配 1：A 左片 ↔ B 右片（同一实体左段）', 10.5));
    parts.push('<rect x="392" y="206" width="12" height="10" fill="#c08a3e"/>');
    parts.push(text(410, 215, '装配 2：A 右片 ↔ B 左片（同一实体右段）', 10.5));
  } else {
    parts.push(text(DIAGRAM.padL, 214, '红色块为文字/箭头图元的横向占区；虚线区间为纸张可用宽度允许的切位范围。', 10.5, '#8a3b22'));
  }
  parts.push('</svg>');
  return parts.join('');
}

/* ------------------------------------------------------------------ */
/* Printable HTML sheet                                                */
/* ------------------------------------------------------------------ */

function blockerTable(result) {
  const rows = result.blockers.map(item => '<tr>' +
    '<td>' + escapeMarkup(item.face + ' 面') + '</td>' +
    '<td>' + escapeMarkup(item.rowId) + '</td>' +
    '<td>' + escapeMarkup(item.kindLabel) + '</td>' +
    '<td>' + escapeMarkup(item.text) + '</td>' +
    '<td>' + item.artworkRange[0] + '–' + item.artworkRange[1] + '</td>' +
    '<td>' + item.blocksWindow[0] + '–' + item.blocksWindow[1] + '</td></tr>').join('');
  return '<table><thead><tr><th>面</th><th>指示行</th><th>图元</th><th>实际文字/箭头</th>' +
    '<th>图内横向范围 mm</th><th>在实物坐标挡住的区间 mm</th></tr></thead><tbody>' +
    rows + '</tbody></table>';
}

function pairingTable(result) {
  return '<table><thead><tr><th>装配号</th><th>实物侧</th><th>段宽 mm</th>' +
    '<th>A 面片（图内 x 范围）</th><th>B 面片（图内 x 范围）</th><th>片尺寸 mm</th></tr></thead><tbody>' +
    result.segments.map(segment => {
      const a = segment.pieces.find(piece => piece.face === 'A');
      const b = segment.pieces.find(piece => piece.face === 'B');
      return '<tr><td><strong>装配 ' + segment.assembly + '</strong></td>' +
        '<td>' + escapeMarkup(segment.label) + '</td><td>' + segment.width + '</td>' +
        '<td>' + a.artworkRange[0] + '–' + a.artworkRange[1] + '（切边 x=' + a.cutX + '）</td>' +
        '<td>' + b.artworkRange[0] + '–' + b.artworkRange[1] + '（切边 x=' + b.cutX + '）</td>' +
        '<td>' + a.width + ' × ' + result.height + '</td></tr>';
    }).join('') + '</tbody></table>';
}

export function splitSheet(result, revision = 0) {
  const title = escapeMarkup(result.project) + ' · 长牌双面拼切校样';
  const paperLine = result.paper.format
    ? escapeMarkup(result.paper.label) + ' · 每边留白 ' + result.paper.offset + ' mm · 可用宽 ' +
      result.paper.availableWidth + ' mm'
    : escapeMarkup(result.paper.label) + ' · 可用宽 ' + result.paper.availableWidth + ' mm';
  const pageStyles = result.feasible
    ? result.pieces.map((piece, index) =>
      '@page piece-' + index + ' { size: ' + piece.width + 'mm ' + piece.height + 'mm; margin: 0; }' +
      '.piece-page-' + index + ' { page: piece-' + index + '; width: ' + piece.width + 'mm; height: ' +
        piece.height + 'mm; }').join('')
    : result.fullFaces.map((face, index) =>
      '@page full-' + index + ' { size: ' + result.width + 'mm ' + result.height + 'mm; margin: 0; }' +
      '.full-page-' + index + ' { page: full-' + index + '; width: ' + result.width + 'mm; height: ' +
        result.height + 'mm; }').join('');

  const failureDetail = !result.feasible && result.widthPossible
    ? '<h2>挡线的实际图元</h2>' +
      '<p>下表逐一枚举与纸张允许切位区间相交的文字/箭头图元（含面、指示行、图元种类与实际内容）；' +
      '在现有版面与纸宽下，不存在两侧都不割开图元的共同切位。</p>' +
      blockerTable(result)
    : !result.feasible
      ? '<table><thead><tr><th>牌宽 mm</th><th>纸张可用宽 mm</th><th>两片所需最小可用宽 mm</th></tr></thead>' +
        '<tbody><tr><td>' + result.width + '</td><td>' + result.paper.availableWidth + '</td><td>' +
        round2(result.width / 2) + '</td></tr></tbody></table>'
      : '';
  const summaryBody = result.feasible ? [
    '<p class="verdict ok">共同切位：实物坐标 <strong>s = ' + result.seam.position +
      ' mm</strong>（自 A 面左缘量起）；A 面切在图内 x=' + result.seam.aCutX +
      ' mm，B 面切在图内 x=' + result.seam.bCutX + ' mm。接缝距最近文字/箭头图元约 ' +
      result.seam.minClearance + ' mm。</p>',
    '<p>每面按 1∶1 输出两片，共四片；同装配号的 A/B 片贴到实物同一侧段，拼接缝与实体位置一致。' +
      'B 面按背面观看方向成图，左右与 A 面相反，出片时请勿镜像旋转。</p>',
    pairingTable(result),
    '<div class="diagram">' + result.diagram + '</div>',
    '<p class="hint">打印设置选 100% 比例、关闭“适应页面”；每个片页页面尺寸即该片毫米尺寸。' +
      '可先用下方 50 mm 标尺校正打印机。</p>',
    '<div class="ruler" aria-label="50 毫米标尺">50 mm</div>',
  ].join('') : [
    '<p class="verdict bad">未找到两面共同切位。</p>',
    '<p>' + escapeMarkup(result.message) + '</p>',
    failureDetail,
    '<div class="diagram">' + result.diagram + '</div>',
    '<p class="hint">整面校样（已保留 A/B 两面完整图，后两页，1∶1）：可改宽纸张、缩短印字或调整版面后重算。</p>',
  ].join('');

  const pages = result.feasible
    ? result.pieces.map((piece, index) =>
      '<section class="piece-page piece-page-' + index + '" data-piece-page="' + escapeMarkup(piece.id) + '">' +
      piece.svg + '</section>').join('')
    : result.fullFaces.map((face, index) =>
      '<section class="full-page full-page-' + index + '" data-full-face="' + face.side + '">' +
      face.svg + '</section>').join('');

  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + title + '</title><style>' +
    '@page { size: A4 portrait; margin: 13mm; }' + pageStyles +
    'body{margin:0;color:#183e3e;font:12pt system-ui, Noto Sans CJK SC, sans-serif}' +
    '.summary{max-width:170mm;margin:0 auto}' +
    'h1{font-size:19pt;margin:0 0 3mm}h2{font-size:13pt;margin:6mm 0 2mm}' +
    'p{margin:2mm 0;line-height:1.55}' +
    '.verdict{padding:3mm 4mm;border-radius:2mm;font-size:12pt}' +
    '.verdict.ok{background:#dcefe4;border:1px solid #7fb39a}' +
    '.verdict.bad{background:#f6ddd2;border:1px solid #cf8a6c}' +
    'table{border-collapse:collapse;width:100%;margin:3mm 0;font-size:9.5pt}' +
    'th,td{border:1px solid #b9ccc6;padding:1.6mm 2.2mm;text-align:left;vertical-align:top}' +
    'th{background:#edf2e9}' +
    '.diagram{margin:4mm 0;border:1px solid #c8d6cf;border-radius:3mm;overflow:hidden}' +
    '.diagram svg{display:block;width:100%;height:auto}' +
    '.ruler{box-sizing:border-box;width:50mm;height:4mm;border:1px solid #183e3e;margin:3mm 0}' +
    '.hint{color:#526661;font-size:9.5pt}' +
    '.piece-page,.full-page{margin:0;padding:0;break-after:page;overflow:hidden}' +
    '.piece-page:last-child,.full-page:last-child{break-after:auto}' +
    '.piece-page svg,.full-page svg{display:block}' +
    '@media screen{body{background:#e6ebe5;padding:8mm 0}' +
    '.summary{background:#f9f8f1;padding:8mm;border-radius:4mm;box-shadow:0 6px 30px #19363133}' +
    '.piece-page,.full-page{margin:6mm auto;background:#fff;box-shadow:0 4px 22px #19363144}}' +
    '@media print{.summary{break-after:page}.diagram{break-inside:avoid}}' +
    '</style><body><section class="summary">' +
    '<h1>' + title + (revision ? ' · R' + revision : '') + '</h1>' +
    '<p>' + escapeMarkup(result.signId) + ' · ' + escapeMarkup(result.station) +
    ' · 整面 ' + result.width + ' × ' + result.height + ' mm · ' + paperLine +
    (result.clearance ? ' · 避让余量 ' + result.clearance + ' mm' : '') + '</p>' +
    '<h2>拼切方案</h2>' + summaryBody + '</section>' + pages + '</body></html>';
}
