/* ============================================================
   states/animate/partsIO.js — パーツの書き出しと復元（ZIP / PNG）
   ------------------------------------------------------------
   pages : [{ image, json, png: ファイル名, map: ファイル名, path, origin }]  spritemap 1 枚が 1 ページ
   ZIP の中身は atlas_parts/<パーツ名>.png と atlas_manifest.json（旧版の ZIP もそのまま復元できる）
   ============================================================ */
import { crc32 } from "../chart/zip.js";

const spritesOf = (page) => (page.json?.ATLAS?.SPRITES || []).map((x) => x.SPRITE || x);

/** 回転して詰められているパーツは、元の向きに戻した canvas にする */
export function spriteCanvas(image, sp) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, sp.rotated ? sp.h : sp.w);
  c.height = Math.max(1, sp.rotated ? sp.w : sp.h);
  const g = c.getContext("2d");
  if (sp.rotated) g.transform(0, -1, 1, 0, 0, sp.w);
  g.drawImage(image, sp.x, sp.y, sp.w, sp.h, 0, 0, sp.w, sp.h);
  return c;
}

export const canvasBlob = (c) => new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(Error("PNG生成失敗"))), "image/png"));

export function saveDirect(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function findSprite(pages, name) {
  for (const page of pages) {
    const sprite = spritesOf(page).find((s) => String(s.name) === String(name));
    if (sprite) return { page, sprite };
  }
  return null;
}
export const allSprites = (pages) => pages.flatMap((page) => spritesOf(page).map((sprite) => ({ page, sprite })));

const digest = async (blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((x) => x.toString(16).padStart(2, "0")).join("");

function makeZip(items) {
  const enc = new TextEncoder(),
    locals = [],
    central = [];
  let offset = 0;
  for (const [filename, bytes] of items) {
    const name = enc.encode(filename),
      crc = crc32(bytes);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, bytes.length, true);
    lh.setUint32(22, bytes.length, true);
    lh.setUint16(26, name.length, true);
    locals.push(lh, name, bytes);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, bytes.length, true);
    ch.setUint32(24, bytes.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch, name);
    offset += 30 + name.length + bytes.length;
  }
  const cdSize = items.reduce((a, [n]) => a + 46 + enc.encode(n).length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, items.length, true);
  end.setUint16(10, items.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...locals, ...central, end], { type: "application/zip" });
}

async function readZip(file) {
  const b = await file.arrayBuffer(),
    v = new DataView(b),
    u8 = new Uint8Array(b);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--)
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw Error("ZIPの終了レコードが見つかりません。");
  const count = v.getUint16(eocd + 10, true),
    out = new Map();
  let pos = v.getUint32(eocd + 16, true);
  for (let i = 0; i < count; i++) {
    if (v.getUint32(pos, true) !== 0x02014b50) throw Error("ZIP中央ディレクトリが不正です。");
    const method = v.getUint16(pos + 10, true),
      csize = v.getUint32(pos + 20, true),
      nlen = v.getUint16(pos + 28, true),
      elen = v.getUint16(pos + 30, true),
      clen = v.getUint16(pos + 32, true),
      lo = v.getUint32(pos + 42, true);
    const name = new TextDecoder().decode(u8.slice(pos + 46, pos + 46 + nlen));
    pos += 46 + nlen + elen + clen;
    if (name.endsWith("/")) continue;
    const start = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true);
    const raw = u8.slice(start, start + csize);
    if (method === 0) out.set(name, raw);
    else if (method === 8) {
      if (typeof DecompressionStream === "undefined") throw Error("このブラウザはZIPのDEFLATE展開に対応していません。");
      out.set(name, new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer()));
    } else throw Error("未対応のZIP圧縮方式です: " + method);
  }
  return out;
}

/** ZIP の中のファイル名 = パーツ名（例: 0006.png）。使えない文字は置き換え、重なったら番号を足す */
function partFileName(name, used) {
  const base = String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_") || "part";
  let file = base + ".png";
  for (let n = 2; used.has(file.toLowerCase()); n++) file = `${base}_${n}.png`;
  used.add(file.toLowerCase());
  return file;
}

/** 選んだパーツ名を ZIP で保存する。戻り値 = 個数 */
export async function exportPartsZip(pages, names) {
  const targets = allSprites(pages).filter((t) => names.has(String(t.sprite.name)));
  if (!targets.length) throw Error("パーツを1つ以上選択してください。");
  const files = [],
    manifest = { version: 2, sprites: [] },
    used = new Set();
  for (let i = 0; i < targets.length; i++) {
    const { page, sprite } = targets[i],
      file = partFileName(sprite.name, used),
      blob = await canvasBlob(spriteCanvas(page.image, sprite));
    files.push(["atlas_parts/" + file, new Uint8Array(await blob.arrayBuffer())]);
    manifest.sprites.push({ name: String(sprite.name), file, x: sprite.x, y: sprite.y, w: sprite.w, h: sprite.h, original_sha256: await digest(blob) });
  }
  files.push(["atlas_manifest.json", new TextEncoder().encode(JSON.stringify(manifest, null, 2))]);
  saveDirect(makeZip(files), "atlas_parts_selected.zip");
  return targets.length;
}

/** 1 ページを、差し替え画像を入れて詰め直す。新しい { image, json, blob } を返す（元の page は変えない） */
async function repackPage(page, replacements) {
  const items = spritesOf(page).map((sp) => {
    const canvas = replacements.get(String(sp.name)) || spriteCanvas(page.image, sp);
    return { sp, canvas, w: canvas.width, h: canvas.height };
  });
  const area = items.reduce((a, x) => a + (x.w + 4) * (x.h + 4), 0),
    maxW = Math.max(...items.map((x) => x.w));
  const width = Math.ceil(Math.max(maxW + 4, Math.min(4096, Math.sqrt(area) * 1.35)) / 64) * 64;
  let x = 2,
    y = 2,
    row = 0;
  for (const it of [...items].sort((a, b) => b.h - a.h)) {
    if (x + it.w + 2 > width && x > 2) {
      x = 2;
      y += row + 2;
      row = 0;
    }
    it.x = x;
    it.y = y;
    x += it.w + 2;
    row = Math.max(row, it.h);
  }
  const out = document.createElement("canvas");
  out.width = width;
  out.height = y + row + 2;
  const g = out.getContext("2d");
  for (const it of items) g.drawImage(it.canvas, it.x, it.y);
  const json = JSON.parse(JSON.stringify(page.json));
  json.ATLAS.SPRITES = items.map((it) => ({ SPRITE: { ...it.sp, x: it.x, y: it.y, w: it.w, h: it.h, rotated: false } }));
  if (json.meta) json.meta.size = { w: out.width, h: out.height };
  const blob = await canvasBlob(out);
  const image = new Image();
  image.src = URL.createObjectURL(blob);
  await image.decode();
  return { ...page, image, json, blob, dirty: true };
}

/** 編集済み PNG の入った ZIP を読み、変わったパーツだけ差し替える。{ pages, changed, missing } */
export async function restorePartsZip(pages, file) {
  const entries = await readZip(file);
  const mf = [...entries].find(([n]) => n.split("/").pop() === "atlas_manifest.json");
  if (!mf) throw Error("atlas_manifest.json がありません。");
  const manifest = JSON.parse(new TextDecoder().decode(mf[1]));
  if (!Array.isArray(manifest.sprites)) throw Error("Manifestのspritesがありません。");
  const byBase = new Map([...entries].map(([n, v]) => [n.split("/").pop(), v]));
  const perPage = new Map();
  let changed = 0,
    missing = 0;
  for (const item of manifest.sprites) {
    const found = findSprite(pages, item.name),
      bytes = byBase.get(item.file);
    if (!found || !bytes) {
      missing++;
      continue;
    }
    const blob = new Blob([bytes], { type: "image/png" });
    if (item.original_sha256 && (await digest(blob)) === item.original_sha256) continue;
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    bitmap.close?.();
    if (!perPage.has(found.page)) perPage.set(found.page, new Map());
    perPage.get(found.page).set(String(item.name), canvas);
    changed++;
  }
  const next = [];
  for (const page of pages) next.push(perPage.has(page) ? await repackPage(page, perPage.get(page)) : page);
  return { pages: next, changed, missing };
}
