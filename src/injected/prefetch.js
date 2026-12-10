/**
 * 首屏与 SPA 路由切换时的播放地址预热（UGC 普通投稿 + OGV 新版番剧）。
 *
 * 两条实测结论决定了这里的形状：
 *   1. 番剧自动切集时，播放器真正用来起播的是 `/pgc/player/web/v2/playurl`
 *      （实测抓到的请求：`.../pgc/player/web/v2/playurl?...&ep_id=1391852&drm_tech_type=2`）。
 *      早先这里预热的是 `/ogv/player/playview` —— 端点 id 不同，缓存键必然不同，
 *      预热结果**永远撞不上**，等于白跑。
 *   2. 切集可能发生在任意时刻（连播一整晚很常见），所以轮询不能 30 秒后就停。
 *   3. 预热必须带 `drm_tech_type=2` —— 播放器真实请求带它（见结论 1 的实测 URL），
 *      而它已进缓存键。不带的话预热键与播放器键不同，预热又等于白跑。
 */

export function createPrefetcher(getState, post) {
  let lastPrefetchKey = '';

  function fire(url) {
    if (url === lastPrefetchKey) return;
    // 先发再记：post() 抛错时不能把这个 URL 永久拉黑（早先是先记后发）。
    // 整个函数不许把异常抛出去 —— 它会被站点自己的 history.pushState 调用栈接住，
    // 一次预热失败就能让 SPA 路由切换整个抛错。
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
        // 预热播放器实际使用的端点（见文件头结论 1）。
        // cid 带上只是为了让请求更像真实流量 —— 缓存键按 ep_id 成键，不依赖它。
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
    // 持续轮询：切集随时可能发生，30 秒后停止会漏掉连播。
    // 代价极低 —— 命中 lastPrefetchKey 就直接 return，不发消息。
    setInterval(tryPrefetch, 1200);

    /*
     * 只包 pushState，不包 replaceState。
     *
     * 播放器在切画质、更新进度、改筛选条件时都会调 replaceState，而且可能高频触发。
     * 早先两者都清空 lastPrefetchKey，于是每次 replaceState 都重新发一次预热请求；
     * 缓存键为 null（UGC 缺 cid）或 ttl=0 时，这就是**无上限的真实网络请求**。
     * 真正需要重新预热的是换集/换视频 —— 那由 pushState 与 1200ms 轮询覆盖。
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
