import { DownloadOutlined } from '@ant-design/icons';
import { Alert, Button, Table } from 'antd';
import { useGet, type Paged } from '../api';
import { Branch, Code, Nothing, Page, SCOPE, when } from '../ui';

interface Row { username: string; name: string; state: string; branch: string; system: string; role: string; scope: string; validTo: string | null; grantedBy: string | null; lastLogin: string | null }
const filterOf = (rows: Row[] | undefined, k: keyof Row) => [...new Set(rows?.map((r) => String(r[k])))].filter(Boolean).sort().map((v) => ({ text: v, value: v }));

export function AccessReport() {
  const q = useGet<Paged<Row>>('/admin/reports/access');
  const rows = q.data?.rows;
  return (
    <Page title="Access report" lead="Who can do what in each system. Use it for regular access reviews." actions={<Button type="primary" icon={<DownloadOutlined />} href="/api/portal/admin/reports/access.csv">Export CSV</Button>}>
      {q.data && q.data.total > q.data.rows.length && <Alert type="info" showIcon title={`Showing the first ${q.data.rows.length} of ${q.data.total} rows. The export holds all of them.`} style={{ marginBottom: 16 }} />}
      <Table<Row> size="middle" rowKey={(r) => `${r.username}|${r.system}|${r.role}`} loading={q.isPending} dataSource={rows} scroll={{ x: 1000 }} locale={{ emptyText: <Nothing>{q.error?.message ?? 'Nobody has access to a system yet.'}</Nothing> }} pagination={{ defaultPageSize: 25, showTotal: (t) => `${t} rows` }}
        columns={[
          { title: 'User', sorter: (a, b) => a.username.localeCompare(b.username), render: (_, r) => <span className="person"><strong>{r.name}</strong><small>{r.username}</small></span> },
          { title: 'State', dataIndex: 'state', filters: filterOf(rows, 'state'), onFilter: (v, r) => r.state === v },
          { title: 'Branch', filters: filterOf(rows, 'branch'), onFilter: (v, r) => r.branch === v, render: (_, r) => <Branch code={r.branch} /> },
          { title: 'System', dataIndex: 'system', filters: filterOf(rows, 'system'), onFilter: (v, r) => r.system === v },
          { title: 'Role', filters: filterOf(rows, 'role'), onFilter: (v, r) => r.role === v, render: (_, r) => (r.role ? <Code>{r.role}</Code> : <span className="muted">No role</span>) },
          { title: 'Applies to', render: (_, r) => SCOPE[r.scope] ?? '' },
          { title: 'Ends', render: (_, r) => (r.validTo ? when(r.validTo) : '') },
          { title: 'Given by', dataIndex: 'grantedBy' },
          { title: 'Last sign-in', render: (_, r) => when(r.lastLogin) },
        ]} />
    </Page>
  );
}
