// WHY: 同文档的 pushState 和 replaceState 不触发 popstate。仅在缺少 Navigation API 的页面可见时兜底轮询。
export function onPageChange(update: () => void, signal?: AbortSignal): void {
  const navigation = window.navigation;
  window.addEventListener('popstate', update, { signal });
  window.addEventListener('hashchange', update, { signal });
  window.addEventListener('pageshow', update, { signal });
  document.addEventListener('visibilitychange', update, { signal });
  if (navigation) {
    navigation.addEventListener('currententrychange', update, { signal });
    navigation.addEventListener('navigate', () => queueMicrotask(() => { if (!signal?.aborted) update(); }), { signal });
    return;
  }

  let url = location.href;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => clearInterval(timer);
  function resume() {
    stop();
    if (document.hidden) return;
    url = location.href;
    timer = setInterval(() => {
      if (url === location.href) return;
      url = location.href;
      update();
    }, 1000);
  }
  signal?.addEventListener('abort', stop, { once: true });
  document.addEventListener('visibilitychange', resume, { signal });
  resume();
}
