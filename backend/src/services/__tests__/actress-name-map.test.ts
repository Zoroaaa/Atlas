import { describe, expect, it } from 'vitest';
import { actressNameKey, normalizeActressKeyword } from '../actress-name-map';

describe('normalizeActressKeyword', () => {
  it('已是日文原名的繁体/旧字体原样透传，不把「庄」转成「荘」', () => {
    expect(normalizeActressKeyword('本庄鈴')).toBe('本庄鈴');
  });

  it('简体输入按映射表转成日文原名', () => {
    expect(normalizeActressKeyword('本庄铃')).toBe('本庄鈴');
  });

  it('纯简体汉字按 opencc 转日文新字体', () => {
    expect(normalizeActressKeyword('波多野结衣')).toBe('波多野結衣');
  });

  it('已是日文原名时透传', () => {
    expect(normalizeActressKeyword('波多野結衣')).toBe('波多野結衣');
    expect(normalizeActressKeyword('三上悠亜')).toBe('三上悠亜');
    expect(normalizeActressKeyword('篠田ゆう')).toBe('篠田ゆう');
    expect(normalizeActressKeyword('JULIA')).toBe('JULIA');
  });

  it('展示名比较忽略空白与大小写', () => {
    expect(actressNameKey(' JULIA ')).toBe('julia');
    expect(actressNameKey('本庄 鈴')).toBe('本庄鈴');
  });
});
