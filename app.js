'use strict';
const $ = (q, r = document) => r.querySelector(q), $$ = (q, r = document) => [...r.querySelectorAll(q)];
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let D = { clients: [], sessions: [], pm: new Map(), set: { centers: [], prefix: '' } };

// ---- 資料庫（只在這支手機） ----
let db;
const openDb = () => new Promise((ok, no) => {
  const r = indexedDB.open('body-log', 1);
  r.onupgradeneeded = () => { const d = r.result; for (const [n, k] of [['clients', 'id'], ['sessions', 'id'], ['pm', 'key'], ['photos', null], ['kv', null]]) d.createObjectStore(n, k ? { keyPath: k } : undefined); };
  r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); }; r.onerror = () => no(r.error);
});
const tx = (stores, fn) => new Promise((ok, no) => { const t = db.transaction(stores, 'readwrite'); let out; t.oncomplete = () => ok(out); t.onerror = t.onabort = () => no(t.error || new Error('儲存失敗')); out = fn(t); });
const get = (store, key) => new Promise((ok, no) => { const r = db.transaction(store).objectStore(store).get(key); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const all = (store) => new Promise((ok, no) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function load() {
  const [clients, sessions, pm, set] = await Promise.all([all('clients'), all('sessions'), all('pm'), get('kv', 'settings')]);
  clients.forEach(syncCourses);
  D = { clients, sessions, pm: new Map(pm.map((x) => [x.key, x])), set: set || { centers: [], prefix: '' } };
}
async function save(store, rec) {
  rec.u = Date.now();
  await tx([store], (t) => { t.objectStore(store).put(rec); });
  const list = D[store], i = list.findIndex((x) => x.id === rec.id);
  if (i < 0) list.push(rec); else list[i] = rec;
}
async function savePhoto(s, phase, shot, blob, taken) {
  const meta = { key: pkey(s.id, phase, shot), sid: s.id, cid: s.cid, phase, shot, at: Date.now(), taken: taken?.t || Date.now(), src: taken?.src || 'cam', saved: false };
  if (s.cmp?.adj) delete s.cmp.adj[`${shot}|${phase === 'before' ? 0 : 1}`];
  await tx(['pm', 'photos'], (t) => { t.objectStore('pm').put(meta); t.objectStore('photos').put(blob, meta.key); });
  D.pm.set(meta.key, meta);
  if (s.shared) { s.shared = null; await save('sessions', s); }
}
async function dropPhotos(keys) { await tx(['pm', 'photos'], (t) => keys.forEach((k) => { t.objectStore('pm').delete(k); t.objectStore('photos').delete(k); })); keys.forEach((k) => D.pm.delete(k)); }
async function dropSession(s) {
  await dropPhotos([...D.pm.values()].filter((p) => p.sid === s.id).map((p) => p.key));
  await tx(['sessions'], (t) => { t.objectStore('sessions').delete(s.id); });
  D.sessions = D.sessions.filter((x) => x.id !== s.id);
}

// ---- 小工具 ----
const client = (id) => D.clients.find((c) => c.id === id);
const sess = (id) => D.sessions.find((s) => s.id === id);
const center = (name) => D.set.centers.find((c) => c.name === name);
const go = (h) => { location.hash = h; };
let urls = [];
const url = (b) => { const u = URL.createObjectURL(b); urls.push(u); return u; };
let tt; const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.toggle('top', /^#\/(cam|edit2)\//.test(location.hash)); t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), 2600); };
const head = (title, back, sub = '') => `<div class="head">${back !== null ? `<a class="btn plain" href="${esc(back)}" aria-label="返回"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></a>` : ''}<div><h1>${esc(title)}</h1>${sub ? `<div class="mute">${esc(sub)}</div>` : ''}</div></div>`;
const tabs = (on) => `<nav class="tab"><div>${[['#/', '今天'], ['#/clients', '客戶'], ['#/backup', '備份'], ['#/set', '設定']].map(([h, t]) => `<a href="${h}" class="${t === on ? 'on' : ''}" ${t === on ? 'aria-current="page"' : ''}>${t}</a>`).join('')}</div></nav>`;
const field = (n, label, v = '', type = 'text', extra = '') => `<label class="f">${label}<input name="${n}" type="${type}" value="${esc(v)}" ${extra}></label>`;
const pick = (n, opts, v, multi) => `<div class="opts">${opts.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<label><input type="${multi ? 'checkbox' : 'radio'}" name="${n}" value="${esc(val)}" ${(multi ? (v || []).includes(val) : v === val) ? 'checked' : ''}><span>${esc(lab)}</span></label>`; }).join('')}</div>`;
const yn = (n, t, v) => `<div class="q" role="radiogroup" aria-label="${esc(t)}"><div class="t">${esc(t)}</div>${pick(n, [['y', '是'], ['n', '否']], v)}</div>`;
const hasPhotos = (s) => ITEMS[s.item].angles.length > 0;
function state(s) {
  const need = needKeys(s), have = need.filter((k) => D.pm.has(k)), mine = [...D.pm.values()].filter((p) => p.sid === s.id);
  return { need: need.length, have: have.length, shot: need.length > 0 && have.length === need.length, shared: !!s.shared, saved: mine.length > 0 && mine.every((p) => p.saved) };
}
const open = (s) => { if (!hasPhotos(s) || s.date > iso()) return false; const x = state(s); return !(x.shot && x.shared && x.saved); };
const unsaved = () => [...D.pm.values()].filter((p) => !p.saved);

// ---- 今天 ----
function vHome() {
  const t = iso(), today = D.sessions.filter((s) => s.date === t).sort(order), todo = D.sessions.filter(open).sort(order);
  const mon = new Date(); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7)); const a = iso(mon); mon.setDate(mon.getDate() + 6); const b = iso(mon);
  const week = D.sessions.filter((s) => s.date >= a && s.date <= b).length;
  const by = {}; today.forEach((s) => { const c = client(s.cid); (by[c?.center || '其他'] ||= []).push(s); });
  const line = (s, date) => { const c = client(s.cid), x = state(s), r = c ? left(c, D.sessions) : 0; return `<a class="card row" href="#/s/${s.id}"><div class="b" style="width:56px">${date ? md(s.date) : esc(s.time)}</div><div class="grow"><div class="b">${esc(c?.room)} ${esc(c?.name)}</div><div class="mute">${esc(s.item)}，第 ${nth(s, D.sessions)} 次${r <= 0 ? '，堂數已排完' : ''}</div></div><div class="mute">${!hasPhotos(s) ? '免拍照' : x.shot ? (x.shared ? (x.saved ? '完成' : '未備份') : '未傳') : `${x.have}/${x.need} 張`}</div></a>`; };
  app.innerHTML = `${head('今天 ' + today.length + ' 堂', null, `${+t.slice(5, 7)} 月 ${+t.slice(8)} 日，本週共 ${week} 堂`)}
  ${!D.set.centers.length ? `<div class="warn">第一次使用，請先到「設定」匯入設定檔，或自己新增月子中心。</div><a class="btn full dark" href="#/set">去設定</a>` : ''}
  ${unsaved().length ? `<a class="card hero between" href="#/backup"><div><div class="big">${unsaved().length} 張照片還沒備份</div><div class="mute">手機遺失或刪除 App，沒備份的就找不回來</div></div><span class="btn">去備份</span></a>` : ''}
  ${Object.entries(by).map(([k, v]) => `<h2>${esc(k)}</h2>${v.map((s) => line(s)).join('')}`).join('') || (D.set.centers.length ? '<div class="card mute">今天還沒有排課。</div>' : '')}
  ${todo.filter((s) => s.date !== t).length ? `<h2>之前沒完成的</h2>${todo.filter((s) => s.date !== t).map((s) => line(s, true)).join('')}` : ''}
  ${D.clients.length ? '<a class="btn full pri" href="#/plan">排課</a>' : D.set.centers.length ? '<a class="btn full pri" href="#/new">新增第一位客戶</a>' : ''}${tabs('今天')}`;
}

// ---- 客戶 ----
function vClients() {
  const row = (c) => { const r = left(c, D.sessions), out = c.left && c.left < iso(); return `<a class="card between" href="#/c/${encodeURIComponent(c.id)}" data-k="${esc([c.id, c.name, c.center, c.room, c.phone].join(' ').toLowerCase())}"><div><div class="b">${esc(c.room)} ${esc(c.name)}</div><div class="mute">${esc(c.id)}，${esc(c.center)}${out ? '，已離開' : ''}</div></div><div class="${r <= 1 ? 'bad' : 'mute'}">剩 ${r} 堂</div></a>`; };
  app.innerHTML = `${head('客戶', null, `共 ${D.clients.length} 位`)}<a class="btn full pri" href="#/new" style="margin-bottom:12px">新增客戶</a>
  <label class="f">搜尋<input id="q" type="search" placeholder="姓名、房號或編號"></label><div id="list">${[...D.clients].sort((a, b) => (a.left && a.left < iso() ? 1 : 0) - (b.left && b.left < iso() ? 1 : 0) || (b.u || 0) - (a.u || 0)).map(row).join('') || '<div class="card mute">還沒有客戶。</div>'}</div>${tabs('客戶')}`;
  $('#q').oninput = (e) => $$('#list [data-k]').forEach((x) => { x.hidden = !x.dataset.k.includes(e.target.value.trim().toLowerCase()); x.style.display = x.hidden ? 'none' : ''; });
}
function vForm(id, mode) {
  const c = id ? client(id) : { q: {} }; if (!c) return go('#/clients');
  if (!D.set.centers.length) { toast('請先設定月子中心'); return go('#/set'); }
  const q = c.q || {};
  app.innerHTML = `${head(id ? '修改客戶' : '新增客戶', id ? '#/c/' + encodeURIComponent(id) : '#/clients')}<form id="f" novalidate>
  <h2>客戶</h2><div class="grid2">${field('name', '名字（必填）', c.name)}${field('room', '房號', c.room, 'text', 'autocapitalize="characters"')}</div>${field('left', '離開月子中心日', c.left, 'date')}
  <h2>課程</h2><div id="cs"></div><button type="button" id="addc" class="full">＋ 新增一筆加購課程</button>
  <h2>照片同意</h2><p class="mute" style="margin-bottom:8px">課程中會拍攝前後對比照，不會拍到臉部。</p>${yn('keep', '同意拍照，留作服務紀錄', c.keep)}${yn('pub', '同意公開用於網路媒體與社群', c.pub)}<p class="mute">不同意公開也可以預約，之後隨時能改。</p>
  <h2>基本資料</h2><div class="grid2">${field('phone', '連絡電話', c.phone, 'tel')}${field('age', '年齡', c.age, 'number', 'inputmode="numeric"')}${field('h', '身高 cm', c.h, 'number', 'inputmode="decimal" step="any"')}${field('w', '體重 kg', c.w, 'number', 'inputmode="decimal" step="any"')}${field('parity', '胎次', c.parity, 'number', 'inputmode="numeric"')}${field('birth', '最後生產日期', c.birth, 'date')}${field('hospital', '生產醫院', c.hospital)}${field('bw', '寶寶出生體重 g', c.bw, 'number', 'inputmode="numeric"')}</div>
  <fieldset><legend>生產方式</legend>${pick('delivery', ['自然產', '剖腹產'], c.delivery)}</fieldset><fieldset><legend>寶寶性別</legend>${pick('sex', ['男', '女'], c.sex)}</fieldset>
  <h2>身體狀況</h2>${yn('leak', '咳嗽、打噴嚏、大笑或跑步時，會漏尿嗎？', q.leak)}${yn('back', '常腰酸背痛，或久站時腰痛加劇嗎？', q.back)}${yn('asym', '照鏡子看腰部以下，兩邊會不對稱嗎？例如髖關節突出、臀部大小不同', q.asym)}
  <h2>服務前安全確認</h2>${yn('wound', '有傷口未癒合、異常出血、發燒或單側小腿腫痛嗎？', q.wound)}${yn('doc', '醫師曾要求避免按壓或運動嗎？', q.doc)}<div id="safe" class="warn" hidden>先請客戶詢問醫師，確認可以後再安排服務。</div>
  <h2>備註</h2><label class="f">備註<textarea name="note" rows="3">${esc(c.note)}</textarea></label>
  <button class="full pri">${id ? '儲存' : '建立客戶'}</button></form>`;
  const f = $('#f'), val = (n) => String(new FormData(f).get(n) ?? '').trim();
  let seq = 0; const box = $('#cs'), blocks = () => $$('.course', box);
  const renum = () => { const b = blocks(); b.forEach((x, i) => { $('.ct', x).textContent = b.length > 1 ? `第 ${i + 1} 筆課程` : '課程內容'; $('[data-rm]', x).hidden = b.length < 2; $('.pr', x).hidden = i > 0; }); };
  const addBlock = (k) => {
    const n = ++seq, t = document.createElement('div'); t.className = 'card course'; t.dataset.n = n; t.dataset.id = k.id || '';
    t.innerHTML = `<div class="between" style="margin-bottom:8px"><span class="big ct"></span><button type="button" class="danger" data-rm>移除</button></div><fieldset><legend>月子中心</legend>${pick('center' + n, D.set.centers.map((x) => x.name), k.center)}</fieldset><fieldset><legend>課程內容（可複選）</legend>${pick('items' + n, Object.keys(ITEMS), k.items, true)}</fieldset>
    <div class="grid2">${field('buy' + n, '購買日期', k.buy, 'date')}${field('first' + n, '首次服務日', k.first, 'date')}${field('lessons' + n, '堂數（必填）', k.lessons, 'number', 'inputmode="numeric" min="1"')}<div class="pr">${field('prior' + n, '用 App 前已上', k.prior || '', 'number', 'inputmode="numeric" placeholder="0 堂"')}</div>${field('amount' + n, '客戶付款金額', k.amount, 'number', 'inputmode="numeric" placeholder="留空用定價"')}${field('got' + n, '實際拿到金額', k.got, 'number', 'inputmode="numeric" placeholder="還沒拿到就留空"')}</div><div class="mute pv" style="margin-bottom:10px"></div>
    <fieldset><legend>付款方式</legend>${pick('pay' + n, ['轉帳', '現金', '其他'], k.pay)}</fieldset>${field('last5' + n, '帳號後五碼（轉帳才填）', k.last5, 'text', 'inputmode="numeric" maxlength="5"')}`;
    $('[data-rm]', t).onclick = () => { if (k.id && !confirm('移除這筆課程？按「儲存」後才會生效。服務紀錄不會刪除。')) return; t.remove(); renum(); sync(); };
    box.append(t); renum(); return t;
  };
  const sync = () => {
    $('#safe').hidden = !SAFETY.some((k) => val(k) === 'y');
    blocks().forEach((b) => { const n = b.dataset.n, ct = center(val('center' + n)), q = +val('lessons' + n), p = ct && q > 0 ? listPrice(ct, q) : null; $$('[name^=items]', b).forEach((x) => { x.parentElement.hidden = !!ct && !ct.items.includes(x.value) && !x.checked; }); $('.pv', b).textContent = p === null ? '' : `定價 ${money(p)}`; });
  };
  const fresh = () => ({ center: c.center, buy: iso(), first: id ? '' : iso(), items: [] });
  (c.courses || [fresh()]).forEach(addBlock); f.oninput = sync;
  $('#addc').hidden = !id; $('#addc').onclick = () => { addBlock(fresh()).scrollIntoView({ block: 'start' }); sync(); };
  sync(); if (id && mode === 'new') $('#addc').click();
  f.onsubmit = async (e) => {
    e.preventDefault(); if (!val('name')) return toast('請填名字');
    const courses = [];
    for (const [i, b] of blocks().entries()) {
      const n = b.dataset.n, at = blocks().length > 1 ? `第 ${i + 1} 筆課程：` : '', ct = center(val('center' + n)), q = Math.floor(+val('lessons' + n)), old = (c.courses || []).find((x) => x.id === b.dataset.id) || {};
      if (!ct) return toast(at + '請選月子中心'); if (!(q > 0)) return toast(at + '請填堂數');
      const amt = val('amount' + n) !== '' ? +val('amount' + n) : listPrice(ct, q), got = val('got' + n);
      if (amt === null || !(amt >= 0)) return toast(at + '這個堂數沒有定價，請填客戶付款金額'); if (got !== '' && !(+got >= 0)) return toast(at + '實際拿到金額不正確');
      courses.push({ ...old, id: old.id || Date.now().toString(36) + i, center: ct.name, items: new FormData(f).getAll('items' + n), buy: val('buy' + n), first: val('first' + n), lessons: q, amount: amt, got: got === '' ? '' : +got, prior: i ? 0 : +val('prior' + n) || 0, pay: val('pay' + n), last5: val('last5' + n) });
    }
    const o = { ...c, id: id || nextId(center(courses[0].center).code, D.clients), courses, q: {} };
    for (const k of ['name', 'room', 'left', 'keep', 'pub', 'phone', 'age', 'h', 'w', 'parity', 'birth', 'hospital', 'bw', 'delivery', 'sex', 'note']) o[k] = val(k);
    for (const k of ['leak', 'back', 'asym', ...SAFETY]) o.q[k] = val(k);
    await save('clients', syncCourses(o)); toast(id ? '已儲存' : `已建立 ${o.id}`); go('#/c/' + encodeURIComponent(o.id));
  };
}
const risky = (c) => SAFETY.some((k) => c.q?.[k] === 'y');
function vClient(id) {
  const c = client(id); if (!c) return go('#/clients');
  const ss = D.sessions.filter((s) => s.cid === id).sort(order), r = left(c, D.sessions), out = c.left && c.left < iso(), ln = lineName(c, center(c.center), D.set.prefix), sum = courseSum(c, D.sessions), miss = sum.filter((x) => x.got === null).length;
  const cols = ss.flatMap((s) => phases(s).filter((p) => Object.values(s.m?.[p] || {}).some((v) => v !== '' && v != null)).map((p) => ({ s, p })));
  const names = Object.values(ITEMS).flatMap((i) => [...i.sizes, ...i.nums]);
  const val = (x, k) => { const v = x.s.m[x.p][k]; return v === '' || v == null ? null : +v; };
  const rows = names.map((k) => { const v = cols.filter((x) => val(x, k) !== null); if (!v.length) return ''; const a = val(v[0], k), b = val(v.at(-1), k), d = +(b - a).toFixed(1); return `<tr><td>${k}</td><td>${a}<div class="mute">${md(v[0].s.date)} ${PHASE[v[0].p]}</div></td><td>${b}<div class="mute">${md(v.at(-1).s.date)} ${PHASE[v.at(-1).p]}</div></td><td class="b">${d > 0 ? '+' : ''}${d} ${k === '幾指分離' ? '指' : 'cm'}</td></tr>`; }).join('');
  app.innerHTML = `${head(c.name, '#/clients', `${c.id}，${c.center}${c.room ? ' ' + c.room + ' 房' : ''}`)}
  ${risky(c) ? '<div class="warn">安全確認有勾「是」。先請客戶詢問醫師，確認可以後再安排服務。</div>' : ''}
  <div class="card hero between"><div><div class="big">${c.lessons} 堂剩 ${r} 堂</div><div class="mute">客戶付款 ${money(c.amount)}${c.birth ? `，今天產後 ${days(iso(), c.birth)} 天` : ''}</div></div>${out ? '<div class="mute">已離開，不可續購</div>' : `<a class="btn" href="#/up/${encodeURIComponent(id)}">加購</a>`}</div>
  ${r < 0 ? '<div class="warn">排課超過購買的堂數。</div>' : ''}
  <div class="card between"><div><div class="mute">LINE 名稱${ln.length > 20 ? `（${ln.length} 字，超過 20 字）` : ''}</div><div class="b" style="overflow-wrap:anywhere">${esc(ln)}</div></div><button id="copy">複製</button></div>
  <a class="btn full pri" href="#/plan/${encodeURIComponent(id)}">排課</a>
  <h2>課程</h2>${sum.map((x, i) => `<a class="card" href="#/edit/${encodeURIComponent(id)}"><div class="between"><span class="b">${sum.length > 1 ? `第 ${i + 1} 筆，` : ''}${esc(x.k.center)} ${x.k.lessons} 堂</span><span class="${x.used >= x.k.lessons ? 'ok' : 'mute'}">${x.used < x.k.lessons ? `已排 ${x.used} 堂` : x.list.some((q) => q.date > iso()) ? '已排滿' : '已上完'}</span></div><div class="mute">${[x.k.buy && md(x.k.buy) + ' 購買', (x.k.items || []).join('、')].filter(Boolean).map(esc).join('，')}</div><div class="between" style="margin-top:4px"><span>客戶付款 ${money(x.k.amount)}</span><span class="${x.got === null ? 'bad' : 'b'}">${x.got === null ? '實際拿到：未填' : '實際拿到 ' + money(x.got)}</span></div></a>`).join('')}
  ${sum.length > 1 ? `<div class="card between"><span class="b">合計實際拿到</span><span class="b">${money(sum.reduce((a, x) => a + (x.got || 0), 0))}${miss ? `<span class="mute">，${miss} 筆未填</span>` : ''}</span></div>` : ''}<a class="btn full" href="#/edit/${encodeURIComponent(id)}/new">＋ 新增一筆加購課程</a>
  <h2>服務紀錄</h2>${[...ss].reverse().map((s) => `<a class="card between" href="#/s/${s.id}"><div><div class="b">${esc(s.item)}，第 ${nth(s, D.sessions)} 次</div><div class="mute">${md(s.date)} ${esc(s.time)}${s.got !== undefined && s.got !== '' ? `，實際拿到 ${money(s.got)}` : ''}</div></div><div class="mute">${hasPhotos(s) ? `${state(s).have}/${state(s).need} 張` : '免拍照'}</div></a>`).join('') || '<div class="card mute">還沒有排課。</div>'}
  ${rows ? `<h2>量測變化</h2><div class="card"><table><thead><tr><th>部位</th><th>最早</th><th>最近</th><th>差</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
  <h2>照片同意</h2><div class="card"><div class="between"><span>留作服務紀錄</span><span class="${c.keep === 'y' ? 'ok' : 'bad'}">${c.keep === 'y' ? '同意' : c.keep === 'n' ? '不同意' : '未填'}</span></div><div class="between"><span>公開宣傳</span><span class="${c.pub === 'y' ? 'ok' : 'bad'}">${c.pub === 'y' ? '同意' : c.pub === 'n' ? '不同意' : '未填'}</span></div></div>
  ${c.note ? `<div class="card" style="white-space:pre-wrap">${esc(c.note)}</div>` : ''}
  <div class="grid2"><a class="btn" href="#/edit/${encodeURIComponent(id)}">修改資料</a><button class="danger" id="del">刪除客戶</button></div>${tabs('客戶')}`;
  $('#copy').onclick = async () => { try { await navigator.clipboard.writeText(ln); toast('已複製，可以貼到 LINE'); } catch { toast('無法複製，請長按文字選取'); } };
  $('#del').onclick = async () => {
    if (!confirm(`刪除 ${c.name} 的資料、服務紀錄和所有照片？刪除後無法復原。`)) return;
    for (const s of ss) await dropSession(s);
    await tx(['clients'], (t) => { t.objectStore('clients').delete(id); }); D.clients = D.clients.filter((x) => x.id !== id); toast('已刪除'); go('#/clients');
  };
}
function vUp(id) {
  const c = client(id); if (!c) return go('#/clients');
  const k0 = c.courses.at(-1), o = upsell(center(k0.center), k0.lessons, k0.amount, iso(), c.left), many = c.courses.length > 1;
  let i = 0;
  const draw = () => {
    app.innerHTML = `${head('加購課程', '#/c/' + encodeURIComponent(id), `${c.name}，${many ? '最新一筆' : '目前'} ${k0.lessons} 堂，客戶已付 ${money(k0.amount)}`)}<div class="card"><div class="b">補差額或加 1、2 堂</div><div class="mute">會併進${many ? '最新一筆' : '目前這筆'}課程。如果已經上完、要重新買一組，請按最下面的「新增一筆」。</div></div>
    ${o.length ? o.map((x, k) => `<button class="card between full" data-i="${k}" aria-pressed="${k === i}" style="border:2px solid ${k === i ? 'var(--brand)' : '#fff'};color:var(--ink);text-align:left"><span><span class="big" style="display:block">${x.add <= 2 && !tiersOf(center(k0.center)).some((t) => t.n === x.to) ? `加 ${x.add} 堂` : `改成 ${x.to} 堂`}</span><span class="mute">加購後共 ${x.to} 堂，多 ${x.add} 堂</span></span><span class="big">${money(x.pay)}</span></button>`).join('') + `<div class="card"><div class="between"><span class="b">這次要收</span><span style="font-size:28px;font-weight:700">${money(o[i].pay)}</span></div><div class="mute">${o[i].why}</div><div class="mute">加購後共 ${o[i].to} 堂，總額 ${money(k0.amount + o[i].pay)}</div></div><button class="full pri" id="ok">確認加購</button>` : '<div class="card">目前沒有可以加購的方案。客戶已離開月子中心、已是最高方案，或還沒設定價格。</div>'}<a class="btn full" style="margin-top:10px" href="#/edit/${encodeURIComponent(id)}/new">＋ 新增一筆加購課程</a>`;
    $$('[data-i]').forEach((b) => { b.onclick = () => { i = +b.dataset.i; draw(); }; });
    if ($('#ok')) $('#ok').onclick = async (e) => { e.target.disabled = true; const x = o[i]; await save('clients', syncCourses({ ...c, courses: [...c.courses.slice(0, -1), { ...k0, lessons: x.to, amount: k0.amount + x.pay }], log: [...(c.log || []), { date: iso(), to: x.to, pay: x.pay }] })); toast(k0.got !== '' ? `已改成 ${x.to} 堂，記得更新實際拿到金額` : `已改成 ${x.to} 堂`); go('#/c/' + encodeURIComponent(id)); };
  };
  draw();
}

// ---- 排課 ----
function vPlan(cid) {
  const list = D.clients.filter((c) => !(c.left && c.left < iso()) || c.id === cid);
  app.innerHTML = `${head('排課', cid ? '#/c/' + encodeURIComponent(cid) : '#/')}<form id="f"><label class="f">客戶<select name="cid"><option value="">請選擇</option>${list.map((c) => `<option value="${esc(c.id)}" ${c.id === cid ? 'selected' : ''}>${esc(c.center)} ${esc(c.room)} ${esc(c.name)}</option>`).join('')}</select></label><div class="grid2">${field('date', '日期', iso(), 'date')}${field('time', '開始時間', '09:00', 'time')}</div><fieldset><legend>項目（可複選，每項 ${MINUTES} 分鐘）</legend><div id="items"></div></fieldset><div id="info"></div><button class="full pri">排入</button></form>`;
  const f = $('#f'), fd = () => new FormData(f);
  const items = () => { const c = client(fd().get('cid')); $('#items').innerHTML = c ? pick('item', Object.keys(ITEMS).filter((x) => (center(c.center)?.items || Object.keys(ITEMS)).includes(x)), [], true) : '<p class="mute">先選客戶</p>'; info(); };
  const info = () => {
    const d = fd(), c = client(d.get('cid')), it = d.getAll('item'); let h = '';
    if (c) {
      const r = left(c, D.sessions);
      h += `<div class="card mute">剩 ${r} 堂${it.length ? `，排完剩 ${r - it.length} 堂，${d.get('time')}–${addMin(d.get('time') || '00:00', it.length * MINUTES)}` : ''}</div>`;
      if (r - it.length < 0) h += '<div class="warn">堂數不夠，要先加購。</div>'; else if (it.length && r - it.length === 0) h += '<div class="warn">這是最後一堂，可以趁客戶離開前問續購。</div>';
      if (risky(c)) h += '<div class="warn">安全確認有勾「是」，請先確認醫師同意。</div>';
      if (it.length && d.get('time')) { const a = toMin(d.get('time')), b = a + it.length * MINUTES, hit = D.sessions.find((s) => s.date === d.get('date') && s.time && toMin(s.time) < b && a < toMin(s.time) + MINUTES); if (hit) h += `<div class="warn">和 ${esc(client(hit.cid)?.name)} ${esc(hit.time)} 的課時間重疊。</div>`; }
    }
    $('#info').innerHTML = h;
  };
  f.oninput = (e) => (e.target.name === 'cid' ? items() : info()); items();
  f.onsubmit = async (e) => {
    e.preventDefault(); const d = fd(), c = client(d.get('cid')), it = d.getAll('item');
    if (!c) return toast('請選客戶'); if (!d.get('date') || !d.get('time')) return toast('請填日期和時間'); if (!it.length) return toast('請選項目');
    if (left(c, D.sessions) < it.length && !confirm('堂數不夠，還是要排嗎？')) return;
    let t = d.get('time');
    for (const item of it) { const firstTime = !D.sessions.some((s) => s.cid === c.id && s.item === item); await save('sessions', { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), cid: c.id, item, date: d.get('date'), time: t, before: firstTime && ITEMS[item].angles.length > 0, m: { before: {}, after: {} } }); t = addMin(t, MINUTES); }
    toast('已排入'); go(d.get('date') === iso() ? '#/' : '#/c/' + encodeURIComponent(c.id));
  };
}

// ---- 一堂課 ----
async function vSession(id) {
  const s = sess(id), c = s && client(s.cid); if (!c) return go('#/');
  const x = state(s), n = nth(s, D.sessions), my = location.hash;
  const block = (p) => `<h2>${PHASE[p]}照</h2><div class="thumbs">${shotsOf(s.item).map((k) => `<button class="thumb ${D.pm.has(pkey(s.id, p, k)) ? 'has' : ''}" data-p="${p}" data-k="${k}" aria-label="${PHASE[p]} ${k}">${D.pm.has(pkey(s.id, p, k)) ? `<img alt=""><b>${k}</b>` : k}</button>`).join('')}</div><a class="btn full dark" style="margin-top:10px" href="#/cam/${s.id}/${p}">拍${PHASE[p]}照</a>`;
  const mk = [...ITEMS[s.item].sizes, ...ITEMS[s.item].nums];
  app.innerHTML = `${head(c.name, '#/c/' + encodeURIComponent(c.id), `${s.item}第 ${n} 次，${md(s.date)} ${s.time}${c.birth ? `，產後 ${days(s.date, c.birth)} 天` : ''}`)}
  <div class="card between"><div><div class="b">${esc(s.item)}，${md(s.date)} ${esc(s.time)}</div><div class="mute">${s.got !== undefined && s.got !== '' ? '這堂實際拿到 ' + money(s.got) : '可改項目、日期、時間和金額'}</div></div><a class="btn" href="#/sedit/${s.id}">修改</a></div>
  ${hasPhotos(s) ? `${c.keep !== 'y' ? `<div class="warn">客戶還沒同意拍照留存，不能拍照。<br><a href="#/edit/${encodeURIComponent(c.id)}">去填同意</a></div>` : ''}
  <div class="steps"><div class="${x.shot ? 'on' : ''}">已拍 ${x.have}/${x.need}</div><div class="${x.shared ? 'on' : ''}">已拼圖</div><div class="${x.shared ? 'on' : ''}">已傳</div><div class="${x.saved ? 'on' : ''}">已備份</div></div>
  <label class="q"><span class="t">這次要拍課前照<br><span class="mute">第一次才需要，當作之後的對比基準</span></span><input type="checkbox" id="bf" style="width:26px;height:26px" ${s.before ? 'checked' : ''}></label>
  ${c.keep === 'y' ? phases(s).map(block).join('') : ''}
  <h2>量測</h2><div class="card"><table><thead><tr><th>部位</th>${phases(s).map((p) => `<th>${PHASE[p]}</th>`).join('')}</tr></thead><tbody>${mk.map((k) => `<tr><td>${k}<span class="mute"> ${k === '幾指分離' ? '指' : 'cm'}</span></td>${phases(s).map((p) => `<td><input aria-label="${PHASE[p]} ${k}" data-m="${p}" data-k="${k}" type="number" step="any" inputmode="decimal" value="${esc(s.m?.[p]?.[k])}" style="width:88px;min-height:44px;border:1px solid var(--line);border-radius:10px;padding:0 8px;text-align:right;background:#fff"></td>`).join('')}</tr>`).join('')}</tbody></table></div>
  <a class="btn full pri" href="#/cmp/${s.id}">做對比圖</a>` : '<div class="card">這個項目免拍照，也不用量測。</div>'}
  ${s.note ? `<div class="card" style="margin-top:12px;white-space:pre-wrap">${esc(s.note)}</div>` : ''}<div style="margin-top:20px"><button class="full danger" id="del">刪除這堂課</button></div>${tabs('')}`;
  $('#del').onclick = async () => { if (!confirm('刪除這堂課和它的照片？刪除後無法復原。')) return; await dropSession(s); toast('已刪除'); go('#/c/' + encodeURIComponent(c.id)); };
  if (!hasPhotos(s)) return;
  $('#bf').onchange = async (e) => {
    if (!e.target.checked && ([...D.pm.values()].some((p) => p.sid === s.id && p.phase === 'before') || Object.values(s.m?.before || {}).some((v) => v !== ''))) { e.target.checked = true; return toast('已經有課前照或量測，不能取消'); }
    s.before = e.target.checked; await save('sessions', s); render();
  };
  $$('[data-m]').forEach((i) => { i.onchange = async () => { s.m ||= {}; (s.m[i.dataset.m] ||= {})[i.dataset.k] = i.value; await save('sessions', s); toast('已儲存'); }; });
  for (const b of $$('.thumb')) {
    b.onclick = () => go(`#/cam/${s.id}/${b.dataset.p}/${encodeURIComponent(b.dataset.k)}`);
    if (b.classList.contains('has')) { const blob = await get('photos', pkey(s.id, b.dataset.p, b.dataset.k)); if (location.hash !== my) return; if (blob) $('img', b).src = url(blob); }
  }
}

function vSessEdit(id) {
  const s = sess(id), c = s && client(s.cid); if (!c) return go('#/');
  const can = Object.keys(ITEMS).filter((x) => x === s.item || (center(c.center)?.items || Object.keys(ITEMS)).includes(x));
  app.innerHTML = `${head('修改服務紀錄', '#/s/' + id, c.name)}<form id="f" novalidate><fieldset><legend>項目</legend>${pick('item', can, s.item)}</fieldset><div class="grid2">${field('date', '日期', s.date, 'date')}${field('time', '開始時間', s.time, 'time')}</div>${field('got', '這堂實際拿到金額', s.got, 'number', 'inputmode="numeric" placeholder="整筆課程一起算的話就留空"')}<p class="mute" style="margin-bottom:10px">課程那邊已經填了「實際拿到金額」，就以課程的為準，不會重複加。</p><label class="f">備註<textarea name="note" rows="3">${esc(s.note)}</textarea></label><button class="full pri">儲存</button></form>`;
  $('#f').onsubmit = async (e) => {
    e.preventDefault(); const d = new FormData(e.target), item = d.get('item'), date = d.get('date'), time = d.get('time'), got = d.get('got').trim();
    if (!date || !time) return toast('請填日期和時間'); if (got !== '' && !(+got >= 0)) return toast('金額不正確');
    const n = { ...s, date, time, got: got === '' ? '' : +got, note: d.get('note').trim() };
    if (item !== s.item) {
      const ph = [...D.pm.values()].filter((p) => p.sid === id).map((p) => p.key), had = ph.length || Object.values(s.m || {}).some((m) => Object.values(m).some((v) => v !== ''));
      if (had && !confirm(`改成${item}會刪除這堂${s.item}的 ${ph.length} 張照片和量測，刪除後無法復原。確定要改嗎？`)) return;
      if (ph.length) await dropPhotos(ph);
      Object.assign(n, { item, m: { before: {}, after: {} }, shared: null, before: ITEMS[item].angles.length > 0 && !D.sessions.some((x) => x.id !== id && x.cid === s.cid && x.item === item) }); delete n.cmp;
    }
    await save('sessions', n); toast('已儲存'); go('#/s/' + id);
  };
}

// ---- 相機 ----
let stream = null, resume = null;
const stopCam = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; };
async function toJpeg(src, w, h) { // 裁成 3:4，長邊最多 1920
  const r = 3 / 4, cw = Math.min(w, h * r), ch = cw / r, H = Math.min(1920, Math.round(ch)), W = Math.round(H * r);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; cv.getContext('2d').drawImage(src, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, W, H);
  return new Promise((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error('照片處理失敗'))), 'image/jpeg', 0.9));
}
async function vCam(id, phase, want) {
  const s = sess(id), c = s && client(s.cid); if (!c || !phases(s).includes(phase) || !hasPhotos(s)) return go('#/');
  if (c.keep !== 'y') { toast('客戶還沒同意拍照'); return go('#/s/' + id); }
  const it = ITEMS[s.item], shots = [...shotsOf(s.item), ...it.nums], my = location.hash;
  const base = phase === 'after' ? baseline(s, D.sessions) : null, has = (k) => D.pm.has(pkey(s.id, phase, k));
  let i = Math.max(0, want ? shots.indexOf(want) : shots.findIndex((k) => !it.nums.includes(k) && !has(k))), ghostOn = true, retake = false, busy = false;
  app.innerHTML = `<div class="cam"><div class="row"><a class="btn plain" href="#/s/${s.id}" aria-label="關閉">✕</a><div class="grow"><div class="b">${esc(c.name)}，${esc(s.item)}${PHASE[phase]}</div></div><button class="plain" id="gh" hidden>輪廓</button></div><div class="chips" id="chips"></div><div class="view"><div class="frame"><video playsinline muted autoplay></video><img class="ghost" alt="" hidden><img class="shot" alt="這張照片" hidden><div class="mid"></div><div class="foot"></div><div class="tip"></div></div></div><div id="num"></div><div class="ctl" id="ctl"></div><input type="file" accept="image/*" id="file" hidden></div>`;
  const v = $('video'), ghost = $('.ghost'), shot = $('.shot');
  const alive = () => location.hash === my;
  const next = () => { const k = shots.findIndex((x, n) => n > i && !it.nums.includes(x) && !has(x)); i = k >= 0 ? k : Math.min(i + 1, shots.length - 1); retake = false; draw(); };
  async function draw() {
    const k = shots[i], numOnly = it.nums.includes(k), sized = it.sizes.includes(k) || numOnly, key = pkey(s.id, phase, k), taken = has(k) && !retake;
    $('#chips').innerHTML = shots.map((x, n) => `<button data-n="${n}" class="${n === i ? 'on' : ''} ${has(x) ? 'has' : ''}">${x}</button>`).join('');
    $$('#chips button').forEach((b) => { b.onclick = () => { i = +b.dataset.n; retake = false; draw(); }; }); $('#chips .on').scrollIntoView({ inline: 'center', block: 'nearest' });
    const bk = base && pkey(base.id, 'before', k), canGhost = bk && D.pm.has(bk) && !taken && !sized;
    $('.tip').textContent = numOnly ? '不用拍照，只填數字' : taken ? '已拍好' : sized ? '量尺拉平，讓數字看得清楚' : (canGhost ? '和淡淡的課前照對齊。' : '') + (TIPS[k] || '');
    $('.mid').hidden = $('.foot').hidden = taken || sized; v.style.visibility = taken || numOnly ? 'hidden' : '';
    shot.hidden = true; ghost.hidden = true; $('#gh').hidden = !canGhost;
    const bm = base?.m?.before?.[k];
    $('#num').innerHTML = sized ? `<div class="num"><label class="grow" for="val"><span class="b">${k}</span>${bm ? `<br><span class="mute">課前 ${esc(bm)}</span>` : ''}</label><input id="val" type="number" step="any" inputmode="decimal" value="${esc(s.m?.[phase]?.[k])}"><span>${numOnly ? '指' : 'cm'}</span></div>` : '';
    if (sized) $('#val').onchange = async (e) => { s.m ||= {}; (s.m[phase] ||= {})[k] = e.target.value; await save('sessions', s); toast('已儲存'); };
    const last = i === shots.length - 1;
    $('#ctl').innerHTML = numOnly ? `<span></span><span></span><a class="btn pri" href="#/s/${s.id}">完成</a>` : taken ? `<button id="re">重拍</button><span></span>${last ? `<a class="btn pri" href="#/s/${s.id}">完成</a>` : '<button class="pri" id="nx">下一張</button>'}` : `<button id="lib">選照片</button><button class="shut" id="sh" aria-label="拍照"></button><button id="nx">跳過</button>`;
    if ($('#re')) $('#re').onclick = () => { retake = true; draw(); };
    if ($('#nx')) $('#nx').onclick = () => (last ? go('#/s/' + s.id) : next());
    if ($('#lib')) $('#lib').onclick = () => $('#file').click();
    if ($('#sh')) $('#sh').onclick = async () => { if (!v.videoWidth) return $('#file').click(); await keep(() => toJpeg(v, v.videoWidth, v.videoHeight)); };
    if (taken) { const b = await get('photos', key); if (b && alive() && shots[i] === k && !retake) { shot.src = url(b); shot.hidden = false; } }
    if (canGhost) { const b = await get('photos', bk); if (b && alive() && shots[i] === k) { ghost.src = url(b); ghost.hidden = !ghostOn; } }
  }
  async function keep(make, when) {
    if (busy) return; busy = true; const k = shots[i];
    try { await savePhoto(s, phase, k, await make(), when && (await when())); toast(`${k} 已存`); navigator.vibrate?.(30); if (!alive()) return; if (it.sizes.includes(k)) { retake = false; await draw(); $('#val')?.focus(); } else next(); } catch (e) { toast(e?.name === 'QuotaExceededError' ? '手機空間不足，照片沒有存到' : '照片沒有存到，請再拍一次'); } finally { busy = false; }
  }
  $('#gh').onclick = () => { ghostOn = !ghostOn; ghost.hidden = !ghostOn; };
  $('#file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) keep(async () => { const im = new Image(); im.src = url(f); await im.decode(); return toJpeg(im, im.naturalWidth, im.naturalHeight); }, () => fileTime(f)); };
  await draw();
  resume = async () => {
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 2560 }, height: { ideal: 1920 } } });
      if (!alive() || document.hidden) return st.getTracks().forEach((t) => t.stop());
      stopCam(); stream = st; v.srcObject = st; await v.play().catch(() => {});
    } catch { if (alive()) $('.tip').textContent = '無法開啟相機。請允許使用相機，或按「選照片」。'; }
  };
  await resume();
}

// 相簿照片的時間：先讀照片裡的拍攝時間，再看檔名，都沒有才用檔案時間
async function fileTime(f) {
  const e = exifTime(await f.arrayBuffer()); if (e) return { t: e, src: 'exif' };
  const n = nameTime(f.name); return n ? { t: n, src: 'name' } : { t: f.lastModified, src: 'file' };
}
const SRC = { cam: '用這個 App 拍的，是當下的時間。', exif: '從照片讀到的真實拍攝時間。', name: '從照片檔名讀到的時間。', file: '這張照片沒有拍攝時間，先用檔案時間，請確認。', edit: '自己改過的時間。' };

// ---- 對比圖 ----
const NOTE = '以上為案例體驗，每個人所呈現的效果因人而異';
const COLORS = [['#d3281c', '紅'], ['#ffd21f', '黃'], ['#ffffff', '白'], ['#111111', '黑'], ['#1769d2', '藍']];
const FONT = (n) => `700 ${n}px -apple-system,"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif`;
const CW = 100, adj0 = () => ({ z: 1, q: 0, r: 0, x: 0, y: 0 });
const loadImg = async (b, max) => {
  const x = new Image(); x.src = url(b); await x.decode(); if (!max || x.naturalWidth <= max) return x;
  const c = document.createElement('canvas'); c.width = max; c.height = Math.round(max * x.naturalHeight / x.naturalWidth); c.getContext('2d').drawImage(x, 0, 0, c.width, c.height); return c;
};
// 每堂課的對比圖設定存在該堂課裡，離開再回來還在
function cmpInfo(s) {
  const base = baseline(s, D.sessions), it = ITEMS[s.item], allShots = shotsOf(s.item);
  const ok = base ? allShots.filter((k) => D.pm.has(pkey(base.id, 'before', k)) && D.pm.has(pkey(s.id, 'after', k))) : [];
  const dflt = ok.filter((k) => it.angles.includes(k));
  s.cmp ||= {}; s.cmp.adj ||= {}; s.cmp.marks ||= {}; s.cmp.st ||= {};
  let sel = (s.cmp.sel || dflt).filter((k) => ok.includes(k)); if (!sel.length) sel = dflt.length ? dflt : ok;
  return { base, ok, sel, miss: allShots.filter((k) => !ok.includes(k)) };
}
const metaOf = (s, base, k, j) => D.pm.get(j ? pkey(s.id, 'after', k) : pkey(base.id, 'before', k));
const stampTime = (p, fmt) => { const d = new Date(p.taken || p.at), a = `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`, b = `${pad(d.getHours())}:${pad(d.getMinutes())}`; return fmt === 'd' ? a : fmt === 't' ? b : `${a} ${b}`; };
// 照片上的名字和時間：每張可以各自移動、改樣式、刪除；沒改過的跟著整張圖的選項
function stampOf(o, k, j, kind) {
  const v = o.s.cmp.st[`${k}|${j}|${kind}`] || {}, label = v.label ?? !!o.opt.label;
  const time = kind === 'time', up = !time && stampOf(o, k, j, 'time'), below = up && up.on && !up.moved;
  return { on: v.on ?? !!o.opt[kind], moved: v.x !== undefined, x: v.x ?? 0.97, y: v.y ?? (below ? 0.907 : 0.975), w: v.w ?? 6.8, c: v.c || '#ffffff', label, fmt: v.fmt || 'dt', text: time ? (label ? '拍攝時間 ' : '') + stampTime(metaOf(o.s, o.base, k, j), v.fmt) : o.c.name };
}
// 回傳在單張照片裡的位置（寬高都以畫布像素計）
function stampBox(g, t, cw) {
  const ch = cw * 4 / 3; let f = cw * t.w / 100; g.font = FONT(f); let w = g.measureText(t.text).width; const mx = cw * 0.94; if (w > mx) { f *= mx / w; w = mx; g.font = FONT(f); }
  const x = Math.max(w + cw * 0.03, Math.min(cw * 0.97, t.x * cw)), y = Math.max(f, Math.min(ch - f * 0.2, t.y * ch)); return { x, y, w, f };
}
const sizeText = (s, base, k) => { const a = base.m?.before?.[k], b = s.m?.after?.[k]; if (!ITEMS[s.item].sizes.includes(k) || !a || !b) return ''; const d = +(b - a).toFixed(1); return `　${+a} → ${+b} cm（${d > 0 ? '+' : ''}${d}）`; };
// 畫面不留白邊所需的倍率；縮到 100% 以下時才允許留白
function photoScale(a) {
  const t = (a.q * 90 + a.r) * Math.PI / 180, c = Math.cos(t), n = Math.sin(t), H = 4 / 3, hw = (Math.abs(c) + H * Math.abs(n)) / 2, hh = (Math.abs(n) + H * Math.abs(c)) / 2;
  const fit = (ox, oy) => Math.max((hw + ox) / 0.5, (hh + oy) / (H / 2)), z = a.z * fit(0, 0);
  return a.z < 1 ? z : Math.max(z, fit(Math.abs(a.x * c + a.y * n), Math.abs(a.y * c - a.x * n)));
}
const outlined = (g, t, x, y, color, px) => { g.lineJoin = 'round'; g.strokeStyle = ['#ffffff', '#ffd21f'].includes(color) ? '#000000b3' : '#ffffffe6'; g.lineWidth = px * 0.14; g.strokeText(t, x, y); g.fillStyle = color; g.fillText(t, x, y); };
function drawMark(g, m, x, y, pw, ch, cw) {
  const X = (v) => x + v * pw, Y = (v) => y + v * ch;
  if (m.t === 'text') { const px = cw * m.w / 100; g.font = FONT(px); g.textAlign = 'center'; g.textBaseline = 'middle'; outlined(g, m.text, X(m.x1), Y(m.y1), m.c, px); return; }
  const lw = cw * m.w / 400, a = [X(m.x1), Y(m.y1)], b = [X(m.x2), Y(m.y2)], path = () => {
    g.beginPath();
    if (m.t === 'ring') g.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2, 0, 0, 7);
    else { g.moveTo(...a); g.lineTo(...b); if (m.t === 'arrow') { const L = lw * 3 + cw * 0.035, t = Math.atan2(b[1] - a[1], b[0] - a[0]); for (const s of [-1, 1]) { g.moveTo(...b); g.lineTo(b[0] - L * Math.cos(t + s * 0.55), b[1] - L * Math.sin(t + s * 0.55)); } } }
  };
  g.save(); g.lineCap = m.t === 'dash' ? 'butt' : 'round'; g.lineJoin = 'round'; if (m.t === 'dash') g.setLineDash([lw * 3, lw * 2.2]);
  path(); g.strokeStyle = m.c === '#111111' ? '#ffffff99' : '#00000059'; g.lineWidth = lw * 1.6; g.stroke(); path(); g.strokeStyle = m.c; g.lineWidth = lw; g.stroke(); g.restore();
}
// 一組＝課前＋課後。標誌座標以整組為準，線條可以跨兩張
function drawPair(g, o, k, x, y, cw) {
  const { s, img, opt } = o, ch = cw * 4 / 3, gap = cw / CW, pw = cw * 2 + gap;
  g.save(); g.beginPath(); g.rect(x, y, pw, ch); g.clip();
  [0, 1].forEach((j) => {
    const a = s.cmp.adj[`${k}|${j}`] || adj0(), z = photoScale(a), cx = x + j * (cw + gap), im = img[k][j];
    g.save(); g.beginPath(); g.rect(cx, y, cw, ch); g.clip(); g.fillStyle = '#fff'; g.fillRect(cx, y, cw, ch);
    g.translate(cx + cw / 2 + a.x * cw, y + ch / 2 + a.y * cw); g.rotate((a.q * 90 + a.r) * Math.PI / 180); g.drawImage(im, -cw * z / 2, -ch * z / 2, cw * z, ch * z); g.restore();
  });
  for (const m of s.cmp.marks[k] || []) drawMark(g, m, x, y, pw, ch, cw);
  [0, 1].forEach((j) => {
    const cx = x + j * (cw + gap), px = cw * 0.068, p = cw * 0.03;
    if (opt.badge) { const t = j ? 'After' : 'Before'; g.font = FONT(px); g.textAlign = 'center'; g.textBaseline = 'middle'; const w = g.measureText(t).width + px * 1.1, h = px * 1.6; g.fillStyle = j ? '#c8452b' : '#1f4d4a'; g.beginPath(); g.roundRect ? g.roundRect(cx + p, y + p, w, h, h / 2) : g.rect(cx + p, y + p, w, h); g.fill(); g.fillStyle = '#fff'; g.fillText(t, cx + p + w / 2, y + p + h / 2 + px * 0.04); }
    for (const kind of ['name', 'time']) { const t = stampOf(o, k, j, kind); if (!t.on) continue; const b = stampBox(g, t, cw); g.textAlign = 'right'; g.textBaseline = 'alphabetic'; outlined(g, t.text, cx + b.x, y + b.y, t.c, b.f); }
  });
  g.restore(); return { k, x, y, w: pw, h: ch };
}
const cmpOpts = async () => ({ badge: true, name: true, time: true, card: true, date: true, ...(await get('kv', 'cmpOpts')) });
async function loadPairs(s, base, shots, max, img = {}) {
  for (const k of shots) if (!img[k]) img[k] = [await loadImg(await get('photos', pkey(base.id, 'before', k)), max), await loadImg(await get('photos', pkey(s.id, 'after', k)), max)];
  return img;
}
async function vCmp(id) {
  const s = sess(id), c = s && client(s.cid); if (!c || !hasPhotos(s)) return go('#/');
  const info = cmpInfo(s), { base, ok, miss } = info, it = ITEMS[s.item], my = location.hash; let sel = info.sel;
  if (!ok.length) { app.innerHTML = `${head('對比圖', '#/s/' + id)}<div class="card">${base ? '還沒有同一個位置的課前照和課後照。先拍完再來做對比圖。' : '找不到課前照。請在第一次服務的紀錄裡打開「這次要拍課前照」，再拍照或選照片。'}</div>`; return; }
  const opt = await cmpOpts(), cardBlob = await get('kv', 'card'), cardImg = cardBlob ? await loadImg(cardBlob) : null, img = {};
  if (location.hash !== my) return;
  const hasA = ok.some((k) => it.angles.includes(k)), hasS = ok.some((k) => it.sizes.includes(k));
  app.innerHTML = `${head(c.name + '的對比圖', '#/s/' + id, `${s.item}，課前 ${md(base.date)}，課後 ${md(s.date)}`)}<div class="tight"><canvas class="col wide" role="img" aria-label="課前課後對比圖，點一組照片可以編輯"></canvas>
  <a class="btn full dark" id="ed" style="margin:10px 0 4px">編輯照片、線條和文字</a><p class="mute" style="margin-bottom:12px">也可以直接點上面任一張照片，會放大那一張。</p>
  <fieldset><legend>放哪些照片</legend>${hasA && hasS ? '<div class="grid3" style="margin-bottom:8px"><button data-set="a">體態</button><button data-set="s">尺寸</button><button data-set="all">全部</button></div>' : ''}${pick('ang', ok, sel, true)}${miss.length ? `<p class="mute" style="margin-top:6px">${miss.join('、')}還沒有成對的照片。</p>` : ''}</fieldset>
  <fieldset><legend>排列</legend>${pick('per', [['1', '一排一組'], ['2', '一排兩組']], String(s.cmp.per || (sel.length > 2 ? 2 : 1)))}</fieldset>
  <fieldset><legend>照片上要顯示</legend>${pick('opt', [['badge', 'Before／After'], ['name', '客戶名字'], ['time', '拍攝日期時間'], ['label', '加「拍攝時間」四字'], ['date', '課前／課後日期'], ...(cardImg ? [['card', '名片']] : [])], Object.keys(opt).filter((k) => opt[k]), true)}<p class="mute" style="margin-top:6px">這裡一次改全部照片；只改一張，請進入編輯。要公開貼文時，記得先關掉客戶名字。${cardImg ? '' : '名片可以到「設定」上傳。'}</p></fieldset>
  ${c.pub !== 'y' ? '<div class="warn">客戶沒有同意公開，這張圖只能傳給本人。</div>' : ''}<button class="full pri" id="share" disabled>分享到 LINE</button><div id="after"></div></div>`;
  const cv = $('canvas'), g = cv.getContext('2d'); let cells = [], file = null, run = 0;
  const per = () => s.cmp.per || (sel.length > 2 ? 2 : 1);
  async function draw() {
    const me = ++run; file = null; $('#share').disabled = true; $('#ed').href = `#/edit2/${s.id}/${encodeURIComponent(sel[0])}`;
    try { await loadPairs(s, base, sel, ok.length > 2 ? 960 : 0, img); } catch { return toast('有照片讀不出來'); }
    if (me !== run || location.hash !== my) return;
    const P = Math.min(per(), sel.length), W = 1440, G = 14, pw = (W - G * (P - 1)) / P, cw = pw / (2 + 1 / CW), ch = cw * 4 / 3, lab = P === 1 ? 62 : 50, rows = Math.ceil(sel.length / P), card = opt.card && cardImg, top = card ? 180 : opt.date ? 76 : 16, foot = top + 64;
    cv.width = W; cv.height = Math.round(rows * (ch + lab) + foot); g.fillStyle = '#fff'; g.fillRect(0, 0, W, cv.height); cells = [];
    sel.forEach((k, n) => {
      const x = (n % P) * (pw + G), y = Math.floor(n / P) * (ch + lab); cells.push(drawPair(g, { s, base, c, img, opt }, k, x, y, cw));
      g.fillStyle = '#17302e'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = FONT(P === 1 ? 36 : 28); g.fillText(k + sizeText(s, base, k), x + pw / 2, y + ch + lab / 2, pw);
    });
    const fy = cv.height - foot + top / 2; g.fillStyle = '#17302e'; g.textBaseline = 'middle'; g.font = FONT(38);
    if (card) { const iw = cardImg.naturalWidth || cardImg.width, ih = cardImg.naturalHeight || cardImg.height, k = Math.min(460 / iw, 160 / ih); g.drawImage(cardImg, W - iw * k - 16, fy - ih * k / 2, iw * k, ih * k); g.textAlign = 'left'; if (opt.date) g.fillText(`課前 ${md(base.date)}　課後 ${md(s.date)}`, 24, fy); } else if (opt.date) { g.textAlign = 'center'; g.fillText(`課前 ${md(base.date)}　課後 ${md(s.date)}`, W / 2, fy); }
    g.textAlign = 'center'; g.fillStyle = '#4b6361'; g.font = FONT(32); g.fillText(NOTE, W / 2, cv.height - 36);
    const b = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.92)); if (me !== run || !$('#share')) return; if (!b) return toast('照片太多，圖片做不出來，請少選幾張');
    file = new File([b], `${s.cid}_${s.item}_${ymd(s.date)}_對比.jpg`, { type: 'image/jpeg' }); $('#share').disabled = false;
  }
  const setSel = async (v) => { sel = ok.filter((k) => v.includes(k)); s.cmp.sel = sel; $$('[name=ang]').forEach((z) => { z.checked = sel.includes(z.value); }); if (!s.cmp.per) $$('[name=per]').forEach((z) => { z.checked = +z.value === per(); }); await save('sessions', s); draw(); };
  cv.onclick = (e) => { const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) * cv.width / r.width, y = (e.clientY - r.top) * cv.height / r.height, q = cells.find((z) => x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h); if (q) go(`#/edit2/${s.id}/${encodeURIComponent(q.k)}/${x > q.x + q.w / 2 ? 1 : 0}`); };
  $$('[data-set]').forEach((b) => { b.onclick = () => setSel(b.dataset.set === 'all' ? ok : ok.filter((k) => it[b.dataset.set === 'a' ? 'angles' : 'sizes'].includes(k))); });
  $$('[name=ang]').forEach((b) => { b.onchange = () => { const v = $$('[name=ang]').filter((z) => z.checked).map((z) => z.value); if (!v.length) { b.checked = true; return toast('至少選一張'); } setSel(v); }; });
  $$('[name=per]').forEach((b) => { b.onchange = async () => { s.cmp.per = +b.value; await save('sessions', s); draw(); }; });
  $$('[name=opt]').forEach((b) => { b.onchange = async () => { opt[b.value] = b.checked; if (b.value === 'name' || b.value === 'time' || b.value === 'label') { for (const [q, v] of Object.entries(s.cmp.st)) { if (b.value === 'label') delete v.label; else if (q.endsWith('|' + b.value)) delete v.on; } await save('sessions', s); } await tx(['kv'], (t) => { t.objectStore('kv').put(opt, 'cmpOpts'); }); draw(); }; });
  $('#share').onclick = async () => { if (!file) return; if (await give(file)) $('#after').innerHTML = '<div class="card" style="margin-top:10px"><div class="b" style="margin-bottom:8px">已經傳給客戶了嗎？</div><div class="grid2"><button id="no">還沒</button><button class="dark" id="yes">傳好了</button></div></div>', $('#no').onclick = () => { $('#after').innerHTML = ''; }, $('#yes').onclick = async () => { s.shared = iso(); await save('sessions', s); toast('已標記為已傳'); go('#/s/' + s.id); }; };
  await draw();
}

// ---- 對比圖編輯：縮放、旋轉、線條、文字 ----
async function vCmpEdit(id, k, side) {
  const s = sess(id), c = s && client(s.cid); if (!c || !hasPhotos(s)) return go('#/');
  const { base, ok, sel: shown } = cmpInfo(s), my = location.hash; if (!ok.includes(k)) return go('#/cmp/' + id);
  const opt = await cmpOpts(), img = await loadPairs(s, base, [k], 0); if (location.hash !== my) return;
  const marks = s.cmp.marks[k] ||= [], W = 1440, cw = W / (2 + 1 / CW), ch = cw * 4 / 3, gap = cw / CW;
  const adj = (j) => s.cmp.adj[`${k}|${j}`] ||= adj0();
  let view = side === '0' || side === '1' ? +side : side === '2' ? 2 : 1, on = { p: view === 2 ? 1 : view }, hist = [], before = null;
  app.innerHTML = `<div class="edit"><h1 class="sr">編輯${esc(k)}</h1><div class="bar"><button id="undo" disabled>復原</button><div class="seg" role="group" aria-label="看哪一張">${[['0', 'Before'], ['1', 'After'], ['2', '一起看']].map(([v, t]) => `<button data-v="${v}">${t}</button>`).join('')}</div><a class="btn pri" href="#/cmp/${s.id}">完成</a></div>
  <div class="stage"><canvas class="ed" role="img" aria-label="編輯中的${esc(k)}照片"></canvas></div>
  <div class="strip">${shown.concat(shown.includes(k) ? [] : [k]).map((x) => `<button data-go="${x}" class="${x === k ? 'dark' : ''}">${x}</button>`).join('')}</div>
  <div class="tools"><button data-add="arrow">箭頭</button><button data-add="line">直線</button><button data-add="dash">虛線</button><button data-add="ring">圓圈</button><button data-add="text">文字</button><button data-st="time">時間</button><button data-st="name">名字</button></div><div id="panel"></div></div>`;
  const cv = $('canvas'), g = cv.getContext('2d');
  // 目前看到的範圍（以整組座標表示）和畫面換算
  const vx = () => (view === 1 ? cw + gap : 0), vw = () => (view === 2 ? W : cw), u = (px) => px * vw() / (cv.clientWidth || 360);
  const O = { s, base, c, img, opt }, snap = () => JSON.stringify([s.cmp.adj[`${k}|0`] || adj0(), s.cmp.adj[`${k}|1`] || adj0(), marks, s.cmp.st]);
  const stv = () => s.cmp.st[`${k}|${on.p}|${on.st}`] ||= {};
  const stRect = (j, kind) => { const t = stampOf(O, k, j, kind); if (!t.on) return null; const b = stampBox(g, t, cw), x = j * (cw + gap) + b.x - b.w; return [x, b.y - b.f, b.w, b.f * 1.25]; };
  const begin = () => { before ??= snap(); };
  const commit = async () => { if (before !== null && before !== snap()) { hist.push(before); $('#undo').disabled = false; before = null; await save('sessions', s); } before = null; };
  const box = (m) => { g.font = FONT(cw * m.w / 100); const w = g.measureText(m.text).width, h = cw * m.w / 100 * 1.3; return [m.x1 * W - w / 2, m.y1 * ch - h / 2, w, h]; };
  const handles = (m) => (m.t === 'text' ? [] : [[m.x1 * W, m.y1 * ch, 1], [m.x2 * W, m.y2 * ch, 2]]);
  let raf = 0; const draw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(paint); };
  function paint() {
    const z = cv.width / vw(); g.setTransform(z, 0, 0, z, -vx() * z, 0); g.fillStyle = '#fff'; g.fillRect(0, 0, W, ch); drawPair(g, O, k, 0, 0, cw);
    g.lineWidth = u(2); g.strokeStyle = '#e3a33c';
    if (on.m !== undefined) { const m = marks[on.m]; if (m.t === 'text') { const b = box(m); g.setLineDash([u(4), u(3)]); g.strokeRect(b[0] - 14, b[1] - 8, b[2] + 28, b[3] + 16); g.setLineDash([]); } for (const h of handles(m)) { g.beginPath(); g.arc(h[0], h[1], u(8), 0, 7); g.fillStyle = '#ffffffd9'; g.fill(); g.stroke(); } } else if (on.st) { const b = stRect(on.p, on.st); if (b) { g.setLineDash([u(4), u(3)]); g.strokeRect(b[0] - 10, b[1] - 6, b[2] + 20, b[3] + 12); g.setLineDash([]); } } else if (view === 2) g.strokeRect(on.p * (cw + gap) + u(1), u(1), cw - u(2), ch - u(2));
  }
  const fit = () => { const S = $('.stage'), ratio = ch / vw(), w = Math.floor(Math.min(S.clientWidth, S.clientHeight / ratio)); cv.style.width = w + 'px'; cv.style.height = Math.round(w * ratio) + 'px'; cv.width = view === 2 ? W : 1080; cv.height = Math.round(cv.width * ratio); $$('[data-v]').forEach((b) => { b.classList.toggle('dark', +b.dataset.v === view); b.setAttribute('aria-pressed', +b.dataset.v === view); }); paint(); };
  const range = (n, label, min, max, step, v) => `<label class="rg"><span>${label}</span><input type="range" data-r="${n}" min="${min}" max="${max}" step="${step}" value="${v}"><output>${v}</output></label>`;
  function panel() {
    const P = $('#panel'); P.scrollTop = 0;
    if (on.m !== undefined) {
      const m = marks[on.m], T = m.t === 'text';
      P.innerHTML = `${T ? `<label class="f">文字<input id="tx" maxlength="40" value="${esc(m.text)}"></label>` : ''}<div class="cols">${COLORS.map(([v, n]) => `<button data-c="${v}" aria-label="${n}色" aria-pressed="${m.c === v}" style="background:${v}"></button>`).join('')}<button id="rm" class="danger del">刪除</button></div>${range('w', T ? '大小' : '粗細', T ? 4 : 2, T ? 30 : 16, 1, m.w)}<button id="dup" class="full">複製一個</button><p class="mute" style="margin-top:8px">${T ? '拖曳文字可以移動。' : '拖曳線條可以移動，拖曳兩端圓點可以改方向和長短。'}點照片就回到調整照片。</p>`;
      if (T) { $('#tx').oninput = (e) => { begin(); m.text = e.target.value || ' '; draw(); }; $('#tx').onchange = commit; }
      $$('[data-c]').forEach((b) => { b.onclick = () => { begin(); m.c = b.dataset.c; commit(); panel(); draw(); }; });
      $('#rm').onclick = () => { begin(); marks.splice(on.m, 1); on = { p: view === 2 ? 1 : view }; commit(); panel(); draw(); };
      $('#dup').onclick = () => { begin(); const n = { ...m }; for (const q of ['y1', 'y2']) if (n[q] !== undefined) n[q] = Math.min(0.97, n[q] + 0.08); marks.push(n); on = { m: marks.length - 1 }; commit(); panel(); draw(); };
    } else if (on.st) {
      const t = stampOf(O, k, on.p, on.st), T = on.st === 'time', p = metaOf(s, base, k, on.p), d = new Date(p.taken || p.at);
      P.innerHTML = `<div class="b" style="margin-bottom:6px">${on.p ? 'After' : 'Before'} 的${T ? '拍攝時間' : '客戶名字'}</div>${T ? `<label class="f">時間<input id="tk" type="datetime-local" value="${iso(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}"></label><p class="${p.src === 'file' || !p.src ? 'bad' : 'mute'}" style="margin-bottom:8px">${SRC[p.src] || '舊版加入的照片，可能是加入 App 的時間，請確認。'}</p><button id="rd" class="full" style="margin-bottom:10px">從相簿原檔讀取時間</button><input type="file" id="rf" accept="image/*" hidden>${pick('lb', [['n', '純時間'], ['y', '加「拍攝時間」']], t.label ? 'y' : 'n')}<div style="height:8px"></div>${pick('fm', [['dt', '日期和時間'], ['d', '只有日期'], ['t', '只有時間']], t.fmt)}<div style="height:10px"></div>` : ''}<div class="cols">${COLORS.map(([v, n]) => `<button data-c="${v}" aria-label="${n}色" aria-pressed="${t.c === v}" style="background:${v}"></button>`).join('')}<button id="rm" class="danger del">刪除</button></div>${range('sw', '大小', 4, 14, 0.2, t.w)}<button id="all" class="full">樣式套用全部</button><p class="mute" style="margin-top:8px">拖曳可以移動。刪除後，點照片再按「${T ? '時間' : '名字'}」就能加回來。</p>`;
      const put = (o) => { begin(); Object.assign(stv(), o); commit(); panel(); draw(); };
      $$('[data-c]').forEach((b) => { b.onclick = () => put({ c: b.dataset.c }); });
      $$('[name=lb]').forEach((b) => { b.onchange = () => put({ label: b.value === 'y' }); }); $$('[name=fm]').forEach((b) => { b.onchange = () => put({ fmt: b.value }); });
      $('#rm').onclick = () => { begin(); stv().on = false; on = { p: on.p }; commit(); panel(); draw(); };
      $('#all').onclick = () => { begin(); const v = { ...stv(), on: true, label: t.label }; for (const q of ok) for (const j of [0, 1]) s.cmp.st[`${q}|${j}|${on.st}`] = { ...v }; commit(); draw(); toast('已套用到全部照片'); };
      const setT = async (v, src) => { p.taken = v; p.src = src; await tx(['pm'], (x) => { x.objectStore('pm').put(p); }); panel(); draw(); };
      if (T) { $('#tk').onchange = async (e) => { const v = new Date(e.target.value).getTime(); if (v) { await setT(v, 'edit'); toast('已改時間'); } }; $('#rd').onclick = () => $('#rf').click(); $('#rf').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; const r = await fileTime(f); if (r.src === 'file') return toast('這個檔案沒有拍攝時間，請自己填'); await setT(r.t, r.src); toast('已讀到拍攝時間'); }; }
    } else {
      const a = adj(on.p);
      P.innerHTML = `${range('z', '大小', 50, 400, 1, Math.round(a.z * 100))}${range('r', '角度', -45, 45, 0.5, +a.r.toFixed(1))}<div class="grid2"><button id="q">轉 90 度</button><button id="rs">還原這張</button></div><p class="mute" style="margin-top:6px">${view === 2 ? (on.p ? '正在調整 After。' : '正在調整 Before。') : ''}單指移動，兩指縮放和旋轉。</p>`;
      $('#q').onclick = () => { begin(); a.q = (a.q + 1) % 4; commit(); draw(); };
      $('#rs').onclick = () => { begin(); Object.assign(a, adj0()); commit(); panel(); draw(); };
    }
    $$('[data-r]').forEach((i) => { i.oninput = () => { begin(); const v = +i.value; i.nextElementSibling.textContent = v; if (on.m !== undefined) marks[on.m].w = v; else if (on.st) stv().w = v; else if (i.dataset.r === 'z') adj(on.p).z = v / 100; else adj(on.p).r = v; draw(); }; i.onchange = commit; });
  }
  $$('[data-add]').forEach((b) => { b.onclick = () => {
    begin(); const t = b.dataset.add, m = { t, c: '#d3281c', w: t === 'text' ? 10 : 6, x1: 0.58, y1: 0.4, x2: 0.72, y2: 0.5 };
    if (t === 'line' || t === 'dash') Object.assign(m, { x1: 0.05, x2: 0.95, y1: 0.5, y2: 0.5, c: '#ffd21f', w: 4 }); if (t === 'ring') Object.assign(m, { x1: 0.64, x2: 0.86, y1: 0.38, y2: 0.62 }); if (t === 'text') Object.assign(m, { x1: 0.75, y1: 0.25, text: '輸入文字' });
    if (view !== 2) { if (t === 'line' || t === 'dash') Object.assign(m, view ? { x1: 0.53, x2: 0.97 } : { x1: 0.03, x2: 0.47 }); else if (!view) { m.x1 -= 0.5; m.x2 -= 0.5; } }
    marks.push(m); on = { m: marks.length - 1 }; commit(); panel(); draw(); if (t === 'text') { $('#tx').focus(); $('#tx').select(); }
  }; });
  $$('[data-st]').forEach((b) => { b.onclick = () => { begin(); on = { st: b.dataset.st, p: view === 2 ? on.p ?? 1 : view }; if (!stampOf(O, k, on.p, on.st).on) stv().on = true; commit(); panel(); draw(); }; });
  $$('[data-go]').forEach((b) => { b.onclick = () => location.replace(`#/edit2/${s.id}/${encodeURIComponent(b.dataset.go)}/${view}`); });
  $$('[data-v]').forEach((b) => { b.onclick = () => { view = +b.dataset.v; on = { p: view === 2 ? 1 : view }; panel(); fit(); }; });
  $('.strip .dark').scrollIntoView({ inline: 'center', block: 'nearest' });
  $('#undo').onclick = async () => { const h = hist.pop(); if (!h) return; const [a, b, m, st] = JSON.parse(h); s.cmp.st = st; s.cmp.adj[`${k}|0`] = a; s.cmp.adj[`${k}|1`] = b; marks.splice(0, marks.length, ...m); on = { p: view === 2 ? on.p ?? 1 : view }; $('#undo').disabled = !hist.length; panel(); draw(); await save('sessions', s); };
  // 手勢
  const pts = new Map(); let act = null;
  const at = (e) => { const r = cv.getBoundingClientRect(); const z = vw() / r.width; return [(e.clientX - r.left) * z + vx(), (e.clientY - r.top) * z]; };
  const hit = ([x, y], m) => {
    if (m.t === 'text') { const b = box(m); const e = u(8); return x > b[0] - e && x < b[0] + b[2] + e && y > b[1] - e && y < b[1] + b[3] + e; }
    const a = [m.x1 * W, m.y1 * ch], b = [m.x2 * W, m.y2 * ch];
    if (m.t === 'ring') { const rx = Math.abs(b[0] - a[0]) / 2 || 1, ry = Math.abs(b[1] - a[1]) / 2 || 1, d = Math.hypot((x - (a[0] + b[0]) / 2) / rx, (y - (a[1] + b[1]) / 2) / ry); return Math.abs(d - 1) * Math.min(rx, ry) < u(15); }
    const L = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1, t = Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / L)); return Math.hypot(x - a[0] - t * (b[0] - a[0]), y - a[1] - t * (b[1] - a[1])) < u(15);
  };
  const stHit = (p) => { const j = p[0] > cw ? 1 : 0; for (const kind of ['time', 'name']) { const b = stRect(j, kind); if (b && p[0] > b[0] - u(6) && p[0] < b[0] + b[2] + u(6) && p[1] > b[1] - u(4) && p[1] < b[1] + b[3] + u(4)) { on = { st: kind, p: j }; return true; } } return false; };
  const two = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, t: Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }; };
  const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
  cv.onpointerdown = (e) => {
    if (pts.size > 1) return; e.preventDefault(); document.activeElement?.blur?.(); cv.setPointerCapture?.(e.pointerId); const p = at(e); pts.set(e.pointerId, p); begin();
    if (pts.size === 2) { if (on.m !== undefined || on.st) on = { p: p[0] > W / 2 ? 1 : 0 }; act = { k: 'pinch', s: two(), a: { ...adj(on.p) } }; panel(); draw(); return; }
    if (on.m !== undefined) { const h = handles(marks[on.m]).find((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < u(20)); if (h) { act = { k: 'end', n: h[2] }; return; } }
    let n = on.m !== undefined && hit(p, marks[on.m]) ? on.m : -1; for (let i = marks.length - 1; n < 0 && i >= 0; i--) if (hit(p, marks[i])) n = i;
    if (n >= 0) { on = { m: n }; act = { k: 'move', p, m: { ...marks[n] } }; } else if (stHit(p)) { const b = stampBox(g, stampOf(O, k, on.p, on.st), cw); act = { k: 'st', p, x: b.x / cw, y: b.y / ch }; } else { on = { p: p[0] > cw ? 1 : 0 }; act = { k: 'pan', p, a: { ...adj(on.p) } }; }
    panel(); draw();
  };
  cv.onpointermove = (e) => {
    if (!pts.has(e.pointerId) || !act) return; const p = at(e); pts.set(e.pointerId, p);
    if (act.k === 'pinch') { if (pts.size < 2) return; const q = two(), a = adj(on.p); let r = q.t - act.s.t; r = ((r + 540) % 360) - 180; r = Math.abs(r) < 4 ? 0 : r - Math.sign(r) * 4; let tot = act.a.q * 90 + act.a.r + r; const qq = Math.round(tot / 90); a.q = ((qq % 4) + 4) % 4; a.r = tot - qq * 90; a.z = clampN(act.a.z * q.d / act.s.d, 0.5, 4); a.x = clampN(act.a.x + (q.x - act.s.x) / cw, -0.9, 0.9); a.y = clampN(act.a.y + (q.y - act.s.y) / cw, -1.2, 1.2); }
    if (act.k === 'pan') { const a = adj(on.p); a.x = clampN(act.a.x + (p[0] - act.p[0]) / cw, -0.9, 0.9); a.y = clampN(act.a.y + (p[1] - act.p[1]) / cw, -1.2, 1.2); }
    if (act.k === 'st' && Math.hypot(p[0] - act.p[0], p[1] - act.p[1]) > u(3)) { const v = stv(); v.x = clampN(act.x + (p[0] - act.p[0]) / cw, 0, 1); v.y = clampN(act.y + (p[1] - act.p[1]) / ch, 0, 1); }
    if (act.k === 'move') { const m = marks[on.m], o = act.m, xs = [o.x1, o.x2].filter((v) => v !== undefined), ys = [o.y1, o.y2].filter((v) => v !== undefined), T = o.t === 'text', lox = T ? o.x1 : Math.min(...xs), hix = T ? o.x1 : Math.max(...xs), loy = T ? o.y1 : Math.min(...ys), hiy = T ? o.y1 : Math.max(...ys), dx = clampN((p[0] - act.p[0]) / W, -lox, 1 - hix), dy = clampN((p[1] - act.p[1]) / ch, -loy, 1 - hiy); m.x1 = o.x1 + dx; m.y1 = o.y1 + dy; m.x2 = o.x2 + dx; m.y2 = o.y2 + dy; }
    if (act.k === 'end') { const m = marks[on.m]; m['x' + act.n] = clampN(p[0] / W, 0, 1); let y = clampN(p[1] / ch, 0, 1); const oy = m['y' + (3 - act.n)]; if ((m.t === 'line' || m.t === 'dash') && Math.abs(y - oy) < 0.02) y = oy; m['y' + act.n] = y; }
    draw();
  };
  const up = (e) => { if (!pts.delete(e.pointerId)) return; if (pts.size) { act = null; return; } act = null; commit(); if (on.m === undefined && !on.st) panel(); };
  cv.onpointerup = up; cv.onpointercancel = up;
  panel(); fit(); const ro = new ResizeObserver(() => { if (!cv.isConnected) return ro.disconnect(); if (!pts.size) fit(); }); ro.observe($('.stage'));
}
// 交出檔案：先用手機的分享選單，不支援就下載。取消分享回傳 false
async function give(f) {
  if (navigator.canShare?.({ files: [f] })) { try { await navigator.share({ files: [f] }); return true; } catch (e) { if (e.name === 'AbortError') return false; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true;
}

// ---- 備份與還原 ----
async function vBackup() {
  const un = unsaved().length, tot = D.pm.size, last = await get('kv', 'lastBackup'), est = await navigator.storage?.estimate?.().catch(() => null);
  if (location.hash !== '#/backup') return;
  app.innerHTML = `${head('備份', null, last ? `上次備份 ${md(last)}` : '還沒備份過')}<div class="card hero"><div class="big">${un ? `${un} 張照片還沒備份` : '照片都備份了'}</div><div class="mute">手機裡共 ${tot} 張${est?.usage ? `，用了約 ${Math.max(1, Math.round(est.usage / 1048576))} MB` : ''}</div></div>
  <div class="card"><p>會做成一個 ZIP 檔，照片已經改好檔名、依月子中心和客戶分好資料夾。存到外接硬碟或雲端，最好各放一份。</p></div>
  <button class="full pri" id="new" ${D.clients.length ? '' : 'disabled'}>備份新照片和所有紀錄</button><button class="full" id="full" style="margin-top:8px" ${D.clients.length ? '' : 'disabled'}>完整備份（換手機用）</button><div id="out" style="margin-top:12px"></div>
  <h2>還原或搬到別支手機</h2><div class="card"><p class="mute">選這個 App 做的備份 ZIP。會和手機裡的資料合併，同一筆以較新的為準。有多個備份檔就一個一個還原。</p></div><button class="full" id="res">選備份檔還原</button><input type="file" id="zip" accept=".zip,application/zip" hidden>${tabs('備份')}`;
  const make = async (onlyNew) => {
    const o = $('#out'); $$('button').forEach((b) => { b.disabled = true; }); o.innerHTML = '<div class="card">整理中，請不要離開這一頁…</div>';
    try {
      const list = [...D.pm.values()].filter((p) => !onlyNew || !p.saved), files = [], idx = [];
      for (const p of list) { const s = sess(p.sid), c = s && client(s.cid), b = await get('photos', p.key); if (!c || !b) continue; const path = `${safe(c.center)}/${safe(c.id + '_' + c.name)}/${safe(photoName(s, nth(s, D.sessions), p.phase, p.shot))}`; files.push({ name: path, blob: b }); idx.push({ key: p.key, sid: p.sid, cid: p.cid, phase: p.phase, shot: p.shot, at: p.at, taken: p.taken, src: p.src, path }); }
      const cb = await get('kv', 'card'); if (cb) files.push({ name: 'card', blob: cb });
      files.unshift({ name: 'data.json', blob: new Blob([JSON.stringify({ app: 'body-log', v: 1, made: new Date().toISOString(), clients: D.clients, sessions: D.sessions, settings: D.set, photos: idx, cardType: cb?.type || '' })]) });
      const now = new Date(), f = new File([await makeZip(files)], `整體紀錄備份_${ymd(iso(now))}_${pad(now.getHours())}${pad(now.getMinutes())}.zip`, { type: 'application/zip' });
      if (location.hash !== '#/backup') return;
      o.innerHTML = `<div class="card"><div class="b">備份檔做好了（${idx.length} 張，${(f.size / 1048576).toFixed(1)} MB）</div><p class="mute" style="margin:6px 0 10px">按下面按鈕，選「儲存到檔案」。</p><button class="full pri" id="sv">儲存備份檔</button><div id="chk"></div></div>`;
      $('#sv').onclick = async () => { if (!(await give(f))) return; $('#chk').innerHTML = '<p class="b" style="margin:12px 0 8px">檔案確定存好了嗎？</p><div class="grid2"><button id="n">還沒</button><button class="dark" id="y">存好了</button></div>'; $('#n').onclick = () => { $('#chk').innerHTML = ''; }; $('#y').onclick = async () => { const at = new Map(idx.map((x) => [x.key, x.at])); await tx(['pm', 'kv'], (t) => { for (const [k, v] of at) { const p = D.pm.get(k); if (p && p.at === v) { p.saved = true; t.objectStore('pm').put(p); } } t.objectStore('kv').put(iso(), 'lastBackup'); }); toast('已標記為已備份'); vBackup(); }; };
    } catch (e) { o.innerHTML = `<div class="warn">備份沒有完成：${esc(e.message)}</div>`; }
    $$('button').forEach((b) => { b.disabled = false; });
  };
  $('#new').onclick = () => make(true); $('#full').onclick = () => make(false); $('#res').onclick = () => $('#zip').click();
  $('#zip').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return; const o = $('#out'); o.innerHTML = '<div class="card">還原中，請不要離開這一頁…</div>';
    try { const r = await restore(f); await load(); await vBackup(); $('#out').innerHTML = `<div class="card ok">還原完成：${r.c} 位客戶、${r.s} 堂課、${r.p} 張照片。</div>`; } catch (err) { o.innerHTML = `<div class="warn">沒有還原：${esc(err.message)}</div>`; }
  };
}
async function restore(f) {
  const z = await readZip(f), dj = z.get('data.json'); if (!dj) throw new Error('這個檔案不是這個 App 的備份檔');
  const j = JSON.parse(await dj.blob.text()); if (j.app !== 'body-log' || !Array.isArray(j.clients) || !Array.isArray(j.sessions)) throw new Error('這個檔案不是這個 App 的備份檔');
  const clash = j.clients.find((x) => { const c = client(x.id); return c && c.name !== x.name && c.birth !== x.birth; });
  if (clash) throw new Error(`編號 ${clash.id} 在兩支手機是不同客戶（${client(clash.id).name}、${clash.name}），合併會混在一起`);
  const newer = (a, b) => !b || (a.u || 0) > (b.u || 0), cs = j.clients.filter((x) => x.id && newer(x, client(x.id))), ss = j.sessions.filter((x) => x.id && ITEMS[x.item] && newer(x, sess(x.id)));
  const ph = []; for (const p of j.photos || []) { const e = z.get(p.path), old = D.pm.get(p.key); if (!e || (old && old.at >= p.at)) continue; const u = new Uint8Array(await e.blob.arrayBuffer()); if (crc32(u) !== e.crc) throw new Error('備份檔損壞，請換另一份'); ph.push([p, new Blob([u], { type: 'image/jpeg' })]); }
  const card = z.get('card') && !(await get('kv', 'card')) ? new Blob([await z.get('card').blob.arrayBuffer()], { type: j.cardType || 'image/jpeg' }) : null;
  await tx(['clients', 'sessions', 'pm', 'photos', 'kv'], (t) => {
    cs.forEach((x) => t.objectStore('clients').put(x)); ss.forEach((x) => t.objectStore('sessions').put(x));
    ph.forEach(([p, b]) => { t.objectStore('pm').put({ key: p.key, sid: p.sid, cid: p.cid, phase: p.phase, shot: p.shot, at: p.at, taken: p.taken, src: p.src, saved: true }); t.objectStore('photos').put(b, p.key); });
    if (!D.set.centers.length && j.settings) t.objectStore('kv').put(j.settings, 'settings'); if (card) t.objectStore('kv').put(card, 'card');
  });
  return { c: cs.length, s: ss.length, p: ph.length };
}

// ---- 設定 ----
const tierText = (p) => (p || []).map((x) => `${x.n}=${x.p}`).join('，');
const parseTiers = (t) => { const out = t.split(/[,，、\s]+/).filter(Boolean).map((x) => x.split(/[=＝]/).map(Number)); if (out.some((x) => x.length !== 2 || !(x[0] > 0) || !(x[1] >= 0))) return null; return out.map(([n, p]) => ({ n, p })); };
const putSet = async () => { await tx(['kv'], (t) => { t.objectStore('kv').put(D.set, 'settings'); }); };
async function vSet() {
  const cb = await get('kv', 'card'); if (location.hash !== '#/set') return;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  app.innerHTML = `${head('設定', null)}${standalone ? '' : '<div class="warn">現在是用瀏覽器打開。請先加到主畫面，再從主畫面的圖示打開使用，因為 iPhone 會把兩邊的資料分開存。<br><br>iPhone：用 Safari 打開，按分享，選「加入主畫面」。<br>Android：用 Chrome 打開，按右上選單，選「安裝應用程式」。</div>'}
  <h2>設定檔</h2><div class="grid2"><button id="imp" class="dark">匯入設定檔</button><button id="exp">匯出設定檔</button></div><input type="file" id="sf" accept=".json,application/json" hidden>
  <h2>名片圖</h2><div class="card">${cb ? '<img id="ci" alt="名片" style="max-width:220px;border-radius:10px;display:block;margin-bottom:10px">' : '<p class="mute" style="margin-bottom:10px">會放在對比圖右下角。</p>'}<button id="cu">${cb ? '換一張' : '上傳名片'}</button><input type="file" id="cf" accept="image/*" hidden></div>
  <h2>LINE 名稱開頭</h2><form id="pf" class="row"><input name="prefix" aria-label="LINE 名稱開頭" value="${esc(D.set.prefix)}" style="flex:1;min-height:46px;border:1px solid var(--line);border-radius:10px;background:#fff;padding:0 12px"><button>儲存</button></form>
  <h2>月子中心與價格</h2>${D.set.centers.map((c, i) => `<details class="card"><summary class="b" style="min-height:32px">${esc(c.name)}</summary>${cform(c, i)}</details>`).join('')}<details class="card"><summary class="b" style="min-height:32px">新增月子中心</summary>${cform({ items: [] }, -1)}</details>
  <p class="mute" style="margin-top:20px">資料只存在這支手機，不會上傳。程式版本 5。</p>${tabs('設定')}`;
  if (cb) $('#ci').src = url(cb);
  $('#cu').onclick = () => $('#cf').click(); $('#cf').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { const im = new Image(); im.src = url(f); await im.decode(); const k = Math.min(1, 1200 / im.naturalWidth), cv = document.createElement('canvas'); cv.width = im.naturalWidth * k; cv.height = im.naturalHeight * k; const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(im, 0, 0, cv.width, cv.height); const b = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.92)); await tx(['kv'], (t) => { t.objectStore('kv').put(b, 'card'); }); vSet(); } catch { toast('這張圖打不開'); } };
  $('#pf').onsubmit = async (e) => { e.preventDefault(); D.set.prefix = new FormData(e.target).get('prefix').trim(); await putSet(); toast('已儲存'); };
  $('#exp').onclick = () => give(new File([JSON.stringify({ app: 'body-log-settings', ...D.set }, null, 1)], '整體紀錄設定.json', { type: 'application/json' }));
  $('#imp').onclick = () => $('#sf').click(); $('#sf').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { const j = JSON.parse(await f.text()); if (j.app !== 'body-log-settings' || !Array.isArray(j.centers) || !j.centers.length) throw 0; D.set = { prefix: String(j.prefix || ''), centers: j.centers.map((c) => ({ name: String(c.name), code: String(c.code), short: String(c.short || ''), items: (c.items || []).filter((x) => ITEMS[x]), single: !!c.single, prices: (c.prices || []).map((x) => ({ n: +x.n, p: +x.p })).filter((x) => x.n > 0 && x.p >= 0) })) }; await putSet(); toast(`已匯入 ${D.set.centers.length} 間月子中心`); vSet(); } catch { toast('這不是設定檔'); } };
  $$('form[data-c]').forEach((f) => {
    f.onsubmit = async (e) => { e.preventDefault(); const d = new FormData(f), i = +f.dataset.c, p = parseTiers(d.get('prices')), name = d.get('name').trim(), code = d.get('code').trim().toUpperCase(); if (!name || !/^[A-Z]{1,4}$/.test(code)) return toast('名稱必填，代碼用 1 到 4 個英文字母'); if (!p) return toast('價格請寫成 1=3000，3=9000'); if (D.set.centers.some((x, n) => n !== i && (x.name === name || x.code === code))) return toast('名稱或代碼重複了'); const o = { name, code, short: d.get('short').trim(), items: d.getAll('items'), single: d.get('single') === 'y', prices: p }; if (i < 0) D.set.centers.push(o); else { const old = D.set.centers[i].name; D.set.centers[i] = o; if (old !== name) for (const c of D.clients.filter((x) => x.courses.some((k) => k.center === old))) await save('clients', syncCourses({ ...c, courses: c.courses.map((k) => (k.center === old ? { ...k, center: name } : k)) })); } await putSet(); toast('已儲存'); vSet(); };
    const del = $('[data-del]', f); if (del) del.onclick = async () => { const c = D.set.centers[+f.dataset.c]; if (D.clients.some((x) => x.courses.some((k) => k.center === c.name))) return toast('還有客戶在這間，不能刪除'); if (!confirm(`刪除 ${c.name}？`)) return; D.set.centers.splice(+f.dataset.c, 1); await putSet(); vSet(); };
  });
}
const cform = (c, i) => `<form data-c="${i}" style="margin-top:10px">${field('name', '名稱', c.name)}<div class="grid2">${field('code', '編號代碼', c.code, 'text', 'placeholder="例如 AE" autocapitalize="characters"')}${field('short', 'LINE 簡字', c.short)}</div><fieldset><legend>有哪些課程</legend>${pick('items', Object.keys(ITEMS), c.items, true)}</fieldset>${field('prices', '價格（堂數=總價）', tierText(c.prices), 'text', 'placeholder="1=3000，3=9000"')}${yn('single', '可以單堂加購', c.single ? 'y' : 'n')}<div class="grid2"><button class="dark">儲存</button>${i >= 0 ? '<button type="button" class="danger" data-del>刪除</button>' : ''}</div></form>`;

// ---- 路由 ----
async function render() {
  stopCam(); urls.forEach((u) => URL.revokeObjectURL(u)); urls = [];
  const [v, ...a] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent); scrollTo(0, 0);
  const R = { '': vHome, clients: vClients, new: () => vForm(), sedit: vSessEdit, edit: vForm, c: vClient, up: vUp, plan: vPlan, s: vSession, cam: vCam, cmp: vCmp, edit2: vCmpEdit, backup: vBackup, set: vSet };
  try { await (R[v] || vHome)(...a); } catch (e) { console.error(e); app.innerHTML = `${head('這一頁打不開', '#/')}<div class="warn">${esc(e.message)}</div>`; }
}
addEventListener('hashchange', render);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCam(); else if (location.hash.startsWith('#/cam/')) resume?.(); });
(async () => {
  try { db = await openDb(); await load(); navigator.storage?.persist?.(); await render(); } catch (e) { app.innerHTML = `<div class="warn">無法開啟資料庫：${esc(e.message)}。請關閉私密瀏覽後再試。</div>`; }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
