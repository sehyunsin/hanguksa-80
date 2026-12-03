import { Component, type ReactNode } from 'react';

/** 화면을 그리다 오류가 나도 빈 화면 대신 안내와 다시 불러오기 버튼을 보여 준다(학습 기록은 기기에 그대로 있음) */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="mx-auto flex min-h-[100dvh] max-w-xl flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="text-5xl">😵</div>
        <h1 className="text-xl font-black">화면을 그리다 문제가 생겼어요</h1>
        <p className="text-sm text-muted">지금까지 푼 기록은 저장돼 있어요. 다시 불러오면 이어서 할 수 있어요.</p>
        <button className="w-full rounded-2xl bg-brand py-3 font-bold text-brandink" onClick={() => location.reload()}>
          다시 불러오기
        </button>
        <button
          className="w-full rounded-2xl border-2 border-line py-3 font-bold text-muted"
          onClick={() => {
            location.hash = '';
            location.reload();
          }}
        >
          홈으로
        </button>
        <details className="w-full text-left text-xs text-muted">
          <summary>오류 내용</summary>
          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap">{String(error.stack ?? error.message)}</pre>
        </details>
      </div>
    );
  }
}
