/* ============================================================
   states/animate/editor.js — Animate Editor（AnimateAtlas）本体
   ------------------------------------------------------------
   役割分担:
     doc.js      … Animation.json の中身を書き換える（短い形式 / 長い形式）
     timeline.js … タイムラインを描いて、操作を受け取る
     partsIO.js  … パーツの ZIP / PNG 書き出しと復元
     このファイル … 読み込み・保存、ステージの表示と変形、ライブラリ、プロパティ
   描画はプレイテストと同じ stage/atlas.js（マスク・色効果・ブレンド対応）を使う。

   変更は必ず edit(() => …) の中で行う（Undo の記録・未保存印・再描画をまとめて行う）。
   ============================================================ */
import { writeZip } from "../chart/zip.js";
import { AnimateAtlas, drawOps, opsBox } from "../stage/atlas.js";
import { AnimDoc } from "./doc.js";
import { createTimeline } from "./timeline.js";
import { T } from "./lang.js";
import { allSprites, canvasBlob, exportPartsZip, findSprite, restorePartsZip, saveDirect, spriteCanvas } from "./partsIO.js";

const IDENT = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const invert = (m) => {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-9;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
};
const apply = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const around = (p, op) => mul(mul([1, 0, 0, 1, p.x, p.y], op), [1, 0, 0, 1, -p.x, -p.y]);
const clone = (v) => JSON.parse(JSON.stringify(v));
const RAD = Math.PI / 180;

/** 行列 ⇔ 「位置・倍率・回転・傾き」 */
function decompose(m) {
  const [a, b, c, d, x, y] = m;
  const flipped = a * d - b * c < 0;
  const sx = Math.hypot(a, b),
    rot = Math.atan2(b, a),
    sy = Math.hypot(c, d) * (flipped ? -1 : 1),
    skew = (flipped ? Math.atan2(c, -d) : Math.atan2(-c, d)) - rot;
  return { x, y, sx, sy, rot: rot / RAD, skew: Math.atan2(Math.sin(skew), Math.cos(skew)) / RAD };
}
const compose = ({ x, y, sx, sy, rot, skew }) => [sx * Math.cos(rot * RAD), sx * Math.sin(rot * RAD), -sy * Math.sin((rot + skew) * RAD), sy * Math.cos((rot + skew) * RAD), x, y];

/** @param state AnimateEditorState */
export function mountAnimateEditor(state) {
  const root = state.root;
  const $ = (id) => root.querySelector("#" + id);
  const part = (name) => root.querySelector(`[data-part="${name}"]`);
  const cv = $("anStage"),
    ctx = cv.getContext("2d");

  let doc = null,
    atlas = null,
    pages = [], // [{ image, json, map, blob: PNG }]
    symbol = "",
    frame = 0,
    layerIndex = 0,
    selKey = null, // 選択中のキーフレーム
    selEl = null, // 選択中の要素
    stack = [], // 「親へ戻る」用
    libTab = "symbols",
    libSel = null,
    checked = new Set(),
    clipEl = null,
    clipKey = null,
    view = { x: 0, y: 0, z: 1 },
    playing = false,
    raf = 0,
    drag = null;
  const pointers = new Map();
  const hidden = new WeakSet(),
    locked = new WeakSet();
  const undoStack = [],
    redoStack = [];
  const LIMIT = 60;

  const status = (text) => ($("status").textContent = text);
  const opt = (name) => root.querySelector(`[data-opt="${name}"]`)?.checked;

  // ============================================================
  // Undo / Redo
  // ============================================================
  const snapshot = () => ({ json: JSON.stringify(doc.data), pages, symbol, frame, layerIndex });
  const historyButtons = () => state.active && state.app.hud.setHistory(undoStack.length > 0, redoStack.length > 0);
  function commit(before) {
    undoStack.push(before);
    if (undoStack.length > LIMIT) undoStack.shift();
    redoStack.length = 0;
    state.app.unsaved.mark();
    historyButtons();
  }
  /** データを書き換える操作はすべてここを通す */
  function edit(fn) {
    if (!doc) return;
    stop();
    const before = snapshot();
    let result;
    try {
      result = fn();
    } catch (e) {
      restore(before);
      status("⚠ " + T(e.message));
      return;
    }
    if (JSON.stringify(doc.data) !== before.json || pages !== before.pages) commit(before);
    refresh();
    return result;
  }
  function restore(s) {
    // レイヤーの表示 / ロックは、同じ並びのレイヤーへ引き継ぐ
    const flags = doc ? doc.layers(symbol).map((l) => [hidden.has(l), locked.has(l)]) : [];
    doc = new AnimDoc(JSON.parse(s.json));
    pages = s.pages;
    buildAtlas();
    symbol = s.symbol && doc.symbol(s.symbol) ? s.symbol : "";
    stack = stack.filter((x) => !x.symbol || doc.symbol(x.symbol));
    frame = s.frame;
    layerIndex = s.layerIndex;
    selKey = selEl = null;
    doc.layers(symbol).forEach((l, i) => {
      if (flags[i]?.[0]) hidden.add(l);
      if (flags[i]?.[1]) locked.add(l);
    });
  }
  function step(redo) {
    const from = redo ? redoStack : undoStack,
      to = redo ? undoStack : redoStack;
    if (!doc || !from.length) return;
    stop();
    to.push(snapshot());
    restore(from.pop());
    state.app.unsaved.mark();
    historyButtons();
    refresh();
    status(T(redo ? "やり直しました。" : "元に戻しました。"));
  }

  // ============================================================
  // 描画用のアトラス
  // ============================================================
  function buildAtlas() {
    atlas = new AnimateAtlas(doc.data, pages.map((p) => ({ json: p.json, image: p.image })));
  }
  /** 編集中のデータを一時シンボルとして atlas に渡し、描画命令の列にする */
  function trace(layers, at) {
    const ops = [];
    const emit = (op) => ops.push(op);
    atlas._symMap = null; // シンボルの増減・改名に追従する
    if (doc.legacy) atlas._legacy({ LAYERS: layers }, at, IDENT, null, null, 0, emit, { swf: false });
    else {
      atlas._symbol("");
      atlas._symMap.set("\u0000view", { TL: { L: layers } });
      atlas._modern("\u0000view", at, IDENT, null, null, 0, emit, { swf: false });
    }
    return ops;
  }
  const visibleOps = (at) =>
    trace(
      doc.layers(symbol).filter((l) => !hidden.has(l) || doc.layerKind(l) === "mask"),
      at,
    );
  /** 要素 1 つ分の描画命令。elapsed = キーフレーム開始からのコマ数。matrix を指定すると置き換える */
  function elementOps(e, elapsed, matrix) {
    const copy = clone(e);
    if (matrix) doc.setMatrix(copy, matrix);
    const key = doc.blankFrame(0, elapsed + 1);
    key[doc.K.E] = [copy];
    return trace([{ [doc.K.FR]: [key] }], elapsed);
  }
  const boxOf = (ops) => {
    const b = opsBox(ops);
    return b ? { x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 } : null;
  };
  /** 要素の「ローカル座標での枠」（行列をかける前） */
  const localBox = (e, elapsed) => boxOf(elementOps(e, elapsed, IDENT)) || { x: -20, y: -20, w: 40, h: 40 };

  // ============================================================
  // ステージ
  // ============================================================
  const dpr = () => window.devicePixelRatio || 1;
  const viewMatrix = () => [view.z, 0, 0, view.z, view.x, view.y];
  const toWorld = (p) => apply(invert(viewMatrix()), p.x, p.y);
  const stagePoint = (e) => {
    const r = cv.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function fit() {
    if (!doc || !cv.clientWidth) return;
    const total = doc.length(symbol),
      stride = Math.max(1, Math.ceil(total / 60));
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (let f = 0; f < total; f += stride) {
      const b = opsBox(visibleOps(f));
      if (!b) continue;
      x0 = Math.min(x0, b.x0);
      y0 = Math.min(y0, b.y0);
      x1 = Math.max(x1, b.x1);
      y1 = Math.max(y1, b.y1);
    }
    if (!Number.isFinite(x0)) (x0 = -200), (y0 = -200), (x1 = 200), (y1 = 200);
    view.z = Math.min(4, (cv.clientWidth * 0.85) / Math.max(1, x1 - x0), (cv.clientHeight * 0.85) / Math.max(1, y1 - y0));
    view.x = cv.clientWidth / 2 - ((x0 + x1) / 2) * view.z;
    view.y = cv.clientHeight / 2 - ((y0 + y1) / 2) * view.z;
    drawStage();
  }

  /** 選択中の要素の { key, elapsed, box, m } 。今のフレームに無ければ null */
  function selection() {
    if (!doc || !selEl) return null;
    for (const [li, layer] of doc.layers(symbol).entries()) {
      const key = doc.keyAt(layer, frame);
      if (key && doc.elements(key).includes(selEl)) {
        if (hidden.has(layer)) return null;
        const elapsed = frame - doc.start(key);
        return { li, layer, key, elapsed, m: doc.matrix(selEl), box: localBox(selEl, elapsed) };
      }
    }
    return null;
  }

  /** 変形ハンドルの位置（ステージの画面座標）。local はハンドルの位置、anchor は固定する点（どちらもローカル座標） */
  function handles(s) {
    const { x, y, w, h } = s.box;
    const m = mul(viewMatrix(), s.m);
    const at = (fx, fy) => ({ x: x + w * fx, y: y + h * fy });
    const make = (type, fx, fy, ax, ay) => {
      const local = at(fx, fy);
      return { type, local, anchor: at(ax, ay), screen: apply(m, local.x, local.y) };
    };
    const list = [
      make("scale", 0, 0, 1, 1),
      make("scale", 1, 0, 0, 1),
      make("scale", 1, 1, 0, 0),
      make("scale", 0, 1, 1, 0),
      make("scaleX", 1, 0.5, 0, 0.5),
      make("scaleX", 0, 0.5, 1, 0.5),
      make("scaleY", 0.5, 1, 0.5, 0),
      make("scaleY", 0.5, 0, 0.5, 1),
      make("skewX", 0.25, 0, 0.25, 1),
      make("skewY", 1, 0.25, 0, 0.25),
    ];
    const top = apply(m, x + w / 2, y),
      center = apply(m, x + w / 2, y + h / 2);
    const len = Math.hypot(top.x - center.x, top.y - center.y) || 1;
    list.push({ type: "rotate", from: top, screen: { x: top.x + ((top.x - center.x) / len) * 28, y: top.y + ((top.y - center.y) / len) * 28 } });
    return list;
  }
  function pivotOf(s) {
    return doc.pivot(selEl) || { x: s.box.x + s.box.w / 2, y: s.box.y + s.box.h / 2 };
  }

  function drawStage() {
    const w = cv.clientWidth,
      h = cv.clientHeight,
      d = dpr();
    if (!w || !h) return;
    if (cv.width !== Math.round(w * d) || cv.height !== Math.round(h * d)) {
      cv.width = Math.round(w * d);
      cv.height = Math.round(h * d);
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!doc) return;
    // 原点の十字
    ctx.fillStyle = "#0003";
    ctx.fillRect(0, view.y, w, 1);
    ctx.fillRect(view.x, 0, 1, h);
    const base = mul([d, 0, 0, d, 0, 0], viewMatrix());
    if (opt("onion") && !playing && frame > 0) {
      ctx.globalAlpha = 0.25;
      drawOps(ctx, visibleOps(frame - 1), base);
      ctx.globalAlpha = 1;
    }
    drawOps(ctx, visibleOps(frame), base);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    const s = !playing && selection();
    if (!s) return;
    const m = mul(viewMatrix(), s.m);
    const { x, y, w: bw, h: bh } = s.box;
    ctx.strokeStyle = "#1f7bff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    [
      [x, y],
      [x + bw, y],
      [x + bw, y + bh],
      [x, y + bh],
    ].forEach(([px, py], i) => {
      const p = apply(m, px, py);
      i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.stroke();
    for (const hd of handles(s)) {
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      if (hd.type === "rotate") {
        ctx.moveTo(hd.from.x, hd.from.y);
        ctx.lineTo(hd.screen.x, hd.screen.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(hd.screen.x, hd.screen.y, 6, 0, Math.PI * 2);
      } else if (hd.type.startsWith("skew")) {
        ctx.fillStyle = "#ffd93d";
        ctx.moveTo(hd.screen.x, hd.screen.y - 6);
        ctx.lineTo(hd.screen.x + 6, hd.screen.y);
        ctx.lineTo(hd.screen.x, hd.screen.y + 6);
        ctx.lineTo(hd.screen.x - 6, hd.screen.y);
        ctx.closePath();
      } else ctx.rect(hd.screen.x - 4, hd.screen.y - 4, 8, 8);
      ctx.fill();
      ctx.stroke();
    }
    const pv = pivotOf(s),
      pp = apply(m, pv.x, pv.y);
    ctx.beginPath();
    ctx.arc(pp.x, pp.y, 4, 0, Math.PI * 2);
    ctx.stroke();
  }

  // ---- 当たり判定（透明な部分は通り抜ける） ----
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const probeCtx = probe.getContext("2d", { willReadFrequently: true });
  function opsHit(ops, p) {
    for (const op of ops) {
      if (op.group) {
        if (opsHit(op.clip, p) && opsHit(op.items, p)) return true;
        continue;
      }
      const q = apply(invert(op.m), p.x, p.y);
      const sp = op.sp;
      if (q.x < 0 || q.y < 0 || q.x >= sp.w || q.y >= sp.h) continue;
      probeCtx.clearRect(0, 0, 1, 1);
      probeCtx.drawImage(sp.image, sp.x + q.x, sp.y + q.y, 1, 1, 0, 0, 1, 1);
      if (probeCtx.getImageData(0, 0, 1, 1).data[3] > 8) return true;
    }
    return false;
  }
  function pick(world) {
    for (const [li, layer] of doc.layers(symbol).entries()) {
      if (hidden.has(layer) || locked.has(layer) || doc.layerKind(layer) !== "normal") continue;
      const key = doc.keyAt(layer, frame);
      if (!key) continue;
      const list = doc.elements(key);
      for (let i = list.length - 1; i >= 0; i--) if (opsHit(elementOps(list[i], frame - doc.start(key)), world)) return { li, key, e: list[i] };
    }
    return null;
  }

  cv.addEventListener("pointerdown", (ev) => {
    if (!doc) return;
    stop();
    cv.focus?.();
    cv.setPointerCapture(ev.pointerId);
    const p = stagePoint(ev);
    pointers.set(ev.pointerId, p);
    if (pointers.size === 2) {
      cancelDrag();
      const [a, b] = [...pointers.values()];
      drag = { type: "pinch", dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, view: { ...view } };
      return;
    }
    const pan = ev.button === 1 || ev.button === 2;
    const s = selection();
    const reach = ev.pointerType === "touch" ? 20 : 9;
    if (!pan && s && !locked.has(s.layer)) {
      const hd = handles(s).find((x) => Math.hypot(x.screen.x - p.x, x.screen.y - p.y) <= reach);
      if (hd) {
        const pivot = apply(s.m, pivotOf(s).x, pivotOf(s).y);
        const w = toWorld(p);
        drag = { type: hd.type, handle: hd, m: s.m, pivot, angle: Math.atan2(w.y - pivot.y, w.x - pivot.x), start: p, before: snapshot() };
        return;
      }
    }
    if (!pan) {
      const world = toWorld(p);
      // すでに選んでいる要素の上なら、重なっていてもそのまま動かせる
      const onSelected = s && !locked.has(s.layer) && opsHit(elementOps(selEl, s.elapsed), world);
      const hit = onSelected ? { li: s.li, key: s.key, e: selEl } : pick(world);
      if (hit) {
        selEl = hit.e;
        selKey = hit.key;
        layerIndex = hit.li;
        drag = { type: "move", m: doc.matrix(selEl), start: p, before: snapshot() };
        refresh({ library: false });
        return;
      }
    }
    drag = { type: "pan", start: p, view: { ...view }, tap: !pan };
  });

  cv.addEventListener("pointermove", (ev) => {
    if (!drag || !pointers.has(ev.pointerId)) return;
    const p = stagePoint(ev);
    pointers.set(ev.pointerId, p);
    if (drag.type === "pinch") {
      if (pointers.size < 2) return;
      const [a, b] = [...pointers.values()];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const z = Math.max(0.02, Math.min(20, (drag.view.z * Math.hypot(a.x - b.x, a.y - b.y)) / drag.dist));
      view = { z, x: mid.x - ((drag.mid.x - drag.view.x) / drag.view.z) * z, y: mid.y - ((drag.mid.y - drag.view.y) / drag.view.z) * z };
      return drawStage();
    }
    if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 3) return;
    drag.moved = true;
    if (drag.type === "pan") {
      view = { z: view.z, x: drag.view.x + p.x - drag.start.x, y: drag.view.y + p.y - drag.start.y };
      return drawStage();
    }
    const m0 = drag.m;
    let m = m0.slice();
    const world = toWorld(p);
    if (drag.type === "move") {
      m[4] = m0[4] + (p.x - drag.start.x) / view.z;
      m[5] = m0[5] + (p.y - drag.start.y) / view.z;
    } else if (drag.type === "rotate") {
      let a = Math.atan2(world.y - drag.pivot.y, world.x - drag.pivot.x) - drag.angle;
      if (ev.shiftKey) a = Math.round(a / (15 * RAD)) * 15 * RAD;
      m = mul(around(drag.pivot, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]), m0);
    } else {
      const { local, anchor } = drag.handle;
      const q = apply(invert(m0), world.x, world.y);
      const safe = (v) => (Math.abs(v) < 0.01 ? (v < 0 ? -0.01 : 0.01) : v);
      let op = IDENT;
      if (drag.type === "skewX") op = [1, 0, (q.x - local.x) / safe(local.y - anchor.y), 1, 0, 0];
      else if (drag.type === "skewY") op = [1, (q.y - local.y) / safe(local.x - anchor.x), 0, 1, 0, 0];
      else {
        let sx = drag.type === "scaleY" ? 1 : safe((q.x - anchor.x) / safe(local.x - anchor.x));
        let sy = drag.type === "scaleX" ? 1 : safe((q.y - anchor.y) / safe(local.y - anchor.y));
        if (drag.type === "scale" && ev.shiftKey) sx = sy = Math.max(sx, sy);
        op = [sx, 0, 0, sy, 0, 0];
      }
      m = mul(m0, around(anchor, op));
    }
    doc.setMatrix(selEl, m);
    drawStage();
  });

  function cancelDrag() {
    if (drag?.before && drag.moved && selEl) doc.setMatrix(selEl, drag.m);
    drag = null;
  }
  const pointerEnd = (ev) => {
    pointers.delete(ev.pointerId);
    if (!drag) return;
    if (drag.type === "pinch") {
      if (!pointers.size) drag = null;
      return;
    }
    if (drag.type === "pan") {
      if (drag.tap && !drag.moved && selEl) {
        selEl = null;
        refresh({ library: false });
      }
    } else if (drag.moved) {
      commit(drag.before);
      refresh({ library: false });
    }
    drag = null;
  };
  cv.addEventListener("pointerup", pointerEnd);
  cv.addEventListener("pointercancel", pointerEnd);
  cv.addEventListener("contextmenu", (e) => e.preventDefault());
  cv.addEventListener("dblclick", (e) => {
    if (!doc) return;
    const hit = pick(toWorld(stagePoint(e)));
    if (hit && doc.isSymbol(hit.e)) enter(doc.ref(hit.e), hit);
  });
  cv.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const p = stagePoint(e);
      const z = Math.max(0.02, Math.min(20, view.z * Math.exp(-e.deltaY * 0.0015)));
      view = { z, x: p.x - ((p.x - view.x) / view.z) * z, y: p.y - ((p.y - view.y) / view.z) * z };
      drawStage();
    },
    { passive: false },
  );

  // ============================================================
  // シンボルの中へ入る / 戻る
  // ============================================================
  function enter(name, hit) {
    if (!doc.symbol(name)) return status(T("参照先のシンボルが見つかりません: {0}", name));
    if (name === symbol) return;
    stop();
    stack.push({ symbol, frame, layerIndex });
    let at = 0;
    if (hit) {
      const info = doc.instance(hit.e),
        len = doc.length(name),
        elapsed = frame - doc.start(hit.key);
      at = info.loop === "sf" || info.type !== "g" ? info.firstFrame : info.loop === "po" ? Math.min(info.firstFrame + elapsed, len - 1) : (info.firstFrame + elapsed) % len;
    }
    open(name, at, 0);
  }
  function open(name, at, li) {
    symbol = name;
    frame = at;
    layerIndex = li;
    selEl = selKey = null;
    refresh();
    fit();
  }
  function renderCrumbs() {
    const box = part("crumbs");
    box.textContent = "";
    if (!doc) return;
    const path = [...stack.map((s) => s.symbol), symbol];
    path.forEach((name, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = (i ? "▸ " : "") + (name || doc.rootName);
      b.setAttribute("data-i18n-ignore", "");
      b.disabled = i === path.length - 1;
      b.onclick = () => {
        const to = stack[i];
        stack.length = i;
        stop();
        open(to.symbol, to.frame, to.layerIndex);
      };
      box.append(b);
    });
  }

  // ============================================================
  // タイムライン
  // ============================================================
  const currentLayer = () => doc?.layers(symbol)[layerIndex];
  function setFrame(f) {
    frame = Math.max(0, Math.round(f));
    const layer = currentLayer();
    selKey = layer ? doc.keyAt(layer, frame) : null;
    if (selEl && !selection()) selEl = null;
    drawStage();
    timeline.draw();
    renderProps();
    readout();
  }
  const timeline = createTimeline(part("tl"), {
    doc: () => doc,
    symbol: () => symbol,
    frame: () => frame,
    layer: () => layerIndex,
    isSelectedKey: (k) => k === selKey,
    isHidden: (l) => hidden.has(l),
    isLocked: (l) => locked.has(l),
    toggleHidden: (l) => {
      hidden.has(l) ? hidden.delete(l) : hidden.add(l);
      drawStage();
      timeline.draw();
    },
    toggleLocked: (l) => {
      locked.has(l) ? locked.delete(l) : locked.add(l);
      timeline.draw();
    },
    setFrame: (f) => {
      stop();
      setFrame(f);
    },
    selectLayer: (i) => {
      layerIndex = i;
      selEl = null;
      setFrame(frame);
    },
    selectKey: (li, key, at) => {
      stop();
      layerIndex = li;
      selEl = null;
      frame = at;
      selKey = key;
      drawStage();
      renderProps();
      readout();
    },
    addLabel: (at) => promptLabel(at),
    renameLabel: () => ACTIONS.renameLabel(),
    renameLayer: () => renameLayer(),
    setLabelRange: (label, start, duration) =>
      edit(() => {
        const r = doc.setLabelRange(symbol, label.layer, label.key, start, duration);
        selKey = r.key;
        layerIndex = doc.layers(symbol).indexOf(r.layer);
        frame = doc.start(r.key);
      }),
    moveKey: (from, key, row, start) =>
      edit(() => {
        const to = doc.layers(symbol)[Math.max(0, Math.min(doc.layers(symbol).length - 1, row))];
        if (locked.has(to)) throw Error(T("移動先のレイヤーはロックされています。"));
        selKey = doc.moveKey(from, key, to, start);
        layerIndex = doc.layers(symbol).indexOf(to);
        frame = doc.start(selKey);
      }),
    moveBoundary: (layer, key, at) =>
      edit(() => {
        doc.moveBoundary(layer, key, at);
        frame = doc.start(key);
        selKey = key;
      }),
    setDuration: (layer, key, n) => edit(() => doc.setDuration(layer, key, n)),
  });

  function readout() {
    const label = doc?.labelAt(symbol, frame);
    part("readout").textContent = doc ? `${frame} / ${doc.length(symbol) - 1}F · ${doc.fps}fps${label ? " · " + label.name : ""}` : "";
  }

  // ---- 再生 ----
  function stop() {
    if (!playing) return;
    playing = false;
    cancelAnimationFrame(raf);
    root.querySelector('[data-act="play"]').textContent = "▶";
    setFrame(frame);
  }
  function play() {
    if (playing) return stop();
    if (!doc) return;
    playing = true;
    root.querySelector('[data-act="play"]').textContent = "⏸";
    const label = opt("loopLabel") ? doc.labelAt(symbol, frame) : null;
    const from = label ? label.start : 0,
      to = label ? label.start + label.dur : doc.length(symbol);
    let last = performance.now();
    const tick = (now) => {
      if (!playing) return;
      const spf = 1000 / doc.fps;
      if (now - last >= spf) {
        const n = Math.floor((now - last) / spf);
        last += n * spf;
        frame = from + ((((frame - from + n) % (to - from)) + (to - from)) % (to - from));
        drawStage();
        timeline.reveal(frame);
        timeline.draw();
        readout();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  // ============================================================
  // ラベル（アニメーション）
  // ============================================================
  function askName(message, value = "") {
    const v = window.prompt(message, value);
    return v === null ? null : v.trim() || null;
  }
  function labelTaken(name, except) {
    return doc.labels(symbol).some((l) => l.name === name && l.key !== except);
  }
  function promptLabel(at) {
    if (!doc) return;
    const existing = doc.labels(symbol).find((l) => l.start === at);
    if (existing) return status(T("そのフレームには「{0}」があります。", existing.name));
    const name = askName(T("フレームラベル名（V-Slice のアニメ名）"));
    if (!name) return;
    edit(() => {
      if (labelTaken(name)) throw Error(T("同じ名前のラベルがあります: {0}", name));
      selKey = doc.addLabel(symbol, at, name);
      frame = at;
      layerIndex = doc.layers(symbol).findIndex((l) => doc.frames(l).includes(selKey));
    });
  }
  const selectedLabel = () => doc?.labels(symbol).find((l) => l.key === selKey) || doc?.labelAt(symbol, frame);

  // ============================================================
  // 配置
  // ============================================================
  /** 選択中のレイヤー（使えなければ新しく作る）の frame に、要素を置くキーフレームを用意する */
  function targetKey() {
    let layer = currentLayer();
    if (!layer || doc.layerKind(layer) === "folder") {
      layer = doc.addLayer(symbol, 0);
      layerIndex = 0;
    }
    if (locked.has(layer)) throw Error(T("このレイヤーはロックされています。"));
    if (hidden.has(layer)) throw Error(T("このレイヤーは非表示です。"));
    const label = opt("labelOnly") ? doc.labelAt(symbol, frame) : null;
    let key = doc.keyAt(layer, frame);
    if (!key) {
      // レイヤーがここまで届いていない: 前の絵は持ち込まず、空のキーフレームをラベルの終わり（無ければ今のコマ）まで足す
      doc.normalize(layer);
      const from = doc.layerLength(layer);
      const to = label ? label.start + label.dur : frame + 1;
      doc.frames(layer).push(doc.blankFrame(from, to - from));
      if (label && label.start > from) doc.split(layer, label.start);
      key = doc.keyAt(layer, frame);
    }
    if (label && (doc.start(key) < label.start || doc.end(key) > label.start + label.dur)) {
      if (doc.start(key) < label.start) doc.split(layer, label.start);
      if (doc.layerLength(layer) > label.start + label.dur) doc.split(layer, label.start + label.dur);
      key = doc.keyAt(layer, frame);
    }
    return key;
  }
  /** item: { type: "symbols"|"parts", name }。at はステージ座標（省略すると画面の中央） */
  function place(item, at) {
    if (!doc || !item) return status(T("ライブラリから配置するものを選んでください。"));
    edit(() => {
      if (item.type === "symbols" && symbol && doc.contains(item.name, symbol)) throw Error(T("自分自身を含むシンボルは配置できません。"));
      const key = targetKey();
      const pos = at || toWorld({ x: cv.clientWidth / 2, y: cv.clientHeight / 2 });
      let e;
      if (item.type === "symbols") {
        const probeElement = doc.newSymbolElement(item.name, IDENT, { x: 0, y: 0 });
        const box = boxOf(elementOps(probeElement, 0)) || { x: 0, y: 0, w: 0, h: 0 };
        const c = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
        e = doc.newSymbolElement(item.name, [1, 0, 0, 1, pos.x - c.x, pos.y - c.y], c);
      } else {
        const { sprite } = findSprite(pages, item.name);
        const w = sprite.rotated ? sprite.h : sprite.w,
          h = sprite.rotated ? sprite.w : sprite.h;
        e = doc.newSpriteElement(item.name, [1, 0, 0, 1, pos.x - w / 2, pos.y - h / 2]);
      }
      doc.elements(key).push(e);
      selEl = e;
      selKey = key;
      status(T("「{0}」を配置しました（{1} / {2}〜{3}F）。", item.name, doc.layerName(currentLayer()), doc.start(key), doc.end(key) - 1));
    });
  }

  // ============================================================
  // ライブラリ
  // ============================================================
  const thumbs = new Map(); // "type|name" → canvas
  const observer = new IntersectionObserver((list) => {
    for (const x of list)
      if (x.isIntersecting) {
        observer.unobserve(x.target);
        drawThumb(x.target);
      }
  });
  function drawThumb(canvas) {
    if (!doc) return;
    const { type, name } = canvas.dataset;
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, canvas.width, canvas.height);
    if (type === "parts") {
      const found = findSprite(pages, name);
      if (!found) return;
      const c = spriteCanvas(found.page.image, found.sprite);
      const k = Math.min(1, canvas.width / c.width, canvas.height / c.height);
      g.drawImage(c, (canvas.width - c.width * k) / 2, (canvas.height - c.height * k) / 2, c.width * k, c.height * k);
    } else {
      const ops = elementOps(doc.newSymbolElement(name, IDENT, { x: 0, y: 0 }), 0);
      const b = opsBox(ops);
      if (!b) return;
      const k = Math.min(1, canvas.width / (b.x1 - b.x0), canvas.height / (b.y1 - b.y0));
      drawOps(g, ops, [k, 0, 0, k, (canvas.width - (b.x0 + b.x1) * k) / 2, (canvas.height - (b.y0 + b.y1) * k) / 2]);
    }
  }
  function libraryNames() {
    if (!doc) return [];
    const q = part("search").value.toLowerCase();
    const names = libTab === "symbols" ? doc.symbolNames() : allSprites(pages).map((x) => String(x.sprite.name));
    return names.filter((n) => n.toLowerCase().includes(q)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }
  function renderLibrary() {
    const box = part("lib");
    observer.disconnect();
    const scroll = box.scrollTop;
    box.textContent = "";
    for (const b of root.querySelectorAll("[data-lib]")) b.classList.toggle("on", b.dataset.lib === libTab);
    for (const el of root.querySelectorAll("[data-only]")) el.hidden = el.dataset.only !== libTab;
    for (const name of libraryNames()) {
      const row = document.createElement("div");
      row.className = "ae-item" + (libSel?.type === libTab && libSel.name === name ? " on" : "");
      const thumb = document.createElement("canvas");
      thumb.width = thumb.height = 48;
      thumb.dataset.type = libTab;
      thumb.dataset.name = name;
      thumb.title = "ドラッグして配置";
      const text = document.createElement("span");
      text.textContent = name;
      text.setAttribute("data-i18n-ignore", "");
      row.append(thumb, text);
      if (libTab === "parts") {
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = checked.has(name);
        cb.title = "ZIP保存の対象";
        cb.onclick = (e) => e.stopPropagation();
        cb.onchange = () => (cb.checked ? checked.add(name) : checked.delete(name));
        row.append(cb);
      }
      row.onclick = () => {
        libSel = { type: libTab, name };
        for (const x of box.children) x.classList.toggle("on", x === row);
      };
      row.ondblclick = () => libTab === "symbols" && enter(name);
      dragFrom(thumb, { type: libTab, name });
      box.append(row);
      observer.observe(thumb);
    }
    box.scrollTop = scroll;
  }
  /** サムネイルをステージ / タイムラインへドラッグする（マウスもタッチも同じ） */
  function dragFrom(el, item) {
    el.addEventListener("pointerdown", (down) => {
      el.setPointerCapture(down.pointerId);
      libSel = item;
      let ghost = null;
      const move = (e) => {
        if (!ghost && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 6) return;
        if (!ghost) {
          ghost = document.createElement("div");
          ghost.className = "ae-ghost";
          ghost.textContent = item.name;
          document.body.append(ghost);
          // 狭い画面ではライブラリがステージに重なるので、ドラッグ中は隠す
          root.classList.add("ae-dragging");
        }
        ghost.style.left = e.clientX + 8 + "px";
        ghost.style.top = e.clientY + 8 + "px";
      };
      const up = (e) => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        if (!ghost) return;
        ghost.remove();
        const target = document.elementFromPoint(e.clientX, e.clientY);
        root.classList.remove("ae-dragging");
        if (e.type === "pointercancel") return;
        if (target === cv) place(item, toWorld(stagePoint(e)));
        else {
          const hit = timeline.hit(e.clientX, e.clientY);
          if (!hit) return;
          const layers = doc.layers(symbol);
          layerIndex = Math.max(0, Math.min(layers.length - 1, hit.row));
          frame = hit.frame;
          place(item);
        }
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
  }

  // ============================================================
  // プロパティ
  // ============================================================
  function renderProps() {
    const box = part("props");
    box.textContent = "";
    if (!doc) return;
    const title = (t) => {
      const h = document.createElement("h3");
      h.textContent = t;
      box.append(h);
    };
    const field = (label, control) => {
      const l = document.createElement("label");
      l.className = "ae-field";
      const s = document.createElement("span");
      s.textContent = label;
      l.append(s, control);
      box.append(l);
      return control;
    };
    const number = (label, value, onSet, step = 1) => {
      const i = document.createElement("input");
      i.type = "number";
      i.step = step;
      i.value = Math.round(value * 1000) / 1000;
      i.onchange = () => Number.isFinite(i.valueAsNumber) && edit(() => onSet(i.valueAsNumber));
      return field(label, i);
    };
    const text = (label, value, onSet) => {
      const i = document.createElement("input");
      i.value = value;
      i.setAttribute("data-i18n-ignore", "");
      i.onchange = () => edit(() => onSet(i.value.trim()));
      return field(label, i);
    };
    const select = (label, options, value, onSet) => {
      const s = document.createElement("select");
      for (const [v, t] of options) s.append(new Option(t, v));
      s.value = value;
      if (label === "参照先" || label === "レイヤー") s.setAttribute("data-i18n-ignore", "");
      s.onchange = () => edit(() => onSet(s.value));
      return field(label, s);
    };
    const button = (label, run) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.onclick = run;
      box.append(b);
    };

    const s = selection();
    if (s) {
      const e = selEl;
      const isSymbol = doc.isSymbol(e);
      title(isSymbol ? "シンボル" : "パーツ");
      const names = isSymbol ? doc.symbolNames() : allSprites(pages).map((x) => String(x.sprite.name));
      select(
        "参照先",
        names.map((n) => [n, n]),
        doc.ref(e),
        (v) => {
          if (isSymbol && symbol && doc.contains(v, symbol)) throw Error(T("自分自身を含むシンボルは指定できません。"));
          doc.setRef(e, v);
        },
      );
      const t = decompose(doc.matrix(e));
      const set = (k, v) => doc.setMatrix(e, compose({ ...decompose(doc.matrix(e)), [k]: v }));
      number("X", t.x, (v) => set("x", v));
      number("Y", t.y, (v) => set("y", v));
      number("横の倍率", t.sx, (v) => set("sx", v), 0.05);
      number("縦の倍率", t.sy, (v) => set("sy", v), 0.05);
      number("回転 (°)", t.rot, (v) => set("rot", v));
      number("傾き (°)", t.skew, (v) => set("skew", v));
      if (isSymbol) {
        const info = doc.instance(e);
        text("インスタンス名", info.name, (v) => doc.setInstance(e, "name", v));
        select("種類", [["g", "グラフィック"], ["mc", "ムービークリップ"], ["b", "ボタン"]], info.type, (v) => doc.setInstance(e, "type", v));
        select("ループ", [["lp", "ループ"], ["po", "1回だけ"], ["sf", "1コマ固定"]], info.loop, (v) => doc.setInstance(e, "loop", v));
        number("開始フレーム", info.firstFrame, (v) => doc.setInstance(e, "firstFrame", v));
        if (info.alpha !== null) number("不透明度 (0〜1)", info.alpha, (v) => doc.setInstance(e, "alpha", Math.max(0, Math.min(1, v))), 0.05);
        button("中を編集 ↳", () => enter(doc.ref(e), { e, key: s.key }));
      }
      select("レイヤー", doc.layers(symbol).map((l, i) => [String(i), doc.layerName(l)]), String(s.li), (v) => {
        const to = doc.layers(symbol)[Number(v)];
        if (locked.has(to)) throw Error(T("移動先のレイヤーはロックされています。"));
        let key = doc.keyAt(to, frame);
        if (!key) key = doc.insertKey(to, frame);
        const list = doc.elements(s.key);
        list.splice(list.indexOf(e), 1);
        doc.elements(key).push(e);
        layerIndex = Number(v);
        selKey = key;
      });
      button("手前へ", () => ACTIONS.forward());
      button("奥へ", () => ACTIONS.backward());
      button("コピー", () => ACTIONS.copy());
      button("削除", () => ACTIONS.remove());
      button("シンボルに変換", () => ACTIONS.toSymbol());
      return;
    }

    const layer = currentLayer();
    if (layer) {
      title("レイヤー");
      text("名前", doc.layerName(layer), (v) => v && doc.renameLayer(symbol, layer, doc.uniqueLayerName(symbol, v)));
      const key = doc.keyAt(layer, frame);
      if (key) {
        title(T("キーフレーム {0}〜{1}F", doc.start(key), doc.end(key) - 1));
        number("長さ（コマ）", doc.dur(key), (v) => doc.setDuration(layer, key, Math.round(v)));
        text("ラベル", doc.label(key), (v) => {
          if (v && labelTaken(v, key)) throw Error(T("同じ名前のラベルがあります: {0}", v));
          doc.setLabelOf(key, v);
        });
        const list = doc.elements(key);
        title(T("要素 {0}", list.length));
        list.forEach((e) =>
          button((doc.isSymbol(e) ? "◆ " : "▫ ") + doc.ref(e), () => {
            selEl = e;
            drawStage();
            renderProps();
          }),
        );
      }
    }
    title("ドキュメント");
    number("FPS", doc.fps, (v) => (doc.fps = Math.max(1, Math.min(120, v))));
  }

  // ============================================================
  // ボタンとショートカット
  // ============================================================
  function renameLayer() {
    const layer = currentLayer();
    if (!layer) return;
    const name = askName(T("レイヤー名"), doc.layerName(layer));
    if (name && name !== doc.layerName(layer)) edit(() => doc.renameLayer(symbol, layer, doc.uniqueLayerName(symbol, name)));
  }
  const withLayer = (fn) => () =>
    edit(() => {
      const layer = currentLayer();
      if (!layer) throw Error(T("レイヤーを選んでください。"));
      if (locked.has(layer)) throw Error(T("このレイヤーはロックされています。"));
      selEl = null;
      fn(layer);
      selKey = doc.keyAt(layer, frame);
    });
  const moveLayer = (dir) =>
    edit(() => {
      const layers = doc.layers(symbol),
        to = layerIndex + dir;
      if (!layers[layerIndex] || !layers[to]) return;
      [layers[layerIndex], layers[to]] = [layers[to], layers[layerIndex]];
      layerIndex = to;
    });
  const reorder = (dir) =>
    edit(() => {
      const s = selection();
      if (!s) return;
      const list = doc.elements(s.key),
        i = list.indexOf(selEl),
        j = i + dir;
      if (j >= 0 && j < list.length) [list[i], list[j]] = [list[j], list[i]];
    });
  const symbolSelected = () => {
    if (libSel?.type === "symbols" && doc?.symbol(libSel.name)) return libSel.name;
    status(T("ライブラリのシンボルを選んでください。"));
    return null;
  };

  const ACTIONS = {
    files: () => part("files").classList.toggle("open"),
    play,
    first: () => (stop(), doc && setFrame(0), timeline.reveal(0), timeline.draw()),
    prev: () => (stop(), doc && setFrame(frame - 1), timeline.reveal(frame), timeline.draw()),
    next: () => (stop(), doc && setFrame(frame + 1), timeline.reveal(frame), timeline.draw()),
    fit,
    showLibrary: () => showSide("library"),
    showProps: () => showSide("props"),
    closeSide: () => showSide(""),
    addLayer: () =>
      edit(() => {
        doc.addLayer(symbol, Math.max(0, layerIndex));
        selEl = null;
        selKey = null;
      }),
    removeLayer: () => {
      if (!doc) return;
      if (doc.layers(symbol).length <= 1) return status(T("最後のレイヤーは削除できません。"));
      const layer = currentLayer();
      if (!layer || locked.has(layer)) return status(T("このレイヤーは削除できません。"));
      if (!window.confirm(T("レイヤー「{0}」を削除しますか？", doc.layerName(layer)))) return;
      edit(() => {
        doc.removeLayer(symbol, layerIndex);
        layerIndex = Math.max(0, layerIndex - 1);
        selEl = selKey = null;
      });
    },
    layerUp: () => moveLayer(-1),
    layerDown: () => moveLayer(1),
    insertKey: withLayer((l) => doc.insertKey(l, frame)),
    blankKey: withLayer((l) => doc.insertKey(l, frame, true)),
    clearKey: withLayer((l) => doc.clearKey(l, frame)),
    insertFrame: withLayer((l) => doc.insertFrames(l, frame)),
    removeFrame: withLayer((l) => doc.removeFrames(l, frame)),
    copyKey: () => {
      const layer = currentLayer();
      const key = layer && doc.keyAt(layer, frame);
      if (!key) return status(T("コピーするキーフレームがありません。"));
      clipKey = clone(key);
      status(T("キーフレームをコピーしました。"));
    },
    pasteKey: () => {
      if (!clipKey) return status(T("先にキーフレームをコピーしてください。"));
      withLayer((l) => {
        const data = clone(clipKey);
        delete data[doc.K.N]; // 同じラベル名が 2 つできないように
        if (symbol && doc.elements(data).some((e) => doc.isSymbol(e) && doc.contains(doc.ref(e), symbol))) throw Error(T("自分自身を含むシンボルは貼り付けできません。"));
        doc.putRange(l, frame, doc.dur(data), data);
      })();
    },
    addLabel: () => promptLabel(frame),
    addAnimation: () => {
      if (!doc) return;
      const name = askName(T("新しいアニメ（フレームラベル）の名前"));
      if (!name) return;
      const n = Math.round(Number(window.prompt(T("長さ（コマ数）"), "12")));
      if (!(n > 0)) return;
      edit(() => {
        if (labelTaken(name)) throw Error(T("同じ名前のラベルがあります: {0}", name));
        const at = doc.length(symbol);
        selKey = doc.addLabel(symbol, at, name, n);
        frame = at;
        selEl = null;
        layerIndex = doc.layers(symbol).findIndex((l) => doc.frames(l).includes(selKey));
        status(T("末尾に「{0}」（{1}コマ）を追加しました。レイヤーを選んでシンボルやパーツを配置してください。", name, n));
      });
      timeline.reveal(frame);
      timeline.draw();
    },
    renameLabel: () => {
      const label = selectedLabel();
      if (!label) return status(T("ラベルを選んでください。"));
      const name = askName(T("ラベル名"), label.name);
      if (!name || name === label.name) return;
      edit(() => {
        if (labelTaken(name, label.key)) throw Error(T("同じ名前のラベルがあります: {0}", name));
        doc.setLabelOf(label.key, name);
      });
    },
    deleteLabel: () => {
      const label = selectedLabel();
      if (!label) return status(T("ラベルを選んでください。"));
      edit(() => doc.setLabelOf(label.key, ""));
    },
    forward: () => reorder(1),
    backward: () => reorder(-1),
    copy: () => {
      if (!selection()) return;
      clipEl = clone(selEl);
      status(T("要素をコピーしました。"));
    },
    paste: () => {
      if (!clipEl) return;
      edit(() => {
        if (symbol && doc.isSymbol(clipEl) && doc.contains(doc.ref(clipEl), symbol)) throw Error(T("自分自身を含むシンボルは貼り付けできません。"));
        const key = targetKey(),
          e = clone(clipEl);
        doc.elements(key).push(e);
        selEl = e;
        selKey = key;
      });
    },
    remove: () => {
      const s = selection();
      if (!s || locked.has(s.layer)) return;
      edit(() => {
        const list = doc.elements(s.key);
        list.splice(list.indexOf(selEl), 1);
        selEl = null;
      });
    },
    toSymbol: () => {
      const s = selection();
      if (!s) return status(T("ステージで要素を選んでください。"));
      const name = askName(T("新しいシンボル名"), "Symbol");
      if (!name) return;
      edit(() => {
        const inner = clone(selEl);
        const box = boxOf(elementOps(inner, 0)) || { x: 0, y: 0, w: 0, h: 0 };
        const len = doc.isSymbol(inner) ? doc.length(doc.ref(inner)) : 1;
        const key = doc.blankFrame(0, len);
        key[doc.K.E] = [inner];
        const made = doc.createSymbol(name, [{ [doc.K.LN]: "Layer", [doc.K.FR]: [key] }]);
        const list = doc.elements(s.key);
        const instance = doc.newSymbolElement(made, IDENT, { x: box.x + box.w / 2, y: box.y + box.h / 2 });
        list[list.indexOf(selEl)] = instance;
        selEl = instance;
      });
    },
    place: () => place(libSel),
    newSymbol: () => {
      const name = doc && askName(T("新しいシンボル名"), "Symbol");
      if (!name) return;
      edit(() => (libSel = { type: "symbols", name: doc.createSymbol(name) }));
      enter(libSel.name);
    },
    dupSymbol: () => {
      const name = symbolSelected();
      if (name) edit(() => (libSel = { type: "symbols", name: doc.duplicateSymbol(name) }));
    },
    renameSymbol: () => {
      const old = symbolSelected();
      const name = old && askName(T("シンボル名"), old);
      if (!name || name === old) return;
      edit(() => {
        if (doc.symbol(name)) throw Error(T("同じ名前のシンボルがあります: {0}", name));
        doc.renameSymbol(old, name);
        if (symbol === old) symbol = name;
        for (const s of stack) if (s.symbol === old) s.symbol = name;
        libSel = { type: "symbols", name };
      });
    },
    deleteSymbol: () => {
      const name = symbolSelected();
      if (!name) return;
      if (name === symbol || stack.some((s) => s.symbol === name)) return status(T("開いているシンボルは削除できません。"));
      const uses = doc.symbolUses(name);
      if (uses.length) return status(T("「{0}」は使用中なので削除できません: {1}", name, [...new Set(uses)].join(", ")));
      if (!window.confirm(T("シンボル「{0}」を削除しますか？", name))) return;
      edit(() => {
        doc.removeSymbol(name);
        libSel = null;
      });
    },
    checkAll: () => {
      for (const n of libraryNames()) checked.add(n);
      renderLibrary();
    },
    checkNone: () => {
      checked.clear();
      renderLibrary();
    },
    partsZip: async () => {
      try {
        const names = checked.size ? checked : new Set(libSel?.type === "parts" ? [libSel.name] : []);
        const n = await exportPartsZip(pages, names);
        status(T("{0}個のパーツをZIPに保存しました。", n));
      } catch (e) {
        status(T("ZIP作成エラー: {0}", T(e.message)));
      }
    },
    partPng: async () => {
      const found = libSel?.type === "parts" && findSprite(pages, libSel.name);
      if (!found) return status(T("ライブラリのパーツを選んでください。"));
      saveDirect(await canvasBlob(spriteCanvas(found.page.image, found.sprite)), `sprite-${libSel.name}.png`);
    },
  };

  function showSide(tab) {
    main.dataset.side = tab;
    requestAnimationFrame(() => (drawStage(), timeline.draw()));
  }
  // root そのものが .ae（#animateWorkspace）
  const main = root.matches(".ae") ? root : root.querySelector(".ae");
  main.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.tab) showSide(b.dataset.tab);
    else if (b.dataset.lib) {
      libTab = b.dataset.lib;
      renderLibrary();
    } else if (b.dataset.act) ACTIONS[b.dataset.act]?.();
  });
  part("search").addEventListener("input", renderLibrary);
  root.querySelector('[data-opt="onion"]').addEventListener("change", drawStage);
  if (window.innerWidth <= 800) main.dataset.side = "";

  state.listen(document, "keydown", (e) => {
    if (!doc || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName)) return;
    const k = e.key.toLowerCase(),
      cmd = e.ctrlKey || e.metaKey;
    let run = null;
    if (cmd && k === "z") run = () => step(e.shiftKey);
    else if (cmd && k === "y") run = () => step(true);
    else if (cmd && k === "c") run = ACTIONS.copy;
    else if (cmd && k === "v") run = ACTIONS.paste;
    else if (cmd) return;
    else if (k === "delete" || k === "backspace") run = ACTIONS.remove;
    else if (k === "enter") run = play;
    else if (k === ",") run = ACTIONS.prev;
    else if (k === ".") run = ACTIONS.next;
    else if (k === "f5") run = e.shiftKey ? ACTIONS.removeFrame : ACTIONS.insertFrame;
    else if (k === "f6") run = e.shiftKey ? ACTIONS.clearKey : ACTIONS.insertKey;
    else if (k === "f7") run = ACTIONS.blankKey;
    else if (k.startsWith("arrow") && selection()) {
      const n = e.shiftKey ? 10 : 1;
      const [dx, dy] = { arrowleft: [-n, 0], arrowright: [n, 0], arrowup: [0, -n], arrowdown: [0, n] }[k];
      run = () =>
        edit(() => {
          const m = doc.matrix(selEl);
          m[4] += dx;
          m[5] += dy;
          doc.setMatrix(selEl, m);
        });
    }
    if (!run) return;
    e.preventDefault();
    run();
  });

  // ============================================================
  // 読み込み・保存
  // ============================================================
  const readJson = async (file) => JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
  const stem = (name) => name.replace(/\.[^.]*$/, "").toLowerCase();
  async function loadImageFile(file) {
    const image = new Image();
    image.src = URL.createObjectURL(file);
    await image.decode();
    return image;
  }
  $("load").onclick = async () => {
    try {
      const pngs = [...$("png").files],
        maps = [...$("mapfile").files],
        animFile = $("animfile").files[0];
      if (!animFile || !maps.length || !pngs.length) throw Error(T("Animation.json・spritemap JSON・PNG をすべて指定してください。"));
      const nextPages = [];
      maps.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      for (const map of maps) {
        const png = pngs.find((p) => stem(p.name) === stem(map.name)) || (maps.length === 1 && pngs.length === 1 ? pngs[0] : null);
        if (!png) throw Error(T("{0} と同じ名前の PNG を選んでください。", map.name));
        nextPages.push({ json: await readJson(map), image: await loadImageFile(png), blob: png, map: map.name });
      }
      const nextDoc = new AnimDoc(await readJson(animFile));
      stop();
      doc = nextDoc;
      pages = nextPages;
      buildAtlas();
      symbol = "";
      frame = 0;
      layerIndex = Math.max(0, doc.layers("").findIndex((l) => doc.frames(l).some((f) => doc.elements(f).length)));
      selEl = selKey = null;
      libSel = null;
      stack = [];
      checked = new Set();
      undoStack.length = redoStack.length = 0;
      historyButtons();
      state.app.unsaved.clean();
      part("files").classList.remove("open");
      setFrame(0);
      refresh();
      fit();
      status(T("読み込みました: シンボル {0} 個 / パーツ {1} 個 / {2}fps", doc.symbolNames().length, allSprites(pages).length, doc.fps));
    } catch (e) {
      status(T("読み込みエラー: {0}", T(e.message)));
      part("files").classList.add("open");
    }
  };

  $("anRestoreZip").onclick = async () => {
    try {
      if (!doc) throw Error(T("先に Animation.json と spritemap を読み込んでください。"));
      const file = $("zipfile").files[0];
      if (!file) throw Error(T("ZIPを選択してください。"));
      const r = await restorePartsZip(pages, file);
      if (!r.changed) return status(T("変更されたパーツはありません。未検出: {0}", r.missing));
      edit(() => {
        pages = r.pages;
        buildAtlas();
      });
      status(T("復元完了: {0}パーツ（未検出 {1}）。「保存」で animateAtlas.zip に反映されます。", r.changed, r.missing));
    } catch (e) {
      status(T("ZIP復元エラー: {0}", T(e.message)));
    }
  };

  // animateAtlas.zip に Animation.json と spritemap1.json / .png（2 枚目以降は spritemap2 …）を直接入れる
  async function pngBytes(page) {
    let blob = page.blob;
    if (blob.type !== "image/png") {
      // WebP で読み込んだ画像は PNG に変換する
      const c = document.createElement("canvas");
      c.width = page.image.naturalWidth;
      c.height = page.image.naturalHeight;
      c.getContext("2d").drawImage(page.image, 0, 0);
      blob = await canvasBlob(c);
    }
    return new Uint8Array(await blob.arrayBuffer());
  }
  $("export").onclick = async () => {
    if (!doc) return status(T("先にファイルを読み込んでください。"));
    try {
      const enc = new TextEncoder();
      // 書き出し中に編集されても、押した時点の内容で保存する
      const list = pages;
      const entries = [{ name: "Animation.json", data: enc.encode(JSON.stringify(doc.data)) }];
      for (const [i, page] of list.entries()) {
        const name = `spritemap${i + 1}`;
        const json = clone(page.json);
        if (json.meta?.image) json.meta.image = name + ".png";
        entries.push({ name: name + ".json", data: enc.encode(JSON.stringify(json)) });
        entries.push({ name: name + ".png", data: await pngBytes(page) });
      }
      saveDirect(writeZip(entries), "animateAtlas.zip");
      status(T("animateAtlas.zip に保存しました。"));
    } catch (e) {
      status(T("保存エラー: {0}", T(e.message)));
    }
  };

  // ============================================================
  // 画面全体の更新
  // ============================================================
  function refresh({ library = true } = {}) {
    if (doc) {
      const layers = doc.layers(symbol);
      layerIndex = Math.max(0, Math.min(layers.length - 1, layerIndex));
      selKey = layers[layerIndex] ? doc.keyAt(layers[layerIndex], frame) : null;
    }
    renderCrumbs();
    if (library) renderLibrary();
    renderProps();
    readout();
    drawStage();
    timeline.draw();
  }
  const resize = new ResizeObserver(() => {
    drawStage();
    timeline.draw();
  });
  resize.observe(cv);
  resize.observe(part("tl"));
  state.addDisposer?.(() => {
    resize.disconnect();
    observer.disconnect();
  });
  state.addDisposer?.(state.app.events.on("language-changed", () => refresh()));
  part("files").classList.add("open");
  refresh();

  return {
    api: { getDocument: () => doc?.data ?? null },
    onShow() {
      historyButtons();
      requestAnimationFrame(refresh);
    },
    onHide: stop,
    undo: () => step(false),
    redo: () => step(true),
  };
}
