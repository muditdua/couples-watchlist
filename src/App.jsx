import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { Analytics } from '@vercel/analytics/react';
import { supabase } from './lib/supabase';
import { applyAccent } from './lib/customize';
import { isWatching } from './lib/status';
import { FEATURES } from './config';
import { useWatchlist } from './hooks/useWatchlist';
import { useAllProviders } from './hooks/useAllProviders';
import { useProfiles } from './hooks/useProfiles';
import { useOnline } from './hooks/useOnline';
import Login from './components/Login';
import Header from './components/Header';
import Filters from './components/Filters';
import ServiceChips from './components/ServiceChips';
import NextNight from './components/NextNight';
import MovieCard from './components/MovieCard';
import SearchModal from './components/SearchModal';
import DecisionModal from './components/DecisionModal';
import UndoBars from './components/UndoBars';
import CalendarPage from './components/CalendarPage';
import DetailModal from './components/DetailModal';
import NamePrompt from './components/NamePrompt';
import ResetPassword from './components/ResetPassword';
import SettingsPage from './components/SettingsPage';
import ProfilePage from './components/ProfilePage';
import { CardGridSkeleton } from './components/Skeleton';

const hasStoredLogin = () => Object.keys(localStorage).some((k) => k.startsWith('sb-') && k.endsWith('-auth-token'));
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

export default function App() {
  const [session, setSession] = useState(undefined); // undefined = still checking
  const [reconnecting, setReconnecting] = useState(false);
  const [recovering, setRecovering] = useState(false); // opened a "reset password" email link
  const giveUp = useRef(false);

  useEffect(() => {
    if (!supabase) return undefined;
    let live = true;

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, s) => {
      if (!live) return;
      if (event === 'PASSWORD_RECOVERY') setRecovering(true);
      if (s) { setSession(s); setReconnecting(false); }
      else if (event === 'SIGNED_OUT') { setSession(null); setReconnecting(false); }
      // an empty INITIAL_SESSION is decided by the check below
    });

    // After a restart the network can take a moment. If a login is saved but the server can't be reached
    // yet, keep trying instead of showing the sign-in page.
    (async () => {
      let waited = 0;
      for (;;) {
        const { data, error } = await supabase.auth.getSession();
        if (!live) return;
        if (data.session) { setSession(data.session); setReconnecting(false); return; }
        if (!error || !hasStoredLogin() || giveUp.current || waited >= 120000) {
          setSession(null); setReconnecting(false); return;
        }
        setReconnecting(true);
        await wait(2500); waited += 2500;
      }
    })();

    return () => { live = false; subscription.unsubscribe(); };
  }, []);

  if (!supabase) {
    return (
      <main className="mx-auto max-w-md px-6 py-20">
        <h1 className="font-display text-3xl font-semibold">Almost ready</h1>
        <p className="mt-3 text-mist">
          Add <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> to <code>.env.local</code>, then restart the dev server.
        </p>
      </main>
    );
  }
  if (session === undefined) {
    return reconnecting ? (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6 text-center">
        <h1 className="font-display text-3xl font-semibold">Reconnecting…</h1>
        <p className="mt-3 text-mist">You're still signed in. We're waiting for the connection to come back.</p>
        <button onClick={() => { giveUp.current = true; }} className="mt-6 text-sm text-mist underline-offset-4 hover:underline">
          Sign in again instead
        </button>
      </main>
    ) : null;
  }
  return (
    <>
      {!session ? <Login />
        : recovering ? <ResetPassword onDone={() => setRecovering(false)} />
        : <Watchlist user={session.user} onSignOut={() => supabase.auth.signOut()} />}
      <Analytics />
    </>
  );
}

const inStatus = (m, status) => {
  if (status === 'all') return true;
  if (status === 'watched') return m.watched;
  if (status === 'watching') return isWatching(m);
  return !m.watched && !isWatching(m);
};
const loadMyServices = () => {
  try { return JSON.parse(localStorage.getItem('myServices') || '[]'); } catch { return []; }
};
const loadServices = () => {
  try { return new Set(JSON.parse(localStorage.getItem('services') || '[]')); } catch { return new Set(); }
};
const loadPrefs = () => {
  try { return { status: 'to-watch', sort: 'shortest', ...JSON.parse(localStorage.getItem('prefs') || '{}') }; }
  catch { return { status: 'to-watch', sort: 'shortest' }; }
};

function Watchlist({ user, onSignOut }) {
  const profiles = useProfiles(user);
  const online = useOnline();

  // Name shown on "Added by" / "Wanted by": the profile name, else the older saved name, else the start of the email
  const emailName = (user.email || 'Someone').split('@')[0];
  const savedName = (user.user_metadata?.name || '').trim();
  const who = {
    id: user.id,
    name: (profiles.me?.name || savedName).trim() || emailName.charAt(0).toUpperCase() + emailName.slice(1),
  };
  const mePerson = { ...(profiles.me ?? {}), id: user.id, name: who.name };

  const [removed, setRemoved] = useState([]); // titles hidden while their Undo bar is showing
  const {
    movies: allMovies, loading, error, add, patch, toggleWatched, setWatchedDate, toggleLike, toggleEpisode, markSeason,
    addNote, removeNote, importRows, remove,
  } = useWatchlist(who);
  const movies = useMemo(() => allMovies.filter((m) => !removed.includes(m.id)), [allMovies, removed]);
  const providersMap = useAllProviders(movies);

  const [prefs, setPrefs] = useState(loadPrefs);
  const [status, setStatus] = useState(FEATURES.episodeTracking || prefs.status !== 'watching' ? prefs.status : 'to-watch');
  const [type, setType] = useState('all');
  const [genre, setGenre] = useState('all');
  const [sort, setSort] = useState(prefs.sort);
  const [services, setServices] = useState(loadServices);
  const [modal, setModal] = useState(null); // 'search' | 'decide' | null
  const [toasts, setToasts] = useState([]);
  const pending = useRef(new Map());
  const [bothOnly, setBothOnly] = useState(false);
  const [owner, setOwner] = useState(null); // show only one person's titles ("Naina's list")
  const [onMine, setOnMine] = useState(false);
  const [query, setQuery] = useState('');
  const [detailId, setDetailId] = useState(null);
  const [view, setView] = useState('list'); // 'list' | 'settings' | 'profile' | 'calendar'
  const [profileId, setProfileId] = useState(null);
  const [nameDismissed, setNameDismissed] = useState(() => Boolean(localStorage.getItem('name-prompt-skipped')));
  const detailMovie = movies.find((m) => m.id === detailId); // looked up live so changes show instantly
  const askName = profiles.ready && !profiles.me?.name && !savedName && !nameDismissed;

  // Settings and profiles are full pages, but the phone's back button should still return to the list
  const listScroll = useRef(0);
  useEffect(() => {
    const onPop = () => setView('list');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => { if (view === 'list') window.scrollTo(0, listScroll.current); }, [view]);
  const goTo = (next, id = null) => {
    if (view === 'list') listScroll.current = window.scrollY;
    window.history.pushState({ v: next }, '');
    setProfileId(id);
    setView(next);
    window.scrollTo(0, 0);
  };
  const openSettings = () => goTo('settings');
  const openCalendar = () => goTo('calendar');
  const openProfile = (id) => { if (id) { setDetailId(null); goTo('profile', id); } };

  // Your accent colour (each person has their own)
  useEffect(() => {
    const id = profiles.me?.accent || localStorage.getItem('accent') || 'rose';
    applyAccent(id);
    if (profiles.me?.accent) { try { localStorage.setItem('accent', profiles.me.accent); } catch { /* ignore */ } }
  }, [profiles.me?.accent]);

  // Everyone gets a profile row, so each of you shows up on the other's phone
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !profiles.ready || profiles.me || !(savedName || nameDismissed)) return;
    seeded.current = true;
    profiles.save({ name: who.name }).catch(() => {});
  }, [profiles.ready, profiles.me, nameDismissed]); // eslint-disable-line react-hooks/exhaustive-deps

  // Titles added before profiles existed: tie them to you so they follow your name and photo
  const claimed = useRef(false);
  useEffect(() => {
    if (claimed.current || !profiles.ready) return;
    claimed.current = true;
    supabase.from('movies').update({ added_by_id: who.id }).eq('added_by', who.name).is('added_by_id', null)
      .then(() => {}, () => {});
  }, [profiles.ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveProfile = async (fields) => {
    const oldName = who.name;
    await profiles.save(fields);
    if (fields.name && fields.name !== oldName) {
      await supabase.from('movies').update({ added_by_id: who.id, added_by: fields.name })
        .eq('added_by', oldName).is('added_by_id', null);
    }
  };

  // Your streaming services (saved on your profile, with a copy on this device)
  const myServices = useMemo(() => profiles.me?.my_services ?? loadMyServices(), [profiles.me?.my_services]);
  const mineSet = useMemo(() => new Set(myServices), [myServices]);
  const saveMyServices = (ids) => {
    try { localStorage.setItem('myServices', JSON.stringify(ids)); } catch { /* ignore */ }
    saveProfile({ my_services: ids }).catch(() => {});
  };

  // Undo bars: removing a title hides it at once and only deletes it for real after 6 seconds
  const notify = ({ text, onUndo, onExpire }) => {
    const id = crypto.randomUUID();
    setToasts((t) => [...t.slice(-2), { id, text }]);
    const timer = setTimeout(() => {
      pending.current.delete(id);
      setToasts((t) => t.filter((x) => x.id !== id));
      if (onExpire) onExpire();
    }, 6000);
    pending.current.set(id, { timer, onUndo });
  };
  const undo = (id) => {
    const p = pending.current.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.current.delete(id);
    setToasts((t) => t.filter((x) => x.id !== id));
    p.onUndo();
  };
  const requestRemove = (movie) => {
    setRemoved((r) => [...r, movie.id]);
    notify({
      text: `Removed ${movie.title}`,
      onUndo: () => setRemoved((r) => r.filter((id) => id !== movie.id)),
      onExpire: () => { remove(movie); setRemoved((r) => r.filter((id) => id !== movie.id)); },
    });
  };
  const toggleWatchedUndo = (movie) => {
    const before = { watched: movie.watched, watched_at: movie.watched_at ?? null };
    toggleWatched(movie);
    notify({
      text: movie.watched ? `${movie.title} is back on your list` : `Marked ${movie.title} as watched`,
      onUndo: () => patch(movie, before),
    });
  };

  const savePrefs = (next) => {
    setPrefs(next);
    try { localStorage.setItem('prefs', JSON.stringify(next)); } catch { /* ignore */ }
  };

  useEffect(() => {
    try { localStorage.setItem('services', JSON.stringify([...services])); } catch { /* ignore */ }
  }, [services]);

  const toggleService = (id) => setServices((s) => {
    const c = new Set(s);
    if (c.has(id)) c.delete(id); else c.add(id);
    return c;
  });

  // People, with their name style, colour and photo
  const personById = (id, name) => {
    const p = profiles.byId[id];
    return p ? { ...p, name: p.name || name } : { id, name };
  };
  const personOf = (m) => {
    const p = profiles.byId[m.added_by_id] ?? profiles.byName[m.added_by];
    if (p) return { ...p, name: p.name || m.added_by };
    return m.added_by ? { name: m.added_by } : null;
  };
  const likersOf = (m) => Object.entries(m.likes ?? {}).map(([id, name]) => personById(id, name));
  const people = (() => {
    const rows = profiles.profiles.map((p) => ({ ...p, name: p.name || (p.id === user.id ? who.name : 'Someone') }));
    if (!rows.some((p) => p.id === user.id)) rows.push(mePerson);
    return rows.sort((a, b) => (b.id === user.id) - (a.id === user.id));
  })();

  const genres = useMemo(() => [...new Set(movies.flatMap((m) => m.genres))].sort(), [movies]);
  const wants = (m) => Object.keys(m.likes ?? {}).length;
  const bothWant = (m) => wants(m) >= 2;
  const bothCount = movies.filter(bothWant).length;

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const onService = (m) => {
      const d = providersMap[`${m.media_type}-${m.tmdb_id}`];
      return Boolean(d) && [...d.stream, ...d.free].some((p) => services.has(p.id));
    };
    const onMineService = (m) => {
      const d = providersMap[`${m.media_type}-${m.tmdb_id}`];
      return Boolean(d) && [...d.stream, ...d.free].some((p) => mineSet.has(p.id));
    };
    const list = movies.filter((m) =>
      inStatus(m, status) &&
      (!owner || personOf(m)?.id === owner) &&
      (type === 'all' || m.media_type === type) &&
      (genre === 'all' || m.genres.includes(genre)) &&
      (!services.size || onService(m)) &&
      (!bothOnly || bothWant(m)) &&
      (!onMine || onMineService(m)) &&
      (!q || [m.title, m.director, m.added_by, ...(m.cast_names ?? [])]
        .filter(Boolean).some((s) => s.toLowerCase().includes(q))));
    const byNewest = (a, b) => new Date(b.created_at) - new Date(a.created_at);
    const by = {
      shortest: (a, b) => (a.runtime ?? 9999) - (b.runtime ?? 9999),
      rating: (a, b) => (b.rating ?? 0) - (a.rating ?? 0),
      alpha: (a, b) => a.title.localeCompare(b.title),
      newest: byNewest,
      likes: (a, b) => wants(b) - wants(a) || byNewest(a, b),
      watched: (a, b) => new Date(b.watched_at || 0) - new Date(a.watched_at || 0),
    }[sort];
    return [...list].sort(by);
  }, [movies, query, status, type, genre, sort, services, providersMap, bothOnly, onMine, mineSet, owner, profiles.byId, profiles.byName]);

  // How many titles each person has in the current tab, shown on the "whose list" chips
  const ownerCounts = useMemo(() => {
    const n = {};
    movies.filter((m) => inStatus(m, status)).forEach((m) => {
      const id = personOf(m)?.id;
      if (id) n[id] = (n[id] || 0) + 1;
    });
    return n;
  }, [movies, status, profiles.byId, profiles.byName]); // eslint-disable-line react-hooks/exhaustive-deps

  const watching = movies.filter(isWatching).length;
  const toWatch = movies.filter((m) => !m.watched && !isWatching(m)).length;
  const thisYear = movies.filter(
    (m) => m.watched && m.watched_at && new Date(m.watched_at).getFullYear() === new Date().getFullYear()
  ).length;

  const actions = { add, patch, toggleWatched: toggleWatchedUndo, toggleLike, setWatchedDate, toggleEpisode, markSeason, addNote, removeNote };
  const filtered = Boolean(query || owner || services.size || bothOnly || onMine || genre !== 'all' || type !== 'all');
  const ownerName = people.find((p) => p.id === owner)?.name;

  // From a profile page: jump to the list showing only that person's titles still to watch
  const viewTheirList = (id) => {
    listScroll.current = 0; // land at the top of their list
    setOwner(id); setStatus('to-watch'); setQuery(''); setGenre('all'); setType('all'); setBothOnly(false); setOnMine(false);
    setServices(new Set());
    window.history.back();
  };
  const renderCard = (m, { hideAdder = false } = {}) => (
    <MovieCard
      movie={m} meId={who.id} addedBy={hideAdder ? null : personOf(m)} mine={mineSet}
      onToggle={toggleWatchedUndo} onLike={toggleLike} onRemove={requestRemove}
      onOpen={(x) => setDetailId(x.id)} onOpenProfile={openProfile}
    />
  );
  const existingKeys = new Set(movies.map((m) => `${m.media_type}-${m.tmdb_id}`));
  const profilePerson = people.find((p) => p.id === profileId) ?? mePerson;

  let page;
  if (view === 'settings') {
    page = (
      <SettingsPage
        user={user} me={mePerson} profile={profiles.me} movies={movies} prefs={prefs} myServices={myServices}
        onSavePrefs={savePrefs} onSave={saveProfile} onSaveServices={saveMyServices} onImport={importRows} onOpenProfile={openProfile}
        onBack={() => window.history.back()} onSignOut={onSignOut}
      />
    );
  } else if (view === 'calendar') {
    page = (
      <CalendarPage
        movies={movies} onBack={() => window.history.back()} onOpenTitle={(m) => setDetailId(m.id)}
        onSetDate={(m, to) => patch(m, { planned_on: to, planned_time: to ? m.planned_time ?? null : null })}
      />
    );
  } else if (view === 'profile') {
    page = (
      <ProfilePage
        person={profilePerson} isMe={profilePerson.id === user.id} meId={user.id} movies={movies}
        onBack={() => window.history.back()} onOpenTitle={(m) => setDetailId(m.id)} onOpenSettings={openSettings}
        renderCard={renderCard} onViewList={viewTheirList}
      />
    );
  } else {
    page = (
      <div className="mx-auto max-w-5xl space-y-5 px-4 pb-32">
        <Header
          total={movies.length} toWatch={toWatch} watching={watching} thisYear={thisYear}
          people={people} onOpenProfile={openProfile} onOpenCalendar={openCalendar} onOpenSettings={openSettings}
        />
        {!online && (
          <p role="status" className="rounded-xl bg-amber-950/50 p-3 text-sm text-amber-200">
            You're offline. Changes won't save until the connection is back.
          </p>
        )}
        <NextNight movies={movies} onOpen={(m) => setDetailId(m.id)} />
        <Filters {...{ query, setQuery, status, setStatus, type, setType, genre, setGenre, genres, sort, setSort, bothOnly, setBothOnly, bothCount, onMine, setOnMine, people, owner, setOwner, ownerCounts }} hasMine={mineSet.size > 0} />
        <ServiceChips providersMap={providersMap} selected={services} onToggle={toggleService} onClear={() => setServices(new Set())} />
        {error && <p className="rounded-xl bg-red-950/60 p-3 text-sm text-red-200">Couldn't sync: {error}</p>}

        {loading ? (
          <CardGridSkeleton />
        ) : visible.length ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
            {visible.map((m) => (
              <MovieCard
                key={m.id} movie={m} meId={who.id} addedBy={personOf(m)} mine={mineSet}
                onToggle={toggleWatchedUndo} onLike={toggleLike} onRemove={requestRemove}
                onOpen={(x) => setDetailId(x.id)} onOpenProfile={openProfile}
              />
            ))}
          </div>
        ) : (
          <div className="py-16 text-center">
            <p className="font-display text-2xl">
              {query ? `No matches for "${query}"` : ownerName && movies.length ? `Nothing on ${ownerName}'s list matches` : movies.length ? 'Nothing matches those filters' : 'Your list is empty'}
            </p>
            <p className="mt-2 text-mist">
              {query ? 'Try another spelling, or check the other tabs.'
                : filtered ? 'Try another genre, type, service or status.'
                : movies.length ? 'Try another status tab.' : 'Add the first movie or series for your next night in.'}
            </p>
          </div>
        )}

        <nav className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center gap-3 bg-gradient-to-t from-night via-night/90 to-transparent px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-8">
          <button onClick={() => setModal('decide')} className="btn btn-ghost pointer-events-auto flex-1 !px-4 !py-3.5 shadow-xl shadow-black/40 sm:flex-none sm:!px-5">
            <Sparkles size={18} /> Help us decide
          </button>
          <button onClick={() => setModal('search')} className="btn btn-primary pointer-events-auto flex-1 !px-4 !py-3.5 shadow-xl shadow-black/40 sm:flex-none sm:!px-5">
            <Plus size={18} /> Add title
          </button>
        </nav>
      </div>
    );
  }

  return (
    <>
      {page}
      {modal === 'search' && <SearchModal existingKeys={existingKeys} onAdd={add} onClose={() => setModal(null)} />}
      {detailMovie && (
        <DetailModal
          movie={detailMovie} meId={who.id} actions={actions} onRemove={requestRemove}
          people={{ adder: personOf, likers: likersOf, byId: personById, open: (p) => openProfile(p.id) }}
          existingKeys={existingKeys} onClose={() => setDetailId(null)}
        />
      )}
      {modal === 'decide' && (
        <DecisionModal movies={movies} onClose={() => setModal(null)} onOpen={(m) => { setModal(null); setDetailId(m.id); }} />
      )}
      {askName && (
        <NamePrompt
          onSave={(name) => saveProfile({ name })}
          onClose={() => { setNameDismissed(true); try { localStorage.setItem('name-prompt-skipped', '1'); } catch { /* ignore */ } }}
        />
      )}
      <UndoBars toasts={toasts} onUndo={undo} />
    </>
  );
}
