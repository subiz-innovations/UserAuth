import { Button, Input, Table } from 'antd';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { qs, useGet, type Paged } from '../api';
import { ago, Nothing, Page, useConfirm, when } from '../ui';

interface Row { id: string; kind: string; amr: string; ip: string | null; userAgent: string | null; createdAt: string; lastActivityAt: string; expiresAt: string; user: { id: string; username: string; displayName: string } }
const browser = (ua: string | null) => (ua ? ([[/Edg\//, 'Edge'], [/Firefox\//, 'Firefox'], [/Chrome\//, 'Chrome'], [/Safari\//, 'Safari']] as const).find(([re]) => re.test(ua))?.[1] ?? 'Browser' : 'Browser');

export function SessionsPage() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useGet<Paged<Row>>(`/admin/sessions${qs({ search, page })}`);
  const confirm = useConfirm();
  return (
    <Page title="Active sessions" lead="One session covers every system the user opens. Ending it signs the user out of all of them.">
      <div className="filters"><Input.Search allowClear placeholder="Name or username" onSearch={(v) => { setSearch(v); setPage(1); }} style={{ width: 320, maxWidth: '100%' }} /></div>
      <Table<Row> rowKey="id" loading={q.isPending} dataSource={q.data?.rows} scroll={{ x: 900 }} locale={{ emptyText: <Nothing>{q.error?.message ?? 'Nobody matches.'}</Nothing> }} pagination={{ current: page, pageSize: 25, total: q.data?.total, onChange: setPage, showSizeChanger: false, showTotal: (t) => `${t} sessions` }}
        columns={[
          { title: 'User', render: (_, r) => <Link className="person" to={`/admin/users/${r.user.id}`}><strong>{r.user.displayName}</strong><small>{r.user.username}</small></Link> },
          { title: 'Signed in', render: (_, r) => when(r.createdAt) },
          { title: 'Last active', render: (_, r) => ago(r.lastActivityAt) },
          { title: 'Through', render: (_, r) => (r.kind === 'WEB' ? browser(r.userAgent) : 'Authentication API') },
          { title: 'Address', dataIndex: 'ip' },
          { title: 'Verified with', render: (_, r) => (r.amr.includes('otp') ? 'Password and code' : 'Password') },
          { title: '', align: 'right', render: (_, r) => <Button type="link" danger size="small" onClick={() => confirm({ title: `End this session of ${r.user.displayName}?`, text: 'The user is signed out of every system.', action: 'End session', method: 'DELETE', path: `/admin/sessions/${r.id}`, done: 'Session ended' })}>End</Button> },
        ]} />
    </Page>
  );
}
