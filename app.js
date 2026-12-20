'use strict';
/* ==========================================================
   여행 플래너 — 서버 없이 브라우저(localStorage)에 저장
   ========================================================== */

const KEY = 'tripPlanner.v1';
const CATS = {
  sight: ['🏛️', '관광'],
  food:  ['🍽️', '식사'],
  cafe:  ['☕', '카페'],
  stay:  ['🏨', '숙소'],
  move:  ['🚆', '이동'],
  shop:  ['🛍️', '쇼핑'],
  etc:   ['📍', '기타'],
};
const COLORS = ['#0f766e', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#ca8a04', '#16a34a', '#475569'];
const WD = ['일', '월', '화', '수', '목', '금', '토'];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const enc = encodeURIComponent;

const app = $('#app');
const modal = $('#modal');
const fileInput = $('#fileInput');

let state = load();
let ui = { tripId: null, day: 'all', sel: null };
let pendingShare = null;

/* ---------------- 저장소 ---------------- */
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && Array.isArray(d.trips)) return d;
  } catch (e) { /* ignore */ }
  return { version: 1, trips: [] };
}
let persistAsked = false;
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    toast('저장 공간이 부족해 저장하지 못했어요.');
  }
  if (!persistAsked && navigator.storage?.persist) {
    persistAsked = true;
    navigator.storage.persist().catch(() => {});
  }
}
const getTrip = (id) => state.trips.find((t) => t.id === id);

/* ---------------- 날짜 ---------------- */
const pad = (n) => String(n).padStart(2, '0');
const toDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => fmtDate(new Date());
function daysOf(trip) {
  const out = [];
  if (!trip.start || !trip.end) return out;
  const d = toDate(trip.start), e = toDate(trip.end);
  while (d <= e && out.length < 366) { out.push(fmtDate(d)); d.setDate(d.getDate() + 1); }
  return out;
}
function dLabel(s) { const d = toDate(s); return `${d.getMonth() + 1}/${d.getDate()} (${WD[d.getDay()]})`; }
function dLabelLong(s) { const d = toDate(s); return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} (${WD[d.getDay()]})`; }
const diffDays = (a, b) => Math.round((toDate(a) - toDate(b)) / 864e5);
function tripStatus(trip) {
  const t = today();
  if (trip.end < t) return { cls: 'past', text: '다녀옴' };
  if (trip.start <= t) return { cls: 'now', text: `여행 중 · ${diffDays(t, trip.start) + 1}일차` };
  const n = diffDays(trip.start, t);
  return { cls: 'soon', text: n === 0 ? 'D-DAY' : `D-${n}` };
}

/* ---------------- 일정 유틸 ---------------- */
const hasCoords = (it) => typeof it.lat === 'number' && typeof it.lng === 'number';
const hasPlace = (it) => hasCoords(it) || !!(it.placeName || it.address);
const sortItems = (a) => [...a].sort((x, y) =>
  (x.time || '99:99').localeCompare(y.time || '99:99') || (x.created || 0) - (y.created || 0));
const catOf = (it) => CATS[it.cat] || CATS.etc;
function itemsByDay(trip) {
  const days = daysOf(trip);
  const map = Object.fromEntries(days.map((d) => [d, []]));
  const wish = [];
  for (const it of trip.items) (map[it.date] || wish).push(it);
  for (const d of days) map[d] = sortItems(map[d]);
  return { days, map, wish: sortItems(wish) };
}
const sumCost = (items) => items.reduce((s, it) => s + (Number(it.cost) || 0), 0);
const fmtCost = (n, cur) => `${Number(n).toLocaleString('ko-KR')}${cur ? ' ' + cur : ''}`;

/* ---------------- Google 지도 ---------------- */
function placeQuery(it) {
  if (hasCoords(it)) return `${it.lat},${it.lng}`;
  return [it.placeName || it.title, it.address].filter(Boolean).join(' ');
}
function embedUrl(it) {
  // API 키 없이 사용할 수 있는 Google 지도 embed
  const q = hasCoords(it) && it.placeName ? `${it.lat},${it.lng} (${it.placeName})` : placeQuery(it);
  return `https://maps.google.com/maps?q=${enc(q)}&z=16&hl=ko&output=embed`;
}
function openUrl(it) {
  if (it.mapUrl) return it.mapUrl;
  return `https://www.google.com/maps/search/?api=1&query=${enc(placeQuery(it))}`;
}
function dirUrl(points, mode) {
  if (!points.length) return '';
  const pts = points.map(placeQuery);
  if (pts.length === 1) return `https://www.google.com/maps/dir/?api=1&destination=${enc(pts[0])}`;
  const origin = pts[0], dest = pts[pts.length - 1], way = pts.slice(1, -1).slice(0, 9);
  return `https://www.google.com/maps/dir/?api=1&origin=${enc(origin)}&destination=${enc(dest)}` +
    (way.length ? `&waypoints=${enc(way.join('|'))}` : '') + (mode ? `&travelmode=${mode}` : '');
}

/** Google 지도 링크 / 공유 텍스트 / 좌표 문자열을 해석 */
function parseMapsInput(text) {
  const r = {};
  text = (text || '').trim();
  if (!text) return r;
  const m = text.match(/https?:\/\/[^\s<>"]+/);
  const url = m ? m[0] : '';
  const lines = (url ? text.replace(url, '') : text).split(/\n/).map((s) => s.trim()).filter(Boolean);

  if (url) {
    r.mapUrl = url;
    let mm = url.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
    if (mm) { r.lat = +mm[1]; r.lng = +mm[2]; }
    else if ((mm = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/))) { r.lat = +mm[1]; r.lng = +mm[2]; }
    try {
      const u = new URL(url);
      if (/(^|\.)goo\.gl$/.test(u.hostname)) r.short = true;
      const p = u.pathname.match(/\/maps\/(?:place|search)\/([^/]+)/);
      if (p) {
        const n = decodeURIComponent(p[1].replace(/\+/g, ' '));
        if (!/^-?\d+\.\d+,\s*-?\d+\.\d+/.test(n)) r.name = n;
        else if (r.lat == null) { const c = n.split(','); r.lat = +c[0]; r.lng = +c[1]; }
      }
      const q = u.searchParams.get('q') || u.searchParams.get('query') || u.searchParams.get('destination') || u.searchParams.get('ll');
      if (q) {
        const c = q.match(/^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/);
        if (c) { if (r.lat == null) { r.lat = +c[1]; r.lng = +c[2]; } }
        else if (!r.name) r.name = q;
      }
    } catch (e) { /* invalid URL */ }
  } else {
    const c = text.match(/(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/);
    if (c) { r.lat = +c[1]; r.lng = +c[2]; }
  }
  // 모바일 Google 지도 공유 텍스트: "장소명\n주소\nURL"
  const textLines = lines.filter((l) => !/^-?\d+\.\d+\s*,\s*-?\d+\.\d+$/.test(l));
  if (textLines.length) {
    if (!r.name) r.name = textLines[0];
    if (textLines.length > 1) r.address = textLines.slice(1).join(' ');
  }
  if (r.lat != null && (!isFinite(r.lat) || !isFinite(r.lng) || Math.abs(r.lat) > 90 || Math.abs(r.lng) > 180)) { delete r.lat; delete r.lng; }
  return r;
}

/* ---------------- 라우팅 ---------------- */
function route() {
  const h = location.hash.slice(1) || '/';
  if (h.startsWith('import=')) { handleImportLink(h.slice(7)); return; }
  const parts = h.split('/').filter(Boolean);
  window.scrollTo(0, 0);
  if (parts[0] === 'trip' && parts[1]) renderTrip(parts[1]);
  else if (parts[0] === 'settings') renderSettings();
  else renderHome();
}
window.addEventListener('hashchange', route);
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

/* ---------------- 홈 ---------------- */
function renderHome() {
  document.title = '여행 플래너';
  const trips = [...state.trips].sort((a, b) => a.start.localeCompare(b.start));
  const active = trips.filter((t) => t.end >= today());
  const past = trips.filter((t) => t.end < today()).reverse();

  if (!trips.length) {
    app.innerHTML = `
      <section class="empty">
        <div class="empty-emoji">🧳</div>
        <h1>첫 여행을 계획해 볼까요?</h1>
        <p class="muted">Google 지도에서 장소 링크를 복사해 붙여넣으면 일정에 바로 추가돼요.<br>모든 데이터는 서버가 아닌 <b>이 기기</b>에만 저장됩니다.</p>
        <div class="row center">
          <button class="btn primary lg" data-act="newTrip">＋ 새 여행 만들기</button>
          <button class="btn lg" data-act="importFile">백업 파일 불러오기</button>
        </div>
      </section>`;
    return;
  }

  app.innerHTML = `
    <section class="hero">
      <div>
        <h1>내 여행</h1>
        <p class="muted">${trips.length}개의 여행 · 데이터는 이 기기에만 저장돼요</p>
      </div>
      <button class="btn primary" data-act="newTrip">＋ 새 여행</button>
    </section>
    ${upcomingSection()}
    ${active.length ? `<h2 class="sec-title">예정 · 진행 중</h2><div class="trip-grid">${active.map(tripCard).join('')}</div>` : ''}
    ${past.length ? `<h2 class="sec-title">지난 여행</h2><div class="trip-grid">${past.map(tripCard).join('')}</div>` : ''}
  `;
}

function upcomingSection() {
  const t = today();
  const rows = [];
  for (const trip of state.trips) {
    const days = new Set(daysOf(trip));
    for (const it of trip.items) if (it.date && it.date >= t && days.has(it.date)) rows.push({ trip, it });
  }
  rows.sort((a, b) => a.it.date.localeCompare(b.it.date) || (a.it.time || '99:99').localeCompare(b.it.time || '99:99'));
  const top = rows.slice(0, 12);
  if (!top.length) return '';
  let html = '', last = '';
  for (const { trip, it } of top) {
    if (it.date !== last) {
      last = it.date;
      const n = diffDays(it.date, t);
      html += `<li class="up-date">${dLabelLong(it.date)} <span class="pill ${n === 0 ? 'now' : ''}">${n === 0 ? '오늘' : n === 1 ? '내일' : `${n}일 후`}</span></li>`;
    }
    html += `<li><button class="up-row" data-act="goItem" data-trip="${trip.id}" data-day="${it.date}" data-id="${it.id}">
      <span class="up-time">${esc(it.time || '—')}</span>
      <span class="dot" style="background:${esc(trip.color)}"></span>
      <span class="up-title">${catOf(it)[0]} ${esc(it.title)}</span>
      <span class="up-trip muted">${esc(trip.title)}</span>
    </button></li>`;
  }
  return `<h2 class="sec-title">다가오는 일정</h2><ul class="card upcoming">${html}</ul>`;
}

function tripCard(trip) {
  const st = tripStatus(trip);
  const n = daysOf(trip).length;
  const total = trip.items.length, done = trip.items.filter((i) => i.done).length;
  const cost = sumCost(trip.items);
  return `<a class="trip-card" href="#/trip/${trip.id}" style="--c:${esc(trip.color)}">
    <div class="tc-top"><span class="pill ${st.cls}">${st.text}</span><span class="muted small">${n - 1}박 ${n}일</span></div>
    <h3>${esc(trip.title)}</h3>
    <p class="muted small">${dLabelLong(trip.start)} – ${dLabel(trip.end)}</p>
    <div class="tc-meta small"><span>📝 일정 ${total}개</span>${cost ? `<span>💰 ${fmtCost(cost, trip.currency)}</span>` : ''}</div>
    <div class="bar"><i style="width:${total ? (done / total) * 100 : 0}%"></i></div>
  </a>`;
}

/* ---------------- 여행 상세 ---------------- */
function renderTrip(id) {
  const trip = getTrip(id);
  if (!trip) { go('#/'); return; }
  const { days, map, wish } = itemsByDay(trip);
  if (ui.tripId !== id) {
    ui.tripId = id; ui.sel = null;
    ui.day = days.includes(today()) ? today() : 'all';
  }
  if (ui.day !== 'all' && ui.day !== 'wish' && !days.includes(ui.day)) ui.day = 'all';
  document.title = `${trip.title} · 여행 플래너`;
  const st = tripStatus(trip);

  const tabs = [`<button class="tab ${ui.day === 'all' ? 'on' : ''}" data-act="setDay" data-day="all">🗓️ 한눈에</button>`]
    .concat(days.map((d, i) => `<button class="tab ${ui.day === d ? 'on' : ''} ${d === today() ? 'today' : ''}" data-act="setDay" data-day="${d}">
      <b>D${i + 1}</b><span>${dLabel(d)}</span>${map[d].length ? `<em>${map[d].length}</em>` : ''}</button>`))
    .concat([`<button class="tab ${ui.day === 'wish' ? 'on' : ''}" data-act="setDay" data-day="wish">📌 후보${wish.length ? `<em>${wish.length}</em>` : ''}</button>`]);

  let body;
  if (ui.day === 'all') body = boardView(trip, days, map, wish);
  else if (ui.day === 'wish') body = dayView(trip, 'wish', wish, '📌 가고 싶은 곳 (날짜 미정)');
  else body = dayView(trip, ui.day, map[ui.day], `D${days.indexOf(ui.day) + 1} · ${dLabelLong(ui.day)}`);

  app.innerHTML = `
    <section class="trip-head" style="--c:${esc(trip.color)}">
      <div class="th-main">
        <div class="row gap-s"><span class="pill ${st.cls}">${st.text}</span><span class="muted small">${days.length - 1}박 ${days.length}일</span></div>
        <h1>${esc(trip.title)}</h1>
        <p class="muted">${dLabelLong(trip.start)} – ${dLabelLong(trip.end)}</p>
        ${trip.memo ? `<p class="trip-memo">${esc(trip.memo)}</p>` : ''}
      </div>
      <div class="th-actions">
        <button class="btn" data-act="editTrip">✏️ 수정</button>
        <details class="menu">
          <summary class="btn">⋯ 더보기</summary>
          <div class="menu-list">
            <button data-act="shareTrip">🔗 링크로 공유 (다른 기기·친구)</button>
            <button data-act="exportTrip">💾 이 여행 파일로 저장</button>
            <button data-act="icsTrip">📅 캘린더(.ics) 내보내기</button>
            <button data-act="printTrip">🖨️ 인쇄 / PDF</button>
            <button class="danger" data-act="deleteTrip">🗑️ 여행 삭제</button>
          </div>
        </details>
      </div>
    </section>
    <nav class="tabs" role="tablist">${tabs.join('')}</nav>
    ${body}
  `;
  const on = $('.tab.on');
  on?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function boardView(trip, days, map, wish) {
  const total = trip.items.length;
  const places = trip.items.filter(hasPlace).length;
  const cost = sumCost(trip.items);
  const col = (key, title, sub, items, isToday) => `
    <div class="col ${isToday ? 'today' : ''}">
      <div class="col-head" data-act="setDay" data-day="${key}">
        <div><b>${title}</b> <span class="muted small">${sub}</span></div>
        <span class="muted small">${items.length ? `${items.length}개` : ''}</span>
      </div>
      <ul class="col-items">
        ${items.map((it) => `<li><button class="mini ${it.done ? 'done' : ''}" data-act="openDay" data-day="${key}" data-id="${it.id}">
          <span class="mini-time">${esc(it.time || '')}</span>
          <span class="mini-title">${catOf(it)[0]} ${esc(it.title)}</span>
        </button></li>`).join('') || '<li class="muted small col-empty">일정 없음</li>'}
      </ul>
      <div class="col-foot">
        ${sumCost(items) ? `<span class="muted small">💰 ${fmtCost(sumCost(items), trip.currency)}</span>` : '<span></span>'}
        <button class="link-btn" data-act="addItem" data-date="${key === 'wish' ? '' : key}">＋ 추가</button>
      </div>
    </div>`;
  return `
    <section class="stats">
      <div><b>${days.length}</b><span>일</span></div>
      <div><b>${total}</b><span>일정</span></div>
      <div><b>${places}</b><span>장소</span></div>
      <div><b>${cost ? cost.toLocaleString('ko-KR') : '-'}</b><span>예상 비용${trip.currency ? ` (${esc(trip.currency)})` : ''}</span></div>
    </section>
    <div class="board">
      ${days.map((d, i) => col(d, `D${i + 1}`, dLabel(d), map[d], d === today())).join('')}
      ${col('wish', '📌 후보', '날짜 미정', wish)}
    </div>`;
}

function dayView(trip, key, items, title) {
  const placed = items.filter(hasPlace);
  const list = items.map((it, idx) => {
    let conn = '';
    const next = items.slice(idx + 1).find(hasPlace);
    if (hasPlace(it) && next && key !== 'wish') {
      conn = `<li class="conn"><a href="${esc(dirUrl([it, next], 'transit'))}" target="_blank" rel="noopener">↓ ${esc(next.placeName || next.title)}까지 길찾기</a></li>`;
    }
    return itemRow(trip, it) + conn;
  }).join('');
  return `
    <div class="day-layout">
      <section class="day-list">
        <div class="day-head">
          <h2>${title}</h2>
          <div class="row gap-s">
            ${placed.length >= 2 && key !== 'wish' ? `<a class="btn" href="${esc(dirUrl(placed))}" target="_blank" rel="noopener">🧭 하루 경로</a>` : ''}
            <button class="btn primary" data-act="addItem" data-date="${key === 'wish' ? '' : key}">＋ 일정</button>
          </div>
        </div>
        ${items.length ? `<ol class="items">${list}</ol>` : `
          <div class="card empty-day">
            <p>아직 일정이 없어요.</p>
            <p class="muted small">Google 지도 앱에서 장소 → <b>공유</b> → <b>링크 복사</b> 후, ＋ 일정에서 붙여넣으세요.</p>
          </div>`}
        ${sumCost(items) ? `<p class="muted small right">이 날 예상 비용: <b>${fmtCost(sumCost(items), trip.currency)}</b></p>` : ''}
      </section>
      <aside class="map-panel card">${mapPanelInner(items)}</aside>
    </div>`;
}

function itemRow(trip, it) {
  const [emo, catName] = catOf(it);
  const time = it.time ? `${esc(it.time)}${it.endTime ? `<small>~${esc(it.endTime)}</small>` : ''}` : '<span class="muted">--:--</span>';
  const place = [it.placeName && it.placeName !== it.title ? it.placeName : '', it.address].filter(Boolean).join(' · ');
  return `<li class="item ${it.done ? 'done' : ''} ${ui.sel === it.id ? 'sel' : ''}" data-id="${it.id}">
    <label class="chk" title="완료 표시"><input type="checkbox" data-done="${it.id}" ${it.done ? 'checked' : ''}><span></span></label>
    <div class="time">${time}</div>
    <div class="body">
      <div class="title"><span class="cat" title="${catName}">${emo}</span>${esc(it.title)}</div>
      ${place ? `<div class="place muted small">📍 ${esc(place)}</div>` : ''}
      ${it.memo ? `<div class="memo small">${esc(it.memo)}</div>` : ''}
      <div class="item-actions">
        ${hasPlace(it) ? `<button class="chip" data-act="selItem" data-id="${it.id}">🗺️ 지도</button>` : ''}
        ${hasPlace(it) || it.mapUrl ? `<a class="chip" href="${esc(openUrl(it))}" target="_blank" rel="noopener">Google 지도 ↗</a>` : ''}
        ${it.cost ? `<span class="chip ghost">💰 ${fmtCost(it.cost, trip.currency)}</span>` : ''}
        <button class="chip" data-act="editItem" data-id="${it.id}">수정</button>
      </div>
    </div>
  </li>`;
}

function mapPanelInner(items) {
  const sel = items.find((i) => i.id === ui.sel && hasPlace(i)) || items.find(hasPlace);
  if (!sel) {
    return `<div class="map-empty"><div>🗺️</div><p class="muted small">장소가 있는 일정을 추가하면<br>여기에 Google 지도가 표시돼요.</p></div>`;
  }
  return `
    <div class="map-head">
      <b>${catOf(sel)[0]} ${esc(sel.placeName || sel.title)}</b>
      <a class="small" href="${esc(openUrl(sel))}" target="_blank" rel="noopener">Google 지도에서 열기 ↗</a>
    </div>
    <iframe title="Google 지도" src="${esc(embedUrl(sel))}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allowfullscreen></iframe>`;
}

/* ---------------- 설정 / 백업 ---------------- */
function renderSettings() {
  document.title = '백업 · 설정 · 여행 플래너';
  const bytes = new Blob([localStorage.getItem(KEY) || '']).size;
  const itemCount = state.trips.reduce((s, t) => s + t.items.length, 0);
  app.innerHTML = `
    <section class="hero"><div><h1>백업 · 설정</h1><p class="muted">여행 ${state.trips.length}개 · 일정 ${itemCount}개 · ${(bytes / 1024).toFixed(1)} KB 사용 중</p></div></section>
    <div class="settings">
      <div class="card">
        <h3>💡 데이터는 어디에 저장되나요?</h3>
        <p class="small">서버 없이 <b>지금 사용 중인 브라우저(이 기기)</b>에만 저장됩니다. 다른 사람은 볼 수 없어요.
        PC와 휴대폰 사이에 옮기려면 아래 <b>백업 파일</b>을 쓰거나, 여행 화면의 <b>⋯ → 링크로 공유</b>를 이용하세요.</p>
        <p class="small muted">브라우저의 ‘사이트 데이터 삭제’를 하면 일정도 지워지니 가끔 백업해 두세요.</p>
      </div>
      <div class="card">
        <h3>💾 백업</h3>
        <div class="row wrap gap-s">
          <button class="btn primary" data-act="exportAll">전체 백업 파일 저장</button>
          <button class="btn" data-act="importFile">백업 파일 불러오기</button>
          <button class="btn" data-act="icsAll">📅 전체 캘린더(.ics) 내보내기</button>
        </div>
        <p class="small muted">불러오기는 기존 데이터에 <b>합쳐집니다</b>. 같은 여행이 있으면 덮어쓸지 물어봐요.</p>
      </div>
      <div class="card">
        <h3>📲 휴대폰에 앱처럼 설치</h3>
        <p class="small"><b>Android (Chrome)</b>: 메뉴 ⋮ → <b>홈 화면에 추가 / 앱 설치</b>. 설치하면 Google 지도 앱의 <b>공유</b> 메뉴에 ‘여행 플래너’가 나타나 장소를 바로 보낼 수 있어요.</p>
        <p class="small"><b>iPhone (Safari)</b>: 공유 버튼 → <b>홈 화면에 추가</b>. (iOS는 공유 메뉴 연동이 안 되므로 링크 복사 → 붙여넣기를 사용하세요.)</p>
      </div>
      <div class="card danger-zone">
        <h3>⚠️ 초기화</h3>
        <button class="btn danger" data-act="clearAll">이 기기의 모든 데이터 삭제</button>
      </div>
    </div>`;
}

/* ---------------- 모달 ---------------- */
function openModal(html, onMount) {
  modal.innerHTML = `<div class="modal-body">${html}</div>`;
  if (!modal.open) modal.showModal();
  onMount?.(modal);
}
const closeModal = () => modal.open && modal.close();
modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
modal.addEventListener('close', () => { pendingShare = null; });

function openTripForm(trip) {
  const t = today();
  const v = trip || { title: '', start: t, end: t, color: COLORS[state.trips.length % COLORS.length], currency: '원', memo: '' };
  openModal(`
    <form id="tripForm">
      <h3>${trip ? '여행 수정' : '새 여행'}</h3>
      <label>여행 이름 *<input name="title" required maxlength="60" placeholder="예: 오사카 먹방 여행" value="${esc(v.title)}"></label>
      ${rangePickerHTML(v.start, v.end)}
      <div class="grid2">
        <label>통화 단위<input name="currency" maxlength="6" placeholder="원, 엔, $" value="${esc(v.currency || '')}"></label>
        <div><span class="lbl">색상</span><div class="colors">
          ${COLORS.map((c) => `<label class="swatch"><input type="radio" name="color" value="${c}" ${c === v.color ? 'checked' : ''}><span style="background:${c}"></span></label>`).join('')}
        </div></div>
      </div>
      <label>메모<textarea name="memo" rows="2" placeholder="항공편, 숙소 예약번호 등">${esc(v.memo || '')}</textarea></label>
      <div class="modal-actions">
        <span class="spacer"></span>
        <button type="button" class="btn" data-act="closeModal">취소</button>
        <button type="submit" class="btn primary">${trip ? '저장' : '만들기'}</button>
      </div>
    </form>`, (m) => {
    const f = $('#tripForm', m);
    mountRangePicker(f);
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      const share = pendingShare;
      if (d.end < d.start) { toast('종료일이 시작일보다 빨라요.'); return; }
      if (diffDays(d.end, d.start) > 365) { toast('여행 기간은 1년 이내로 설정해 주세요.'); return; }
      const data = { title: d.title.trim(), start: d.start, end: d.end, currency: d.currency.trim(), color: d.color || COLORS[0], memo: d.memo.trim() };
      if (trip) {
        const newDays = new Set(daysOf(data));
        const out = trip.items.filter((it) => it.date && !newDays.has(it.date));
        if (out.length && !confirm(`기간 밖에 있는 일정 ${out.length}개는 ‘📌 후보’로 옮겨집니다. 계속할까요?`)) return;
        out.forEach((it) => { it.date = ''; });
        Object.assign(trip, data);
        save(); closeModal(); renderTrip(trip.id);
        toast('여행을 수정했어요.');
      } else {
        const nt = { id: uid(), created: Date.now(), ...data, items: [] };
        state.trips.push(nt);
        save(); closeModal();
        ui.tripId = nt.id; ui.day = 'all'; ui.sel = null;
        go(`#/trip/${nt.id}`);
        if (share) openItemForm(nt, null, { date: '', paste: share });
      }
    });
    if (!trip) f.title.focus();
  });
}

function openItemForm(trip, item, preset = {}) {
  const days = daysOf(trip);
  const v = item || { title: '', date: preset.date ?? '', time: '', endTime: '', cat: 'sight', placeName: '', address: '', lat: null, lng: null, mapUrl: '', cost: '', memo: '' };
  openModal(`
    <form id="itemForm" autocomplete="off">
      <h3>${item ? '일정 수정' : '일정 추가'} <span class="muted small">· ${esc(trip.title)}</span></h3>
      <div class="gmaps-box">
        <label for="gmaps">🗺️ Google 지도에서 받기</label>
        <textarea id="gmaps" name="gmaps" rows="2" placeholder="https://maps.app.goo.gl/… 링크 붙여넣기"></textarea>
        <div class="row wrap gap-s">
          <button type="button" class="btn sm" data-act="pasteMaps">📋 붙여넣기</button>
          <button type="button" class="btn sm" data-act="searchMaps">🔍 Google 지도에서 찾기</button>
        </div>
        <p class="parse-result small" id="parseResult">Google 지도 앱/웹에서 장소 → <b>공유</b> → <b>링크 복사</b> 후 붙여넣기</p>
      </div>

      <label>제목 *<input name="title" required maxlength="80" placeholder="예: 도톤보리 산책" value="${esc(v.title)}"></label>
      ${whenPickerHTML(days, v, !item)}
      <div><span class="lbl">분류</span><div class="cats">
        ${Object.entries(CATS).map(([k, [e, n]]) => `<label class="catpick"><input type="radio" name="cat" value="${k}" ${v.cat === k ? 'checked' : ''}><span>${e} ${n}</span></label>`).join('')}
      </div></div>
      <details class="place-fields" ${hasPlace(v) || v.mapUrl ? 'open' : ''}>
        <summary>📍 장소 정보 ${hasCoords(v) ? '<span class="ok">좌표 있음</span>' : ''}</summary>
        <label>장소명<input name="placeName" maxlength="100" value="${esc(v.placeName || '')}"></label>
        <label>주소<input name="address" maxlength="200" value="${esc(v.address || '')}"></label>
        <div class="grid2">
          <label>위도<input name="lat" inputmode="decimal" value="${v.lat ?? ''}"></label>
          <label>경도<input name="lng" inputmode="decimal" value="${v.lng ?? ''}"></label>
        </div>
        <label>Google 지도 링크<input name="mapUrl" type="url" value="${esc(v.mapUrl || '')}"></label>
      </details>
      <div class="grid2">
        <label>예상 비용${trip.currency ? ` (${esc(trip.currency)})` : ''}<input type="number" name="cost" min="0" step="any" inputmode="decimal" value="${esc(v.cost ?? '')}"></label>
        <span></span>
      </div>
      <label>메모<textarea name="memo" rows="2" placeholder="예약번호, 영업시간, 추천 메뉴…">${esc(v.memo || '')}</textarea></label>
      <div class="modal-actions">
        ${item ? '<button type="button" class="btn danger" data-act="deleteItem">삭제</button>' : ''}
        <span class="spacer"></span>
        <button type="button" class="btn" data-act="closeModal">취소</button>
        <button type="submit" class="btn primary">저장</button>
      </div>
    </form>`, (m) => {
    const f = $('#itemForm', m);
    f.dataset.trip = trip.id;
    if (item) f.dataset.item = item.id;
    f.gmaps.addEventListener('input', () => applyParsed(f));
    mountWhenPicker(f);
    if (preset.paste) { f.gmaps.value = preset.paste; applyParsed(f); }
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      const lat = parseFloat(d.lat), lng = parseFloat(d.lng);
      const okCoord = isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
      const data = {
        title: d.title.trim(), date: d.date, time: d.time, endTime: d.endTime, cat: d.cat || 'etc',
        placeName: d.placeName.trim(), address: d.address.trim(),
        lat: okCoord ? lat : null, lng: okCoord ? lng : null,
        mapUrl: d.mapUrl.trim(), cost: d.cost === '' ? '' : Number(d.cost), memo: d.memo.trim(),
      };
      let id;
      if (item) { Object.assign(item, data); id = item.id; }
      else { id = uid(); trip.items.push({ id, created: Date.now(), done: false, ...data }); }
      save(); closeModal();
      if (ui.day !== 'all') ui.day = data.date && days.includes(data.date) ? data.date : 'wish';
      ui.tripId = trip.id; ui.sel = id;
      if (location.hash !== `#/trip/${trip.id}`) go(`#/trip/${trip.id}`); else renderTrip(trip.id);
      toast(item ? '일정을 수정했어요.' : '일정을 추가했어요.');
    });
    if (!preset.paste && !item) f.gmaps.focus();
  });
}

function applyParsed(f) {
  const r = parseMapsInput(f.gmaps.value);
  const out = $('#parseResult');
  if (!f.gmaps.value.trim()) { out.className = 'parse-result small'; out.innerHTML = 'Google 지도 앱/웹에서 장소 → <b>공유</b> → <b>링크 복사</b> 후 붙여넣기'; return; }
  if (r.mapUrl) f.mapUrl.value = r.mapUrl;
  if (r.name) { f.placeName.value = r.name; if (!f.title.value.trim()) f.title.value = r.name; }
  if (r.address) f.address.value = r.address;
  if (r.lat != null) { f.lat.value = r.lat; f.lng.value = r.lng; }
  $('.place-fields', f).open = true;
  const bits = [];
  if (r.name) bits.push(`장소: <b>${esc(r.name)}</b>`);
  if (r.lat != null) bits.push(`좌표 ${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}`);
  if (bits.length) {
    out.className = 'parse-result small ok';
    out.innerHTML = '✅ ' + bits.join(' · ') + (r.short && r.lat == null ? '<br><span class="muted">단축 링크는 좌표를 못 읽어요. 장소명으로 지도에 표시됩니다.</span>' : '');
  } else if (r.short) {
    out.className = 'parse-result small warn';
    out.innerHTML = '🔗 링크를 저장했어요. 단축 링크(maps.app.goo.gl)는 이름·좌표를 자동으로 읽을 수 없으니 <b>제목/장소명</b>을 직접 입력해 주세요.';
  } else {
    out.className = 'parse-result small warn';
    out.textContent = '장소 정보를 찾지 못했어요. Google 지도 링크인지 확인해 주세요.';
  }
}

/* ---------------- 날짜 · 시간 선택 UI ---------------- */
const koDate = (s) => { const d = toDate(s); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`; };
const addDays = (s, n) => { const d = toDate(s); d.setDate(d.getDate() + n); return fmtDate(d); };
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fromMin = (n) => { n = ((n % 1440) + 1440) % 1440; return `${pad(Math.floor(n / 60))}:${pad(n % 60)}`; };
function durText(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return [h ? `${h}시간` : '', m ? `${m}분` : ''].filter(Boolean).join(' ');
}

/* 여행 기간: 달력에서 가는 날 → 오는 날 */
function rangePickerHTML(start, end) {
  return `
  <div class="rp">
    <input type="hidden" name="start" value="${esc(start)}"><input type="hidden" name="end" value="${esc(end)}">
    <div class="rp-slots">
      <button type="button" class="rp-slot on" data-slot="start"><small>🛫 가는 날</small><b></b></button>
      <span class="rp-nights"></span>
      <button type="button" class="rp-slot" data-slot="end"><small>🛬 오는 날</small><b></b></button>
    </div>
    <div class="rp-cal">
      <div class="rp-nav">
        <button type="button" class="rp-arrow" data-nav="-1" aria-label="이전 달">‹</button>
        <b class="rp-month"></b>
        <button type="button" class="rp-arrow" data-nav="1" aria-label="다음 달">›</button>
      </div>
      <div class="rp-week">${WD.map((w) => `<span>${w}</span>`).join('')}</div>
      <div class="rp-grid"></div>
      <p class="rp-hint small muted"></p>
    </div>
    <div class="rp-quick">
      ${[[0, '당일치기'], [1, '1박 2일'], [2, '2박 3일'], [3, '3박 4일'], [4, '4박 5일'], [6, '6박 7일']]
        .map(([n, t]) => `<button type="button" class="qchip" data-nights="${n}">${t}</button>`).join('')}
    </div>
  </div>`;
}
function mountRangePicker(f) {
  const rp = $('.rp', f);
  let start = f.start.value || today(), end = f.end.value || start, mode = 'start';
  const view = toDate(start); view.setDate(1);
  const draw = () => {
    f.start.value = start; f.end.value = end;
    const n = diffDays(end, start);
    $('[data-slot=start] b', rp).textContent = koDate(start);
    $('[data-slot=end] b', rp).textContent = koDate(end);
    $$('.rp-slot', rp).forEach((b) => b.classList.toggle('on', b.dataset.slot === mode));
    $('.rp-nights', rp).textContent = n === 0 ? '당일' : `${n}박 ${n + 1}일`;
    $('.rp-hint', rp).textContent = mode === 'start' ? '가는 날을 선택하세요' : '오는 날을 선택하세요';
    $$('.qchip', rp).forEach((b) => b.classList.toggle('on', +b.dataset.nights === n));
    const y = view.getFullYear(), m = view.getMonth();
    $('.rp-month', rp).textContent = `${y}년 ${m + 1}월`;
    const first = new Date(y, m, 1).getDay(), dim = new Date(y, m + 1, 0).getDate(), t = today();
    let html = '<span></span>'.repeat(first);
    for (let d = 1; d <= dim; d++) {
      const ds = fmtDate(new Date(y, m, d)), wd = (first + d - 1) % 7;
      const cls = ['rp-day',
        ds >= start && ds <= end ? 'in' : '', ds === start ? 'start' : '', ds === end ? 'end' : '',
        ds === t ? 'today' : '', ds < t ? 'past' : '', wd === 0 ? 'sun' : wd === 6 ? 'sat' : ''].filter(Boolean).join(' ');
      html += `<button type="button" class="${cls}" data-d="${ds}" aria-label="${koDate(ds)}"><span>${d}</span></button>`;
    }
    $('.rp-grid', rp).innerHTML = html;
  };
  rp.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.d) {
      const d = b.dataset.d;
      if (mode === 'start' || d < start) { start = d; end = d; mode = 'end'; }
      else if (diffDays(d, start) > 365) { toast('여행 기간은 1년 이내로 설정해 주세요.'); return; }
      else { end = d; mode = 'start'; }
    } else if (b.dataset.nav) {
      view.setMonth(view.getMonth() + Number(b.dataset.nav));
    } else if (b.dataset.slot) {
      mode = b.dataset.slot;
      const target = toDate(mode === 'start' ? start : end);
      view.setFullYear(target.getFullYear(), target.getMonth(), 1);
    } else if (b.dataset.nights) {
      end = addDays(start, Number(b.dataset.nights)); mode = 'start';
      const target = toDate(end);
      if (target.getMonth() !== view.getMonth() && toDate(start).getMonth() !== view.getMonth()) view.setFullYear(target.getFullYear(), target.getMonth(), 1);
    }
    draw();
  });
  draw();
}

/* 일정: 날짜 카드 + 시간 선택 */
const TIME_PRESETS = [['🌅', '아침', '08:00'], ['☀️', '오전', '10:00'], ['🍱', '점심', '12:00'], ['🌤️', '오후', '15:00'], ['🌆', '저녁', '18:00'], ['🌙', '밤', '21:00']];
const HOUR_ROWS = [['새벽', 0], ['오전', 6], ['오후', 12], ['저녁', 18]];
const DURATIONS = [30, 60, 90, 120, 180, 240];
function whenPickerHTML(days, v, isNew) {
  const sel = v.date && days.includes(v.date) ? v.date : '';
  const card = (val, top, big, bottom, cls = '') => `
    <label class="dcard ${cls}"><input type="radio" name="date" value="${val}" ${val === sel ? 'checked' : ''}>
      <span><small>${top}</small><b>${big}</b><em>${bottom}</em></span></label>`;
  const cards = days.map((d, i) => {
    const dt = toDate(d), wd = dt.getDay();
    const top = i === 0 || dt.getDate() === 1 ? `${dt.getMonth() + 1}월 · D${i + 1}` : `D${i + 1}`;
    return card(d, top, dt.getDate(), WD[wd], [wd === 0 ? 'sun' : wd === 6 ? 'sat' : '', d === today() ? 'today' : ''].join(' '));
  }).join('') + card('', '날짜', '📌', '미정', 'wish');
  const timeOn = !!v.time || isNew;
  return `
  <section class="when">
    <input type="hidden" name="time" value="${esc(v.time || '')}"><input type="hidden" name="endTime" value="${esc(v.endTime || '')}">
    <div class="when-sum"><span class="when-ico">🗓️</span><b class="when-text"></b></div>
    <span class="lbl">날짜</span>
    <div class="daypick">${cards}</div>
    <div class="when-row">
      <span class="lbl">시간</span>
      <div class="seg" role="tablist">
        <button type="button" class="${timeOn ? 'on' : ''}" data-tmode="on">⏰ 시간 정하기</button>
        <button type="button" class="${timeOn ? '' : 'on'}" data-tmode="off">시간 미정</button>
      </div>
    </div>
    <div class="tp" ${timeOn ? '' : 'hidden'}>
      <div class="tp-slots">
        <button type="button" class="tp-slot on" data-slot="time"><small>시작</small><b>--:--</b></button>
        <span class="tp-arrow">→</span>
        <button type="button" class="tp-slot" data-slot="endTime"><small>종료</small><b>--:--</b></button>
      </div>
      <div class="tp-quick tp-presets">
        ${TIME_PRESETS.map(([e, n, t]) => `<button type="button" class="qchip" data-preset="${t}">${e} ${n} <small>${t}</small></button>`).join('')}
      </div>
      <div class="tp-quick tp-durs" hidden>
        ${DURATIONS.map((m) => `<button type="button" class="qchip" data-dur="${m}">+${durText(m)}</button>`).join('')}
        <button type="button" class="qchip ghost" data-clear-end>종료 없음</button>
      </div>
      <div class="tp-hours">
        ${HOUR_ROWS.map(([lbl, h0]) => `<div class="tp-row"><span class="tp-rl">${lbl}</span>${
          [0, 1, 2, 3, 4, 5].map((k) => `<button type="button" class="tp-h" data-h="${h0 + k}">${h0 + k}</button>`).join('')}</div>`).join('')}
      </div>
      <div class="tp-mins"><span class="tp-rl">분</span>
        ${[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((m) => `<button type="button" class="tp-m" data-m="${m}">${pad(m)}</button>`).join('')}
      </div>
    </div>
  </section>`;
}
function mountWhenPicker(f) {
  const w = $('.when', f);
  let slot = 'time';
  const val = { time: f.time.value, endTime: f.endTime.value };
  const draw = () => {
    f.time.value = val.time; f.endTime.value = val.time ? val.endTime : '';
    const on = !$('.tp', w).hidden;
    $$('.tp-slot', w).forEach((b) => {
      b.classList.toggle('on', b.dataset.slot === slot);
      $('b', b).textContent = val[b.dataset.slot] || '--:--';
    });
    $('.tp-slot[data-slot=endTime]', w).disabled = !val.time;
    $('.tp-presets', w).hidden = slot !== 'time';
    $('.tp-durs', w).hidden = slot !== 'endTime';
    const cur = val[slot];
    const [ch, cm] = cur ? cur.split(':').map(Number) : [-1, -1];
    $$('.tp-h', w).forEach((b) => b.classList.toggle('on', +b.dataset.h === ch));
    $$('.tp-m', w).forEach((b) => b.classList.toggle('on', +b.dataset.m === cm));
    $$('[data-preset]', w).forEach((b) => b.classList.toggle('on', b.dataset.preset === val.time));
    const dur = val.time && val.endTime ? ((toMin(val.endTime) - toMin(val.time)) + 1440) % 1440 : 0;
    $$('[data-dur]', w).forEach((b) => b.classList.toggle('on', +b.dataset.dur === dur));
    // 요약
    const d = (new FormData(f)).get('date');
    let txt = d ? koDate(d) : '📌 날짜 미정';
    if (on && val.time) {
      txt += ` · ${val.time}`;
      if (val.endTime) txt += ` – ${val.endTime}${toMin(val.endTime) <= toMin(val.time) ? ' (다음날)' : ''} · ${durText(dur || 1440)}`;
    } else txt += ' · 시간 미정';
    $('.when-text', w).textContent = txt;
  };
  const setVal = (v) => {
    if (slot === 'time') {
      // 시작을 옮기면 기존 소요 시간을 유지
      if (val.time && val.endTime) val.endTime = fromMin(toMin(val.endTime) + toMin(v) - toMin(val.time));
      val.time = v;
    } else val.endTime = v;
  };
  w.addEventListener('change', (e) => { if (e.target.name === 'date') draw(); });
  w.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const ds = b.dataset;
    if (ds.tmode) {
      const on = ds.tmode === 'on';
      $$('.seg button', w).forEach((x) => x.classList.toggle('on', x === b));
      $('.tp', w).hidden = !on;
      if (!on) { val.time = ''; val.endTime = ''; slot = 'time'; }
    } else if (ds.slot) {
      slot = ds.slot;
    } else if (ds.preset) {
      slot = 'time'; setVal(ds.preset);
    } else if (ds.h) {
      const m = val[slot] ? val[slot].split(':')[1] : '00';
      setVal(`${pad(+ds.h)}:${m}`);
    } else if (ds.m) {
      let h = val[slot] ? val[slot].split(':')[0] : null;
      if (h == null) h = slot === 'endTime' && val.time ? val.time.split(':')[0] : '09';
      setVal(`${h}:${pad(+ds.m)}`);
    } else if (ds.dur) {
      if (val.time) val.endTime = fromMin(toMin(val.time) + Number(ds.dur));
    } else if ('clearEnd' in ds) {
      val.endTime = ''; slot = 'time';
    } else return;
    draw();
  });
  draw();
}

/* ---------------- 공유 링크 (서버 없이 URL에 담기) ---------------- */
function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
async function encodeTrip(trip) {
  let bytes = new TextEncoder().encode(JSON.stringify({ v: 1, trip }));
  if ('CompressionStream' in window) {
    const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return 'z' + b64url(new Uint8Array(await new Response(s).arrayBuffer()));
  }
  return 'j' + b64url(bytes);
}
async function decodeTrip(code) {
  let bytes = unb64url(code.slice(1));
  if (code[0] === 'z') {
    const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    bytes = new Uint8Array(await new Response(s).arrayBuffer());
  }
  return JSON.parse(new TextDecoder().decode(bytes)).trip;
}
async function openShare(trip) {
  const code = await encodeTrip(trip);
  const url = `${location.origin}${location.pathname}#import=${code}`;
  openModal(`
    <h3>🔗 링크로 공유</h3>
    <p class="small">이 링크를 열면 상대 기기에 <b>‘${esc(trip.title)}’</b> 일정이 복사됩니다. (서버에 저장되지 않고 링크 자체에 일정이 담겨 있어요.)</p>
    <textarea id="shareUrl" rows="4" readonly>${esc(url)}</textarea>
    <p class="small muted">링크 길이: ${url.length.toLocaleString()}자${url.length > 8000 ? ' — 너무 길면 메신저에서 잘릴 수 있으니 파일 저장을 이용하세요.' : ''}</p>
    <div class="modal-actions">
      <span class="spacer"></span>
      <button class="btn" data-act="closeModal">닫기</button>
      ${navigator.share ? '<button class="btn" data-act="nativeShare">📤 공유하기</button>' : ''}
      <button class="btn primary" data-act="copyShare">복사</button>
    </div>`, (m) => { m.dataset.shareUrl = url; m.dataset.shareTitle = trip.title; });
}
async function handleImportLink(code) {
  history.replaceState(null, '', location.pathname + '#/');
  let trip;
  try { trip = await decodeTrip(code); validateTrip(trip); }
  catch (e) { renderHome(); toast('공유 링크를 읽을 수 없어요.'); return; }
  renderHome();
  const exists = getTrip(trip.id);
  openModal(`
    <h3>📥 공유받은 여행</h3>
    <div class="card" style="--c:${esc(trip.color)}"><b>${esc(trip.title)}</b><br><span class="muted small">${dLabelLong(trip.start)} – ${dLabelLong(trip.end)} · 일정 ${trip.items.length}개</span></div>
    <p class="small">${exists ? '이미 같은 여행이 있어요. 덮어쓸까요, 사본으로 추가할까요?' : '이 기기에 저장할까요?'}</p>
    <div class="modal-actions">
      <span class="spacer"></span>
      <button class="btn" data-act="closeModal">취소</button>
      ${exists ? '<button class="btn" data-act="importLinkCopy">사본으로 추가</button><button class="btn primary" data-act="importLinkReplace">덮어쓰기</button>'
               : '<button class="btn primary" data-act="importLinkCopy">저장하기</button>'}
    </div>`, (m) => { m._trip = trip; });
}

/* ---------------- 가져오기 / 내보내기 ---------------- */
function validateTrip(t) {
  if (!t || typeof t !== 'object' || typeof t.title !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(t.start) || !/^\d{4}-\d{2}-\d{2}$/.test(t.end)) throw new Error('bad trip');
  t.id = typeof t.id === 'string' && t.id ? t.id : uid();
  t.color = /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : COLORS[0];
  t.items = Array.isArray(t.items) ? t.items.filter((i) => i && typeof i.title === 'string') : [];
  for (const it of t.items) {
    it.id = typeof it.id === 'string' && it.id ? it.id : uid();
    if (typeof it.lat !== 'number' || typeof it.lng !== 'number') { it.lat = null; it.lng = null; }
    if (it.mapUrl && !/^https?:\/\//i.test(it.mapUrl)) it.mapUrl = '';
    if (it.date && !/^\d{4}-\d{2}-\d{2}$/.test(it.date)) it.date = '';
  }
  return t;
}
function cloneAsNew(trip) {
  const t = JSON.parse(JSON.stringify(trip));
  t.id = uid(); t.title += ' (사본)';
  t.items.forEach((i) => { i.id = uid(); });
  return t;
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const safeName = (s) => s.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const trips = Array.isArray(data?.trips) ? data.trips : data?.title ? [data] : null;
    if (!trips) throw new Error('format');
    let added = 0, replaced = 0;
    for (const raw of trips) {
      const t = validateTrip(raw);
      const i = state.trips.findIndex((x) => x.id === t.id);
      if (i >= 0) {
        if (confirm(`‘${state.trips[i].title}’ 여행이 이미 있어요. 백업 파일 내용으로 덮어쓸까요?\n(취소하면 사본으로 추가)`)) { state.trips[i] = t; replaced++; }
        else { state.trips.push(cloneAsNew(t)); added++; }
      } else { state.trips.push(t); added++; }
    }
    save(); route();
    toast(`불러오기 완료: 추가 ${added}개${replaced ? `, 덮어쓰기 ${replaced}개` : ''}`);
  } catch (e) {
    toast('올바른 백업 파일이 아니에요.');
  }
});

function icsEscape(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1'); }
function icsFold(line) {
  const out = []; let cur = '';
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > 73) { out.push(cur); cur = ' ' + ch; } else cur += ch;
  }
  out.push(cur);
  return out.join('\r\n');
}
function toICS(trips) {
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TravelPlanner//KO', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:여행 플래너'];
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const ymd = (s) => s.replace(/-/g, '');
  const nextDay = (s) => { const d = toDate(s); d.setDate(d.getDate() + 1); return ymd(fmtDate(d)); };
  for (const trip of trips) {
    L.push('BEGIN:VEVENT', `UID:trip-${trip.id}@travel-planner`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(trip.start)}`, `DTEND;VALUE=DATE:${nextDay(trip.end)}`,
      `SUMMARY:✈️ ${icsEscape(trip.title)}`, 'TRANSP:TRANSPARENT');
    if (trip.memo) L.push(`DESCRIPTION:${icsEscape(trip.memo)}`);
    L.push('END:VEVENT');
    const days = new Set(daysOf(trip));
    for (const it of trip.items) {
      if (!it.date || !days.has(it.date)) continue;
      L.push('BEGIN:VEVENT', `UID:${it.id}@travel-planner`, `DTSTAMP:${stamp}`);
      if (it.time) {
        const [h, m] = it.time.split(':').map(Number);
        let end = it.endTime;
        if (!end || end <= it.time) end = `${pad(Math.min(h + 1, 23))}:${pad(h + 1 > 23 ? 59 : m)}`;
        L.push(`DTSTART:${ymd(it.date)}T${it.time.replace(':', '')}00`, `DTEND:${ymd(it.date)}T${end.replace(':', '')}00`);
      } else {
        L.push(`DTSTART;VALUE=DATE:${ymd(it.date)}`, `DTEND;VALUE=DATE:${nextDay(it.date)}`);
      }
      L.push(`SUMMARY:${icsEscape(`${catOf(it)[0]} ${it.title}`)}`);
      const loc = [it.placeName, it.address].filter(Boolean).join(', ');
      if (loc) L.push(`LOCATION:${icsEscape(loc)}`);
      if (hasCoords(it)) L.push(`GEO:${it.lat};${it.lng}`);
      const desc = [it.memo, hasPlace(it) || it.mapUrl ? openUrl(it) : ''].filter(Boolean).join('\n');
      if (desc) L.push(`DESCRIPTION:${icsEscape(desc)}`);
      L.push('END:VEVENT');
    }
  }
  L.push('END:VCALENDAR');
  return L.map(icsFold).join('\r\n');
}

/* ---------------- 액션 ---------------- */
const curTrip = () => getTrip(ui.tripId);
const ACTIONS = {
  newTrip: () => openTripForm(),
  editTrip: () => openTripForm(curTrip()),
  deleteTrip: () => {
    const t = curTrip();
    if (!t || !confirm(`‘${t.title}’ 여행과 일정 ${t.items.length}개를 삭제할까요? 되돌릴 수 없어요.`)) return;
    state.trips = state.trips.filter((x) => x.id !== t.id);
    save(); ui.tripId = null; go('#/'); toast('여행을 삭제했어요.');
  },
  shareTrip: () => { closeMenus(); openShare(curTrip()); },
  exportTrip: () => { closeMenus(); const t = curTrip(); download(`여행_${safeName(t.title)}.json`, JSON.stringify({ version: 1, trips: [t] }, null, 2), 'application/json'); },
  icsTrip: () => { closeMenus(); const t = curTrip(); download(`${safeName(t.title)}.ics`, toICS([t]), 'text/calendar'); toast('캘린더 앱에서 .ics 파일을 열면 일정이 추가돼요.'); },
  printTrip: () => { closeMenus(); ui.day = 'all'; renderTrip(ui.tripId); setTimeout(() => window.print(), 300); },
  setDay: (d) => { ui.day = d.day; ui.sel = null; renderTrip(ui.tripId); },
  openDay: (d) => { ui.day = d.day; ui.sel = d.id; renderTrip(ui.tripId); $(`.item[data-id="${d.id}"]`)?.scrollIntoView({ block: 'center' }); },
  addItem: (d) => openItemForm(curTrip(), null, { date: d.date ?? '' }),
  editItem: (d) => { const t = curTrip(); openItemForm(t, t.items.find((i) => i.id === d.id)); },
  selItem: (d) => {
    ui.sel = d.id;
    const t = curTrip();
    const { map, wish } = itemsByDay(t);
    const items = ui.day === 'wish' ? wish : map[ui.day] || [];
    $('.map-panel').innerHTML = mapPanelInner(items);
    $$('.item').forEach((el) => el.classList.toggle('sel', el.dataset.id === d.id));
    if (window.matchMedia('(max-width: 899px)').matches) $('.map-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  goItem: (d) => { ui.tripId = d.trip; ui.day = d.day; ui.sel = d.id; go(`#/trip/${d.trip}`); },
  closeModal: () => closeModal(),
  deleteItem: () => {
    const f = $('#itemForm'); const t = getTrip(f.dataset.trip);
    const it = t.items.find((i) => i.id === f.dataset.item);
    if (!it || !confirm(`‘${it.title}’ 일정을 삭제할까요?`)) return;
    t.items = t.items.filter((i) => i !== it);
    save(); closeModal(); renderTrip(t.id); toast('일정을 삭제했어요.');
  },
  pasteMaps: async () => {
    const f = $('#itemForm');
    try {
      const text = await navigator.clipboard.readText();
      if (!text) { toast('클립보드가 비어 있어요.'); return; }
      f.gmaps.value = text; applyParsed(f);
    } catch (e) {
      f.gmaps.focus();
      toast('입력칸을 길게 눌러 직접 붙여넣어 주세요.');
    }
  },
  searchMaps: () => {
    const f = $('#itemForm');
    const q = f.placeName.value.trim() || f.title.value.trim();
    const url = q ? `https://www.google.com/maps/search/?api=1&query=${enc(q)}` : 'https://www.google.com/maps';
    window.open(url, '_blank', 'noopener');
    toast('장소를 찾은 뒤 공유 → 링크 복사 → 여기로 돌아와 붙여넣기');
  },
  copyShare: async () => {
    const url = modal.dataset.shareUrl;
    try { await navigator.clipboard.writeText(url); toast('링크를 복사했어요.'); }
    catch (e) { $('#shareUrl').select(); document.execCommand('copy'); toast('링크를 복사했어요.'); }
  },
  nativeShare: () => { navigator.share({ title: modal.dataset.shareTitle, url: modal.dataset.shareUrl }).catch(() => {}); },
  importLinkCopy: () => {
    const t = modal._trip; const add = getTrip(t.id) ? cloneAsNew(t) : t;
    state.trips.push(add); save(); closeModal(); go(`#/trip/${add.id}`); toast('여행을 저장했어요.');
  },
  importLinkReplace: () => {
    const t = modal._trip; const i = state.trips.findIndex((x) => x.id === t.id);
    state.trips[i] = t; ui.tripId = null; save(); closeModal(); go(`#/trip/${t.id}`); toast('여행을 덮어썼어요.');
  },
  pickShareTrip: (d) => { const p = pendingShare; pendingShare = null; openItemForm(getTrip(d.trip), null, { date: '', paste: p }); },
  pickShareNew: () => openTripForm(),
  exportAll: () => download(`여행플래너_백업_${today()}.json`, JSON.stringify(state, null, 2), 'application/json'),
  importFile: () => fileInput.click(),
  icsAll: () => { if (!state.trips.length) { toast('내보낼 여행이 없어요.'); return; } download('여행플래너.ics', toICS(state.trips), 'text/calendar'); },
  clearAll: () => {
    if (!confirm('이 기기에 저장된 모든 여행과 일정을 삭제할까요?\n먼저 백업 파일을 저장해 두는 것을 권장해요.')) return;
    if (!confirm('정말 삭제할까요? 되돌릴 수 없어요.')) return;
    state = { version: 1, trips: [] }; save(); go('#/'); toast('모든 데이터를 삭제했어요.');
  },
};
function closeMenus() { $$('details.menu[open]').forEach((d) => d.removeAttribute('open')); }

document.addEventListener('click', (e) => {
  if (!e.target.closest('details.menu')) closeMenus();
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const fn = ACTIONS[b.dataset.act];
  if (fn) { e.preventDefault(); fn(b.dataset, b, e); }
});
document.addEventListener('change', (e) => {
  const id = e.target.dataset?.done;
  if (!id) return;
  const it = curTrip()?.items.find((i) => i.id === id);
  if (!it) return;
  it.done = e.target.checked; save();
  e.target.closest('.item')?.classList.toggle('done', it.done);
});

/* ---------------- 토스트 ---------------- */
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

/* ---------------- Google 지도 앱의 "공유"로 받기 (Android PWA Share Target) ---------------- */
function handleShareTarget() {
  const p = new URLSearchParams(location.search);
  if (!p.has('share')) return false;
  const text = [p.get('title'), p.get('text'), p.get('url')].filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i).join('\n');
  history.replaceState(null, '', location.pathname + '#/');
  if (!text) return false;
  pendingShare = text;
  route();
  const trips = [...state.trips].sort((a, b) => b.start.localeCompare(a.start));
  const parsed = parseMapsInput(text);
  openModal(`
    <h3>📍 Google 지도에서 받은 장소</h3>
    <p class="card small"><b>${esc(parsed.name || '장소')}</b>${parsed.address ? `<br><span class="muted">${esc(parsed.address)}</span>` : ''}</p>
    <p class="small">어느 여행에 추가할까요?</p>
    <div class="pick-list">
      ${trips.map((t) => `<button class="pick" data-act="pickShareTrip" data-trip="${t.id}" style="--c:${esc(t.color)}"><b>${esc(t.title)}</b><span class="muted small">${dLabel(t.start)} – ${dLabel(t.end)}</span></button>`).join('')}
      <button class="pick new" data-act="pickShareNew">＋ 새 여행 만들기</button>
    </div>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" data-act="closeModal">취소</button></div>`);
  return true;
}

/* ---------------- 시작 ---------------- */
if (!handleShareTarget()) route();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
// 다른 탭에서 변경되면 동기화
window.addEventListener('storage', (e) => { if (e.key === KEY) { state = load(); if (!modal.open) route(); } });
