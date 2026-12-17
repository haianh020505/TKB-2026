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
const fmtG = (x) => String(Number(x.toPrecision(6))); // như %g của Python

function take(q, hours) {
  const pieces = [];
  while (hours > EPS && q.items.length) {
    const [type, content, h] = q.items[0];
    const use = Math.min(h, hours);
    pieces.push([type, content + (q.started.has(content) ? ' (tiếp)' : ''), use]);
    hours -= use;
    if (use >= h - EPS) q.items.shift();
    else { q.items[0] = [type, content, h - use]; q.started.add(content); }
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
        content: `Buffer: bù phần trễ trong tuần; nếu không trễ → luyện đề thêm (${upcoming[0]?.short ?? ''})` });
    }
  });
  return sessions;
}

/* ---------- API ---------- */
export function plan(course) {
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
  lines.push(`KẾT QUẢ: ${ok ? 'TẤT CẢ ĐẠT' : 'CÓ LỖI'}`);
  return { ok, lines };
}
