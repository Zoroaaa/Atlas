/**
 * App 壳构建新鲜度检查：回到前台时比对线上构建号，发现新部署则刷新整页。
 *
 * 约束：App WebView 常驻时间远长于浏览器标签页，旧页面引用的 chunk 在新版本部署后会被删除；
 * 主动发现新构建可以避免用户点到已失效的懒加载路由才报错。
 */

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** 当前页面打包时注入的构建号；留空时跳过检查。 */
export function getRunningBuildId(): string {
  return typeof __APP_BUILD_ID__ === 'string' ? __APP_BUILD_ID__ : '';
}

/** 读取线上 version.json 判断是否已有新构建；请求或解析失败一律视为无更新。 */
export async function hasNewerBuild(
  currentBuildId: string,
  fetcher: Fetcher = (input, init) => fetch(input, init)
): Promise<boolean> {
  if (!currentBuildId) return false;
  try {
    const response = await fetcher('/version.json', { cache: 'no-store' });
    if (!response.ok) return false;
    const payload: unknown = await response.json();
    const remoteBuildId = (payload as { buildId?: unknown } | null)?.buildId;
    return typeof remoteBuildId === 'string' && remoteBuildId.length > 0 && remoteBuildId !== currentBuildId;
  } catch {
    return false;
  }
}
