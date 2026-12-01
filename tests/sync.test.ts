import { describe, expect, it } from 'vitest';
import { StudyDB } from '../src/db/db';
import { getSettings, recordAnswer, recordIntro, savePlan, saveSettings, startSession } from '../src/db/repo';
import { grade } from '../src/engine/questions';
import { markIntroduced, newMastery } from '../src/engine/srs';
import { decodeDoc, encodeDoc, SYNC_FILE, SyncError, type FetchLike } from '../src/sync/gist';
import { canon, makeDoc, mergeDocs } from '../src/sync/merge';
import { applyRemote, docFromDb, syncOnce } from '../src/sync/sync';

/** 메모리 속 가짜 GitHub Gist API */
function fakeGitHub(opts: { truncate?: boolean } = {}) {
  const gists = new Map<string, Record<string, string>>();
  const calls: string[] = [];
  let n = 0;
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
  const f: FetchLike = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (url.startsWith('https://gist.githubusercontent.com/')) {
      const id = url.split('/').pop()!;
      return new Response(gists.get(id)?.[SYNC_FILE] ?? '', { status: gists.has(id) ? 200 : 404 });
    }
    const u = new URL(url);
    calls.push(`${method} ${u.pathname}`);
    if ((init.headers as Record<string, string>).Authorization !== 'Bearer good') return json({ message: 'Bad credentials' }, 401);
    if (u.pathname === '/gists' && method === 'GET') return json([...gists].map(([id, files]) => ({ id, files: Object.fromEntries(Object.keys(files).map((k) => [k, { filename: k }])) })));
    if (u.pathname === '/gists' && method === 'POST') {
      const b = JSON.parse(init.body as string);
      expect(b.public).toBe(false);
      const id = `g${++n}`;
      gists.set(id, Object.fromEntries(Object.entries(b.files as Record<string, { content: string }>).map(([k, v]) => [k, v.content])));
      return json({ id, files: {} }, 201);
    }
    const m = u.pathname.match(/^\/gists\/(\w+)$/);
    const g = m && gists.get(m[1]);
    if (!m || !g) return json({ message: 'Not Found' }, 404);
    if (method === 'GET')
      return json({
        id: m[1],
        files: Object.fromEntries(
          Object.entries(g).map(([k, c]) => [k, opts.truncate ? { filename: k, content: c.slice(0, 10), truncated: true, raw_url: `https://gist.githubusercontent.com/u/${m[1]}` } : { filename: k, content: c, truncated: false }]),
        ),
      });
    if (method === 'PATCH') {
      const b = JSON.parse(init.body as string);
      for (const [k, v] of Object.entries(b.files as Record<string, { content: string }>)) g[k] = v.content;
      return json({ id: m[1], files: {} });
    }
    return json({}, 500);
  };
  return { f, gists, calls };
}

/** 실제 세션 흐름으로 n단계 공부(모두 정답) */
async function study(d: StudyDB, steps: number) {
  let st = await startSession('daily', {}, d);
  for (let i = 0; i < steps && st.index < st.plan.items.length; i++) {
    const it = st.plan.items[st.index];
    if (it.type === 'intro') st = await recordIntro(st, it, 20000, d);
    else {
      const q = it.q!;
      const right = q.choices?.find((c) => c.correct);
      const g = right
        ? grade(q, { type: 'choice', choiceId: right.id })
        : q.kind === 'short'
          ? grade(q, { type: 'text', text: q.answer! })
          : q.kind === 'order'
            ? grade(q, { type: 'order', ids: q.correctOrder! })
            : q.kind === 'match'
              ? grade(q, { type: 'pairs', map: Object.fromEntries(q.pairs!.map((p) => [p.leftId, p.rightId])) })
              : grade(q, { type: 'sort', map: Object.fromEntries(q.sortItems!.map((s) => [s.id, s.group])) });
      st = (await recordAnswer(st, it, g, 8000, 'sure', d)).state;
    }
  }
}

const newDb = (name: string) => new StudyDB(`${name}-${Math.random()}`);

describe('PC·휴대폰 학습 기록 연동(GitHub Gist)', () => {
  it('압축해서 저장하고 그대로 읽어 온다', async () => {
    const d = newDb('enc');
    await study(d, 8);
    const doc = await docFromDb(d);
    const text = await encodeDoc(doc);
    expect(text.startsWith('H80SYNC1:')).toBe(true);
    expect(text.length).toBeLessThan(JSON.stringify(doc).length);
    expect(canon(await decodeDoc(text))).toBe(canon(doc));
    await expect(decodeDoc('{"foo":1}')).rejects.toBeInstanceOf(SyncError);
  });

  it('번갈아 공부하면 두 기기 기록이 모두 합쳐지고, 다시 동기화해도 중복·불필요한 업로드가 없다', async () => {
    const gh = fakeGitHub();
    const phone = newDb('phone');
    const pc = newDb('pc');
    // 휴대폰: 먼저 쓰던 기기(시작일 11-26), 공부 후 첫 연결 → Gist 생성
    await saveSettings({ startDate: '2026-11-26' }, phone);
    await study(phone, 10);
    const r1 = await syncOnce(phone, { token: 'good' }, gh.f);
    expect(r1).toMatchObject({ pushed: true, pulled: 0 });
    expect(gh.gists.size).toBe(1);

    // PC: 새로 연결(기본 설정 시작일 = 오늘) → 휴대폰 기록·설정을 받음
    await getSettings(pc);
    const r2 = await syncOnce(pc, { token: 'good' }, gh.f);
    expect(r2.gistId).toBe(r1.gistId);
    expect(r2.pulled).toBeGreaterThan(0);
    expect(canon((await docFromDb(pc)).mastery)).toBe(canon((await docFromDb(phone)).mastery));
    expect((await getSettings(pc)).startDate).toBe('2026-11-26');

    // PC에서 이어서 공부 → 올림 → 휴대폰이 받음
    const phoneHist = await phone.history.count();
    await study(pc, 10);
    const pcHist = await pc.history.count();
    expect(pcHist).toBeGreaterThan(phoneHist);
    expect((await syncOnce(pc, { token: 'good', gistId: r2.gistId }, gh.f)).pushed).toBe(true);
    const r4 = await syncOnce(phone, { token: 'good', gistId: r1.gistId }, gh.f);
    expect(r4.pulled).toBeGreaterThan(0);
    expect(await phone.history.count()).toBe(pcHist);
    // 오늘 공부량: 번갈아 쓰면 두 기기 합계 그대로
    const today = (await pc.daily.toArray()).map((x) => x.items);
    expect((await phone.daily.toArray()).map((x) => x.items)).toEqual(today);
    expect(canon(await docFromDb(phone))).toBe(canon(await docFromDb(pc)));

    // 바뀐 게 없으면 다시 동기화해도 받지도 올리지도 않음
    const patches = gh.calls.filter((c) => c.startsWith('PATCH')).length;
    expect(await syncOnce(phone, { token: 'good', gistId: r1.gistId }, gh.f)).toMatchObject({ pulled: 0, pushed: false });
    expect(await syncOnce(pc, { token: 'good', gistId: r1.gistId }, gh.f)).toMatchObject({ pulled: 0, pushed: false });
    expect(gh.calls.filter((c) => c.startsWith('PATCH')).length).toBe(patches);
    expect(await phone.history.count()).toBe(pcHist);
  });

  it('학습 계획 설정은 항목마다 마지막으로 바꾼 기기 값을 따르고, 화면 테마는 기기마다 따로', async () => {
    const gh = fakeGitHub();
    const phone = newDb('p2');
    const pc = newDb('c2');
    await saveSettings({ startDate: '2026-11-26', theme: 'dark' }, phone);
    await study(phone, 4);
    const { gistId } = await syncOnce(phone, { token: 'good' }, gh.f);
    await saveSettings({ theme: 'light' }, pc);
    await syncOnce(pc, { token: 'good' }, gh.f);
    await savePlan({ dailyMinutes: 120 }, pc);
    await syncOnce(pc, { token: 'good', gistId }, gh.f);
    await syncOnce(phone, { token: 'good', gistId }, gh.f);
    const s = await getSettings(phone);
    expect(s.dailyMinutes).toBe(120);
    expect(s.startDate).toBe('2026-11-26');
    expect(s.theme).toBe('dark');
    expect((await getSettings(pc)).theme).toBe('light');
  });

  it('받는 동안 이 기기에서 더 최근에 공부한 개념은 덮어쓰지 않는다', async () => {
    const d = newDb('race');
    const t1 = Date.UTC(2026, 11, 1, 1);
    const t2 = t1 + 60_000;
    const older = { ...markIntroduced(newMastery('gr-gwangjong', t1), t1), seen: 1 };
    const newer = { ...markIntroduced(newMastery('gr-gwangjong', t1), t2), seen: 5, lastStudied: t2 };
    await d.mastery.put(newer);
    const remote = makeDoc({ mastery: [older], history: [], wrongs: [], confusions: [], daily: [], exams: [], settings: null });
    await applyRemote(d, remote);
    expect((await d.mastery.get('gr-gwangjong'))!.seen).toBe(5);
  });

  it('합치기는 몇 번을 해도 같은 결과(멱등)이고 순서와 무관하다', async () => {
    const a = newDb('ma');
    const b = newDb('mb');
    await study(a, 6);
    await study(b, 6);
    const da = await docFromDb(a);
    const db2 = await docFromDb(b);
    const ab = mergeDocs(da, db2);
    expect(canon(mergeDocs(ab, db2))).toBe(canon(ab));
    expect(canon(mergeDocs(ab, da))).toBe(canon(ab));
    expect(canon(mergeDocs(db2, da).history)).toBe(canon(ab.history));
    expect(ab.history.length).toBe(da.history.length + db2.history.length);
  });

  it('1MB가 넘어 잘린 파일은 원본 주소에서 받고, Gist가 지워지면 새로 만든다', async () => {
    const gh = fakeGitHub({ truncate: true });
    const a = newDb('tr-a');
    const b = newDb('tr-b');
    await study(a, 6);
    const { gistId } = await syncOnce(a, { token: 'good' }, gh.f);
    expect((await syncOnce(b, { token: 'good', gistId }, gh.f)).pulled).toBeGreaterThan(0);
    gh.gists.delete(gistId);
    const r = await syncOnce(a, { token: 'good', gistId }, gh.f);
    expect(r.pushed).toBe(true);
    expect(r.gistId).not.toBe(gistId);
  });

  it('토큰 오류·권한 부족·오프라인은 알아볼 수 있는 오류로 알린다', async () => {
    const gh = fakeGitHub();
    const d = newDb('err');
    await expect(syncOnce(d, { token: 'bad' }, gh.f)).rejects.toMatchObject({ code: 'token' });
    const forbidden: FetchLike = async () => new Response('{}', { status: 403 });
    await expect(syncOnce(d, { token: 'good' }, forbidden)).rejects.toMatchObject({ code: 'scope' });
    const offline: FetchLike = async () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(syncOnce(d, { token: 'good' }, offline)).rejects.toMatchObject({ code: 'network' });
  });
});
