import { Alert, App, AutoComplete, Button, InputNumber, Modal, Radio, Table, Tag } from 'antd';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { call, useAct, useGet } from '../api';
import { count, Branch, Field, Loadable, Page, required, Section, when } from '../ui';
import { SyncFacts, type SyncState } from './Overview';

interface S { branchSource: 'AD' | 'LOCAL'; adBranchAttribute: string | null; accessTokenMinutes: number; sessionIdleMinutes: number; sessionAbsoluteMinutes: number; updatedBy: string | null; updatedAt: string }
interface Preview { matched: number; unmatched: number; changed: number; rows: { id: string; username: string; displayName: string; adValue: string | null; from: string | null; to: string; matched: boolean; changed: boolean }[] }

export function SettingsPage() {
  const q = useGet<S>('/admin/settings');
  return <Page title="Settings" lead="These apply to everyone, in every system."><Loadable q={q}>{(s) => <Form key={s.updatedAt} s={s} />}</Loadable><DirectoryState /></Page>;
}

function DirectoryState() {
  const q = useGet<{ reachable: boolean; lastSync: SyncState | null; canResetPasswords: boolean }>('/admin/directory/status');
  const { run, busy } = useAct();
  return (
    <Section title="Active Directory" lead="Addresses and service accounts are set on the server, not here." actions={<Button loading={busy || q.data?.lastSync?.running} onClick={() => void run('POST', '/admin/directory/sync', {}, 'Synchronisation started').catch(() => {})}>Synchronise now</Button>}>
      <Loadable q={q}>{(d) => <>
        <p style={{ marginBottom: 14, display: 'flex', gap: 8 }}>{d.reachable ? <Tag color="success">Connected</Tag> : <Tag color="error">Not reachable</Tag>}{d.canResetPasswords ? <Tag>Password reset available</Tag> : <Tag color="warning">Password reset not set up</Tag>}</p>
        <SyncFacts s={d.lastSync} />
      </>}</Loadable>
    </Section>
  );
}

function Form({ s }: { s: S }) {
  const f = useForm<S>({ defaultValues: s });
  const fields = useGet<{ attributes: string[] }>('/admin/profile-fields');
  const { run } = useAct();
  const { message } = App.useApp();
  const [preview, setPreview] = useState<{ v: S; p: Preview } | null>(null);
  const source = f.watch('branchSource');
  const save = async (v: S) => {
    const r = await run('PUT', '/admin/settings', { branchSource: v.branchSource, adBranchAttribute: v.branchSource === 'AD' ? v.adBranchAttribute : null, accessTokenMinutes: v.accessTokenMinutes, sessionIdleMinutes: v.sessionIdleMinutes, sessionAbsoluteMinutes: v.sessionAbsoluteMinutes });
    void message.success(r.usersMoved ? `Settings saved. ${count(r.usersMoved, 'user')} changed branch.` : 'Settings saved');
  };
  // A new branch source can move many people, so it always shows who first.
  const submit = f.handleSubmit(async (v) => {
    const branchChanged = v.branchSource !== s.branchSource || (v.branchSource === 'AD' && v.adBranchAttribute !== s.adBranchAttribute);
    try {
      if (branchChanged) setPreview({ v, p: await call<Preview>('POST', '/admin/settings/branch-preview', { branchSource: v.branchSource, adBranchAttribute: v.branchSource === 'AD' ? v.adBranchAttribute : null }) });
      else await save(v);
    } catch (e) {
      if (branchChanged) void message.error((e as Error).message, 6);
    }
  });
  const minutes = (name: 'accessTokenMinutes' | 'sessionIdleMinutes' | 'sessionAbsoluteMinutes', label: string, help: string, max: number) => <Field control={f.control} name={name} label={label} help={help} rules={required}>{(p) => <InputNumber {...p} min={1} max={max} precision={0} suffix="minutes" />}</Field>;
  return (
    <form className="settings section" onSubmit={(e) => void submit(e)}>
      <Section title="Where a user's branch comes from">
        <Field control={f.control} name="branchSource">
          {({ value, onChange }) => <Radio.Group value={value} onChange={(e) => onChange(e.target.value)} style={{ display: 'grid', gap: 10 }}>
            <Radio value="LOCAL"><strong>Administrators assign it here</strong><br /><span className="muted">A new user has no branch until someone sets one.</span></Radio>
            <Radio value="AD"><strong>Active Directory</strong><br /><span className="muted">Read at each sign-in and synchronisation. If AD has nothing usable, an administrator can still set the branch.</span></Radio>
          </Radio.Group>}
        </Field>
        {source === 'AD' && <Field control={f.control} name="adBranchAttribute" label="AD attribute that holds the branch" rules={required} help="For example physicalDeliveryOfficeName. Its value is compared with the branch code and the AD value of each branch.">{(p) => <AutoComplete {...p} value={p.value ?? ''} style={{ width: '100%' }} options={fields.data?.attributes.map((a) => ({ value: a }))} showSearch={{ filterOption: (t, o) => String(o?.value).toLowerCase().includes(t.toLowerCase()) }} />}</Field>}
      </Section>
      <Section title="Sessions and tokens">
        <div className="row2">
          {minutes('sessionIdleMinutes', 'Sign out after no activity', 'In any system.', 480)}
          {minutes('sessionAbsoluteMinutes', 'Sign out in any case after', 'New sessions only.', 1440)}
          {minutes('accessTokenMinutes', 'Access token lifetime', 'Systems renew it by themselves. A live check does not wait for it.', 60)}
        </div>
      </Section>
      <Button type="primary" htmlType="submit" loading={f.formState.isSubmitting}>Save settings</Button>
      {s.updatedBy && <p className="field-help">Last changed by {s.updatedBy}, {when(s.updatedAt)}</p>}
      {preview && (
        <Modal open width={860} title="Check the effect on users first" okText="Apply this change" onCancel={() => setPreview(null)} onOk={async () => { await save(preview.v).then(() => setPreview(null), () => {}); }}>
          <Alert type={preview.p.changed ? 'warning' : 'info'} showIcon style={{ marginBottom: 14 }} title={preview.v.branchSource === 'AD' ? `${count(preview.p.matched, 'user')} matched to a branch, ${preview.p.unmatched} without a match. ${preview.p.changed} would change branch.` : 'Nobody changes branch. Administrators can edit every branch from now on.'} />
          {preview.v.branchSource === 'AD' && <Table size="small" rowKey="id" dataSource={preview.p.rows} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 640 }} columns={[
            { title: 'User', render: (_, r) => <span className="person"><strong>{r.displayName}</strong><small>{r.username}</small></span> }, { title: 'Value in AD', render: (_, r) => r.adValue ?? <span className="muted">Empty</span> },
            { title: 'Now', render: (_, r) => <Branch code={r.from} /> }, { title: 'After', render: (_, r) => <Branch code={r.to} /> }, { title: '', render: (_, r) => (!r.matched ? <Tag color="warning">No match</Tag> : r.changed ? <Tag color="processing">Changes</Tag> : null) }]} />}
        </Modal>
      )}
    </form>
  );
}
