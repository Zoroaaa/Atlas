/**
 * 笔趣阁（biqugezwx.com）搜索页/详情页解析测试。
 *
 * 夹具取自真实页面结构：搜索页结果块与详情页书籍信息都强依赖 class 名，
 * 站点改版时这里会先失败，避免线上静默解析出空字段。
 */
import { describe, it, expect } from 'vitest';
import { parseBqzwxSearchResults, parseBqzwxDetailPage } from '@/services/novel-search';

const SEARCH_HTML = `
<div class="bookbox"><div class="p10"><span class="num">1</span><div class="bookinfo"><h4 class="bookname"><a href="https://www.biqugezwx.com/3402/">斗罗大陆II绝世唐门</a></h4><div class="author">作者：唐家三少</div><div class="author">阅读量：26</div><div class="cat"><span>更新到：</span><a href="https://www.biqugezwx.com/3402/2717574.html">第706章 大结局</a></div><div class="update"><span>简介：</span>    大陆传奇，一战成名；凤凰圣女......</div></div><div class="delbutton"><a class="del_but" href="https://www.biqugezwx.com/3402/">阅读</a></div></div></div>
<div class="bookbox"><div class="p10"><span class="num">2</span><div class="bookinfo"><h4 class="bookname"><a href="https://www.biqugezwx.com/1373/">斗罗大陆</a></h4><div class="author">作者：唐家三少</div><div class="author">阅读量：157</div><div class="cat"><span>更新到：</span><a href="https://www.biqugezwx.com/1373/1235518.html">第710章 大结局</a></div><div class="update"><span>简介：</span>    唐门外门弟子唐三，因偷学内门绝学......</div></div><div class="delbutton"><a class="del_but" href="https://www.biqugezwx.com/1373/">阅读</a></div></div></div>
`;

const DETAIL_HTML = `
<div class="item"> <a href="/1373/#dir"><img alt="斗罗大陆" src="https://img.biqugezwx.com/files/article/image/1/1373/1373s.jpg" /></a>
  <div class="itemtxt"> <h1><i><script>towan('6388306')</script>万字</i><a href="/1373/#dir">斗罗大陆</a></h1>
    <p> <span>已完结</span> <span>玄幻小说</span> </p>
    <p> <a href="https://www.biqugezwx.com/modules/article/authorarticle.php?author=%E5%94%90">作者：唐家三少</a> </p>
  </div>
</div>
<div class="des bb" style="white-space: pre-line;"> 唐门外门弟子唐三，因偷学内门绝学为唐门所不容，跳崖明志时却发现没有死。 </div>
<h2 id="dir"><span>更新时间：2026-01-24 04:30</span><a href="/1373/#dir">全文目录</a></h2>
`;

describe('parseBqzwxSearchResults', () => {
  it('解析书名、作者、简介与书籍 ID', () => {
    const rows = parseBqzwxSearchResults(SEARCH_HTML);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      bookId: '3402',
      title: '斗罗大陆II绝世唐门',
      author: '唐家三少',
    });
    expect(rows[0].intro).toContain('大陆传奇');
    // 搜索页简介以省略号结尾，去掉后再展示
    expect(rows[0].intro.endsWith('...')).toBe(false);
    expect(rows[1].bookId).toBe('1373');
  });

  it('无结果页面返回空数组', () => {
    expect(parseBqzwxSearchResults('<html><body>没有找到</body></html>')).toEqual([]);
  });
});

describe('parseBqzwxDetailPage', () => {
  const row = { bookId: '1373', bookUrl: 'https://www.biqugezwx.com/1373/', title: '斗罗大陆', author: '唐家三少', intro: '' };

  it('提取详情字段并生成 packdown TXT 直链', () => {
    const item = parseBqzwxDetailPage(DETAIL_HTML, row);
    expect(item).toMatchObject({
      id: '1373',
      title: '斗罗大陆',
      author: '唐家三少',
      publisher: '笔趣阁',
      source: '笔趣阁',
      format: 'TXT',
      cover: 'https://img.biqugezwx.com/files/article/image/1/1373/1373s.jpg',
      detailUrl: 'https://www.biqugezwx.com/modules/article/packdown.php?aid=1373',
      siteUrl: 'https://www.biqugezwx.com/1373/',
    });
    expect(item.description).toContain('唐门外门弟子唐三');
    expect(item.category).toContain('已完结');
    expect(item.category).toContain('玄幻小说');
    expect(item.year).toBe('2026');
  });

  it('详情页字段缺失时回退搜索页行数据', () => {
    const item = parseBqzwxDetailPage('<html></html>', row);
    expect(item.title).toBe('斗罗大陆');
    expect(item.author).toBe('唐家三少');
    expect(item.detailUrl).toBe('https://www.biqugezwx.com/modules/article/packdown.php?aid=1373');
  });
});
