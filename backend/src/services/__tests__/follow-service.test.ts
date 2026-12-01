import { afterEach, describe, expect, it, vi } from 'vitest';
import { entityTypeFromKey, fetchAnimeEpisodes, fetchTmdbTvEpisodes } from '../follow-service';

describe('follow-service 追番与追剧扩展', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('entityTypeFromKey 正确识别 anime 与 tv 前缀', () => {
    expect(entityTypeFromKey('anime:3227')).toBe('anime');
    expect(entityTypeFromKey('tv:1399')).toBe('tv');
    expect(entityTypeFromKey('director:director/o7')).toBe('director');
    expect(entityTypeFromKey('abc123')).toBe('actress');
  });

  it('fetchAnimeEpisodes 过滤未播出集数并格式化为追番条目', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { id: 1, sort: 1, ep: 1, name: 'Prologue', name_cn: '序章', airdate: '2020-01-01' },
            { id: 2, sort: 2, ep: 2, name: 'Future', name_cn: '未播出', airdate: '2099-01-01' },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const list = await fetchAnimeEpisodes('3227', 'https://img.example.com/cover.jpg');
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({
      code: 'bgm:3227:ep:1',
      title: '第 1 话 序章',
      cover: 'https://img.example.com/cover.jpg',
      date: '2020-01-01',
      source: 'bangumi',
    });
  });

  it('fetchTmdbTvEpisodes 拉取最新一季已播剧集', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            poster_path: '/poster.jpg',
            last_episode_to_air: { season_number: 2, episode_number: 3 },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            episodes: [
              {
                season_number: 2,
                episode_number: 1,
                name: 'Episode One',
                air_date: '2020-05-01',
                still_path: '/still1.jpg',
              },
              {
                season_number: 2,
                episode_number: 4,
                name: 'Future Ep',
                air_date: '2099-05-01',
              },
            ],
          }),
          { status: 200 }
        )
      ) as unknown as typeof fetch;

    const list = await fetchTmdbTvEpisodes('1399', 'test-key');
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({
      code: 'tmdb:tv:1399:S02E01',
      title: 'S02E01 Episode One',
      cover: 'https://image.tmdb.org/t/p/w300/still1.jpg',
      date: '2020-05-01',
      source: 'tmdb',
    });
  });
});
