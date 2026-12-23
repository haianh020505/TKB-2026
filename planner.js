// Thuật toán xếp lịch ôn thi. Module thuần (không I/O): chạy được trong trình duyệt lẫn Node.
// Đơn vị xếp là "buổi" (sáng/chiều/tối); mỗi buổi gán trọn cho một môn.

const EPS = 1e-9;
const TYPE_RANK = { 'hoc-moi': 0, on: 1, 'luyen-de': 2 };

/* ---------- ngày: chuỗi ISO YYYY-MM-DD, tính theo UTC để không lệch múi giờ ---------- */
const utc = (s) => new Date(`${s}T00:00:00Z`);
export const addDays = (s, n) => { const d = utc(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (s) => (utc(s).getUTCDay() + 6) % 7; // 0 = thứ hai
const mondayOf = (s) => addDays(s, -weekday(s));
export function dayRange(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export const endOf = (course) => course.subjects.map((s) => s.examDate).sort().at(-1);
// Lịch dự kiến (± 1 ngày): học xong trước ngày thi dự kiến 1 ngày, lỡ thi sớm hơn vẫn kịp.
const deadlineOf = (s) => (s.confirmed ? s.examDate : addDays(s.examDate, -1));
const sum = (xs) => xs.reduce((a, x) => a + x, 0);

/* ---------- khung buổi ---------- */
// role: study | forced (buổi sau giờ thi → môn thi kế tiếp) | fixed (ôn cố định trước thi) | exam | buffer
export function buildSlots(course) {
  const SL = course.slots;
  const idx = (sl) => SL.indexOf(sl);
  const examAt = new Map(course.subjects.map((s) => [`${s.examDate}-${s.examSlot}`, s.id]));
  const examDays = new Map(course.subjects.map((s) => [s.examDate, s]));
  const order = [...course.subjects].sort((a, b) => a.examDate.localeCompare(b.examDate) || idx(a.examSlot) - idx(b.examSlot));
  const nextAfter = new Map(order.map((s, i) => [s.id, order[i + 1]?.id ?? null]));
  const fixed = new Map();
  for (const s of course.subjects) {
    for (const [slot, type, content, hours] of s.fixedReview) fixed.set(`${s.examDate}-${slot}`, { subjectId: s.id, type, content, hours });
  }
  const out = [];
  for (const date of dayRange(course.start, endOf(course))) {
    for (const slot of SL) {
      const id = `${date}-${slot}`;
      const base = { id, date, slot };
      const examDay = examDays.get(date);
      if (examAt.has(id)) out.push({ ...base, role: 'exam', extra: examAt.get(id) });
      else if (fixed.has(id)) out.push({ ...base, role: 'fixed', extra: fixed.get(id) });
      else if (examDay && idx(slot) > idx(examDay.examSlot)) {
        const nxt = nextAfter.get(examDay.id);
        if (nxt) out.push({ ...base, role: 'forced', extra: nxt });
      } else if (slot !== 'toi') out.push({ ...base, role: 'study', extra: null });
      else out.push({ ...base, role: course.eveningOverride[date] ?? (weekday(date) === 6 ? 'buffer' : 'study'), extra: null });
    }
  }
  return out;
}

/* ---------- chọn số buổi và gán buổi ---------- */
// Mọi cặp (a buổi ngày, b buổi tối) với h ≤ a·cap.sang + b·cap.toi ≤ h + maxOver.
function splitUnits(h, cap, maxOver) {
  const out = [];
  for (let b = 0; b <= Math.floor((h + maxOver) / cap.toi); b++) {
    for (let a = 0; a <= Math.floor((h + maxOver) / cap.sang); a++) {
      const t = cap.sang * a + cap.toi * b;
      if (h - EPS <= t && t <= h + maxOver + EPS) out.push([a, b]);
    }
  }
  return out;
}

// Việc đơn vị có ngày bắt đầu + hạn chót trên một dãy buổi: EDF là tối ưu → kiểm tra khả thi chính xác.
function edfOk(units, idxs, slots, deadline, start) {
  const u = { ...units };
  const ids = Object.keys(u);
  for (const i of idxs) {
    const d = slots[i].date;
    let pick = null;
    for (const s of ids) {
      if (u[s] > 0 && start[s] <= d && d < deadline[s] && (pick === null || deadline[s] < deadline[pick])) pick = s;
    }
    if (pick !== null) u[pick]--;
    if (ids.some((s) => u[s] > 0 && d >= deadline[s])) return false;
  }
  return ids.every((s) => u[s] === 0);
}

function* product(lists, i = 0, acc = []) {
  if (i === lists.length) { yield acc; return; }
  for (const x of lists[i]) yield* product(lists, i + 1, [...acc, x]);
}

const lexLess = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };

function assignSlots(course, slots) {
  const { cap, maxOver } = course;
  const subj = course.subjects;
  const ids = subj.map((s) => s.id);
  const studyIdx = slots.flatMap((s, i) => (s.role === 'study' || s.role === 'forced' ? [i] : []));
  const dayIdx = studyIdx.filter((i) => slots[i].slot !== 'toi');
  const eveIdx = studyIdx.filter((i) => slots[i].slot === 'toi');
  const deadline = Object.fromEntries(subj.map((s) => [s.id, deadlineOf(s)]));
  const start = Object.fromEntries(subj.map((s) => [s.id, s.start]));
  const free = Object.fromEntries(subj.map((s) => [s.id, s.targetHours - sum(s.fixedReview.map((x) => x[3]))]));
  for (const s of subj) {
    if (s.chunks.some((c) => c[1].includes(';'))) throw new Error(`${s.id}: tên hạng mục không được chứa ";" (dấu nối nội dung)`);
    if (Math.abs(sum(s.chunks.map((c) => c[2])) - free[s.id]) > EPS) throw new Error(`${s.id}: tổng giờ hạng mục ≠ targetHours − giờ ôn cố định`);
  }
  const pref = subj.find((s) => s.prefersEvening)?.id;

  // 1) Số buổi ngày (a) / tối (b) cho từng môn: khả thi, ít giờ dư nhất, ưu tiên môn thích buổi tối.
  let best = null;
  for (const combo of product(ids.map((id) => splitUnits(free[id], cap, maxOver)))) {
    const a = Object.fromEntries(ids.map((id, k) => [id, combo[k][0]]));
    const b = Object.fromEntries(ids.map((id, k) => [id, combo[k][1]]));
    if (sum(Object.values(a)) > dayIdx.length || sum(Object.values(b)) > eveIdx.length) continue;
    if (!(edfOk(a, dayIdx, slots, deadline, start) && edfOk(b, eveIdx, slots, deadline, start))) continue;
    const over = sum(ids.map((x) => cap.sang * a[x] + cap.toi * b[x] - free[x]));
    const key = [over, -(pref ? b[pref] : 0), sum(Object.values(b))];
    if (best === null || lexLess(key, best.key)) best = { key, a, b };
  }
  if (best === null) return null;
  const units = { day: best.a, eve: best.b };
  // Giờ dư để chia khớp buổi → cộng vào hạng mục cuối (luyện đề).
  const chunks = Object.fromEntries(subj.map((s) => {
    const cs = s.chunks.map((c) => [...c]);
    const over = cap.sang * best.a[s.id] + cap.toi * best.b[s.id] - free[s.id];
    if (over > EPS) cs[cs.length - 1][2] += over;
    return [s.id, cs];
  }));

  // 2) Gán từng buổi: rải đều theo cửa sổ học của mỗi môn, luôn giữ phần còn lại khả thi (EDF).
  const win = Object.fromEntries(ids.map((id) => [id, studyIdx.filter((i) => start[id] <= slots[i].date && slots[i].date < deadline[id])]));
  const winCap = Object.fromEntries(ids.map((id) => [id, sum(win[id].map((i) => cap[slots[i].slot]))]));
  const alloc = Object.fromEntries(ids.map((id) => [id, 0]));
  const assign = new Map();
  for (const i of studyIdx) {
    const { date: d, slot, role, extra } = slots[i];
    const res = slot === 'toi' ? 'eve' : 'day';
    const rest = (res === 'eve' ? eveIdx : dayIdx).filter((j) => j > i);
    const u = units[res];
    const cands = ids.filter((s) => u[s] > 0 && start[s] <= d && d < deadline[s]);
    const usedToday = new Set([...assign].filter(([j]) => slots[j].date === d).map(([, s]) => s));
    const score = Object.fromEntries(cands.map((sid) => {
      const done = sum(win[sid].filter((j) => j <= i).map((j) => cap[slots[j].slot]));
      let sc = (free[sid] * done) / winCap[sid] - alloc[sid]; // thiếu so với nhịp đều
      if (usedToday.has(sid)) sc -= 2.0;
      if (sid === pref && slot === 'toi') sc += 1.0; // học thuộc hợp buổi tối ngắn
      if (role === 'forced' && sid === extra) sc += 10; // buổi sau giờ thi → môn thi kế tiếp
      return [sid, sc];
    }));
    const ranked = [...cands].sort((x, y) => (score[y] - score[x]) || (deadline[x] < deadline[y] ? -1 : deadline[x] > deadline[y] ? 1 : 0));
    const chosen = ranked.find((sid) => edfOk({ ...u, [sid]: u[sid] - 1 }, rest, slots, deadline, start));
    if (chosen) {
      u[chosen]--;
      alloc[chosen] += cap[slot];
      assign.set(i, chosen);
    }
  }
  return { assign, chunks };
}

/* ---------- nội dung từng buổi ---------- */
// '; ' là dấu nối các hạng mục trong một buổi (web tách thành danh sách) → câu chữ khác không được chứa nó.
const bufferText = (upcoming) => `Dự phòng: bù buổi trễ trong tuần, nếu không trễ thì luyện đề thêm (${upcoming[0]?.short ?? ''})`;
const fmtG = (x) => String(Number(x.toPrecision(6))); // như %g của Python

function take(q, hours) {
  const pieces = [];
  while (hours > EPS && q.items.length) {
    const [type, content, h, from] = q.items[0]; // from: ID buổi trễ mà hạng mục này được dời từ đó (nếu có)
    const use = Math.min(h, hours);
    pieces.push([type, content + (q.started.has(content) ? ' (tiếp)' : ''), use, from]);
    hours -= use;
    if (use >= h - EPS) q.items.shift();
    else { q.items[0] = [type, content, h - use, from]; q.started.add(content); }
  }
  return pieces;
}

function buildSessions(course, slots, assign, chunks) {
  const subj = new Map(course.subjects.map((s) => [s.id, s]));
  const queues = Object.fromEntries(course.subjects.map((s) => [s.id, { items: chunks[s.id].map((c) => [...c]), started: new Set() }]));
  const sessions = [];
  slots.forEach(({ id, date, slot, role, extra }, i) => {
    const base = { id, date, slot };
    if (role === 'exam') {
      const s = subj.get(extra);
      sessions.push({ ...base, subjectId: extra, hours: 0, type: 'thi',
        content: `THI CUỐI KỲ ${s.code} – ${s.examShift} (${s.examTime})${s.confirmed ? '' : ' [ngày giả định]'}` });
    } else if (role === 'fixed') {
      sessions.push({ ...base, subjectId: extra.subjectId, hours: extra.hours, type: extra.type, content: extra.content });
    } else if (role === 'study' || role === 'forced') {
      if (!assign.has(i)) return;
      const sid = assign.get(i);
      const h = Math.min(course.cap[slot], sum(queues[sid].items.map((c) => c[2])));
      const pieces = take(queues[sid], h);
      const byType = new Map();
      for (const [t, , ph] of pieces) byType.set(t, (byType.get(t) ?? 0) + ph);
      let type = null;
      for (const [t, v] of byType) {
        if (type === null || v > byType.get(type) || (v === byType.get(type) && TYPE_RANK[t] < TYPE_RANK[type])) type = t;
      }
      const content = pieces.map(([, c, ph]) => (pieces.length === 1 ? c : `${c} (${fmtG(ph)}h)`)).join('; ');
      sessions.push({ ...base, subjectId: sid, hours: Math.round(h * 100) / 100, type, content });
    } else if (role === 'buffer') {
      const upcoming = course.subjects.filter((s) => s.examDate > date).sort((a, b) => a.examDate.localeCompare(b.examDate));
      sessions.push({ ...base, subjectId: null, hours: 2.0, type: 'buffer',
        content: bufferText(upcoming) });
    }
  });
  return sessions;
}

// Ngược với cách ghép nội dung ở trên: buổi → [{name, hours}]. Lịch xếp lại lưu trước 23/12/2026
// có nhãn giờ lồng nhau, không tách được → null.
const HOURS_LABEL = / \((\d+(?:\.\d+)?)h\)/;
export function splitParts(session) {
  const raw = session.content.split('; ');
  const parts = raw.map((p) => {
    const m = p.match(new RegExp(`${HOURS_LABEL.source}$`));
    return { name: (m ? p.slice(0, m.index) : p).replace(/ \(tiếp\)$/, ''), hours: m ? Number(m[1]) : raw.length === 1 ? session.hours : NaN };
  });
  const ok = Math.abs(sum(parts.map((p) => p.hours)) - session.hours) <= 0.01 && !parts.some((p) => HOURS_LABEL.test(p.name));
  return ok ? parts : null;
}

/* ---------- xếp lại theo trễ / bận / giờ hiện tại ---------- */
export const SLOT_TIME = { sang: ['08:00', '12:00'], chieu: ['13:30', '17:30'], toi: ['19:30', '22:30'] };
export const OVERTIME_CAP = { sang: 4, chieu: 4, toi: 3 }; // trần 11h/ngày
export const CUT_ORDER = ['khdl', 'android', 'web', 'ktct', 'ppd', 'hoc-may', 'ttkh'];
export const CUT_FLOOR = 0.7;
const STEP = 0.5;
export const slotStart = (s) => `${s.date}T${SLOT_TIME[s.slot][0]}`;
export const slotEnd = (s) => `${s.date}T${SLOT_TIME[s.slot][1]}`;
const isStudy = (s) => !!s.subjectId && s.type in TYPE_RANK;
const slotKey = (course, s) => `${s.date}-${course.slots.indexOf(s.slot)}`;

// EDF theo giờ, mỗi buổi gán trọn một môn (phần dư bỏ phí): giờ còn thiếu của từng môn khi tới hạn.
function missingHours(rem, caps, deadline) {
  const r = { ...rem };
  const ids = Object.keys(r);
  for (const c of caps) {
    let pick = null;
    for (const s of ids) if (r[s] > EPS && c.date < deadline[s] && (pick === null || deadline[s] < deadline[pick])) pick = s;
    if (pick !== null) r[pick] -= Math.min(c.cap, r[pick]);
  }
  return ids.filter((s) => r[s] > EPS).map((s) => ({ subjectId: s, missingHours: Math.round(r[s] * 100) / 100 }));
}
const totalMissing = (m) => sum(m.map((x) => x.missingHours));

function replan(course, { now, done = {}, busy = {}, current }) {
  const report = { moved: [], usedBuffers: [], overtimeDays: [], cuts: [], infeasible: [], droppedFixed: [] };
  const subj = new Map(course.subjects.map((s) => [s.id, s]));
  const ids = course.subjects.map((s) => s.id);
  const deadline = Object.fromEntries(course.subjects.map((s) => [s.id, deadlineOf(s)]));
  const fixedIds = new Set(course.subjects.flatMap((s) => s.fixedReview.map((x) => `${s.examDate}-${x[0]}`)));
  const future = (s) => slotStart(s) > now;
  const typeOf = new Map(course.subjects.flatMap((s) => s.chunks.map((c) => [`${s.id}|${c[1]}`, c[0]])));
  // Buổi → các hạng mục riêng cho hàng chờ; from: ID buổi trễ (null nếu là buổi tương lai).
  const toItems = (s, from) => (splitParts(s) ?? [{ name: s.content.replace(/ \(tiếp\)$/, ''), hours: s.hours }])
    .map((p) => [typeOf.get(`${s.subjectId}|${p.name}`) ?? s.type, p.name, p.hours, from]);

  // 1) Phân loại lịch hiện hành: giữ / trễ (đưa lại hàng chờ) / tương lai (đưa vào hàng chờ).
  const kept = [];
  const late = [];
  const items = Object.fromEntries(ids.map((id) => [id, []]));
  for (const s of current) {
    if (done[s.id] || s.movedTo || !isStudy(s) || fixedIds.has(s.id)) { if (!future(s) || done[s.id]) kept.push(s); continue; }
    if (future(s)) { items[s.subjectId].push(...toItems(s, null)); continue; }
    if (slotEnd(s) <= now && deadline[s.subjectId] > now.slice(0, 10)) late.push(s); else kept.push(s); // đang học, hoặc môn đã thi
  }
  for (const s of [...late].reverse()) items[s.subjectId].unshift(...toItems(s, s.id));
  // Phần học dở nằm liền nhau thành một hạng mục; giữ riêng nếu phần sau là của một buổi trễ khác (cần movedTo).
  for (const id of ids) {
    items[id] = items[id].reduce((acc, x) => {
      const prev = acc.at(-1);
      if (prev && prev[1] === x[1] && (!x[3] || x[3] === prev[3])) prev[2] += x[2]; else acc.push(x);
      return acc;
    }, []);
  }
  const dirty = late.length || current.some((s) => busy[s.id] && future(s) && !done[s.id] && s.type !== 'thi');
  if (!dirty) return { sessions: current, report };

  // 2) Sức chứa tương lai: buổi học không bận; buffer để dành cho bước leo thang.
  const keptIds = new Set(kept.map((s) => s.id));
  const slots = buildSlots(course).filter((sl) => future(sl) && !keptIds.has(sl.id));
  const caps = [];
  const buffers = [];
  for (const sl of slots) {
    if (busy[sl.id] && sl.role !== 'exam') { if (sl.role === 'fixed') report.droppedFixed.push(sl.id); continue; }
    if (sl.role === 'study' || sl.role === 'forced') caps.push({ ...sl, cap: course.cap[sl.slot] });
    else if (sl.role === 'buffer') buffers.push(sl);
  }
  const rem = Object.fromEntries(ids.map((id) => [id, sum(items[id].map((x) => x[2]))]));
  const fixedLeft = (id) => sum(slots.filter((sl) => sl.role === 'fixed' && sl.extra.subjectId === id && !busy[sl.id]).map((sl) => sl.extra.hours));
  const keptHours = (id) => sum(kept.filter((s) => s.subjectId === id && s.type !== 'thi').map((s) => s.hours));
  const order = (a, b) => slotKey(course, a).localeCompare(slotKey(course, b));
  let miss = missingHours(rem, caps, deadline);
  const firstFail = () => miss.map((m) => deadline[m.subjectId]).sort()[0];

  // 3) Leo thang: buffer → tăng ca từng ngày (lùi từ sát hạn) → cắt giờ theo CUT_ORDER, sàn 70%.
  while (miss.length) {
    const D = firstFail();
    const b = buffers.filter((x) => x.date < D && !report.usedBuffers.includes(x.id)).sort(order).at(-1);
    if (!b) break;
    report.usedBuffers.push(b.id);
    caps.push({ ...b, role: 'study', cap: course.cap.toi });
    caps.sort(order);
    miss = missingHours(rem, caps, deadline);
  }
  const otDays = new Set();
  while (miss.length) {
    const D = firstFail();
    const day = [...new Set(caps.filter((c) => c.date < D && !otDays.has(c.date)).map((c) => c.date))].sort().at(-1);
    if (!day) break;
    otDays.add(day);
    for (const c of caps) if (c.date === day) c.cap = OVERTIME_CAP[c.slot];
    miss = missingHours(rem, caps, deadline);
  }
  // Tỉa: bỏ tăng ca ở những ngày mà bỏ đi cũng không thiếu thêm giờ (mỗi ngày leo thang thêm vào có thể thừa).
  for (const day of [...otDays].sort()) {
    const dayCaps = caps.filter((c) => c.date === day);
    for (const c of dayCaps) c.cap = course.cap[c.slot];
    const m = missingHours(rem, caps, deadline);
    if (totalMissing(m) <= totalMissing(miss) + EPS) { otDays.delete(day); miss = m; } else for (const c of dayCaps) c.cap = OVERTIME_CAP[c.slot];
  }
  const cutBy = {};
  while (miss.length) {
    const D = firstFail();
    const sid = CUT_ORDER.find((id) => subj.has(id) && deadline[id] <= D && rem[id] > EPS
      && keptHours(id) + fixedLeft(id) + rem[id] - STEP >= CUT_FLOOR * subj.get(id).targetHours - EPS);
    if (!sid) break;
    const q = items[sid];
    let k = q.findLastIndex((x) => x[0] !== 'hoc-moi' && x[2] > EPS);
    if (k < 0) k = q.findLastIndex((x) => x[2] > EPS);
    q[k][2] -= STEP;
    if (q[k][2] <= EPS) q.splice(k, 1);
    rem[sid] -= STEP;
    cutBy[sid] = (cutBy[sid] ?? 0) + STEP;
    miss = missingHours(rem, caps, deadline);
  }
  report.cuts = Object.entries(cutBy).map(([subjectId, hours]) => ({ subjectId, hours }));
  report.infeasible = miss;

  // 4) Gán buổi: rải đều trong cửa sổ của từng môn, không làm phần còn lại thiếu thêm.
  const win = Object.fromEntries(ids.map((id) => [id, caps.filter((c) => c.date < deadline[id])]));
  const winCap = Object.fromEntries(ids.map((id) => [id, sum(win[id].map((c) => c.cap))]));
  const left = { ...rem };
  const alloc = Object.fromEntries(ids.map((id) => [id, 0]));
  const assign = new Map();
  caps.forEach((c, k) => {
    const cands = ids.filter((s) => left[s] > EPS && c.date < deadline[s]);
    if (!cands.length) return;
    const rest = caps.slice(k + 1);
    const baseline = totalMissing(missingHours(left, caps.slice(k), deadline));
    const usedToday = new Set([...assign].filter(([x]) => x.date === c.date).map(([, s]) => s));
    const score = Object.fromEntries(cands.map((sid) => {
      const seen = sum(win[sid].filter((x) => order(x, c) <= 0).map((x) => x.cap));
      let sc = (rem[sid] * seen) / winCap[sid] - alloc[sid];
      if (usedToday.has(sid)) sc -= 2.0;
      if (subj.get(sid).prefersEvening && c.slot === 'toi') sc += 1.0;
      if (c.role === 'forced' && sid === c.extra) sc += 10;
      return [sid, sc];
    }));
    const ranked = [...cands].sort((x, y) => (score[y] - score[x]) || (deadline[x] < deadline[y] ? -1 : deadline[x] > deadline[y] ? 1 : 0));
    const chosen = ranked.find((sid) => {
      const trial = { ...left, [sid]: left[sid] - Math.min(c.cap, left[sid]) };
      return totalMissing(missingHours(trial, rest, deadline)) <= baseline + EPS;
    }) ?? ranked[0];
    const h = Math.min(c.cap, left[chosen]);
    left[chosen] -= h;
    alloc[chosen] += h;
    assign.set(c, chosen);
  });

  // 5) Dựng buổi tương lai; buổi trễ ghi movedTo vào nơi nội dung của nó được học lại.
  const queues = Object.fromEntries(ids.map((id) => [id, { items: items[id], started: new Set() }]));
  const capById = new Map([...assign].map(([c, sid]) => [c.id, { c, sid }]));
  const movedTo = {};
  const out = [];
  for (const sl of slots) {
    const base = { id: sl.id, date: sl.date, slot: sl.slot };
    if (busy[sl.id] && sl.role !== 'exam') continue;
    if (sl.role === 'exam') {
      const s = subj.get(sl.extra);
      out.push({ ...base, subjectId: sl.extra, hours: 0, type: 'thi',
        content: `THI CUỐI KỲ ${s.code} – ${s.examShift} (${s.examTime})${s.confirmed ? '' : ' [ngày giả định]'}` });
    } else if (sl.role === 'fixed') {
      out.push({ ...base, subjectId: sl.extra.subjectId, hours: sl.extra.hours, type: sl.extra.type, content: sl.extra.content });
    } else if (capById.has(sl.id)) {
      const { c, sid } = capById.get(sl.id);
      const q = queues[sid];
      const h = Math.min(c.cap, sum(q.items.map((x) => x[2])));
      const pieces = take(q, h);
      for (const [, , , from] of pieces) if (from) movedTo[from] ??= sl.id;
      const byType = new Map();
      for (const [t, , ph] of pieces) byType.set(t, (byType.get(t) ?? 0) + ph);
      let type = null;
      for (const [t, v] of byType) if (type === null || v > byType.get(type) || (v === byType.get(type) && TYPE_RANK[t] < TYPE_RANK[type])) type = t;
      const content = pieces.map(([, cc, ph]) => (pieces.length === 1 ? cc : `${cc} (${fmtG(ph)}h)`)).join('; ');
      if (pieces.length) out.push({ ...base, subjectId: sid, hours: Math.round(h * 100) / 100, type, content });
    } else if (sl.role === 'buffer' && !report.usedBuffers.includes(sl.id)) {
      const upcoming = course.subjects.filter((s) => s.examDate > sl.date).sort((a, b) => a.examDate.localeCompare(b.examDate));
      out.push({ ...base, subjectId: null, hours: 2.0, type: 'buffer',
        content: bufferText(upcoming) });
    }
  }
  const lateOut = late.map((s) => (movedTo[s.id] ? { ...s, movedTo: movedTo[s.id] } : s));
  for (const s of late) if (movedTo[s.id]) report.moved.push({ fromId: s.id, toId: movedTo[s.id], subjectId: s.subjectId });
  // Buổi đã dời từ lần xếp trước mà nơi học lại vừa bị xếp lại: trỏ sang buổi mới có nội dung đó.
  const names = (s) => (splitParts(s) ?? []).map((p) => p.name);
  const keptOut = kept.map((s) => {
    if (!s.movedTo || keptIds.has(s.movedTo)) return s;
    const mine = names(s);
    const to = [...lateOut, ...out].sort(order).find((x) => x.subjectId === s.subjectId && x.type !== 'thi' && names(x).some((n) => mine.includes(n)));
    return to ? { ...s, movedTo: to.id } : s;
  });
  const sessions = [...keptOut, ...lateOut, ...out].sort(order);
  const perDay = {};
  for (const s of sessions) if (!s.movedTo) perDay[s.date] = (perDay[s.date] ?? 0) + s.hours;
  report.overtimeDays = Object.entries(perDay).filter(([, h]) => h > 9 + EPS).map(([date, hours]) => ({ date, hours }));
  return { sessions, report };
}

/* ---------- API ---------- */
// Không có state.current → lịch gốc. Có → xếp lại phần còn lại theo trễ / bận / giờ hiện tại.
export function plan(course, state = {}) {
  if (state.current) return replan(course, state);
  const slots = buildSlots(course);
  const r = assignSlots(course, slots);
  if (!r) throw new Error('Không xếp được: tổng giờ vượt sức chứa trước hạn thi');
  return { sessions: buildSessions(course, slots, r.assign, r.chunks), report: {} };
}

export function check(course, sessions, { maxDayHours = 9 } = {}) {
  const SL = course.slots;
  const subj = new Map(course.subjects.map((s) => [s.id, s]));
  const lines = [];
  let ok = true;
  const tot = Object.fromEntries(course.subjects.map((s) => [s.id, 0]));
  for (const s of sessions) if (s.subjectId) tot[s.subjectId] += s.hours;
  lines.push('1) Tổng giờ từng môn so với ước tính:');
  for (const s of course.subjects) {
    const good = s.targetHours - 1e-6 <= tot[s.id] && tot[s.id] <= s.targetHours + course.maxOver + 1e-6;
    ok &&= good;
    lines.push(`   ${good ? 'OK ' : 'LỖI'} ${s.short.padEnd(10)} ${tot[s.id].toFixed(1)}h / ${s.targetHours}h`);
  }
  lines.push('2) Không buổi nào của một môn rơi vào/sau giờ thi môn đó:');
  const bad = sessions.filter((s) => {
    if (!s.subjectId || s.type === 'thi') return false;
    const { examDate: ed, examSlot: es } = subj.get(s.subjectId);
    return s.date > ed || (s.date === ed && SL.indexOf(s.slot) >= SL.indexOf(es));
  }).map((s) => s.id);
  ok &&= !bad.length;
  lines.push(`   ${bad.length ? `LỖI ${bad.join(', ')}` : 'OK'}`);
  lines.push(`3) Không ngày nào vượt ${maxDayHours}h:`);
  const perDay = {};
  for (const s of sessions) perDay[s.date] = (perDay[s.date] ?? 0) + s.hours;
  const over = Object.entries(perDay).filter(([, h]) => h > maxDayHours + EPS);
  ok &&= !over.length;
  lines.push(`   ${over.length ? `LỖI ${JSON.stringify(Object.fromEntries(over))}` : 'OK'} (max ${Math.max(...Object.values(perDay)).toFixed(1)}h/ngày)`);
  lines.push('4) Trình tự học mới → ôn → luyện đề (bỏ qua buổi cố định sát giờ thi):');
  const fixedIds = new Set(course.subjects.flatMap((s) => s.fixedReview.map((x) => `${s.examDate}-${x[0]}`)));
  const seqBad = course.subjects.filter((s) => {
    const ranks = sessions.filter((x) => x.subjectId === s.id && x.type in TYPE_RANK && !fixedIds.has(x.id) && !x.movedTo).map((x) => TYPE_RANK[x.type]);
    return ranks.some((r, k) => k && r < ranks[k - 1]);
  }).map((s) => s.short);
  ok &&= !seqBad.length;
  lines.push(`   ${seqBad.length ? `LỖI ${seqBad.join(', ')}` : 'OK'}`);
  lines.push('5) Mỗi tuần có ≥1 buổi tối buffer:');
  const weeks = {};
  for (const s of sessions) { const w = mondayOf(s.date); weeks[w] = (weeks[w] ?? 0) + (s.type === 'buffer'); }
  const end = endOf(course);
  const nob = Object.entries(weeks).filter(([w, n]) => n === 0 && addDays(w, 4) <= end).map(([w]) => w); // tuần có ≥5 ngày
  ok &&= !nob.length;
  lines.push(`   ${nob.length ? `LỖI tuần ${nob.join(', ')}` : 'OK'} (chỉ bỏ qua tuần ngắn dưới 5 ngày)`);
  lines.push('6) Dấu "; " chỉ dùng để nối các hạng mục trong một buổi:');
  const semi = sessions.filter((x) => x.content.includes('; ') && !x.content.split('; ').every((part) => /\(\d+(\.\d+)?h\)$/.test(part))).map((x) => x.id);
  ok &&= !semi.length;
  lines.push(`   ${semi.length ? `LỖI ${semi.join(', ')}` : 'OK'}`);
  lines.push(`KẾT QUẢ: ${ok ? 'TẤT CẢ ĐẠT' : 'CÓ LỖI'}`);
  return { ok, lines };
}
