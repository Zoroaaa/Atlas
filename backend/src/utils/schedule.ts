/**
 * 定时任务调度辅助：东八区时间换算与确定性抖动。
 *
 * 为什么用确定性抖动：Worker cron 最小粒度是 1 分钟，没有「随机时刻」触发器；
 * 若按「上次执行时间 + 间隔」判断，任务耗时跨分钟或失败会重复触发。
 * 这里用「日期 + 任务 + 窗口」哈希出固定偏移，同一分钟重复检查结果一致，无需持久化调度状态。
 */

/** 东八区「当天第几分钟」与日期键（YYYY-MM-DD） */
export function shanghaiTick(now = Date.now()): { minuteOfDay: number; dateKey: string } {
  const date = new Date(now + 8 * 3600_000);
  return {
    minuteOfDay: date.getUTCHours() * 60 + date.getUTCMinutes(),
    dateKey: date.toISOString().slice(0, 10),
  };
}

/** 确定性抖动：返回 [-spreadMinutes, spreadMinutes] 内的整数分钟偏移 */
export function deterministicJitter(seed: string, spreadMinutes: number): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % (spreadMinutes * 2 + 1)) - spreadMinutes;
}

/**
 * 每 slotMinutes 分钟的窗口是否到点：窗口内偏移由「日期 + seed」决定。
 *
 * 一个窗口只会命中一个分钟，任务跑多久都不会在下一分钟再次命中，天然不会重复触发；
 * 上一个窗口没跑完时，下一窗口的到点由 cron_locks 租约兜底跳过。
 */
export function dueSlot(
  now: number,
  slotMinutes: number,
  seed: string,
  spreadMinutes: number
): boolean {
  const { minuteOfDay, dateKey } = shanghaiTick(now);
  const slot = Math.floor(minuteOfDay / slotMinutes);
  const target = slot * slotMinutes + deterministicJitter(`${dateKey}:${seed}:${slot}`, spreadMinutes);
  return minuteOfDay === (target + 1440) % 1440;
}
