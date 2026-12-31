import { App } from 'antd';
import { useState } from 'react';
import { call, useGet, type Me } from '../api';
import { openSystem } from '../leave';
import { Loadable, Nothing, Page } from '../ui';

interface System { id: string; code: string; name: string; icon: string | null }
export const AppIcon = ({ a }: { a: { name: string; icon: string | null } }) => (a.icon ? <img className="app-icon" src={a.icon} alt="" /> : <span className="glyph app-icon" aria-hidden>{a.name.slice(0, 2)}</span>);

export function Home({ me }: { me: Me }) {
  const apps = useGet<System[]>('/apps');
  const [opening, setOpening] = useState<string | null>(null);
  const { message } = App.useApp();
  const open = async (a: System) => {
    setOpening(a.id);
    try {
      openSystem((await call<{ url: string }>('POST', `/apps/${a.id}/launch`)).url);
    } catch (e) {
      void message.error((e as Error).message, 6);
      setOpening(null);
    }
  };
  return (
    <Page title="My systems" lead="Open a system without signing in again.">
      <Loadable q={apps}>
        {(rows) =>
          rows.length ? (
            <div className="boxes">
              {rows.map((a) => (
                <button key={a.id} className="box" disabled={opening !== null} onClick={() => void open(a)}>
                  <AppIcon a={a} />
                  <span><strong>{a.name}</strong><small>{opening === a.id ? 'Opening' : a.code}</small></span>
                </button>
              ))}
            </div>
          ) : (
            <Nothing>{me.isAdmin ? 'You have no systems of your own. Another administrator can give you access.' : 'You have no systems yet. Ask your administrator for access.'}</Nothing>
          )
        }
      </Loadable>
    </Page>
  );
}
