/**
 * DOM抽出モジュール
 * X(Twitter)ページからテキスト情報を抽出する
 *
 * 【重要】page.evaluate() 内のコードはブラウザに文字列として送られる。
 * esbuild (tsx) は名前付き関数宣言に __name() を付与するため、
 * evaluate 内では以下を禁止する:
 *   ✗ アロー関数の型注釈  (x: string) => ...
 *   ✗ 名前付きfunction宣言  function getCount(...) { ... }
 *   ✗ TypeScript型注釈・satisfies
 * 代わりに:
 *   ✓ var/ループによるインライン処理のみ使用
 *   ✓ as キャストは TypeScript が消去するため使用可
 */

import { Page } from 'playwright';
import { Logger } from '../logging/index.js';
import type { PostSnapshot, ProfileSnapshot, ThreadSnapshot } from '../types/index.js';

/**
 * 対象投稿のスナップショットを取得する
 */
export async function extractMainPost(
  page: Page,
  targetUrl: string,
  logger: Logger
): Promise<PostSnapshot | null> {
  logger.info('メイン投稿の抽出開始');

  try {
    const postData = await page.evaluate(function (url) {
      // URLからpostIDを取得
      var postIdMatch = url.match(/\/status\/(\d+)/);
      var targetPostId = postIdMatch ? postIdMatch[1] : null;

      // article要素を取得
      var articles = Array.from(document.querySelectorAll('article'));
      if (articles.length === 0) return null;

      // メイン投稿を特定
      var mainArticle: Element | null = null;
      for (var i = 0; i < articles.length; i++) {
        var links = articles[i].querySelectorAll('a[href*="/status/"]');
        for (var j = 0; j < links.length; j++) {
          if (targetPostId && (links[j] as HTMLAnchorElement).href.includes('/status/' + targetPostId)) {
            mainArticle = articles[i];
            break;
          }
        }
        if (mainArticle) break;
      }
      if (!mainArticle) mainArticle = articles[0];
      if (!mainArticle) return null;

      // 投稿本文
      var tweetTextEl = mainArticle.querySelector('[data-testid="tweetText"]');
      var text: string | null = tweetTextEl ? (tweetTextEl.textContent || '').trim() : null;

      // 表示名とハンドル
      var userNameEl = mainArticle.querySelector('[data-testid="User-Name"]');
      var displayName: string | null = null;
      var handle: string | null = null;
      if (userNameEl) {
        var spans = Array.from(userNameEl.querySelectorAll('span'));
        for (var k = 0; k < spans.length; k++) {
          var t = (spans[k].textContent || '').trim();
          if (!t) continue;
          if (t.startsWith('@') && !handle) handle = t;
          else if (!displayName && !t.startsWith('@')) displayName = t;
        }
      }

      // 投稿日時:
      // /status/targetPostId へのタイムスタンプリンク（/photo/ 等サブパスを除く）の
      // 中にある <time> を優先。見つからなければ最初の <time> にフォールバック。
      var timeEl: Element | null = null;
      if (targetPostId) {
        var tsLinks = Array.from(mainArticle.querySelectorAll('a[href]')) as HTMLAnchorElement[];
        var tsPattern = new RegExp('/status/' + targetPostId + '(?![\\w/])');
        for (var tl = 0; tl < tsLinks.length; tl++) {
          var tlHref = tsLinks[tl].getAttribute('href') || '';
          if (tsPattern.test(tlHref)) {
            var tc = tsLinks[tl].querySelector('time');
            if (tc) { timeEl = tc; break; }
          }
        }
      }
      if (!timeEl) timeEl = mainArticle.querySelector('time');
      var postedAt: string | null = timeEl ? (timeEl.textContent || '').trim() : null;
      var postedAtIso: string | null = timeEl ? timeEl.getAttribute('datetime') : null;

      // カウント（インライン展開）
      var replyEl = mainArticle.querySelector('[data-testid="reply"]');
      var replyCount: number | null = null;
      if (replyEl) {
        var rl = replyEl.getAttribute('aria-label') || replyEl.textContent || '';
        var rm = rl.match(/([\d,]+)/);
        if (rm) replyCount = parseInt(rm[1].replace(/,/g, ''), 10);
      }

      var retweetEl = mainArticle.querySelector('[data-testid="retweet"]');
      var retweetCount: number | null = null;
      if (retweetEl) {
        var rtl = retweetEl.getAttribute('aria-label') || retweetEl.textContent || '';
        var rtm2 = rtl.match(/([\d,]+)/);
        if (rtm2) retweetCount = parseInt(rtm2[1].replace(/,/g, ''), 10);
      }

      var likeEl = mainArticle.querySelector('[data-testid="like"]');
      var likeCount: number | null = null;
      if (likeEl) {
        var ll = likeEl.getAttribute('aria-label') || likeEl.textContent || '';
        var lm = ll.match(/([\d,]+)/);
        if (lm) likeCount = parseInt(lm[1].replace(/,/g, ''), 10);
      }

      var bookmarkEl = mainArticle.querySelector('[data-testid="bookmark"]');
      var bookmarkCount: number | null = null;
      if (bookmarkEl) {
        var bl = bookmarkEl.getAttribute('aria-label') || bookmarkEl.textContent || '';
        var bm = bl.match(/([\d,]+)/);
        if (bm) bookmarkCount = parseInt(bm[1].replace(/,/g, ''), 10);
      }

      var analyticsEl = mainArticle.querySelector('[href*="/analytics"]');
      var viewsCount: number | null = null;
      if (analyticsEl) {
        var group = analyticsEl.closest('[role="group"]');
        if (group) {
          var vt = group.textContent || '';
          var vm = vt.match(/([\d,]+)\s*(?:件の|views?|インプレッション)/i);
          if (vm) viewsCount = parseInt(vm[1].replace(/,/g, ''), 10);
        }
      }

      var counts = {
        replies: replyCount,
        reposts: retweetCount,
        likes: likeCount,
        bookmarks: bookmarkCount,
        views: viewsCount,
      };

      // ハッシュタグ
      var hashtagEls = Array.from(mainArticle.querySelectorAll('a[href*="/hashtag/"]'));
      var hashtags: string[] = [];
      var seenHashtags: Record<string, boolean> = {};
      for (var h = 0; h < hashtagEls.length; h++) {
        var ht = (hashtagEls[h].textContent || '').trim();
        if (ht && !seenHashtags[ht]) { hashtags.push(ht); seenHashtags[ht] = true; }
      }

      // メンション
      var allLinks2 = Array.from(mainArticle.querySelectorAll('a[href^="/"]'));
      var mentions: string[] = [];
      var seenMentions: Record<string, boolean> = {};
      for (var m2 = 0; m2 < allLinks2.length; m2++) {
        var mt = (allLinks2[m2].textContent || '').trim();
        if (mt.startsWith('@') && !seenMentions[mt]) { mentions.push(mt); seenMentions[mt] = true; }
      }

      // 外部リンク
      var extEls = Array.from(mainArticle.querySelectorAll('a[href*="t.co"]'));
      var externalLinks: string[] = [];
      for (var e2 = 0; e2 < extEls.length; e2++) {
        var eh = (extEls[e2] as HTMLAnchorElement).href;
        if (eh && !eh.includes('x.com') && !eh.includes('twitter.com')) externalLinks.push(eh);
      }

      // リプライ情報
      var replyToEl = mainArticle.querySelector('[data-testid="tweet-reply-context"]');
      var isReply = !!replyToEl;
      var replyToHandle: string | null = null;
      if (replyToEl) {
        var rth = (replyToEl.textContent || '').match(/@(\w+)/);
        if (rth) replyToHandle = '@' + rth[1];
      }

      // 引用情報
      var quoteEl = mainArticle.querySelector('[data-testid="quoteTweet"]');
      var isQuote = !!quoteEl;
      var quotedPostUrl: string | null = null;
      if (quoteEl) {
        var qLink = quoteEl.querySelector('a[href*="/status/"]') as HTMLAnchorElement | null;
        if (qLink) quotedPostUrl = qLink.href;
      }

      // メディア
      var hasImages = !!mainArticle.querySelector('[data-testid="tweetPhoto"]');
      var hasVideos = !!mainArticle.querySelector('[data-testid="videoPlayer"], video');

      // postId
      var postId: string | null = targetPostId;
      if (!postId) {
        var pLinks = Array.from(mainArticle.querySelectorAll('a[href*="/status/"]'));
        if (pLinks.length > 0) {
          var pm = (pLinks[0] as HTMLAnchorElement).href.match(/\/status\/(\d+)/);
          if (pm) postId = pm[1];
        }
      }

      // Twitter内部数値ユーザーID（変更不可能）
      // href="/i/user/123456" または data-user-id="123456" から取得
      var internalId: string | null = null;
      var iuLinks = Array.from(document.querySelectorAll('a[href*="/i/user/"]'));
      for (var iu = 0; iu < iuLinks.length; iu++) {
        var iuHref = (iuLinks[iu] as HTMLAnchorElement).href || '';
        var iuMatch = iuHref.match(/\/i\/user\/(\d+)/);
        if (iuMatch) { internalId = iuMatch[1]; break; }
      }
      if (!internalId) {
        // data-user-id 属性からフォールバック
        var duEl = document.querySelector('[data-user-id]');
        if (duEl) internalId = duEl.getAttribute('data-user-id');
      }

      return {
        text, displayName, handle, postId, postedAt, postedAtIso,
        language: document.documentElement.lang || null,
        hashtags, mentions, externalLinks,
        hasImages, hasVideos, isReply, replyToHandle,
        replyToPostId: null, isQuote, quotedPostUrl, counts,
        internalId,
      };
    }, targetUrl);

    if (!postData) {
      logger.warn('メイン投稿のデータを抽出できなかった');
      return null;
    }

    const result: PostSnapshot = { url: targetUrl, ...postData, threadPosition: null };
    logger.info(`投稿抽出完了: @${result.handle ?? '不明'} - "${result.text?.slice(0, 50) ?? '(本文なし)'}"`);
    return result;
  } catch (err) {
    logger.error('投稿抽出中にエラー', err);
    return null;
  }
}

/**
 * プロフィール情報を取得する
 */
export async function extractProfile(
  page: Page,
  logger: Logger
): Promise<ProfileSnapshot | null> {
  logger.info('プロフィール情報の抽出開始');

  try {
    const profileData = await page.evaluate(function () {
      var userNameEl = document.querySelector('[data-testid="UserName"]');
      var displayName: string | null = null;
      var handle: string | null = null;
      if (userNameEl) {
        var spans = Array.from(userNameEl.querySelectorAll('span'));
        for (var i = 0; i < spans.length; i++) {
          var t = (spans[i].textContent || '').trim();
          if (!t) continue;
          if (t.startsWith('@') && !handle) handle = t;
          else if (!displayName && !t.startsWith('@')) displayName = t;
        }
      }

      var bioEl = document.querySelector('[data-testid="UserDescription"]');
      var bio: string | null = bioEl ? (bioEl.textContent || '').trim() : null;

      var locationEl = document.querySelector('[data-testid="UserLocation"]');
      var location: string | null = locationEl ? (locationEl.textContent || '').trim() : null;

      var websiteEl = document.querySelector('[data-testid="UserUrl"] a') as HTMLAnchorElement | null;
      var website: string | null = websiteEl ? (websiteEl.href || (websiteEl.textContent || '').trim()) : null;

      var joinedEl = document.querySelector('[data-testid="UserJoinDate"]');
      var joinedDate: string | null = joinedEl ? (joinedEl.textContent || '').trim() : null;

      // フォロー数（インライン）
      var followingEl = document.querySelector('a[href$="/following"] span');
      var followingCount: number | null = null;
      if (followingEl) {
        var ft = (followingEl.textContent || '').replace(/,/g, '');
        if (ft.endsWith('M')) followingCount = parseFloat(ft) * 1000000;
        else if (ft.endsWith('K')) followingCount = parseFloat(ft) * 1000;
        else { var fn2 = parseInt(ft, 10); if (!isNaN(fn2)) followingCount = fn2; }
      }

      // フォロワー数（インライン）
      var followerEl = document.querySelector('a[href$="/verified_followers"] span, a[href$="/followers"] span');
      var followerCount: number | null = null;
      if (followerEl) {
        var flt = (followerEl.textContent || '').replace(/,/g, '');
        if (flt.endsWith('M')) followerCount = parseFloat(flt) * 1000000;
        else if (flt.endsWith('K')) followerCount = parseFloat(flt) * 1000;
        else { var fln = parseInt(flt, 10); if (!isNaN(fln)) followerCount = fln; }
      }

      var isVerified = !!document.querySelector('[data-testid="icon-verified"]');
      var avatarEl = document.querySelector('[data-testid="UserAvatar"] img') as HTMLImageElement | null;
      var bannerEl = document.querySelector('[data-testid="UserProfileHeader_Items"] img') as HTMLImageElement | null;

      return {
        profileUrl: window.location.href,
        displayName, handle, bio, location, website, joinedDate,
        followingCount, followerCount, postCount: null,
        isVerified,
        avatarUrl: avatarEl ? avatarEl.src : null,
        bannerUrl: bannerEl ? bannerEl.src : null,
      };
    });

    logger.info(`プロフィール抽出完了: @${profileData?.handle ?? '不明'}`);
    return profileData;
  } catch (err) {
    logger.error('プロフィール抽出中にエラー', err);
    return null;
  }
}

/**
 * スレッド内の複数投稿を取得する
 */
export async function extractThread(
  page: Page,
  targetUrl: string,
  logger: Logger
): Promise<ThreadSnapshot | null> {
  logger.info('スレッド抽出開始');

  try {
    const posts = await page.evaluate(function (url) {
      var articles = Array.from(document.querySelectorAll('article'));
      return articles.map(function (article, idx) {
        var tweetTextEl = article.querySelector('[data-testid="tweetText"]');
        var text: string | null = tweetTextEl ? (tweetTextEl.textContent || '').trim() : null;

        var userNameEl = article.querySelector('[data-testid="User-Name"]');
        var displayName: string | null = null;
        var handle: string | null = null;
        if (userNameEl) {
          var spans = Array.from(userNameEl.querySelectorAll('span'));
          for (var k = 0; k < spans.length; k++) {
            var t = (spans[k].textContent || '').trim();
            if (!t) continue;
            if (t.startsWith('@') && !handle) handle = t;
            else if (!displayName) displayName = t;
          }
        }

        var timeEl = article.querySelector('time');
        var postedAt: string | null = timeEl ? (timeEl.textContent || '').trim() : null;
        var postedAtIso: string | null = timeEl ? timeEl.getAttribute('datetime') : null;

        var postLinks = Array.from(article.querySelectorAll('a[href*="/status/"]'));
        var postId: string | null = null;
        for (var i = 0; i < postLinks.length; i++) {
          var m = (postLinks[i] as HTMLAnchorElement).href.match(/\/status\/(\d+)/);
          if (m) { postId = m[1]; break; }
        }

        var handleClean = handle ? handle.replace('@', '') : '_';
        return {
          url: postId ? 'https://x.com/' + handleClean + '/status/' + postId : url,
          text, displayName, handle, internalId: null, postId, postedAt, postedAtIso,
          language: null, hashtags: [] as string[], mentions: [] as string[],
          externalLinks: [] as string[],
          hasImages: !!article.querySelector('[data-testid="tweetPhoto"]'),
          hasVideos: !!article.querySelector('video'),
          isReply: idx > 0, replyToHandle: null, replyToPostId: null,
          isQuote: !!article.querySelector('[data-testid="quoteTweet"]'),
          quotedPostUrl: null, threadPosition: idx,
          counts: { replies: null, reposts: null, likes: null, bookmarks: null, views: null },
        };
      });
    }, targetUrl);

    const snapshot: ThreadSnapshot = { posts, rootUrl: targetUrl, capturedAt: new Date().toISOString() };
    logger.info(`スレッド抽出完了: ${posts.length}件の投稿`);
    return snapshot;
  } catch (err) {
    logger.error('スレッド抽出中にエラー', err);
    return null;
  }
}

/**
 * ページ全体のHTMLを取得する
 */
export async function extractPageHtml(page: Page, logger: Logger): Promise<string | null> {
  logger.info('HTML抽出開始');
  try {
    const html = await page.evaluate(function () { return document.documentElement.outerHTML; });
    logger.info(`HTML抽出完了 (${html.length} chars)`);
    return html;
  } catch (err) {
    logger.error('HTML抽出エラー', err);
    return null;
  }
}

/**
 * ページタイトルを取得する
 */
export async function extractPageTitle(page: Page): Promise<string | null> {
  try {
    return await page.title();
  } catch {
    return null;
  }
}
