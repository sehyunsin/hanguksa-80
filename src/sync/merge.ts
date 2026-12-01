// 기기 간 동기화: 두 기기의 학습 기록을 합치는 규칙(순수 함수).
// 기기를 번갈아 쓰는 경우(한 기기에서 공부 → 동기화 → 다른 기기)에 정확하고,
// 같은 기록을 여러 번 합쳐도 결과가 같다(중복이 생기지 않음).
//   mastery   개념별로 마지막으로 공부한 쪽
//   history·wrongs·exams  합집합(같은 시각·개념·유형이면 같은 기록)
//   confusions·daily      항목별 큰 값(번갈아 쓰면 한쪽이 다른 쪽을 이어 받으므로 큰 값이 최신)
//   settings  학습 계획은 항목마다 마지막으로 바꾼 쪽, 바꾼 적 없는 항목은 경험치가 큰(더 많이 쓴) 기기 값.
//             화면 테마는 기기마다 따로.
import {
  BUCKETS,
  PLAN_FIELDS,
  type ConfusionRecord,
  type DailyRecord,
  type ExamResult,
  type HistoryRecord,
  type MasteryRecord,
  type Settings,
  type WrongRecord,
} from '../engine/model';

export type SyncSettings = Pick<
  Settings,
  'startDate' | 'examDate' | 'dailyMinutes' | 'sessionMinutes' | 'askCause' | 'initialWeakConceptIds' | 'planStamps' | 'xp' | 'createdAt'
>;

export interface SyncDoc {
  app: 'hanguksa-80-sync';
  v: 1;
  mastery: MasteryRecord[];
  history: HistoryRecord[];
  wrongs: WrongRecord[];
  confusions: ConfusionRecord[];
  daily: DailyRecord[];
  exams: ExamResult[];
  settings: SyncSettings | null;
}

export const SYNC_TABLES = ['mastery', 'history', 'wrongs', 'confusions', 'daily', 'exams', 'settings'] as const;

export const histSig = (h: HistoryRecord) => `${h.ts}|${h.conceptId}|${h.kind}|${h.sessionId}`;
export const wrongSig = (w: WrongRecord) => `${w.ts}|${w.conceptId}|${w.kind}`;
export const examSig = (e: ExamResult) => `${e.ts}|${e.kind}|${e.round ?? ''}`;

/** 기기마다 다른 자동 번호(id)는 동기화하지 않는다 */
export function noId<T extends { id?: number }>(r: T): T {
  const { id: _omit, ...rest } = r;
  return rest as T;
}

/** 키 순서와 무관한 비교용 문자열 */
export function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x,
  );
}

export function syncSettingsOf(s: Settings | SyncSettings): SyncSettings {
  const out: SyncSettings = {
    startDate: s.startDate,
    examDate: s.examDate,
    dailyMinutes: s.dailyMinutes,
    sessionMinutes: s.sessionMinutes,
    askCause: s.askCause,
    initialWeakConceptIds: s.initialWeakConceptIds,
    xp: s.xp,
    createdAt: s.createdAt,
  };
  if (s.planStamps && Object.keys(s.planStamps).length) out.planStamps = { ...s.planStamps };
  return out;
}

// ── 레코드 하나씩 합치기 ─────────────────────────────────
const masteryStamp = (m: MasteryRecord) => Math.max(m.lastStudied ?? 0, m.lastReviewAt ?? 0, m.introducedAt ?? 0);

export function newerMastery(a: MasteryRecord, b: MasteryRecord): MasteryRecord {
  const d = masteryStamp(b) - masteryStamp(a);
  if (d !== 0) return d > 0 ? b : a;
  return b.seen > a.seen ? b : a;
}

const maxDef = (x?: number, y?: number) => (x === undefined ? y : y === undefined ? x : Math.max(x, y));

export function combineWrong(a: WrongRecord, b: WrongRecord): WrongRecord {
  const out: WrongRecord = { ...a };
  const userCause = a.userCause ?? b.userCause;
  const resolvedAt = maxDef(a.resolvedAt, b.resolvedAt);
  if (userCause) out.userCause = userCause;
  if (resolvedAt !== undefined) out.resolvedAt = resolvedAt;
  return out;
}

export function combineConfusion(a: ConfusionRecord, b: ConfusionRecord): ConfusionRecord {
  return { ...a, count: Math.max(a.count, b.count), resolvedCount: Math.max(a.resolvedCount, b.resolvedCount), lastTs: Math.max(a.lastTs, b.lastTs) };
}

export function combineDaily(a: DailyRecord, b: DailyRecord): DailyRecord {
  const seconds = { ...a.seconds };
  for (const k of BUCKETS) seconds[k] = Math.max(a.seconds?.[k] ?? 0, b.seconds?.[k] ?? 0);
  return {
    day: a.day,
    seconds,
    items: Math.max(a.items, b.items),
    correct: Math.max(a.correct, b.correct),
    xp: Math.max(a.xp, b.xp),
    sessions: Math.max(a.sessions, b.sessions),
    newConcepts: Math.max(a.newConcepts, b.newConcepts),
  };
}

export function mergeSettings(a: SyncSettings | null, b: SyncSettings | null): SyncSettings | null {
  if (!a || !b) return a ?? b;
  // 바꾼 적 없는 항목은 더 많이 쓴 기기(경험치가 큰 쪽) 값 — 새로 연결한 기기의 기본값이 덮어쓰지 않게
  const base = a.xp >= b.xp ? a : b;
  const out: SyncSettings = { ...base, xp: Math.max(a.xp, b.xp), createdAt: Math.min(a.createdAt, b.createdAt) };
  const stamps: Partial<Record<(typeof PLAN_FIELDS)[number], number>> = {};
  for (const k of PLAN_FIELDS) {
    const sa = a.planStamps?.[k] ?? 0;
    const sb = b.planStamps?.[k] ?? 0;
    if (sa !== sb) (out as unknown as Record<string, unknown>)[k] = sa > sb ? a[k] : b[k];
    if (sa || sb) stamps[k] = Math.max(sa, sb);
  }
  out.planStamps = stamps;
  return syncSettingsOf(out);
}

// ── 문서 전체 ────────────────────────────────────────────
function unionBy<T>(a: T[], b: T[], key: (x: T) => string, combine?: (x: T, y: T) => T): T[] {
  const m = new Map<string, T>();
  for (const x of a) m.set(key(x), x);
  for (const y of b) {
    const k = key(y);
    const x = m.get(k);
    m.set(k, x === undefined ? y : combine ? combine(x, y) : x);
  }
  return [...m.values()];
}

const byStr = <T>(key: (x: T) => string) => (x: T, y: T) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0);
const byTsThen = <T extends { ts: number }>(sig: (x: T) => string) => (x: T, y: T) => x.ts - y.ts || byStr(sig)(x, y);

/** 테이블 내용을 동기화 문서로(번호 제거·정렬) */
export function makeDoc(t: {
  mastery: MasteryRecord[];
  history: HistoryRecord[];
  wrongs: WrongRecord[];
  confusions: ConfusionRecord[];
  daily: DailyRecord[];
  exams: ExamResult[];
  settings: Settings | SyncSettings | null | undefined;
}): SyncDoc {
  return {
    app: 'hanguksa-80-sync',
    v: 1,
    mastery: t.mastery.slice().sort(byStr((m) => m.conceptId)),
    history: t.history.map(noId).sort(byTsThen(histSig)),
    wrongs: t.wrongs.map(noId).sort(byTsThen(wrongSig)),
    confusions: t.confusions.slice().sort(byStr((c) => c.pair)),
    daily: t.daily.slice().sort(byStr((d) => d.day)),
    exams: t.exams.map(noId).sort(byTsThen(examSig)),
    settings: t.settings ? syncSettingsOf(t.settings) : null,
  };
}

export function mergeDocs(a: SyncDoc, b: SyncDoc): SyncDoc {
  return makeDoc({
    mastery: unionBy(a.mastery, b.mastery, (m) => m.conceptId, newerMastery),
    history: unionBy(a.history, b.history, histSig),
    wrongs: unionBy(a.wrongs, b.wrongs, wrongSig, combineWrong),
    confusions: unionBy(a.confusions, b.confusions, (c) => c.pair, combineConfusion),
    daily: unionBy(a.daily, b.daily, (d) => d.day, combineDaily),
    exams: unionBy(a.exams, b.exams, examSig),
    settings: mergeSettings(a.settings, b.settings),
  });
}

export function isSyncDoc(x: unknown): x is SyncDoc {
  const d = x as SyncDoc;
  return !!d && d.app === 'hanguksa-80-sync' && d.v === 1 && Array.isArray(d.mastery) && Array.isArray(d.history);
}
