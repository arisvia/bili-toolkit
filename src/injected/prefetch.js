/**
 * 首屏与 SPA 路由切换时的播放地址预热（UGC 普通投稿 + OGV 新版番剧）。
 *
 * 番剧必须预热播放器起播实际用的 `/pgc/player/web/v2/playurl` 且带 `drm_tech_type=2`
 * （两者都进缓存键，缺一个预热就撞不上）。轮询不能限时：切集随时可能发生。
 */

export function createPrefetcher(getState, post) {
  let lastPrefetchKey = '';

  function fire(url) {
    if (url === lastPrefetchKey) return;
    // 先发再记：post() 抛错时不能把这个 URL 永久拉黑。
    // 不许把异常抛出去 —— 本函数会被站点自己的 history.pushState 调用栈接住。
    try {
      post({ type: 'prefetch', token: getState().token, url, method: 'GET', headers: {} });
      lastPrefetchKey = url;
    } catch (e) {
      /* 预热失败不影响页面 */
    }
  }

  function tryPrefetch() {
    try {
      const st = getState();
      if (!st.doPrefetch) return;
      const path = location.pathname;

      if (path.indexOf('/video/') === 0) {
        const s = window.__INITIAL_STATE__;
        const vd = s && s.videoData;
        if (!vd || !vd.bvid || !vd.cid) return;
        fire(
          'https://api.bilibili.com/x/player/wbi/playurl?bvid=' +
            encodeURIComponent(vd.bvid) +
            '&cid=' +
            encodeURIComponent(vd.cid) +
            '&fnver=0&fnval=4048&fourk=1'
        );
        return;
      }

      if (path.indexOf('/bangumi/play/') === 0) {
        let epId = '';
        let cid = '';
        try {
          const s2 = window.__INITIAL_STATE__;
          const vi = s2 && (s2.videoInfo || s2.epInfo || null);
          epId = (vi && vi.ep_id) || '';
          cid = (vi && vi.cid) || '';
          if (!epId || !cid) {
            const h = window.__PLAYURL_HYDRATE_DATA__;
            const arc = h && h.result && h.result.arc;
            const m = path.match(/^\/bangumi\/play\/ep(\d+)/);
            if (!epId && m) epId = m[1];
            if (!cid && arc) cid = arc.cid;
          }
        } catch (e) {
          return;
        }
        if (!epId) return;
        // 预热播放器实际使用的端点（见文件头）。cid 只是让请求更像真实流量，缓存键不依赖它
        fire(
          'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=' +
            encodeURIComponent(epId) +
            (cid ? '&cid=' + encodeURIComponent(cid) : '') +
            '&qn=0&fnver=0&fnval=4048&fourk=1&drm_tech_type=2'
        );
      }
    } catch (e) {
      /* 页面状态读取失败（teardown 后的 getter/Proxy）不应影响站点自身逻辑 */
    }
  }

  function start() {
    // 持续轮询：切集随时可能发生。代价极低 —— 命中 lastPrefetchKey 就直接 return
    setInterval(tryPrefetch, 1200);

    /*
     * 只包 pushState，不包 replaceState：后者在切画质 / 更新进度时高频调用，
     * 若也清空 lastPrefetchKey，缓存键为 null 或 ttl=0 时就是无上限的真实网络请求。
     * 换集 / 换视频由 pushState 与轮询覆盖。
     */
    const origPush = history.pushState;
    if (typeof origPush === 'function') {
      history.pushState = function () {
        lastPrefetchKey = '';
        const r = origPush.apply(this, arguments);
        tryPrefetch();
        return r;
      };
    }
    window.addEventListener('popstate', () => {
      lastPrefetchKey = '';
      tryPrefetch();
    });

    tryPrefetch();
  }

  return { start, tryPrefetch };
}
