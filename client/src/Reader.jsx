import { useEffect, useRef, useState, useCallback } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { pick } from './i18n.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

// Online PDF reader (Phase 2). The full PDF is fetched from the
// authenticated, entitlement-checked endpoint and rendered page-by-page on
// canvas with PDF.js. There is no download button; browser-level saving and
// screenshots cannot be fully prevented (stated in the UI).
export default function Reader({ book, s, lang, api, onBack }) {
  const [page, setPage] = useState(1);
  const [numPages, setNumPages] = useState(book.pageCount || 0);
  const [zoom, setZoom] = useState(1);
  const [bookmarks, setBookmarks] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [error, setError] = useState('');
  const [wrapWidth, setWrapWidth] = useState(0);
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const docRef = useRef(null);
  const renderTaskRef = useRef(null);
  const resumedRef = useRef(false);

  // Load saved progress (resume) + the document.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { progress } = await api(`/api/books/${book.id}/progress`);
        if (cancelled) return;
        setBookmarks(progress.bookmarks || []);
        const task = pdfjsLib.getDocument({
          url: `/api/books/${book.id}/file`,
          withCredentials: true,
          disableRange: true,
          disableStream: true,
          standardFontDataUrl: '/pdfjs/standard_fonts/',
          cMapUrl: '/pdfjs/cmaps/',
          cMapPacked: true,
        });
        const doc = await task.promise;
        if (cancelled) { doc.destroy(); return; }
        docRef.current = doc;
        setNumPages(doc.numPages);
        setPage(Math.min(Math.max(1, progress.lastPage || 1), doc.numPages));
        resumedRef.current = true;
        setStatus('ready');
      } catch (e) {
        if (!cancelled) { setError(e.message || 'PDF load failed'); setStatus('error'); }
      }
    })();
    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      docRef.current?.destroy();
      docRef.current = null;
    };
  }, [book.id, api]);

  // Track container width for fit-to-width rendering (phone friendly).
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setWrapWidth(el.clientWidth));
    ro.observe(el);
    setWrapWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Render current page.
  useEffect(() => {
    if (status !== 'ready' || !docRef.current || !canvasRef.current || !wrapWidth) return undefined;
    let cancelled = false;
    (async () => {
      const pdfPage = await docRef.current.getPage(page);
      if (cancelled) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const fit = Math.min(wrapWidth - 24, 900) / base.width;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = pdfPage.getViewport({ scale: fit * zoom * dpr });
      const canvas = canvasRef.current;
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
      canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
      renderTaskRef.current?.cancel();
      const task = pdfPage.render({ canvasContext: canvas.getContext('2d'), canvas, viewport });
      renderTaskRef.current = task;
      try { await task.promise; } catch { /* cancelled render */ }
    })();
    return () => { cancelled = true; };
  }, [status, page, zoom, wrapWidth]);

  // Persist progress (debounced) so reopening resumes here.
  useEffect(() => {
    if (!resumedRef.current || status !== 'ready') return undefined;
    const t = setTimeout(() => {
      api(`/api/books/${book.id}/progress`, { method: 'PUT', body: { lastPage: page } }).catch(() => {});
    }, 600);
    return () => clearTimeout(t);
  }, [page, status, book.id, api]);

  const go = useCallback((p) => {
    setPage(Math.min(Math.max(1, p), numPages || 1));
  }, [numPages]);

  useEffect(() => {
    const onKey = (e) => {
      const rtl = lang === 'ar';
      if (e.key === 'ArrowLeft') go(page + (rtl ? 1 : -1));
      if (e.key === 'ArrowRight') go(page + (rtl ? -1 : 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [page, go, lang]);

  const toggleBookmark = async () => {
    try {
      if (bookmarks.includes(page)) {
        const { progress } = await api(`/api/books/${book.id}/bookmarks/${page}`, { method: 'DELETE' });
        setBookmarks(progress.bookmarks);
      } else {
        const { progress } = await api(`/api/books/${book.id}/bookmarks`, { method: 'POST', body: { page } });
        setBookmarks(progress.bookmarks);
      }
    } catch (e) { setError(e.message); }
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else wrapRef.current?.requestFullscreen?.();
  };

  const percent = numPages ? Math.round((page / numPages) * 100) : 0;
  const bookmarked = bookmarks.includes(page);

  return (
    <main className="reader" ref={wrapRef}>
      <div className="reader-head">
        <button className="btn ghost" onClick={onBack}>← {s.backToLibrary}</button>
        <h1>{pick(book.title, lang)}</h1>
        <span className="muted">{book.authorName}</span>
      </div>

      <div className="reader-bar">
        <button className="btn ghost" onClick={() => go(page - 1)} disabled={page <= 1}>{s.previous}</button>
        <span className="reader-page">
          {s.page}{' '}
          <input
            type="number" min="1" max={numPages || 1} value={page} dir="ltr"
            onChange={(e) => go(parseInt(e.target.value, 10) || 1)}
            aria-label={s.page}
          />{' '}
          {s.of} {numPages} · {percent}%
        </span>
        <button className="btn ghost" onClick={() => go(page + 1)} disabled={page >= numPages}>{s.next}</button>
        <span className="reader-tools">
          <button className="btn ghost" onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.2).toFixed(2)))} aria-label={s.zoomOut}>−</button>
          <button className="btn ghost" onClick={() => setZoom((z) => Math.min(3, +(z + 0.2).toFixed(2)))} aria-label={s.zoomIn}>+</button>
          <button className={`btn ${bookmarked ? 'primary' : 'ghost'}`} onClick={toggleBookmark}>
            {bookmarked ? '★' : '☆'} {s.bookmark}
          </button>
          <button className="btn ghost" onClick={toggleFullscreen}>{s.fullscreen}</button>
        </span>
      </div>

      <div className="progress-track" aria-hidden="true">
        <div className="progress-fill" style={{ width: `${percent}%` }} />
      </div>

      {bookmarks.length > 0 && (
        <div className="bookmark-row">
          <span className="muted">{s.bookmarks}:</span>
          {bookmarks.map((p) => (
            <button key={p} className={`chip ${p === page ? 'active' : ''}`} onClick={() => go(p)}>★ {p}</button>
          ))}
        </div>
      )}

      {status === 'loading' && <p className="empty">{s.loading}</p>}
      {status === 'error' && <div className="alert" role="alert">{error}</div>}
      <div className="reader-canvas-wrap" dir="ltr">
        <canvas ref={canvasRef} className="reader-canvas" dir="ltr" />
      </div>
      <p className="muted reader-note">{s.readerNote}</p>
    </main>
  );
}
