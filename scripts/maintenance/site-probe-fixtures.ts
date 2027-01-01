import type { SiteName } from "../../shared/site-methods.js";

export interface SiteProbeFixture {
  id: string;
  site: SiteName;
  label: string;
  url: string;
  expectedRoute: string;
  expectIndexable: boolean;
  html: string;
  mustInclude: readonly string[];
  mustExclude: readonly string[];
  minItemCount: number;
}

const NOISE_PAD = "<aside data-testid=\"sidebarColumn\"><nav>Trending noise ".concat("recommended sidebar card ".repeat(60), "</nav></aside>");

export const SITE_PROBE_FIXTURES: readonly SiteProbeFixture[] = [
  {
    id: "x-post-classic",
    site: "x",
    label: "X 帖子（经典结构）",
    url: "https://x.com/Trinkle23897/status/2136741783677829219",
    expectedRoute: "post",
    expectIndexable: true,
    html: `<!doctype html><html><body><main><div data-testid="primaryColumn">
      <article data-testid="tweet">
        <div data-testid="User-Name"><span>Jiayi Weng</span><a href="/Trinkle23897">@Trinkle23897</a></div>
        <a href="/Trinkle23897/status/2136741783677829219"><time datetime="2026-12-26T10:00:00Z">Dec 26, 2026</time></a>
        <div data-testid="tweetText">No neural nets. No gradient descent. Just code.</div>
        <div role="link" tabindex="0">
          <div data-testid="User-Name"><span>Quoted Author</span><a href="/quoted_user">@quoted_user</a></div>
          <a href="/quoted_user/status/2136000000000000001"><time datetime="2026-12-25T08:00:00Z">Dec 25, 2026</time></a>
          <div data-testid="tweetText">Original benchmark question.</div>
        </div>
      </article>
      <article data-testid="tweet">
        <div data-testid="User-Name"><span>Other Reply</span><a href="/other">@other</a></div>
        <a href="/other/status/2136741783677829999"><time datetime="2026-12-26T11:00:00Z">Dec 26, 2026</time></a>
        <div data-testid="tweetText">Unrelated reply noise.</div>
      </article>
    </div>${NOISE_PAD}</main></body></html>`,
    mustInclude: ["No neural nets", "Original benchmark question", "https://x.com/Trinkle23897/status/2136741783677829219"],
    mustExclude: ["recommended sidebar card"],
    minItemCount: 1,
  },
  {
    id: "x-history-bookmarks",
    site: "x",
    label: "X 书签（新版 /i/history 结构）",
    url: "https://x.com/i/history",
    expectedRoute: "bookmarks",
    expectIndexable: true,
    html: `<!doctype html><html><body><main>
      <header><h1>History</h1><div role="tablist"><a role="tab" aria-selected="true">Bookmarks</a><a role="tab" href="/i/history/likes">Likes</a></div></header>
      <section aria-label="Timeline"><ul>
        <article>
          <a href="/CanistrInc/status/2138280029784351125"></a>
          <article>
            <div><a href="/CanistrInc">Canistr</a><a href="/CanistrInc">@CanistrInc</a> · <a href="/CanistrInc/status/2138280029784351125">Dec 30, 2026</a></div>
            <div>196 film canisters, individually scanned and recreated in 3D.</div>
          </article>
        </article>
        <article>
          <a href="/DouweM/status/2136160140026163347"></a>
          <article>
            <div><a href="/DouweM">Douwe Maan</a><a href="/DouweM">@DouweM</a> · <a href="/DouweM/status/2136160140026163347">Dec 25, 2026</a></div>
            <div>Bitter Lesson-proof primitives for building trustworthy agents.</div>
            <article>
              <div><a href="/nested_quote">@nested_quote</a></div>
              <div>nested-quote-must-not-replace-bookmark-main</div>
            </article>
          </article>
        </article>
      </ul></section>
      <section><h2>What's happening</h2>${NOISE_PAD}</section>
    </main></body></html>`,
    mustInclude: ["196 film canisters", "https://x.com/CanistrInc/status/2138280029784351125", "Bitter Lesson-proof primitives"],
    mustExclude: ["recommended sidebar card"],
    minItemCount: 2,
  },
  {
    id: "x-history-likes",
    site: "x",
    label: "X 喜欢（新版 /i/history/likes 结构）",
    url: "https://x.com/i/history/likes",
    expectedRoute: "bookmarks",
    expectIndexable: true,
    html: `<!doctype html><html><body><main>
      <header><h1>History</h1></header>
      <section aria-label="Timeline"><ul>
        <article>
          <div><a href="/bojie_li">Bojie Li</a><a href="/bojie_li">@bojie_li</a> · <a href="/bojie_li/status/2138677526507696131">9m</a></div>
          <div>@Trinkle23897 恭喜重新发现了 Siri 背后用了多年的核心算法。</div>
          <article>
            <div><span>Quoted Self Or Unlinked</span></div>
            <div>unlinked-quote-must-not-overwrite-main</div>
          </article>
        </article>
      </ul></section>
      ${NOISE_PAD}
    </main></body></html>`,
    mustInclude: ["@Trinkle23897 恭喜重新发现了 Siri", "https://x.com/bojie_li/status/2138677526507696131"],
    mustExclude: ["unlinked-quote-must-not-overwrite-main", "recommended sidebar card"],
    minItemCount: 1,
  },
  {
    id: "youtube-watch",
    site: "youtube",
    label: "YouTube 播放页",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    expectedRoute: "video",
    expectIndexable: true,
    html: `<!doctype html><html><body>
      <ytd-watch-flexy video-id="dQw4w9WgXcQ">
        <div id="movie_player"><span class="ytp-time-duration">12:34</span></div>
        <ytd-watch-metadata>
          <h1>Heuristic Learning Explained</h1>
          <div id="owner"><ytd-channel-name><a href="/@demo">Demo Lab</a></ytd-channel-name></div>
          <div id="description-inline-expander">
            <div id="attributed-description">Walkthrough of code synthesis. <a href="https://example.org/paper">Paper PDF</a></div>
            <ytd-macro-markers-list-item-renderer><a id="endpoint" href="/watch?v=dQw4w9WgXcQ&t=0s"><span id="time">0:00</span><div id="details"><h4>Intro</h4></div></a></ytd-macro-markers-list-item-renderer>
            <ytd-macro-markers-list-item-renderer><a id="endpoint" href="/watch?v=dQw4w9WgXcQ&t=90s"><span id="time">1:30</span><div id="details"><h4>Eval Loop</h4></div></a></ytd-macro-markers-list-item-renderer>
          </div>
        </ytd-watch-metadata>
        <div id="comments">comment-only-secret-phrase</div>
      </ytd-watch-flexy>
      ${NOISE_PAD}
    </body></html>`,
    mustInclude: ["Heuristic Learning Explained", "12:34", "1:30 Eval Loop", "https://example.org/paper"],
    mustExclude: ["comment-only-secret-phrase", "recommended sidebar card"],
    minItemCount: 2,
  },
  {
    id: "bilibili-multipart",
    site: "bilibili",
    label: "B 站分 P 视频",
    url: "https://www.bilibili.com/video/BV1xx411c7mD/?p=1",
    expectedRoute: "biliVideo",
    expectIndexable: true,
    html: `<!doctype html><html><head><link rel="canonical" href="https://www.bilibili.com/video/BV1xx411c7mD/"></head><body>
      <h1 class="video-title">机器学习实战课程</h1>
      <div class="up-name">算法课代表</div>
      <div class="video-pod__header">视频选集 (1/2)</div>
      <div class="video-pod__item active"><span class="title-txt">第 1 讲 导论</span><span class="duration">10:00</span></div>
      <div class="video-pod__item"><span class="title-txt">第 2 讲 过拟合与交叉验证</span><span class="duration">15:20</span></div>
      ${NOISE_PAD}
    </body></html>`,
    mustInclude: ["BV1xx411c7mD", "第 2 讲 过拟合与交叉验证", "p=2"],
    mustExclude: ["recommended sidebar card"],
    minItemCount: 2,
  },
  {
    id: "github-releases",
    site: "github",
    label: "GitHub 版本列表",
    url: "https://github.com/acme/demo/releases",
    expectedRoute: "releases",
    expectIndexable: true,
    html: `<!doctype html><html><head><meta name="octolytics-dimension-repository_nwo" content="acme/demo"></head><body>
      <main>
        <section>
          <a href="/acme/demo/releases/tag/v2.1.0">v2.1.0</a>
          <a href="/acme/demo/releases/latest">Latest</a>
          <relative-time datetime="2026-12-26T08:00:00Z">Dec 26</relative-time>
        </section>
        <section>
          <a href="/acme/demo/releases/tag/v2.2.0-rc1">v2.2.0-rc1</a>
          <span>Pre-release</span>
          <relative-time datetime="2026-12-30T08:00:00Z">Dec 30</relative-time>
        </section>
      </main>
      ${NOISE_PAD}
    </body></html>`,
    mustInclude: ["v2.1.0", "Latest", "v2.2.0-rc1", "Pre-release"],
    mustExclude: ["recommended sidebar card"],
    minItemCount: 2,
  },
  {
    id: "xiaohongshu-note",
    site: "xiaohongshu",
    label: "小红书笔记详情",
    url: "https://www.xiaohongshu.com/explore/676f1234567890abcdef1234",
    expectedRoute: "note",
    expectIndexable: true,
    html: `<!doctype html><html><body>
      <div class="note-container" data-note-id="676f1234567890abcdef1234">
        <div id="detail-title">京都红叶预约攻略</div>
        <div class="author-wrapper"><span class="username">旅行手帐</span></div>
        <div class="note-content"><span class="date">2026-11-20</span><div id="detail-desc">提前三天官网预约。<a class="tag">#京都攻略</a></div></div>
        <div class="note-slider">
          <div class="swiper-slide swiper-slide-duplicate" data-swiper-slide-index="1"><img alt="dup"></div>
          <div class="swiper-slide swiper-slide-active" data-swiper-slide-index="0"><img alt="slide1"></div>
          <div class="swiper-slide" data-swiper-slide-index="1"><img alt="slide2"></div>
        </div>
        <div class="comments-container"><div class="comment-item"><span class="content">hidden-comment-text</span></div></div>
      </div>
      ${NOISE_PAD}
    </body></html>`,
    mustInclude: ["京都红叶预约攻略", "旅行手帐", "#京都攻略"],
    mustExclude: ["hidden-comment-text", "recommended sidebar card"],
    minItemCount: 0,
  },
  {
    id: "zhihu-answer",
    site: "zhihu",
    label: "知乎单篇回答",
    url: "https://www.zhihu.com/question/1001/answer/2002",
    expectedRoute: "zhAnswer",
    expectIndexable: true,
    html: `<!doctype html><html><body>
      <h1 class="QuestionHeader-title">启发式方法适合哪些产品环节？</h1>
      <div class="AnswerItem" name="2002">
        <meta itemprop="url" content="https://www.zhihu.com/question/1001/answer/2002">
        <meta itemprop="upvoteCount" content="328">
        <span class="AuthorInfo-name">工程笔记</span>
        <div class="RichContent-inner"><h2>核心判断标准</h2><p>优先挑选边界清晰、可自动验收的高频环节。</p></div>
        <div class="CommentItem"><div class="CommentItem-content">answer-comment-excluded</div></div>
      </div>
      ${NOISE_PAD}
    </body></html>`,
    mustInclude: ["启发式方法适合哪些产品环节", "工程笔记", "核心判断标准"],
    mustExclude: ["answer-comment-excluded", "recommended sidebar card"],
    minItemCount: 1,
  },
  {
    id: "flomo-memos",
    site: "flomo",
    label: "flomo 笔记列表（排除草稿）",
    url: "https://v.flomoapp.com/mine",
    expectedRoute: "memos",
    expectIndexable: true,
    html: `<!doctype html><html><body>
      <div id="fl_editor"><div class="memo" data-slug="draft1"><div class="time">2026-12-31 23:59</div><div class="richText" contenteditable="true">unsaved-draft-secret</div></div></div>
      <div class="memos-list">
        <div class="memo" data-slug="m1"><a href="?memo_id=m1"><span class="time">2026-12-30 10:00</span></a><div class="richText"><strong>重点</strong> <a href="https://example.org/a">链接</a> 正文不在首读里</div></div>
        <div class="memo" data-slug="m2"><a href="?memo_id=m2"><span class="time">2026-12-29 09:00</span></a><div class="richText">第二条正文</div></div>
      </div>
      ${NOISE_PAD}
    </body></html>`,
    mustInclude: ["2026-12-30 10:00", "links=1 bold=1 pictures=0", "2026-12-29 09:00"],
    mustExclude: ["unsaved-draft-secret", "正文不在首读里", "recommended sidebar card"],
    minItemCount: 2,
  },
];
