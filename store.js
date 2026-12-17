// Cách lưu lịch đã xếp lại trong tài liệu progress/{k}: hàm thuần, app.js ghi kết quả bằng setDoc(merge).
// plan / prevPlan là chuỗi JSON {version, sessions, report, appliedAt}; chuỗi rỗng = chưa có (dùng lịch gốc).

function parsePlan(raw) {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    return Array.isArray(p.sessions) ? p : null;
  } catch {
    return null; // dữ liệu hỏng → dùng lịch gốc thay vì làm trắng trang
  }
}

export function effectiveSchedule(base, doc) {
  const p = parsePlan(doc.plan);
  if (!p) return { sessions: base.sessions, source: 'base', needsRebase: false, report: null };
  return { sessions: p.sessions, source: 'plan', needsRebase: p.version !== base.version, report: p.report ?? null };
}

export const applyPlan = (doc, newPlan) => ({ plan: JSON.stringify(newPlan), prevPlan: doc.plan ?? '' });

export const undoPlan = (doc) => ({ plan: doc.prevPlan ?? '', prevPlan: '' });

// Lịch gốc đổi: lấy lịch gốc mới làm nền, nhưng buổi đã tick giữ đúng nội dung đã học.
export function rebaseCurrent(baseSessions, planSessions, done) {
  const old = new Map(planSessions.map((s) => [s.id, s]));
  return baseSessions.map((s) => (done[s.id] && old.has(s.id) ? old.get(s.id) : s));
}
