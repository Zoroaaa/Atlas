/**
 * 页内「使用说明」深链：跳到帮助中心对应章节，桌面与手机共用。
 *
 * 约束：只拼接 /help#sectionId，章节 id 必须存在于 helpContent.ts，否则会停留在帮助首页。
 */
import React from 'react';
import { HelpCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface HelpLinkProps {
  sectionId: string;
  /** 自定义文案；默认使用通用「使用说明」 */
  label?: string;
  className?: string;
}

export const HelpLink: React.FC<HelpLinkProps> = ({ sectionId, label, className }) => {
  const { t } = useTranslation('common');
  return (
    <a
      href={`/help#${sectionId}`}
      className={className ?? 'inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-surface-500 transition-colors hover:bg-surface-100 hover:text-surface-700 dark:hover:bg-surface-800 dark:hover:text-surface-200'}
    >
      <HelpCircle className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">{label ?? t('helpLink')}</span>
    </a>
  );
};
