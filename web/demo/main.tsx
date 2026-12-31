import { QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp, ConfigProvider } from 'antd';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { queryClient } from '../src/api';
import { Root } from '../src/Root';
import '../src/styles.css';
import { theme } from '../src/theme';
import { Charge } from './Charge';
import './demo.css';
import { WALKS, type Step } from './walks';
import { world, type Desk } from './world';

const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => (String(input).startsWith('/api/portal') ? world.fetch(input as string, init) : realFetch(input, init));

const PEOPLE: [string, string][] = [['sita', 'Sita, maker'], ['gita', 'Gita, branch manager'], ['nabin', 'Nabin, new colleague'], ['kiran', 'Kiran, expired password'], ['ramesh', 'Ramesh, viewer for a region'], ['anita', 'Anita, administrator'], ['bikash', 'Bikash, second administrator'], ['superadmin', 'Super admin'], ['superadmin2', 'Super admin, sealed spare']];

/** Remembers where each person was, and shows it in the address bar. */
function Track({ desk, onPath }: { desk: Desk; onPath: (p: string) => void }) {
  const { pathname, search } = useLocation();
  useEffect(() => { desk.path = pathname + search; onPath(pathname); }, [desk, pathname, search, onPath]);
  return null;
}
function Portal({ desk, onPath }: { desk: Desk; onPath: (p: string) => void }) {
  useState(() => queryClient.clear()); // nothing of the last person may stay
  return <MemoryRouter initialEntries={[desk.path]}><Track desk={desk} onPath={onPath} /><Root /></MemoryRouter>;
}

/** Types into a field the way a person would, so that the real form notices. */
function type(id: string, value: string) {
  const el = document.getElementById(id) as HTMLInputElement | null;
  if (!el) return;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
}

function Helper() {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const d = world.desk, u = world.user(d.person), code = world.phoneCode(d.person), out = d.view === 'portal' && !world.live(d.cookie);
  if (!out) return null;
  return (
    <section className="helper">
      <h2>To sign in as {u.displayName}</h2>
      <p>Username <b>{u.username}</b>, password <b>{u.password}</b> <button onClick={() => { type('username', u.username); type('password', u.password); }}>Fill in</button></p>
      {code && <div className="phone"><span>Authenticator app on the phone</span><strong>{code.slice(0, 3)} {code.slice(3)}</strong><button onClick={() => type('code', code)}>Type the code</button></div>}
      {u.mustChange && <p>The password must be changed first. <button onClick={() => world.changeInWindows(u.username)}>Change it in Windows</button></p>}
    </section>
  );
}

function Guide({ walk, setWalk, open, setOpen }: { walk: number | null; setWalk: (n: number | null) => void; open: boolean; setOpen: (o: boolean) => void }) {
  const w = walk === null ? null : WALKS[walk]!;
  const go = (s: Step) => { world.bring(s.who, typeof s.where === 'string' ? s.where : s.where(), s.signedIn ?? true); setOpen(false); };
  const start = (n: number) => { world.reset(WALKS[n]!.prepare); setWalk(n); const s = WALKS[n]!.steps[0]!; world.bring(s.who, typeof s.where === 'string' ? s.where : s.where(), s.signedIn ?? true); };
  const next = w ? w.steps.findIndex((s) => !world.done.has(s.flag)) : -1;
  return (
    <aside className={`guide ${open ? 'open' : ''}`} aria-label="Guide">
      <button className="grip" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Back to the screen' : w ? (next < 0 ? 'Finished. Choose the next process' : `Step ${next + 1} of ${w.steps.length}: open the guide`) : 'Choose a process to try'}</button>
      <div className="guide-in">
        {!w ? (
          <>
            <h1>Try the userauth process</h1>
            <p>These are the real screens with a pretend server inside this page. The people are made up, nothing is saved or sent, and you should not type a real password.</p>
            <ul className="walks">{WALKS.map((x, i) => <li key={x.title}><button onClick={() => start(i)}><strong>{x.title}</strong><span>{x.about}</span></button></li>)}</ul>
            <p className="small">Or look around freely: choose a person above the screen and sign in.</p>
          </>
        ) : (
          <>
            <button className="back" onClick={() => setWalk(null)}>All processes</button>
            <h1>{w.title}</h1>
            <p>{w.about}</p>
            <ol className="steps">
              {w.steps.map((s, i) => {
                const done = world.done.has(s.flag);
                return <li key={i} className={done ? 'done' : i === next ? 'now' : ''} aria-current={i === next ? 'step' : undefined}><span className="sr">{done ? 'Done: ' : ''}</span>{s.text}{i === next && <button className="primary" onClick={() => go(s)}>{world.at === s.who ? 'Take me there' : `Sit down as ${world.user(s.who).displayName.split(' ')[0]}`}</button>}</li>;
              })}
            </ol>
            {next < 0 && <div className="finish" role="status"><strong>You have finished this process.</strong>{walk! + 1 < WALKS.length && <button className="primary" onClick={() => start(walk! + 1)}>Next: {WALKS[walk! + 1]!.title}</button>}</div>}
            <button className="back" onClick={() => start(walk!)}>Start this one again</button>
          </>
        )}
        <Helper />
        <section className="trail">
          <h2>Behind the screen</h2>
          {world.trail.length === 0 ? <p>What the servers say to each other appears here.</p> : <ol>{[...world.trail].reverse().map((t) => <li key={t.id} className={t.bad ? 'bad' : ''}><b>{t.from === t.to ? t.from : `${t.from} to ${t.to}`}</b>{t.text}</li>)}</ol>}
        </section>
      </div>
    </aside>
  );
}

function Demo() {
  useSyncExternalStore(world.subscribe, () => world.version);
  const [walk, setWalk] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState('/login');
  const [csv, setCsv] = useState(false);
  const d = world.desk;
  useEffect(() => {
    const stop = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.('a');
      if (a?.getAttribute('href')?.startsWith('/api/')) { e.preventDefault(); setCsv(true); setTimeout(() => setCsv(false), 5000); }
    };
    document.addEventListener('click', stop, true);
    return () => document.removeEventListener('click', stop, true);
  }, []);
  const inCharge = d.view === 'charge' && d.charge;
  return (
    <div className="demo">
      <div className="screen">
        <div className="bar">
          <label>At the computer <select value={world.at} onChange={(e) => world.sitAt(e.target.value)}>{PEOPLE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <div className="tabs"><button aria-pressed={!inCharge} onClick={() => { d.view = 'portal'; if (d.path.startsWith('/sso')) d.path = '/'; d.run++; world.changed(); }}>userauth</button><button aria-pressed={!!inCharge} onClick={() => world.visitCharge()}>Charge</button></div>
          <span className="url">{inCharge ? 'https://charge.company.example/' : `https://userauth.company.example${path}`}</span>
        </div>
        {(d.notice || csv) && <p className="notice" role="status">{csv ? 'In the real system this downloads a CSV file for Excel.' : d.notice}</p>}
        <div className="stage">{inCharge ? <Charge key={d.person} /> : <Portal key={`${d.person}-${d.run}`} desk={d} onPath={setPath} />}</div>
      </div>
      <Guide walk={walk} setWalk={setWalk} open={open} setOpen={setOpen} />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <ConfigProvider theme={theme}><AntApp><QueryClientProvider client={queryClient}><Demo /></QueryClientProvider></AntApp></ConfigProvider>,
);
