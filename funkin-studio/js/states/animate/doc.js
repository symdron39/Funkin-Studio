/* ============================================================
   states/animate/doc.js — Animation.json を編集するためのモデル（DOM を使わない）
   ------------------------------------------------------------
   Animation.json には 2 種類の書き方がある。
     短い形式 : AN / SD / MD、TL, L, LN, FR, I, DU, N, E, SI, ASI, MX …
     長い形式 : ANIMATION / SYMBOL_DICTIONARY、TIMELINE, LAYERS, Frames, elements …
   変換はせず、キー名の違いだけをここで吸収して「元のオブジェクトを直接」編集する。
   （知らないキーはそのまま残るので、保存しても情報が欠けない）

   シンボル名の "" はメインのタイムライン。行列は [a, b, c, d, tx, ty]。
   ============================================================ */
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const IDENTITY = () => [1, 0, 0, 1, 0, 0];

export class AnimDoc {
  constructor(anim) {
    this.data = anim;
    this.legacy = !!anim?.ANIMATION;
    if (!this.legacy && !anim?.AN?.TL) throw Error("Animation.json の形式が分かりません（AN / ANIMATION がありません）");
    this.K = this.legacy
      ? { TL: "TIMELINE", L: "LAYERS", LN: "Layer_name", CL: "Clipped_by", LT: "Layer_type", FR: "Frames", I: "index", DU: "duration", N: "name", E: "elements", SI: "SYMBOL_Instance", ASI: "ATLAS_SPRITE_instance", SN: "SYMBOL_name", AN: "name" }
      : { TL: "TL", L: "L", LN: "LN", CL: "Clpb", LT: "LT", FR: "FR", I: "I", DU: "DU", N: "N", E: "E", SI: "SI", ASI: "ASI", SN: "SN", AN: "N" };
    // 行列の書き方（M3D 16個 / MX 6個 / オブジェクト）は、ファイルで使われているものに合わせる
    this.matrixStyle = this._detectMatrixStyle();
  }

  _detectMatrixStyle() {
    const names = ["", ...this.symbolNames()];
    for (const n of names)
      for (const layer of this.layers(n))
        for (const f of this.frames(layer))
          for (const e of f[this.K.E] || []) {
            const o = this.body(e);
            if (o?.Matrix3D) return Array.isArray(o.Matrix3D) ? "m3dArray" : "m3dObject";
            if (o?.M3D) return "m3d";
            if (o?.MX) return "mx";
          }
    return this.legacy ? "m3dObject" : "mx";
  }

  // ---------- シンボル ----------
  symbolList(create = false) {
    if (this.legacy) {
      if (create) this.data.SYMBOL_DICTIONARY ||= { Symbols: [] };
      return this.data.SYMBOL_DICTIONARY?.Symbols || [];
    }
    if (create) (this.data.SD ||= { S: [] }).S ||= [];
    return this.data.SD?.S || [];
  }
  symbolNames() {
    return this.symbolList().map((s) => s[this.K.SN]);
  }
  symbol(name) {
    return this.symbolList().find((s) => s[this.K.SN] === name);
  }
  get rootName() {
    const a = this.legacy ? this.data.ANIMATION : this.data.AN;
    return a[this.K.SN] || a[this.K.AN] || "Main";
  }
  timeline(name = "") {
    const owner = name ? this.symbol(name) : this.legacy ? this.data.ANIMATION : this.data.AN;
    return owner?.[this.K.TL];
  }
  layers(name = "") {
    const tl = this.timeline(name);
    return tl ? (tl[this.K.L] ||= []) : [];
  }

  get fps() {
    return Number(this.legacy ? this.data.metadata?.framerate : this.data.MD?.FRT) || 24;
  }
  set fps(v) {
    if (this.legacy) (this.data.metadata ||= {}).framerate = v;
    else (this.data.MD ||= {}).FRT = v;
  }

  // ---------- レイヤー ----------
  layerName(layer) {
    return layer[this.K.LN] ?? "";
  }
  layerKind(layer) {
    const t = String(layer[this.K.LT] ?? layer.Layer_type ?? "").toLowerCase();
    return t === "clp" || t === "clipper" ? "mask" : t === "fld" || t === "folder" ? "folder" : "normal";
  }
  clippedBy(layer) {
    return layer[this.K.CL];
  }
  uniqueLayerName(symbolName, base) {
    const used = new Set(this.layers(symbolName).map((l) => this.layerName(l)));
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base} ${i}`;
    return name;
  }
  addLayer(symbolName, at = 0, base = "Layer") {
    const layers = this.layers(symbolName);
    const len = this.length(symbolName);
    const layer = { [this.K.LN]: this.uniqueLayerName(symbolName, base), [this.K.FR]: [this.blankFrame(0, len)] };
    layers.splice(at, 0, layer);
    return layer;
  }
  renameLayer(symbolName, layer, name) {
    const old = this.layerName(layer);
    layer[this.K.LN] = name;
    for (const l of this.layers(symbolName)) if (l[this.K.CL] === old) l[this.K.CL] = name; // マスクの参照も直す
  }
  removeLayer(symbolName, index) {
    const layers = this.layers(symbolName);
    const [gone] = layers.splice(index, 1);
    for (const l of layers) if (gone && l[this.K.CL] === this.layerName(gone)) delete l[this.K.CL];
  }

  // ---------- キーフレーム ----------
  blankFrame(start, duration) {
    return { [this.K.I]: start, [this.K.DU]: Math.max(1, duration), [this.K.E]: [] };
  }
  frames(layer) {
    return (layer[this.K.FR] ||= []);
  }
  start(f) {
    return Number(f[this.K.I]) || 0;
  }
  dur(f) {
    return Math.max(1, Number(f[this.K.DU]) || 1);
  }
  end(f) {
    return this.start(f) + this.dur(f);
  }
  elements(f) {
    return (f[this.K.E] ||= []);
  }
  label(f) {
    return f[this.K.N] || "";
  }
  setLabelOf(f, name) {
    if (name) f[this.K.N] = name;
    else delete f[this.K.N];
  }
  keyAt(layer, frame) {
    return this.frames(layer).find((f) => this.start(f) <= frame && frame < this.end(f)) || null;
  }
  layerLength(layer) {
    return Math.max(0, ...this.frames(layer).map((f) => this.end(f)));
  }
  length(symbolName = "") {
    return Math.max(1, ...this.layers(symbolName).map((l) => this.layerLength(l)));
  }

  /** 並べ直して、すき間を空のキーフレームで埋める（編集の前後に呼んで、常に 0 から連続にする） */
  normalize(layer) {
    const list = this.frames(layer);
    list.sort((a, b) => this.start(a) - this.start(b));
    let at = 0;
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const s = this.start(f);
      if (s > at) {
        list.splice(i, 0, this.blankFrame(at, s - at));
        at = s;
        continue;
      }
      f[this.K.I] = at;
      f[this.K.DU] = this.dur(f);
      at += f[this.K.DU];
    }
  }
  _renumber(layer) {
    let at = 0;
    for (const f of this.frames(layer)) {
      f[this.K.I] = at;
      at += this.dur(f);
    }
  }
  /** frame の位置がキーフレームの切れ目になるように分割する。後ろ側（frame から始まる方）を返す */
  split(layer, frame) {
    this.normalize(layer);
    const len = this.layerLength(layer);
    const list = this.frames(layer);
    if (frame >= len) {
      if (frame > len) {
        const last = list[list.length - 1];
        if (last) last[this.K.DU] = this.dur(last) + (frame - len);
        else list.push(this.blankFrame(0, frame));
      }
      return null;
    }
    const f = this.keyAt(layer, frame);
    if (this.start(f) === frame) return f;
    const second = clone(f);
    delete second[this.K.N]; // ラベルは前側にだけ残す
    delete second.SND;
    second[this.K.I] = frame;
    second[this.K.DU] = this.end(f) - frame;
    f[this.K.DU] = frame - this.start(f);
    list.splice(list.indexOf(f) + 1, 0, second);
    return second;
  }
  /** F6 / F7: frame にキーフレームを作る */
  insertKey(layer, frame, blank = false) {
    this.normalize(layer);
    const before = this.keyAt(layer, frame);
    const tail = before ? null : this.frames(layer).at(-1);
    let f = this.split(layer, frame);
    if (!f) {
      f = this.blankFrame(frame, 1);
      if (tail && !blank) f[this.K.E] = clone(this.elements(tail));
      this.frames(layer).push(f);
    }
    if (blank) f[this.K.E] = [];
    return f;
  }
  /** Shift+F6: キーフレームを消して、前のキーフレームを延ばす */
  clearKey(layer, frame) {
    this.normalize(layer);
    const f = this.keyAt(layer, frame);
    if (!f) return;
    const list = this.frames(layer);
    const i = list.indexOf(f);
    if (i === 0) {
      f[this.K.E] = [];
      delete f[this.K.N];
      return;
    }
    list[i - 1][this.K.DU] = this.dur(list[i - 1]) + this.dur(f);
    list.splice(i, 1);
  }
  /** F5: frame を含むキーフレームを count コマ延ばす（後ろはずれる） */
  insertFrames(layer, frame, count = 1) {
    this.normalize(layer);
    const f = this.keyAt(layer, frame);
    if (f) f[this.K.DU] = this.dur(f) + count;
    else {
      const last = this.frames(layer).at(-1);
      const need = frame + 1 - this.layerLength(layer);
      if (last) last[this.K.DU] = this.dur(last) + need;
      else this.frames(layer).push(this.blankFrame(0, need));
    }
    this._renumber(layer);
  }
  /** Shift+F5 */
  removeFrames(layer, frame) {
    this.normalize(layer);
    const f = this.keyAt(layer, frame);
    if (!f) return;
    const list = this.frames(layer);
    if (this.dur(f) > 1) f[this.K.DU] = this.dur(f) - 1;
    else if (list.length > 1) list.splice(list.indexOf(f), 1);
    this._renumber(layer);
  }
  setDuration(layer, key, duration) {
    key[this.K.DU] = Math.max(1, duration);
    this._renumber(layer);
  }
  /** キーフレームの左端（前との切れ目）を動かす。全体の長さは変わらない */
  moveBoundary(layer, key, newStart) {
    const list = this.frames(layer);
    const i = list.indexOf(key);
    if (i <= 0) return;
    const prev = list[i - 1];
    const s = Math.max(this.start(prev) + 1, Math.min(newStart, this.end(key) - 1));
    const end = this.end(key);
    prev[this.K.DU] = s - this.start(prev);
    key[this.K.I] = s;
    key[this.K.DU] = end - s;
  }
  /** [start, start+duration) を payload（キーフレーム）で上書きする */
  putRange(layer, start, duration, payload) {
    this.split(layer, start);
    this.split(layer, start + duration);
    const list = this.frames(layer).filter((f) => this.end(f) <= start || this.start(f) >= start + duration);
    const f = clone(payload);
    f[this.K.I] = start;
    f[this.K.DU] = duration;
    list.push(f);
    layer[this.K.FR] = list;
    this.normalize(layer);
    return f;
  }
  /** キーフレームを丸ごと別の位置（別レイヤーも可）へ移す */
  moveKey(fromLayer, key, toLayer, newStart) {
    const data = clone(key);
    const duration = this.dur(key);
    const oldStart = this.start(key);
    const wasLast = this.end(key) >= this.layerLength(fromLayer);
    const blank = this.blankFrame(oldStart, duration);
    const list = this.frames(fromLayer);
    list[list.indexOf(key)] = blank;
    const placed = this.putRange(toLayer, Math.max(0, newStart), duration, data);
    // 末尾から移して残った空のキーは、長さが伸び続けないように取り除く
    if (wasLast) {
      const l = this.frames(fromLayer);
      while (l.length > 1 && !this.elements(l.at(-1)).length && !this.label(l.at(-1)) && this.start(l.at(-1)) >= oldStart && l.at(-1) !== placed) l.pop();
    }
    return placed;
  }

  // ---------- フレームラベル（= V-Slice のアニメ名） ----------
  labels(symbolName = "") {
    const out = [];
    this.layers(symbolName).forEach((layer, li) => {
      for (const f of this.frames(layer)) if (this.label(f)) out.push({ layer, li, key: f, name: this.label(f), start: this.start(f), dur: this.dur(f) });
    });
    return out.sort((a, b) => a.start - b.start);
  }
  labelAt(symbolName, frame) {
    return this.labels(symbolName).find((l) => l.start <= frame && frame < l.start + l.dur) || null;
  }
  /** ラベル用のレイヤー。無ければ一番上に作る */
  labelLayer(symbolName = "") {
    return this.labels(symbolName)[0]?.layer || this.layers(symbolName).find((l) => /^(labels?|framelabels?|ラベル)$/i.test(this.layerName(l))) || this.addLayer(symbolName, 0, "Labels");
  }
  /** frame にラベルを付ける。duration を省くと、次のラベルの手前（無ければ末尾）まで */
  addLabel(symbolName, frame, name, duration) {
    const layer = this.labelLayer(symbolName);
    this.split(layer, frame);
    let f = this.keyAt(layer, frame);
    if (!f) {
      f = this.blankFrame(frame, duration || 1);
      this.frames(layer).push(f);
    }
    const total = this.length(symbolName);
    const next = this.labels(symbolName).find((l) => l.start > frame)?.start ?? total;
    const want = Math.max(1, duration || next - frame);
    const data = clone(f);
    data[this.K.N] = name;
    return this.putRange(layer, frame, want, data);
  }
  /** ラベルの区間を移動・伸縮する（絵は動かさず、ラベルのキーフレームだけを置き直す） */
  setLabelRange(symbolName, layer, key, start, duration) {
    const name = this.label(key);
    if (this.elements(key).length) {
      // 絵と同じキーフレームに付いたラベル: 中身を壊さないよう、ラベル専用レイヤーへ移してから置く
      delete key[this.K.N];
      layer = this.layers(symbolName).find((l) => l !== layer && this.frames(l).every((f) => !this.elements(f).length)) || this.addLayer(symbolName, 0, "Labels");
    } else delete key[this.K.N];
    const data = this.blankFrame(0, 1);
    data[this.K.N] = name;
    return { layer, key: this.putRange(layer, Math.max(0, start), Math.max(1, duration), data) };
  }

  // ---------- 要素 ----------
  isSymbol(e) {
    return !!e?.[this.K.SI];
  }
  body(e) {
    return e?.[this.K.SI] || e?.[this.K.ASI];
  }
  ref(e) {
    return this.isSymbol(e) ? e[this.K.SI][this.K.SN] : String(this.body(e)?.[this.K.N] ?? "");
  }
  setRef(e, name) {
    this.body(e)[this.isSymbol(e) ? this.K.SN : this.K.N] = name;
  }
  matrix(e) {
    const o = this.body(e);
    const m = o?.MX || o?.M3D || o?.Matrix3D;
    if (!m) return IDENTITY();
    if (Array.isArray(m)) return m.length === 16 ? [m[0], m[1], m[4], m[5], m[12], m[13]].map(Number) : m.map(Number);
    return [m.m00 ?? 1, m.m01 ?? 0, m.m10 ?? 0, m.m11 ?? 1, m.m30 ?? 0, m.m31 ?? 0].map(Number);
  }
  setMatrix(e, m) {
    const o = this.body(e);
    const [a, b, c, d, tx, ty] = m.map((v) => Math.round(v * 1e6) / 1e6);
    const array16 = () => [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, tx, ty, 0, 1];
    const style = o.MX ? "mx" : o.M3D ? "m3d" : o.Matrix3D ? (Array.isArray(o.Matrix3D) ? "m3dArray" : "m3dObject") : this.matrixStyle;
    if (style === "mx") o.MX = [a, b, c, d, tx, ty];
    else if (style === "m3d") o.M3D = array16();
    else if (style === "m3dArray") o.Matrix3D = array16();
    else o.Matrix3D = { m00: a, m01: b, m02: 0, m03: 0, m10: c, m11: d, m12: 0, m13: 0, m20: 0, m21: 0, m22: 1, m23: 0, m30: tx, m31: ty, m32: 0, m33: 1 };
    delete o.DecomposedMatrix; // 行列と食い違うので消す
  }
  /** シンボルの設定（ループ方式・開始フレーム・種類・インスタンス名・不透明度） */
  instance(e) {
    const o = e[this.K.SI];
    const L = this.legacy;
    const loop = String((L ? o.loop : o.LP) || "LP").toLowerCase();
    const type = String((L ? o.symbolType : o.ST) || "G").toLowerCase().replace(/[\s_]/g, "");
    const color = L ? o.color : o.C;
    const mode = String(color?.M ?? color?.mode ?? "").toLowerCase();
    return {
      loop: loop === "po" || loop === "playonce" ? "po" : loop === "sf" || loop === "singleframe" ? "sf" : "lp",
      firstFrame: Number(L ? o.firstFrame : o.FF) || 0,
      type: type === "mc" || type === "movieclip" ? "mc" : type === "b" || type === "button" ? "b" : "g",
      name: (L ? o.Instance_Name : o.IN) || "",
      alpha: !color ? 1 : mode === "ca" || mode === "alpha" || mode === "ad" || mode === "advanced" ? Number(color.AM ?? color.alphaMultiplier ?? 1) : null,
    };
  }
  setInstance(e, key, value) {
    const o = e[this.K.SI];
    const L = this.legacy;
    if (key === "loop") o[L ? "loop" : "LP"] = L ? { lp: "loop", po: "playonce", sf: "singleframe" }[value] : value.toUpperCase();
    else if (key === "firstFrame") o[L ? "firstFrame" : "FF"] = Math.max(0, Math.round(value));
    else if (key === "type") o[L ? "symbolType" : "ST"] = L ? { g: "graphic", mc: "movieclip", b: "button" }[value] : value.toUpperCase();
    else if (key === "name") o[L ? "Instance_Name" : "IN"] = value;
    else if (key === "alpha") {
      const k = L ? "color" : "C";
      const c = o[k];
      const advanced = c && /^(ad|advanced)$/i.test(c.M ?? c.mode ?? "");
      if (advanced) c[c.AM !== undefined || !L ? "AM" : "alphaMultiplier"] = value;
      else if (value >= 1) delete o[k];
      else o[k] = L ? { mode: "Alpha", alphaMultiplier: value } : { M: "CA", AM: value };
    }
  }
  pivot(e) {
    const o = this.body(e);
    const p = o?.TRP || o?.transformationPoint;
    return p ? { x: Number(p.x) || 0, y: Number(p.y) || 0 } : null;
  }
  newSymbolElement(name, matrix, pivot) {
    const point = { x: Math.round(pivot.x * 100) / 100, y: Math.round(pivot.y * 100) / 100 };
    const body = this.legacy ? { SYMBOL_name: name, Instance_Name: "", symbolType: "graphic", firstFrame: 0, loop: "loop", transformationPoint: point } : { SN: name, IN: "", ST: "G", FF: 0, TRP: point, LP: "LP" };
    const e = { [this.K.SI]: body };
    this.setMatrix(e, matrix);
    return e;
  }
  newSpriteElement(name, matrix) {
    const e = { [this.K.ASI]: { [this.K.N]: String(name) } };
    this.setMatrix(e, matrix);
    return e;
  }

  // ---------- シンボルの管理 ----------
  /** 全部のタイムラインの全要素を順に処理する */
  eachElement(fn) {
    for (const owner of ["", ...this.symbolNames()]) for (const layer of this.layers(owner)) for (const f of this.frames(layer)) for (const e of this.elements(f)) fn(e, owner, f);
  }
  /** シンボル name の中に target が（何段目でも）含まれるか。自分自身も true（入れ子のループ防止） */
  contains(name, target, seen = new Set()) {
    if (name === target) return true;
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return this.layers(name).some((l) => this.frames(l).some((f) => this.elements(f).some((e) => this.isSymbol(e) && this.contains(this.ref(e), target, seen))));
  }
  uniqueSymbolName(base) {
    const used = new Set(this.symbolNames());
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base} ${i}`;
    return name;
  }
  createSymbol(name, layers) {
    const s = { [this.K.SN]: this.uniqueSymbolName(name), [this.K.TL]: { [this.K.L]: layers || [{ [this.K.LN]: "Layer", [this.K.FR]: [this.blankFrame(0, 1)] }] } };
    this.symbolList(true).push(s);
    return s[this.K.SN];
  }
  duplicateSymbol(name) {
    const copy = clone(this.symbol(name));
    copy[this.K.SN] = this.uniqueSymbolName(name + " copy");
    this.symbolList(true).push(copy);
    return copy[this.K.SN];
  }
  renameSymbol(old, name) {
    this.eachElement((e) => {
      if (this.isSymbol(e) && this.ref(e) === old) this.setRef(e, name);
    });
    this.symbol(old)[this.K.SN] = name;
  }
  symbolUses(name) {
    const owners = [];
    this.eachElement((e, owner) => {
      if (this.isSymbol(e) && this.ref(e) === name) owners.push(owner || this.rootName);
    });
    return owners;
  }
  removeSymbol(name) {
    const list = this.symbolList();
    list.splice(list.indexOf(this.symbol(name)), 1);
  }
}
