import { ApartmentOutlined, AppstoreOutlined, AuditOutlined, BellOutlined, DashboardOutlined, DesktopOutlined, FileSearchOutlined, HomeOutlined, IdcardOutlined, MenuOutlined, SettingOutlined, SolutionOutlined, TeamOutlined } from '@ant-design/icons';
import { Badge, Button, Drawer, Popover, Result, Spin } from 'antd';
import { Component, type ReactNode, lazy, Suspense, useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ApiError, call, queryClient, useAct, useGet, type Me, type Paged } from './api';
import { startOver } from './leave';
import { Home } from './pages/Home';
import { Profile } from './pages/Profile';
import { SignIn } from './pages/SignIn';
import { Sso } from './pages/Sso';
import { ago } from './ui';

const Admin = lazy(() => import('./admin/routes'));

export function Root() {
  const me = useGet<Me>('/me');
  const loc = useLocation();
  if (me.isPending) return <Spin fullscreen />;
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  if (me.error && !signedOut) return <Result status="warning" title={me.error.message} extra={<Button onClick={() => void me.refetch()}>Try again</Button>} />;
  if (signedOut) {
    const next = loc.pathname === '/login' ? new URLSearchParams(loc.search).get('next') : loc.pathname + loc.search;
    if (loc.pathname !== '/login') return <Navigate replace to={`/login${next && next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} />;
    return <SignIn next={next} />;
  }
  const user = me.data!;
  return (
    <Routes>
      <Route path="/login" element={<AfterLogin />} />
      <Route path="/sso" element={<Sso />} />
      <Route element={<Shell me={user} />}>
        <Route index element={<Home me={user} />} />
        <Route path="profile" element={<Profile />} />
        {user.isAdmin && <Route path="admin/*" element={<Suspense fallback={<div className="page"><Spin /></div>}><Admin me={user} /></Suspense>} />}
        <Route path="*" element={<Result status="404" title="This page does not exist." extra={<Link to="/">Go to your systems</Link>} />} />
      </Route>
    </Routes>
  );
}

/** Only paths inside this site: never let a link choose where the user lands after signing in. */
const safePath = (p: string | null) => (p && /^\/(?![/\\])/.test(p) ? p : '/');
function AfterLogin() {
  const next = new URLSearchParams(useLocation().search).get('next');
  return <Navigate replace to={safePath(next)} />;
}

function Nav({ me, onGo }: { me: Me; onGo?: () => void }) {
  const pending = useGet<Paged<{ status: string }>>(me.isAdmin ? '/admin/requests?status=open&pageSize=100' : null);
  const waiting = pending.data?.rows.filter((r) => r.status === 'PENDING').length ?? 0;
  const item = (to: string, icon: ReactNode, text: string, count = 0) => (
    <NavLink to={to} end={to === '/' || to === '/admin'} onClick={onGo}>
      <span aria-hidden="true">{icon}</span> {text}
      {count > 0 && <span className="count" aria-label={`${count} waiting`}>{count}</span>}
    </NavLink>
  );
  return (
    <>
      <Link className="brand" to="/" onClick={onGo}><img src="/icon.svg" alt="" /> userauth</Link>
      <nav aria-label="Main">
        {item('/', <HomeOutlined />, 'My systems')}
        {item('/profile', <IdcardOutlined />, 'My profile')}
        {me.isAdmin && (
          <>
            <h2>People</h2>
            {item('/admin', <DashboardOutlined />, 'Overview')}
            {item('/admin/users', <TeamOutlined />, 'Users')}
            {item('/admin/approvals', <SolutionOutlined />, 'Approvals', waiting)}
            {item('/admin/sessions', <DesktopOutlined />, 'Active sessions')}
            <h2>Setup</h2>
            {item('/admin/systems', <AppstoreOutlined />, 'Systems and roles')}
            {item('/admin/branches', <ApartmentOutlined />, 'Branches')}
            {item('/admin/settings', <SettingOutlined />, 'Settings')}
            <h2>Review</h2>
            {item('/admin/audit', <AuditOutlined />, 'Audit log')}
            {item('/admin/access', <FileSearchOutlined />, 'Access report')}
          </>
        )}
      </nav>
    </>
  );
}

/** One broken page must not blank the portal: the menu stays usable. */
class PageGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <Result status="error" title="This page could not be shown." subTitle="Nothing was changed. Reload the page, and tell your administrator if it happens again." extra={<Button type="primary" onClick={() => location.reload()}>Reload</Button>} />;
  }
}

function Shell({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  const { run } = useAct();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Braces matter: newer browsers return a promise from scrollTo, and React would call it as a clean-up.
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  const signOut = async () => {
    await call('POST', '/auth/logout').catch(() => {});
    queryClient.clear();
    navigate('/login');
    startOver();
  };
  const role = me.isSuperAdmin ? 'Super administrator' : me.isAdmin ? 'Administrator' : 'Staff';
  return (
    <div className="shell">
      <aside className="rail"><Nav me={me} /></aside>
      <Drawer open={open} onClose={() => setOpen(false)} placement="left" size={260} closable={false} styles={{ body: { padding: 0 } }}>
        <div className="rail"><Nav me={me} onGo={() => setOpen(false)} /></div>
      </Drawer>
      <div className="main">
        <div className="topbar">
          <Button className="menu" type="text" icon={<MenuOutlined />} aria-label="Open menu" onClick={() => setOpen(true)} />
          <Popover
            trigger="click"
            placement="bottomRight"
            title="Notices"
            content={
              <div style={{ width: 320 }}>
                {me.notifications.length === 0 && <p className="muted">Nothing new.</p>}
                {me.notifications.map((n) => <p key={n.id} style={{ marginBottom: 12 }}>{n.message}<br /><small className="muted">{ago(n.createdAt)}</small></p>)}
                {me.notifications.length > 0 && <Button size="small" onClick={() => void run('POST', '/notifications/read')}>Mark as read</Button>}
              </div>
            }
          >
            <Badge count={me.notifications.length} size="small"><Button type="text" icon={<BellOutlined />} aria-label="Notices" /></Badge>
          </Popover>
          <div className="who"><strong>{me.displayName}</strong><small>{role}</small></div>
          <Button onClick={() => void signOut()}>Sign out</Button>
        </div>
        <PageGuard key={pathname}><Outlet /></PageGuard>
      </div>
    </div>
  );
}
