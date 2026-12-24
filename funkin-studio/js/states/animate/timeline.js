/* ============================================================
   states/animate/timeline.js — タイムライン（canvas 1 枚で描く）
   ------------------------------------------------------------
     1 段目: フレーム番号（ドラッグで再生位置を動かす）
     2 段目: フレームラベル（ドラッグで移動、右端で長さ変更、ダブルタップで追加）
     3 段目〜: レイヤー（左: 表示 / ロック / 名前、右: キーフレーム）
   操作の結果は host（editor.js）に任せる。ここは描くことと、指やマウスの位置を解釈するだけ。
   ============================================================ */
import { T } from "./lang.js";

const NAME_W = 150,
  CELL = 14,
  RULER = 20,
  LABEL = 22,
  ROW = 24,
  TOP = RULER + LABEL;

export function createTimeline(canvas, host) {
  const g = canvas.getContext("2d");
  let scrollX = 0,
    scrollY = 0,
    drag = null,
    lastTap = { t: 0, x: 0, y: 0 };

  const nameW = () => Math.min(NAME_W, canvas.clientWidth * 0.36);
  const xOf = (frame) => nameW() + frame * CELL - scrollX;
  const frameAt = (x) => Math.max(0, Math.floor((x - nameW() + scrollX) / CELL));
  const rowAt = (y) => Math.floor((y - TOP + scrollY) / ROW);

  function clampScroll() {
    const doc = host.doc();
    if (!doc) return;
    const maxX = Math.max(0, (doc.length(host.symbol()) + 40) * CELL - (canvas.clientWidth - nameW()));
    const maxY = Math.max(0, doc.layers(host.symbol()).length * ROW - (canvas.clientHeight - TOP));
    scrollX = Math.max(0, Math.min(maxX, scrollX));
    scrollY = Math.max(0, Math.min(maxY, scrollY));
  }

  function draw() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      d = window.devicePixelRatio || 1;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * d) || canvas.height !== Math.round(h * d)) {
      canvas.width = Math.round(w * d);
      canvas.height = Math.round(h * d);
    }
    g.setTransform(d, 0, 0, d, 0, 0);
    g.fillStyle = "#1d1f24";
    g.fillRect(0, 0, w, h);
    const doc = host.doc();
    if (!doc) return;
    clampScroll();
    const sym = host.symbol(),
      layers = doc.layers(sym),
      len = doc.length(sym),
      nw = nameW(),
      first = Math.floor(scrollX / CELL),
      last = first + Math.ceil((w - nw) / CELL) + 1;
    g.font = "11px ui-monospace, monospace";
    g.textBaseline = "middle";

    // ---- レイヤー行 ----
    g.save();
    g.beginPath();
    g.rect(0, TOP, w, h - TOP);
    g.clip();
    layers.forEach((layer, i) => {
      const y = TOP + i * ROW - scrollY;
      if (y > h || y + ROW < TOP) return;
      const selected = i === host.layer();
      g.fillStyle = selected ? "#2f3b52" : i % 2 ? "#23262c" : "#20232a";
      g.fillRect(0, y, w, ROW - 1);
      for (let f = first - (first % 5) + 4; f <= last; f += 5) {
        g.fillStyle = "#ffffff0d";
        g.fillRect(xOf(f), y, CELL, ROW - 1);
      }
      for (const key of doc.frames(layer)) {
        const a = doc.start(key),
          b = doc.end(key);
        if (b < first || a > last) continue;
        const filled = doc.elements(key).length > 0;
        const x = xOf(a),
          wpx = (b - a) * CELL - 1;
        g.fillStyle = filled ? "#7d8799" : "#3a3f4a";
        g.fillRect(x, y + 2, wpx, ROW - 5);
        g.beginPath();
        g.arc(x + CELL / 2, y + ROW / 2, 3.5, 0, Math.PI * 2);
        if (filled) {
          g.fillStyle = "#101114";
          g.fill();
        } else {
          g.strokeStyle = "#c8ccd4";
          g.stroke();
        }
        if (host.isSelectedKey(key)) {
          g.strokeStyle = "#ffd93d";
          g.lineWidth = 2;
          g.strokeRect(x + 1, y + 3, wpx - 2, ROW - 7);
          g.lineWidth = 1;
        }
      }
    });
    g.restore();

    // ---- ルーラーとラベル ----
    g.fillStyle = "#2a2d34";
    g.fillRect(0, 0, w, TOP);
    for (let f = first; f <= last; f++) {
      g.fillStyle = "#666c78";
      g.fillRect(xOf(f), f % 5 === 0 ? 10 : 15, 1, f % 5 === 0 ? 10 : 5);
      if (f % 5 === 0) {
        g.fillStyle = "#c8ccd4";
        g.fillText(String(f), xOf(f) + 2, 7);
      }
    }
    for (const l of doc.labels(sym)) {
      const x = xOf(l.start),
        wpx = l.dur * CELL - 2;
      if (x + wpx < nw || x > w) continue;
      g.save();
      g.beginPath();
      g.rect(x, RULER + 2, wpx, LABEL - 4);
      g.fillStyle = host.isSelectedKey(l.key) ? "#c98a12" : "#8a5a9e";
      g.fill();
      g.clip();
      g.fillStyle = "#fff";
      g.fillText(l.name, x + 4, RULER + LABEL / 2);
      g.fillStyle = "#ffffff66";
      g.fillRect(x + wpx - 4, RULER + 4, 2, LABEL - 8);
      g.restore();
    }
    // タイムラインの終端
    g.fillStyle = "#ff6b6b88";
    g.fillRect(xOf(len), 0, 1, h);

    // ---- 左の名前欄 ----
    g.save();
    g.beginPath();
    g.rect(0, TOP, nw, h - TOP);
    g.clip();
    layers.forEach((layer, i) => {
      const y = TOP + i * ROW - scrollY;
      g.fillStyle = i === host.layer() ? "#3b4b6b" : "#282b33";
      g.fillRect(0, y, nw - 1, ROW - 1);
      g.fillStyle = "#e8eaf0";
      g.fillText(host.isHidden(layer) ? "✕" : "👁", 4, y + ROW / 2);
      g.fillText(host.isLocked(layer) ? "🔒" : "·", 24, y + ROW / 2);
      const kind = doc.layerKind(layer);
      const mark = kind === "mask" ? "◧ " : kind === "folder" ? "📂 " : doc.clippedBy(layer) ? "└ " : "";
      g.fillText(mark + doc.layerName(layer), 44, y + ROW / 2);
    });
    g.restore();
    g.fillStyle = "#282b33";
    g.fillRect(0, 0, nw - 1, TOP);
    g.fillStyle = "#c8ccd4";
    g.fillText(T("フレーム"), 6, RULER / 2);
    g.fillText(T("ラベル"), 6, RULER + LABEL / 2);

    // ---- 再生ヘッド ----
    const px = xOf(host.frame());
    if (px >= nw - CELL) {
      g.fillStyle = "#ff4d6d";
      g.fillRect(Math.max(nw, px), 0, Math.max(0, px + CELL - Math.max(nw, px)), 4);
      if (px + CELL / 2 >= nw) g.fillRect(px + CELL / 2, 0, 1, h);
    }
  }

  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  canvas.addEventListener("pointerdown", (e) => {
    const doc = host.doc();
    if (!doc) return;
    canvas.setPointerCapture(e.pointerId);
    const p = point(e),
      sym = host.symbol(),
      frame = frameAt(p.x);
    const now = performance.now(),
      double = now - lastTap.t < 350 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 12;
    lastTap = { t: double ? 0 : now, x: p.x, y: p.y };
    drag = { start: p, sx: scrollX, sy: scrollY, frame, type: "pan", moved: false };

    if (p.y < RULER) {
      drag.type = "scrub";
      host.setFrame(frame);
    } else if (p.y < TOP) {
      const label = doc.labels(sym).find((l) => l.start <= frame && frame < l.start + l.dur);
      if (label && p.x >= nameW()) {
        const right = xOf(label.start + label.dur);
        drag.type = p.x > right - 10 ? "labelSize" : "labelMove";
        drag.label = label;
        drag.offset = frame - label.start;
        host.selectKey(label.li, label.key, label.start);
        if (double) host.renameLabel();
      } else if (double && p.x >= nameW()) host.addLabel(frame);
    } else {
      const i = rowAt(p.y),
        layer = doc.layers(sym)[i];
      if (!layer) return;
      if (p.x < nameW()) {
        if (p.x < 20) host.toggleHidden(layer);
        else if (p.x < 40) host.toggleLocked(layer);
        else {
          host.selectLayer(i);
          if (double) host.renameLayer();
        }
      } else {
        const key = doc.keyAt(layer, frame);
        const wasSelected = key && host.isSelectedKey(key);
        const locked = host.isLocked(layer);
        if (key && !locked && frame === doc.start(key) && doc.start(key) > 0 && wasSelected) drag.type = "boundary";
        else if (key && !locked && wasSelected) drag.type = "keyMove";
        else if (key && !locked && frame === doc.end(key) - 1 && doc.end(key) === doc.layerLength(layer)) drag.type = "tail";
        drag.layer = layer;
        drag.row = i;
        drag.key = key;
        drag.offset = key ? frame - doc.start(key) : 0;
        host.selectKey(i, key, frame);
      }
    }
    draw();
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const p = point(e),
      frame = frameAt(p.x);
    if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 6) return;
    drag.moved = true;
    if (drag.type === "scrub") host.setFrame(frame);
    else if (drag.type === "pan") {
      scrollX = drag.sx - (p.x - drag.start.x);
      scrollY = drag.sy - (p.y - drag.start.y);
    } else {
      drag.to = frame;
      drag.toRow = rowAt(p.y);
    }
    draw();
    // ドラッグ先の目印
    if (drag.to !== undefined) {
      const d = window.devicePixelRatio || 1;
      g.setTransform(d, 0, 0, d, 0, 0);
      const x = xOf(drag.type === "labelMove" || drag.type === "keyMove" ? Math.max(0, drag.to - drag.offset) : drag.type === "boundary" ? drag.to : drag.to + 1);
      g.fillStyle = "#ffd93d";
      g.fillRect(x, 0, 2, canvas.clientHeight);
    }
  });

  const finish = () => {
    const d = drag;
    drag = null;
    if (!d || !d.moved || d.to === undefined) return draw();
    if (d.type === "labelMove") host.setLabelRange(d.label, Math.max(0, d.to - d.offset), d.label.dur);
    else if (d.type === "labelSize") host.setLabelRange(d.label, d.label.start, d.to - d.label.start + 1);
    else if (d.type === "keyMove") host.moveKey(d.layer, d.key, d.toRow, Math.max(0, d.to - d.offset));
    else if (d.type === "boundary") host.moveBoundary(d.layer, d.key, d.to);
    else if (d.type === "tail") host.setDuration(d.layer, d.key, d.to - host.doc().start(d.key) + 1);
    draw();
  };
  canvas.addEventListener("pointerup", finish);
  canvas.addEventListener("pointercancel", () => {
    drag = null;
    draw();
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (e.shiftKey) scrollX += e.deltaY || e.deltaX;
      else {
        scrollX += e.deltaX;
        scrollY += e.deltaY;
      }
      draw();
    },
    { passive: false },
  );

  return {
    draw,
    /** 再生ヘッドが見える位置までスクロールする */
    reveal(frame, row) {
      const view = canvas.clientWidth - nameW();
      if (frame * CELL < scrollX) scrollX = frame * CELL;
      else if ((frame + 1) * CELL > scrollX + view) scrollX = (frame + 1) * CELL - view;
      if (row !== undefined) {
        const vh = canvas.clientHeight - TOP;
        if (row * ROW < scrollY) scrollY = row * ROW;
        else if ((row + 1) * ROW > scrollY + vh) scrollY = (row + 1) * ROW - vh;
      }
    },
    /** 画面座標（clientX/Y）→ { row, frame }。タイムラインの外なら null（ドラッグ配置に使う） */
    hit(clientX, clientY) {
      const r = canvas.getBoundingClientRect();
      const x = clientX - r.left,
        y = clientY - r.top;
      if (x < 0 || y < TOP || x > r.width || y > r.height) return null;
      return { row: rowAt(y), frame: x < nameW() ? host.frame() : frameAt(x) };
    },
  };
}
