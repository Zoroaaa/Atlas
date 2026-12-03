import { describe, expect, it } from 'vitest';
import { selectFinalCycles } from '../ranking-history';

const at = (iso: string) => new Date(iso).getTime();

describe('selectFinalCycles', () => {
  it('周榜只保留周日终榜，并过滤周中快照', () => {
    const rows = [
      { snapshot_key: 'w47-sun', snapshot_at: at('2026-11-22T12:00:00+08:00'), item_count: 60 },
      { snapshot_key: 'w47-sat', snapshot_at: at('2026-11-21T12:00:00+08:00'), item_count: 9 },
      { snapshot_key: 'w46-sun', snapshot_at: at('2026-11-15T12:00:00+08:00'), item_count: 60 },
    ];

    expect(selectFinalCycles(rows, 'weekly').map((item) => item.snapshotKey)).toEqual([
      'w47-sun',
      'w46-sun',
    ]);
  });

  it('月榜只保留月末终榜', () => {
    const rows = [
      { snapshot_key: 'm11-end', snapshot_at: at('2026-11-30T12:00:00+08:00'), item_count: 60 },
      { snapshot_key: 'm11-mid', snapshot_at: at('2026-11-20T12:00:00+08:00'), item_count: 5 },
      { snapshot_key: 'm12-mid', snapshot_at: at('2026-12-02T12:00:00+08:00'), item_count: 60 },
    ];

    expect(selectFinalCycles(rows, 'monthly').map((item) => item.snapshotKey)).toEqual(['m11-end']);
  });

  it('同一周期出现多条终榜时只保留最新一条', () => {
    const rows = [
      { snapshot_key: 'w47-sun-late', snapshot_at: at('2026-11-22T23:00:00+08:00'), item_count: 60 },
      { snapshot_key: 'w47-sun-early', snapshot_at: at('2026-11-22T01:00:00+08:00'), item_count: 60 },
    ];

    const cycles = selectFinalCycles(rows, 'weekly');
    expect(cycles).toHaveLength(1);
    expect(cycles[0].snapshotKey).toBe('w47-sun-late');
  });
});
