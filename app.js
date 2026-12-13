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

// Khóa đồng bộ chỉ nằm trong hash, không bao giờ gửi lên server ngoài vai trò ID tài liệu.
const KEY = (location.hash.match(/(?:^#|&)k=([A-Za-z0-9_-]{32,})/) || [])[1] || null;
addEventListener('hashchange', () => location.reload()); // đổi khóa trên trang đang mở

/* ---------- ngày giờ (giờ máy, Việt Nam) ---------- */
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
const mondayOf = (s) => addDays(s, -((parse(s).getDay() + 6) % 7));
const ddmm = (s) => { const d = parse(s); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`; };
const slotEnd = (s) => { const [h, m] = SLOT[s.slot].end.split(':').map(Number); const d = parse(s.date); d.setHours(h, m); return d; };
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------- mô hình dữ liệu ---------- */
function buildModel(data) {
  const subjects = Object.fromEntries(data.subjects.map((s) => [s.id, s]));
  const byDate = {};
  for (const s of data.sessions) (byDate[s.date] ??= {})[s.slot] = s;
  const dates = Object.keys(byDate).sort();
  const exams = data.sessions.filter((s) => s.type === 'thi')
    .map((s) => ({ session: s, subject: subjects[s.subjectId] }))
    .sort((a, b) => a.session.id.localeCompare(b.session.id));
  return { subjects, sessions: data.sessions, byDate, first: dates[0], last: dates.at(-1), exams };
}
const tickable = (s) => s.type !== 'thi';
const isLate = (s, done, now) => tickable(s) && !done[s.id] && slotEnd(s) < now;

function progress(model, done) {
  const out = {};
  for (const id in model.subjects) out[id] = { done: 0, total: 0 };
  for (const s of model.sessions) {
    if (!s.subjectId || !tickable(s)) continue;
    out[s.subjectId].total += s.hours;
    if (done[s.id]) out[s.subjectId].done += s.hours;
  }
  return out;
}

/* ---------- trạng thái ---------- */
const state = {
  model: null,
  done: {},
  today: iso(new Date()),
  day: null,
  week: null,
  view: (() => { try { return localStorage.getItem('view') || 'today'; } catch { return 'today'; } })(),
  sync: KEY ? 'Đang kết nối…' : 'Chế độ chỉ đọc',
  syncError: false,
  write: null,
};

/* ---------- hiển thị ---------- */
const examWhen = (e, today) => {
  const n = diffDays(today, e.session.date);
  if (n < 0) return '<span class="when">Xong</span>';
  if (n === 0) return '<span class="when">Nay<small>hôm nay</small></span>';
  return `<span class="when">${n}<small>ngày nữa</small></span>`;
};
const examMeta = (e) => {
  const d = parse(e.session.date);
  return `${WD[d.getDay()]}, ${ddmm(e.session.date)}, ${esc(e.subject.examShift)} lúc ${esc(e.subject.examTime)}`;
};
const tentative = (subj) => (subj.confirmed ? '' : '<span class="tag-tentative">dự kiến</span>');

function examCard(e, today) {
  return `<div class="exam${e.subject.confirmed ? '' : ' tentative'}" style="--c:${e.subject.color}">
    ${examWhen(e, today)}
    <div><b>Thi ${esc(e.subject.name)}${tentative(e.subject)}</b>
    <span class="meta">${examMeta(e)}</span></div></div>`;
}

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
    <svg viewBox="0 0 26 26" aria-hidden="true"><path d="M5 14 l5 5 L21 6"/></svg></button>`;
}

function slotRow(slot, s, now) {
  const head = `<span class="when">${SLOT[slot].label}</span>`;
  if (!s) return `<li class="slot plain">${head}<div><span class="subj">Trống</span></div><span></span></li>`;
  const subj = state.model.subjects[s.subjectId];
  if (s.type === 'thi') {
    return `<li class="slot examslot">${head}<div class="exam${subj.confirmed ? '' : ' tentative'}" style="margin:0">
      <div><b>Thi ${esc(subj.name)}${tentative(subj)}</b><span class="meta">${esc(subj.examShift)} lúc ${esc(subj.examTime)}</span></div>
      </div><span></span></li>`;
  }
  const name = subj ? subj.short : TYPE[s.type];
  const late = isLate(s, state.done, now);
  const cls = ['slot', state.done[s.id] ? 'done' : '', subj ? '' : 'plain'].join(' ');
  return `<li class="${cls}" style="--c:${subj ? subj.color : 'transparent'}">
    <span class="when">${SLOT[slot].label}<small>${s.hours} giờ</small></span>
    <div><span class="subj">${esc(name)}</span>
      ${what(s.content)}
      <p class="facts">${TYPE[s.type]}${late ? ', <span class="late-tag">trễ</span>' : ''}</p></div>
    ${tickBtn(s)}</li>`;
}

function viewToday(now) {
  const { model } = state;
  const day = state.day;
  const d = parse(day);
  const rel = day === state.today ? 'Hôm nay' : WD[d.getDay()];
  const upcoming = model.exams.filter((e) => e.session.date >= day).slice(0, 1);
  const slots = model.byDate[day] || {};
  return `<div class="dayhead">
      <button type="button" class="navbtn" data-day="-1" aria-label="Ngày trước" ${day <= model.first ? 'disabled' : ''}>‹</button>
      <h1>${rel}, ${ddmm(day)}<small>${day === state.today ? WD[d.getDay()] : `<button type="button" class="linkbtn" data-goto="${state.today}">Về hôm nay</button>`}</small></h1>
      <button type="button" class="navbtn" data-day="1" aria-label="Ngày sau" ${day >= model.last ? 'disabled' : ''}>›</button>
    </div>
    ${upcoming.map((e) => examCard(e, day)).join('')}
    <ul class="slots">${SLOTS.map((sl) => slotRow(sl, slots[sl], now)).join('')}</ul>`;
}

function viewWeek(now) {
  const { model } = state;
  const start = state.week;
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i)).filter((x) => x >= model.first && x <= model.last);
  const cells = days.map((day) => {
    const slots = model.byDate[day] || {};
    const exam = SLOTS.map((sl) => slots[sl]).find((s) => s && s.type === 'thi');
    const examSubj = exam && model.subjects[exam.subjectId];
    const cls = ['wday', day === state.today ? 'today' : '', exam ? 'examday' : '', examSubj && !examSubj.confirmed ? 'tentative' : ''].join(' ');
    const chips = SLOTS.map((sl) => {
      const s = slots[sl];
      if (!s) return `<div class="chip"><span class="s">${SLOT[sl].label}</span><span class="x">—</span></div>`;
      const subj = model.subjects[s.subjectId];
      if (s.type === 'thi') {
        return `<div class="chip exam"><span class="s">${SLOT[sl].label}</span><span class="n">Thi ${esc(subj.short)}</span>
          <span class="x">${esc(subj.examShift)} ${esc(subj.examTime)}${subj.confirmed ? '' : ', dự kiến'}</span></div>`;
      }
      const c = ['chip', state.done[s.id] ? 'done' : '', isLate(s, state.done, now) ? 'late' : ''].join(' ');
      return `<div class="${c}" style="--c:${subj ? subj.color : 'transparent'}"><span class="s">${SLOT[sl].label}</span>
        <span class="n">${esc(subj ? subj.short : TYPE[s.type])}</span><span class="x">${esc(s.content)}</span></div>`;
    }).join('');
    const d = parse(day);
    return `<button type="button" class="${cls}" data-goto="${day}" aria-label="Mở ngày ${ddmm(day)}">
      <h2>${WD_SHORT[d.getDay()]} ${ddmm(day)}${day === state.today ? '<small>hôm nay</small>' : ''}</h2>
      <div class="chips">${chips}</div></button>`;
  }).join('');
  const end = addDays(start, 6);
  return `<div class="dayhead">
      <button type="button" class="navbtn" data-week="-1" aria-label="Tuần trước" ${start <= model.first ? 'disabled' : ''}>‹</button>
      <h1>${ddmm(start < model.first ? model.first : start)} đến ${ddmm(end > model.last ? model.last : end)}<small>Chạm vào một ngày để xem chi tiết</small></h1>
      <button type="button" class="navbtn" data-week="1" aria-label="Tuần sau" ${end >= model.last ? 'disabled' : ''}>›</button>
    </div><div class="week">${cells}</div>`;
}

function viewOverview(now) {
  const { model } = state;
  const prog = progress(model, state.done);
  const subjects = model.exams.map((e) => {
    const p = prog[e.subject.id];
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    return `<li style="--c:${e.subject.color}"><div class="row"><span><span class="subj">${esc(e.subject.short)}</span> ${esc(e.subject.name)}</span>
      <span class="num">${pct}%</span></div>
      <div class="bar" role="img" aria-label="${pct}%"><i style="width:${pct}%"></i></div>
      <p class="facts">${p.done} trên ${p.total} giờ, thi ${ddmm(e.session.date)}${e.subject.confirmed ? '' : ' (dự kiến)'}</p></li>`;
  }).join('');
  const late = model.sessions.filter((s) => isLate(s, state.done, now));
  const lateList = late.length
    ? `<ul class="latelist">${late.map((s) => {
      const subj = model.subjects[s.subjectId];
      return `<li style="--c:${subj ? subj.color : 'transparent'}"><div><span class="subj">${esc(subj ? subj.short : TYPE[s.type])}</span>
        <span class="facts">${WD_SHORT[parse(s.date).getDay()]} ${ddmm(s.date)}, ${SLOT[s.slot].label.toLowerCase()}</span>
        ${what(s.content)}</div>${tickBtn(s)}</li>`;
    }).join('')}</ul>`
    : '<p class="empty">Chưa có buổi nào bị trễ.</p>';
  return `<div class="overview">
    <section><h2 class="sec">Lịch thi</h2>${model.exams.map((e) => examCard(e, state.today)).join('')}</section>
    <section><h2 class="sec">Tiến độ theo giờ</h2><ul class="subjects">${subjects}</ul>
      <h2 class="sec">Buổi trễ (${late.length})</h2>${lateList}</section></div>`;
}

const VIEWS = { today: viewToday, week: viewWeek, overview: viewOverview };

function render() {
  const app = document.getElementById('app');
  const now = new Date();
  app.className = state.view === 'today' ? '' : 'wide';
  app.innerHTML = VIEWS[state.view](now);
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
  }, (err) => { state.sync = `Không đọc được tiến độ (${err.code}). Kiểm tra lại link.`; state.syncError = true; render(); });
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
      state.sync = `Không lưu được (${err.code}). Thử lại sau.`;
      state.syncError = true;
      render();
    });
    return; // onSnapshot vẽ lại ngay với thay đổi cục bộ
  } else if (t.dataset.day) {
    state.day = addDays(state.day, Number(t.dataset.day));
  } else if (t.dataset.week) {
    state.week = addDays(state.week, 7 * Number(t.dataset.week));
  } else if (t.dataset.goto) {
    state.day = t.dataset.goto;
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
  document.getElementById('readonly').hidden = !!KEY;
  render();
  if (KEY) {
    try {
      state.write = await connect(KEY);
    } catch (err) {
      state.sync = `Không kết nối được máy chủ đồng bộ (${err.message}).`;
      state.syncError = true;
      render();
    }
  }
  setInterval(render, 60_000); // cập nhật trạng thái trễ theo giờ
})();
