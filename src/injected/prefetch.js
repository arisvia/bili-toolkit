/**
 * 首屏与 SPA 路由切换时的播放地址预热（UGC 普通投稿 + OGV 新版番剧）。
 *
 * 番剧必须预热播放器起播实际用的 `/pgc/player/web/v2/playurl` 且带 `drm_tech_type=2`
 * （两者都进缓存键，缺一个预热就撞不上）。轮询不能限时：切集随时可能发生。
 */

export function createPrefetcher(getState, post, onRouteChange) {
  let lastPrefetchKey = '';
  let lastRoutePath = '';
  try {
    lastRoutePath = typeof location !== 'undefined' ? String(location.pathname || '') : '';
  } catch (e) {}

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

  function resolveUgcCid(vd) {
    let cid = vd.cid;
    try {
      const pRaw = new URLSearchParams(location.search || '').get('p');
      const pNum = pRaw && /^\d+$/.test(pRaw) ? parseInt(pRaw, 10) : 1;
      if (pNum > 1 && Array.isArray(vd.pages) && vd.pages.length >= pNum) {
        const matched = vd.pages.find((item) => item && Number(item.page) === pNum) || vd.pages[pNum - 1];
        if (matched && matched.cid) cid = matched.cid;
      }
    } catch (e) {}
    return cid;
  }

  function tryPrefetch() {
    try {
      const st = getState();
      if (!st.doPrefetch || !st.canBorrow) return;
      const path = location.pathname;

      if (path.indexOf('/video/') === 0) {
        const s = window.__INITIAL_STATE__;
        const vd = s && s.videoData;
        if (!vd || !vd.bvid || !vd.cid) return;
        // SPA 路由切换瞬间 __INITIAL_STATE__ 尚未更新，必须确认 bvid 与当前路径一致，防止预热上一个视频
        const pathBv = path.match(/\/video\/(BV[0-9a-zA-Z]+)/i);
        if (pathBv && String(vd.bvid).toLowerCase() !== pathBv[1].toLowerCase()) return;
        const cid = resolveUgcCid(vd);
        if (!cid) return;
        fire(
          'https://api.bilibili.com/x/player/wbi/playurl?bvid=' +
            encodeURIComponent(vd.bvid) +
            '&cid=' +
            encodeURIComponent(cid) +
            '&qn=127&fnver=0&fnval=4048&fourk=1'
        );
        return;
      }

      if (path.indexOf('/bangumi/play/') === 0) {
        let epId = '';
        let cid = '';
        try {
          const s2 = window.__INITIAL_STATE__;
          const vi = s2 && (s2.videoInfo || s2.epInfo || null);
          epId = (vi && (vi.ep_id || vi.id)) || '';
          cid = (vi && vi.cid) || '';
          if (!epId || !cid) {
            const h = window.__PLAYURL_HYDRATE_DATA__;
            const res = h && h.result;
            const arc = res && res.arc;
            const bizEp = res && res.play_view_business_info && res.play_view_business_info.episode_info;
            const m = path.match(/^\/bangumi\/play\/ep(\d+)/);
            if (!epId && m) epId = m[1];
            if (!epId && bizEp && bizEp.ep_id) epId = bizEp.ep_id;
            if (!epId && res && res.ep_id) epId = res.ep_id;
            if (!cid && arc && arc.cid) cid = arc.cid;
            if (!cid && bizEp && bizEp.cid) cid = bizEp.cid;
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

  function notifyRoute() {
    lastPrefetchKey = '';
    try {
      const curPath = typeof location !== 'undefined' ? String(location.pathname || '') : '';
      if (curPath && curPath !== lastRoutePath) {
        lastRoutePath = curPath;
        post({ type: 'routeChange', token: getState().token, path: curPath });
      }
    } catch (e) {}
    if (typeof onRouteChange === 'function') {
      try {
        onRouteChange();
      } catch (e) {}
    }
    tryPrefetch();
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
        const r = origPush.apply(this, arguments);
        notifyRoute();
        return r;
      };
    }
    window.addEventListener('popstate', notifyRoute);

    tryPrefetch();
  }

  return { start, tryPrefetch };
}
