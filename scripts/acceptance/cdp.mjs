export function createCdp(webSocketDebuggerUrl) {
  const ws = new WebSocket(webSocketDebuggerUrl);
  let seq = 0, closedError, closing;
  const pending = new Map(), eventHandlers = new Map();
  const operations = new Set();

  function operation(label, timeoutMs, subscribe) {
    let resolve, reject, timer, unsubscribe;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    promise.catch(() => {});

    const entry = { label, finish(error, value) {
      if (!operations.delete(entry)) return;
      clearTimeout(timer);
      unsubscribe?.();

      if (error) reject(error); else resolve(value);
    } };

    operations.add(entry);

    if (closedError) entry.finish(closedError);
    else {
      timer = setTimeout(() => entry.finish(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);

      try { unsubscribe = subscribe(entry.finish); }
      catch (error) { entry.finish(error); }

      if (!operations.has(entry)) unsubscribe?.();
    }

    return promise;
  }

  function end(error) {
    if (closedError) return;
    closedError = error;

    for (const entry of operations) entry.finish(error);
    pending.clear(); eventHandlers.clear();
  }

  function detachSocketListeners() {
    ws.removeEventListener('message', onMessage);
    ws.removeEventListener('close', onClose);
    ws.removeEventListener('error', onError);
  }

  function onClose() { end(new Error('CDP closed: WebSocket 断开')); detachSocketListeners(); }

  function onError() { end(new Error('CDP closed: WebSocket 连接失败')); close().catch(() => {}); }

  function onMessage(ev) {
    let message;

    try { message = JSON.parse(String(ev.data)); }
    catch { onError();

 return; }

    if (message.id) pending.get(message.id)?.(message);

    for (const fn of [...(eventHandlers.get(message.method) ?? [])]) fn(message);
  }

  ws.addEventListener('message', onMessage);
  ws.addEventListener('close', onClose);
  ws.addEventListener('error', onError);

  function ready() {
    return operation('CDP ready', 10_000, finish => {
      if (ws.readyState === WebSocket.OPEN) { finish();

 return; }

      const opened = () => finish();
      ws.addEventListener('open', opened);

      return () => ws.removeEventListener('open', opened);
    });
  }

  function send(method, params = {}, sessionId, timeoutMs = 30_000) {
    const id = ++seq;

    return operation(`CDP ${method}`, timeoutMs, finish => {
      pending.set(id, message => {
        pending.delete(id);
        finish(message.error ? new Error(`${method}: ${message.error.message ?? JSON.stringify(message.error)}`) : null, message.result ?? {});
      });

      try { const sessionExtra = sessionId ? { sessionId } : {}; ws.send(JSON.stringify({ id, method, params, ...sessionExtra })); }
      catch (error) { pending.delete(id); throw error; }

      return () => pending.delete(id);
    });
  }

  function close() {
    if (closing) return closing;
    end(new Error('CDP closed by client'));
    closing = new Promise((resolve, reject) => {
      if (ws.readyState === WebSocket.CLOSED) { detachSocketListeners(); resolve();

 return; }

      const cleanup = () => { clearTimeout(timer); ws.removeEventListener('close', stopped); detachSocketListeners(); };

      const stopped = () => { cleanup(); resolve(); };

      const timer = setTimeout(() => { cleanup(); reject(new Error('CDP socket close timed out')); }, 1000);
      ws.addEventListener('close', stopped);

      try { if (ws.readyState !== WebSocket.CLOSING) ws.close(); }
      catch (error) { cleanup(); reject(error); }
    });
    closing.catch(() => {});

    return closing;
  }

  function onEvent(method, fn) {
    if (closedError) throw closedError;

    if (!eventHandlers.has(method)) eventHandlers.set(method, new Set());
    eventHandlers.get(method).add(fn);

    return () => {
      const handlers = eventHandlers.get(method);
      handlers?.delete(fn);

      if (!handlers?.size) eventHandlers.delete(method);
    };
  }

  return { ready, send, close, ws, onEvent };
}

export async function fetchJson(url, timeoutMs = 5000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);

  try {
    const res = await fetch(url, { signal: ac.signal });

    if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);

    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function findServiceWorker(targets, extensionId) {
  const needle = `chrome-extension://${extensionId}/`;
  const list = Array.isArray(targets) ? targets : [];

  return list.find((t) => {
    const url = t.url ?? t.targetInfo?.url ?? "";
    const type = t.type ?? t.targetInfo?.type ?? "";

    return type === "service_worker" && url.startsWith(needle) && url.includes("background.js");
  });
}
