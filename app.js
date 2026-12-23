import { firebaseConfig } from './firebase-config.js';
import { plan, slotStart, slotEnd } from './planner.js';
import { buildPrompt } from './prompt.js';
import { effectiveSchedule, applyPlan, undoPlan, rebaseCurrent } from './store.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.5.0/';
const SLOTS = ['sang', 'chieu', 'toi'];
const SLOT_LABEL = { sang: 'Sáng', chieu: 'Chiều', toi: 'Tối' };
const TYPE = { 'hoc-moi': 'Học mới', on: 'Ôn', 'luyen-de': 'Luyện đề', buffer: 'Dự phòng' };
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
const shortSlot = (id) => { const [y, m, d, sl] = id.split('-'); const date = `${y}-${m}-${d}`; return `${WD_SHORT[parse(date).getDay()]} ${ddmm(date)}, ${SLOT_LABEL[sl].toLowerCase()}`; };
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hrs = (h) => `${Number.isInteger(h) ? h : h.toFixed(1)}`;
// ?now=2026-12-20T09:00 chỉ dùng khi chạy local để thử trễ/bận; trên Pages luôn là giờ máy.
const NOW_OVERRIDE = ['localhost', '127.0.0.1'].includes(location.hostname) ? new URLSearchParams(location.search).get('now') : null;
const nowStr = () => { if (NOW_OVERRIDE) return NOW_OVERRIDE; const d = new Date(); return `${iso(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

/* ---------- mô hình dữ liệu (hàm thuần) ---------- */
function buildModel(subjectsList, sessions) {
  const subjects = Object.fromEntries(subjectsList.map((s) => [s.id, s]));
  const byDate = {};
  for (const s of sessions) (byDate[s.date] ??= {})[s.slot] = s;
  const dates = Object.keys(byDate).sort();
  const days = [];
  for (let d = dates[0]; d <= dates.at(-1); d = addDays(d, 1)) days.push(d);
  const exams = sessions.filter((s) => s.type === 'thi')
    .map((s) => ({ session: s, subject: subjects[s.subjectId] }))
    .sort((a, b) => a.session.id.localeCompare(b.session.id));
  return { subjects, sessions, byDate, days, first: days[0], last: days.at(-1), exams };
}
const tickable = (s) => s.type !== 'thi' && !s.movedTo;
const isStudy = (s) => tickable(s) && !!s.subjectId; // giờ môn thi (không tính buffer, buổi đã dời)
const isLate = (s, done, now) => tickable(s) && s.type !== 'buffer' && !done[s.id] && slotEnd(s) <= now;
const isFuture = (date, slot, now) => slotStart({ date, slot }) > now;

function hoursIn(sessions, done) {
  let total = 0; let got = 0;
  for (const s of sessions) if (isStudy(s)) { total += s.hours; if (done[s.id]) got += s.hours; }
  return { plan: total, got };
}
const daySessions = (model, day) => SLOTS.map((sl) => model.byDate[day]?.[sl]).filter(Boolean);

/* ---------- trạng thái ---------- */
const state = {
  base: null, // schedule.json
  course: null, // course.json, cho planner
  prompts: {}, // prompts.json, cho nút Prompt AI
  doc: {}, // progress/{k}: done, busy, plan, prevPlan
  eff: null, // lịch đang theo (plan hoặc lịch gốc)
  model: null,
  preview: null,
  today: nowStr().slice(0, 10),
  day: null,
  week: null,
  view: (() => { try { return localStorage.getItem('view') || 'today'; } catch { return 'today'; } })(),
  sync: 'Đang kết nối…',
  syncError: false,
  writeError: null,
  update: null,
};
const done = () => state.doc.done ?? {};
const busy = () => state.doc.busy ?? {};

function refresh() {
  state.eff = effectiveSchedule(state.base, state.doc);
  state.model = buildModel(state.base.subjects, state.eff.sessions);
}

/* ---------- mảnh giao diện ---------- */
const chip = (subj, fallback) => (subj
  ? `<span class="chip" style="--c:${subj.color}">${esc(subj.short)}</span>`
  : `<span class="chip" style="--c:#6b7280">${esc(fallback)}</span>`);
const examPill = (subj) => (subj.confirmed ? '<span class="pill official">chính thức</span>' : '<span class="pill tentative">dự kiến</span>');
const examWhen = (subj) => `${esc(subj.examShift)}, ${esc(subj.examTime)}, ${subj.examRoom ? esc(subj.examRoom) : 'chưa có phòng'}`;
const countdown = (date) => { const n = diffDays(state.today, date); return n < 0 ? 'Đã thi' : n === 0 ? 'Hôm nay' : n === 1 ? 'Ngày mai' : `${n} ngày`; };

// Nội dung ghép nhiều hạng mục ("A (2h); B (1.5h)") → danh sách cho dễ đọc
function what(content) {
  const parts = content.split('; ');
  return parts.length === 1 ? `<p class="what">${esc(content)}</p>`
    : `<ul class="what">${parts.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`;
}

function tickBtn(s) {
  const on = !!done()[s.id];
  return `<button type="button" class="tick" data-tick="${s.id}" aria-pressed="${on}"
    aria-label="${on ? 'Bỏ đánh dấu' : 'Đánh dấu đã học'}: ${esc(s.content)}">
    <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg></button>`;
}
const busyBtn = (id) => (busy()[id]
  ? `<button type="button" class="linkbtn" data-busy="${id}" data-val="0">Bỏ bận</button>`
  : `<button type="button" class="linkbtn" data-busy="${id}" data-val="1">Bận</button>`);

const promptBtn = (id) => `<button type="button" class="linkbtn" data-prompt="${id}">Prompt AI</button>`;

function sessionRow(day, slot, s, now) {
  const id = `${day}-${slot}`;
  const isBusy = !!busy()[id];
  const canBusy = isFuture(day, slot, now) && s?.type !== 'thi';
  const head = `<span class="slot">${SLOT_LABEL[slot]}${s && s.type !== 'thi' && !s.movedTo ? `<small>${hrs(s.hours)} giờ</small>` : ''}</span>`;
  if (!s) {
    return `<li class="row empty${isBusy ? ' busy' : ''}">${head}<span>${isBusy ? 'Bận' : 'Không có lịch'}${canBusy ? ` ${busyBtn(id)}` : ''}</span><span></span></li>`;
  }
  const subj = state.model.subjects[s.subjectId];
  if (s.type === 'thi') {
    return `<li class="row examrow${subj.confirmed ? '' : ' tentative'}">${head}
      <div><b>Thi ${esc(subj.name)}</b> ${examPill(subj)}
      <p class="facts">${examWhen(subj)}</p></div><span></span></li>`;
  }
  if (s.movedTo) {
    return `<li class="row moved">${head}<div>${chip(subj, TYPE[s.type])}${what(s.content)}
      <p class="facts">Đã dời sang ${shortSlot(s.movedTo)}</p></div><span></span></li>`;
  }
  const late = isLate(s, done(), now);
  const facts = [TYPE[s.type], late ? '<span class="late">trễ</span>' : '', isBusy ? '<b>bận, chưa xếp lại</b>' : ''].filter(Boolean).join(', ');
  return `<li class="row${done()[s.id] ? ' done' : ''}${isBusy ? ' busy' : ''}">${head}
    <div>${chip(subj, TYPE[s.type])}${what(s.content)}
      <p class="facts">${facts} ${promptBtn(id)}${canBusy ? ` ${busyBtn(id)}` : ''}</p></div>
    ${tickBtn(s)}</li>`;
}

// Bận cả ngày: chỉ những buổi chưa bắt đầu và không phải buổi thi.
function dayBusyBtn(day, now) {
  const ids = SLOTS.filter((sl) => isFuture(day, sl, now) && state.model.byDate[day]?.[sl]?.type !== 'thi').map((sl) => `${day}-${sl}`);
  if (!ids.length) return '';
  const all = ids.every((id) => busy()[id]);
  return `<button type="button" class="linkbtn" data-busyday="${ids.join(',')}" data-val="${all ? 0 : 1}">${all ? 'Bỏ bận cả ngày' : 'Bận cả ngày'}</button>`;
}

// Đường đến kỳ thi: mỗi ô một ngày, tô theo giờ đã học; ngày thi viền mực (đứt = dự kiến)
function runway(now) {
  const { model } = state;
  const examOn = Object.fromEntries(model.exams.map((e) => [e.session.date, e]));
  const cells = model.days.map((day) => {
    const ses = daySessions(model, day);
    const { plan: total, got } = hoursIn(ses, done());
    const late = ses.some((s) => isStudy(s) && isLate(s, done(), now));
    const e = examOn[day];
    const cls = ['day',
      total && got >= total ? 'full' : got > 0 ? 'part' : late ? 'missed' : '',
      e ? 'exam' : '', e && !e.subject.confirmed ? 'tentative' : '',
      day === state.today ? 'today' : '', state.view === 'today' && day === state.day ? 'sel' : ''].join(' ');
    const label = `${ddmm(day)}: ${hrs(got)} trên ${hrs(total)} giờ${e ? `, thi ${e.subject.short}${e.subject.confirmed ? '' : ' (dự kiến)'}` : ''}`;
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

// Những lý do nên sắp xếp lại: buổi trễ, buổi bận còn nội dung, lịch gốc vừa đổi.
function pending(now) {
  const late = state.model.sessions.filter((s) => isLate(s, done(), now)).length;
  const busyLeft = state.model.sessions.filter((s) => busy()[s.id] && tickable(s) && !done()[s.id] && slotStart(s) > now).length;
  const msgs = [];
  if (late) msgs.push(`Bạn trễ ${late} buổi. Sắp xếp lại lịch?`);
  if (busyLeft) msgs.push(`Có ${busyLeft} buổi bận chưa xếp lại.`);
  if (state.eff.needsRebase) msgs.push('Lịch đang lưu đã cũ. Sắp xếp lại để cập nhật?');
  return { late, msgs };
}
const nudge = (now) => {
  const { msgs } = pending(now);
  return msgs.length ? `<div class="notice nudge"><span>${msgs.join(' ')}</span><button type="button" class="ctl primary" data-replan>Sắp xếp lại lịch</button></div>` : '';
};

/* ---------- ba màn hình ---------- */
function viewToday(now) {
  const { model } = state;
  const day = state.day;
  const todays = daySessions(model, day);
  const t = hoursIn(todays, done());
  const wk = mondayOf(day);
  const w = hoursIn(model.sessions.filter((s) => s.date >= wk && s.date <= addDays(wk, 6)), done());
  const all = hoursIn(model.sessions, done());
  const { late } = pending(now);
  const left = todays.filter((s) => tickable(s) && !done()[s.id]).length;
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
    ${nudge(now)}
    <div class="grid">
      <section class="panel s9"><div class="phead"><h2>Các buổi trong ngày</h2><span class="meta">${hrs(t.plan)} giờ môn thi ${dayBusyBtn(day, now)}</span></div>
        <ul class="rows">${SLOTS.map((sl) => sessionRow(day, sl, model.byDate[day]?.[sl], now)).join('')}</ul></section>
      <section class="panel s3 wide-narrow"><div class="phead"><h2>Thi sắp tới</h2></div>
        <ul class="list soon">${next.slice(0, 5).map((e) => `<li><div class="top">${chip(e.subject)}<span class="big">${countdown(e.session.date)}</span></div>
          <span class="sub">${WD_SHORT[parse(e.session.date).getDay()]} ${ddmm(e.session.date)}, ${examWhen(e.subject)}${e.subject.confirmed ? '' : ', dự kiến'}</span></li>`).join('') || '<li class="muted">Đã thi xong.</li>'}</ul></section>
      <div class="panel tile s3"><span class="label">Trong ngày</span><span class="value">${hrs(t.got)}<small> / ${hrs(t.plan)} giờ</small></span><span class="cap">${todays.filter(isStudy).length} buổi môn thi</span></div>
      <div class="panel tile s3"><span class="label">Tuần này</span><span class="value">${hrs(w.got)}<small> / ${hrs(w.plan)} giờ</small></span><span class="cap">${ddmm(wk)} đến ${ddmm(addDays(wk, 6))}</span></div>
      <div class="panel tile s3"><span class="label">Cả đợt</span><span class="value">${pct}<small> %</small></span><span class="cap">${hrs(all.got)} trên ${hrs(all.plan)} giờ</span></div>
      <div class="panel tile s3"><span class="label">Buổi trễ</span><span class="value">${late}</span><span class="cap${late ? ' bad' : ''}">${late ? 'Sắp xếp lại để bù' : 'Đang đúng tiến độ'}</span></div>
    </div>${runway(now)}</div>`;
}

function viewWeek(now) {
  const { model } = state;
  const start = state.week;
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const inRange = (d) => d >= model.first && d <= model.last;
  const w = hoursIn(model.sessions.filter((s) => s.date >= start && s.date <= days[6]), done());
  const head = days.map((d) => `<th class="${d === state.today ? 'today' : ''}">${WD_SHORT[parse(d).getDay()]}<small>${ddmm(d)}</small></th>`).join('');
  const body = SLOTS.map((sl) => `<tr><td class="slot">${SLOT_LABEL[sl]}</td>${days.map((d) => {
    const td = d === state.today ? ' class="today"' : '';
    if (!inRange(d)) return `<td${td}></td>`;
    const s = model.byDate[d]?.[sl];
    if (busy()[`${d}-${sl}`] && !(s && s.type === 'thi')) return `<td${td}><button type="button" class="cell none busycell" data-goto="${d}">Bận</button></td>`;
    if (!s) return `<td${td}><span class="cell none">Trống</span></td>`;
    const subj = model.subjects[s.subjectId];
    if (s.type === 'thi') {
      return `<td${td}><button type="button" class="cell examcell${subj.confirmed ? '' : ' tentative'}" data-goto="${d}">
        <b>Thi ${esc(subj.short)}</b><span class="x">${examWhen(subj)}${subj.confirmed ? '' : ', dự kiến'}</span></button></td>`;
    }
    const isDone = done()[s.id];
    const late = isLate(s, done(), now);
    const mark = s.movedTo ? '<span class="ok">Đã dời</span>' : isDone ? '<span class="ok">Xong</span>' : late ? '<span class="ok late">Trễ</span>' : '';
    return `<td${td}><button type="button" class="cell${isDone || s.movedTo ? ' done' : ''}" data-goto="${d}" aria-label="Mở ngày ${ddmm(d)}">
      ${chip(subj, TYPE[s.type])}${mark}<span class="x">${esc(s.content)}</span></button></td>`;
  }).join('')}</tr>`).join('');
  const phone = days.filter(inRange).map((d) => `<section class="panel"><div class="phead"><h2>${longDate(d)}</h2>
      <span class="meta">${d === state.today ? 'hôm nay ' : ''}${dayBusyBtn(d, now)}</span></div>
      <ul class="rows">${SLOTS.map((sl) => sessionRow(d, sl, model.byDate[d]?.[sl], now)).join('')}</ul></section>`).join('');
  return `<div class="col">
    <div class="titlerow"><div><h1>Tuần ${ddmm(start)} đến ${ddmm(days[6])}</h1><p class="lede">Đã học <b>${hrs(w.got)} trên ${hrs(w.plan)} giờ</b> môn thi trong tuần.</p></div>
      <div class="controls">
        <button type="button" class="ctl" data-week="-1" aria-label="Tuần trước" ${start <= model.first ? 'disabled' : ''}>‹</button>
        <button type="button" class="ctl" data-week="0" ${start === mondayOf(state.today) ? 'disabled' : ''}>Tuần này</button>
        <button type="button" class="ctl" data-week="1" aria-label="Tuần sau" ${days[6] >= model.last ? 'disabled' : ''}>›</button>
      </div></div>
    ${nudge(now)}
    <div class="grid"><section class="panel s12 weekpanel"><table class="tt"><thead><tr><th class="slot"></th>${head}</tr></thead><tbody>${body}</tbody></table>
      <div class="wlist">${phone}</div></section></div>${runway(now)}</div>`;
}

function viewOverview(now) {
  const { model } = state;
  const late = model.sessions.filter((s) => isLate(s, done(), now));
  const exams = model.exams.map((e) => `<tr>
      <td><i class="mk${e.subject.confirmed ? '' : ' tentative'}" aria-hidden="true"></i><b>${esc(e.subject.name)}</b>
        <span class="sub muted">${WD_SHORT[parse(e.session.date).getDay()]} ${ddmm(e.session.date)}, ${examWhen(e.subject)}</span></td>
      <td class="num"><span class="big">${countdown(e.session.date)}</span><span class="sub">${examPill(e.subject)}</span></td></tr>`).join('');
  const prog = model.exams.filter((e) => e.subject.targetHours > 0).map((e) => { // môn không ôn (Tiếng Pháp) chỉ hiện ở lịch thi
    const p = hoursIn(model.sessions.filter((s) => s.subjectId === e.subject.id), done());
    const pct = p.plan ? Math.round((p.got / p.plan) * 100) : 0;
    return `<li><div class="top"><span>${chip(e.subject)} <span class="muted">${esc(e.subject.name)}</span></span>
      <span class="num">${hrs(p.got)} / ${hrs(p.plan)} giờ</span></div>
      <div class="track" role="img" aria-label="${pct}%"><i style="width:${pct}%"></i></div></li>`;
  }).join('');
  const lateRows = late.length
    ? `<ul class="rows">${late.map((s) => {
      const subj = model.subjects[s.subjectId];
      return `<li class="row"><span class="slot">${WD_SHORT[parse(s.date).getDay()]} ${ddmm(s.date)}<small>${SLOT_LABEL[s.slot]}</small></span>
        <div>${chip(subj, TYPE[s.type])}${what(s.content)}</div>${tickBtn(s)}</li>`;
    }).join('')}</ul>`
    : '<p class="muted">Chưa có buổi nào trễ. Buổi nào qua giờ kết thúc mà chưa tick sẽ hiện ở đây.</p>';
  const all = hoursIn(model.sessions, done());
  const source = state.eff.source === 'plan' ? 'Đang theo lịch đã sắp xếp lại.' : 'Đang theo lịch gốc.';
  return `<div class="col">
    <div class="titlerow"><div><h1>Tổng quan</h1><p class="lede">Đã học <b>${hrs(all.got)} trên ${hrs(all.plan)} giờ</b>. ${late.length ? `<span class="late">${late.length} buổi trễ</span> cần bù.` : 'Không có buổi trễ.'} ${source}</p></div>
      <div class="controls">
        ${state.doc.plan ? '<button type="button" class="ctl" data-undo>Khôi phục lịch trước</button>' : ''}
        <button type="button" class="ctl primary" data-replan>Sắp xếp lại lịch</button>
      </div></div>
    ${nudge(now)}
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

/* ---------- xem trước khi sắp xếp lại ---------- */
function previewHtml(p) {
  const name = (id) => esc(state.model.subjects[id]?.short ?? id);
  if (!p.changed) {
    return `<h2>Không có gì cần sắp xếp lại</h2><p class="lede">Không có buổi trễ, buổi bận hay thay đổi lịch gốc nào.</p>
      <div class="controls end"><button type="button" class="ctl" data-cancel>Đóng</button></div>`;
  }
  const r = p.report;
  const block = (title, items) => (items.length ? `<h3>${title}</h3><ul class="plist">${items.map((x) => `<li>${x}</li>`).join('')}</ul>` : '');
  return `<h2>Xem trước lịch mới</h2>
    ${r.infeasible.length ? `<p class="notice bad">Không xếp kịp: ${r.infeasible.map((x) => `${name(x.subjectId)} thiếu ${hrs(x.missingHours)} giờ`).join(', ')}. Bạn vẫn có thể áp dụng phần đã xếp được.</p>` : ''}
    ${block(`Dời ${r.moved.length} buổi`, r.moved.map((m) => `${name(m.subjectId)}: ${shortSlot(m.fromId)} sang ${shortSlot(m.toId)}`))}
    ${block('Dùng buổi dự phòng', [...r.usedBuffers].sort().map(shortSlot))}
    ${block('Ngày học quá 9 giờ', r.overtimeDays.map((d) => `${WD_SHORT[parse(d.date).getDay()]} ${ddmm(d.date)}: ${hrs(d.hours)} giờ`))}
    ${block('Cắt bớt giờ (phần ôn, luyện đề trước)', r.cuts.map((c) => `${name(c.subjectId)}: ${hrs(c.hours)} giờ`))}
    ${block('Bỏ buổi ôn trước thi vì bận', r.droppedFixed.map(shortSlot))}
    <div class="controls end"><button type="button" class="ctl" data-cancel>Hủy</button><button type="button" class="ctl primary" data-apply>Áp dụng</button></div>`;
}

function openPreview() {
  const now = nowStr();
  const current = state.eff.needsRebase ? rebaseCurrent(state.base.sessions, state.eff.sessions, done()) : state.eff.sessions;
  const r = plan(state.course, { now, done: done(), busy: busy(), current });
  const changed = state.eff.needsRebase || JSON.stringify(r.sessions) !== JSON.stringify(state.eff.sessions);
  state.preview = { ...r, changed, now };
  showDialog('Xem trước lịch mới', previewHtml(state.preview));
}

function showDialog(label, html) {
  const dlg = document.getElementById('dlg');
  dlg.setAttribute('aria-label', label);
  dlg.innerHTML = html;
  if (!dlg.open) dlg.showModal();
}

/* ---------- prompt AI cho một buổi ---------- */
function openPrompt(id) {
  const { sessions } = state.eff;
  const session = sessions.find((s) => s.id === id);
  const now = nowStr();
  const p = buildPrompt({ session, sessions, course: state.course, data: state.prompts, base: state.base.sessions, now, done: done(), late: sessions.filter((s) => isLate(s, done(), now)) });
  const files = (title, xs) => (xs.length ? `<h3>${title}</h3><ul class="plist">${xs.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : '');
  showDialog('Prompt AI', `<h2>Prompt AI, ${shortSlot(id)}</h2>
    <p class="muted">Dán phiếu cuối buổi trước vào ô bên dưới nếu có, sao chép rồi gửi cho AI trong Project của môn.</p>
    ${files('Gửi ảnh từng trang vào chat', p.scan)}${files('Đính kèm thêm file của môn khác', p.attach)}
    <textarea id="prompt" class="prompt" aria-label="Nội dung prompt, sửa được" spellcheck="false">${esc(p.text)}</textarea>
    <p class="muted" id="copied" role="status"></p>
    <div class="controls end"><button type="button" class="ctl" data-cancel>Đóng</button><button type="button" class="ctl primary" data-copy autofocus>Sao chép</button></div>`);
}

async function copyPrompt(btn) {
  const box = document.getElementById('prompt');
  const status = document.getElementById('copied');
  try {
    await navigator.clipboard.writeText(box.value);
    btn.textContent = 'Đã sao chép';
    status.textContent = '';
  } catch { // trình duyệt chặn: bôi đen sẵn để người dùng tự sao chép
    btn.textContent = 'Sao chép';
    box.focus();
    box.select();
    status.textContent = 'Trình duyệt chặn sao chép. Chữ đã được bôi đen, nhấn Ctrl+C (trên điện thoại chọn Sao chép).';
  }
}

const VIEWS = { today: viewToday, week: viewWeek, overview: viewOverview };

function render() {
  const now = nowStr();
  document.getElementById('app').innerHTML = VIEWS[state.view](now);
  for (const b of document.querySelectorAll('.tabs button')) {
    if (b.dataset.view === state.view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const sync = document.getElementById('sync');
  sync.textContent = state.writeError ?? state.sync;
  sync.classList.toggle('error', !!state.writeError || state.syncError);
}

/* ---------- đồng bộ Firestore ---------- */
async function connect(key) {
  const [{ initializeApp }, fs] = await Promise.all([import(`${SDK}firebase-app.js`), import(`${SDK}firebase-firestore.js`)]);
  const ref = fs.doc(fs.getFirestore(initializeApp(firebaseConfig)), 'progress', key);
  fs.onSnapshot(ref, { includeMetadataChanges: true }, (snap) => {
    state.doc = snap.data() ?? {};
    state.sync = snap.metadata.hasPendingWrites ? 'Đang lưu…' : 'Đã đồng bộ';
    state.syncError = false;
    refresh();
    render();
  }, (err) => { state.sync = `Không đọc được tiến độ (${err.code})`; state.syncError = true; render(); });
  return (data) => fs.setDoc(ref, data, { merge: true });
}

// Lỗi ghi giữ riêng: lệnh ghi bị từ chối làm Firestore hoàn tác và bắn onSnapshot "đã đồng bộ" ngay sau,
// nên không được để snapshot xóa lỗi. Chỉ một lần ghi thành công mới xóa.
function save(data) {
  if (!state.update) return Promise.resolve(); // chưa kết nối xong: bỏ qua thay vì lỗi
  return state.update(data).then(() => { state.writeError = null; render(); }, (err) => {
    state.writeError = err.code === 'permission-denied'
      ? 'Chưa lưu được: Firebase đang chạy rules cũ. Dán firestore.rules mới vào Firebase Console rồi bấm Publish.'
      : `Không lưu được (${err.code})`;
    render();
  });
}

/* ---------- sự kiện ---------- */
document.addEventListener('click', (ev) => {
  const t = ev.target.closest('button');
  if (!t || !state.model) return;
  const dlg = document.getElementById('dlg');
  if (t.dataset.view) {
    state.view = t.dataset.view;
    try { localStorage.setItem('view', state.view); } catch { /* chế độ riêng tư */ }
  } else if (t.dataset.tick) {
    save({ done: { [t.dataset.tick]: !done()[t.dataset.tick] } });
    return; // onSnapshot vẽ lại ngay với thay đổi cục bộ
  } else if (t.dataset.busy) {
    save({ busy: { [t.dataset.busy]: t.dataset.val === '1' } });
    return;
  } else if (t.dataset.busyday) {
    save({ busy: Object.fromEntries(t.dataset.busyday.split(',').map((id) => [id, t.dataset.val === '1'])) });
    return;
  } else if (t.dataset.prompt) {
    openPrompt(t.dataset.prompt);
    return;
  } else if ('copy' in t.dataset) {
    copyPrompt(t);
    return;
  } else if ('replan' in t.dataset) {
    openPreview();
    return;
  } else if ('cancel' in t.dataset) {
    dlg.close();
    return;
  } else if ('apply' in t.dataset) {
    const p = state.preview;
    dlg.close();
    save(applyPlan(state.doc, { version: state.base.version, sessions: p.sessions, report: p.report, appliedAt: p.now }));
    return;
  } else if ('undo' in t.dataset) {
    save(undoPlan(state.doc));
    return;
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
  const app = document.getElementById('app');
  if (!KEY) {
    app.innerHTML = '<div class="col"><h1 class="greet">Ôn thi 20261</h1><p class="lede">Mở bằng link có khóa của bạn.</p></div>';
    document.getElementById('sync').textContent = '';
    return;
  }
  const [base, course] = await Promise.all(['schedule.json', 'course.json'].map((f) => fetch(f, { cache: 'no-cache' }).then((r) => r.json())));
  state.base = base;
  state.course = course;
  // Thiếu file này thì prompt vẫn ghép được từ lịch, chỉ mất phần file và trang.
  fetch('prompts.json', { cache: 'no-cache' }).then((r) => r.json()).then((p) => { state.prompts = p; }, () => {});
  refresh();
  const { first, last } = state.model;
  state.day = state.today < first ? first : state.today > last ? last : state.today;
  state.week = mondayOf(state.day);
  render();
  try {
    state.update = await connect(KEY);
  } catch (err) {
    state.sync = `Không kết nối được (${err.message})`;
    state.syncError = true;
    render();
  }
  setInterval(render, 60_000); // cập nhật trạng thái trễ theo giờ
})();
