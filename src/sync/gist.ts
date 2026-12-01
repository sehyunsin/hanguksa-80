// GitHub 비밀 Gist를 저장소로 쓰는 작은 클라이언트.
// 토큰은 'gist' 권한만 있는 개인 토큰(사용자가 GitHub에서 직접 만들어 기기마다 붙여 넣음).
// 내용은 gzip으로 줄여 base64로 저장(학습 기록이 수 MB까지 늘어도 Gist API 한도 안에 들도록).
import { isSyncDoc, type SyncDoc } from './merge';

export const SYNC_FILE = 'hanguksa-80-sync.txt';
export const SYNC_DESCRIPTION = '한국사 80 학습 기록 동기화 — 앱이 자동으로 관리해요(지우면 기기 간 연동이 끊겨요)';
const API = 'https://api.github.com';
const PREFIX = 'H80SYNC1:';

export type SyncErrorCode = 'token' | 'scope' | 'network' | 'rate' | 'server' | 'format' | 'missing';
export class SyncError extends Error {
  constructor(
    public code: SyncErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

async function call<T>(f: FetchLike, token: string, path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await f(API + path, {
      ...init,
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  } catch {
    throw new SyncError('network', '인터넷에 연결되지 않아 동기화하지 못했어요. 연결되면 다시 시도해요.');
  }
  if (res.status === 401) throw new SyncError('token', '토큰이 올바르지 않거나 만료됐어요. GitHub에서 새 토큰을 만들어 다시 연결해 주세요.');
  if (res.status === 403 || res.status === 429) {
    if (res.headers.get('x-ratelimit-remaining') === '0') throw new SyncError('rate', 'GitHub 요청 한도에 걸렸어요. 잠시 뒤 다시 시도해요.');
    throw new SyncError('scope', "이 토큰에는 'gist' 권한이 없어요. 'gist'를 체크해서 토큰을 다시 만들어 주세요.");
  }
  if (res.status === 404) throw new SyncError('missing', '동기화 Gist를 찾지 못했어요.');
  if (!res.ok) throw new SyncError('server', `GitHub 응답 오류(${res.status}). 잠시 뒤 다시 시도해요.`);
  return (await res.json()) as T;
}

interface GistFile {
  filename: string;
  content?: string;
  truncated?: boolean;
  raw_url?: string;
}
interface Gist {
  id: string;
  files: Record<string, GistFile>;
}

/** 이 계정에서 동기화용 Gist 찾기(없으면 null) */
export async function findGist(f: FetchLike, token: string): Promise<string | null> {
  for (let page = 1; page <= 10; page++) {
    const list = await call<Gist[]>(f, token, `/gists?per_page=100&page=${page}`);
    const hit = list.find((g) => g.files && SYNC_FILE in g.files);
    if (hit) return hit.id;
    if (list.length < 100) return null;
  }
  return null;
}

export async function createGist(f: FetchLike, token: string, content: string): Promise<string> {
  const g = await call<Gist>(f, token, '/gists', {
    method: 'POST',
    body: JSON.stringify({ description: SYNC_DESCRIPTION, public: false, files: { [SYNC_FILE]: { content } } }),
  });
  return g.id;
}

/** Gist의 동기화 파일 내용. Gist가 지워졌으면 'missing' */
export async function readGist(f: FetchLike, token: string, id: string): Promise<string | null | 'missing'> {
  let g: Gist;
  try {
    g = await call<Gist>(f, token, `/gists/${id}`);
  } catch (e) {
    if (e instanceof SyncError && e.code === 'missing') return 'missing';
    throw e;
  }
  const file = g.files?.[SYNC_FILE];
  if (!file) return null;
  if (!file.truncated) return file.content ?? null;
  // 1MB가 넘으면 API 응답이 잘리므로 원본 주소에서 받는다
  try {
    const res = await f(file.raw_url!, { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    return await res.text();
  } catch {
    throw new SyncError('network', '동기화 파일을 받지 못했어요. 잠시 뒤 다시 시도해요.');
  }
}

export async function writeGist(f: FetchLike, token: string, id: string, content: string): Promise<void> {
  await call<Gist>(f, token, `/gists/${id}`, { method: 'PATCH', body: JSON.stringify({ files: { [SYNC_FILE]: { content } } }) });
}

// ── 압축 ────────────────────────────────────────────────
async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([data as BlobPart]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function encodeDoc(doc: SyncDoc): Promise<string> {
  const gz = await pipe(new TextEncoder().encode(JSON.stringify(doc)), new CompressionStream('gzip'));
  return PREFIX + toB64(gz);
}

export async function decodeDoc(text: string): Promise<SyncDoc> {
  let doc: unknown;
  try {
    const json = text.startsWith(PREFIX) ? new TextDecoder().decode(await pipe(fromB64(text.slice(PREFIX.length).trim()), new DecompressionStream('gzip'))) : text;
    doc = JSON.parse(json);
  } catch {
    throw new SyncError('format', '동기화 파일을 읽지 못했어요(형식 오류). GitHub의 동기화 Gist를 직접 고치지 마세요.');
  }
  if (!isSyncDoc(doc)) throw new SyncError('format', '이 앱의 동기화 파일이 아니에요.');
  return doc;
}
