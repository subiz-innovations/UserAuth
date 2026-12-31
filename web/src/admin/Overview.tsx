import { Alert, Button } from 'antd';
import { RightOutlined, SyncOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useAct, useGet } from '../api';
import { count, Loadable, Page, Section, when } from '../ui';

export interface SyncState { startedAt: string; finishedAt?: string; running: boolean; seen: number; created: number; disabled: number; failed: number; error?: string }
interface Data { users: number; blocked: number; adDisabled: number; noBranch: number; sessions: number; pending: number; loginsOk: number; loginsFailed: number; apps: number; lastSync: SyncState | null }

export function SyncFacts({ s }: { s: SyncState | null }) {
  if (!s) return <p className="muted">Never run on this installation.</p>;
  if (s.running) return <p><SyncOutlined spin /> Running since {when(s.startedAt)}.</p>;
  return (
    <>
      {s.error && <Alert type="error" showIcon title={s.error} style={{ marginBottom: 16 }} />}
      <dl className="facts">
        <div><dt>Finished</dt><dd>{when(s.finishedAt)}</dd></div>
        <div><dt>Accounts read</dt><dd>{s.seen}</dd></div>
        <div><dt>New users</dt><dd>{s.created}</dd></div>
        <div><dt>No longer in AD</dt><dd>{s.disabled}</dd></div>
        <div><dt>Could not be saved</dt><dd>{s.failed}</dd></div>
      </dl>
    </>
  );
}

export function Overview() {
  const q = useGet<Data>('/admin/overview');
  const { run, busy } = useAct();
  return (
    <Page title="Overview" lead="What needs an administrator, and how sign-in is doing.">
      <Loadable q={q}>
        {(d) => {
          const total = d.loginsOk + d.loginsFailed;
          const work: [number, string, string, string][] = [
            [d.pending, 'Changes waiting for a second administrator', 'Admin rights, approver roles and password resets', '/admin/approvals'],
            [d.noBranch, 'Users without a branch', 'They see no branch data until one is assigned', '/admin/users?filter=no_branch'],
            [d.blocked, 'Users blocked in userauth', 'Check that each block is still needed', '/admin/users?filter=blocked'],
            [d.adDisabled, 'Users disabled in Active Directory', 'They cannot sign in; their access can be removed', '/admin/users?filter=ad_disabled'],
          ];
          return (
            <div className="two">
              <div>
                <Section title="Needs attention">
                  <ul className="worklist">
                    {work.map(([n, title, text, to]) => (
                      <li key={to} className={n ? 'attention' : 'none'}><Link to={to}><b>{n}</b><span><strong>{title}</strong><span>{text}</span></span><RightOutlined aria-hidden /></Link></li>
                    ))}
                  </ul>
                </Section>
              </div>
              <div>
                <Section title="Sign-ins in the last 24 hours">
                  <dl className="facts">
                    <div><dt>Successful</dt><dd>{d.loginsOk}</dd></div>
                    <div><dt>Failed</dt><dd><Link to="/admin/audit?action=LOGIN&result=FAILURE">{d.loginsFailed}{total ? ` (${Math.round((d.loginsFailed / total) * 100)}%)` : ''}</Link></dd></div>
                    <div><dt>Signed in now</dt><dd><Link to="/admin/sessions">{d.sessions}</Link></dd></div>
                    <div><dt>Users and systems</dt><dd>{count(d.users, 'user')}, {count(d.apps, 'system')}</dd></div>
                  </dl>
                </Section>
                <Section title="Active Directory" actions={<Button size="small" loading={busy || d.lastSync?.running} onClick={() => void run('POST', '/admin/directory/sync', {}, 'Synchronisation started').catch(() => {})}>Synchronise now</Button>}>
                  <SyncFacts s={d.lastSync} />
                </Section>
              </div>
            </div>
          );
        }}
      </Loadable>
    </Page>
  );
}
