// Cách lưu lịch đã xếp lại trong tài liệu progress/{k}: hàm thuần, app.js ghi kết quả bằng setDoc(merge).
// plan / prevPlan là chuỗi JSON {version, sessions, report, appliedAt}; chuỗi rỗng = chưa có (dùng lịch gốc).

import { splitParts } from './planner.js';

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
  // Lịch lưu trước 23/12/2026 có nhãn giờ lồng nhau: coi như đã cũ để người dùng sắp xếp lại một lần.
  const garbled = p.sessions.some((s) => s.subjectId && s.type !== 'thi' && !s.movedTo && !doc.done?.[s.id] && !splitParts(s));
  return { sessions: p.sessions, source: 'plan', needsRebase: p.version !== base.version || garbled, report: p.report ?? null };
}

export const applyPlan = (doc, newPlan) => ({ plan: JSON.stringify(newPlan), prevPlan: doc.plan ?? '' });

export const undoPlan = (doc) => ({ plan: doc.prevPlan ?? '', prevPlan: '' });

// Lịch gốc đổi: lấy lịch gốc mới làm nền, nhưng buổi đã tick giữ đúng nội dung đã học.
export function rebaseCurrent(baseSessions, planSessions, done) {
  const old = new Map(planSessions.map((s) => [s.id, s]));
  return baseSessions.map((s) => (done[s.id] && old.has(s.id) ? old.get(s.id) : s));
}
