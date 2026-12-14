import { firebaseConfig } from './firebase-config.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.5.0/';
const SLOTS = ['sang', 'chieu', 'toi'];
const SLOT = {
  sang: { label: 'Sáng', end: '12:00' },
  chieu: { label: 'Chiều', end: '17:30' },
  toi: { label: 'Tối', end: '22:30' },
};
const TYPE = { 'hoc-moi': 'Học mới', on: 'Ôn', 'luyen-de': 'Luyện đề', buffer: 'Dự phòng', 'du-an': 'Dự án' };
const WD = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'];
const WD_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];

// Khóa đồng bộ chỉ nằm trong hash; nó chỉ rời trình duyệt dưới dạng ID tài liệu Firestore.
const KEY = (location.hash.match(/(?:^#|&)k=([A-Za-z0-9_-]{32,})/) || [])[1] || null;
addEventListener('hashchange', () => location.reload()); // đổi khóa trên trang đang mở

/* ---------- ngày giờ (giờ máy) ---------- */
const pad2 = (n) => String(n).padStart(2, '0'); // taste-skill-ignore: ngày tháng, không phải đánh số
const iso = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
const mondayOf = (s) => addDays(s, -((parse(s).getDay() + 6) % 7));
const ddmm = (s) => { const d = parse(s); return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`; };
const longDate = (s) => { const d = parse(s); return `${WD[d.getDay()]}, ${d.getDate()} tháng ${d.getMonth() + 1}`; };
const slotEnd = (s) => { const [h, m] = SLOT[s.slot].end.split(':').map(Number); const d = parse(s.date); d.setHours(h, m); return d; };
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hrs = (h) => `${Number.isInteger(h) ? h : h.toFixed(1)}`;

/* ---------- mô hình dữ liệu (hàm thuần) ---------- */
function buildModel(data) {
  const subjects = Object.fromEntries(data.subjects.map((s) => [s.id, s]));
  const byDate = {};
  for (const s of data.sessions) (byDate[s.date] ??= {})[s.slot] = s;
  const dates = Object.keys(byDate).sort();
  const days = [];
  for (let d = dates[0]; d <= dates.at(-1); d = addDays(d, 1)) days.push(d);
  const exams = data.sessions.filter((s) => s.type === 'thi')
    .map((s) => ({ session: s, subject: subjects[s.subjectId] }))
    .sort((a, b) => a.session.id.localeCompare(b.session.id));
  return { subjects, sessions: data.sessions, byDate, days, first: days[0], last: days.at(-1), exams };
}
const tickable = (s) => s.type !== 'thi';
const isStudy = (s) => tickable(s) && !!s.subjectId; // giờ môn thi (không tính dự án, buffer)
const isLate = (s, done, now) => tickable(s) && !done[s.id] && slotEnd(s) < now;

function hoursIn(sessions, done) {
  let plan = 0; let got = 0;
  for (const s of sessions) if (isStudy(s)) { plan += s.hours; if (done[s.id]) got += s.hours; }
  return { plan, got };
}
const daySessions = (model, day) => SLOTS.map((sl) => model.byDate[day]?.[sl]).filter(Boolean);

/* ---------- trạng thái ---------- */
const state = {
  model: null,
  done: {},
  today: iso(new Date()),
  day: null,
  week: null,
  view: (() => { try { return localStorage.getItem('view') || 'today'; } catch { return 'today'; } })(),
  sync: KEY ? 'Đang kết nối…' : 'Chỉ xem',
  syncError: false,
  write: null,
};

/* ---------- mảnh giao diện ---------- */
const chip = (subj, fallback) => (subj
  ? `<span class="chip" style="--c:${subj.color}">${esc(subj.short)}</span>`
  : `<span class="chip" style="--c:#6b7280">${esc(fallback)}</span>`);
const examPill = (subj) => (subj.confirmed ? '<span class="pill official">chính thức</span>' : '<span class="pill tentative">dự kiến</span>');
const examWhen = (subj) => `${esc(subj.examShift)}, ${esc(subj.examTime)}`;
const countdown = (date) => { const n = diffDays(state.today, date); return n < 0 ? 'Đã thi' : n === 0 ? 'Hôm nay' : n === 1 ? 'Ngày mai' : `${n} ngày`; };

// Nội dung ghép nhiều hạng mục ("A (2h); B (1.5h)") → danh sách cho dễ đọc
function what(content) {
  const parts = content.split('; ');
  return parts.length === 1 ? `<p class="what">${esc(content)}</p>`
    : `<ul class="what">${parts.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`;
}

function tickBtn(s) {
  const on = !!state.done[s.id];
  return `<button type="button" class="tick" data-tick="${s.id}" aria-pressed="${on}" ${KEY ? '' : 'disabled'}
    aria-label="${on ? 'Bỏ đánh dấu' : 'Đánh dấu đã học'}: ${esc(s.content)}">
    <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg></button>`;
}

function sessionRow(slot, s, now) {
  const head = `<span class="slot">${SLOT[slot].label}${s && s.type !== 'thi' ? `<small>${hrs(s.hours)} giờ</small>` : ''}</span>`;
  if (!s) return `<li class="row empty">${head}<span>Không có lịch</span><span></span></li>`;
  const subj = state.model.subjects[s.subjectId];
  if (s.type === 'thi') {
    return `<li class="row examrow${subj.confirmed ? '' : ' tentative'}">${head}
      <div><b>Thi ${esc(subj.name)}</b> ${examPill(subj)}
      <p class="facts">${examWhen(subj)}</p></div><span></span></li>`;
  }
  const late = isLate(s, state.done, now);
  return `<li class="row${state.done[s.id] ? ' done' : ''}">${head}
    <div>${chip(subj, TYPE[s.type])}${what(s.content)}
      <p class="facts">${TYPE[s.type]}${late ? ', <span class="late">trễ</span>' : ''}</p></div>
    ${tickBtn(s)}</li>`;
}

// Đường đến kỳ thi: mỗi ô một ngày, tô theo giờ đã học; ngày thi viền mực (đứt = dự kiến)
function runway(now) {
  const { model } = state;
  const examOn = Object.fromEntries(model.exams.map((e) => [e.session.date, e]));
  const cells = model.days.map((day) => {
    const ses = daySessions(model, day);
    const { plan, got } = hoursIn(ses, state.done);
    const late = ses.some((s) => isStudy(s) && isLate(s, state.done, now));
    const e = examOn[day];
    const cls = ['day',
      plan && got >= plan ? 'full' : got > 0 ? 'part' : late ? 'missed' : '',
      e ? 'exam' : '', e && !e.subject.confirmed ? 'tentative' : '',
      day === state.today ? 'today' : '', state.view === 'today' && day === state.day ? 'sel' : ''].join(' ');
    const label = `${ddmm(day)}: ${hrs(got)} trên ${hrs(plan)} giờ${e ? `, thi ${e.subject.short}${e.subject.confirmed ? '' : ' (dự kiến)'}` : ''}`;
    return `<button type="button" class="${cls}" data-goto="${day}" title="${label}" aria-label="${label}">${parse(day).getDate()}</button>`;
  }).join('');
  const off = (parse(model.first).getDay() + 6) % 7; // ô đệm để ngày đầu rơi đúng cột thứ (chỉ hiện ở dạng lịch)
  const head = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((w) => `<span class="wd" aria-hidden="true">${w}</span>`).join('')
    + '<span class="pad"></span>'.repeat(off);
  const left = Math.max(0, diffDays(state.today, model.last));
  return `<section class="runway" aria-label="Đường đến kỳ thi">
    <div class="phead"><h2>Đường đến kỳ thi</h2>
      <span class="key hide-phone"><span><i class="full"></i>đã học đủ</span><span><i class="exam"></i>thi chính thức</span><span><i class="tentative"></i>thi dự kiến</span></span></div>
    <div class="strip">${head}${cells}</div>
    <div class="ends"><span>${ddmm(model.first)}</span><span>Còn ${left} ngày đến buổi thi cuối</span><span>${ddmm(model.last)}</span></div>
  </section>`;
}

function readonlyNotice() {
  return KEY ? '' : '<p class="notice">Bạn đang xem ở chế độ chỉ đọc. Mở bằng link có khóa để đánh dấu buổi đã học.</p>';
}

/* ---------- ba màn hình ---------- */
function viewToday(now) {
  const { model } = state;
  const day = state.day;
  const todays = daySessions(model, day);
  const t = hoursIn(todays, state.done);
  const wk = mondayOf(day);
  const w = hoursIn(model.sessions.filter((s) => s.date >= wk && s.date <= addDays(wk, 6)), state.done);
  const all = hoursIn(model.sessions, state.done);
  const late = model.sessions.filter((s) => isLate(s, state.done, now));
  const left = todays.filter((s) => tickable(s) && !state.done[s.id]).length;
  const next = model.exams.filter((e) => e.session.date >= day);
  const examToday = next[0] && next[0].session.date === day ? next[0] : null;
  const lede = examToday
    ? `Hôm nay thi <b>${esc(examToday.subject.name)}</b>, ${examWhen(examToday.subject)}.`
    : `${left ? `Còn <b>${left} buổi</b> chưa xong` : 'Đã xong mọi buổi'}${day === state.today ? ' hôm nay' : ''}. ${next[0] ? `Thi gần nhất: <b>${esc(next[0].subject.short)}</b> sau ${diffDays(day, next[0].session.date)} ngày.` : ''}`;
  const pct = all.plan ? Math.round((all.got / all.plan) * 100) : 0;
  return `<div class="col">
    <div class="titlerow"><div><h1 class="greet">${longDate(day)}</h1><p class="lede">${lede}</p></div>
      <div class="controls">
        <button type="button" class="ctl" data-day="-1" aria-label="Ngày trước" ${day <= model.first ? 'disabled' : ''}>‹</button>
        <button type="button" class="ctl" data-goto="${state.today}" ${day === state.today ? 'disabled' : ''}>Hôm nay</button>
        <button type="button" class="ctl" data-day="1" aria-label="Ngày sau" ${day >= model.last ? 'disabled' : ''}>›</button>
      </div></div>
    ${readonlyNotice()}
    <div class="grid">
      <section class="panel s9"><div class="phead"><h2>Các buổi trong ngày</h2><span class="meta">${hrs(t.plan)} giờ môn thi</span></div>
        <ul class="rows">${SLOTS.map((sl) => sessionRow(sl, model.byDate[day]?.[sl], now)).join('')}</ul></section>
      <section class="panel s3 wide-narrow"><div class="phead"><h2>Thi sắp tới</h2></div>
        <ul class="list soon">${next.slice(0, 3).map((e) => `<li><div class="top">${chip(e.subject)}<span class="big">${countdown(e.session.date)}</span></div>
          <span class="sub">${WD_SHORT[parse(e.session.date).getDay()]} ${ddmm(e.session.date)}, ${examWhen(e.subject)}${e.subject.confirmed ? '' : ', dự kiến'}</span></li>`).join('') || '<li class="muted">Đã thi xong.</li>'}</ul></section>
      <div class="panel tile s3"><span class="label">Trong ngày</span><span class="value">${hrs(t.got)}<small> / ${hrs(t.plan)} giờ</small></span><span class="cap">${todays.filter(isStudy).length} buổi môn thi</span></div>
      <div class="panel tile s3"><span class="label">Tuần này</span><span class="value">${hrs(w.got)}<small> / ${hrs(w.plan)} giờ</small></span><span class="cap">${ddmm(wk)} đến ${ddmm(addDays(wk, 6))}</span></div>
      <div class="panel tile s3"><span class="label">Cả đợt</span><span class="value">${pct}<small> %</small></span><span class="cap">${hrs(all.got)} trên ${hrs(all.plan)} giờ</span></div>
      <div class="panel tile s3"><span class="label">Buổi trễ</span><span class="value">${late.length}</span><span class="cap${late.length ? ' bad' : ''}">${late.length ? 'Bù vào buổi dự phòng' : 'Đang đúng tiến độ'}</span></div>
    </div>${runway(now)}</div>`;
}

function viewWeek(now) {
  const { model } = state;
  const start = state.week;
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const inRange = (d) => d >= model.first && d <= model.last;
  const w = hoursIn(model.sessions.filter((s) => s.date >= start && s.date <= days[6]), state.done);
  const head = days.map((d) => `<th class="${d === state.today ? 'today' : ''}">${WD_SHORT[parse(d).getDay()]}<small>${ddmm(d)}</small></th>`).join('');
  const body = SLOTS.map((sl) => `<tr><td class="slot">${SLOT[sl].label}</td>${days.map((d) => {
    const td = d === state.today ? ' class="today"' : '';
    if (!inRange(d)) return `<td${td}></td>`;
    const s = model.byDate[d]?.[sl];
    if (!s) return `<td${td}><span class="cell none">Trống</span></td>`;
    const subj = model.subjects[s.subjectId];
    if (s.type === 'thi') {
      return `<td${td}><button type="button" class="cell examcell${subj.confirmed ? '' : ' tentative'}" data-goto="${d}">
        <b>Thi ${esc(subj.short)}</b><span class="x">${examWhen(subj)}${subj.confirmed ? '' : ', dự kiến'}</span></button></td>`;
    }
    const done = state.done[s.id];
    const late = isLate(s, state.done, now);
    return `<td${td}><button type="button" class="cell${done ? ' done' : ''}" data-goto="${d}" aria-label="Mở ngày ${ddmm(d)}">
      ${chip(subj, TYPE[s.type])}${done ? '<span class="ok">Xong</span>' : late ? '<span class="ok late">Trễ</span>' : ''}<span class="x">${esc(s.content)}</span></button></td>`;
  }).join('')}</tr>`).join('');
  const phone = days.filter(inRange).map((d) => `<section class="panel"><div class="phead"><h2>${longDate(d)}</h2>
      <span class="meta">${d === state.today ? 'hôm nay' : ''}</span></div>
      <ul class="rows">${SLOTS.map((sl) => sessionRow(sl, model.byDate[d]?.[sl], now)).join('')}</ul></section>`).join('');
  return `<div class="col">
    <div class="titlerow"><div><h1>Tuần ${ddmm(start)} đến ${ddmm(days[6])}</h1><p class="lede">Đã học <b>${hrs(w.got)} trên ${hrs(w.plan)} giờ</b> môn thi trong tuần.</p></div>
      <div class="controls">
        <button type="button" class="ctl" data-week="-1" aria-label="Tuần trước" ${start <= model.first ? 'disabled' : ''}>‹</button>
        <button type="button" class="ctl" data-week="0" ${start === mondayOf(state.today) ? 'disabled' : ''}>Tuần này</button>
        <button type="button" class="ctl" data-week="1" aria-label="Tuần sau" ${days[6] >= model.last ? 'disabled' : ''}>›</button>
      </div></div>
    ${readonlyNotice()}
    <div class="grid"><section class="panel s12 weekpanel"><table class="tt"><thead><tr><th class="slot"></th>${head}</tr></thead><tbody>${body}</tbody></table>
      <div class="wlist">${phone}</div></section></div>${runway(now)}</div>`;
}

function viewOverview(now) {
  const { model } = state;
  const late = model.sessions.filter((s) => isLate(s, state.done, now));
  const exams = model.exams.map((e) => `<tr>
      <td><i class="mk${e.subject.confirmed ? '' : ' tentative'}" aria-hidden="true"></i><b>${esc(e.subject.name)}</b>
        <span class="sub muted">${WD_SHORT[parse(e.session.date).getDay()]} ${ddmm(e.session.date)}, ${examWhen(e.subject)}</span></td>
      <td class="num"><span class="big">${countdown(e.session.date)}</span><span class="sub">${examPill(e.subject)}</span></td></tr>`).join('');
  const prog = model.exams.filter((e) => e.subject.targetHours > 0).map((e) => { // môn không ôn (Tiếng Pháp) chỉ hiện ở lịch thi
    const p = hoursIn(model.sessions.filter((s) => s.subjectId === e.subject.id), state.done);
    const pct = p.plan ? Math.round((p.got / p.plan) * 100) : 0;
    return `<li><div class="top"><span>${chip(e.subject)} <span class="muted">${esc(e.subject.name)}</span></span>
      <span class="num">${hrs(p.got)} / ${hrs(p.plan)} giờ</span></div>
      <div class="track" role="img" aria-label="${pct}%"><i style="width:${pct}%"></i></div></li>`;
  }).join('');
  const lateRows = late.length
    ? `<ul class="rows">${late.map((s) => {
      const subj = model.subjects[s.subjectId];
      return `<li class="row"><span class="slot">${WD_SHORT[parse(s.date).getDay()]} ${ddmm(s.date)}<small>${SLOT[s.slot].label}</small></span>
        <div>${chip(subj, TYPE[s.type])}${what(s.content)}</div>${tickBtn(s)}</li>`;
    }).join('')}</ul>`
    : '<p class="muted">Chưa có buổi nào trễ. Buổi nào qua giờ kết thúc mà chưa tick sẽ hiện ở đây.</p>';
  const all = hoursIn(model.sessions, state.done);
  return `<div class="col">
    <div class="titlerow"><div><h1>Tổng quan</h1><p class="lede">Đã học <b>${hrs(all.got)} trên ${hrs(all.plan)} giờ</b>. ${late.length ? `<span class="late">${late.length} buổi trễ</span> cần bù.` : 'Không có buổi trễ.'}</p></div></div>
    ${readonlyNotice()}
    <div class="grid">
      <section class="panel s6"><div class="phead"><h2>Lịch thi</h2><span class="meta">${model.exams.filter((e) => e.subject.confirmed).length} chính thức, ${model.exams.filter((e) => !e.subject.confirmed).length} dự kiến</span></div>
        <table class="exams"><thead><tr><th>Môn và giờ thi</th><th class="num">Còn</th></tr></thead><tbody>${exams}</tbody></table></section>
      <div class="s6 stack">
        <section class="panel"><div class="phead"><h2>Tiến độ theo giờ</h2><span class="meta">xếp theo ngày thi</span></div>
          <ul class="list prog">${prog}</ul></section>
        <section class="panel"><div class="phead"><h2>Buổi trễ</h2><span class="meta">${late.length} buổi</span></div>${lateRows}</section>
      </div>
    </div>${runway(now)}</div>`;
}

const VIEWS = { today: viewToday, week: viewWeek, overview: viewOverview };

function render() {
  const now = new Date();
  document.getElementById('app').innerHTML = VIEWS[state.view](now);
  for (const b of document.querySelectorAll('.tabs button')) {
    if (b.dataset.view === state.view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const sync = document.getElementById('sync');
  sync.textContent = state.sync;
  sync.classList.toggle('error', state.syncError);
}

/* ---------- đồng bộ Firestore ---------- */
async function connect(key) {
  const [{ initializeApp }, fs] = await Promise.all([import(`${SDK}firebase-app.js`), import(`${SDK}firebase-firestore.js`)]);
  const ref = fs.doc(fs.getFirestore(initializeApp(firebaseConfig)), 'progress', key);
  fs.onSnapshot(ref, { includeMetadataChanges: true }, (snap) => {
    state.done = snap.data()?.done ?? {};
    state.sync = snap.metadata.hasPendingWrites ? 'Đang lưu…' : 'Đã đồng bộ';
    state.syncError = false;
    render();
  }, (err) => { state.sync = `Không đọc được tiến độ (${err.code})`; state.syncError = true; render(); });
  return (id, value) => fs.setDoc(ref, { done: { [id]: value } }, { merge: true });
}

/* ---------- sự kiện ---------- */
document.addEventListener('click', (ev) => {
  const t = ev.target.closest('button');
  if (!t || !state.model) return;
  if (t.dataset.view) {
    state.view = t.dataset.view;
    try { localStorage.setItem('view', state.view); } catch { /* chế độ riêng tư */ }
  } else if (t.dataset.tick && state.write) {
    const id = t.dataset.tick;
    state.write(id, !state.done[id]).catch((err) => {
      state.sync = `Không lưu được (${err.code})`;
      state.syncError = true;
      render();
    });
    return; // onSnapshot vẽ lại ngay với thay đổi cục bộ
  } else if (t.dataset.day) {
    state.day = addDays(state.day, Number(t.dataset.day));
  } else if (t.dataset.week) {
    const n = Number(t.dataset.week);
    state.week = n === 0 ? mondayOf(state.today) : addDays(state.week, 7 * n);
  } else if (t.dataset.goto) {
    state.day = t.dataset.goto;
    state.week = mondayOf(state.day);
    state.view = 'today';
  } else return;
  render();
});

/* ---------- khởi động ---------- */
(async () => {
  const res = await fetch('schedule.json', { cache: 'no-cache' });
  state.model = buildModel(await res.json());
  const { first, last } = state.model;
  state.day = state.today < first ? first : state.today > last ? last : state.today;
  state.week = mondayOf(state.day);
  render();
  if (KEY) {
    try {
      state.write = await connect(KEY);
    } catch (err) {
      state.sync = `Không kết nối được (${err.message})`;
      state.syncError = true;
      render();
    }
  }
  setInterval(render, 60_000); // cập nhật trạng thái trễ theo giờ
})();
