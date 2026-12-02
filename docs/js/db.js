// ブラウザ内のデータベース（IndexedDB）。手法・日記・気分・メモ・画像など、量が多くなる個人の記録を置く。
// データはこの端末のこのブラウザにだけ残り、どこにも送らない（このファイルには通信の処理を書かない）。
// 保有・売買記録（positions）は今までどおり localStorage（store.js）に置き、記録の id でつなぐ。

export const DB_NAME = "stock-screener-diary";
const VERSION = 1;

// ストア（表）の一覧。key はそれぞれの記録の id
//   methods   … 手法
//   trades    … 取引ごとの日記（保有・記録の id と同じ id）
//   daily     … 日々の日記（id は日付 YYYY-MM-DD）
//   images    … 添付画像（{ id, type, data: ArrayBuffer }。Blob はブラウザによって保存できないことがあるので使わない）
//   templates … AI への質問テンプレート
//   answers   … AI の回答の保存
//   meta      … 初期データを入れたか、などの小さな設定
export const STORES = ["methods", "trades", "daily", "images", "templates", "answers", "meta"];

let dbName = DB_NAME;
let opening = null;

// テスト用: 別の名前のデータベースを使う
export function useDatabase(name) {
  if (opening) opening.then((db) => db.close()).catch(() => {});
  dbName = name;
  opening = null;
}

export function available() {
  return typeof indexedDB !== "undefined";
}

function open() {
  if (!available()) return Promise.reject(new Error("このブラウザでは記録用のデータベース（IndexedDB）が使えません。"));
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(failed(req.error));
      req.onblocked = () => reject(new Error("別のタブでこのアプリが開いているため、データベースを開けません。ほかのタブを閉じてください。"));
    });
    opening.catch(() => (opening = null));
  }
  return opening;
}

const failed = (err) => err || new Error("データベースの操作に失敗しました。");
const done = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(failed(req.error));
});
const finished = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(failed(tx.error));
  tx.onabort = () => reject(failed(tx.error));
});

export async function getAll(store) {
  const db = await open();
  return done(db.transaction(store).objectStore(store).getAll());
}

export async function get(store, id) {
  const db = await open();
  return (await done(db.transaction(store).objectStore(store).get(id))) ?? null;
}

export async function put(store, value) {
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(value);
  await finished(tx);
  return value;
}

export async function putMany(store, values) {
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  for (const value of values) tx.objectStore(store).put(value);
  await finished(tx);
}

export async function remove(store, id) {
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).delete(id);
  await finished(tx);
}

export async function clear(store) {
  const db = await open();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).clear();
  await finished(tx);
}

// 全部のストアを取り出す（エクスポート用）。skip に入れたストアは含めない
export async function dumpAll(skip = []) {
  const out = {};
  for (const name of STORES) if (!skip.includes(name)) out[name] = await getAll(name);
  return out;
}

// 読み込んだデータで置き換える（インポート用）。data にないストアはそのまま残す
export async function restoreAll(data) {
  const db = await open();
  const names = STORES.filter((name) => Array.isArray(data?.[name]));
  if (!names.length) return;
  const tx = db.transaction(names, "readwrite");
  for (const name of names) {
    const os = tx.objectStore(name);
    os.clear();
    for (const value of data[name]) os.put(value);
  }
  await finished(tx);
}
