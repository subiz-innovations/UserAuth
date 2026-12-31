import { Avatar, Input, Table } from 'antd';
import { useState } from 'react';
import { useGet } from '../api';
import { Branch, Loadable, Page, Section, when } from '../ui';

export interface FullProfile {
  id: string; username: string; display_name: string; email: string | null; auth_type: string; branch: { code: string; name: string; source: string } | null;
  employee_id: string | null; title: string | null; department: string | null; company: string | null; phone: string | null; mobile: string | null; office: string | null; manager: string | null;
  photo: string | null; synced_at: string | null; attributes: Record<string, unknown>;
}
const nameOf = (dn: string | null) => dn?.match(/^CN=((?:\\.|[^,])+)/i)?.[1]?.replace(/\\(.)/g, '$1') ?? null;
export const photoUrl = (p: string | null) => (p ? `data:image/jpeg;base64,${p}` : undefined);

export function ProfileFacts({ p }: { p: FullProfile }) {
  const facts: [string, React.ReactNode][] = [
    ['Username', p.username], ['E-mail', p.email], ['Employee ID', p.employee_id], ['Job title', p.title], ['Department', p.department], ['Company', p.company],
    ['Branch', <Branch code={p.branch?.code} name={p.branch?.name} />], ['Phone', p.phone], ['Mobile', p.mobile], ['Office', p.office], ['Manager', nameOf(p.manager)],
  ];
  return <dl className="facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || <span className="muted">Not set</span>}</dd></div>)}</dl>;
}
export function Attributes({ attributes }: { attributes: Record<string, unknown> }) {
  const [find, setFind] = useState('');
  const rows = Object.entries(attributes).filter(([k, v]) => `${k} ${JSON.stringify(v)}`.toLowerCase().includes(find.toLowerCase())).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => ({ name, value }));
  return (
    <>
      <div className="filters"><Input.Search allowClear placeholder="Find an attribute" onChange={(e) => setFind(e.target.value)} style={{ maxWidth: 320 }} /></div>
      <Table size="small" rowKey="name" dataSource={rows} pagination={rows.length > 15 ? { pageSize: 15, showSizeChanger: false } : false} scroll={{ x: 600 }}
        columns={[{ title: 'Attribute', dataIndex: 'name', width: 280 }, { title: 'Value', dataIndex: 'value', render: (v: unknown) => <pre className="detail">{Array.isArray(v) ? (v.length ? v.join('\n') : 'None') : String(v)}</pre> }]} />
    </>
  );
}
export function Profile() {
  const q = useGet<FullProfile>('/profile');
  return (
    <Loadable q={q}>
      {(p) => (
        <Page title={<span style={{ display: 'flex', gap: 16, alignItems: 'center' }}>{p.photo && <Avatar size={56} src={photoUrl(p.photo)} alt="" />}{p.display_name}</span>} lead={p.auth_type === 'AD' ? `Read from Active Directory on ${when(p.synced_at)}. To correct something, contact IT.` : 'Local account, not in Active Directory.'}>
          <ProfileFacts p={p} />
          {p.auth_type === 'AD' && <Section title="All directory attributes" lead="Everything userauth has stored about your account."><Attributes attributes={p.attributes} /></Section>}
        </Page>
      )}
    </Loadable>
  );
}
