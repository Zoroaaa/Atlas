import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useProxyUrl } from '../useProxyUrl';
import { useProxyStore } from '@/stores';

describe('useProxyUrl', () => {
  beforeEach(() => {
    useProxyStore.setState({ isEnabled: false });
  });

  it('关闭代理时原样返回外链', () => {
    const { result } = renderHook(() => useProxyUrl());
    expect(result.current('https://www.javbus.com/ABP-123')).toBe('https://www.javbus.com/ABP-123');
  });

  it('开启代理时改写到站内代理地址', () => {
    useProxyStore.setState({ isEnabled: true });
    const { result } = renderHook(() => useProxyUrl());
    expect(result.current('https://www.javbus.com/ABP-123')).toBe('/proxy/https://www.javbus.com/ABP-123');
  });

  it('magnet 与站内相对路径不进入代理', () => {
    useProxyStore.setState({ isEnabled: true });
    const { result } = renderHook(() => useProxyUrl());
    expect(result.current('magnet:?xt=urn:btih:abc')).toBe('magnet:?xt=urn:btih:abc');
    expect(result.current('/main?tab=jav')).toBe('/main?tab=jav');
  });
});
