// Ghép prompt cho AI dạy một buổi học. Hàm thuần: kiến thức lấy từ prompts.json (khóa là tên hạng mục trong
// course.json), phần của ngày và buổi tính từ lịch đang theo, nên xếp lại lịch thì prompt đổi theo.
import { splitParts } from './planner.js';

const SLOT = { sang: 'sáng', chieu: 'chiều', toi: 'tối' };
const EPS = 1e-6;
const ddmm = (d) => `${d.slice(8)}/${d.slice(5, 7)}`;
const daysTo = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const uniq = (xs) => [...new Set(xs)];

function dur(h) {
  const m = Math.max(5, Math.round((h * 60) / 5) * 5);
  return [m >= 60 ? `${Math.floor(m / 60)} giờ` : '', m % 60 ? `${m % 60} phút` : ''].filter(Boolean).join(' ');
}

function examLine(subj, session) {
  const n = daysTo(session.date, subj.examDate);
  const guess = subj.confirmed ? '' : ' (dự kiến)';
  if (n === 0) return `Tôi thi ${SLOT[subj.examSlot]} nay, ${subj.examTime}${guess}.`;
  if (n === 1) return `Tôi thi ngày mai, ${ddmm(subj.examDate)} lúc ${subj.examTime}${guess}.`;
  return `Tôi thi ngày ${ddmm(subj.examDate)}${guess}, còn ${n} ngày.`;
}

/* ---------- phần kiến thức của buổi ---------- */
const stripLabels = (content) => uniq(content.split('; ').map((p) => p.replace(/ \(\d+(\.\d+)?h\)/g, '').replace(/ \(tiếp\)/g, '')));
const source = (st) => (st.src ?? []).map(([f, p]) => (p ? `${f} tr.${p.replace(/-/g, '–').replace(/,\s*/g, ', ')}` : f)).join('; ');

// Một hạng mục trong một buổi: các bước rơi vào khoảng [from, to] giờ của hạng mục đó tính trên cả lịch.
function locate(part, session, ctx) {
  const item = ctx.data.items?.[session.subjectId]?.[part.name] ?? {};
  const type = ctx.types.get(`${session.subjectId}|${part.name}`) ?? session.type;
  const base = { item, type, title: item.title ?? part.name, hours: part.hours, steps: [], before: [], after: [], continued: false };
  const all = item.steps ?? [];
  if (part.hours === null) return { ...base, steps: all.map((st) => ({ ...st })) };
  const spans = ctx.sessions
    .filter((s) => s.subjectId === session.subjectId && !s.movedTo && s.type !== 'thi')
    .map((s) => ({ s, h: (splitParts(s) ?? []).filter((p) => p.name === part.name).reduce((a, p) => a + p.hours, 0) }))
    .filter((x) => x.h > 0);
  const prior = spans.filter((x) => x.s.id !== session.id && order(x.s) < order(session));
  const seen = prior.reduce((a, x) => a + x.h, 0);
  const total = Math.max(spans.reduce((a, x) => a + x.h, 0), seen + part.hours);
  const k = all.reduce((a, st) => a + st.h, 0) / total; // lịch cắt hoặc cộng giờ → các bước co giãn cùng tỉ lệ
  const within = (from, to) => {
    let t = 0;
    return all.flatMap((st) => {
      const [a, b] = [t, (t += st.h)];
      const h = (Math.min(b, to * k) - Math.max(a, from * k)) / k;
      return h >= 0.08 ? [{ ...st, min: h, begun: a < from * k - EPS, unfinished: b > to * k + EPS }] : [];
    });
  };
  const steps = within(seen, seen + part.hours);
  let t = 0;
  const missed = prior.flatMap(({ s, h }) => { const r = [t, (t += h)]; return ctx.lateIds.has(s.id) ? within(...r) : []; });
  return {
    ...base, steps, continued: seen > EPS,
    before: uniq(missed.map((st) => st.do)).filter((d) => !steps.some((st) => st.do === d)),
    after: within(seen + part.hours, total).map((st) => st.do).filter((d) => !steps.some((st) => st.do === d)),
  };
}
const order = (s) => `${s.date}${{ sang: 0, chieu: 1, toi: 2 }[s.slot]}`;
const partsOf = (s) => splitParts(s) ?? stripLabels(s.content).map((name) => ({ name, hours: null }));
// Gộp phần trùng tên (buổi trễ và phần học dở của cùng hạng mục nằm chung một buổi).
const merged = (parts) => uniq(parts.map((p) => p.name)).map((name) => {
  const same = parts.filter((p) => p.name === name);
  return { name, hours: same[0].hours === null ? null : same.reduce((a, p) => a + p.hours, 0) };
});

function renderPart(p, i) {
  const time = p.hours === null ? '' : ` (${dur(p.hours)}${p.continued ? ', học tiếp' : ''})`;
  const out = [`${i + 1}. ${p.title}${time}`];
  for (const st of p.steps) {
    const tag = st.begun ? ', phần còn lại' : st.unfinished ? ', phần đầu' : '';
    const src = source(st);
    out.push(`   - ${st.do}${st.min ? ` (${dur(st.min)}${tag})` : ''}${src ? `: ${src}` : ''}`);
  }
  if (!p.steps.length) out.push('   - Tự tìm đúng phần này trong slide của môn, nói cho tôi biết bạn dùng file và trang nào.');
  if (p.before.length) out.push(`   Phần trước tôi chưa học: ${p.before.join('; ')}. Dạy nhanh phần này trước, vẫn giữ tổng thời gian.`);
  if (p.item.note) out.push(`   Lưu ý: ${p.item.note}`);
  if (p.after.length) out.push(`   Để buổi sau, đừng dạy trước: ${p.after.join('; ')}.`);
  // ask/traps ghi ở hạng mục (dùng mọi buổi) hoặc ở bước (chỉ buổi có bước đó).
  for (const [label, key] of [['Hay thi', 'ask'], ['Bẫy', 'traps']]) {
    const notes = [p.item[key], ...p.steps.map((st) => st[key])].filter(Boolean);
    if (notes.length) out.push(`   ${label}:${notes.length > 1 ? notes.map((n) => `\n     + ${n}`).join('') : ` ${notes[0]}`}`);
  }
  return out.join('\n');
}

/* ---------- cách dạy theo loại buổi ---------- */
const NO_LEAK = 'Không đưa đáp án hay gợi ý trước khi tôi nộp bài. Khi tôi nộp mới chấm.';
const READ = 'Đọc đúng file và trang đã ghi. Phần nào ngoài slide thì ghi [ngoài slide]. Không đọc được file thì báo, đừng đoán.';
function method(type, parts, style) {
  if (type === 'luyen-de') {
    return ['CÁCH LUYỆN', [
      NO_LEAK,
      'Chấm từng câu: đúng hay sai, sai ở bước nào, cách làm đúng và nhanh.',
      ...style,
      'Lời giải trong file khác với kết quả của bạn thì nêu cả hai và kiểm tra lại, đừng chọn bừa.',
      'Mỗi lỗi sai cho tôi 1 câu biến thể cùng dạng để làm lại.',
    ]];
  }
  const lines = type === 'on' ? [
    'Bắt đầu từ lỗi sai trong phiếu, rồi mới đến nội dung hôm nay.',
    'Đưa từng bài cho tôi làm trước, chờ tôi trả lời rồi mới chấm.',
    'Tôi sai chỗ nào thì giảng lại đúng chỗ đó và cho một câu cùng dạng. Chỗ tôi làm đúng thì đi tiếp, không giảng lại.',
  ] : [
    parts.some((p) => p.continued)
      ? 'Hỏi tôi 3 câu về phần đã học lần trước. Sai câu nào thì nhắc lại đúng chỗ đó rồi mới đi tiếp.'
      : 'Nếu phiếu ở trên có lỗi sai, hỏi lại tôi 2 câu về lỗi đó trước khi học phần mới.',
    'Mỗi lần dạy một ý: nói ý chính, cho ví dụ nhỏ, đưa tôi một câu tự làm, chờ tôi trả lời rồi mới chấm.',
  ];
  if (parts.some((p) => p.type === 'luyen-de')) lines.push(`Riêng phần đề: ${NO_LEAK}`);
  if (parts.some((p) => p.hours === null)) lines.push('Lịch không ghi rõ buổi này học phần nào: hỏi tôi đã học tới đâu, rồi bắt đầu từ đó.');
  return ['CÁCH DẠY', [...lines, ...style, READ, 'Đi theo số phút từng mục, bớt đều mỗi mục để còn khoảng 15 phút cho phần kết thúc. Tôi hiểu nhanh thì tăng độ khó, không mở thêm chủ đề.']];
}

function links(parts, session, ctx) {
  return parts.filter((p) => p.item.link).map(({ item, steps }) => {
    const other = ctx.subj.get(item.link.with);
    const joins = steps.some((st) => st.link); // bước so sánh hai môn nằm trong buổi này
    const src = (item.link.src ?? []).filter(([f]) => joins || steps.some((st) => st.src?.some(([x]) => x === f)));
    return { text: item.link.text, other, joins, src, live: joins && other.examDate > session.date, files: uniq(src.map(([f]) => f)) };
  });
}

// Hỏi lại cuối ngày: chỉ ở buổi học cuối, bỏ buổi cùng môn và môn đã thi xong hoặc thi trong ngày.
function recap(session, ctx) {
  const day = ctx.sessions.filter((s) => s.date === session.date && s.subjectId && s.type !== 'thi' && !s.movedTo);
  if (day.some((s) => order(s) > order(session))) return [];
  return day.filter((s) => s.id !== session.id && s.subjectId !== session.subjectId && ctx.subj.get(s.subjectId).examDate > session.date).map((s) => {
    const titles = merged(partsOf(s)).map((p) => ctx.data.items?.[s.subjectId]?.[p.name]?.title ?? p.name);
    return `- ${ctx.subj.get(s.subjectId).name}: ${titles.join('; ')}`;
  });
}

const block = (title, lines) => (lines.length ? `\n${title}\n${lines.join('\n')}` : '');
const bullets = (xs) => xs.map((x) => `- ${x}`);
const PASTE = '\nPHIẾU BUỔI TRƯỚC (tôi dán vào đây, trống thì bỏ qua):\n\n';
const SLIP = 'in PHIẾU CUỐI BUỔI tối đa 10 dòng';

// at: buổi thực sự ngồi học (khác session khi buổi dự phòng dùng để học bù một buổi trễ).
function lesson(session, ctx, { at = session, intro, extra = [] } = {}) {
  const subj = ctx.subj.get(session.subjectId);
  const info = ctx.data.subjects?.[session.subjectId] ?? {};
  const parts = merged(partsOf(session)).map((p) => locate(p, session, ctx));
  const joined = links(parts, at, ctx);
  const files = uniq(joined.flatMap((l) => l.files));
  const scan = uniq(parts.flatMap((p) => p.steps.flatMap((st) => (st.scan === true ? st.src.map(([f]) => f) : st.scan ?? []))));
  const [how, rules] = method(session.type, parts, info.style ?? []);
  const examDay = subj.examDate === at.date;
  const quiz = info.quiz ?? '5 câu kiểu đề thi';
  const text = [
    `Bạn là gia sư môn ${subj.name} (${subj.code}). ${intro ?? `Hãy ${session.type === 'hoc-moi' ? 'dạy tôi' : session.type === 'on' ? 'ôn cùng tôi' : 'luyện đề cùng tôi'} buổi ${SLOT[session.slot]} ${ddmm(session.date)}, dài ${dur(session.hours)}.`}`,
    [examLine(subj, at), info.exam].filter(Boolean).join(' '),
    ...uniq(joined.filter((l) => l.live).map((l) => `Buổi này ghép với môn ${l.other.name}, thi ngày ${ddmm(l.other.examDate)}${l.other.confirmed ? '' : ' (dự kiến)'}.`)),
    PASTE,
    block('NỘI DUNG HÔM NAY', parts.map(renderPart)).slice(1),
    block('FILE CẦN THÊM', bullets(joined.filter((l) => l.files.length).map((l) => `${source(l)} (của môn ${l.other.name}). Project này chưa có thì nhắc tôi đính kèm.`))),
    block('NỐI HAI MÔN', joined.filter((l) => l.joins).flatMap((l) => bullets([
      ...l.text,
      ...(l.live ? [`Dành 15 phút nói rõ chỗ khác nhau, rồi cho tôi 3 câu kiểu ${l.other.name}.`] : []),
    ]))),
    block('ĐỀ LÀ ẢNH SCAN', scan.length ? [`${scan.join(', ')} là ảnh chụp, gần như không có chữ để đọc. Tôi sẽ gửi ảnh từng trang. Bạn chép lại đề cho tôi soát trước, câu nào mờ thì hỏi tôi, đừng đoán.`] : []),
    block(how, bullets(rules)),
    ...extra,
  ];
  const back = recap(at, ctx);
  if (back.length) text.push(block('10 PHÚT CUỐI NGÀY', ['Hỏi lại tôi 1–2 câu cho mỗi buổi trước trong hôm nay:', ...back]));
  text.push(block('KẾT THÚC', [examDay
    ? 'Dừng trước giờ thi ít nhất 1 giờ, không mở kiến thức mới. In cho tôi 1 trang nhớ nhanh: công thức hoặc ý chính, và các lỗi tôi hay sai.'
    : session.type === 'luyen-de'
      ? `Xếp lỗi sai theo chương và nói rõ nên ôn gì trước. Sau đó ${SLIP}: điểm ước tính, các lỗi sai, chỗ còn yếu, buổi sau bắt đầu từ đâu.`
      : `Cho tôi ${quiz} về nội dung hôm nay, chấm từng câu. Sau đó ${SLIP}: đã học gì, tôi sai gì, chỗ nào còn yếu, buổi sau bắt đầu từ đâu.`]));
  return { text: text.filter(Boolean).join('\n'), scan, attach: files };
}

/* ---------- buổi dự phòng ---------- */
function spare(session, ctx) {
  const exam = (id) => ctx.subj.get(id).examDate;
  const when = `Đây là buổi dự phòng ${SLOT[session.slot]} ${ddmm(session.date)}, dài ${dur(session.hours)}`;
  const late = ctx.late.filter((s) => exam(s.subjectId) > session.date)
    .sort((a, b) => exam(a.subjectId).localeCompare(exam(b.subjectId)) || order(a).localeCompare(order(b)));
  if (late.length) {
    const [first, ...rest] = late;
    return lesson(first, ctx, {
      at: session,
      intro: `${when}, dùng để học bù buổi ${SLOT[first.slot]} ${ddmm(first.date)}${first.hours > session.hours ? ` (vốn dài ${dur(first.hours)}, nên ưu tiên phần hay thi)` : ''}.`,
      extra: rest.length ? [block('Còn trễ (để buổi khác, chỉ nhắc tôi ở cuối)', rest.map((s) => `- ${ctx.subj.get(s.subjectId).name}: buổi ${SLOT[s.slot]} ${ddmm(s.date)}`))] : [],
    });
  }
  const next = [...ctx.subj.values()].filter((s) => s.examDate > session.date && s.targetHours > 0).sort((a, b) => a.examDate.localeCompare(b.examDate))[0];
  if (!next) return { text: `${when}. Không còn môn nào phải ôn, hãy nghỉ.`, scan: [], attach: [] };
  const info = ctx.data.subjects?.[next.id] ?? {};
  const learnt = uniq(ctx.sessions.filter((s) => s.subjectId === next.id && !s.movedTo && order(s) < order(session))
    .flatMap((s) => partsOf(s).map((p) => ctx.data.items?.[next.id]?.[p.name]?.title ?? p.name)));
  return { scan: [], attach: [], text: [
    `Bạn là gia sư môn ${next.name} (${next.code}). ${when}. Tôi không trễ buổi nào nên dùng để luyện đề.`,
    [examLine(next, session), info.exam].filter(Boolean).join(' '),
    PASTE,
    block('NỘI DUNG HÔM NAY', [
      '1. Cho tôi một đề ngắn 40 phút, đúng dạng đề thi, chỉ hỏi các phần đã học dưới đây. Dựa vào đề cũ trong Project nếu đọc được.',
      '2. Chấm bài, rồi giảng lại những phần tôi sai.',
      '3. Cho làm lại câu biến thể của từng lỗi.',
    ]).slice(1),
    block('CÁC PHẦN ĐÃ HỌC', bullets(learnt.length ? learnt : ['Chưa có buổi nào. Hãy hỏi tôi muốn ôn phần nào.'])),
    block('CÁCH LUYỆN', bullets(method('luyen-de', [], info.style ?? [])[1])),
    block('KẾT THÚC', [`Xếp lỗi sai theo phần và nói rõ nên ôn gì trước. Sau đó ${SLIP}: điểm ước tính, các lỗi sai, chỗ còn yếu.`]),
  ].join('\n') };
}

// late: các buổi trễ (app.js tính theo giờ máy). Trả {text, scan: đề phải gửi ảnh, attach: file của môn kia}.
export function buildPrompt({ session, sessions, course, data, late = [] }) {
  const ctx = {
    sessions, data, late, lateIds: new Set(late.map((s) => s.id)),
    subj: new Map(course.subjects.map((s) => [s.id, s])),
    types: new Map(course.subjects.flatMap((s) => [...s.chunks.map((c) => [`${s.id}|${c[1]}`, c[0]]), ...s.fixedReview.map((c) => [`${s.id}|${c[2]}`, c[1]])])),
  };
  return session.subjectId ? lesson(session, ctx) : spare(session, ctx);
}
