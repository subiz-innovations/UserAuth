import { App, Button, Input, Select, Switch, Table, Tabs, Tag, Upload } from 'antd';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAct, useGet } from '../api';
import { AppIcon } from '../pages/Home';
import { count, Code, Field, FormDialog, Loadable, Nothing, OnOff, Page, required, Section, useConfirm } from '../ui';
import { fieldName, SecretDialog, SystemFields, type SystemForm, type SystemRow } from './Systems';

interface Role { id: string; code: string; name: string; description: string | null; sensitive: boolean; status: string; permissionIds: string[]; users: number }
interface Permission { id: string; code: string; description: string | null; status: string }
export interface SystemDetail extends SystemRow { roles: Role[]; permissions: Permission[]; sodRules: { id: string; roleA: string; roleB: string }[] }

export function SystemPage() {
  const { id } = useParams();
  const q = useGet<SystemDetail>(`/admin/apps/${id}`);
  const base = `/admin/apps/${id}`;
  const { run } = useAct();
  const { modal } = App.useApp();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState<Role | 'new' | null>(null);
  const [permission, setPermission] = useState<Permission | 'new' | null>(null);
  const [rule, setRule] = useState(false);
  const [secret, setSecret] = useState<{ clientId: string; clientSecret: string } | null>(null);

  const setIcon = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > 100 * 1024) return void modal.error({ title: 'The icon is too large', content: 'Use a PNG image of at most 100 KB.' });
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    await run('PUT', `${base}/icon`, { png: btoa(s) }, 'Icon changed').catch(() => {});
  };
  return (
    <Loadable q={q}>
      {(a) => {
        const name = (x: string) => a.roles.find((r) => r.id === x)?.code ?? '';
        const facts: [string, React.ReactNode][] = [
          ['Client ID', <Code>{a.clientId}</Code>], ['Launch address', a.launchUrl], ['Allowed redirect addresses', a.redirectUris.map((u) => <div key={u}>{u}</div>)], ['Approval steps', a.approvalLevels === 2 ? 'Maker and checker' : 'Maker, checker and approver'],
          ['Roles sent', a.receiveAllModules ? 'Roles in every system' : 'Its own roles only'], ['Place on the dashboard', a.displayOrder],
        ];
        return (
          <Page title={<span style={{ display: 'flex', gap: 14, alignItems: 'center' }}><AppIcon a={a} />{a.name}</span>} lead={<span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>{a.code} <OnOff status={a.status} /></span>}
            actions={<>
              <Upload accept="image/png" showUploadList={false} beforeUpload={(f) => { void setIcon(f); return false; }}><Button>Change icon</Button></Upload>
              <Button onClick={() => modal.confirm({ title: 'Create a new client secret?', content: 'The current secret stops working at once. The system cannot sign anyone in until it has the new one.', okText: 'Create new secret', okButtonProps: { danger: true }, onOk: async () => setSecret(await run('POST', `${base}/secret`).catch(() => null)) })}>New secret</Button>
              <Button danger onClick={() => modal.confirm({ title: `Delete ${a.name}?`, content: 'A system that was ever used is deactivated instead, so its history stays.', okText: 'Delete', okButtonProps: { danger: true }, onOk: async () => { const r = await run('DELETE', base).catch(() => null); if (r?.deleted) navigate('/admin/systems'); } })}>Delete</Button>
              <Button type="primary" onClick={() => setEditing(true)}>Edit</Button>
            </>}>
            <Tabs items={[
              { key: 'roles', label: 'Roles', children: (
                <>
                  <Section title="Roles" lead="A role is a set of permissions. New roles work without any change in the system." actions={<Button onClick={() => setRole('new')}>Add role</Button>}>
                    <Table<Role> size="middle" rowKey="id" pagination={false} dataSource={a.roles} scroll={{ x: 820 }} locale={{ emptyText: <Nothing>No roles yet.</Nothing> }} columns={[
                      { title: 'Role', render: (_, r) => <span className="person"><strong>{r.name}</strong><small>{r.code}</small></span> },
                      { title: 'Permissions', render: (_, r) => (r.permissionIds.length ? r.permissionIds.map((p) => <Tag key={p}>{a.permissions.find((x) => x.id === p)?.code.slice(a.code.length + 1)}</Tag>) : <span className="muted">None, so this role allows nothing</span>) },
                      { title: 'To give it', render: (_, r) => (r.sensitive ? <Tag color="warning">Needs two administrators</Tag> : 'One administrator') },
                      { title: 'Users', align: 'right', dataIndex: 'users' }, { title: 'State', render: (_, r) => <OnOff status={r.status} /> },
                      { title: '', align: 'right', className: 'nowrap', render: (_, r) => <><Button type="link" size="small" onClick={() => setRole(r)}>Edit</Button><Button type="link" size="small" danger onClick={() => confirm({ title: `Delete the role ${r.name}?`, text: 'A role that was ever given is deactivated instead, so its history stays.', action: 'Delete', method: 'DELETE', path: `${base}/roles/${r.id}`, done: 'Role removed' })}>Delete</Button></> }]} />
                  </Section>
                  <Section title="Roles that must stay apart" lead="Nobody can hold both roles of a pair." actions={<Button onClick={() => setRule(true)}>Add pair</Button>}>
                    <Table size="middle" rowKey="id" pagination={false} dataSource={a.sodRules} locale={{ emptyText: <Nothing>No pairs yet. A common one is maker and checker.</Nothing> }} columns={[
                      { title: 'Pair', render: (_, r) => <><Code>{name(r.roleA)}</Code> and <Code>{name(r.roleB)}</Code></> },
                      { title: '', align: 'right', render: (_, r) => <Button type="link" size="small" danger onClick={() => confirm({ title: 'Remove this pair?', text: 'One person will be able to hold both roles.', action: 'Remove pair', method: 'DELETE', path: `${base}/sod/${r.id}`, done: 'Pair removed' })}>Remove</Button> }]} />
                  </Section>
                </>) },
              { key: 'permissions', label: 'Permissions', children: (
                <Section title="Permissions" lead="Actions the system checks. Its developers usually register them through the API." actions={<Button onClick={() => setPermission('new')}>Add permission</Button>}>
                  <Table<Permission> size="middle" rowKey="id" pagination={{ pageSize: 50, hideOnSinglePage: true }} dataSource={a.permissions} locale={{ emptyText: <Nothing>No permissions yet. The system can register them when it starts.</Nothing> }} columns={[
                    { title: 'Permission', render: (_, r) => <Code>{r.code}</Code> }, { title: 'Description', dataIndex: 'description' }, { title: 'State', render: (_, r) => <OnOff status={r.status} /> },
                    { title: '', align: 'right', render: (_, r) => <Button type="link" size="small" onClick={() => setPermission(r)}>Edit</Button> }]} />
                </Section>) },
              { key: 'setup', label: 'Setup', children: (
                <>
                  <Section title="Connection"><dl className="facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></Section>
                  <Section title="User details this system may see" lead="Username, name, branch and its own roles are always included.">{a.profileFields.length ? a.profileFields.map((f) => <Tag key={f}>{fieldName(f)}</Tag>) : <span className="muted">Nothing else.</span>}</Section>
                </>) },
            ]} />
            {editing && <FormDialog<SystemForm> title={`Edit ${a.name}`} action="Save changes" width={680} values={a} onClose={() => setEditing(false)} onSave={({ name, launchUrl, redirectUris, profileFields, receiveAllModules, approvalLevels, displayOrder, status }) => run('PUT', base, { name, launchUrl, redirectUris, profileFields, receiveAllModules, approvalLevels, displayOrder, status }, 'System saved')}>{(c) => <SystemFields c={c} />}</FormDialog>}
            {role && <RoleForm a={a} role={role} base={base} onClose={() => setRole(null)} />}
            {permission && (
              <FormDialog title={permission === 'new' ? 'Add permission' : 'Edit permission'} action={permission === 'new' ? 'Add permission' : 'Save changes'} values={permission === 'new' ? { code: `${a.code}.`, description: '' as string | null, status: 'ACTIVE' } : permission} onClose={() => setPermission(null)} onSave={({ code, description, status }) => run('POST', `${base}/permissions`, { code, description, status }, 'Permission saved')}>
                {(c) => (<>
                  <Field control={c} name="code" label="Permission" help={`Written ${a.code}.item.action, exactly as the system checks it.`} rules={required}>{(p) => <Input {...p} disabled={permission !== 'new'} maxLength={150} />}</Field>
                  <Field control={c} name="description" label="Description (optional)">{(p) => <Input {...p} value={p.value ?? ''} maxLength={500} />}</Field>
                  {permission !== 'new' && <Field control={c} name="status" label="State">{(p) => <Select {...p} options={[{ value: 'ACTIVE', label: 'Active' }, { value: 'INACTIVE', label: 'Inactive' }]} />}</Field>}
                </>)}
              </FormDialog>)}
            {rule && (
              <FormDialog title="Roles that must stay apart" action="Add pair" values={{ roleA: undefined, roleB: undefined } as { roleA?: string; roleB?: string }} onClose={() => setRule(false)}
                onSave={async (v) => { const r = await run('POST', `${base}/sod`, v, 'Pair added'); if (r.violations.length) modal.warning({ title: `${count(r.violations.length, 'user')} already with both roles`, content: `Remove one of the roles from: ${r.violations.join(', ')}` }); }}>
                {(c) => <div className="row2">{(['roleA', 'roleB'] as const).map((k, i) => <Field key={k} control={c} name={k} label={i ? 'Second role' : 'First role'} rules={required}>{(p) => <Select {...p} options={a.roles.map((r) => ({ value: r.id, label: r.code }))} />}</Field>)}</div>}
              </FormDialog>)}
            {secret && <SecretDialog s={secret} onClose={() => setSecret(null)} />}
          </Page>
        );
      }}
    </Loadable>
  );
}

function RoleForm({ a, role, base, onClose }: { a: SystemDetail; role: Role | 'new'; base: string; onClose: () => void }) {
  const { run } = useAct();
  const isNew = role === 'new';
  return (
    <FormDialog title={isNew ? 'Add role' : `Edit ${role.name}`} action={isNew ? 'Add role' : 'Save changes'} width={600} onClose={onClose}
      values={isNew ? { code: '', name: '', description: '' as string | null, sensitive: false, status: 'ACTIVE', permissionIds: [] as string[] } : role}
      onSave={({ code, name, description, sensitive, status, permissionIds }) => { const body = { code, name, description, sensitive, status, permissionIds }; return isNew ? run('POST', `${base}/roles`, body, 'Role added') : run('PUT', `${base}/roles/${role.id}`, body, 'Role saved'); }}>
      {(c) => (<>
        <div className="row2">
          <Field control={c} name="name" label="Name" rules={required}>{(p) => <Input {...p} maxLength={200} autoFocus />}</Field>
          <Field control={c} name="code" label="Code" rules={{ required: 'Fill this in.', pattern: { value: /^[A-Z][A-Z0-9_]*$/, message: 'Use capital letters, digits and _.' } }} help={isNew ? 'It cannot change later.' : undefined}>{(p) => <Input {...p} disabled={!isNew} maxLength={50} />}</Field>
        </div>
        <Field control={c} name="description" label="Description (optional)">{(p) => <Input {...p} value={p.value ?? ''} maxLength={500} />}</Field>
        <Field control={c} name="permissionIds" label="Permissions">{(p) => <Select {...p} mode="multiple" showSearch={{ optionFilterProp: 'label' }} placeholder="Choose what this role allows" options={a.permissions.filter((x) => x.status === 'ACTIVE' || (!isNew && role.permissionIds.includes(x.id))).map((x) => ({ value: x.id, label: x.code }))} />}</Field>
        <Field control={c} name="sensitive" label="Two administrators to give this role" help={!isNew && role.sensitive ? 'This cannot be switched off again.' : 'For roles that approve money or other sensitive steps. It cannot be switched off later.'}>{({ id, value, onChange }) => <Switch id={id} checked={value} onChange={onChange} disabled={!isNew && role.sensitive} />}</Field>
        {!isNew && <Field control={c} name="status" label="State">{(p) => <Select {...p} options={[{ value: 'ACTIVE', label: 'Active' }, { value: 'INACTIVE', label: 'Inactive' }]} />}</Field>}
      </>)}
    </FormDialog>
  );
}
