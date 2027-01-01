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
  D = { clients, sessions, pm: new Map(pm.map((x) => [x.key, x])), set: set || { centers: [], prefix: '' } };
}
async function save(store, rec) {
  rec.u = Date.now();
  await tx([store], (t) => { t.objectStore(store).put(rec); });
  const list = D[store], i = list.findIndex((x) => x.id === rec.id);
  if (i < 0) list.push(rec); else list[i] = rec;
}
async function savePhoto(s, phase, shot, blob) {
  const meta = { key: pkey(s.id, phase, shot), sid: s.id, cid: s.cid, phase, shot, at: Date.now(), saved: false };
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
let tt; const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.toggle('top', location.hash.startsWith('#/cam/')); t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), 2600); };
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
function vForm(id) {
  const c = id ? client(id) : { q: {} }; if (!c) return go('#/clients');
  if (!D.set.centers.length) { toast('請先設定月子中心'); return go('#/set'); }
  const q = c.q || {};
  app.innerHTML = `${head(id ? '修改客戶' : '新增客戶', id ? '#/c/' + encodeURIComponent(id) : '#/clients')}<form id="f" novalidate>
  <h2>課程</h2><fieldset><legend>月子中心</legend>${pick('center', D.set.centers.map((x) => x.name), c.center)}</fieldset>
  <div class="grid2">${field('name', '名字（必填）', c.name)}${field('room', '房號', c.room, 'text', 'autocapitalize="characters"')}${field('buy', '購買日期', c.buy || (id ? '' : iso()), 'date')}${field('first', '首次服務日', c.first || (id ? '' : iso()), 'date')}${field('lessons', '堂數（必填）', c.lessons, 'number', 'inputmode="numeric" min="1"')}${field('amount', id ? '已付總金額' : '特殊方案總價', id ? c.amount : '', 'number', `inputmode="numeric" placeholder="${id ? '' : '沒有就留空'}"`)}${field('prior', '用 App 前已上', c.prior || '', 'number', 'inputmode="numeric" placeholder="0 堂"')}${field('left', '離開月子中心日', c.left, 'date')}</div><div id="price" class="mute" style="margin-bottom:10px"></div>
  <h2>照片同意</h2><p class="mute" style="margin-bottom:8px">課程中會拍攝前後對比照，不會拍到臉部。</p>${yn('keep', '同意拍照，留作服務紀錄', c.keep)}${yn('pub', '同意公開用於網路媒體與社群', c.pub)}<p class="mute">不同意公開也可以預約，之後隨時能改。</p>
  <h2>基本資料</h2><div class="grid2">${field('phone', '連絡電話', c.phone, 'tel')}${field('age', '年齡', c.age, 'number', 'inputmode="numeric"')}${field('h', '身高 cm', c.h, 'number', 'inputmode="decimal" step="any"')}${field('w', '體重 kg', c.w, 'number', 'inputmode="decimal" step="any"')}${field('parity', '胎次', c.parity, 'number', 'inputmode="numeric"')}${field('birth', '最後生產日期', c.birth, 'date')}${field('hospital', '生產醫院', c.hospital)}${field('bw', '寶寶出生體重 g', c.bw, 'number', 'inputmode="numeric"')}</div>
  <fieldset><legend>生產方式</legend>${pick('delivery', ['自然產', '剖腹產'], c.delivery)}</fieldset><fieldset><legend>寶寶性別</legend>${pick('sex', ['男', '女'], c.sex)}</fieldset>
  <h2>身體狀況</h2>${yn('leak', '咳嗽、打噴嚏、大笑或跑步時，會漏尿嗎？', q.leak)}${yn('back', '常腰酸背痛，或久站時腰痛加劇嗎？', q.back)}${yn('asym', '照鏡子看腰部以下，兩邊會不對稱嗎？例如髖關節突出、臀部大小不同', q.asym)}
  <h2>服務前安全確認</h2>${yn('preg', '目前懷孕中嗎？', q.preg)}${yn('wound', '有傷口未癒合、異常出血、發燒或單側小腿腫痛嗎？', q.wound)}${yn('doc', '醫師曾要求避免按壓或運動嗎？', q.doc)}<div id="safe" class="warn" hidden>先請客戶詢問醫師，確認可以後再安排服務。</div>
  <h2>付款與備註</h2><fieldset><legend>付款方式</legend>${pick('pay', ['轉帳', '現金', '其他'], c.pay)}</fieldset>${field('last5', '帳號後五碼（轉帳才填）', c.last5, 'text', 'inputmode="numeric" maxlength="5"')}<label class="f">備註<textarea name="note" rows="3">${esc(c.note)}</textarea></label>
  <button class="full pri">${id ? '儲存' : '建立客戶'}</button></form>`;
  const f = $('#f'), val = (n) => String(new FormData(f).get(n) ?? '').trim();
  const sync = () => {
    $('#safe').hidden = !SAFETY.some((k) => val(k) === 'y');
    if (!id) { const n = +val('lessons'), p = n > 0 && center(val('center')) ? listPrice(center(val('center')), n) : null; $('#price').textContent = p === null ? '' : `定價 ${money(p)}${val('amount') ? `，這位收 ${money(+val('amount'))}` : ''}`; }
  };
  f.oninput = sync; sync();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const n = Math.floor(+val('lessons')), ct = center(val('center'));
    if (!val('name')) return toast('請填名字');
    if (!ct) return toast('請選月子中心');
    if (!(n > 0)) return toast('請填堂數');
    const amt = val('amount') !== '' ? +val('amount') : id ? c.amount : listPrice(ct, n);
    if (amt === null || !(amt >= 0)) return toast('這個堂數沒有定價，請填總價');
    const o = { ...c, id: id || nextId(ct.code, D.clients), center: ct.name, lessons: n, amount: amt, prior: +val('prior') || 0, q: {} };
    for (const k of ['name', 'room', 'buy', 'first', 'left', 'keep', 'pub', 'phone', 'age', 'h', 'w', 'parity', 'birth', 'hospital', 'bw', 'delivery', 'sex', 'pay', 'last5', 'note']) o[k] = val(k);
    for (const k of ['leak', 'back', 'asym', ...SAFETY]) o.q[k] = val(k);
    if (!id) o.log = [{ date: o.buy || iso(), to: n, pay: amt }];
    await save('clients', o); toast(id ? '已儲存' : `已建立 ${o.id}`); go('#/c/' + encodeURIComponent(o.id));
  };
}
const risky = (c) => SAFETY.some((k) => c.q?.[k] === 'y');
function vClient(id) {
  const c = client(id); if (!c) return go('#/clients');
  const ss = D.sessions.filter((s) => s.cid === id).sort(order), r = left(c, D.sessions), out = c.left && c.left < iso(), ln = lineName(c, center(c.center), D.set.prefix);
  const cols = ss.flatMap((s) => phases(s).filter((p) => Object.values(s.m?.[p] || {}).some((v) => v !== '' && v != null)).map((p) => ({ s, p })));
  const names = Object.values(ITEMS).flatMap((i) => [...i.sizes, ...i.nums]);
  const val = (x, k) => { const v = x.s.m[x.p][k]; return v === '' || v == null ? null : +v; };
  const rows = names.map((k) => { const v = cols.filter((x) => val(x, k) !== null); if (!v.length) return ''; const a = val(v[0], k), b = val(v.at(-1), k), d = +(b - a).toFixed(1); return `<tr><td>${k}</td><td>${a}<div class="mute">${md(v[0].s.date)} ${PHASE[v[0].p]}</div></td><td>${b}<div class="mute">${md(v.at(-1).s.date)} ${PHASE[v.at(-1).p]}</div></td><td class="b">${d > 0 ? '+' : ''}${d} ${k === '幾指分離' ? '指' : 'cm'}</td></tr>`; }).join('');
  app.innerHTML = `${head(c.name, '#/clients', `${c.id}，${c.center}${c.room ? ' ' + c.room + ' 房' : ''}`)}
  ${risky(c) ? '<div class="warn">安全確認有勾「是」。先請客戶詢問醫師，確認可以後再安排服務。</div>' : ''}
  <div class="card hero between"><div><div class="big">${c.lessons} 堂剩 ${r} 堂</div><div class="mute">已付 ${money(c.amount)}${c.birth ? `，今天產後 ${days(iso(), c.birth)} 天` : ''}</div></div>${out ? '<div class="mute">已離開，不可續購</div>' : `<a class="btn" href="#/up/${encodeURIComponent(id)}">加購</a>`}</div>
  ${r < 0 ? '<div class="warn">排課超過購買的堂數。</div>' : ''}
  <div class="card between"><div><div class="mute">LINE 名稱${ln.length > 20 ? `（${ln.length} 字，超過 20 字）` : ''}</div><div class="b" style="overflow-wrap:anywhere">${esc(ln)}</div></div><button id="copy">複製</button></div>
  <a class="btn full pri" href="#/plan/${encodeURIComponent(id)}">排課</a>
  <h2>服務紀錄</h2>${[...ss].reverse().map((s) => `<a class="card between" href="#/s/${s.id}"><div><div class="b">${esc(s.item)}，第 ${nth(s, D.sessions)} 次</div><div class="mute">${md(s.date)} ${esc(s.time)}</div></div><div class="mute">${hasPhotos(s) ? `${state(s).have}/${state(s).need} 張` : '免拍照'}</div></a>`).join('') || '<div class="card mute">還沒有排課。</div>'}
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
  const o = upsell(center(c.center), c.lessons, c.amount, iso(), c.left);
  let i = 0;
  const draw = () => {
    app.innerHTML = `${head('加購課程', '#/c/' + encodeURIComponent(id), `${c.name}，目前 ${c.lessons} 堂，已付 ${money(c.amount)}`)}
    ${o.length ? o.map((x, k) => `<button class="card between full" data-i="${k}" aria-pressed="${k === i}" style="border:2px solid ${k === i ? 'var(--brand)' : '#fff'};color:var(--ink);text-align:left"><span><span class="big" style="display:block">${x.add <= 2 && !tiersOf(center(c.center)).some((t) => t.n === x.to) ? `加 ${x.add} 堂` : `改成 ${x.to} 堂`}</span><span class="mute">加購後共 ${x.to} 堂，多 ${x.add} 堂</span></span><span class="big">${money(x.pay)}</span></button>`).join('') + `<div class="card"><div class="between"><span class="b">這次要收</span><span style="font-size:28px;font-weight:700">${money(o[i].pay)}</span></div><div class="mute">${o[i].why}</div><div class="mute">加購後共 ${o[i].to} 堂，總額 ${money(c.amount + o[i].pay)}</div></div><button class="full pri" id="ok">確認加購</button>` : '<div class="card">目前沒有可以加購的方案。客戶已離開月子中心、已是最高方案，或還沒設定價格。</div>'}`;
    $$('[data-i]').forEach((b) => { b.onclick = () => { i = +b.dataset.i; draw(); }; });
    if ($('#ok')) $('#ok').onclick = async (e) => { e.target.disabled = true; const x = o[i]; await save('clients', { ...c, lessons: x.to, amount: c.amount + x.pay, log: [...(c.log || []), { date: iso(), to: x.to, pay: x.pay }] }); toast(`已改成 ${x.to} 堂`); go('#/c/' + encodeURIComponent(id)); };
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
  ${hasPhotos(s) ? `${c.keep !== 'y' ? `<div class="warn">客戶還沒同意拍照留存，不能拍照。<br><a href="#/edit/${encodeURIComponent(c.id)}">去填同意</a></div>` : ''}
  <div class="steps"><div class="${x.shot ? 'on' : ''}">已拍 ${x.have}/${x.need}</div><div class="${x.shared ? 'on' : ''}">已拼圖</div><div class="${x.shared ? 'on' : ''}">已傳</div><div class="${x.saved ? 'on' : ''}">已備份</div></div>
  <label class="q"><span class="t">這次要拍課前照<br><span class="mute">第一次才需要，當作之後的對比基準</span></span><input type="checkbox" id="bf" style="width:26px;height:26px" ${s.before ? 'checked' : ''}></label>
  ${c.keep === 'y' ? phases(s).map(block).join('') : ''}
  <h2>量測</h2><div class="card"><table><thead><tr><th>部位</th>${phases(s).map((p) => `<th>${PHASE[p]}</th>`).join('')}</tr></thead><tbody>${mk.map((k) => `<tr><td>${k}<span class="mute"> ${k === '幾指分離' ? '指' : 'cm'}</span></td>${phases(s).map((p) => `<td><input aria-label="${PHASE[p]} ${k}" data-m="${p}" data-k="${k}" type="number" step="any" inputmode="decimal" value="${esc(s.m?.[p]?.[k])}" style="width:88px;min-height:44px;border:1px solid var(--line);border-radius:10px;padding:0 8px;text-align:right;background:#fff"></td>`).join('')}</tr>`).join('')}</tbody></table></div>
  <a class="btn full pri" href="#/cmp/${s.id}">做對比圖</a>` : '<div class="card">這個項目免拍照，也不用量測。</div>'}
  <div style="margin-top:20px"><button class="full danger" id="del">刪除這堂課</button></div>${tabs('')}`;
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
  async function keep(make) {
    if (busy) return; busy = true; const k = shots[i];
    try { await savePhoto(s, phase, k, await make()); toast(`${k} 已存`); navigator.vibrate?.(30); if (!alive()) return; if (it.sizes.includes(k)) { retake = false; await draw(); $('#val')?.focus(); } else next(); } catch (e) { toast(e?.name === 'QuotaExceededError' ? '手機空間不足，照片沒有存到' : '照片沒有存到，請再拍一次'); } finally { busy = false; }
  }
  $('#gh').onclick = () => { ghostOn = !ghostOn; ghost.hidden = !ghostOn; };
  $('#file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) keep(async () => { const im = new Image(); im.src = url(f); await im.decode(); return toJpeg(im, im.naturalWidth, im.naturalHeight); }); };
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

// ---- 對比圖 ----
async function vCmp(id) {
  const s = sess(id), c = s && client(s.cid); if (!c || !hasPhotos(s)) return go('#/');
  const base = baseline(s, D.sessions), my = location.hash, ang = ITEMS[s.item].angles;
  const ok = base ? ang.filter((k) => D.pm.has(pkey(base.id, 'before', k)) && D.pm.has(pkey(s.id, 'after', k))) : [];
  if (!ok.length) { app.innerHTML = `${head('對比圖', '#/s/' + id)}<div class="card">${base ? '還沒有同一個角度的課前照和課後照。先拍完再來做對比圖。' : '找不到課前照。請在第一次服務的紀錄裡打開「這次要拍課前照」，再拍照或選照片。'}</div>`; return; }
  let sel = s.item === '骨盆' && ok.includes('正面') && ok.includes('背面') ? ['正面', '背面'] : [...ok], arrows = [], card = true, file = null, run = 0;
  const cardBlob = await get('kv', 'card'), img = {};
  const im = async (b) => { const x = new Image(); x.src = url(b); await x.decode(); return x; };
  for (const k of ok) img[k] = [await im(await get('photos', pkey(base.id, 'before', k))), await im(await get('photos', pkey(s.id, 'after', k)))];
  const cardImg = cardBlob ? await im(cardBlob) : null;
  if (location.hash !== my) return;
  app.innerHTML = `${head(c.name + '的對比圖', '#/s/' + id, `${s.item}，課前 ${md(base.date)}，課後 ${md(s.date)}`)}<canvas class="col" role="img" aria-label="課前課後對比圖，點一下可以加箭頭"></canvas><p class="mute" style="margin:8px 0">點課後照可以加箭頭，再點一次箭頭就移除。</p>
  <fieldset><legend>放哪些角度</legend>${pick('ang', ok, sel, true)}</fieldset><div class="grid2" style="margin-bottom:10px"><button id="clr">清除箭頭</button><button id="card" aria-pressed="true">${cardImg ? '隱藏名片' : '加名片'}</button></div>
  ${c.pub !== 'y' ? '<div class="warn">客戶沒有同意公開，這張圖只能傳給本人。</div>' : ''}<button class="full pri" id="share" disabled>分享到 LINE</button><div id="after"></div>`;
  const cv = $('canvas'), g = cv.getContext('2d'); let cells = [];
  async function draw() {
    const me = ++run, pairs = sel.length > 2 ? 2 : 1, W = 1440, gap = 6, cw = (W - gap * (pairs * 2 - 1)) / (pairs * 2), ch = cw * 4 / 3, lab = pairs === 2 ? 46 : 0, rows = Math.ceil(sel.length / pairs), foot = card && cardImg ? 190 : 80;
    cv.width = W; cv.height = rows * (ch + lab + gap) + foot; g.fillStyle = '#fff'; g.fillRect(0, 0, W, cv.height); cells = []; g.textAlign = 'center'; g.textBaseline = 'middle';
    const font = (n) => `700 ${n}px -apple-system,"PingFang TC","Noto Sans TC",sans-serif`;
    sel.forEach((k, n) => {
      const x0 = (n % pairs) * (cw + gap) * 2, y = Math.floor(n / pairs) * (ch + lab + gap);
      [0, 1].forEach((j) => { const x = x0 + j * (cw + gap); g.drawImage(img[k][j], x, y, cw, ch); if (j) cells.push({ k, x, y, w: cw, h: ch }); });
      if (lab) { g.fillStyle = '#17302e'; g.font = font(28); g.fillText(`${k}　前｜後`, x0 + cw, y + ch + lab / 2); }
    });
    for (const a of arrows) { const q = cells.find((z) => z.k === a.k); if (!q) continue; const dir = a.x < 0.5 ? 1 : -1, L = q.w * 0.13, x = q.x + a.x * q.w, y = q.y + a.y * q.h; g.strokeStyle = '#d3281c'; g.lineWidth = Math.max(6, q.w / 60); g.lineCap = g.lineJoin = 'round'; g.beginPath(); g.moveTo(x - dir * L, y - L * 0.35); g.lineTo(x, y); g.moveTo(x - dir * L * 0.42, y - L * 0.45); g.lineTo(x, y); g.lineTo(x - dir * L * 0.5, y + L * 0.18); g.stroke(); }
    const fy = cv.height - foot / 2; g.fillStyle = '#17302e'; g.font = font(40);
    if (card && cardImg) { const h = 160, w = Math.min(460, h * cardImg.naturalWidth / cardImg.naturalHeight), hh = w * cardImg.naturalHeight / cardImg.naturalWidth; g.drawImage(cardImg, W - w - 16, fy - hh / 2, w, hh); g.textAlign = 'left'; g.fillText(`課前 ${md(base.date)}　課後 ${md(s.date)}`, 24, fy); } else if (pairs === 1) { g.fillText(`課前 ${md(base.date)}`, W / 4, fy); g.fillText(`課後 ${md(s.date)}`, W * 3 / 4, fy); } else g.fillText(`課前 ${md(base.date)}　課後 ${md(s.date)}`, W / 2, fy);
    $('#share').disabled = true; file = null;
    const b = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.92)); if (me !== run || !b) return;
    file = new File([b], `${s.cid}_${s.item}_${ymd(s.date)}_對比.jpg`, { type: 'image/jpeg' }); if ($('#share')) $('#share').disabled = false;
  }
  cv.onclick = (e) => { const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) * cv.width / r.width, y = (e.clientY - r.top) * cv.height / r.height, q = cells.find((z) => x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h); if (!q) return; const a = { k: q.k, x: (x - q.x) / q.w, y: (y - q.y) / q.h }, n = arrows.findIndex((z) => z.k === a.k && Math.hypot(z.x - a.x, z.y - a.y) < 0.1); if (n >= 0) arrows.splice(n, 1); else arrows.push(a); draw(); };
  $$('[name=ang]').forEach((b) => { b.onchange = () => { const n = ok.filter((k) => $$('[name=ang]').find((z) => z.value === k).checked); if (!n.length) { b.checked = true; return toast('至少選一個角度'); } sel = n; draw(); }; });
  $('#clr').onclick = () => { arrows = []; draw(); };
  $('#card').onclick = (e) => { if (!cardImg) { toast('請到設定上傳名片圖'); return; } card = !card; e.target.textContent = card ? '隱藏名片' : '顯示名片'; draw(); };
  $('#share').onclick = async () => { if (!file) return; if (await give(file)) $('#after').innerHTML = '<div class="card" style="margin-top:10px"><div class="b" style="margin-bottom:8px">已經傳給客戶了嗎？</div><div class="grid2"><button id="no">還沒</button><button class="dark" id="yes">傳好了</button></div></div>', $('#no').onclick = () => { $('#after').innerHTML = ''; }, $('#yes').onclick = async () => { s.shared = iso(); await save('sessions', s); toast('已標記為已傳'); go('#/s/' + s.id); }; };
  draw();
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
      for (const p of list) { const s = sess(p.sid), c = s && client(s.cid), b = await get('photos', p.key); if (!c || !b) continue; const path = `${safe(c.center)}/${safe(c.id + '_' + c.name)}/${safe(photoName(s, nth(s, D.sessions), p.phase, p.shot))}`; files.push({ name: path, blob: b }); idx.push({ key: p.key, sid: p.sid, cid: p.cid, phase: p.phase, shot: p.shot, at: p.at, path }); }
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
    ph.forEach(([p, b]) => { t.objectStore('pm').put({ key: p.key, sid: p.sid, cid: p.cid, phase: p.phase, shot: p.shot, at: p.at, saved: true }); t.objectStore('photos').put(b, p.key); });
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
  <p class="mute" style="margin-top:20px">資料只存在這支手機，不會上傳。程式版本 1。</p>${tabs('設定')}`;
  if (cb) $('#ci').src = url(cb);
  $('#cu').onclick = () => $('#cf').click(); $('#cf').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { const im = new Image(); im.src = url(f); await im.decode(); const k = Math.min(1, 1200 / im.naturalWidth), cv = document.createElement('canvas'); cv.width = im.naturalWidth * k; cv.height = im.naturalHeight * k; const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(im, 0, 0, cv.width, cv.height); const b = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.92)); await tx(['kv'], (t) => { t.objectStore('kv').put(b, 'card'); }); vSet(); } catch { toast('這張圖打不開'); } };
  $('#pf').onsubmit = async (e) => { e.preventDefault(); D.set.prefix = new FormData(e.target).get('prefix').trim(); await putSet(); toast('已儲存'); };
  $('#exp').onclick = () => give(new File([JSON.stringify({ app: 'body-log-settings', ...D.set }, null, 1)], '整體紀錄設定.json', { type: 'application/json' }));
  $('#imp').onclick = () => $('#sf').click(); $('#sf').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { const j = JSON.parse(await f.text()); if (j.app !== 'body-log-settings' || !Array.isArray(j.centers) || !j.centers.length) throw 0; D.set = { prefix: String(j.prefix || ''), centers: j.centers.map((c) => ({ name: String(c.name), code: String(c.code), short: String(c.short || ''), items: (c.items || []).filter((x) => ITEMS[x]), single: !!c.single, prices: (c.prices || []).map((x) => ({ n: +x.n, p: +x.p })).filter((x) => x.n > 0 && x.p >= 0) })) }; await putSet(); toast(`已匯入 ${D.set.centers.length} 間月子中心`); vSet(); } catch { toast('這不是設定檔'); } };
  $$('form[data-c]').forEach((f) => {
    f.onsubmit = async (e) => { e.preventDefault(); const d = new FormData(f), i = +f.dataset.c, p = parseTiers(d.get('prices')), name = d.get('name').trim(), code = d.get('code').trim().toUpperCase(); if (!name || !/^[A-Z]{1,4}$/.test(code)) return toast('名稱必填，代碼用 1 到 4 個英文字母'); if (!p) return toast('價格請寫成 1=3000，3=9000'); if (D.set.centers.some((x, n) => n !== i && (x.name === name || x.code === code))) return toast('名稱或代碼重複了'); const o = { name, code, short: d.get('short').trim(), items: d.getAll('items'), single: d.get('single') === 'y', prices: p }; if (i < 0) D.set.centers.push(o); else { const old = D.set.centers[i].name; D.set.centers[i] = o; if (old !== name) for (const c of D.clients.filter((x) => x.center === old)) await save('clients', { ...c, center: name }); } await putSet(); toast('已儲存'); vSet(); };
    const del = $('[data-del]', f); if (del) del.onclick = async () => { const c = D.set.centers[+f.dataset.c]; if (D.clients.some((x) => x.center === c.name)) return toast('還有客戶在這間，不能刪除'); if (!confirm(`刪除 ${c.name}？`)) return; D.set.centers.splice(+f.dataset.c, 1); await putSet(); vSet(); };
  });
}
const cform = (c, i) => `<form data-c="${i}" style="margin-top:10px">${field('name', '名稱', c.name)}<div class="grid2">${field('code', '編號代碼', c.code, 'text', 'placeholder="例如 AE" autocapitalize="characters"')}${field('short', 'LINE 簡字', c.short)}</div><fieldset><legend>有哪些課程</legend>${pick('items', Object.keys(ITEMS), c.items, true)}</fieldset>${field('prices', '價格（堂數=總價）', tierText(c.prices), 'text', 'placeholder="1=3000，3=9000"')}${yn('single', '可以單堂加購', c.single ? 'y' : 'n')}<div class="grid2"><button class="dark">儲存</button>${i >= 0 ? '<button type="button" class="danger" data-del>刪除</button>' : ''}</div></form>`;

// ---- 路由 ----
async function render() {
  stopCam(); urls.forEach((u) => URL.revokeObjectURL(u)); urls = [];
  const [v, ...a] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent); scrollTo(0, 0);
  const R = { '': vHome, clients: vClients, new: () => vForm(), edit: vForm, c: vClient, up: vUp, plan: vPlan, s: vSession, cam: vCam, cmp: vCmp, backup: vBackup, set: vSet };
  try { await (R[v] || vHome)(...a); } catch (e) { console.error(e); app.innerHTML = `${head('這一頁打不開', '#/')}<div class="warn">${esc(e.message)}</div>`; }
}
addEventListener('hashchange', render);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCam(); else if (location.hash.startsWith('#/cam/')) resume?.(); });
(async () => {
  try { db = await openDb(); await load(); navigator.storage?.persist?.(); await render(); } catch (e) { app.innerHTML = `<div class="warn">無法開啟資料庫：${esc(e.message)}。請關閉私密瀏覽後再試。</div>`; }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
