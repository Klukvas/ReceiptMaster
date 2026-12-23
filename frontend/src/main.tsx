import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/fonts.css'
import './index.css'
// In the entry bundle, not a lazy chunk: prerendered /tools pages link only the entry stylesheet.
import './components/tools/tools.css'
import './lib/i18n'
import App from './App.tsx'
import { AppErrorBoundary } from './components/common/AppErrorBoundary'
import { preloadPrerenderedPage } from './prerender/takeover'
import { getPublicConfig } from './lib/public-config'
import { initSentry } from './lib/sentry'
import { injectBeacon, isPublicVisit } from './lib/analytics'
import { startConsentedAttribution } from './lib/attribution'
import { initAdPixels } from './lib/ad-pixels'
import { ConsentBanner } from './components/consent/ConsentBanner'

// Snapshot before the router consumes deep links. Never wait for config to mount.
function startPublicFeatures() {
 const config = getPublicConfig()
 void config.then(initSentry).catch(() => {})

 const initialUrl = new URL(window.location.href)
 const publicEntry = isPublicVisit(initialUrl)

 const initialReferrer = document.referrer
 void config.then(({ attributionEnabled, cfBeaconToken }) => {
   if (attributionEnabled) startConsentedAttribution(publicEntry ? initialUrl : undefined, initialReferrer)
   if (publicEntry && cfBeaconToken) injectBeacon(cfBeaconToken, initialUrl.pathname)
 })
 // Loads nothing until a pixel id is configured and the visitor accepts on a public page.
 initAdPixels()
}

startPublicFeatures()

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('index.html has no #root element to mount the app into')

// The app replaces the root's content on its first commit, so a prerendered page
// is kept until that commit can already show the live page.
void preloadPrerenderedPage(rootElement, window.location.pathname).then(() => {
 createRoot(rootElement).render(
 <StrictMode>
 <AppErrorBoundary>
 {/* First in DOM order so Tab and screen readers reach it first; it is fixed-positioned. */}
 <ConsentBanner />
 <App />
 </AppErrorBoundary>
 </StrictMode>,
 )
})
