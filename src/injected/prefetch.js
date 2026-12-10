/**
 * 首屏与 SPA 路由切换时的播放地址预热（UGC 普通投稿 + OGV 新版番剧）。
 *
 * 两条实测结论决定了这里的形状：
 *   1. 番剧自动切集时，播放器真正用来起播的是 `/pgc/player/web/v2/playurl`
 *      （实测抓到的请求：`.../pgc/player/web/v2/playurl?...&ep_id=1391852&drm_tech_type=2`）。
 *      早先这里预热的是 `/ogv/player/playview` —— 端点 id 不同，缓存键必然不同，
 *      预热结果**永远撞不上**，等于白跑。
 *   2. 切集可能发生在任意时刻（连播一整晚很常见），所以轮询不能 30 秒后就停。
 */

export function createPrefetcher(getState, post) {
  let lastPrefetchKey = '';

  function fire(url) {
    if (url === lastPrefetchKey) return;
    lastPrefetchKey = url;
    post({ type: 'prefetch', token: getState().token, url, method: 'GET', headers: {} });
  }

  function tryPrefetch() {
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
      // 预热播放器实际使用的端点，缓存键才可能与真实请求一致（见文件头结论 1）。
      // cid 尽量带上：缓存键靠它区分同一集的多次请求，缺了会退化成只用 ep_id。
      fire(
        'https://api.bilibili.com/pgc/player/web/v2/playurl?ep_id=' +
          encodeURIComponent(epId) +
          (cid ? '&cid=' + encodeURIComponent(cid) : '') +
          '&qn=0&fnver=0&fnval=4048&fourk=1'
      );
    }
  }

  function start() {
    // 持续轮询：切集随时可能发生，30 秒后停止会漏掉连播。
    // 代价极低 —— 命中 lastPrefetchKey 就直接 return，不发消息。
    setInterval(tryPrefetch, 1200);

    ['pushState', 'replaceState'].forEach((name) => {
      const orig = history[name];
      if (typeof orig !== 'function') return;
      history[name] = function () {
        lastPrefetchKey = '';
        const r = orig.apply(this, arguments);
        tryPrefetch();
        return r;
      };
    });
    window.addEventListener('popstate', () => {
      lastPrefetchKey = '';
      tryPrefetch();
    });

    tryPrefetch();
  }

  return { start, tryPrefetch };
}
