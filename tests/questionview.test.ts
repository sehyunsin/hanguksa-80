import { describe, expect, it } from 'vitest';
import { CONCEPTS } from '../src/content';
import { Balancer, genOrder, type Question } from '../src/engine/questions';
import { mulberry32 } from '../src/engine/util';
import { pickedOrderItems } from '../src/ui/QuestionView';

describe('순서 배열 입력', () => {
  // 실제 오류: 순서 배열 문제가 연달아 나오면 앞 문제에서 누른 보기(id)가 다음 문제 화면에 남아 빈 화면이 됐다
  const ctx = { rng: mulberry32(7), balancer: new Balancer() };
  const qs: Question[] = [];
  for (const c of CONCEPTS) {
    const q = genOrder(c, ctx);
    if (q && !qs.some((p) => p.orderItems!.some((x) => q.orderItems!.some((y) => y.id === x.id)))) qs.push(q);
    if (qs.length === 2) break;
  }
  const [a, b] = qs;

  it('앞 문제에서 누른 보기가 남아 있어도 다음 문제 화면이 깨지지 않는다', () => {
    const stale = a.correctOrder!;
    expect(() => pickedOrderItems(stale, b.orderItems!)).not.toThrow();
    expect(pickedOrderItems(stale, b.orderItems!)).toEqual([]);
  });

  it('누른 순서대로 이 문제의 보기만, 한 번씩 돌려준다', () => {
    const [x, y] = b.orderItems!;
    const got = pickedOrderItems([y.id, a.orderItems![0].id, x.id, y.id], b.orderItems!);
    expect(got.map((g) => g.id)).toEqual([y.id, x.id]);
    expect(got[0].text).toBe(y.text);
  });
});
