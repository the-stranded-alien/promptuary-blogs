import { lazy, Suspense, useEffect } from 'react';
import { Outlet, ScrollRestoration } from 'react-router-dom';
import { useSettings } from '../context/ThemeContext';
import { loadBody } from '../data/posts';
import { useLibrary } from '../lib/library';
import { startWorker, useOnline } from '../lib/pwa';
import { Info } from '../icons';
import Navbar from './Navbar';
import Footer from './Footer';
import ToastRegion from './ToastRegion';
import WhatsNew from './WhatsNew';

// Loaded just after the page, so the first post shows sooner
const PANELS = [() => import('./SettingsDialog'), () => import('./HelpDialog'), () => import('./Palette')] as const;
const SettingsDialog = lazy(PANELS[0]), HelpDialog = lazy(PANELS[1]), Palette = lazy(PANELS[2]);
function preloadPanels() {
  const load = () => PANELS.forEach((p) => p().catch(() => {}));
  if ('requestIdleCallback' in window) requestIdleCallback(load, { timeout: 2000 }); else setTimeout(load, 800);
}

/** Fixed decoration behind the page. Each look shows its own layer (see index.css). */
function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      <div className="bd-glass"><span className="blob b1" /><span className="blob b2" /><span className="blob b3" /><span className="blob b4" /></div>
      <div className="bd-retro"><span className="sun" /><span className="floor" /></div>
      <div className="bd-brutal" />
    </div>
  );
}

/** Loads the text of saved posts once, so the offline copy has them. */
function useSavedOffline() {
  const { saved } = useLibrary();
  useEffect(() => {
    if (!navigator.serviceWorker?.controller || !navigator.onLine || !saved.length) return;
    const t = setTimeout(async () => { for (const slug of saved.slice(0, 100)) await loadBody(slug).catch(() => {}); }, 2500);
    return () => clearTimeout(t);
  }, [saved]);
}

export default function Layout() {
  const { panel } = useSettings();
  const online = useOnline();
  useEffect(() => { startWorker(); preloadPanels(); }, []);
  useSavedOffline();
  return (
    <div className="flex flex-col min-h-screen">
      <Backdrop />
      <a href="#main" className="skip btn btn-primary">Skip to content</a>
      <Navbar />
      {!online && <p className="offline" role="status"><Info size={16} /> You're offline. The newest posts, and any you opened or saved, still open.</p>}
      <main id="main" className="flex-1" tabIndex={-1}>
        <Outlet />
      </main>
      <Footer />
      <WhatsNew />
      <ToastRegion />
      <Suspense fallback={null}>
        {panel === 'settings' && <SettingsDialog />}
        {panel === 'help' && <HelpDialog />}
        {panel === 'search' && <Palette />}
      </Suspense>
      <ScrollRestoration />
    </div>
  );
}
