/**
 * JavDB 会话与同步：查看登录状态、生成一次性上传码、手动触发抓取、查看执行日志。
 *
 * 约束：cookie 明文不会出现在这里，接口只返回状态与一次性上传码；
 * 手动触发是异步的，提交后需要刷新日志才能看到结果。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, RefreshCw, Trash2, Copy, CheckCircle2, AlertTriangle, Play, X } from 'lucide-react';
import {
  javdbSessionApi,
  ApiError,
  type JavdbSessionStatus,
  type JavdbProbeResult,
  type JavdbSyncJob,
  type JavdbSyncLogDetail,
  type JavdbSyncLogPage,
} from '@/services/api';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/hooks/useNotification';
import { useTranslation } from 'react-i18next';

const PAGE_SIZE = 20;

/** 手动任务顺序：有码在前（匿名可跑），无码与 TOP250 需要登录 */
const MANUAL_JOBS: JavdbSyncJob[] = [
  'censored-week',
  'censored-month',
  'uncensored-week',
  'uncensored-month',
  'top250',
  'upcoming',
];

/** 需要登录态的任务：无码榜与 TOP250；有码与即将发售匿名即可 */
const NEEDS_LOGIN = new Set<JavdbSyncJob>(['uncensored-week', 'uncensored-month', 'top250']);

function formatTime(value: number | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}

/** JavDB 会话：无码榜、TOP250 与即将发售都依赖这里的登录 cookie */
export const JavdbSessionTab: React.FC = () => {
  const toast = useToast();
  const { t } = useTranslation(['admin']);

  const [status, setStatus] = useState<JavdbSessionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [expiresAt, setExpiresAt] = useState(0);
  const [probe, setProbe] = useState<JavdbProbeResult | null>(null);
  const [cookieInput, setCookieInput] = useState('');
  const [savingCookie, setSavingCookie] = useState(false);

  const [logs, setLogs] = useState<JavdbSyncLogPage | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [jobFilter, setJobFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [detail, setDetail] = useState<JavdbSyncLogDetail | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setStatus(await javdbSessionApi.getStatus());
    } catch {
      toast.error(t('admin:javdbSession.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [toast, t]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      setLogs(
        await javdbSessionApi.listLogs({
          page,
          pageSize: PAGE_SIZE,
          job: jobFilter || undefined,
          status: statusFilter || undefined,
        })
      );
    } catch {
      toast.error(t('admin:javdbSession.logsFailed'));
    } finally {
      setLogsLoading(false);
    }
  }, [page, jobFilter, statusFilter, toast, t]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadLogs(); }, [loadLogs]);

  const createToken = async () => {
    setBusy(true);
    try {
      const result = await javdbSessionApi.createUploadToken();
      setToken(result.token);
      setExpiresAt(result.expiresAt);
    } catch {
      toast.error(t('admin:javdbSession.tokenFailed'));
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    try {
      await javdbSessionApi.clear();
      setToken('');
      toast.success(t('admin:javdbSession.cleared'));
      await load();
    } catch {
      toast.error(t('admin:javdbSession.clearFailed'));
    } finally {
      setBusy(false);
    }
  };

  const runProbe = async () => {
    setBusy(true);
    try {
      const result = await javdbSessionApi.probe();
      setProbe(result);
      if (result.blocked) toast.error(t('admin:javdbSession.probeBlocked'));
      else if (result.itemCount > 0) toast.success(t('admin:javdbSession.probeOk'));
      else toast.error(t('admin:javdbSession.probeEmpty'));
    } catch {
      toast.error(t('admin:javdbSession.probeFailed'));
    } finally {
      setBusy(false);
    }
  };

  const saveCookie = async () => {
    if (!cookieInput.trim()) return;
    setSavingCookie(true);
    try {
      await javdbSessionApi.saveCookie(cookieInput.trim());
      setCookieInput('');
      toast.success(t('admin:javdbSession.cookieSaved'));
      await load();
    } catch (err) {
      // Cookie 未登录时后端返回 INVALID_COOKIE，需要给出与“保存失败”不同的提示
      toast.error(
        err instanceof ApiError && err.code === 'INVALID_COOKIE'
          ? t('admin:javdbSession.cookieInvalid')
          : t('admin:javdbSession.cookieSaveFailed')
      );
    } finally {
      setSavingCookie(false);
    }
  };

  const trigger = async (job: JavdbSyncJob) => {
    setBusy(true);
    try {
      await javdbSessionApi.trigger(job);
      toast.success(t('admin:javdbSession.triggerDone'));
      await loadLogs();
    } catch {
      toast.error(t('admin:javdbSession.triggerFailed'));
    } finally {
      setBusy(false);
    }
  };

  const openDetail = async (id: number) => {
    try {
      setDetail(await javdbSessionApi.getLog(id));
    } catch {
      toast.error(t('admin:javdbSession.logsFailed'));
    }
  };

  const command = token ? `node scripts/javdb/capture-session.mjs --token ${token}` : '';

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
      toast.success(t('admin:javdbSession.copied'));
    } catch {
      toast.error(t('admin:javdbSession.copyFailed'));
    }
  };

  const expired = Boolean(status?.expiresAt && status.expiresAt < Date.now());

  const statusBadge = (value: string) => {
    const tone: Record<string, string> = {
      success: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400',
      partial: 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400',
      failed: 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400',
      skipped: 'bg-slate-100 text-slate-600 dark:bg-slate-700/40 dark:text-slate-300',
    };
    return (
      <span className={`rounded px-2 py-0.5 text-xs ${tone[value] ?? tone.skipped}`}>
        {t(`admin:javdbSession.status.${value}`, { defaultValue: value })}
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-slate-100">
              <KeyRound className="h-4 w-4" />
              {t('admin:javdbSession.title')}
            </h3>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {t('admin:javdbSession.desc')}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        <dl className="mt-5 grid gap-4 sm:grid-cols-3">
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">{t('admin:javdbSession.stateLabel')}</dt>
            <dd className="mt-1 flex items-center gap-1.5 text-sm font-medium">
              {status?.disabled ? (
                <span className="text-amber-600 dark:text-amber-400">{t('admin:javdbSession.stateDisabled')}</span>
              ) : status?.configured ? (
                expired ? (
                  <span className="text-rose-600 dark:text-rose-400">{t('admin:javdbSession.stateExpired')}</span>
                ) : (
                  <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" />
                    {t('admin:javdbSession.stateReady')}
                  </span>
                )
              ) : (
                <span className="flex items-center gap-1 text-rose-600 dark:text-rose-400">
                  <AlertTriangle className="h-4 w-4" />
                  {t('admin:javdbSession.stateMissing')}
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">{t('admin:javdbSession.updatedAt')}</dt>
            <dd className="mt-1 text-sm text-slate-700 dark:text-slate-300">{formatTime(status?.updatedAt ?? null)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500 dark:text-slate-400">{t('admin:javdbSession.expiresAt')}</dt>
            <dd className="mt-1 text-sm text-slate-700 dark:text-slate-300">{formatTime(status?.expiresAt ?? null)}</dd>
          </div>
        </dl>

        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          {t('admin:javdbSession.autoRefreshHint')}
        </p>

        <div className="mt-5 flex flex-wrap gap-2">
          <Button size="sm" onClick={createToken} disabled={busy || status?.disabled}>
            <KeyRound className="h-4 w-4" />
            {t('admin:javdbSession.getCookie')}
          </Button>
          <Button variant="outline" size="sm" onClick={clear} disabled={busy || !status?.configured}>
            <Trash2 className="h-4 w-4" />
            {t('admin:javdbSession.clear')}
          </Button>
          <Button variant="outline" size="sm" onClick={runProbe} disabled={busy || !status?.configured}>
            <RefreshCw className="h-4 w-4" />
            {t('admin:javdbSession.probe')}
          </Button>
        </div>

        {probe && (
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
            {t('admin:javdbSession.probeResult', {
              status: probe.status || '—',
              items: probe.itemCount,
              ms: probe.durationMs,
              error: probe.error || '—',
            })}
          </p>
        )}

        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900/60">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {t('admin:javdbSession.pasteTitle')}
          </h4>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {t('admin:javdbSession.pasteHint')}
          </p>
          <textarea
            value={cookieInput}
            onChange={(event) => setCookieInput(event.target.value)}
            rows={3}
            spellCheck={false}
            placeholder="_jdb_session=...; cf_clearance=..."
            className="mt-3 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
          />
          <div className="mt-2 flex justify-end">
            <Button size="sm" onClick={saveCookie} disabled={savingCookie || !cookieInput.trim()}>
              {t('admin:javdbSession.pasteSave')}
            </Button>
          </div>
        </div>

        {token && (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900/60">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {t('admin:javdbSession.commandTitle')}
            </h4>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {t('admin:javdbSession.commandHint', { time: formatTime(expiresAt) })}
            </p>
            <div className="mt-3 flex items-start gap-2">
              <pre className="flex-1 overflow-x-auto rounded-lg bg-slate-900 px-3 py-2 text-xs text-slate-100">
                <code>{command}</code>
              </pre>
              <Button variant="outline" size="sm" onClick={copyCommand}>
                <Copy className="h-4 w-4" />
              </Button>
            </div>
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              {t('admin:javdbSession.commandNote')}
            </p>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {t('admin:javdbSession.manualTitle')}
          </h3>
          <div className="flex flex-wrap gap-2">
            {MANUAL_JOBS.map((job) => (
              <Button
                key={job}
                variant="outline"
                size="sm"
                disabled={busy || (NEEDS_LOGIN.has(job) && !status?.configured)}
                onClick={() => trigger(job)}
              >
                <Play className="h-4 w-4" />
                {t(`admin:javdbSession.jobs.${job}`)}
              </Button>
            ))}
          </div>
        </div>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          {t('admin:javdbSession.manualHint')}
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-700">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {t('admin:javdbSession.logsTitle')}
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={jobFilter}
              onChange={(e) => { setJobFilter(e.target.value); setPage(1); }}
              className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="">{t('admin:javdbSession.filter.jobAll')}</option>
              <option value="ranking">ranking</option>
              <option value="top250">top250</option>
              <option value="upcoming">upcoming</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="">{t('admin:javdbSession.filter.statusAll')}</option>
              <option value="success">success</option>
              <option value="partial">partial</option>
              <option value="failed">failed</option>
              <option value="skipped">skipped</option>
            </select>
            <Button variant="outline" size="sm" onClick={loadLogs} disabled={logsLoading}>
              <RefreshCw className={`h-4 w-4 ${logsLoading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2 text-left font-medium">{t('admin:javdbSession.table.time')}</th>
                <th className="px-4 py-2 text-left font-medium">{t('admin:javdbSession.table.job')}</th>
                <th className="px-4 py-2 text-left font-medium">{t('admin:javdbSession.table.status')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('admin:javdbSession.table.items')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('admin:javdbSession.table.duration')}</th>
                <th className="px-4 py-2 text-left font-medium">{t('admin:javdbSession.table.message')}</th>
                <th className="px-4 py-2 text-right font-medium">{t('admin:javdbSession.table.action')}</th>
              </tr>
            </thead>
            <tbody>
              {(logs?.items ?? []).map((row) => (
                <tr key={row.id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="whitespace-nowrap px-4 py-2 text-slate-600 dark:text-slate-300">
                    {formatTime(row.started_at)}
                  </td>
                  <td className="px-4 py-2 text-slate-700 dark:text-slate-200">{row.job}</td>
                  <td className="px-4 py-2">{statusBadge(row.status)}</td>
                  <td className="px-4 py-2 text-right text-slate-600 dark:text-slate-300">{row.items}</td>
                  <td className="px-4 py-2 text-right text-slate-500 dark:text-slate-400">
                    {row.duration_ms == null ? '—' : `${row.duration_ms}ms`}
                  </td>
                  <td className="max-w-[320px] truncate px-4 py-2 text-slate-500 dark:text-slate-400" title={row.message ?? ''}>
                    {row.message || '—'}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <button
                      type="button"
                      className="text-xs text-sky-600 hover:underline dark:text-sky-400"
                      onClick={() => openDetail(row.id)}
                    >
                      {t('admin:javdbSession.table.detail')}
                    </button>
                  </td>
                </tr>
              ))}
              {!logsLoading && (logs?.items.length ?? 0) === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-400">
                    {t('admin:javdbSession.logsEmpty')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <span>
            {t('admin:javdbSession.pagination', {
              page: logs?.page ?? 1,
              totalPages: logs?.totalPages ?? 1,
              total: logs?.total ?? 0,
            })}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={(logs?.page ?? 1) <= 1}
              onClick={() => setPage((prev) => Math.max(1, prev - 1))}
            >
              {t('admin:javdbSession.prev')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={(logs?.page ?? 1) >= (logs?.totalPages ?? 1)}
              onClick={() => setPage((prev) => prev + 1)}
            >
              {t('admin:javdbSession.next')}
            </Button>
          </div>
        </div>
      </div>

      {detail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[80vh] w-full max-w-2xl overflow-hidden rounded-xl bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-700">
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {t('admin:javdbSession.detailTitle', { id: detail.id })}
              </h4>
              <button
                type="button"
                className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                onClick={() => setDetail(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[60vh] overflow-auto px-5 py-4 text-xs text-slate-600 dark:text-slate-300">
              <div className="mb-3 grid gap-1 sm:grid-cols-2">
                <span>{t('admin:javdbSession.table.time')}: {formatTime(detail.started_at)}</span>
                <span>{t('admin:javdbSession.table.status')}: {detail.status}</span>
                <span>{t('admin:javdbSession.table.items')}: {detail.items}</span>
                <span>{t('admin:javdbSession.table.duration')}: {detail.duration_ms ?? '—'}ms</span>
              </div>
              <p className="mb-3">{detail.message || '—'}</p>
              <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100">
                <code>{JSON.stringify(detail.detail, null, 2)}</code>
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
