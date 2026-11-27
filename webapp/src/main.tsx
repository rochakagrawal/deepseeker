import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { captureInstallPrompt } from './services/install.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'

ensureKatex()
setupTheme()
// 必须在浏览器派发之前注册：这个事件只发一次，晚了就拿不到。
captureInstallPrompt()

// Installability: Windows browsers want a manifest and a service worker before
// they offer "Install this site as an app". The worker caches nothing; it only
// makes the page an app. Registration failures are silent, because a browser
// without service workers should still run the chat.
if ('serviceWorker' in navigator && window.isSecureContext) {
  // A phone keeps this page open for days. Without this, a new bundle waits
  // behind the old one and a new card type renders as a raw JSON code block.
  const hadController = Boolean(navigator.serviceWorker.controller)
  let reloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return
    reloading = true
    window.location.reload()
  })
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('/app/sw.js', { scope: '/app/' })
      .then((registration) => registration.update().catch(() => {}))
      .catch(() => {})
  })
}

// A phone keeps the web app open for days; the page then runs an old bundle
// and a new card renders as raw JSON. On resume, compare the bundle the page
// is running with the one the server is serving, and reload once if it moved.
const loadedMain = [...document.scripts]
  .map((script) => script.src)
  .find((src) => /\/main\.[a-f0-9]+\.js$/.test(src))

const checkBundle = async () => {
  try {
    const html = await fetch('/app/', { cache: 'no-store' }).then((response) => response.text())
    const served = /static\/js\/main\.[a-f0-9]+\.js/.exec(html)?.[0]
    if (served && loadedMain && !loadedMain.endsWith(served)) {
      window.location.reload()
    }
  } catch {
    // Offline: the loaded bundle is the only one available.
  }
}

if (loadedMain) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkBundle()
  })
  window.setTimeout(() => void checkBundle(), 1500)
}

createRoot(document.getElementById('root') as HTMLElement).render(<App />)
