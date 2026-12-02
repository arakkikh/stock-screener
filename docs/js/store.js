// ブラウザ内（localStorage）への保存。データはこの端末のこのブラウザにだけ残る。
import * as db from "./db.js";
const PREFIX = "screener:";

export const store = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  },
  remove(key) {
    localStorage.removeItem(PREFIX + key);
  },
};

// エクスポート用: このアプリが保存したデータをすべて取り出す
export function exportAll() {
  const data = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key.startsWith(PREFIX)) data[key.slice(PREFIX.length)] = JSON.parse(localStorage.getItem(key));
  }
  return { app: "stock-screener", version: 1, exportedAt: new Date().toISOString(), data };
}

// インポート用: 今のデータを消して、読み込んだデータに置き換える
export function importAll(payload) {
  if (!payload || payload.app !== "stock-screener" || typeof payload.data !== "object" || payload.data === null) {
    throw new Error("このアプリのエクスポートファイルではありません。");
  }
  if (payload.data.positions !== undefined && !Array.isArray(payload.data.positions)) {
    throw new Error("ファイルの中身が壊れています。");
  }
  const old = [];
  for (let i = 0; i < localStorage.length; i++) {
    if (localStorage.key(i).startsWith(PREFIX)) old.push(localStorage.key(i));
  }
  old.forEach((key) => localStorage.removeItem(key));
  for (const [key, value] of Object.entries(payload.data)) store.set(key, value);
}

// ------------------------------------------------------------ 日記・手法・画像も含めたバックアップ（フェーズ9）
// localStorage の中身に加えて、IndexedDB（db.js）の中身も入れる。画像は入れるかどうかを選べる。
const toBase64 = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const fromBase64 = (b64, type) => {
  const text = atob(b64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return new Blob([bytes], { type });
};

export async function exportBackup({ images = true } = {}) {
  const base = exportAll();
  const diary = await db.dumpAll(images ? [] : ["images"]);
  if (images) {
    diary.images = await Promise.all(
      diary.images.map(async ({ blob, ...rest }) => ({ ...rest, type: blob?.type || rest.type || "", base64: blob ? await toBase64(blob) : "" })),
    );
  }
  return { ...base, version: 2, diary, imagesIncluded: images };
}

// 読み込む。保有・記録は置き換え、日記などはファイルに入っているものだけ置き換える。
// 画像なしのファイル（または日記のない古いファイル）では、今ある画像・日記はそのまま残す
export async function importBackup(payload) {
  if (payload && payload.diary !== undefined && (typeof payload.diary !== "object" || payload.diary === null)) {
    throw new Error("ファイルの中身が壊れています。");
  }
  for (const [name, list] of Object.entries(payload?.diary ?? {})) {
    if (!db.STORES.includes(name) || !Array.isArray(list) || list.some((x) => !x || typeof x.id !== "string")) {
      throw new Error("ファイルの中身が壊れています。");
    }
  }
  importAll(payload);
  if (!payload.diary) return;
  const diary = { ...payload.diary };
  if (payload.imagesIncluded && Array.isArray(diary.images)) {
    diary.images = diary.images.map(({ base64, ...rest }) => ({ ...rest, blob: fromBase64(base64 || "", rest.type || "") }));
  } else {
    delete diary.images;
  }
  await db.restoreAll(diary);
}
