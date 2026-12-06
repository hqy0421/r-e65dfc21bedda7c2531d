import {
  api, button, card, download, flex, label, menu, note, pane, renderSvg, statement, table, tag, textInput,
} from './workshop.js';

function rangeText(range) {
  return range[0] + '–' + range[1] + ' mm';
}

export function showSplit(dialog, context) {
  const points = new Map(context.project.points.map(point => [point.id, point]));
  const widest = context.project.signs.reduce((longest, sign) => sign.width > longest.width ? sign : longest,
    context.project.signs[0]);

  const signMenu = menu(context.project.signs.map(sign => [
    sign.id, sign.id + ' · ' + (points.get(sign.point)?.zh ?? sign.point) + ' · ' + sign.width + '×' + sign.height + ' mm',
  ]), widest.id);
  const paper = menu([['a4', 'A4'], ['a3', 'A3'], ['a2', 'A2'], ['a1', 'A1'], ['a0', 'A0']], 'a4');
  const orientation = menu([['landscape', '横向（长边为宽）'], ['portrait', '竖向']], 'landscape');
  const offset = textInput(10, 'number', { min: 4, max: 45, step: '1', required: true, 'aria-label': '纸张每边留白毫米' });
  const clearance = textInput(0, 'number', { min: 0, max: 30, step: '0.5', 'aria-label': '接缝避让余量毫米' });
  const availableWidth = textInput('', 'number', { min: 20, max: 2000, step: '1',
    placeholder: '留空则按用纸计算', 'aria-label': '直接指定纸张可用宽度毫米' });
  const run = button('寻找两面共同切位', () => {}, 'primary');
  run.type = 'submit';
  const save = button('下载拼切校样 HTML', write);
  save.disabled = true;
  const status = tag('p', null, { role: 'status' });
  const host = tag('div');
  const form = tag('form');
  form.append(flex(
    label('长牌（按牌号）', signMenu),
    label('车间用纸', paper),
    label('方向', orientation),
    label('每边留白 mm', offset),
    label('避让余量 mm', clearance),
    label('自定义可用宽 mm', availableWidth),
    run, save,
  ));
  pane(dialog, '长牌双面拼切',
    '按纸张可用宽度，为 A/B 两面找同一个实体切位：接缝不得割开任何文字或箭头；每面按 1∶1 输出两片，' +
    '背面装配号与正面配对到实物同一侧。若无共同切位，列出挡线的实际图元并保留整面校样。');
  dialog.append(status, form, host);

  let result = null;
  let sequence = 0;

  function model() {
    const value = {
      id: signMenu.value, format: paper.value, orientation: orientation.value,
      offset: offset.valueAsNumber, clearance: clearance.valueAsNumber,
    };
    const custom = availableWidth.valueAsNumber;
    if (Number.isFinite(custom) && custom > 0) value.availableWidth = custom;
    return value;
  }

  function markStale() {
    sequence++;
    save.disabled = true;
    note(status, result ? '参数已修改，请重新寻找切位。' : '');
  }

  for (const control of [signMenu, paper, orientation, offset, clearance, availableWidth]) {
    control.addEventListener('input', markStale);
    control.addEventListener('change', markStale);
  }

  function pieceCard(piece) {
    const figure = tag('figure', { class: 'split-piece' });
    const caption = tag('figcaption');
    caption.append(tag('strong', piece.id), document.createTextNode(' · 装配号 ' + piece.assembly +
      ' · ' + (piece.face === 'A' ? 'A 面（正面）' : 'B 面（背面）') + ' · ' + piece.sideLabel));
    caption.append(tag('span', '图内范围 ' + rangeText(piece.artworkRange) + ' · 片尺寸 ' +
      piece.width + '×' + piece.height + ' mm · 切边 x=' + piece.cutX));
    const art = tag('div', { class: 'split-piece-art' });
    renderSvg(art, piece.svg);
    const downloadSvg = button('下载该片 1∶1 SVG', () => {
      download(new Blob([piece.svg], { type: 'image/svg+xml;charset=utf-8' }), piece.fileName);
    });
    figure.append(caption, art, downloadSvg);
    return figure;
  }

  function render(value) {
    result = value;
    host.replaceChildren();
    note(status, value.message, !value.feasible);
    host.append(flex(
      statement('结论', value.feasible ? '两面有共同切位' : '无共同切位'),
      statement('共同切位 s mm', value.seam ? String(value.seam.position) : '—'),
      statement('A 面切位 x', value.seam ? String(value.seam.aCutX) : '—'),
      statement('B 面图内切位 x', value.seam ? String(value.seam.bCutX) : '—'),
      statement('最近图元避让 mm', value.seam ? String(value.seam.minClearance) : '—'),
    ));

    const diagramCard = card();
    diagramCard.append(tag('h3', '同一实体位置对齐示意'));
    const diagramHost = tag('div', { class: 'split-diagram' });
    renderSvg(diagramHost, value.diagram);
    diagramCard.append(diagramHost);
    host.append(diagramCard);

    if (value.feasible) {
      host.append(tag('h3', '装配号配对（同号 = 实物同一侧段）'));
      host.append(table(['装配号', '实物侧', '段宽 mm', 'A 面片图内范围', 'B 面片图内范围', '片尺寸 mm'],
        value.segments.map(segment => {
          const a = segment.pieces.find(piece => piece.face === 'A');
          const b = segment.pieces.find(piece => piece.face === 'B');
          return ['装配 ' + segment.assembly, segment.label, String(segment.width),
            rangeText(a.artworkRange) + '（切边 ' + a.cutX + '）',
            rangeText(b.artworkRange) + '（切边 ' + b.cutX + '）',
            a.width + ' × ' + value.height];
        })));
      const pieces = tag('div', { class: 'split-pieces' });
      for (const piece of value.pieces) pieces.append(pieceCard(piece));
      host.append(pieces);
      if (!value.allWidthFit) {
        note(status, '注意：有片宽超过当前纸张可用宽度，请改用更大纸张或减小留白。', true);
      }
    } else {
      host.append(tag('h3', '挡线的实际图元'));
      if (value.blockers.length) {
        host.append(table(['面', '指示行', '图元', '实际文字/箭头', '图内横向范围 mm', '实物坐标挡住区间 mm'],
          value.blockers.map(item => [item.face + ' 面', item.rowId, item.kindLabel, item.text,
            rangeText(item.artworkRange), rangeText(item.blocksWindow)])));
      } else {
        host.append(tag('p', value.message, { class: 'workshop-empty' }));
      }
      const proofs = card();
      proofs.append(tag('h3', '整面校样（已保留，1∶1）'));
      const proofHost = tag('div', { class: 'split-full-proofs' });
      for (const face of value.fullFaces) {
        const figure = tag('figure', { class: 'split-full-proof' });
        figure.append(tag('figcaption', value.signId + ' / ' + face.side + ' 面整面校样 · ' +
          value.width + ' × ' + value.height + ' mm'));
        const art = tag('div');
        renderSvg(art, face.svg);
        figure.append(art);
        proofHost.append(figure);
      }
      proofs.append(proofHost);
      host.append(proofs);
    }
    save.disabled = false;
  }

  async function write() {
    if (!result || save.disabled) return;
    const ticket = sequence;
    try {
      const blob = await api('/api/split/file', 'POST', { project: context.project, split: model() }, 'blob');
      if (ticket === sequence && status.isConnected && dialog.open) {
        download(blob, 'signsplit-split-sheet.html');
      }
    } catch (error) {
      if (ticket === sequence) note(status, error.message, true);
    }
  }
  save.addEventListener('click', write);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const ticket = ++sequence;
    run.disabled = true;
    try {
      const value = await api('/api/split', 'POST', { project: context.project, split: model() });
      if (ticket !== sequence || !status.isConnected || !dialog.open) return;
      render(value);
    } catch (error) {
      if (ticket === sequence) {
        note(status, error.message, true);
        host.replaceChildren();
        save.disabled = true;
      }
    } finally {
      run.disabled = false;
    }
  });
}
