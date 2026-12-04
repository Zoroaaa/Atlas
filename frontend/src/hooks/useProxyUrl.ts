/**
 * 外部链接代理转换：按全局代理开关把绝对 http(s) 地址改写为站内代理地址。
 *
 * 约束：关闭代理、相对路径与 magnet 等非 http(s) 地址原样返回；
 * 需要跳转第三方内容页的地方统一走这里，避免各组件各写一份判断。
 */
import { useCallback } from 'react';
import { useProxyStore } from '@/stores';
import { convertToProxyUrl } from '@/services/proxy';

/** 返回外链转换函数：代理开启时返回代理地址，否则返回原地址。 */
export function useProxyUrl(): (url: string) => string {
  const isEnabled = useProxyStore((state) => state.isEnabled);

  return useCallback(
    (url: string) => (url && isEnabled ? convertToProxyUrl(url) : url),
    [isEnabled]
  );
}
