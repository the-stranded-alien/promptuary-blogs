import { Outlet, ScrollRestoration } from 'react-router-dom';
import Navbar from './Navbar';
import Footer from './Footer';
import SettingsDialog from './SettingsDialog';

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

export default function Layout() {
  return (
    <div className="flex flex-col min-h-screen">
      <Backdrop />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[100] btn btn-primary">
        Skip to content
      </a>
      <Navbar />
      <main id="main" className="flex-1">
        <Outlet />
      </main>
      <Footer />
      <SettingsDialog />
      <ScrollRestoration />
    </div>
  );
}
