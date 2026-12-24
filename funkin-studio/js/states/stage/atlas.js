/* ============================================================
   stage/atlas.js — 絵の形式ごとの違いを「フレーム」にそろえる（Sparrow / Packer / AnimateAtlas）
   ------------------------------------------------------------
   Stage Editor が描く絵は、形式ごとにデータの形がまるで違う:
     ・Sparrow / Packer … 1枚の PNG から四角を切り出す（XML / TXT が切り出す位置を持つ）
     ・AnimateAtlas      … Animation.json の「タイムライン」が、spritemap の小さな四角を行列で並べて絵を作る
   この違いを呼び出し側（props・キャラ）に見せないよう、どちらも同じ形の「フレーム」を返す:

       frame = { w, h, bx, by, draw(ctx, x, y, ref, stageMatrix, tint) }
         w, h   : フレームの枠の大きさ（V-Slice の frameWidth / frameHeight。ここから hitbox・足元・カメラ焦点が決まる）
         bx, by : 枠の左上の、アトラス座標での位置（Sparrow は 0,0）
         draw   : 枠の左上が (x, y) に来るように描く（Flixel と同じ）
                  AnimateAtlas だけ stageMatrix=true のとき、ステージ原点を基準枠（ref）に固定して描く

   二つの「アトラス」クラスは同じ口を持つ:   frames(anim, opts) → フレーム配列 / first() → 先頭フレーム

   [出典] FlxAnimationUtil.addAtlasAnimation / addTextureAtlasAnimation（frames の選び方）、
          Stage.hx（packer は frameIndices、animateatlas は frameLabel / symbol）、
          MultiSparrowCharacter / MultiAnimateAtlasCharacter（アニメごとの assetPath と renderType）
   ※ AnimateAtlas の描画ロジックは Character Editor（states/character/editor.js）と同じ。あちらは触らない方針のため重複している。
   ============================================================ */
import { loadImage, parseSparrowXml, parsePackerText, sparrowSequenceOf, paintSparrow } from "./sparrowAtlas.js";
import { rankFiles, topTies, assetNote, infoOf, infoOfDir, scorePath, originOf } from "../../services/ModPack.js";

// ============================================================
// 1. Sparrow / Packer（切り出す形式）
// ============================================================
class SpriteFrame {
  constructor(sp, image) {
    this.sp = sp;
    this.image = image;
    this.w = sp.frameWidth || sp.width;
    this.h = sp.frameHeight || sp.height;
    this.bx = 0;
    this.by = 0;
  }
  /**
   * tint（{ r, g, b }）を渡すと、その色を掛けて描く（Flixel の color = 乗算）。
   * 色を掛けるのは「使うスプライト1枚分」だけ（小さなキャンバスを作って覚える）。
   * アトラス全体を色付きで作り直すと、大きなアトラスでは数百ms 固まり、メモリも食うため。
   */
  draw(ctx, x, y, ref, stageMatrix, tint) {
    const sp = this.sp;
    const sw = sp.rotated ? sp.height : sp.width,
      sh = sp.rotated ? sp.width : sp.height;
    // frameX / frameY は「トリミングされた分」の負のオフセット
    const dx = x - (sp.frameX || 0),
      dy = y - (sp.frameY || 0);
    if (!tint) return paintSparrow(ctx, sp, this.image, dx, dy, sw, sh);
    ctx.drawImage(this._tinted(tint, sw, sh), dx, dy);
  }
  _tinted(tint, sw, sh) {
    const key = `${tint.r},${tint.g},${tint.b}`;
    this._tints ??= new Map();
    let c = this._tints.get(key);
    if (!c) {
      c = document.createElement("canvas");
      c.width = Math.max(1, sw);
      c.height = Math.max(1, sh);
      const g = c.getContext("2d");
      paintSparrow(g, this.sp, this.image, 0, 0, sw, sh);
      g.globalCompositeOperation = "multiply";
      g.fillStyle = `rgb(${tint.r},${tint.g},${tint.b})`;
      g.fillRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = "destination-in"; // 透明な部分は透明のまま（乗算で塗られた分を削る）
      paintSparrow(g, this.sp, this.image, 0, 0, sw, sh);
      this._tints.set(key, c);
    }
    return c;
  }
}

export class SpriteAtlas {
  /** kind: "sparrow" | "packer" */
  constructor(kind, image, sprites, label = "") {
    this.kind = kind;
    this.image = image;
    this.sprites = sprites;
    this.label = label;
    this._cache = new Map();
    this._seq = new Map(); // frames() の結果（再生中に毎フレーム探し直さないため）
  }
  frameOf(sp) {
    let f = this._cache.get(sp);
    if (!f) this._cache.set(sp, (f = new SpriteFrame(sp, this.image)));
    return f;
  }
  /** ファイルの順のフレーム（Packer の frameIndices はこの番号） */
  all() {
    return this.sprites.map((s) => this.frameOf(s));
  }
  first() {
    return this.sprites[0] ? this.frameOf(this.sprites[0]) : null;
  }
  /** animations の雛形（新しい prop を作るとき用）。連番を除いた名前ごとに1つ。Packer は frameIndices（ファイル順の番号）を持つ */
  suggestAnimations() {
    const groups = new Map();
    this.sprites.forEach((sp, i) => {
      const pre = sp.name.replace(/\d+$/, "");
      if (!groups.has(pre)) groups.set(pre, []);
      groups.get(pre).push(i);
    });
    return [...groups].map(([pre, ix]) => ({
      name: pre.replace(/[\s_]+$/, "") || "anim",
      ...(this.kind === "packer" ? { frameIndices: ix } : { prefix: pre }),
      frameRate: 24,
      looped: true,
      offsets: [0, 0],
    }));
  }
  /**
   * アニメが再生するフレーム列。
   *   通常                : prefix で始まるスプライト（連番順）→ frameIndices で絞る
   *   indexOnly（packer の prop）: frameIndices をファイル順の番号としてそのまま使う（Stage.hx: animation.add(name, frameIndices)）
   */
  frames(anim, { indexOnly = false } = {}) {
    const key = `${indexOnly ? "i" : "p"}|${anim?.prefix ?? anim?.name ?? ""}|${JSON.stringify(anim?.frameIndices ?? null)}`;
    const hit = this._seq.get(key);
    if (hit) return hit;
    const seq = this._frames(anim, indexOnly);
    this._seq.set(key, seq);
    return seq;
  }
  _frames(anim, indexOnly) {
    if (indexOnly) {
      const all = this.all(),
        ix = Array.isArray(anim?.frameIndices) && anim.frameIndices.length ? anim.frameIndices : null;
      return ix ? ix.map((i) => all[Number(i)]).filter(Boolean) : all;
    }
    return sparrowSequenceOf(this.sprites, anim || {}).map((s) => this.frameOf(s));
  }
}

// ============================================================
// 2. AnimateAtlas（タイムラインを描く形式）
// ============================================================
const IDENT = [1, 0, 0, 1, 0, 0];
/** 2×3 行列の積 m × n（canvas の transform(a,b,c,d,e,f) と同じ並び。n を先に適用する） */
const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
/** 回転して格納された spritemap の四角を戻す行列（translate(0, w) → rotate(-90°)） */
const ROT = (w) => [0, -1, 1, 0, 0, w];

function timelineLength(layers) {
  return Math.max(0, ...layers.flatMap((l) => (l.FR || []).map((f) => (Number(f.I) || 0) + Math.max(1, Number(f.DU) || 1))));
}
function legacyDuration(timeline) {
  return Math.max(1, ...(timeline?.LAYERS || []).flatMap((l) => (l.Frames || []).map((f) => (Number(f.index) || 0) + Math.max(1, Number(f.duration) || 1))));
}


// ---- flixel-animate と同じ規則（色効果・ブレンド・シンボルのループ・レイヤー種別） ----
const COLOR_ID = { r: 1, g: 1, b: 1, a: 1, ro: 0, go: 0, bo: 0, ao: 0 };
/** 色効果 JSON（モダン C / レガシー color）→ { r, g, b, a, ro, go, bo, ao }（乗算 + 加算。SymbolInstance のコンストラクタの setColorTransform と同じ） */
function parseColor(c) {
  if (!c) return null;
  const mode = String(c.M ?? c.mode ?? "").toLowerCase();
  const n = (...ks) => {
    for (const k of ks) if (c[k] !== undefined && c[k] !== null) return Number(c[k]);
    return undefined;
  };
  const t = { ...COLOR_ID };
  if (mode === "ad" || mode === "advanced") {
    t.r = n("RM", "RedMultiplier") ?? 1;
    t.g = n("GM", "greenMultiplier") ?? 1;
    t.b = n("BM", "blueMultiplier") ?? 1;
    t.a = n("AM", "alphaMultiplier") ?? 1;
    t.ro = n("RO", "redOffset") ?? 0;
    t.go = n("GO", "greenOffset") ?? 0;
    t.bo = n("BO", "blueOffset") ?? 0;
    t.ao = n("AO", "AlphaOffset") ?? 0;
  } else if (mode === "ca" || mode === "alpha") t.a = n("AM", "alphaMultiplier") ?? 1;
  else if (mode === "cbrt" || mode === "brightness") {
    const br = n("BRT", "brightness") ?? 0;
    t.r = t.g = t.b = 1 - Math.abs(br);
    if (br > 0) t.ro = t.go = t.bo = br * 255; // 正は加算、負は乗算で暗くするだけ
  } else if (mode === "t" || mode === "tint") {
    const tm = n("TM", "tintMultiplier") ?? 1,
      hex = String(c.TC ?? c.tintColor ?? "#000000").replace("#", "");
    const v = parseInt(hex.length === 3 ? hex.replace(/./g, "$&$&") : hex, 16) || 0;
    t.r = t.g = t.b = 1 - tm;
    t.ro = ((v >> 16) & 255) * tm;
    t.go = ((v >> 8) & 255) * tm;
    t.bo = (v & 255) * tm;
  } else return null;
  return t;
}
/** own を先に、parent（上の階層）をあとに掛ける（OpenFL ColorTransform.concat と同じ）。どちらかが null なら他方 */
function concatColor(own, parent) {
  if (!own) return parent;
  if (!parent) return own;
  return {
    r: own.r * parent.r,
    g: own.g * parent.g,
    b: own.b * parent.b,
    a: own.a * parent.a,
    ro: own.ro * parent.r + parent.ro,
    go: own.go * parent.g + parent.go,
    bo: own.bo * parent.b + parent.bo,
    ao: own.ao * parent.a + parent.ao,
  };
}
const BLEND_INT = ["add", "alpha", "darken", "difference", "erase", "hardlight", "invert", "layer", "lighten", "multiply", "normal", "overlay", "screen", "shader", "subtract"];
/** ブレンド（数値 = Blend.fromInt の順 / 文字列）→ 小文字の名前。null / normal は null（= 親のものを引き継ぐ。Blend.resolve） */
function parseBlend(b) {
  if (b === undefined || b === null || b === "") return null;
  const name = typeof b === "number" ? BLEND_INT[b] : String(b).toLowerCase().replace(/[\s_-]/g, "");
  return !name || name === "normal" ? null : name;
}
/** canvas の globalCompositeOperation への対応（canvas に無い subtract / invert / alpha / erase は近い動きで代用） */
const CANVAS_BLEND = { add: "lighter", multiply: "multiply", screen: "screen", darken: "darken", lighten: "lighten", difference: "difference", hardlight: "hard-light", overlay: "overlay", subtract: "difference", invert: "difference", alpha: "destination-in", erase: "destination-out", layer: "source-over", shader: "source-over" };
const wrapIdx = (v, lo, hi) => {
  const range = hi - lo + 1;
  if (v < lo) v += range * Math.ceil((lo - v) / range);
  return lo + ((v - lo) % range);
};
/**
 * シンボルインスタンスが表示する子タイムラインのフレーム番号（SymbolInstance.getFrameIndex と同じ）。
 * 戻り値 -1 は「描かない」。MovieClip / Button は swfMode が off（既定）のとき常に 0 フレーム目（Animate の表示と同じ）。
 */
function childFrame({ first, last, mode, type }, elapsed, len, swfMode = false) {
  if (!swfMode && (type === "mc" || type === "b")) return 0;
  const lastIndex = len - 1;
  const hasLast = last > -1,
    doWrap = hasLast && last < first;
  const end = hasLast && !doWrap ? Math.min(last, lastIndex) : lastIndex;
  const length = Math.max(1, end - first + 1),
    total = doWrap ? length + last + 1 : length;
  let fi = first + elapsed;
  if (mode === "sf") return first;
  if (mode === "po") fi = Math.min(fi - first, total - 1);
  else if (doWrap) fi = (((fi - first) % total) + total) % total;
  else return hasLast ? wrapIdx(fi, first, end) : wrapIdx(fi, 0, lastIndex);
  if (fi < length) return first + fi;
  return doWrap ? fi - length : -1;
}
const loopMode = (v) => {
  const m = String(v ?? "LP").toLowerCase();
  return m === "po" || m === "playonce" ? "po" : m === "sf" || m === "singleframe" ? "sf" : "lp";
};
const symType = (v) => {
  const m = String(v ?? "").toLowerCase().replace(/[\s_-]/g, "");
  return m === "mc" || m === "movieclip" ? "mc" : m === "b" || m === "button" ? "b" : "g";
};
const layerKind = (l, legacy) => {
  const t = String(legacy ? l.Layer_type : l.LT ?? l.Layer_type ?? "").toLowerCase();
  return t === "clp" || t === "clipper" ? "clipper" : t === "fld" || t === "folder" ? "folder" : "normal";
};
const layerName = (l) => l.LN ?? l.Layer_name;
const layerClippedBy = (l) => l.Clpb ?? l.Clipped_by;
/** 色を掛けた（または足した）スプライト画像を作る。同じ色は使い回す（上限つき） */
const tintCache = new Map();
function tintedImage(sp, c) {
  const q = (v) => Math.round(v * 100) / 100;
  const key = `${sp.image.src || sp.image.width}|${sp.x},${sp.y},${sp.w},${sp.h}|${q(c.r)},${q(c.g)},${q(c.b)},${Math.round(c.ro)},${Math.round(c.go)},${Math.round(c.bo)}`;
  let cv = tintCache.get(key);
  if (cv) return cv;
  const k = sp.image.k || 1,
    w = Math.max(1, Math.round(sp.w * k)),
    h = Math.max(1, Math.round(sp.h * k));
  cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const g = cv.getContext("2d", { willReadFrequently: true });
  g.drawImage(sp.image, sp.x * k, sp.y * k, sp.w * k, sp.h * k, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h),
    px = d.data;
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (!a) continue;
    px[i] = Math.max(0, Math.min(255, px[i] * c.r + c.ro));
    px[i + 1] = Math.max(0, Math.min(255, px[i + 1] * c.g + c.go));
    px[i + 2] = Math.max(0, Math.min(255, px[i + 2] * c.b + c.bo));
  }
  g.putImageData(d, 0, 0);
  if (tintCache.size > 300) tintCache.delete(tintCache.keys().next().value);
  tintCache.set(key, cv);
  return cv;
}
const hasRGB = (c) => c.r !== 1 || c.g !== 1 || c.b !== 1 || c.ro !== 0 || c.go !== 0 || c.bo !== 0;

export function opsBox(ops) {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  const add = (sp, m) => {
    for (const [px, py] of [[0, 0], [sp.w, 0], [0, sp.h], [sp.w, sp.h]]) {
      const x = m[0] * px + m[2] * py + m[4],
        y = m[1] * px + m[3] * py + m[5];
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  };
  for (const op of ops) {
    if (op.group) {
      const a = opsBox(op.items),
        c = opsBox(op.clip);
      const r = a && c ? { x0: Math.max(a.x0, c.x0), y0: Math.max(a.y0, c.y0), x1: Math.min(a.x1, c.x1), y1: Math.min(a.y1, c.y1) } : a;
      if (r && r.x1 > r.x0 && r.y1 > r.y0) (add({ w: r.x1 - r.x0, h: r.y1 - r.y0 }, [1, 0, 0, 1, r.x0, r.y0]));
    } else add(op.sp, op.m);
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}
/** マスクつきグループを 1 枚の絵に焼く（flixel-animate の Frame._bakeFrame / FilterRenderer.maskFrame と同じ考え方）。ドキュメント座標、小さければ 2 倍で焼く */
function bakeGroup(op) {
  if (op.baked !== undefined) return op.baked;
  const r = opsBox(op.items),
    c = opsBox(op.clip);
  if (!r || !c) return (op.baked = null);
  const x0 = Math.max(r.x0, c.x0),
    y0 = Math.max(r.y0, c.y0),
    x1 = Math.min(r.x1, c.x1),
    y1 = Math.min(r.y1, c.y1);
  if (x1 <= x0 || y1 <= y0) return (op.baked = null);
  const sc = Math.min(2, 2048 / Math.max(x1 - x0, y1 - y0));
  const cv = document.createElement("canvas");
  cv.width = Math.max(1, Math.ceil((x1 - x0) * sc));
  cv.height = Math.max(1, Math.ceil((y1 - y0) * sc));
  const g = cv.getContext("2d");
  const base = [sc, 0, 0, sc, -x0 * sc, -y0 * sc];
  drawOps(g, op.items, base);
  g.globalCompositeOperation = "destination-in"; // マスク（clipper）の不透明な部分だけ残す
  drawOps(g, op.clip, base, true);
  g.globalCompositeOperation = "source-over";
  return (op.baked = { cv, x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
}
/** ops を base 行列のもとで描く。silhouette = 色・ブレンドを無視して形（アルファ）だけ描く（マスク用） */
export function drawOps(ctx, ops, base, silhouette = false) {
  const outerA = ctx.globalAlpha; // 呼び出し側のアルファ（スプライト全体の alpha）を壊さず掛け合わせる
  let curBlend = "source-over",
    curAlpha = outerA;
  const keepOp = ctx.globalCompositeOperation;
  for (const op of ops) {
    if (op.group) {
      const bk = bakeGroup(op);
      if (!bk) continue;
      const M = mul(base, [1, 0, 0, 1, bk.x, bk.y]);
      ctx.setTransform(M[0], M[1], M[2], M[3], M[4], M[5]);
      ctx.globalAlpha = outerA;
      ctx.drawImage(bk.cv, 0, 0, bk.w, bk.h);
      continue;
    }
    const { sp, m, c, b } = op;
    if (!silhouette && c && c.a + c.ao / 255 <= 0) continue; // 完全に透明なら描かない（SymbolInstance.draw）
    const M = mul(base, m);
    ctx.setTransform(M[0], M[1], M[2], M[3], M[4], M[5]);
    if (!silhouette) {
      const bl = b ? CANVAS_BLEND[b] ?? "source-over" : keepOp;
      if (bl !== curBlend) ctx.globalCompositeOperation = curBlend = bl;
      const al = (c ? Math.max(0, Math.min(1, c.a + c.ao / 255)) : 1) * outerA;
      if (al !== curAlpha) ctx.globalAlpha = curAlpha = al;
    }
    const k = sp.image.k || 1;
    if (!silhouette && c && hasRGB(c)) ctx.drawImage(tintedImage(sp, c), 0, 0, sp.w, sp.h);
    else ctx.drawImage(sp.image, sp.x * k, sp.y * k, sp.w * k, sp.h * k, 0, 0, sp.w, sp.h);
  }
  ctx.globalAlpha = outerA;
  ctx.globalCompositeOperation = keepOp;
}

class AnimateFrame {
  /** spec: モダン { symbol: "__MAIN__" | シンボル名, atlasFrame } / レガシー { legacyName, atlasFrame } */
  constructor(atlas, spec) {
    this.atlas = atlas;
    this.spec = spec;
  }
  /**
   * このフレームを作る「スプライトと行列」の一覧 [{ sp, m }]。タイムラインをたどるのは重いので、初回だけ計算して使い回す
   * （再生中に毎フレームたどり直すと、大きなアトラスでは画面が固まる原因になる）
   */
  get list() {
    if (!this._list) {
      const out = [];
      this.atlas.traverse(this.spec, (op) => out.push(op));
      this._list = out;
    }
    return this._list;
  }
  /** 枠（描いた全スプライトを囲む四角。マスクつきのグループは、マスクとの重なりだけ）。初回だけ計算してキャッシュする */
  get box() {
    if (!this._box) {
      const r = opsBox(this.list);
      this._box = r ? { x: r.x0, y: r.y0, w: Math.max(1, r.x1 - r.x0), h: Math.max(1, r.y1 - r.y0) } : { x: 0, y: 0, w: 1, h: 1 };
    }
    return this._box;
  }
  get w() {
    return this.box.w;
  }
  get h() {
    return this.box.h;
  }
  get bx() {
    return this.box.x;
  }
  get by() {
    return this.box.y;
  }
  draw(ctx, x, y, ref, stageMatrix) {
    // 既定: このフレーム自身の枠の左上を (x, y) に置く。stageMatrix: ステージ原点を基準枠に対して固定する
    // stageMatrix === "tl": キャラ用。flixel-animate は「タイムライン全体（全フレームの和）の枠」の左上をスプライトの左上に置いて描く
    //   （FlxAnimate.drawAnimate: matrix.translate(-bounds.x, -bounds.y)。bounds = timeline._bounds）
    const tl = stageMatrix === "tl" ? this.atlas.timelineBounds() : null;
    const ox = tl ? x - tl.x : stageMatrix && ref ? x - ref.bx : x - this.bx,
      oy = tl ? y - tl.y : stageMatrix && ref ? y - ref.by : y - this.by;
    // スプライトごとに save / restore すると、数百枚あるフレームで非常に遅い。
    // 今の変換を1回だけ控えて、スプライトごとに setTransform（= 控えた変換 × 原点 × そのスプライトの行列）で描く
    const t = ctx.getTransform();
    const base = mul([t.a, t.b, t.c, t.d, t.e, t.f], [1, 0, 0, 1, ox, oy]);
    // useRenderTexture 相当: スプライト全体のアルファが 1 未満（または atlas.useRenderTexture）のときは、いったん 1 枚に描いてから
    // 全体に 1 回だけアルファをかける（パーツごとに薄くすると、重なった部分が濃く見える。flixel-animate の renderTexture と同じ結果）
    if ((ctx.globalAlpha < 1 || this.atlas.useRenderTexture) && this.list.length > 1) {
      const b = this.box,
        sx = Math.hypot(t.a, t.b) || 1,
        sy = Math.hypot(t.c, t.d) || 1;
      const sc = Math.min(1, 4096 / Math.max(b.w * sx, b.h * sy));
      const cv = (this._rt ||= document.createElement("canvas"));
      cv.width = Math.max(1, Math.ceil(b.w * sx * sc));
      cv.height = Math.max(1, Math.ceil(b.h * sy * sc));
      const g = cv.getContext("2d");
      g.clearRect(0, 0, cv.width, cv.height);
      drawOps(g, this.list, [sx * sc, 0, 0, sy * sc, -b.x * sx * sc, -b.y * sy * sc]);
      const M = mul(base, [1, 0, 0, 1, b.x, b.y]);
      ctx.setTransform(M[0], M[1], M[2], M[3], M[4], M[5]);
      ctx.drawImage(cv, 0, 0, b.w, b.h);
      ctx.setTransform(t);
      return;
    }
    drawOps(ctx, this.list, base);
    ctx.setTransform(t);
  }
}

export class AnimateAtlas {
  /** animation: Animation.json / parts: [{ json: spritemap の JSON, image }]（spritemap が複数でもよい） */
  constructor(animation, parts, label = "") {
    this.kind = "animate";
    this.animation = animation;
    this.label = label;
    this.legacy = !!animation?.ANIMATION;
    this._frames = new Map(); // フレームの枠は計算が重いので、同じフレームは作り回す
    this._seq = new Map(); // frames() の結果
    this._symMap = null;
    this.sprites = new Map(); // spritemap のスプライト名 → { x, y, w, h, rotated, image }
    for (const { json, image } of parts) {
      for (const item of json?.ATLAS?.SPRITES || []) {
        const s = item.SPRITE || item;
        this.sprites.set(String(s.name), { x: s.x, y: s.y, w: s.w, h: s.h, rotated: !!s.rotated, image });
      }
    }
    if (!this.sprites.size) throw Error("spritemap のスプライトが見つかりません（spritemap1.json などが必要です）");
    if (!this.legacy && !animation?.AN) throw Error("Animation.json の形式が分かりません（AN / ANIMATION がありません）");
  }

  // ---- タイムラインの走査（描かずに、{sp, m, c, b} の列と、マスクつきグループ {group, items, clip} を emit に渡す） ----
  traverse(spec, emit) {
    const ctx = { swf: !!this.swfMode };
    if (this.legacy) {
      const root = this.animation.ANIMATION,
        sym = (this.animation.SYMBOL_DICTIONARY?.Symbols || []).find((s) => s.SYMBOL_name === spec.legacyName);
      const tl = root?.SYMBOL_name === spec.legacyName ? root.TIMELINE : sym?.TIMELINE;
      if (tl) this._legacy(tl, spec.atlasFrame, IDENT, null, null, 0, emit, ctx);
    } else this._modern(spec.symbol, spec.atlasFrame, IDENT, null, null, 0, emit, ctx);
  }
  _put(sp, m, c, b, emit) {
    if (sp) emit({ sp, m: sp.rotated ? mul(m, ROT(sp.w)) : m, c, b });
  }
  _symbol(name) {
    // シンボルは数百個あることがあり、毎回の線形探索は遅いので、名前 → シンボルの表を1回だけ作る
    if (!this._symMap) this._symMap = new Map((this.animation.SD?.S || []).map((x) => [x.SN, x]));
    return this._symMap.get(name);
  }
  /**
   * レイヤー列（下から上の順）を処理する共通部分。
   * Clipper レイヤー（マスク）は描かず、Clipped_by でそれを指すレイヤーを「マスクで切り抜いたグループ」にする。Folder は飛ばす（flixel-animate の Layer と同じ）
   */
  _layers(layers, legacy, drawLayer, emit) {
    const kind = (l) => layerKind(l, legacy);
    const byName = new Map();
    for (const l of layers) if (kind(l) === "clipper") byName.set(layerName(l), l);
    for (let li = layers.length - 1; li >= 0; li--) {
      const l = layers[li],
        k = kind(l);
      if (k !== "normal") continue;
      const maskName = layerClippedBy(l),
        mask = maskName !== undefined && maskName !== null ? byName.get(maskName) : null;
      if (!mask) {
        drawLayer(l, emit);
        continue;
      }
      const items = [],
        clip = [];
      drawLayer(l, (o) => items.push(o));
      drawLayer(mask, (o) => clip.push(o));
      if (items.length && clip.length) emit({ group: true, items, clip });
    }
  }
  _modern(name, fr, m, pc, pb, depth, emit, ctx) {
    if (depth > 20) return;
    const sym = name === "__MAIN__" ? null : this._symbol(name);
    if (name !== "__MAIN__" && !sym) return;
    const layers = (sym ? sym.TL?.L : this.animation.AN?.TL?.L) || [];
    this._layers(layers, false, (layer, out) => {
      let f = null;
      for (const k of layer.FR || []) {
        const i = Number(k.I) || 0;
        if (i <= fr && fr < i + Math.max(1, Number(k.DU) || 1) && (!f || i > Number(f.I))) f = k;
      }
      if (!f) return;
      for (const e of f.E || []) {
        const o = e.SI || e.ASI;
        if (!o) continue;
        const local = o.MX || (o.M3D?.length === 16 ? [o.M3D[0], o.M3D[1], o.M3D[4], o.M3D[5], o.M3D[12], o.M3D[13]] : null) || IDENT;
        const M = mul(m, local);
        const c = concatColor(e.SI ? parseColor(o.C) : null, pc),
          b = parseBlend(o.B) ?? pb;
        if (e.ASI) this._put(this.sprites.get(String(o.N)), M, c, b, out);
        else {
          const child = this._symbol(o.SN);
          if (!child) continue;
          const len = Math.max(1, timelineLength(child.TL?.L || []));
          const cf = childFrame(
            { first: Math.max(0, Number(o.FF) || 0), last: o.LF === undefined ? -1 : Number(o.LF), mode: loopMode(o.LP), type: symType(o.ST) },
            Math.max(0, fr - (Number(f.I) || 0)),
            len,
            ctx.swf,
          );
          if (cf < 0) continue;
          this._modern(o.SN, cf, M, c, b, depth + 1, out, ctx);
        }
      }
    }, emit);
  }
  _legacy(tl, t, m, pc, pb, depth, emit, ctx) {
    if (depth > 25) return;
    const layers = tl?.LAYERS || [];
    const mat = (x) => (x ? [Number(x.m00) || 0, Number(x.m01) || 0, Number(x.m10) || 0, Number(x.m11) || 0, Number(x.m30) || 0, Number(x.m31) || 0] : IDENT);
    this._layers(layers, true, (layer, out) => {
      const f = (layer.Frames || []).find((k) => t >= Number(k.index) && t < Number(k.index) + Math.max(1, Number(k.duration) || 1));
      if (!f) return;
      for (const item of f.elements || []) {
        if (item.ATLAS_SPRITE_instance) {
          const si = item.ATLAS_SPRITE_instance;
          this._put(this.sprites.get(String(si.name)), mul(m, mat(si.Matrix3D)), pc, pb, out);
        } else if (item.SYMBOL_Instance) {
          const si = item.SYMBOL_Instance;
          const child = (this.animation.SYMBOL_DICTIONARY?.Symbols || []).find((s) => s.SYMBOL_name === si.SYMBOL_name);
          if (!child) continue;
          const len = legacyDuration(child.TIMELINE);
          const c = concatColor(parseColor(si.color), pc),
            b = parseBlend(si.blend ?? si.B) ?? pb;
          const cf = childFrame(
            { first: Math.max(0, Number(si.firstFrame) || 0), last: si.lastFrame === undefined ? -1 : Number(si.lastFrame), mode: loopMode(si.loop), type: symType(si.symbolType) },
            Math.max(0, t - (Number(f.index) || 0)),
            len,
            ctx.swf,
          );
          if (cf < 0) continue;
          this._legacy(child.TIMELINE, cf, mul(m, mat(si.Matrix3D)), c, b, depth + 1, out, ctx);
        }
      }
    }, emit);
  }

  // ---- フレーム列 ----
  /**
   * タイムライン全体の枠 { x, y, w, h }（メインタイムラインの全フレームの枠の和。1 回だけ計算して覚える）。
   * flixel-animate の Timeline._bounds（getWholeBounds）と同じ。AnimateAtlas のスプライトの frameWidth / frameHeight（= V-Slice の hitbox）はこれになり、
   * 先頭フレームの枠ではない（updateTimelineBounds: sourceSize = bounds.size）。
   */
  timelineBounds() {
    if (this._tl) return this._tl;
    let total = 0;
    const mk = (i) => new AnimateFrame(this, this.legacy ? { legacyName: this.animation.ANIMATION.SYMBOL_name, atlasFrame: i } : { symbol: "__MAIN__", atlasFrame: i });
    if (this.legacy) total = legacyDuration(this.animation.ANIMATION?.TIMELINE);
    else total = timelineLength(this.animation.AN?.TL?.L || []);
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity;
    for (let i = 0; i < Math.max(1, total); i++) {
      const f = mk(i);
      if (!f.list.length) continue;
      const b = f.box;
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w);
      y1 = Math.max(y1, b.y + b.h);
    }
    return (this._tl = Number.isFinite(x0) ? { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) } : { x: 0, y: 0, w: 1, h: 1 });
  }
  /** メインタイムラインの先頭フレーム（アニメを再生する前の姿。V-Slice の updateHitbox の基準） */
  first() {
    return this.legacy ? this._mk({ legacyName: this.animation.ANIMATION.SYMBOL_name, atlasFrame: 0 }) : this._mk({ symbol: "__MAIN__", atlasFrame: 0 });
  }
  _mk(spec) {
    const key = `${spec.symbol ?? spec.legacyName}|${spec.atlasFrame}`;
    let f = this._frames.get(key);
    if (!f) this._frames.set(key, (f = new AnimateFrame(this, spec)));
    return f;
  }
  /** animations の雛形（新しい prop を作るとき用）。モダンはフレームラベルごと、レガシーはシンボルごとに1つ */
  suggestAnimations() {
    const base = { frameRate: 24, looped: true, offsets: [0, 0] };
    let names = [];
    if (this.legacy) {
      const root = this.animation.ANIMATION;
      names = [root.SYMBOL_name, ...(this.animation.SYMBOL_DICTIONARY?.Symbols || []).map((s) => s.SYMBOL_name)].filter(Boolean);
    } else {
      for (const l of this.animation.AN?.TL?.L || []) for (const f of l.FR || []) if (f.N && !names.includes(f.N)) names.push(f.N);
    }
    if (!names.length) return [{ name: "idle", prefix: "idle", ...base }];
    return names.map((n) => ({ name: n, prefix: n, ...(this.legacy ? {} : { animType: "frameLabel" }), ...base }));
  }
  /**
   * アニメが再生するフレーム列（Character Editor の candidates / sequence と同じ規則）。
   *   レガシー        : prefix と同名のシンボル全体
   *   モダン          : animType が "symbol" ならそのシンボル全体 / それ以外はフレームラベルの区間（次のラベルの手前まで）
   *   frameIndices    : 全体の中の番号で絞り込む
   */
  frames(anim) {
    const key = JSON.stringify([anim?.prefix ?? anim?.name ?? "", anim?.animType ?? "", anim?.frameIndices ?? null]);
    let seq = this._seq.get(key);
    if (!seq) this._seq.set(key, (seq = this._framesOf(anim)));
    return seq;
  }
  _framesOf(anim) {
    const a = anim || {};
    const pref = String(a.prefix ?? a.name ?? "");
    let all = [];
    if (this.legacy) {
      const root = this.animation.ANIMATION;
      const sym = (this.animation.SYMBOL_DICTIONARY?.Symbols || []).find((x) => x.SYMBOL_name === pref);
      const tl = root.SYMBOL_name === pref ? root.TIMELINE : sym?.TIMELINE;
      if (tl) all = Array.from({ length: legacyDuration(tl) }, (_, i) => this._mk({ legacyName: pref, atlasFrame: i }));
    } else {
      const isSymbol = String(a.animType || "").toLowerCase() === "symbol";
      const sym = this._symbol(pref);
      const layers = isSymbol ? sym?.TL?.L : this.animation.AN?.TL?.L;
      if (layers) {
        const total = timelineLength(layers);
        let start = 0,
          end = total,
          ok = true;
        if (!isSymbol) {
          const labels = [];
          for (const l of layers) for (const f of l.FR || []) if (f.N) labels.push({ name: f.N, start: Number(f.I) || 0 });
          labels.sort((x, y) => x.start - y.start);
          const match = labels.find((x) => x.name === pref);
          if (String(a.animType || "").toLowerCase() === "framelabel" && !match) ok = false;
          if (match) {
            start = match.start;
            end = Math.min(total, labels.find((x) => x.start > start)?.start ?? total);
          }
        }
        if (ok) all = Array.from({ length: Math.max(0, end - start) }, (_, i) => this._mk({ symbol: isSymbol ? pref : "__MAIN__", atlasFrame: start + i }));
      }
    }
    const ix = Array.isArray(a.frameIndices) && a.frameIndices.length ? a.frameIndices : null;
    return ix ? ix.map((i) => all[Number(i)]).filter(Boolean) : all;
  }
}

// ============================================================
// 3. ファイルから作る
// ============================================================
// ファイルの置き場所の手がかり:
//   フォルダごと選んだとき（PC）は webkitRelativePath に「フォルダ/…/ファイル名」が入る。
//   スマホなど、ファイルを直接選ぶと空（= フラット）。フラットなら、置き場所は「同じ」とみなす。
const relDir = (f) => (f.webkitRelativePath || "").split("/").slice(0, -1).join("/");
const norm = (p) => String(p || "").replace(/^[^:/\\]+:/, "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
const lastSeg = (p) => norm(p).split("/").pop();
/** 拡張子を除いた名前（小文字） */
const stem = (name) => String(name).replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "").toLowerCase();
export const isAnimationJsonName = (n) => /^animation\.json$/i.test(n);
export const isSpritemapJsonName = (n) => /^spritemap\d*\.json$/i.test(n);

async function readJson(file) {
  return JSON.parse((await file.text()).replace(/^﻿/, ""));
}

/**
 * 1フォルダ分のファイル（Animation.json + spritemap*.json + 同名 PNG）から AnimateAtlas を作る。
 * spritemap が複数あってもよい（スプライト名は全部まとめて引く）。
 */
export async function buildAnimateAtlas(files, label = "") {
  const list = [...files];
  const animFile = list.find((f) => isAnimationJsonName(f.name));
  if (!animFile) throw Error("Animation.json が見つかりません");
  const animation = await readJson(animFile);
  const parts = [];
  for (const f of list) {
    if (!/\.json$/i.test(f.name) || f === animFile) continue;
    let json;
    try {
      json = await readJson(f);
    } catch {
      continue; // metadata.json など、読めなくても支障のないものは無視
    }
    if (!json?.ATLAS?.SPRITES) continue;
    const png = list.find((g) => /\.png$/i.test(g.name) && stem(g.name) === stem(f.name) && relDir(g) === relDir(f));
    if (!png) throw Error(`${f.name} と同名の PNG（${stem(f.name)}.png）が見つかりません`);
    parts.push({ json, image: await loadImage(png) });
  }
  if (!parts.length) throw Error("spritemap（spritemap1.json と spritemap1.png など）が見つかりません");
  return new AnimateAtlas(animation, parts, label || animFile.webkitRelativePath || animFile.name);
}

/** ファイル群の中の「Animation.json を含むフォルダ」ごとの組。[{ dir, files }] */
export function animateGroups(files) {
  const list = [...files],
    dirs = [...new Set(list.filter((f) => isAnimationJsonName(f.name)).map(relDir))];
  return dirs.map((dir) => ({ dir, files: list.filter((f) => relDir(f) === dir) }));
}

/** ファイルの置き場所つきの名前（フォルダごと選んだときは「フォルダ/…/名前」、直接選んだときは名前だけ） */
export const relPath = (f) => f.webkitRelativePath || f.name;
// ファイルが数千個あっても探せるよう、正規化した名前は1回だけ計算する
const _pathCache = new WeakMap();
const pathNoExt = (f) => {
  let v = _pathCache.get(f);
  if (v === undefined) _pathCache.set(f, (v = norm(relPath(f)).replace(/\.[^./]+$/, "")));
  return v;
};

/**
 * ファイルの山（pool）から、assetPath に合うファイルを探す。
 *   ① 置き場所つきの名前の末尾が assetPath と一致する（mod のフォルダ全体を選んだときは、images/characters/bf.png のように完全に特定できる）
 *   ② 無ければ、拡張子を除いた名前が assetPath の最後の1つと一致する（ファイルを直接選んだとき）
 * extRe: 対象の拡張子（例 /\.png$/i）
 */
export function matchFile(pool, assetPath, extRe, opts = {}) {
  const ranked = rankFiles(pool, assetPath, extRe, opts);
  if (!ranked.length) return null;
  const ties = topTies(ranked);
  if (ties.length > 1) {
    assetNote(`「${assetPath}」に合うファイルが複数あります（${ties.slice(0, 3).map((t) => relPath(t.f)).join(" / ")}）。どれか決められないため ${relPath(ranked[0].f)} を使いました。違う場合は、アセット一覧の「選択」で指定してください。`);
  }
  return ranked[0].f;
}

/**
 * assetPath（フォルダ）に対応する AnimateAtlas を、ファイルの山から探して作る。
 *   1. フォルダ名が assetPath と合う組  2. 候補が1組だけならそれ（strict のときは 1 だけ）
 * 見つからなければ Error（何をどう選べばよいか書く）
 */
export async function findAnimateAtlas(files, assetPath, { strict = false, origin } = {}) {
  const groups = animateGroups(files);
  if (!groups.length) throw Error(`AnimateAtlas「${assetPath}」の Animation.json が見つかりません（spritemap1.json / spritemap1.png も一緒に）`);
  // フォルダの置き場所を点数で比べる（同名フォルダが複数あっても、assetPath の階層まで合うものを選ぶ）
  const scored = groups
    .map((g) => {
      const info = g.dir ? infoOfDir(g.dir) : null;
      const base = info ? scorePath(info, assetPath, "images") : 0;
      return { g, score: base && origin !== undefined && info.origin === origin ? base + 25 : base };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (scored.length > 1 && scored[0].score === scored[1].score) assetNote(`AnimateAtlas「${assetPath}」に合うフォルダが複数あります（${scored.slice(0, 3).map((x) => x.g.dir).join(" / ")}）。${scored[0].g.dir} を使いました。違う場合は、フォルダを直接選んでください。`);
  const hit = scored[0]?.g;
  const pick = hit || (!strict && groups.length === 1 ? groups[0] : null);
  if (!pick) throw Error(`AnimateAtlas が ${groups.length} セットあり、「${assetPath}」がどれか分かりません。フォルダごと選ぶか、1セットずつ選んでください`);
  return buildAnimateAtlas(pick.files, assetPath);
}

/**
 * assetPath に対応する Sparrow / Packer アトラスを、ファイルの山から探して作る。
 * PNG と (XML | TXT) を matchFile で探す。合うものが無くて PNG と定義が1つずつなら、それを使う。
 */
export async function findSpriteAtlas(files, assetPath, kind, opts = {}) {
  const list = [...files];
  const png = matchFile(list, assetPath, /\.(png|webp|jpe?g)$/i, opts) || soleOf(list, /\.(png|webp|jpe?g)$/i, kind);
  const defRe = kind === "packer" ? /\.txt$/i : /\.xml$/i;
  // 定義(XML/TXT)は、選んだ PNG と同じフォルダ・同じ名前のものを最優先（別の mod の XML と組み合わさらないように）
  const sibling = png && list.find((f) => defRe.test(f.name) && relDir(f) === relDir(png) && stem(f.name) === stem(png.name));
  const def = sibling || matchFile(list, assetPath, defRe, { ...opts, origin: png ? originOf(png) : opts.origin }) || soleOf(list, defRe, kind);
  const ext = kind === "packer" ? "TXT" : "XML";
  const key = lastSeg(assetPath);
  if (!png) throw Error(`「${assetPath}」の画像（${key}.png）が見つかりません`);
  if (!def) throw Error(`「${assetPath}」の ${ext}（${key}.${ext.toLowerCase()}）が見つかりません`);
  const text = await def.text();
  const sprites = kind === "packer" ? parsePackerText(text) : parseSparrowXml(text);
  return new SpriteAtlas(kind, await loadImage(png), sprites, `${png.name} + ${def.name}`);
}
/** 該当する種類のファイルが1つしか無ければそれ（spritemap の PNG は除く）。選んだ数が少ないときの救済 */
function soleOf(list, re) {
  const animDirs = new Set(list.filter((f) => isAnimationJsonName(f.name)).map(relDir));
  const hits = list.filter((f) => re.test(f.name) && !(/^spritemap\d*\.png$/i.test(f.name) && animDirs.has(relDir(f))));
  return hits.length === 1 ? hits[0] : null;
}
/** spritemapN.png（AnimateAtlas の部品）か。同じ場所に Animation.json があれば、そちらの部品として扱う */
export function isSpritemapPng(f, list) {
  return /^spritemap\d*\.png$/i.test(f.name) && list.some((g) => isAnimationJsonName(g.name) && relDir(g) === relDir(f));
}
