import { useLiveQuery } from 'dexie-react-hooks';
import { CONCEPT_MAP, CONCEPTS, EXAM_UNIT, UNITS } from '../content';
import { frequencyOf } from '../content/exams';
import { db, type MockState } from '../db/db';
import { startSession } from '../db/repo';
import { generateUnitExam, UNIT_EXAM_UNLOCK, unitExamMinutes, unitExamSize, unitMasteryAverage } from '../engine/exam';
import type { ExamResult } from '../engine/model';
import type { Unit } from '../content/types';
import { mulberry32 } from '../engine/util';
import { usePlan } from '../ui/hooks';
import { Button, Card, Chip, Header, Icon, LevelDots, Progress, cx } from '../ui/kit';
import { go } from '../ui/router';

const freqTone = (id: string) => {
  const l = frequencyOf(id).level;
  return l === '상' ? 'text-bad' : l === '중' ? 'text-warn' : 'text-muted';
};

export default function MapScreen({ openUnit }: { openUnit?: string }) {
  const data = usePlan();
  const unitExams = useLiveQuery(() => db.exams.where('kind').equals('unit').sortBy('ts'), []);
  const mock = useLiveQuery(async () => (await db.mock.get('mock')) ?? null, []);
  if (!data) return null;
  const { mastery, plan } = data;
  const lvl = (id: string) => mastery.get(id)?.level ?? 0;

  return (
    <div>
      <Header title="학습 지도" />
      <p className="mb-4 px-1 text-sm text-muted">시대 순서대로 진행해요. 날짜가 권장 일정을 지나도 앞 단원을 다 배워야 다음 단원으로 넘어가요. 이미 배운 단원이나 앞으로 배울 레슨도 자유롭게 열어 볼 수 있어요.</p>
      <ol className="relative space-y-3 before:absolute before:top-4 before:bottom-4 before:left-[27px] before:w-1 before:rounded-full before:bg-line">
        {UNITS.map((u) => {
          const cs = CONCEPTS.filter((c) => c.unitId === u.id);
          const intro = cs.filter((c) => lvl(c.id) > 0).length;
          const avg = unitMasteryAverage(u.id, mastery);
          const sched = plan.units.find((x) => x.unitId === u.id);
          const open = openUnit === u.id;
          const current = plan.currentUnitId === u.id;
          return (
            <li key={u.id} className="relative pl-14">
              <button
                onClick={() => go(open ? 'map' : `map/${u.id}`)}
                className={cx('absolute top-2 left-1 flex h-12 w-12 items-center justify-center rounded-full border-4 text-lg font-black text-white shadow', current ? 'border-brand2 ring-4 ring-brand/30' : 'border-bg')}
                style={{ background: intro === cs.length ? 'var(--ok)' : u.color }}
                aria-label={`UNIT ${u.no}`}
              >
                {intro === cs.length ? <Icon name="check" /> : u.no}
              </button>
              <Card onClick={() => go(open ? 'map' : `map/${u.id}`)} className={cx(current && 'border-brand/50')}>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-muted">
                      UNIT {u.no}
                      {sched && ` · 권장 Day ${sched.startDay}–${sched.endDay}`}
                    </div>
                    <div className="truncate text-[17px] font-extrabold">{u.title}</div>
                    <div className="truncate text-xs text-muted">{u.subtitle}</div>
                  </div>
                  {current && <Chip tone="brand">진행 중</Chip>}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <Progress value={intro / cs.length} />
                  <span className="shrink-0 text-xs tabular-nums text-muted">
                    {intro}/{cs.length} · 숙련 {shownAvg(avg)}
                  </span>
                </div>
              </Card>
              <UnitExam unit={u} avg={avg} count={cs.length} results={(unitExams ?? []).filter((e) => e.unitId === u.id)} mock={mock ?? null} />
              {open && (
                <div className="anim-up mt-2 space-y-2">
                  {u.lessons.map((l) => {
                    const lc = l.conceptIds.map((id) => CONCEPT_MAP.get(id)!);
                    const li = lc.filter((c) => lvl(c.id) > 0).length;
                    return (
                      <div key={l.id} className="rounded-2xl border border-line bg-card p-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-bold">{l.title}</div>
                            <div className="text-xs text-muted">
                              개념 {li}/{lc.length}
                            </div>
                          </div>
                          <Button variant={li < lc.length ? 'primary' : 'soft'} onClick={async () => (await startSession('lesson', { lessonId: l.id }), go('learn'))}>
                            {li < lc.length ? '학습' : '연습'}
                          </Button>
                        </div>
                        <ul className="mt-2 divide-y divide-line">
                          {lc.map((c) => (
                            <li key={c.id}>
                              <button onClick={() => go(`concept/${c.id}`)} className="flex w-full items-center justify-between gap-2 py-2 text-left">
                                <span className="min-w-0 truncate text-[15px]">
                                  <span
                                    title="최근 24회 중 출제된 회차 수"
                                    className={cx('mr-1.5 inline-block w-6 text-center text-[11px] font-bold tabular-nums', freqTone(c.id))}
                                  >
                                    {frequencyOf(c.id).rounds}
                                  </span>
                                  {c.name}
                                </span>
                                <LevelDots level={lvl(c.id)} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}
            </li>
          );
        })}
        <li className="relative pl-14">
          <button onClick={() => go('exam')} className="absolute top-2 left-1 flex h-12 w-12 items-center justify-center rounded-full border-4 border-bg text-white shadow" style={{ background: EXAM_UNIT.color }} aria-label="UNIT 11">
            <Icon name="exam" />
          </button>
          <Card onClick={() => go('exam')}>
            <div className="text-xs font-semibold text-muted">
              UNIT 11 · Day {plan.learnEnd + 1}–{plan.totalDays}
            </div>
            <div className="text-[17px] font-extrabold">{EXAM_UNIT.title}</div>
            <div className="text-xs text-muted">{EXAM_UNIT.subtitle}</div>
          </Card>
        </li>
      </ol>
      <p className="mt-4 px-1 text-xs text-muted">단원 시험은 그 단원의 숙련 평균(아직 배우지 않은 개념은 0)이 3.0 이상이면 열려요. 그 단원 개념으로만 만든 5지선다 창작 문항이며, 결과는 실전 시험 탭 ‘시험 기록’에도 남아요.</p>
      <p className="mt-2 px-1 text-xs text-muted">개념 앞 숫자는 최근 심화 24개 회차(제57~80회) 중 관련 문항이 나온 회차 수예요(공식 기출 PDF 자동 분석 추정치). 빨강은 절반 이상, 주황은 20% 이상.</p>
    </div>
  );
}

/** 숙련 평균 표시: 소수 첫째 자리에서 내림(3.0으로 보이면 단원 시험이 열린 상태) */
const shownAvg = (avg: number) => (Math.floor(avg * 10 + 1e-9) / 10).toFixed(1);

function UnitExam({ unit, avg, count, results, mock }: { unit: Unit; avg: number; count: number; results: ExamResult[]; mock: MockState | null }) {
  const inProgress = mock?.kind === 'unit' && mock.unitId === unit.id;
  const n = unitExamSize(count);
  const best = results.length ? Math.max(...results.map((r) => r.score)) : undefined;

  const start = async () => {
    if (inProgress) return go('exam/run');
    if (mock && !confirm(`진행 중인 시험(${mock.title})이 있어요. 그 시험을 그만두고 단원 시험을 시작할까요?`)) return;
    const qs = generateUnitExam(unit.id, mulberry32(Date.now() >>> 0));
    await db.mock.put({
      id: 'mock',
      kind: 'unit',
      unitId: unit.id,
      title: `UNIT ${unit.no} 단원 시험 · ${unit.title}`,
      questions: qs,
      answers: Array(qs.length).fill(null),
      startedAt: Date.now(),
      limitSec: unitExamMinutes(qs.length) * 60,
      isEvaluation: false,
    });
    go('exam/run');
  };

  if (!inProgress && avg < UNIT_EXAM_UNLOCK)
    return (
      <div className="mt-2 flex items-center gap-2 rounded-2xl border border-dashed border-line px-3 py-2 text-sm text-muted">
        <Icon name="lock" size={16} className="shrink-0" />
        <span className="min-w-0 flex-1">단원 시험 · 숙련 평균 3.0이 되면 열려요</span>
        <span className="shrink-0 tabular-nums">{shownAvg(avg)}/3.0</span>
      </div>
    );
  return (
    <button onClick={start} className="mt-2 flex w-full items-center gap-2 rounded-2xl border-2 border-brand/40 bg-brand2 px-3 py-2.5 text-left active:scale-[0.99]">
      <Icon name="exam" size={18} className="shrink-0 text-brand" />
      <span className="min-w-0 flex-1 font-bold text-brand">{inProgress ? '단원 시험 이어서 보기' : '단원 시험 보기'}</span>
      <span className="shrink-0 text-xs text-muted tabular-nums">
        {n}문항 · {unitExamMinutes(n)}분{best !== undefined && ` · 최고 ${best}점`}
      </span>
    </button>
  );
}
