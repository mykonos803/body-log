'use strict';
// ---- 規則：項目、拍照角度、量測 ----
const ITEMS = {
  骨盆: { angles: ['正面', '左側', '背面', '右側'], sizes: ['骨盆上', '骨盆下'], nums: [] },
  腹直肌: { angles: ['正面', '左45', '左90', '背面', '右90', '右45'], sizes: ['肚臍上', '肚臍中', '肚臍下'], nums: ['幾指分離'] },
  泌乳: { angles: [], sizes: [], nums: [] },
  SPA: { angles: [], sizes: [], nums: [] },
};
const TIPS = { 正面: '面對鏡頭，腳尖對準 0 度', 背面: '背對鏡頭，腳跟對準 0 度', 左側: '往左轉到正側面', 右側: '往右轉到正側面', 左45: '往左轉，對準踏墊 45 度', 左90: '往左轉到正側面', 右90: '往右轉到正側面', 右45: '往右轉，對準踏墊 45 度' };
const MINUTES = 50;
const PHASE = { before: '課前', after: '課後' };
const SAFETY = ['wound', 'doc'];

const pad = (n) => String(n).padStart(2, '0');
const iso = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const ymd = (s) => (s ? s.slice(2).replace(/-/g, '') : '');
const md = (s) => (s ? `${+s.slice(5, 7)}/${+s.slice(8, 10)}` : '');
const days = (a, b) => Math.round((Date.UTC(...a.split('-').map((x, i) => +x - (i === 1))) - Date.UTC(...b.split('-').map((x, i) => +x - (i === 1)))) / 864e5);
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const addMin = (t, m) => { const [h, n] = t.split(':').map(Number); const x = h * 60 + n + m; return `${pad(Math.floor(x / 60) % 24)}:${pad(x % 60)}`; };
const toMin = (t) => { const [h, n] = t.split(':').map(Number); return h * 60 + n; };

// ---- 價格 ----
const tiersOf = (center) => [...(center?.prices || [])].sort((a, b) => a.n - b.n);
// n 堂的定價：先套用不超過 n 的最大方案，超出的堂數用均價，但不高於單堂價
function listPrice(center, n) {
  const t = tiersOf(center).filter((x) => x.n <= n).pop();
  if (!t) return null;
  return Math.round(t.p + (n - t.n) * unitPrice(center, t.n, t.p));
}
function unitPrice(center, n, amount) {
  const one = tiersOf(center).find((x) => x.n === 1);
  return Math.min(amount / n, one ? one.p : Infinity);
}
// 加購選項：回傳 [{to, add, pay, why}]
function upsell(center, n, amount, today, left) {
  if (!center || !(n > 0) || !(amount >= 0) || (left && left < today)) return [];
  const out = [];
  const tiers = tiersOf(center);
  const next = tiers.filter((x) => x.n > n && x.p > amount);
  if (center.single && n > 1) {
    const u = Math.round(unitPrice(center, n, amount));
    for (const k of [1, 2]) if (!tiers.some((x) => x.n > n && x.n <= n + k)) out.push({ to: n + k, add: k, pay: u * k, why: `每堂 ${money(u)} × ${k} 堂` });
  }
  for (const t of next) out.push({ to: t.n, add: t.n - n, pay: t.p - amount, why: `${money(t.p)} − 已付 ${money(amount)}` });
  return out;
}

// ---- 堂數與次數 ----
const order = (a, b) => (a.date + (a.time || '') + a.id < b.date + (b.time || '') + b.id ? -1 : 1);
const nth = (s, all) => all.filter((x) => x.cid === s.cid && x.item === s.item).sort(order).findIndex((x) => x.id === s.id) + 1;
const left = (c, all) => c.lessons - (c.prior || 0) - all.filter((x) => x.cid === c.id).length;
// 一位客戶可以有多筆課程。舊資料只有一筆，打開時自動轉成清單；客戶身上的堂數與金額都由清單加總
function syncCourses(c) {
  if (!Array.isArray(c.courses) || !c.courses.length) c.courses = [{ id: 'c1', center: c.center, items: [], buy: c.buy || '', first: c.first || '', lessons: c.lessons, amount: c.amount, got: '', prior: c.prior || 0, pay: c.pay || '', last5: c.last5 || '' }];
  const k = c.courses, z = k[k.length - 1];
  return Object.assign(c, { center: z.center, lessons: k.reduce((a, x) => a + x.lessons, 0), amount: k.reduce((a, x) => a + x.amount, 0), prior: k[0].prior || 0 });
}
// 依日期把服務紀錄分到各筆課程，算出已排堂數和實際拿到金額（課程有填就用課程的，沒填就加總各堂）
function courseSum(c, all) {
  const out = c.courses.map((k) => ({ k, used: k.prior || 0, list: [], got: null })); let i = 0;
  for (const s of all.filter((x) => x.cid === c.id).sort(order)) { while (i < out.length - 1 && out[i].used >= out[i].k.lessons) i++; out[i].used++; out[i].list.push(s); }
  for (const x of out) { const g = x.list.filter((s) => s.got !== undefined && s.got !== ''); x.got = x.k.got !== '' && x.k.got !== undefined ? +x.k.got : g.length ? g.reduce((a, s) => a + +s.got, 0) : null; }
  return out;
}
const phases = (s) => (s.before ? ['before', 'after'] : ['after']);
const shotsOf = (item) => [...ITEMS[item].angles, ...ITEMS[item].sizes];
const pkey = (sid, phase, shot) => [sid, phase, shot].join('|');
const needKeys = (s) => phases(s).flatMap((p) => shotsOf(s.item).map((x) => pkey(s.id, p, x)));
// 課前基準：同一位客戶、同一項目，第一次拍的課前照
const baseline = (s, all) => all.filter((x) => x.cid === s.cid && x.item === s.item && x.before && (x.id === s.id || order(x, s) < 0)).sort(order)[0] || null;

const CN = '一二三四五六七八九十';
const lineName = (c, center, prefix, k = c.courses?.at(-1) || c) => `${prefix || ''}${k.lessons <= 10 ? CN[k.lessons - 1] || '' : k.lessons}${ymd(k.first || c.courses?.map((x) => x.first).filter(Boolean).at(-1))}${center?.short || ''}${c.room || ''}${c.name}${c.birth ? c.birth.slice(5).replace('-', '') : ''}`;
function nextId(code, clients) {
  const nums = clients.filter((c) => c.id.startsWith(code) && /^\d+$/.test(c.id.slice(code.length))).map((c) => +c.id.slice(code.length));
  return code + String(Math.max(0, ...nums) + 1).padStart(3, '0');
}
const safe = (s) => String(s).replace(/[\\/:*?"<>|\s]+/g, '_');
const photoName = (s, n, phase, shot) => `${s.cid}_${s.item}_${ymd(s.date)}_第${n}次_${phase === 'before' ? '前' : '後'}_${ITEMS[s.item].sizes.includes(shot) ? '尺寸' : ''}${shot}.jpg`;

// ---- ZIP（不壓縮，照片本來就壓過） ----
const CRC = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
const crc32 = (u) => { let c = 0xffffffff; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
async function makeZip(files) {
  const enc = new TextEncoder(), parts = [], dir = []; let off = 0;
  const u32 = [0xffffffff];
  for (const { name, blob } of files) {
    const nm = enc.encode(name), data = new Uint8Array(await blob.arrayBuffer()), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true); h.setUint16(12, 0x21, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true);
    const d = new DataView(new ArrayBuffer(46));
    d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x800, true); d.setUint16(14, 0x21, true);
    d.setUint32(16, crc, true); d.setUint32(20, data.length, true); d.setUint32(24, data.length, true); d.setUint16(28, nm.length, true); d.setUint32(42, off, true);
    parts.push(h, nm, blob); dir.push(d, nm); off += 30 + nm.length + data.length;
    if (off > u32[0]) throw new Error('備份檔超過 4 GB，請改用「只備份新照片」');
  }
  const size = dir.reduce((a, x) => a + x.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  if (files.length > 65535) throw new Error('照片太多，請改用「只備份新照片」');
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...dir, e], { type: 'application/zip' });
}
async function readZip(blob) {
  const bad = () => new Error('這個檔案不是這個 App 的備份檔');
  const tail = new DataView(await blob.slice(Math.max(0, blob.size - 22)).arrayBuffer());
  if (tail.byteLength < 22 || tail.getUint32(0, true) !== 0x06054b50) throw bad();
  const count = tail.getUint16(10, true), size = tail.getUint32(12, true), off = tail.getUint32(16, true);
  const dir = new DataView(await blob.slice(off, off + size).arrayBuffer()), dec = new TextDecoder(), out = new Map();
  for (let i = 0, p = 0; i < count; i++) {
    if (dir.getUint32(p, true) !== 0x02014b50) throw bad();
    const len = dir.getUint32(p + 20, true), nl = dir.getUint16(p + 28, true), xl = dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true), at = dir.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nl));
    const lh = new DataView(await blob.slice(at, at + 30).arrayBuffer());
    const start = at + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    out.set(name, { crc: dir.getUint32(p + 16, true), blob: blob.slice(start, start + len) });
    p += 46 + nl + xl;
  }
  return out;
}
// 從照片檔（JPG、HEIC）讀出原本的拍攝時間，讀不到回傳 0
function exifTime(buf) {
  const u = new Uint8Array(buf), d = new DataView(buf);
  for (let p = u.indexOf(0x45); p >= 0 && p + 20 < u.length; p = u.indexOf(0x45, p + 1)) {
    if (d.getUint32(p) !== 0x45786966 || d.getUint16(p + 4) !== 0) continue;
    const t = p + 6, bo = d.getUint16(t); if (bo !== 0x4949 && bo !== 0x4d4d) continue;
    try {
      const le = bo === 0x4949, u16 = (o) => d.getUint16(t + o, le), u32 = (o) => d.getUint32(t + o, le);
      const find = (ifd, tag) => { for (let i = 0, n = u16(ifd); i < n; i++) if (u16(ifd + 2 + i * 12) === tag) return u32(ifd + 10 + i * 12); return 0; };
      const sub = find(u32(4), 0x8769), at = sub && (find(sub, 0x9003) || find(sub, 0x9004)); if (!at) continue;
      const m = String.fromCharCode(...u.subarray(t + at, t + at + 19)).match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
      if (m && +m[1] > 1990) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() || 0;
    } catch { /* 格式不完整，繼續找 */ }
  }
  return 0;
}
// 檔名帶時間的照片，例如 IMG_20270101_143200.jpg
function nameTime(name) {
  const m = String(name).match(/(?:^|\D)(20\d\d)[-_]?(\d\d)[-_]?(\d\d)[-_ ](\d\d)[-_.]?(\d\d)[-_.]?(\d\d)/); if (!m) return 0;
  const [, y, mo, da, h, mi, se] = m.map(Number); return mo >= 1 && mo <= 12 && da >= 1 && da <= 31 && h < 24 && mi < 60 && se < 60 ? new Date(y, mo - 1, da, h, mi, se).getTime() : 0;
}
if (typeof module !== 'undefined') module.exports = { ITEMS, listPrice, upsell, nth, left, baseline, lineName, nextId, days, addMin, makeZip, readZip, crc32, photoName, needKeys, exifTime, nameTime, syncCourses, courseSum };
