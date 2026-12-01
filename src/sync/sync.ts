// 기기 간 학습 기록 동기화(GitHub 비밀 Gist).
// 동기화 한 번 = Gist 내용 받기 → 이 기기 기록과 합치기 → 이 기기에 반영 → 바뀐 게 있으면 Gist에 올리기.
// 자동 실행: 앱을 열거나 다시 볼 때, 앱을 떠날 때(바뀐 게 있으면), 공부한 뒤 1분 쉬었을 때.
// 토큰은 이 기기의 localStorage에만 두고 백업 파일·동기화 파일에는 넣지 않는다.
import { useSyncExternalStore } from 'react';
import { db, type StudyDB } from '../db/db';
import { DEFAULT_SETTINGS, type Settings } from '../engine/model';
import { dayKey } from '../engine/util';
import { createGist, decodeDoc, encodeDoc, findGist, readGist, SyncError, writeGist, type FetchLike } from './gist';
import {
  canon,
  combineConfusion,
  combineDaily,
  combineWrong,
  examSig,
  histSig,
  makeDoc,
  mergeDocs,
  mergeSettings,
  newerMastery,
  noId,
  SYNC_TABLES,
  syncSettingsOf,
  wrongSig,
  type SyncDoc,
} from './merge';

// ── 이 기기의 동기화 설정 ─────────────────────────────────
export interface SyncConfig {
  token: string;
  gistId?: string;
  lastSyncAt?: number;
  lastError?: string;
}

const KEY = 'hanguksa-sync';
let memConfig: SyncConfig | null = null;

// localStorage가 기준. 메모리 값은 localStorage를 아예 쓸 수 없을 때만 쓴다
// (저장소에서 지운 설정이 메모리에서 되살아나지 않도록).
export function loadConfig(): SyncConfig | null {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return memConfig;
    const s = ls.getItem(KEY);
    return s ? (JSON.parse(s) as SyncConfig) : null;
  } catch {
    return memConfig;
  }
}

function saveConfig(c: SyncConfig | null) {
  memConfig = c;
  try {
    if (c) globalThis.localStorage?.setItem(KEY, JSON.stringify(c));
    else globalThis.localStorage?.removeItem(KEY);
  } catch {
    /* 메모리에만 유지 */
  }
  emit();
}

// ── 핵심: 한 번 동기화(테스트 가능) ───────────────────────
export async function docFromDb(d: StudyDB): Promise<SyncDoc> {
  const [mastery, history, wrongs, confusions, daily, exams, settings] = await Promise.all([
    d.mastery.toArray(),
    d.history.toArray(),
    d.wrongs.toArray(),
    d.confusions.toArray(),
    d.daily.toArray(),
    d.exams.toArray(),
    d.settings.get('main'),
  ]);
  return makeDoc({ mastery, history, wrongs, confusions, daily, exams, settings });
}

let applying = false;

/** 받은 문서를 이 기기 기록에 합쳐 넣는다(지금 기기 값과 다시 합치므로 동기화 중에 공부한 내용도 지워지지 않음). 바뀐 행 수 반환 */
export async function applyRemote(d: StudyDB, remote: SyncDoc): Promise<number> {
  let changed = 0;
  applying = true;
  try {
    await d.transaction('rw', SYNC_TABLES.map((t) => d.table(t)), async () => {
      const mastery = new Map((await d.mastery.toArray()).map((m) => [m.conceptId, m]));
      const putM = remote.mastery.filter((r) => {
        const cur = mastery.get(r.conceptId);
        return !cur || (newerMastery(cur, r) === r && canon(cur) !== canon(r));
      });
      if (putM.length) await d.mastery.bulkPut(putM);

      const hist = new Set((await d.history.toArray()).map(histSig));
      const addH = remote.history.filter((h) => !hist.has(histSig(h))).map(noId);
      if (addH.length) await d.history.bulkAdd(addH);

      const wrongs = new Map((await d.wrongs.toArray()).map((w) => [wrongSig(w), w]));
      let wChanged = 0;
      for (const r of remote.wrongs) {
        const cur = wrongs.get(wrongSig(r));
        if (!cur) {
          await d.wrongs.add(noId(r));
          wChanged++;
        } else {
          const c = combineWrong(cur, r);
          if (canon(c) !== canon(cur)) {
            await d.wrongs.put({ ...c, id: cur.id });
            wChanged++;
          }
        }
      }

      const conf = new Map((await d.confusions.toArray()).map((c) => [c.pair, c]));
      const putC = remote.confusions
        .map((r) => (conf.has(r.pair) ? combineConfusion(conf.get(r.pair)!, r) : r))
        .filter((c) => !conf.has(c.pair) || canon(c) !== canon(conf.get(c.pair)));
      if (putC.length) await d.confusions.bulkPut(putC);

      const daily = new Map((await d.daily.toArray()).map((x) => [x.day, x]));
      const putD = remote.daily
        .map((r) => (daily.has(r.day) ? combineDaily(daily.get(r.day)!, r) : r))
        .filter((x) => !daily.has(x.day) || canon(x) !== canon(daily.get(x.day)));
      if (putD.length) await d.daily.bulkPut(putD);

      const exams = new Set((await d.exams.toArray()).map(examSig));
      const addE = remote.exams.filter((e) => !exams.has(examSig(e))).map(noId);
      if (addE.length) await d.exams.bulkAdd(addE);

      let sChanged = 0;
      if (remote.settings) {
        const cur: Settings = (await d.settings.get('main')) ?? DEFAULT_SETTINGS(dayKey());
        const merged = mergeSettings(syncSettingsOf(cur), remote.settings)!;
        if (canon(merged) !== canon(syncSettingsOf(cur))) {
          // 화면 테마는 기기마다 따로
          await d.settings.put({ ...cur, ...merged, id: 'main', theme: cur.theme });
          sChanged = 1;
        }
      }
      changed = putM.length + addH.length + wChanged + putC.length + putD.length + addE.length + sChanged;
    });
  } finally {
    applying = false;
  }
  return changed;
}

export interface SyncResult {
  gistId: string;
  /** 다른 기기에서 받아 반영한 행 수 */
  pulled: number;
  /** Gist에 올렸는지 */
  pushed: boolean;
}

export async function syncOnce(d: StudyDB, cfg: SyncConfig, f: FetchLike): Promise<SyncResult> {
  let gistId = cfg.gistId ?? (await findGist(f, cfg.token));
  let text = gistId ? await readGist(f, cfg.token, gistId) : null;
  if (text === 'missing') {
    // 동기화 Gist가 지워졌으면 다시 찾고, 없으면 새로 만든다
    gistId = await findGist(f, cfg.token);
    text = gistId ? await readGist(f, cfg.token, gistId) : null;
    if (text === 'missing') text = null;
  }
  // 정렬을 다시 맞춰 비교(내용이 같으면 올리지 않도록)
  const remote = text ? makeDoc(await decodeDoc(text)) : null;
  const local = await docFromDb(d);
  const merged = remote ? mergeDocs(local, remote) : local;
  const mergedKey = canon(merged);
  const pulled = remote && mergedKey !== canon(local) ? await applyRemote(d, remote) : 0;
  let pushed = false;
  if (!remote || mergedKey !== canon(remote)) {
    const content = await encodeDoc(merged);
    if (gistId) await writeGist(f, cfg.token, gistId, content);
    else gistId = await createGist(f, cfg.token, content);
    pushed = true;
  }
  return { gistId: gistId!, pulled, pushed };
}

// ── 앱에서 쓰는 부분: 상태·자동 실행 ─────────────────────
export interface SyncStatus {
  configured: boolean;
  running: boolean;
  lastSyncAt?: number;
  error?: string;
  lastPulled?: number;
}

const listeners = new Set<() => void>();
let running: Promise<void> | null = null;
let again = false;
let dirty = false;
let lastPulled: number | undefined;
let status: SyncStatus = { configured: false, running: false };

function emit() {
  const c = loadConfig();
  status = { configured: !!c?.token, running: !!running, lastSyncAt: c?.lastSyncAt, error: c?.lastError, lastPulled };
  listeners.forEach((l) => l());
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
  );
}

const realFetch: FetchLike = (url, init) => globalThis.fetch(url, init);

export function syncNow(d: StudyDB = db, f: FetchLike = realFetch): Promise<void> {
  const cfg = loadConfig();
  if (!cfg?.token) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  dirty = false;
  running = (async () => {
    try {
      const r = await syncOnce(d, cfg, f);
      lastPulled = r.pulled;
      const cur = loadConfig();
      if (cur?.token === cfg.token) saveConfig({ ...cur, gistId: r.gistId, lastSyncAt: Date.now(), lastError: undefined });
    } catch (e) {
      dirty = true;
      const msg = e instanceof SyncError ? e.message : `동기화하지 못했어요: ${(e as Error).message}`;
      const cur = loadConfig();
      if (cur?.token === cfg.token) saveConfig({ ...cur, lastError: msg });
    }
  })();
  emit();
  return running.finally(() => {
    running = null;
    emit();
    if (again) {
      again = false;
      void syncNow(d, f);
    }
  });
}

/** 토큰을 넣고 첫 동기화. 실패하면 연결하지 않는다 */
export async function connectSync(token: string, d: StudyDB = db, f: FetchLike = realFetch): Promise<SyncResult> {
  const t = token.trim();
  if (!t) throw new SyncError('token', '토큰을 붙여 넣어 주세요.');
  const r = await syncOnce(d, { token: t }, f);
  lastPulled = r.pulled;
  saveConfig({ token: t, gistId: r.gistId, lastSyncAt: Date.now() });
  return r;
}

/** 이 기기만 연결 끊기(Gist와 다른 기기의 기록은 그대로) */
export function disconnectSync() {
  lastPulled = undefined;
  saveConfig(null);
}

let timer: ReturnType<typeof setTimeout> | undefined;
let inited = false;

function markDirty() {
  if (applying || !loadConfig()?.token) return;
  dirty = true;
  clearTimeout(timer);
  // 공부를 멈추고 1분 지나면 올린다(문제마다 올리지 않도록)
  timer = setTimeout(() => void syncNow(), 60_000);
}

export function initAutoSync() {
  emit();
  if (inited || typeof document === 'undefined') return;
  inited = true;
  for (const t of SYNC_TABLES) {
    const table = db.table(t);
    table.hook('creating', () => void markDirty());
    table.hook('updating', () => void markDirty());
    table.hook('deleting', () => void markDirty());
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (Date.now() - (loadConfig()?.lastSyncAt ?? 0) > 15_000) void syncNow();
    } else if (dirty) {
      clearTimeout(timer);
      void syncNow();
    }
  });
  window.addEventListener('online', () => dirty && void syncNow());
  setTimeout(() => void syncNow(), 1000);
}
