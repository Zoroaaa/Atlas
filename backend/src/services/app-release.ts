import {
  selectLatestAndroidRelease,
  type AndroidRelease,
  type GitHubRelease,
} from '@codeseek/shared/utils';

const RELEASES_API = 'https://api.github.com/repos/Zoroaaa/Atlas/releases?per_page=10';

/**
 * 查询 GitHub Releases，返回最新一个真正附带 APK 的正式版本。
 *
 * 仓库是公开的，因此 token 只是提高限流额度：token 失效（401/403）时回退匿名请求，
 * 避免一个过期 token 让站内「检查更新」永久 502。
 */
export async function fetchLatestAndroidRelease(token?: string): Promise<AndroidRelease | null> {
  const request = (authToken?: string) =>
    fetch(RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'Atlas-App-Release-Checker',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
    });

  let response = await request(token);
  if (!response.ok && token && (response.status === 401 || response.status === 403)) {
    console.warn(`[app-release] token 失效（${response.status}），回退匿名请求`);
    response = await request();
  }

  if (!response.ok) {
    throw new Error(`GitHub API ${response.status}`);
  }

  const releases = (await response.json()) as GitHubRelease[];
  return selectLatestAndroidRelease(releases);
}
