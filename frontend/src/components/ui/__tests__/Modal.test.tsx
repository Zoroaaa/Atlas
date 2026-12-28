import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Modal } from '../Modal';

const Harness = ({ withTitle = true }: { withTitle?: boolean }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>打开弹窗</button>
      <Modal isOpen={open} onClose={() => setOpen(false)} title={withTitle ? '测试弹窗' : undefined}>
        <button>第一个</button>
        <button>最后一个</button>
      </Modal>
    </>
  );
};

/** 收藏详情 → 导演作品列表这类多层弹窗叠加场景 */
const NestedHarness = () => {
  const [outerOpen, setOuterOpen] = useState(false);
  const [innerOpen, setInnerOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOuterOpen(true)}>打开外层</button>
      <Modal isOpen={outerOpen} onClose={() => setOuterOpen(false)} title="外层">
        <button onClick={() => setInnerOpen(true)}>打开内层</button>
        <Modal isOpen={innerOpen} onClose={() => setInnerOpen(false)} title="内层">
          <button
            onClick={() => {
              setInnerOpen(false);
              setOuterOpen(false);
            }}
          >
            同时关闭
          </button>
        </Modal>
      </Modal>
    </>
  );
};

describe('Modal 可访问性', () => {
  it('声明 dialog 语义，并用标题作为可访问名称', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('打开弹窗'));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleName('测试弹窗');
    // 打开后焦点进入弹窗，键盘用户不会停留在触发按钮
    await waitFor(() => expect(document.activeElement).toBe(dialog));
  });

  it('无标题时回退到通用对话框名称', () => {
    render(<Harness withTitle={false} />);
    fireEvent.click(screen.getByText('打开弹窗'));

    expect(screen.getByRole('dialog')).toHaveAccessibleName('对话框');
  });

  it('Tab 在首尾可聚焦元素之间循环', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('打开弹窗'));

    // 关闭按钮在标题栏，DOM 顺序上是第一个可聚焦元素
    const first = screen.getByRole('button', { name: '关闭' });
    const last = screen.getByText('最后一个');

    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('Esc 关闭并把焦点归还给触发元素', async () => {
    render(<Harness />);
    const trigger = screen.getByText('打开弹窗');
    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(trigger);
  });
});

describe('Modal 多层弹窗滚动锁', () => {
  it('两层叠加同时关闭后恢复 body 滚动', () => {
    render(<NestedHarness />);
    fireEvent.click(screen.getByText('打开外层'));
    fireEvent.click(screen.getByText('打开内层'));
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.click(screen.getByText('同时关闭'));
    expect(document.body.style.overflow).toBe('');
  });

  it('两层都未关闭时整树卸载（路由跳转）不残留滚动锁', () => {
    const { getByText, unmount } = render(<NestedHarness />);
    fireEvent.click(getByText('打开外层'));
    fireEvent.click(getByText('打开内层'));
    expect(document.body.style.overflow).toBe('hidden');

    // 路由切换先卸载父级弹窗，若各层独立回写快照会把 hidden 重新写回 body
    unmount();
    expect(document.body.style.overflow).toBe('');
  });
});
