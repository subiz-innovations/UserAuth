import { Alert, Button, Input, InputNumber, Modal, Select, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import type { Control } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { useAct, useGet } from '../api';
import { AppIcon } from '../pages/Home';
import { Code, Field, FormDialog, Nothing, OnOff, Page, required } from '../ui';

export interface SystemRow { id: string; code: string; name: string; icon: string | null; launchUrl: string; redirectUris: string[]; profileFields: string[]; receiveAllModules: boolean; approvalLevels: number; displayOrder: number; status: string; clientId: string; users: number; _count: { roles: number; permissions: number } }
export type SystemForm = Pick<SystemRow, 'name' | 'launchUrl' | 'redirectUris' | 'profileFields' | 'receiveAllModules' | 'approvalLevels' | 'displayOrder' | 'status'> & { code?: string };
const FIELD: Record<string, string> = { email: 'E-mail', employee_id: 'Employee ID', department: 'Department', title: 'Job title', company: 'Company', phone: 'Phone', mobile: 'Mobile', office: 'Office', manager: 'Manager', photo: 'Photo', groups: 'AD groups' };
export const fieldName = (f: string) => (f.startsWith('ad:') ? `AD: ${f.slice(3)}` : (FIELD[f] ?? f));

export function SystemFields({ c, isNew }: { c: Control<SystemForm>; isNew?: boolean }) {
  const fields = useGet<{ common: string[]; attributes: string[] }>('/admin/profile-fields');
  return (
    <>
      <div className="row2">
        <Field control={c} name="name" label="Name" rules={required}>{(p) => <Input {...p} maxLength={200} autoFocus />}</Field>
        {isNew ? <Field control={c} name="code" label="Code" rules={{ required: 'Fill this in.', pattern: { value: /^[a-z][a-z0-9-]{1,39}$/, message: 'Use small letters, digits and -.' } }} help="For example charge. It cannot change later.">{(p) => <Input {...p} maxLength={40} />}</Field>
          : <Field control={c} name="status" label="State">{(p) => <Select {...p} options={[{ value: 'ACTIVE', label: 'Active' }, { value: 'INACTIVE', label: 'Inactive' }]} />}</Field>}
      </div>
      <Field control={c} name="launchUrl" label="Launch address" rules={required} help="The dashboard sends the user here with a one-time code.">{(p) => <Input {...p} placeholder="https://charge.example.org/sso/callback" />}</Field>
      <Field control={c} name="redirectUris" label="Allowed redirect addresses" rules={{ validate: (v) => (Array.isArray(v) && v.length > 0) || 'Add at least one.' }} help="Exact addresses, the launch address included. Press Enter after each one.">{(p) => <Select {...p} mode="tags" open={false} suffixIcon={null} tokenSeparators={[' ', ',']} />}</Field>
      <Field control={c} name="profileFields" label="User details this system may see" help="Username, name, branch and its own roles are always included. Everything else is your choice.">
        {(p) => <Select {...p} mode="multiple" showSearch={{ optionFilterProp: 'label' }} options={[{ label: 'Common details', options: fields.data?.common.map((f) => ({ value: f, label: fieldName(f) })) ?? [] }, { label: 'Active Directory attributes', options: fields.data?.attributes.map((a) => ({ value: `ad:${a}`, label: fieldName(`ad:${a}`) })) ?? [] }]} />}
      </Field>
      <div className="row2">
        <Field control={c} name="approvalLevels" label="Approval steps in this system">{(p) => <Select {...p} options={[{ value: 2, label: 'Maker and checker' }, { value: 3, label: 'Maker, checker and approver' }]} />}</Field>
        <Field control={c} name="displayOrder" label="Place on the dashboard" help="Lower numbers come first.">{(p) => <InputNumber {...p} min={0} max={9999} precision={0} />}</Field>
      </div>
      <Field control={c} name="receiveAllModules" label="Roles sent to this system">{(p) => <Select {...p} options={[{ value: false, label: 'Its own roles only' }, { value: true, label: 'Roles in every system (trusted portal)' }]} />}</Field>
    </>
  );
}

export function SecretDialog({ s, onClose }: { s: { clientId: string; clientSecret: string }; onClose: () => void }) {
  return (
    <Modal open title="Client credentials" closable={false} footer={<Button type="primary" onClick={onClose}>I stored the secret</Button>}>
      <Alert type="warning" showIcon title="The secret is shown only now. Put it in the system's vault, never in its source code." style={{ marginBottom: 14 }} />
      <div className="secret"><small>Client ID</small><Typography.Text copyable strong>{s.clientId}</Typography.Text></div>
      <div className="secret"><small>Client secret</small><Typography.Text copyable strong>{s.clientSecret}</Typography.Text></div>
    </Modal>
  );
}

export function Systems() {
  const q = useGet<SystemRow[]>('/admin/apps');
  const { run } = useAct();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<{ id: string; clientId: string; clientSecret: string } | null>(null);
  return (
    <Page title="Systems and roles" lead="Register a system here and it can use userauth at once." actions={<Button type="primary" onClick={() => setAdding(true)}>Add system</Button>}>
      <Table<SystemRow> rowKey="id" loading={q.isPending} dataSource={q.data} pagination={false} scroll={{ x: 800 }} locale={{ emptyText: <Nothing>{q.error?.message ?? 'No systems yet. Add the first one, for example Charge or edocs.'}</Nothing> }}
        columns={[
          { title: 'System', render: (_, r) => <Link to={`/admin/systems/${r.id}`} style={{ display: 'flex', gap: 12, alignItems: 'center' }}><AppIcon a={r} /><span className="person"><strong>{r.name}</strong><small>{r.code}</small></span></Link> },
          { title: 'Users', align: 'right', render: (_, r) => (r.users ? <Link to={`/admin/users?appId=${r.id}`}>{r.users}</Link> : 0) },
          { title: 'Roles', align: 'right', render: (_, r) => r._count.roles },
          { title: 'Permissions', align: 'right', render: (_, r) => r._count.permissions },
          { title: 'Client ID', render: (_, r) => <Code>{r.clientId}</Code> },
          { title: 'State', render: (_, r) => <><OnOff status={r.status} />{r.receiveAllModules && <Tag color="warning">Sees all roles</Tag>}</> },
        ]} />
      {adding && (
        <FormDialog<SystemForm> title="Add system" action="Add system" width={680} intro="Maker, checker, approver, viewer and application admin roles are created to start from. You can change them later."
          values={{ code: '', name: '', launchUrl: '', redirectUris: [], profileFields: ['email', 'employee_id', 'department', 'title'], receiveAllModules: false, approvalLevels: 3, displayOrder: 0, status: 'ACTIVE' }} onClose={() => setAdding(false)}
          onSave={async (v) => setSecret(await run('POST', '/admin/apps', v, 'System added'))}>
          {(c) => <SystemFields c={c} isNew />}
        </FormDialog>
      )}
      {secret && <SecretDialog s={secret} onClose={() => navigate(`/admin/systems/${secret.id}`)} />}
    </Page>
  );
}
