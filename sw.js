/* AI小灶 · 做饭管家 — Service Worker
 * 改动版本号（aikitchen-v30 → aikitchen-v30 …）即可触发更新：
 * install 预缓存应用外壳并 skipWaiting，activate 清理旧缓存并通知页面刷新。
 */
const CACHE = 'aikitchen-v37';

// 应用外壳：HTML / 样式 / manifest / 图标 / js 下全部 ESM 模块
const SHELL = [
  './',
  './index.html',
  './css/style.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/app.js',
  './js/actions.js',
  './js/ai.js',
  './js/analysis.js',
  './js/data.js',
  './js/api.js',
  './js/account.js',
  './js/sync.js',
  './js/sync-policy.js',
  './js/onboarding.js',
  './js/sharecard.js',
  './js/entitle.js',
  './js/family.js',
  './js/rec.js',
  './js/robot.js',
  './js/market.js',
  './js/session.js',
  './js/store.js',
  './js/ui.js',
  './js/utils.js',
  './js/icons.js',
  './js/views/assistant.js',
  './js/views/auth.js',
  './js/views/cook.js',
  './js/views/home.js',
  './js/views/mealflow.js',
  './js/views/recognize.js',
  './js/views/records.js',
  './js/views/settings.js',
  './js/views/sheets.js',
  './js/views/week.js',
];

// 这些路径绝不写入缓存：API Key、服务端代码、测试与工程文件
const NEVER_CACHE = new Set(['/apikey.txt', '/server.py', '/api.py', '/package.json', '/test', '/ai_kitchen.db', '/ai_kitchen.db-wal', '/ai_kitchen.db-shm']);
const NEVER_CACHE_PREFIXES = ['/test/', '/api/'];

function neverCache(pathname) {
  return (
    NEVER_CACHE.has(pathname) ||
    NEVER_CACHE_PREFIXES.some(prefix => pathname.startsWith(prefix))
  );
}

async function putInCache(request, response) {
  if (!response || !response.ok || response.type !== 'basic') return;
  try {
    const cache = await caches.open(CACHE);
    await cache.put(request, response);
  } catch (_) {
    // 配额不足或响应不可缓存时静默忽略
  }
}

async function fetchAndCache(request) {
  const response = await fetch(request);
  await putInCache(request, response.clone());
  return response;
}

async function refreshCache(request) {
  try {
    const response = await fetch(request);
    await putInCache(request, response.clone());
  } catch (_) {
    // 离线时保留旧缓存
  }
}

// 同源静态资源：cache-first，命中立即返回并在后台更新（stale-while-revalidate）
async function cacheFirst(event) {
  const { request } = event;
  const cached = await caches.match(request, { ignoreSearch: true });
  if (cached) {
    event.waitUntil(refreshCache(request));
    return cached;
  }
  return fetchAndCache(request);
}

// 导航请求：network-first，离线回退到应用外壳
async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      const cache = await caches.open(CACHE);
      await cache.put('./index.html', response.clone()).catch(() => {});
    }
    return response;
  } catch (error) {
    const fallback =
      (await caches.match('./index.html', { ignoreSearch: true })) ||
      (await caches.match('./'));
    if (fallback) return fallback;
    throw error;
  }
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      const oldKeys = keys.filter(key => key !== CACHE);
      await Promise.all(oldKeys.map(key => caches.delete(key)));
      await self.clients.claim();
      // 只有「替换了旧缓存」才提示有新版本；首次安装不打扰用户
      if (!oldKeys.length) return;
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      windows.forEach(client => client.postMessage({ type: 'SW_UPDATED' }));
    })()
  );
});

self.addEventListener('push', event => {
  let data = { title: 'AI小灶', body: '该做饭啦', url: './#cook', tag: 'aik' };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch (e) { /* 非 JSON 时用默认文案 */ }
  event.waitUntil(self.registration.showNotification(data.title || 'AI小灶', {
    body: data.body || '',
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    tag: data.tag || 'aik',
    data: { url: data.url || './#cook' },
  }));
});

// 点击通知 → 打开应用（有窗口则聚焦）
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const rawTarget = (event.notification.data && event.notification.data.url) || './#cook';
  const target = (typeof rawTarget === 'string' && (rawTarget.startsWith('./') || rawTarget.startsWith('#') || (rawTarget.startsWith('/') && !rawTarget.startsWith('//'))))
    ? rawTarget : './#cook';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (all.length) { all[0].focus(); return; }
    await self.clients.openWindow(target);
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  // 跨域资源不接管
  if (url.origin !== self.location.origin) return;

  // AI 请求一律走网络，绝不缓存（不能拿旧响应）
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request));
    return;
  }

  // 敏感/工程文件不缓存
  if (neverCache(url.pathname)) return;

  // 导航：network-first
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }

  if (request.method !== 'GET') return;

  // 同源静态资源：cache-first + 后台更新
  event.respondWith(cacheFirst(event));
});
