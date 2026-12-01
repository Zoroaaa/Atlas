/**
 * TOP250 名次变化：正数=上升、负数=下降；没有上一期快照时不标记，避免整榜被当成新上榜。
 */
import { describe, it, expect } from 'vitest';
import { applyTop250Changes } from '../ranking-archive';

const items = [
  { code: 'A-001', rank: 1 },
  { code: 'A-002', rank: 2 },
  { code: 'A-003', rank: 3 },
];

describe('applyTop250Changes', () => {
  it('没有可比快照时不加任何标记', () => {
    expect(applyTop250Changes(items, null)).toEqual(items);
  });

  it('名次上升返回正数，下降返回负数', () => {
    const result = applyTop250Changes(items, new Map([
      ['A-001', 5],
      ['A-002', 1],
    ]));
    expect(result[0].change).toBe(4);
    expect(result[1].change).toBe(-1);
  });

  it('上一期未上榜的条目标记为 isNew', () => {
    const result = applyTop250Changes(items, new Map([
      ['A-001', 1],
      ['A-002', 2],
    ]));
    expect(result[2].isNew).toBe(true);
    expect(result[2].change).toBeUndefined();
  });
});
