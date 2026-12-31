import { DatePicker, Dropdown, Button, Alert, Input, Select, Table, Tabs, Tag } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAct, useGet, type Me, type Paged } from '../api';
import { Attributes, ProfileFacts, type FullProfile } from '../pages/Profile';
import { count, ago, Branch, Code, Field, FormDialog, Loadable, Nothing, Page, ReasonDialog, required, SCOPE, Section, useConfirm, UserState, when } from '../ui';
import { AuditTable, type AuditRow } from './AuditLog';
import type { SystemDetail } from './System';

interface Detail {
  profile: FullProfile; status: string; adDisabled: boolean; lastLoginAt: string | null; lastSyncAt: string | null; globalRoles: string[]; isAdmin: boolean; canChange: boolean; canResetPassword: boolean;
  mfa: { required: boolean; mandatory: boolean; enrolledAt: string | null };
  branchHistory: { id: string; branchCode: string; branch: { name: string }; source: string; validFrom: string; validTo: string | null; assignedBy: string | null; reason: string | null }[];
  apps: { appId: string; grantedBy: string | null; app: { code: string; name: string; status: string } }[];
  roles: { id: string; roleId: string; scope: string; validFrom: string | null; validTo: string | null; grantedBy: string | null; role: { code: string; name: string; appId: string; status: string } }[];
  sessions: { id: string; kind: string; ip: string | null; userAgent: string | null; createdAt: string; lastActivityAt: string }[];
  pending: { id: string; type: string; summary: string; requester: string; status: string }[];
}
type Dialog = null | 'block' | 'unblock' | 'branch' | 'admin' | 'mfa-reset' | 'password' | 'grant' | { roleFor: { appId: string; name: string } };
const SOURCE: Record<string, string> = { AD: 'Active Directory', ADMIN: 'Administrator', DEFAULT: 'Default' };

export function UserPage({ me }: { me: Me }) {
  const { id } = useParams();
  const q = useGet<Detail>(`/admin/users/${id}`);
  const [dialog, setDialog] = useState<Dialog>(null);
  const { run } = useAct();
  const confirm = useConfirm();
  const close = () => setDialog(null);
  const base = `/admin/users/${id}`;

  return (
    <Loadable q={q}>
      {(u) => {
        const p = u.profile;
        const local = p.auth_type === 'LOCAL';
        const actions = [
          { key: 'branch', label: 'Change branch', disabled: local || p.branch?.source === 'AD' },
          { key: 'password', label: 'Reset Windows password', disabled: !u.canResetPassword },
          { type: 'divider' as const },
          { key: 'mfa', label: u.mfa.required ? 'Turn MFA off' : 'Require MFA', disabled: u.mfa.mandatory },
          { key: 'mfa-reset', label: 'Reset authenticator app', disabled: !u.mfa.enrolledAt },
          { key: 'signout', label: 'Sign out everywhere', disabled: !u.sessions.length },
          ...(me.isSuperAdmin && !local ? [{ type: 'divider' as const }, { key: u.isAdmin ? 'admin-remove' : 'admin', label: u.isAdmin ? 'Remove administrator role' : 'Make administrator' }] : []),
          ...(!local ? [{ type: 'divider' as const }, { key: u.status === 'BLOCKED' ? 'unblock' : 'block', label: u.status === 'BLOCKED' ? 'Unblock' : 'Block', danger: u.status !== 'BLOCKED' }] : []),
        ];
        const onAction = (key: string) => {
          if (key === 'mfa' && !u.mfa.required) void run('POST', '/admin/users/mfa', { userIds: [id], required: true }, 'MFA required').catch(() => {});
          else if (key === 'mfa') confirm({ title: 'Turn MFA off?', text: `${p.display_name} will sign in with the password alone.`, action: 'Turn MFA off', method: 'POST', path: '/admin/users/mfa', body: { userIds: [id], required: false }, done: 'MFA turned off' });
          else if (key === 'signout') confirm({ title: 'Sign out everywhere?', text: `Ends ${count(u.sessions.length, 'session')} in every system.`, action: 'Sign out', method: 'POST', path: `${base}/sessions/revoke`, done: 'Signed out everywhere' });
          else if (key === 'admin-remove') confirm({ title: 'Remove the administrator role?', text: `${p.display_name} loses access to the admin pages at once.`, action: 'Remove role', method: 'DELETE', path: `${base}/admin`, done: 'Administrator role removed' });
          else setDialog(key as Dialog);
        };
        return (
          <Page
            title={p.display_name}
            lead={<span style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>{p.username} <UserState u={u} />{u.isAdmin && <Tag color="processing">{u.globalRoles.includes('SUPER_ADMIN') ? 'Super administrator' : 'Administrator'}</Tag>}<span>Last sign-in: {ago(u.lastLoginAt)}</span></span>}
            actions={u.canChange && <><Button type="primary" disabled={local} onClick={() => setDialog('grant')}>Give access to a system</Button><Dropdown trigger={['click']} menu={{ items: actions, onClick: (e) => onAction(e.key) }}><Button>Actions <DownOutlined /></Button></Dropdown></>}
          >
            {id === me.id && <Alert type="info" showIcon title="This is your own account. Another administrator has to make changes to it." style={{ marginBottom: 20 }} />}
            {id !== me.id && !u.canChange && <Alert type="info" showIcon title="Only a super administrator can change another administrator." style={{ marginBottom: 20 }} />}
            {u.pending.map((r) => <Alert key={r.id} type="warning" showIcon title={r.status === 'APPROVED' ? `${r.summary}: approved, not completed yet` : `${r.summary}: waiting for a second administrator`} description={`Asked by ${r.requester}`} action={<Link to="/admin/approvals">Open approvals</Link>} style={{ marginBottom: 12 }} />)}
            <Tabs
              items={[
                { key: 'access', label: 'Access', children: <AccessTab u={u} base={base} onRole={(a) => setDialog({ roleFor: a })} /> },
                { key: 'profile', label: 'Profile', children: <><ProfileFacts p={p} />{!local && <Section title="All directory attributes" lead={`Last read ${when(p.synced_at)}. Passwords and recovery keys are never read.`}><Attributes attributes={p.attributes} /></Section>}</> },
                { key: 'branch', label: 'Branch history', children: <Table size="middle" rowKey="id" pagination={false} dataSource={u.branchHistory} scroll={{ x: 760 }} columns={[
                  { title: 'Branch', render: (_, r) => <Branch code={r.branchCode} name={r.branch.name} /> }, { title: 'From', render: (_, r) => when(r.validFrom) }, { title: 'Until', render: (_, r) => (r.validTo ? when(r.validTo) : <Tag color="success">Now</Tag>) },
                  { title: 'Set by', render: (_, r) => (r.source === 'ADMIN' ? r.assignedBy : SOURCE[r.source]) }, { title: 'Reason', dataIndex: 'reason', render: (v) => v ?? '' }]} /> },
                { key: 'sessions', label: `Sessions (${u.sessions.length})`, children: <Table size="middle" rowKey="id" pagination={false} dataSource={u.sessions} scroll={{ x: 700 }} locale={{ emptyText: <Nothing>Not signed in.</Nothing> }} columns={[
                  { title: 'Signed in', render: (_, r) => when(r.createdAt) }, { title: 'Last active', render: (_, r) => ago(r.lastActivityAt) }, { title: 'From', dataIndex: 'ip' }, { title: 'Through', render: (_, r) => (r.kind === 'WEB' ? 'Browser' : 'Authentication API') }]} /> },
                { key: 'history', label: 'Changes', children: <History id={id!} /> },
              ]}
            />
            {dialog === 'block' && <ReasonDialog danger title={`Block ${p.display_name}?`} intro="Ends every session and stops sign-in to all systems. The Windows account is not touched." action="Block" onClose={close} onSave={(reason) => run('POST', `${base}/block`, { blocked: true, reason }, 'User blocked')} />}
            {dialog === 'unblock' && <ReasonDialog title={`Unblock ${p.display_name}?`} intro="Sign-in works again with the access the user had before." action="Unblock" onClose={close} onSave={(reason) => run('POST', `${base}/block`, { blocked: false, reason }, 'User unblocked')} />}
            {dialog === 'mfa-reset' && <ReasonDialog title="Reset the authenticator app?" intro="Check the identity of the user first. They are signed out and set up a new app at the next sign-in." action="Reset app" onClose={close} onSave={(reason) => run('POST', `${base}/mfa/reset`, { reason }, 'Authenticator app reset')} />}
            {dialog === 'admin' && <ReasonDialog title={`Make ${p.display_name} an administrator?`} intro="A second administrator has to approve this. The user then needs an authenticator app." action="Ask for approval" onClose={close} onSave={(reason) => run('POST', `${base}/admin`, { reason }, 'Sent for approval')} />}
            {dialog === 'password' && <ReasonDialog title="Reset the Windows password?" intro="A second administrator has to approve this. After that you set a temporary password on the Approvals page, and the user changes it in Windows." action="Ask for approval" onClose={close} onSave={(reason) => run('POST', `${base}/password-reset`, { reason }, 'Sent for approval')} />}
            {dialog === 'branch' && <BranchDialog base={base} current={p.branch?.code} onClose={close} />}
            {dialog === 'grant' && <GrantDialog base={base} has={u.apps.map((a) => a.appId)} onClose={close} />}
            {dialog && typeof dialog === 'object' && <RoleDialog base={base} app={dialog.roleFor} onClose={close} />}
          </Page>
        );
      }}
    </Loadable>
  );
}

function AccessTab({ u, base, onRole }: { u: Detail; base: string; onRole: (a: { appId: string; name: string }) => void }) {
  const confirm = useConfirm();
  if (!u.apps.length) return <Nothing>No systems yet. This user can sign in and see their own profile only.</Nothing>;
  return (
    <>
      {u.apps.map((a) => {
        const roles = u.roles.filter((r) => r.role.appId === a.appId);
        return (
          <Section
            key={a.appId}
            title={a.app.name}
            lead={a.app.status === 'ACTIVE' ? `Access given by ${a.grantedBy ?? 'system'}` : 'This system is inactive, so nobody can open it.'}
            actions={u.canChange && <><Button size="small" onClick={() => onRole({ appId: a.appId, name: a.app.name })}>Add a role</Button><Button size="small" danger onClick={() => confirm({ title: `Remove access to ${a.app.name}?`, text: 'All roles in this system are removed too.', action: 'Remove access', method: 'DELETE', path: `${base}/apps/${a.appId}`, done: 'Access removed' })}>Remove access</Button></>}
          >
            <Table size="small" rowKey="id" pagination={false} dataSource={roles} scroll={{ x: 760 }} locale={{ emptyText: <Nothing>No role yet. The system opens, but the user can do nothing in it.</Nothing> }}
              columns={[
                { title: 'Role', render: (_, r) => <span><Code>{r.role.code}</Code> {r.role.name}{r.role.status !== 'ACTIVE' && <Tag style={{ marginLeft: 8 }}>Inactive</Tag>}</span> },
                { title: 'Applies to', render: (_, r) => SCOPE[r.scope] },
                { title: 'Valid', render: (_, r) => { const over = r.validTo && Date.parse(r.validTo) <= Date.now(); const early = r.validFrom && Date.parse(r.validFrom) > Date.now(); return <>{!r.validFrom && !r.validTo ? 'Always' : `${r.validFrom ? when(r.validFrom) : 'Now'} until ${r.validTo ? when(r.validTo) : 'further notice'}`} {over && <Tag>Ended</Tag>}{early && <Tag>Not started</Tag>}</>; } },
                { title: 'Given by', dataIndex: 'grantedBy' },
                { title: '', align: 'right', render: (_, r) => u.canChange && <Button type="link" danger size="small" onClick={() => confirm({ title: `Remove ${r.role.name}?`, text: 'It stops working at the next token refresh, and at once for live checks.', action: 'Remove role', method: 'DELETE', path: `${base}/roles/${r.roleId}`, done: 'Role removed' })}>Remove</Button> },
              ]} />
          </Section>
        );
      })}
    </>
  );
}

function History({ id }: { id: string }) {
  const [page, setPage] = useState(1);
  const q = useGet<Paged<AuditRow>>(`/admin/audit?targetId=${id}&page=${page}`);
  return <AuditTable q={q} page={page} pageSize={25} onPage={(p) => setPage(p)} />;
}

function BranchDialog({ base, current, onClose }: { base: string; current?: string; onClose: () => void }) {
  const branches = useGet<{ code: string; name: string; status: string }[]>('/admin/branches');
  const { run } = useAct();
  return (
    <FormDialog title="Change branch" action="Change branch" values={{ code: current === 'XXX' ? undefined : current, reason: '' } as { code?: string; reason: string }} onClose={onClose} onSave={(v) => run('POST', `${base}/branch`, v, 'Branch changed')}>
      {(c) => (
        <>
          <Field control={c} name="code" label="Branch" rules={required}>{(p) => <Select {...p} showSearch={{ optionFilterProp: 'label' }} options={branches.data?.filter((b) => b.status === 'ACTIVE').map((b) => ({ value: b.code, label: b.code === 'XXX' ? 'No branch (XXX)' : `${b.code} ${b.name}` }))} />}</Field>
          <Field control={c} name="reason" label="Reason (optional)">{(p) => <Input {...p} maxLength={500} />}</Field>
        </>
      )}
    </FormDialog>
  );
}
function GrantDialog({ base, has, onClose }: { base: string; has: string[]; onClose: () => void }) {
  const apps = useGet<{ id: string; name: string; code: string; status: string }[]>('/admin/apps');
  const { run } = useAct();
  return (
    <FormDialog title="Give access to a system" action="Give access" intro="Add roles afterwards. Without a role the user can open the system but do nothing in it." values={{ appId: undefined } as { appId?: string }} onClose={onClose} onSave={(v) => run('PUT', `${base}/apps/${v.appId}`, {}, 'Access given')}>
      {(c) => <Field control={c} name="appId" label="System" rules={required}>{(p) => <Select {...p} showSearch={{ optionFilterProp: 'label' }} notFoundContent="No other active system" options={apps.data?.filter((a) => a.status === 'ACTIVE' && !has.includes(a.id)).map((a) => ({ value: a.id, label: `${a.name} (${a.code})` }))} />}</Field>}
    </FormDialog>
  );
}
interface RoleForm { roleId?: string; scope: string; dates: [Dayjs | null, Dayjs | null] | null; reason: string }
function RoleDialog({ base, app, onClose }: { base: string; app: { appId: string; name: string }; onClose: () => void }) {
  const q = useGet<SystemDetail>(`/admin/apps/${app.appId}`);
  const { run } = useAct();
  const [roleId, setRoleId] = useState<string>();
  const role = q.data?.roles.find((r) => r.id === roleId);
  return (
    <FormDialog<RoleForm>
      title={`Add a role in ${app.name}`} action={role?.sensitive ? 'Ask for approval' : 'Add role'} values={{ scope: 'OWN_BRANCH', dates: null, reason: '' }} onClose={onClose}
      onSave={(v) => run('POST', `${base}/roles`, { roleId: v.roleId, scope: v.scope, validFrom: v.dates?.[0]?.startOf('day').toISOString() ?? null, validTo: v.dates?.[1]?.add(1, 'day').startOf('day').toISOString() ?? null, reason: v.reason || undefined }, role?.sensitive ? 'Sent for approval' : 'Role added')}
    >
      {(c) => (
        <>
          <Field control={c} name="roleId" label="Role" rules={required} help={role?.description}>{(p) => <Select {...p} onChange={(v) => { p.onChange(v); setRoleId(v); }} options={q.data?.roles.filter((r) => r.status === 'ACTIVE').map((r) => ({ value: r.id, label: `${r.code}: ${r.name}` }))} />}</Field>
          <Field control={c} name="scope" label="Applies to">{(p) => <Select {...p} options={Object.entries(SCOPE).map(([value, label]) => ({ value, label }))} />}</Field>
          <Field control={c} name="dates" label="Valid (optional)" help="Leave empty for no limit. The last day is included.">{({ id, value, onChange }) => <DatePicker.RangePicker id={{ start: id }} value={value} onChange={onChange} allowEmpty={[true, true]} disabledDate={(d) => d.isBefore(dayjs().startOf('day'))} />}</Field>
          {role?.sensitive && <Field control={c} name="reason" label="Reason" help="A second administrator reads this before approving." rules={required}>{(p) => <Input.TextArea {...p} rows={2} maxLength={500} />}</Field>}
        </>
      )}
    </FormDialog>
  );
}
