import { useEffect, useState, useCallback, lazy, Suspense } from 'react';
import { LANGS, t, pick, formatPrice } from './i18n.js';

const Reader = lazy(() => import('./Reader.jsx'));

const api = async (path, options = {}) => {
  const res = await fetch(path, {
    headers: options.body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    ...options,
    body: options.body && !(options.body instanceof FormData) ? JSON.stringify(options.body) : options.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
};

function Cover({ book, lang, large }) {
  if (book.hasCover) {
    return <img className={`cover ${large ? 'cover-lg' : ''}`} src={`/api/books/${book.id}/cover`} alt={pick(book.title, lang)} />;
  }
  return (
    <div className={`cover cover-css ${large ? 'cover-lg' : ''}`} style={{ background: `linear-gradient(150deg, ${book.coverColor}, #111827)` }}>
      <span className="cover-brand">KitabOS</span>
      <span className="cover-title">{pick(book.title, lang)}</span>
      <span className="cover-author">{book.authorName}</span>
    </div>
  );
}

export default function App() {
  const [lang, setLang] = useState(() => localStorage.getItem('kitabos-lang') || 'ar');
  const [user, setUser] = useState(null);
  const [view, setView] = useState('store'); // store | book | login | register | admin | library | reader
  const [books, setBooks] = useState([]);
  const [categories, setCategories] = useState([]);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [bookLang, setBookLang] = useState('');
  const [selected, setSelected] = useState(null);
  const [cartCount, setCartCount] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [storeKind, setStoreKind] = useState(null); // 'mongodb' | 'json-ephemeral'
  const s = t[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = LANGS.find((l) => l.code === lang).dir;
    localStorage.setItem('kitabos-lang', lang);
  }, [lang]);

  const loadBooks = useCallback(async () => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (category) params.set('category', category);
    if (bookLang) params.set('language', bookLang);
    const data = await api(`/api/books?${params}`);
    setBooks(data.books);
  }, [q, category, bookLang]);

  const refreshCart = useCallback(async () => {
    try {
      const cart = await api('/api/cart');
      setCartCount(cart.items.length);
    } catch { setCartCount(0); }
  }, []);

  useEffect(() => { if (user) refreshCart(); else setCartCount(0); }, [user, refreshCart]);

  useEffect(() => {
    api('/api/auth/me').then((d) => setUser(d.user)).catch(() => {});
    api('/api/categories').then((d) => setCategories(d.categories)).catch(() => {});
    api('/api/health').then((d) => setStoreKind(d.store)).catch(() => setStoreKind('down'));
  }, []);

  useEffect(() => {
    const id = setTimeout(() => loadBooks().catch((e) => setError(e.message)), 200);
    return () => clearTimeout(id);
  }, [loadBooks]);

  // Hash routing so library/reader/book pages have real URLs
  // (#/library, #/read/<id>, #/book/<id>) that survive reload.
  const navigate = useCallback((nextView, bookId) => {
    const hash = nextView === 'store' ? '#/'
      : nextView === 'book' ? `#/book/${bookId}`
      : nextView === 'reader' ? `#/read/${bookId}`
      : `#/${nextView}`;
    if (window.location.hash === hash) setView(nextView);
    else window.location.hash = hash;
  }, []);

  useEffect(() => {
    const parse = async () => {
      const parts = window.location.hash.replace(/^#\//, '').split('/');
      const [head, id] = parts;
      if (head === 'book' || head === 'read') {
        try {
          const data = await api(`/api/books/${id}`);
          setSelected(data.book);
          setView(head === 'read' ? 'reader' : 'book');
        } catch { setView('store'); }
      } else if (['library', 'admin', 'login', 'register', 'cart', 'checkout', 'orders', 'author'].includes(head)) {
        setView(head);
      } else {
        setView('store');
      }
      window.scrollTo(0, 0);
    };
    parse();
    window.addEventListener('hashchange', parse);
    return () => window.removeEventListener('hashchange', parse);
  }, []);

  const logout = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    setUser(null);
    navigate('store');
  };

  const openBook = (book) => { setSelected(book); navigate('book', book.id); };

  const addToCart = async (book, goCheckout = false) => {
    if (!user) { navigate('login'); return; }
    try {
      if (!book.inCart) await api('/api/cart/items', { method: 'POST', body: { bookId: book.id } });
      setSelected((cur) => (cur && cur.id === book.id ? { ...cur, inCart: true } : cur));
      await refreshCart();
      if (goCheckout) navigate('checkout');
      else setNotice(s.inCart);
    } catch (e) { setError(e.message); }
  };
  const openReader = (book) => { setSelected(book); navigate('reader', book.id); };

  return (
    <div className="app">
      <header className="topbar">
        <button className="brand" onClick={() => navigate('store')}>
          <span className="brand-mark">ك</span>
          <span>KitabOS<small>{s.tagline}</small></span>
        </button>
        <nav className="top-actions">
          <div className="lang-switch" role="group" aria-label="Language">
            {LANGS.map((l) => (
              <button key={l.code} className={lang === l.code ? 'active' : ''} onClick={() => setLang(l.code)}>{l.label}</button>
            ))}
          </div>
          {user && <button className="btn ghost" onClick={() => navigate('library')}>{s.library}</button>}
          {user && user.role !== 'admin' && (
            <button className="btn ghost" onClick={() => navigate('cart')}>
              {s.cart}{cartCount > 0 ? ` (${cartCount})` : ''}
            </button>
          )}
          {user && user.role !== 'admin' && <button className="btn ghost" onClick={() => navigate('orders')}>{s.orders}</button>}
          {user?.role === 'admin' && <button className="btn ghost" onClick={() => navigate('admin')}>{s.admin}</button>}
          {user?.role === 'author' && <button className="btn ghost" onClick={() => navigate('author')}>{s.authorDash}</button>}
          {user?.role === 'reader' && <button className="btn ghost" onClick={() => navigate('author')}>{s.becomeAuthor}</button>}
          {user ? (
            <>
              <span className="hello">{s.welcome}، {user.name}</span>
              <button className="btn ghost" onClick={logout}>{s.logout}</button>
            </>
          ) : (
            <>
              <button className="btn ghost" onClick={() => navigate('login')}>{s.login}</button>
              <button className="btn primary" onClick={() => navigate('register')}>{s.register}</button>
            </>
          )}
        </nav>
      </header>

      <div className="alert warn page-alert" role="note">
        {storeKind === 'mongodb' ? s.mongoNote : storeKind === 'down' ? s.dbDownNote : s.stagingNote}
      </div>
      {error && <div className="alert" role="alert">{error}<button onClick={() => setError('')}>×</button></div>}
      {notice && <div className="alert ok page-alert" role="status">{notice}<button onClick={() => setNotice('')}>×</button></div>}

      {view === 'store' && (
        <main>
          <section className="hero">
            <h1>{s.tagline}</h1>
            <p>{s.hero}</p>
            <div className="filters">
              <input type="search" placeholder={s.search} value={q} onChange={(e) => setQ(e.target.value)} />
              <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label={s.category}>
                <option value="">{s.allCategories}</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{pick(c.name, lang)}</option>)}
              </select>
              <select value={bookLang} onChange={(e) => setBookLang(e.target.value)} aria-label={s.language}>
                <option value="">{s.allLanguages}</option>
                <option value="ar">العربية</option>
                <option value="fr">Français</option>
                <option value="en">English</option>
              </select>
            </div>
          </section>
          {books.length === 0 ? <p className="empty">{s.noBooks}</p> : (
            <section className="grid">
              {books.map((book) => (
                <article key={book.id} className="card" onClick={() => openBook(book)}>
                  <Cover book={book} lang={lang} />
                  <div className="card-body">
                    <h2>{pick(book.title, lang)}</h2>
                    <p className="muted">{s.by} {book.authorName} · {book.pageCount} {s.pages}</p>
                    <div className="card-foot">
                      <strong className="price">{formatPrice(book.priceCentimes, lang)}</strong>
                      <span className="badge">{book.language.toUpperCase()}</span>
                    </div>
                  </div>
                </article>
              ))}
            </section>
          )}
        </main>
      )}

      {view === 'book' && selected && (
        <main className="detail">
          <button className="btn ghost" onClick={() => navigate('store')}>← {s.back}</button>
          <div className="detail-grid">
            <Cover book={selected} lang={lang} large />
            <div>
              <h1>{pick(selected.title, lang)}</h1>
              <p className="muted">{s.by} {selected.authorName} · {selected.pageCount} {s.pages} · {selected.language.toUpperCase()}</p>
              <p>{pick(selected.description, lang)}</p>
              <p className="price big">{formatPrice(selected.priceCentimes, lang)}</p>
              {selected.entitled || user?.role === 'admin' ? (
                <button className="btn primary" onClick={() => openReader(selected)}>{s.readNow}</button>
              ) : selected.pendingOrder ? (
                <span className="row-actions">
                  <span className="badge warn">{s.pendingOrder}</span>
                  <button className="btn primary" onClick={() => navigate('orders')}>{s.viewOrders}</button>
                </span>
              ) : !user ? (
                <button className="btn primary" onClick={() => navigate('login')}>{s.loginToBuy}</button>
              ) : (
                <span className="row-actions">
                  <button className="btn primary" onClick={() => addToCart(selected, true)}>{s.buyNow}</button>
                  <button className="btn ghost" onClick={() => addToCart(selected)} disabled={selected.inCart}>
                    {selected.inCart ? s.inCart : s.addToCart}
                  </button>
                </span>
              )}
              <p className="muted small">{s.manualPayment}</p>
              <h2 className="preview-title">{s.preview}</h2>
              <p className="muted">{s.previewNote}</p>
              <iframe className="preview-frame" title={s.preview} src={`/api/books/${selected.id}/preview`} />
            </div>
          </div>
        </main>
      )}

      {(view === 'login' || view === 'register') && (
        <AuthForm
          mode={view} s={s}
          onDone={(u) => { setUser(u); navigate(u.role === 'admin' ? 'admin' : u.role === 'author' ? 'author' : 'library'); }}
          onSwitch={() => navigate(view === 'login' ? 'register' : 'login')}
        />
      )}

      {view === 'library' && user && (
        <Library s={s} lang={lang} onRead={openReader} onBrowse={() => navigate('store')} onError={setError} />
      )}
      {view === 'library' && !user && (
        <main className="auth-wrap"><div className="panel center">
          <p>{s.emptyLibrary}</p>
          <button className="btn primary" onClick={() => navigate('login')}>{s.login}</button>
        </div></main>
      )}

      {view === 'reader' && selected && user && (
        <Suspense fallback={<main><p className="empty">{s.loading}</p></main>}>
          <Reader book={selected} s={s} lang={lang} api={api} onBack={() => navigate('library')} />
        </Suspense>
      )}
      {view === 'reader' && !user && (
        <main className="auth-wrap"><div className="panel center">
          <button className="btn primary" onClick={() => navigate('login')}>{s.login}</button>
        </div></main>
      )}

      {view === 'cart' && user && (
        <Cart s={s} lang={lang} onError={setError} refreshCart={refreshCart}
          onCheckout={() => navigate('checkout')} onBrowse={() => navigate('store')} />
      )}
      {view === 'checkout' && user && (
        <Checkout s={s} lang={lang} onError={setError} refreshCart={refreshCart}
          onPlaced={() => { setNotice(s.orderPlaced); navigate('orders'); }}
          onBrowse={() => navigate('store')} />
      )}
      {view === 'orders' && user && (
        <Orders s={s} lang={lang} onError={setError} onRead={openReader} onBrowse={() => navigate('store')} />
      )}
      {(view === 'cart' || view === 'checkout' || view === 'orders') && !user && (
        <main className="auth-wrap"><div className="panel center">
          <button className="btn primary" onClick={() => navigate('login')}>{s.login}</button>
        </div></main>
      )}

      {view === 'author' && user && user.role !== 'admin' && (
        <AuthorArea s={s} lang={lang} user={user} categories={categories} onError={setError} onRead={openReader} />
      )}
      {view === 'author' && !user && (
        <main className="auth-wrap"><div className="panel center">
          <button className="btn primary" onClick={() => navigate('login')}>{s.login}</button>
        </div></main>
      )}

      {view === 'admin' && user?.role === 'admin' && (
        <Admin s={s} lang={lang} categories={categories} setCategories={setCategories} onError={setError} refreshStore={loadBooks} />
      )}

      <footer>{s.demoNote} · KitabOS</footer>
    </div>
  );
}

// --- Phase 4: author onboarding + dashboard (mock payouts) ---
function AuthorArea({ s, lang, user, categories, onError, onRead }) {
  const [me, setMe] = useState(null);
  const [dash, setDash] = useState(null);
  const [applyForm, setApplyForm] = useState({ penName: '', bio: '', payoutNote: '' });
  const [bookForm, setBookForm] = useState({
    titleAr: '', titleFr: '', titleEn: '', descriptionAr: '', categoryId: '',
    priceDh: '', language: 'ar', previewPages: 3, rightsConfirmed: false,
  });
  const [pdf, setPdf] = useState(null);
  const [cover, setCover] = useState(null);
  const [payoutDh, setPayoutDh] = useState('');
  const [msg, setMsg] = useState('');

  const reload = useCallback(async () => {
    const m = await api('/api/author/me');
    setMe(m);
    if (m.isAuthor) setDash(await api('/api/author/dashboard'));
  }, []);
  useEffect(() => { reload().catch((e) => onError(e.message)); }, [reload, onError]);
  useEffect(() => {
    setBookForm((f) => ({ ...f, categoryId: f.categoryId || categories[0]?.id || '' }));
  }, [categories]);

  if (!me) return <main><p className="empty">{s.loading}</p></main>;

  if (!me.isAuthor) {
    const app = me.application;
    return (
      <main className="auth-wrap">
        <div className="panel">
          <h1>{s.becomeAuthor}</h1>
          <p className="muted">{s.authorIntro}</p>
          {msg && <div className="alert ok">{msg}</div>}
          {app?.status === 'pending' ? <p className="alert warn">{s.applicationPending}</p> : (
            <form onSubmit={async (e) => {
              e.preventDefault();
              try {
                await api('/api/author/apply', { method: 'POST', body: applyForm });
                setMsg(s.applicationPending); await reload();
              } catch (ex) { onError(ex.message); }
            }}>
              {app?.status === 'rejected' && <p className="alert">{s.applicationRejected}</p>}
              <label>{s.penName}<input required value={applyForm.penName}
                onChange={(e) => setApplyForm({ ...applyForm, penName: e.target.value })} /></label>
              <label>{s.bio}<textarea rows={3} value={applyForm.bio}
                onChange={(e) => setApplyForm({ ...applyForm, bio: e.target.value })} /></label>
              <label>{s.payoutNote}<input value={applyForm.payoutNote}
                onChange={(e) => setApplyForm({ ...applyForm, payoutNote: e.target.value })} /></label>
              <button className="btn primary full" type="submit">{s.applyAuthor}</button>
            </form>
          )}
        </div>
      </main>
    );
  }

  if (!dash) return <main><p className="empty">{s.loading}</p></main>;
  const t2 = dash.totals;
  const money = (c) => formatPrice(c, lang);

  const addBook = async (e) => {
    e.preventDefault();
    const fd = new FormData();
    fd.append('titleAr', bookForm.titleAr); fd.append('titleFr', bookForm.titleFr);
    fd.append('titleEn', bookForm.titleEn); fd.append('descriptionAr', bookForm.descriptionAr);
    fd.append('categoryId', bookForm.categoryId);
    fd.append('priceCentimes', String(Math.round(parseFloat(bookForm.priceDh || '0') * 100)));
    fd.append('language', bookForm.language);
    fd.append('previewPages', String(bookForm.previewPages));
    fd.append('rightsConfirmed', String(bookForm.rightsConfirmed));
    if (pdf) fd.append('pdf', pdf);
    if (cover) fd.append('cover', cover);
    try {
      await api('/api/author/books', { method: 'POST', body: fd });
      setMsg('✓'); setPdf(null); setCover(null); await reload();
    } catch (ex) { onError(ex.message); }
  };
  const bookAction = async (book, action) => {
    try {
      if (action === 'submit') await api(`/api/author/books/${book.id}/submit`, { method: 'POST', body: {} });
      if (action === 'hide') await api(`/api/author/books/${book.id}`, { method: 'PATCH', body: { status: 'hidden' } });
      if (action === 'delete') await api(`/api/author/books/${book.id}`, { method: 'DELETE' });
      setMsg('✓'); await reload();
    } catch (ex) { onError(ex.message); }
  };
  const requestPayout = async (e) => {
    e.preventDefault();
    try {
      const amountCentimes = payoutDh ? Math.round(parseFloat(payoutDh) * 100) : undefined;
      await api('/api/author/payouts/request', { method: 'POST', body: { amountCentimes } });
      setMsg('✓'); setPayoutDh(''); await reload();
    } catch (ex) { onError(ex.message); }
  };

  return (
    <main className="admin">
      <h1>{s.authorDash} — {dash.profile?.penName || user.name}</h1>
      <p className="muted">{s.commission}: {dash.commissionPercent}% · {s.payoutMockNote}</p>
      {msg && <div className="alert ok">{msg}</div>}
      <section className="stats">
        {[[s.balance, money(t2.availableCentimes)], [s.earnings, money(t2.earningsCentimes)],
          [s.grossSales, money(t2.grossCentimes)], [s.commission, money(t2.commissionCentimes)],
          [s.paidOut, money(t2.paidOutCentimes)], [s.sales, t2.salesCount]]
          .map(([label, value]) => <div key={label} className="stat"><strong>{value}</strong><span>{label}</span></div>)}
      </section>

      <section className="panel">
        <h2>{s.myBooks}</h2>
        <ul className="rows">
          {dash.books.map((book) => (
            <li key={book.id}>
              <span>
                {pick(book.title, lang)}{' '}
                <small className="muted">
                  · {money(book.priceCentimes)} · {book.status}
                  {book.reviewState === 'in_review' ? ` · ${s.inReview}` : ''}
                  {' · '}{book.salesCount} {s.sales} · {s.earnings} {money(book.earningsCentimes)}
                </small>
              </span>
              <span className="row-actions wrap">
                <button className="btn ghost" onClick={() => onRead(book)}>{s.readNow}</button>
                {book.status === 'draft' && book.reviewState !== 'in_review' && (
                  <button className="btn primary" onClick={() => bookAction(book, 'submit')}>{s.submitReview}</button>
                )}
                {book.status === 'published' && (
                  <button className="btn ghost" onClick={() => bookAction(book, 'hide')}>{s.hideBook}</button>
                )}
                {book.status === 'draft' && (
                  <button className="btn ghost danger" onClick={() => bookAction(book, 'delete')}>{s.delete}</button>
                )}
              </span>
            </li>
          ))}
        </ul>
        <h3>{s.addMyBook}</h3>
        <form className="book-form" onSubmit={addBook}>
          <label>{s.titleAr}<input value={bookForm.titleAr} onChange={(e) => setBookForm({ ...bookForm, titleAr: e.target.value })} /></label>
          <label>{s.titleFr}<input value={bookForm.titleFr} onChange={(e) => setBookForm({ ...bookForm, titleFr: e.target.value })} /></label>
          <label>{s.titleEn}<input value={bookForm.titleEn} onChange={(e) => setBookForm({ ...bookForm, titleEn: e.target.value })} /></label>
          <label className="wide">{s.descAr}<textarea rows={2} value={bookForm.descriptionAr} onChange={(e) => setBookForm({ ...bookForm, descriptionAr: e.target.value })} /></label>
          <label>{s.category}
            <select value={bookForm.categoryId} onChange={(e) => setBookForm({ ...bookForm, categoryId: e.target.value })}>
              {categories.map((c) => <option key={c.id} value={c.id}>{pick(c.name, lang)}</option>)}
            </select>
          </label>
          <label>{s.priceDh}<input type="number" min="0" step="0.01" value={bookForm.priceDh} onChange={(e) => setBookForm({ ...bookForm, priceDh: e.target.value })} /></label>
          <label>{s.language}
            <select value={bookForm.language} onChange={(e) => setBookForm({ ...bookForm, language: e.target.value })}>
              <option value="ar">العربية</option><option value="fr">Français</option><option value="en">English</option>
            </select>
          </label>
          <label>{s.pdfFile}<input type="file" accept="application/pdf" required onChange={(e) => setPdf(e.target.files[0])} /></label>
          <label>{s.coverFile}<input type="file" accept="image/png,image/jpeg" onChange={(e) => setCover(e.target.files[0])} /></label>
          <label className="check wide">
            <input type="checkbox" checked={bookForm.rightsConfirmed} onChange={(e) => setBookForm({ ...bookForm, rightsConfirmed: e.target.checked })} />
            {s.rights}
          </label>
          <button className="btn primary" type="submit">{s.save}</button>
        </form>
      </section>

      <section className="panel">
        <h2>{s.ledger}</h2>
        <ul className="rows">
          {dash.ledger.map((e) => (
            <li key={e.id}>
              <span>
                {e.orderNumber} · {e.type}{' '}
                <small className="muted">
                  {s.grossSales} {money(e.grossCentimes)}
                  {e.discountShareCentimes ? ` · ${s.discount} −${money(e.discountShareCentimes)}` : ''}
                  {' · '}{s.commission} {e.commissionPercent}% −{money(e.commissionCentimes)}
                </small>
              </span>
              <strong>{money(e.earningCentimes)}</strong>
            </li>
          ))}
        </ul>
        <h3>{s.requestPayout}</h3>
        <p className="muted">{s.payoutMockNote} {s.balance}: {money(t2.availableCentimes)} · min {money(dash.payoutMinCentimes)}</p>
        <form className="inline-form" onSubmit={requestPayout}>
          <input type="number" min="0" step="0.01" placeholder={s.amountDh} value={payoutDh}
            onChange={(e) => setPayoutDh(e.target.value)} />
          <button className="btn primary" type="submit">{s.requestPayout}</button>
        </form>
        <h3>{s.payoutHistory}</h3>
        <ul className="rows">
          {dash.payouts.map((p) => (
            <li key={p.id}>
              <span>{money(p.amountCentimes)} <small className="muted">· {p.status === 'paid_mock' ? s.paidMock : p.status === 'requested' ? s.requested : p.status}{p.reference ? ` · ${p.reference}` : ''}</small></span>
              <small className="muted">{String(p.createdAt).slice(0, 10)}</small>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

function Library({ s, lang, onRead, onBrowse, onError }) {
  const [items, setItems] = useState(null);
  useEffect(() => {
    api('/api/library').then((d) => setItems(d.items)).catch((e) => onError(e.message));
  }, [onError]);
  return (
    <main className="library">
      <h1>{s.library}</h1>
      {items === null ? <p className="empty">{s.loading}</p>
        : items.length === 0 ? (
          <div className="center">
            <p className="empty">{s.emptyLibrary}</p>
            <button className="btn primary" onClick={onBrowse}>{s.store}</button>
          </div>
        ) : (
          <section className="grid">
            {items.map(({ book, progress }) => (
              <article key={book.id} className="card" onClick={() => onRead(book)}>
                <Cover book={book} lang={lang} />
                <div className="card-body">
                  <h2>{pick(book.title, lang)}</h2>
                  <p className="muted">{s.by} {book.authorName} · {s.page} {progress.lastPage} {s.of} {book.pageCount}</p>
                  <div className="progress-track" aria-hidden="true">
                    <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
                  </div>
                  <div className="card-foot">
                    <strong className="price">{progress.percent}%</strong>
                    <span className="badge">{s.continueReading}</span>
                  </div>
                </div>
              </article>
            ))}
          </section>
        )}
    </main>
  );
}

function AuthForm({ mode, s, onDone, onSwitch }) {
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    try {
      const data = await api(`/api/auth/${mode === 'login' ? 'login' : 'register'}`, {
        method: 'POST',
        body: mode === 'login' ? { email: form.email, password: form.password } : form,
      });
      onDone(data.user);
    } catch (ex) { setErr(ex.message); }
  };
  return (
    <main className="auth-wrap">
      <form className="panel" onSubmit={submit}>
        <h1>{mode === 'login' ? s.login : s.register}</h1>
        {err && <div className="alert">{err}</div>}
        {mode === 'register' && (
          <label>{s.name}<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        )}
        <label>{s.email}<input required type="email" dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        <label>{s.password}<input required type="password" dir="ltr" minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
        <button className="btn primary full" type="submit">{mode === 'login' ? s.login : s.createAccount}</button>
        <p className="muted center">
          {mode === 'login' ? s.noAccount : s.haveAccount}{' '}
          <button type="button" className="link" onClick={onSwitch}>{mode === 'login' ? s.register : s.login}</button>
        </p>
      </form>
    </main>
  );
}

function Admin({ s, lang, categories, setCategories, onError, refreshStore }) {
  const [stats, setStats] = useState(null);
  const [books, setBooks] = useState([]);
  const [catForm, setCatForm] = useState({ ar: '', fr: '', en: '' });
  const [bookForm, setBookForm] = useState({
    titleAr: '', titleFr: '', titleEn: '', authorName: '', descriptionAr: '',
    categoryId: '', priceDh: '', language: 'ar', status: 'draft', previewPages: 3, rightsConfirmed: false,
  });
  const [users, setUsers] = useState([]);
  const [entitlements, setEntitlements] = useState([]);
  const [grantForm, setGrantForm] = useState({ userId: '', bookId: '' });
  const [orders, setOrders] = useState([]);
  const [coupons, setCoupons] = useState([]);
  const [outbox, setOutbox] = useState([]);
  const [instructions, setInstructions] = useState('');
  const [couponForm, setCouponForm] = useState({ code: '', type: 'percent', value: '', maxUses: '', expiresAt: '' });
  const [refundReasons, setRefundReasons] = useState({});
  const [applications, setApplications] = useState([]);
  const [authorsAdmin, setAuthorsAdmin] = useState([]);
  const [authorSettings, setAuthorSettings] = useState({ commissionPercent: 15, payoutMinCentimes: 5000 });
  const [payoutsAdmin, setPayoutsAdmin] = useState([]);
  const [pdf, setPdf] = useState(null);
  const [cover, setCover] = useState(null);
  const [msg, setMsg] = useState('');

  const reload = useCallback(async () => {
    const [st, bk, cats, us, ents, ords, coups, out, settings, apps, auths, pays] = await Promise.all([
      api('/api/admin/stats'), api('/api/admin/books'), api('/api/categories'),
      api('/api/admin/users'), api('/api/admin/entitlements'),
      api('/api/admin/orders'), api('/api/admin/coupons'),
      api('/api/admin/email-outbox'), api('/api/admin/settings'),
      api('/api/admin/author-applications'), api('/api/admin/authors'),
      api('/api/admin/payouts'),
    ]);
    setApplications(apps.applications); setAuthorsAdmin(auths.authors);
    setAuthorSettings(auths.settings); setPayoutsAdmin(pays.payouts);
    setOrders(ords.orders); setCoupons(coups.coupons);
    setOutbox(out.emails); setInstructions(settings.paymentInstructions);
    setStats(st); setBooks(bk.books); setCategories(cats.categories);
    setUsers(us.users); setEntitlements(ents.entitlements);
    setGrantForm((f) => ({
      userId: f.userId || us.users.find((u) => u.role === 'reader')?.id || '',
      bookId: f.bookId || bk.books.find((b) => b.status === 'published')?.id || '',
    }));
    setBookForm((f) => ({ ...f, categoryId: f.categoryId || cats.categories[0]?.id || '' }));
  }, [setCategories]);

  useEffect(() => { reload().catch((e) => onError(e.message)); }, [reload, onError]);

  const addCategory = async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/categories', { method: 'POST', body: { name: catForm } });
      setCatForm({ ar: '', fr: '', en: '' });
      await reload();
    } catch (ex) { onError(ex.message); }
  };

  const deleteCategory = async (id) => {
    try { await api(`/api/admin/categories/${id}`, { method: 'DELETE' }); await reload(); }
    catch (ex) { onError(ex.message); }
  };

  const addBook = async (e) => {
    e.preventDefault();
    const fd = new FormData();
    fd.append('titleAr', bookForm.titleAr);
    fd.append('titleFr', bookForm.titleFr);
    fd.append('titleEn', bookForm.titleEn);
    fd.append('authorName', bookForm.authorName);
    fd.append('descriptionAr', bookForm.descriptionAr);
    fd.append('categoryId', bookForm.categoryId);
    fd.append('priceCentimes', String(Math.round(parseFloat(bookForm.priceDh || '0') * 100)));
    fd.append('language', bookForm.language);
    fd.append('status', bookForm.status);
    fd.append('previewPages', String(bookForm.previewPages));
    fd.append('rightsConfirmed', String(bookForm.rightsConfirmed));
    if (pdf) fd.append('pdf', pdf);
    if (cover) fd.append('cover', cover);
    try {
      await api('/api/admin/books', { method: 'POST', body: fd });
      setMsg('✓');
      setPdf(null); setCover(null);
      await reload(); refreshStore();
    } catch (ex) { onError(ex.message); }
  };

  const setStatus = async (book, status) => {
    try {
      await api(`/api/admin/books/${book.id}`, { method: 'PATCH', body: { status } });
      await reload(); refreshStore();
    } catch (ex) { onError(ex.message); }
  };

  const grantBook = async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/entitlements', { method: 'POST', body: grantForm });
      setMsg('✓');
      await reload();
    } catch (ex) { onError(ex.message); }
  };

  const revokeGrant = async (ent) => {
    try { await api(`/api/admin/entitlements/${ent.id}`, { method: 'DELETE' }); await reload(); }
    catch (ex) { onError(ex.message); }
  };

  const orderAction = async (order, action) => {
    try {
      await api(`/api/admin/orders/${order.id}/${action}`, {
        method: 'POST',
        body: action === 'refund' ? { reason: refundReasons[order.id] || '' } : {},
      });
      setMsg('✓');
      await reload();
    } catch (ex) { onError(ex.message); }
  };

  const addCoupon = async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/coupons', {
        method: 'POST',
        body: {
          code: couponForm.code, type: couponForm.type,
          value: parseInt(couponForm.value, 10),
          maxUses: couponForm.maxUses ? parseInt(couponForm.maxUses, 10) : null,
          expiresAt: couponForm.expiresAt || null,
        },
      });
      setCouponForm({ code: '', type: 'percent', value: '', maxUses: '', expiresAt: '' });
      await reload();
    } catch (ex) { onError(ex.message); }
  };

  const toggleCoupon = async (coupon) => {
    try {
      await api(`/api/admin/coupons/${coupon.id}`, { method: 'PATCH', body: { active: !coupon.active } });
      await reload();
    } catch (ex) { onError(ex.message); }
  };

  const deleteCoupon = async (coupon) => {
    try { await api(`/api/admin/coupons/${coupon.id}`, { method: 'DELETE' }); await reload(); }
    catch (ex) { onError(ex.message); }
  };

  const saveInstructions = async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/settings', { method: 'PUT', body: { paymentInstructions: instructions } });
      setMsg('✓');
    } catch (ex) { onError(ex.message); }
  };

  const decideApplication = async (app, action) => {
    try {
      await api(`/api/admin/author-applications/${app.id}/${action}`, { method: 'POST', body: {} });
      setMsg('✓'); await reload();
    } catch (ex) { onError(ex.message); }
  };
  const payoutAction = async (payout, action) => {
    try {
      await api(`/api/admin/payouts/${payout.id}/${action}`, { method: 'POST', body: {} });
      setMsg('✓'); await reload();
    } catch (ex) { onError(ex.message); }
  };
  const saveAuthorSettings = async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/author-settings', {
        method: 'PUT',
        body: {
          commissionPercent: parseFloat(authorSettings.commissionPercent),
          payoutMinCentimes: parseInt(authorSettings.payoutMinCentimes, 10),
        },
      });
      setMsg('✓'); await reload();
    } catch (ex) { onError(ex.message); }
  };
  const deleteBook = async (book) => {
    try { await api(`/api/admin/books/${book.id}`, { method: 'DELETE' }); await reload(); refreshStore(); }
    catch (ex) { onError(ex.message); }
  };

  return (
    <main className="admin">
      <h1>{s.admin}</h1>
      {msg && <div className="alert ok">{msg}</div>}
      {stats && (
        <section className="stats">
          {[[s.books, stats.books], [s.published, stats.published], [s.draft, stats.draft], [s.hidden, stats.hidden], [s.categories, stats.categories], [s.users, stats.users], [s.entitlements, stats.entitlements ?? 0], [s.ordersPending, stats.ordersPending ?? 0], [s.ordersPaid, stats.ordersPaid ?? 0], [s.revenue, `${((stats.revenueCentimes ?? 0) / 100).toFixed(2)} ${s.dh}`]]
            .map(([label, value]) => <div key={label} className="stat"><strong>{value}</strong><span>{label}</span></div>)}
        </section>
      )}


      <section className="panel">
        <h2>{s.authorApplications}</h2>
        {applications.length === 0 ? <p className="muted">—</p> : (
          <ul className="rows">
            {applications.map((app) => (
              <li key={app.id}>
                <span>
                  <strong>{app.penName}</strong>{' '}
                  <small className="muted">
                    {app.user ? `${app.user.name} (${app.user.email})` : app.userId}
                    {' · '}{app.status}{app.bio ? ` · ${app.bio}` : ''}
                  </small>
                </span>
                {app.status === 'pending' && (
                  <span className="row-actions">
                    <button className="btn primary" onClick={() => decideApplication(app, 'approve')}>{s.approve}</button>
                    <button className="btn ghost danger" onClick={() => decideApplication(app, 'reject')}>{s.reject}</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <h3>{s.authorsAdmin}</h3>
        <ul className="rows">
          {authorsAdmin.map((a) => (
            <li key={a.id}>
              <span>
                <strong>{a.profile?.penName || a.name}</strong>{' '}
                <small className="muted">
                  {a.email} · {a.books} {s.books} · {s.commission} {a.commissionPercent}%
                  {' · '}{s.earnings} {formatPrice(a.totals.earningsCentimes, lang)}
                  {' · '}{s.balance} {formatPrice(a.totals.availableCentimes, lang)}
                </small>
              </span>
            </li>
          ))}
        </ul>
        <form className="inline-form" onSubmit={saveAuthorSettings}>
          <label>{s.commissionPercent}
            <input type="number" min="0" max="90" step="0.5" value={authorSettings.commissionPercent}
              onChange={(e) => setAuthorSettings({ ...authorSettings, commissionPercent: e.target.value })} />
          </label>
          <label>{s.payoutMin}
            <input type="number" min="0" step="1" value={authorSettings.payoutMinCentimes}
              onChange={(e) => setAuthorSettings({ ...authorSettings, payoutMinCentimes: e.target.value })} />
          </label>
          <button className="btn primary" type="submit">{s.saveSettings}</button>
        </form>
        <h3>{s.payoutsAdmin}</h3>
        <p className="muted">{s.payoutMockNote}</p>
        <ul className="rows">
          {payoutsAdmin.map((payout) => (
            <li key={payout.id}>
              <span>
                {payout.author?.penName || payout.authorId} · {formatPrice(payout.amountCentimes, lang)}{' '}
                <small className="muted">
                  {payout.status === 'paid_mock' ? s.paidMock : payout.status === 'requested' ? s.requested : payout.status}
                  {payout.reference ? ` · ${payout.reference}` : ''}
                </small>
              </span>
              {payout.status === 'requested' && (
                <span className="row-actions">
                  <button className="btn primary" onClick={() => payoutAction(payout, 'pay')}>{s.payMock}</button>
                  <button className="btn ghost danger" onClick={() => payoutAction(payout, 'reject')}>{s.reject}</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>{s.adminOrders}</h2>
        <p className="muted">{s.manualPayment}</p>
        {orders.length === 0 ? <p className="muted">{s.noOrders}</p> : (
          <ul className="rows">
            {orders.map((order) => (
              <li key={order.id} className="order-row">
                <div className="order-main">
                  <strong>{s.orderNumber} {order.number}</strong>
                  <span className={`badge status-${order.status}`}>{statusLabel(s, order.status)}</span>
                  <span className="muted">
                    {s.buyer}: {order.user ? `${order.user.name} (${order.user.email})` : order.userId}
                  </span>
                  <span>{order.items.map((i) => pick(i.title, lang)).join(' · ')}</span>
                  <span className="muted">
                    {s.subtotal} {formatPrice(order.subtotalCentimes, lang)}
                    {order.discountCentimes > 0 && ` · ${s.discount} −${formatPrice(order.discountCentimes, lang)} (${order.couponCode})`}
                    {' · '}<strong>{s.total} {formatPrice(order.totalCentimes, lang)}</strong>
                  </span>
                  {order.paymentReference && (
                    <span className="muted">{s.paymentReference}: <bdi>{order.paymentReference}</bdi>{order.paymentNote ? ` — ${order.paymentNote}` : ''}</span>
                  )}
                  {order.status === 'refunded' && order.refundReason && (
                    <span className="muted">{s.refundReason}: {order.refundReason}</span>
                  )}
                </div>
                <span className="row-actions wrap">
                  {order.status === 'pending_payment' && (
                    <>
                      <button className="btn primary" onClick={() => orderAction(order, 'confirm')}>{s.confirmPayment}</button>
                      <button className="btn ghost danger" onClick={() => orderAction(order, 'cancel')}>{s.cancelOrder}</button>
                    </>
                  )}
                  {order.status === 'paid' && (
                    <>
                      <input placeholder={s.refundReason} value={refundReasons[order.id] || ''}
                        onChange={(e) => setRefundReasons({ ...refundReasons, [order.id]: e.target.value })} />
                      <button className="btn ghost danger" onClick={() => orderAction(order, 'refund')}>{s.refund}</button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={saveInstructions}>
          <label>{s.paymentInstructions}
            <textarea rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          </label>
          <button className="btn ghost" type="submit">{s.save}</button>
        </form>
      </section>

      <section className="panel">
        <h2>{s.adminCoupons}</h2>
        <ul className="rows">
          {coupons.map((coupon) => (
            <li key={coupon.id}>
              <span>
                <strong dir="ltr">{coupon.code}</strong>{' '}
                <small className="muted">
                  · {coupon.type === 'percent' ? `${coupon.value}%` : formatPrice(coupon.value, lang)}
                  {' · '}{s.used} {coupon.usedCount}{coupon.maxUses ? `/${coupon.maxUses}` : ''}
                  {coupon.expiresAt ? ` · ${coupon.expiresAt.slice(0, 10)}` : ''}
                  {' · '}{coupon.active ? s.active : s.deactivate}
                </small>
              </span>
              <span className="row-actions">
                <button className="btn ghost" onClick={() => toggleCoupon(coupon)}>
                  {coupon.active ? s.deactivate : s.activate}
                </button>
                <button className="btn ghost danger" onClick={() => deleteCoupon(coupon)}>{s.delete}</button>
              </span>
            </li>
          ))}
        </ul>
        <form className="inline-form" onSubmit={addCoupon}>
          <input placeholder={s.couponCode} dir="ltr" required value={couponForm.code}
            onChange={(e) => setCouponForm({ ...couponForm, code: e.target.value })} />
          <select value={couponForm.type} onChange={(e) => setCouponForm({ ...couponForm, type: e.target.value })} aria-label={s.couponType}>
            <option value="percent">{s.percent}</option>
            <option value="fixed">{s.fixed}</option>
          </select>
          <input placeholder={s.couponValue} type="number" min="1" required value={couponForm.value}
            onChange={(e) => setCouponForm({ ...couponForm, value: e.target.value })} />
          <input placeholder={s.maxUses} type="number" min="1" value={couponForm.maxUses}
            onChange={(e) => setCouponForm({ ...couponForm, maxUses: e.target.value })} />
          <input type="date" aria-label={s.expiresAt} value={couponForm.expiresAt}
            onChange={(e) => setCouponForm({ ...couponForm, expiresAt: e.target.value })} />
          <button className="btn primary" type="submit">{s.addCoupon}</button>
        </form>
      </section>

      <section className="panel">
        <h2>{s.emailOutbox}</h2>
        <p className="muted">{s.outboxNote}</p>
        <ul className="rows">
          {outbox.slice(0, 20).map((mail) => (
            <li key={mail.id}>
              <span>{mail.subject} <small className="muted">· {mail.toEmail} · {mail.type} · {mail.status}</small></span>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>{s.categories}</h2>
        <ul className="rows">
          {categories.map((c) => (
            <li key={c.id}><span>{pick(c.name, lang)}</span>
              <button className="btn ghost danger" onClick={() => deleteCategory(c.id)}>{s.delete}</button></li>
          ))}
        </ul>
        <form className="inline-form" onSubmit={addCategory}>
          <input placeholder="العربية" value={catForm.ar} onChange={(e) => setCatForm({ ...catForm, ar: e.target.value })} />
          <input placeholder="Français" value={catForm.fr} onChange={(e) => setCatForm({ ...catForm, fr: e.target.value })} />
          <input placeholder="English" value={catForm.en} onChange={(e) => setCatForm({ ...catForm, en: e.target.value })} />
          <button className="btn primary" type="submit">{s.addCategory}</button>
        </form>
      </section>

      <section className="panel">
        <h2>{s.addBook}</h2>
        <form className="book-form" onSubmit={addBook}>
          <label>{s.titleAr}<input value={bookForm.titleAr} onChange={(e) => setBookForm({ ...bookForm, titleAr: e.target.value })} /></label>
          <label>{s.titleFr}<input value={bookForm.titleFr} onChange={(e) => setBookForm({ ...bookForm, titleFr: e.target.value })} /></label>
          <label>{s.titleEn}<input value={bookForm.titleEn} onChange={(e) => setBookForm({ ...bookForm, titleEn: e.target.value })} /></label>
          <label>{s.author}<input value={bookForm.authorName} onChange={(e) => setBookForm({ ...bookForm, authorName: e.target.value })} /></label>
          <label className="wide">{s.descAr}<textarea rows={2} value={bookForm.descriptionAr} onChange={(e) => setBookForm({ ...bookForm, descriptionAr: e.target.value })} /></label>
          <label>{s.category}
            <select value={bookForm.categoryId} onChange={(e) => setBookForm({ ...bookForm, categoryId: e.target.value })}>
              {categories.map((c) => <option key={c.id} value={c.id}>{pick(c.name, lang)}</option>)}
            </select>
          </label>
          <label>{s.priceDh}<input type="number" min="0" step="0.01" value={bookForm.priceDh} onChange={(e) => setBookForm({ ...bookForm, priceDh: e.target.value })} /></label>
          <label>{s.language}
            <select value={bookForm.language} onChange={(e) => setBookForm({ ...bookForm, language: e.target.value })}>
              <option value="ar">العربية</option><option value="fr">Français</option><option value="en">English</option>
            </select>
          </label>
          <label>{s.status}
            <select value={bookForm.status} onChange={(e) => setBookForm({ ...bookForm, status: e.target.value })}>
              <option value="draft">{s.draft}</option><option value="published">{s.published}</option><option value="hidden">{s.hidden}</option>
            </select>
          </label>
          <label>{s.previewPages}<input type="number" min="1" max="20" value={bookForm.previewPages} onChange={(e) => setBookForm({ ...bookForm, previewPages: e.target.value })} /></label>
          <label>{s.pdfFile}<input type="file" accept="application/pdf" required onChange={(e) => setPdf(e.target.files[0])} /></label>
          <label>{s.coverFile}<input type="file" accept="image/png,image/jpeg" onChange={(e) => setCover(e.target.files[0])} /></label>
          <label className="check wide">
            <input type="checkbox" checked={bookForm.rightsConfirmed} onChange={(e) => setBookForm({ ...bookForm, rightsConfirmed: e.target.checked })} />
            {s.rights}
          </label>
          <button className="btn primary" type="submit">{s.save}</button>
        </form>
      </section>

      <section className="panel">
        <h2>{s.manualGrant}</h2>
        <p className="muted">{s.manualGrantNote}</p>
        <form className="inline-form" onSubmit={grantBook}>
          <select value={grantForm.userId} onChange={(e) => setGrantForm({ ...grantForm, userId: e.target.value })} aria-label={s.selectReader}>
            <option value="">{s.selectReader}</option>
            {users.filter((u) => u.role !== 'admin').map((u) => (
              <option key={u.id} value={u.id}>{u.name} · {u.email}</option>
            ))}
          </select>
          <select value={grantForm.bookId} onChange={(e) => setGrantForm({ ...grantForm, bookId: e.target.value })} aria-label={s.selectBook}>
            <option value="">{s.selectBook}</option>
            {books.filter((b) => b.status === 'published').map((b) => (
              <option key={b.id} value={b.id}>{pick(b.title, lang)}</option>
            ))}
          </select>
          <button className="btn primary" type="submit">{s.grant}</button>
        </form>
        <ul className="rows">
          {entitlements.map((ent) => (
            <li key={ent.id}>
              <span>
                {ent.user ? `${ent.user.name} (${ent.user.email})` : ent.userId}
                {' → '}
                {ent.book ? pick(ent.book.title, lang) : ent.bookId}
                {' '}
                <small className="muted">
                  · {ent.source} · {ent.revokedAt ? s.revoked : s.granted}
                </small>
              </span>
              {!ent.revokedAt && (
                <button className="btn ghost danger" onClick={() => revokeGrant(ent)}>{s.revoke}</button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="panel">
        <h2>{s.books}</h2>
        <ul className="rows">
          {books.map((book) => (
            <li key={book.id}>
              <span>{pick(book.title, lang)} <small className="muted">· {formatPrice(book.priceCentimes, lang)} · {book.pageCount} {s.pages}{book.reviewState === 'in_review' ? ` · ${s.inReview}` : ''} · {book.authorName}</small></span>
              <span className="row-actions">
                <select value={book.status} onChange={(e) => setStatus(book, e.target.value)} aria-label={s.status}>
                  <option value="draft">{s.draft}</option><option value="published">{s.published}</option><option value="hidden">{s.hidden}</option>
                </select>
                <button className="btn ghost danger" onClick={() => deleteBook(book)}>{s.delete}</button>
              </span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

// --- Phase 3: cart / checkout / orders (manual/mock payment only) ---
function statusLabel(s, status) {
  return {
    pending_payment: s.stPending, paid: s.stPaid,
    refunded: s.stRefunded, cancelled: s.stCancelled,
  }[status] || status;
}

function Totals({ s, lang, subtotalCentimes, discountCentimes }) {
  return (
    <div className="totals">
      <div><span>{s.subtotal}</span><strong>{formatPrice(subtotalCentimes, lang)}</strong></div>
      {discountCentimes > 0 && (
        <div><span>{s.discount}</span><strong dir="ltr">−{formatPrice(discountCentimes, lang)}</strong></div>
      )}
      <div className="grand"><span>{s.total}</span><strong>{formatPrice(subtotalCentimes - discountCentimes, lang)}</strong></div>
    </div>
  );
}

function Cart({ s, lang, onError, refreshCart, onCheckout, onBrowse }) {
  const [cart, setCart] = useState(null);
  const load = useCallback(() => {
    api('/api/cart').then(setCart).catch((e) => onError(e.message));
  }, [onError]);
  useEffect(load, [load]);

  const remove = async (bookId) => {
    try {
      setCart(await api(`/api/cart/items/${bookId}`, { method: 'DELETE' }));
      refreshCart();
    } catch (e) { onError(e.message); }
  };

  return (
    <main className="commerce">
      <h1>{s.cart}</h1>
      {cart === null ? <p className="empty">{s.loading}</p>
        : cart.items.length === 0 ? (
          <div className="center">
            <p className="empty">{s.emptyCart}</p>
            <button className="btn primary" onClick={onBrowse}>{s.store}</button>
          </div>
        ) : (
          <section className="panel">
            <ul className="rows">
              {cart.items.map((item) => (
                <li key={item.id}>
                  <span className="cart-item">
                    {item.book && <Cover book={item.book} lang={lang} />}
                    <span>
                      {item.book ? pick(item.book.title, lang) : item.bookId}
                      <small className="muted"> · {item.book?.authorName}</small>
                      {!item.available && <small className="muted"> · {s.pendingOrder}</small>}
                    </span>
                  </span>
                  <span className="row-actions">
                    <strong className="price">{item.book ? formatPrice(item.book.priceCentimes, lang) : ''}</strong>
                    <button className="btn ghost danger" onClick={() => remove(item.bookId)}>{s.remove}</button>
                  </span>
                </li>
              ))}
            </ul>
            <Totals s={s} lang={lang} subtotalCentimes={cart.subtotalCentimes} discountCentimes={0} />
            <p className="muted small">{s.manualPayment}</p>
            <div className="row-actions">
              <button className="btn primary" onClick={onCheckout}>{s.checkout}</button>
              <button className="btn ghost" onClick={onBrowse}>{s.continueShopping}</button>
            </div>
          </section>
        )}
    </main>
  );
}

function Checkout({ s, lang, onError, refreshCart, onPlaced, onBrowse }) {
  const [cart, setCart] = useState(null);
  const [instructions, setInstructions] = useState('');
  const [code, setCode] = useState('');
  const [applied, setApplied] = useState(null); // {code, discountCentimes}
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/cart').then(setCart).catch((e) => onError(e.message));
    api('/api/payment-instructions').then((d) => setInstructions(d.instructions)).catch(() => {});
  }, [onError]);

  const applyCoupon = async (e) => {
    e.preventDefault();
    try {
      const data = await api('/api/coupons/validate', { method: 'POST', body: { code } });
      setApplied({ code: data.code, discountCentimes: data.discountCentimes });
    } catch (ex) { setApplied(null); onError(ex.message); }
  };

  const placeOrder = async () => {
    setBusy(true);
    try {
      await api('/api/orders', {
        method: 'POST',
        body: applied ? { couponCode: applied.code } : {},
      });
      await refreshCart();
      onPlaced();
    } catch (ex) { onError(ex.message); } finally { setBusy(false); }
  };

  if (cart === null) return <main className="commerce"><p className="empty">{s.loading}</p></main>;
  if (cart.items.length === 0) {
    return (
      <main className="commerce center">
        <p className="empty">{s.emptyCart}</p>
        <button className="btn primary" onClick={onBrowse}>{s.store}</button>
      </main>
    );
  }
  return (
    <main className="commerce">
      <h1>{s.checkout}</h1>
      <section className="panel">
        <ul className="rows">
          {cart.items.map((item) => (
            <li key={item.id}>
              <span>{item.book ? pick(item.book.title, lang) : item.bookId}
                <small className="muted"> · {item.book?.authorName}</small></span>
              <strong className="price">{item.book ? formatPrice(item.book.priceCentimes, lang) : ''}</strong>
            </li>
          ))}
        </ul>
        <form className="inline-form" onSubmit={applyCoupon}>
          <input placeholder={s.couponCode} dir="ltr" value={code}
            onChange={(e) => { setCode(e.target.value); setApplied(null); }} />
          <button className="btn ghost" type="submit">{s.applyCoupon}</button>
          {applied && <span className="badge">{s.couponApplied}: {applied.code}</span>}
        </form>
        <Totals s={s} lang={lang} subtotalCentimes={cart.subtotalCentimes}
          discountCentimes={applied?.discountCentimes || 0} />
        <div className="manual-box">
          <strong>{s.manualPayment}</strong>
          <p className="muted">{instructions}</p>
        </div>
        <button className="btn primary full" onClick={placeOrder} disabled={busy}>{s.placeOrder}</button>
      </section>
    </main>
  );
}

function Orders({ s, lang, onError, onRead, onBrowse }) {
  const [orders, setOrders] = useState(null);
  const [refs, setRefs] = useState({});
  const load = useCallback(() => {
    api('/api/orders').then((d) => setOrders(d.orders)).catch((e) => onError(e.message));
  }, [onError]);
  useEffect(load, [load]);

  const submitReference = async (order) => {
    try {
      await api(`/api/orders/${order.id}/payment-reference`, {
        method: 'POST', body: { reference: refs[order.id] || '' },
      });
      load();
    } catch (e) { onError(e.message); }
  };

  const cancel = async (order) => {
    try {
      await api(`/api/orders/${order.id}/cancel`, { method: 'POST' });
      load();
    } catch (e) { onError(e.message); }
  };

  return (
    <main className="commerce">
      <h1>{s.orders}</h1>
      <p className="muted">{s.manualPayment}</p>
      {orders === null ? <p className="empty">{s.loading}</p>
        : orders.length === 0 ? (
          <div className="center">
            <p className="empty">{s.noOrders}</p>
            <button className="btn primary" onClick={onBrowse}>{s.store}</button>
          </div>
        ) : orders.map((order) => (
          <section key={order.id} className="panel order-card">
            <div className="order-head">
              <strong>{s.orderNumber} {order.number}</strong>
              <span className={`badge status-${order.status}`}>{statusLabel(s, order.status)}</span>
              <span className="muted">{new Date(order.createdAt).toLocaleDateString()}</span>
            </div>
            <ul className="rows">
              {order.items.map((item) => (
                <li key={item.bookId}>
                  <span>{pick(item.title, lang)} <small className="muted">· {item.authorName}</small></span>
                  <span className="row-actions">
                    <strong className="price">{formatPrice(item.priceCentimes, lang)}</strong>
                    {order.status === 'paid' && (
                      <button className="btn primary" onClick={() => onRead({ id: item.bookId, title: item.title, authorName: item.authorName })}>
                        {s.readNow}
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <Totals s={s} lang={lang} subtotalCentimes={order.subtotalCentimes}
              discountCentimes={order.discountCentimes} />
            {order.couponCode && <p className="muted small">{s.couponCode}: <bdi>{order.couponCode}</bdi></p>}
            {order.status === 'pending_payment' && (
              order.paymentReference ? (
                <p className="muted">{s.referenceSent} ({s.paymentReference}: <bdi>{order.paymentReference}</bdi>)</p>
              ) : (
                <div className="inline-form">
                  <input placeholder={s.paymentReference} value={refs[order.id] || ''}
                    onChange={(e) => setRefs({ ...refs, [order.id]: e.target.value })} />
                  <button className="btn primary" onClick={() => submitReference(order)}>{s.submitReference}</button>
                </div>
              )
            )}
            {order.status === 'pending_payment' && (
              <button className="btn ghost danger" onClick={() => cancel(order)}>{s.cancelOrder}</button>
            )}
            {order.status === 'refunded' && order.refundReason && (
              <p className="muted">{s.refundReason}: {order.refundReason}</p>
            )}
          </section>
        ))}
    </main>
  );
}
