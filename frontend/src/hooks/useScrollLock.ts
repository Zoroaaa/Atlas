/**
 * body 滚动锁：Modal、抽屉、通知面板、图片预览可能多层叠加。
 * 通过引用计数统一持有 body overflow，任意关闭或路由卸载顺序下都由最后一个释放者恢复原值，
 * 避免各层各自快照/回写导致非 LIFO 卸载时残留 overflow:hidden 锁死整页滚动。
 */
import { useEffect } from 'react';

let lockCount = 0;
let savedOverflow = '';

/** 持有一只 body 滚动锁，返回幂等的释放函数。 */
export function lockBodyScroll(): () => void {
  if (lockCount === 0) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  lockCount += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount -= 1;
    if (lockCount === 0) {
      document.body.style.overflow = savedOverflow;
    }
  };
}

/** 弹层打开时锁定 body 滚动，关闭或组件卸载时释放。 */
export function useScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked) return;
    return lockBodyScroll();
  }, [locked]);
}
