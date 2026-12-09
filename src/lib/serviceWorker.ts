import { Capacitor } from '@capacitor/core'

// The service worker exists for the web/PWA build only. Inside the Capacitor WebView the app's
// assets are already bundled locally, so the SW adds nothing — and worse, its precache kept serving
// the previous index-*.js after an APK update until a second reload. So native never registers it,
// and tears down any SW + caches left behind by older installs.

const RELOAD_FLAG = 'sw-cleanup-reloaded'

export function setupServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return
  if (Capacitor.isNativePlatform()) {
    void removeServiceWorker()
    return
  }
  // Same as vite-plugin-pwa's former injected registerSW.js (registerType 'autoUpdate': the
  // generated sw.js skips waiting and claims clients).
  window.addEventListener('load', () => {
    const base = import.meta.env.BASE_URL
    navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch(() => {})
  })
}

async function removeServiceWorker(): Promise<void> {
  try {
    const hadController = navigator.serviceWorker.controller !== null
    const registrations = await navigator.serviceWorker.getRegistrations()
    await Promise.all(registrations.map((r) => r.unregister().catch(() => false)))
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)))
    }
    // This page was served by the old SW, possibly from a stale bundle: reload once so the fresh
    // APK assets load this launch. The flag guards against a reload loop.
    if (hadController && !sessionStorage.getItem(RELOAD_FLAG)) {
      sessionStorage.setItem(RELOAD_FLAG, '1')
      location.reload()
    }
  } catch {
    // Best-effort: a failed cleanup must never break startup.
  }
}
