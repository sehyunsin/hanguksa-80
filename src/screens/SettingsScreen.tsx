import { useRef, useState } from 'react';
import { exportBackup, importBackup, resetAll, savePlan, saveSettings } from '../db/repo';
import { daysBetween } from '../engine/util';
import { useSettings } from '../ui/hooks';
import { Button, Card, Header, Icon, Section, cx } from '../ui/kit';
import { back, go } from '../ui/router';
import { SyncError } from '../sync/gist';
import { connectSync, disconnectSync, loadConfig, syncNow, useSyncStatus } from '../sync/sync';

const TOKEN_URL = 'https://github.com/settings/tokens/new?scopes=gist&description=hanguksa-80%20sync';

export default function SettingsScreen() {
  const s = useSettings();
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState('');
  if (!s) return null;
  const total = daysBetween(s.startDate, s.examDate);

  const doExport = async () => {
    const data = await exportBackup();
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `hanguksa-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    setMsg('백업 파일을 저장했어요. 클라우드 드라이브 등 안전한 곳에 보관하세요.');
  };
  const doImport = async (f: File) => {
    try {
      const json = JSON.parse(await f.text());
      if (!confirm('지금 기기의 학습 기록을 백업 파일 내용으로 바꿉니다. 계속할까요?')) return;
      const { counts } = await importBackup(json);
      setMsg(
        `복원 완료: 개념 기록 ${counts.mastery}개, 응답 기록 ${counts.history}개, 시험 ${counts.exams}회` +
          (loadConfig() ? ' · 연동이 켜져 있어 다른 기기 기록과 합쳐져요.' : ''),
      );
    } catch (e) {
      setMsg(`복원 실패: ${(e as Error).message}`);
    }
  };

  return (
    <div>
      <Header title="설정" onBack={() => back('')} />
      <Section title="학습 계획">
        <Card className="space-y-3">
          <Field label="학습 시작일">
            <input type="date" value={s.startDate} onChange={(e) => e.target.value && savePlan({ startDate: e.target.value })} className="rounded-xl border border-line bg-card px-3 py-2" />
          </Field>
          <Field label="시험일">
            <input type="date" value={s.examDate} onChange={(e) => e.target.value && savePlan({ examDate: e.target.value })} className="rounded-xl border border-line bg-card px-3 py-2" />
          </Field>
          <div className="text-xs text-muted">학습 기간 {total}일 · 기간이 바뀌면 단원 일정과 하루 분량이 자동으로 다시 계산돼요. 제82회 시험은 2027-02-13(토, 공식 공지 확인).</div>
          <Field label="하루 목표(분)">
            <select value={s.dailyMinutes} onChange={(e) => savePlan({ dailyMinutes: Number(e.target.value) })} className="rounded-xl border border-line bg-card px-3 py-2">
              {[40, 60, 80, 100, 120].map((n) => (
                <option key={n} value={n}>
                  {n}분
                </option>
              ))}
            </select>
          </Field>
          <Field label="한 세션 길이">
            <select value={s.sessionMinutes} onChange={(e) => savePlan({ sessionMinutes: Number(e.target.value) })} className="rounded-xl border border-line bg-card px-3 py-2">
              {[5, 10, 15, 20].map((n) => (
                <option key={n} value={n}>
                  약 {n}분
                </option>
              ))}
            </select>
          </Field>
        </Card>
      </Section>

      <Section title="PC·휴대폰 학습 기록 연동">
        <SyncCard />
      </Section>

      <Section title="화면">
        <Card>
          <div className="grid grid-cols-3 gap-2">
            {(['system', 'light', 'dark'] as const).map((t) => (
              <button key={t} onClick={() => saveSettings({ theme: t })} className={cx('rounded-xl border-2 py-2 text-sm font-bold', s.theme === t ? 'border-brand bg-brand2 text-brand' : 'border-line')}>
                {t === 'system' ? '기기 설정' : t === 'light' ? '라이트' : '다크'}
              </button>
            ))}
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={s.askCause} onChange={(e) => savePlan({ askCause: e.target.checked })} />
            오답 후 원인 고르기 버튼 보이기
          </label>
        </Card>
      </Section>

      <Section title="백업과 복원">
        <Card className="space-y-2">
          <p className="text-sm text-muted">학습 기록은 이 기기의 브라우저에 저장돼요(위의 연동을 켜면 GitHub에도 모여요). 브라우저 데이터 삭제나 기기 교체에 대비해 가끔 백업 파일도 저장해 두세요. (등록한 기출 PDF는 용량 때문에 백업에서 제외 — 공식 자료실에서 다시 받을 수 있어요)</p>
          <Button className="w-full" onClick={doExport}>
            <Icon name="download" size={18} /> 백업 파일 저장(JSON)
          </Button>
          <Button variant="outline" className="w-full" onClick={() => fileRef.current?.click()}>
            <Icon name="upload" size={18} /> 백업 파일에서 복원
          </Button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && doImport(e.target.files[0])} />
          {msg && <div className="rounded-xl bg-card2 p-2 text-sm">{msg}</div>}
        </Card>
      </Section>

      <Section title="정보">
        <Card onClick={() => go('about')}>
          <div className="font-bold">자료 현황 · 출처 · 미확보 목록</div>
          <div className="text-sm text-muted">콘텐츠 검증 상태와 공식 자료 확보 범위를 확인해요.</div>
        </Card>
        <Button
          variant="ghost"
          className="mt-4 w-full text-bad"
          onClick={async () => {
            if (!confirm('모든 학습 기록을 삭제합니다. 되돌릴 수 없어요. 먼저 백업하셨나요?')) return;
            if (loadConfig() && !confirm('PC·휴대폰 연동도 이 기기에서 끊어요(다른 기기와 GitHub의 기록은 남아 있어요). 계속할까요?')) return;
            if (!confirm('정말 삭제할까요?')) return;
            disconnectSync();
            await resetAll();
            go('');
          }}
        >
          모든 학습 기록 초기화
        </Button>
      </Section>
    </div>
  );
}

function SyncCard() {
  const st = useSyncStatus();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const when = (t: number) => new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  const connect = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await connectSync(token);
      setToken('');
      setMsg(r.pulled ? `연결했어요. 다른 기기의 기록을 합쳤어요(${r.pulled}건).` : '연결했어요. 이 기기의 기록을 올렸어요. 다른 기기에서도 연결하면 같은 기록을 써요.');
    } catch (e) {
      setMsg(e instanceof SyncError ? e.message : `연결하지 못했어요: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  if (!st.configured)
    return (
      <Card className="space-y-2">
        <p className="text-sm">PC와 휴대폰의 학습 기록을 내 GitHub 계정의 <b>비밀 Gist</b> 하나에 모아 자동으로 맞춰요. 기기마다 처음 한 번만 연결하면 돼요.</p>
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>
            <a href={TOKEN_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand underline">
              GitHub 토큰 만들기
            </a>
            를 열어 로그인 → <b>gist</b>만 체크된 그대로, 만료일(Expiration)은 시험일 이후로 고르고 <b>Generate token</b>
          </li>
          <li>나온 토큰(ghp_로 시작)을 복사해 아래에 붙여 넣고 <b>연결</b></li>
          <li>다른 기기에서도 같은 방법으로 연결(토큰은 기기마다 새로 만들어도 돼요)</li>
        </ol>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="ghp_…"
          aria-label="GitHub 토큰"
          className="w-full rounded-xl border border-line bg-card px-3 py-2"
        />
        <Button className="w-full" onClick={connect} disabled={busy || !token.trim()}>
          {busy ? '연결 중…' : '연결'}
        </Button>
        {msg && <div className="rounded-xl bg-card2 p-2 text-sm">{msg}</div>}
        <p className="text-xs text-muted">
          토큰은 이 기기 브라우저에만 저장되고 백업 파일에는 들어가지 않아요. 비밀 Gist는 목록·검색에 나오지 않지만 암호화된 것은 아니라서, 주소를 아는 사람은 학습 기록(개인정보 없음)을 볼 수 있어요. 등록한 기출 PDF, 진행 중인 세션, 화면 테마는 기기마다 따로예요.
        </p>
      </Card>
    );

  return (
    <Card className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-bold">연결됨</span>
        <span className="text-xs text-muted">{st.running ? '동기화 중…' : st.lastSyncAt ? `마지막 동기화 ${when(st.lastSyncAt)}` : ''}</span>
      </div>
      {st.error && <div className="rounded-xl bg-bad2 p-2 text-sm text-bad">{st.error}</div>}
      {msg && <div className="rounded-xl bg-card2 p-2 text-sm">{msg}</div>}
      <p className="text-sm text-muted">앱을 열 때, 다른 앱으로 넘어갈 때, 공부를 멈추고 1분 뒤에 자동으로 맞춰요. 기기를 바꾸기 직전에 ‘지금 동기화’를 누르면 가장 확실해요.</p>
      <div className="grid grid-cols-2 gap-2">
        <Button
          onClick={async () => {
            setMsg('');
            await syncNow();
          }}
          disabled={st.running}
        >
          지금 동기화
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            if (confirm('이 기기의 연동만 끊어요. 이 기기와 다른 기기, GitHub의 학습 기록은 그대로 남아요. 계속할까요?')) {
              disconnectSync();
              setMsg('');
            }
          }}
        >
          연결 끊기
        </Button>
      </div>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center justify-between gap-3">
      <span className="text-sm font-semibold">{label}</span>
      {children}
    </label>
  );
}
