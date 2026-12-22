import { createBrowserRouter, RouterProvider, Navigate, useLocation } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import Layout from './components/Layout';
import Home from './pages/Home';
import Archive from './pages/Archive';
import { lazy, Suspense } from 'react';

const Post = lazy(() => import('./pages/Post'));
import About from './pages/About';
import Saved from './pages/Saved';
import NotFound from './pages/NotFound';

/** Shown when a page can't start, most often because the blog was updated since it was opened. */
function PageError() {
  return (
    <main className="shell py-28 text-center space-y-4">
      <h1 className="text-[32px] font-extrabold">This page didn't load</h1>
      <p className="text-ink-2">The blog may have been updated since you opened it, or you may be offline. Your saved posts are safe.</p>
      <button type="button" className="btn btn-primary" onClick={() => location.reload()}>Reload</button>
    </main>
  );
}

/** Old /blog?category=… links land on the archive. */
function OldBlog() {
  const { search } = useLocation();
  return <Navigate to={`/latest${search}`} replace />;
}

const router = createBrowserRouter([
  {
    path: '/',
    element: <Layout />,
    errorElement: <PageError />,
    children: [
      { index: true, element: <Home /> },
      { path: 'latest', element: <Archive /> },
      { path: 'blog', element: <OldBlog /> },
      { path: 'topic/:topic', element: <Archive /> },
      { path: 'blog/:slug', element: <Suspense fallback={<div className="shell py-24" aria-busy="true" />}><Post /></Suspense> },
      { path: 'about', element: <About /> },
      { path: 'saved', element: <Saved /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

export default function App() {
  return (
    <ThemeProvider>
      <RouterProvider router={router} />
    </ThemeProvider>
  );
}
