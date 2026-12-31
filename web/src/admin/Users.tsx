import { Button, Input, Select, Table, Tag } from 'antd';
import { App } from 'antd';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { qs, useAct, useGet, type Paged } from '../api';
import { count, ago, Branch, Nothing, Page, UserState } from '../ui';

export interface UserRow { id: string; username: string; displayName: string; email: string | null; status: string; adDisabled: boolean; authType: string; lastLoginAt: string | null; department: string | null; title: string | null; branch: string | null; globalRoles: string[]; mfa: 'on' | 'waiting' | 'off' }
export const MfaTag = ({ mfa }: { mfa: string }) => (mfa === 'on' ? <Tag color="success">On</Tag> : mfa === 'waiting' ? <Tag color="warning">Not set up yet</Tag> : <Tag>Off</Tag>);
const FILTERS = [
  { value: 'all', label: 'All users' }, { value: 'no_branch', label: 'Without a branch' }, { value: 'blocked', label: 'Blocked' },
  { value: 'ad_disabled', label: 'Disabled in AD' }, { value: 'admins', label: 'Administrators' }, { value: 'no_mfa', label: 'No authenticator app' },
];

export function UsersPage() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? undefined;
  const page = Number(get('page') ?? 1);
  const pageSize = Number(get('pageSize') ?? 25);
  const set = (o: Record<string, string | undefined>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries({ page: undefined, ...o })) v ? p.set(k, v) : p.delete(k);
    setParams(p, { replace: true });
    setSelected([]);
  };
  const q = useGet<Paged<UserRow>>(`/admin/users${qs({ search: get('search'), filter: get('filter'), branch: get('branch'), appId: get('appId'), page, pageSize })}`);
  const branches = useGet<{ code: string; name: string }[]>('/admin/branches');
  const apps = useGet<{ id: string; name: string }[]>('/admin/apps');
  const [selected, setSelected] = useState<string[]>([]);
  const { run, busy } = useAct();
  const { message, modal } = App.useApp();

  const setMfa = (required: boolean) =>
    modal.confirm({
      title: required ? `Require MFA for ${count(selected.length, 'user')}?` : `Turn MFA off for ${count(selected.length, 'user')}?`,
      content: required ? 'They are signed out now and set up an authenticator app at their next sign-in.' : 'Their authenticator app and recovery codes stop working. They will sign in with the password alone.',
      okText: required ? 'Require MFA' : 'Turn MFA off',
      okButtonProps: { danger: !required },
      onOk: async () => {
        const r = await run('POST', '/admin/users/mfa', { userIds: selected, required }).catch(() => null);
        if (!r) return;
        if (r.changed) void message.success(`MFA ${required ? 'required for' : 'turned off for'} ${count(r.changed, 'user')}`);
        if (r.failed.length) modal.warning({ title: `${count(r.failed.length, 'user')} were not changed`, content: [...new Set(r.failed.map((f: { message: string }) => f.message))].join(' ') });
        setSelected([]);
      },
    });

  return (
    <Page title="Users" lead="People from Active Directory who signed in or were synchronised.">
      <div className="filters">
        <Input.Search allowClear defaultValue={get('search')} placeholder="Name, username, e-mail or employee ID" onSearch={(v) => set({ search: v })} style={{ width: 320, maxWidth: '100%' }} />
        <Select value={get('filter') ?? 'all'} options={FILTERS} onChange={(v) => set({ filter: v === 'all' ? undefined : v })} style={{ width: 190 }} aria-label="Show" />
        <Select allowClear showSearch={{ optionFilterProp: 'label' }} placeholder="Any branch" value={get('branch')} options={branches.data?.map((b) => ({ value: b.code, label: b.code === 'XXX' ? 'No branch' : `${b.code} ${b.name}` }))} onChange={(v) => set({ branch: v })} style={{ width: 190 }} aria-label="Branch" />
        <Select allowClear showSearch={{ optionFilterProp: 'label' }} placeholder="Any system" value={get('appId')} options={apps.data?.map((a) => ({ value: a.id, label: a.name }))} onChange={(v) => set({ appId: v })} style={{ width: 190 }} aria-label="System" />
      </div>
      {selected.length > 0 && (
        <div className="bulk"><strong>{selected.length} selected</strong><Button size="small" loading={busy} onClick={() => setMfa(true)}>Require MFA</Button><Button size="small" loading={busy} onClick={() => setMfa(false)}>Turn MFA off</Button></div>
      )}
      <Table<UserRow>
        rowKey="id" loading={q.isFetching && !q.data} dataSource={q.data?.rows} scroll={{ x: 1000 }}
        locale={{ emptyText: <Nothing>{q.error ? q.error.message : 'No user matches these filters.'}</Nothing> }}
        rowSelection={{ selectedRowKeys: selected, onChange: (k) => setSelected(k as string[]), getCheckboxProps: (r) => ({ 'aria-label': `Select ${r.displayName}` }) as object }}
        pagination={{ current: page, pageSize, total: q.data?.total, showSizeChanger: true, showTotal: (t) => `${t} users`, onChange: (p, s) => set({ page: String(p), pageSize: String(s) }) }}
        columns={[
          { title: 'User', render: (_, r) => <Link to={`/admin/users/${r.id}`} className="person"><strong>{r.displayName}</strong><small>{r.username}</small></Link> },
          { title: 'Department', render: (_, r) => <span className="person">{r.department ?? <span className="muted">Not set</span>}<br /><small>{r.title}</small></span> },
          { title: 'Branch', render: (_, r) => (r.authType === 'LOCAL' ? <span className="muted">Local account</span> : <Branch code={r.branch} />) },
          { title: 'Role', render: (_, r) => (r.globalRoles.includes('SUPER_ADMIN') ? 'Super administrator' : r.globalRoles.includes('ADMIN') ? 'Administrator' : 'Staff') },
          { title: 'MFA', render: (_, r) => <MfaTag mfa={r.mfa} /> },
          { title: 'State', render: (_, r) => <UserState u={r} /> },
          { title: 'Last sign-in', className: 'nowrap', render: (_, r) => ago(r.lastLoginAt) },
        ]}
      />
    </Page>
  );
}
